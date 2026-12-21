import { useEffect, useRef, useState, type RefObject } from "react";

import {
  formatInkError,
  inkJsonRequest,
  openInkEventsStream,
  type InkApiTarget,
  type InkEventsStreamHandle,
} from "../inkApi";
import { checksCoverage, isInkBuildReady } from "../inkEvidence.logic";
import { animateCamera } from "../inkStageFocus";
import { useInkMarkupStore } from "../InkMarkupOverlay";
import { summarizeChecks } from "../inkChecks.logic";
import { motionSpan } from "../inkMotion.logic";
import {
  EMPTY_LOADED_VIEWPORT_SCENE,
  engineStateBelongsToProject,
  hasRenderableScene,
  isSamePath,
  scopeCatalogToProject,
  type LoadedViewportScene,
} from "../inkProjectsHome.logic";
import { sectionCutPlane, useInkSectionCutStore } from "../inkSectionCut";
import { useInkExportStore } from "../useInkExport";
import { useInkProcurementStore } from "../useInkProcurement";
import type { PartOverride, PickResult } from "../vendor/ink-viewport.js";
import { inspectionKeep, viewportSupportsTransformOverrides } from "./inkJoints.logic";
import { adoptInkViewportQuality, useInkViewportQualitySync } from "./inkViewportQuality";
import type { PointAt } from "./InkPartPointer";
import { adoptInkStageFraming, stopStageReframe } from "./stageFrame";
import {
  clearFlowVisuals,
  mergeOverlaySummary,
  pruneDecodedOverlays,
  pushActiveOverlays,
  syncPartOverrides,
} from "./overlayController";
import { answerViewerControl, isViewerControlEvent } from "./viewerControls";
import { createInkStageActions, engineModelName, type PendingOverlayJob } from "./stageActions";
import {
  engineBundleKey,
  NO_OVERLAYS,
  NOOP_ACTIONS,
  type InkEngineStatusReply,
  type InkEngineStateSummary,
  type InkSseEventPayload,
  type InkStageRefs,
  type PartOverrideRecord,
  type StageError,
  type ViewportRecoveryNotice,
} from "./types";
import {
  adoptEngineTime,
  applyPlaybackCommand,
  type PlaybackCommand,
} from "./useInkMotionController";
import { selectManualJointsActive, useInkViewerStore } from "./viewerStore";
import { driveViewportTime } from "./viewportTime";
import {
  DEVICE_LOST_PREFIX,
  ENGINE_BOOT_NOTICE_MS,
  ENGINE_START_TIMEOUT_MS,
  MAX_DEVICE_LOSS_REBOOTS,
  bootInkViewport,
  clearTimer,
  engineRecoveryNotice,
  studioForTheme,
  useViewportCopy,
  webGpuRecoveryNotice,
  type ViewportCopy,
  type WebGpuNotice,
} from "./viewportBoot";
import { createBundleLoader, parseBundleKey } from "./viewportBundles";
import {
  applyCameraCommand,
  createCameraSync,
  listenForCanvasCameraInput,
  readSceneBounds,
  sceneOutgrows,
} from "./viewportCamera";
import { createSnapshotResponder } from "./viewportSnapshot";

const NO_JOINT_OVERRIDES: ReadonlyMap<string, PartOverride> = new Map();

function createInkStageRefs(activeTarget: InkApiTarget | null): InkStageRefs {
  return {
    viewportRef: { current: null },
    activeTargetRef: { current: activeTarget },
    loadedBundleKeyRef: { current: null },
    pushedOverlayKeyRef: { current: null },
    flowVisualActiveRef: { current: false },
    decodedOverlaysRef: { current: new Map() },
    overlayPushGenerationRef: { current: 0 },
    visualOverridesRef: { current: null as PartOverrideRecord | null },
    jointOverridesRef: { current: NO_JOINT_OVERRIDES },
    playbackReplyRef: { current: null },
    motionStopsRef: { current: null },
  };
}

/** The stage's shared imperative state, created once per mounted stage. */
export function useInkStageRefs(initialTarget: InkApiTarget | null): InkStageRefs {
  const [refs] = useState(() => createInkStageRefs(initialTarget));
  return refs;
}

/** Asks the engine to open `project` once; a failed request is forgotten so it can retry. */
function requestProjectSync(
  lastRequested: { current: string | null },
  target: InkApiTarget | null,
  project: string,
) {
  if (isSamePath(lastRequested.current, project)) return;
  lastRequested.current = project;
  // The stage owns the initial pick. A second, server-side fallback can overtake the user's pick.
  const retry = () => {
    if (isSamePath(lastRequested.current, project)) lastRequested.current = null;
  };
  void inkJsonRequest("/api/ink/project", { project, autoOpen: false }, target).then(({ ok }) => {
    if (!ok) retry();
  }, retry);
}

/**
 * The last model this tab saw an engine build. While another model builds or fails, the engine
 * still serves that one's scene under the new file's name and never says whose it is, so only a
 * tab that saw the scene built can tell. This outlives the stage: a visit to Home must not bring
 * the wrong model back, nor cost a failing edit its last good scene.
 */
const builtByEngine = new Map<
  string,
  {
    readonly revision: InkEngineStateSummary["bundleRevision"];
    readonly file: string | null;
  }
>();

/**
 * Whether the scene a state offers is its own model's. A building or failed model this tab never
 * saw built gets none, because its scene cannot be told from the last model's. A building model
 * that is refining serves its own preview: the engine clears `refining` when a load begins.
 */
function showsOwnScene(state: InkEngineStateSummary): boolean {
  const lastBuilt = state.instanceId ? builtByEngine.get(state.instanceId) : undefined;
  return (
    hasRenderableScene(state) &&
    (isInkBuildReady(state) ||
      (state.refining === true && state.build?.state === "building") ||
      (lastBuilt !== undefined &&
        lastBuilt.revision === state.bundleRevision &&
        isSamePath(lastBuilt.file, state.fileAbs || state.file)))
  );
}

function sameStageError(a: StageError | null, b: StageError): boolean {
  return (
    a !== null &&
    a.kind === b.kind &&
    a.title === b.title &&
    (a.detail ?? null) === (b.detail ?? null) &&
    (a.modelName ?? null) === (b.modelName ?? null) &&
    (a.modelPath ?? null) === (b.modelPath ?? null)
  );
}

/** Which build failure a dismissal hides, so later state frames of the same failure stay quiet. */
function buildFailureKey(error: Pick<StageError, "detail" | "modelName" | "modelPath">): string {
  return `${error.modelPath ?? ""}\0${error.modelName ?? ""}\0${error.detail ?? ""}`;
}

/** Resetting or drawing the previous scene says nothing about a newer pick or build. */
function keepModelError(prev: StageError | null): StageError | null {
  return prev?.kind === "build" || prev?.kind === "open" ? prev : null;
}

/** Drops everything a stage session left in the shared stores, so nothing outlives it. */
function resetStageStores() {
  const viewer = useInkViewerStore.getState();
  viewer.clearScene();
  viewer.setActiveTarget(null);
  viewer.setActions(NOOP_ACTIONS);
  useInkMarkupStore.getState().setStageSource(null);
  useInkMarkupStore.getState().reset();
  useInkProcurementStore.getState().setTarget(null);
  useInkExportStore.getState().setTarget(null);
}

interface ViewportLifecycleInput {
  /** Carries the session's environment and project target, fixed for the stage's lifetime. */
  readonly refs: InkStageRefs;
  /** The session's project; a different project mounts a new stage. */
  readonly projectRoot: string;
  readonly covered: boolean;
  readonly threadId: string | null;
  readonly resolvedTheme: string;
  readonly engineState: InkEngineStateSummary | null;
}

interface ViewportLifecycle {
  readonly pointAtRef: RefObject<PointAt | null>;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly loadedScene: LoadedViewportScene;
  /** Bumps on every scene load, so overlays and joint poses re-push to the new scene. */
  readonly sceneRevision: number;
  readonly loadingBundle: boolean;
  readonly stageError: StageError | null;
  readonly dismissStageError: () => void;
  /** Reloads the scene, or re-boots the 3D viewer, after a retryable stage error. */
  readonly retryStageError: () => void;
  readonly recoveryNotice: ViewportRecoveryNotice | null;
  readonly dismissRecoveryNotice: () => void;
  /** Re-boots WebGPU and the event stream after a failure. */
  readonly retryViewport: () => void;
}

function discardCommand(ref: { current: { decline: () => void } | null }) {
  ref.current?.decline();
  ref.current = null;
}

/**
 * One project session's WebGPU viewport and engine connection: boot with timeout and device-loss
 * recovery, scene bundles and deltas, the SSE stream, camera sync, picking, and snapshots. It all
 * lives exactly as long as the stage is mounted; unmounting destroys it and clears the stores.
 */
export function useInkViewportLifecycle({
  refs,
  projectRoot,
  covered,
  threadId,
  resolvedTheme,
  engineState,
}: ViewportLifecycleInput): ViewportLifecycle {
  const {
    viewportRef,
    activeTargetRef,
    loadedBundleKeyRef,
    pushedOverlayKeyRef,
    flowVisualActiveRef,
  } = refs;
  const copy = useViewportCopy();
  const pointAtRef = useRef<PointAt | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const retryViewportRef = useRef<(() => void) | null>(null);
  const retryStageErrorRef = useRef<((kind: StageError["kind"]) => void) | null>(null);
  const dismissedBuildFailureRef = useRef<{
    readonly key: string;
    readonly modelPath: string | null;
  } | null>(null);
  const forgetSceneRef = useRef<(() => void) | null>(null);
  const verifyUnsupportedRef = useRef(false);
  const lastRequestedProjectRef = useRef<string | null>(null);
  const resolvedThemeRef = useRef(resolvedTheme);
  const copyRef = useRef<ViewportCopy>(copy);
  const [sceneRevision, setSceneRevision] = useState(0);
  const [loadedScene, setLoadedScene] = useState<LoadedViewportScene>(EMPTY_LOADED_VIEWPORT_SCENE);
  const [loadingBundle, setLoadingBundle] = useState(false);
  const [stageError, setStageError] = useState<StageError | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<ViewportRecoveryNotice | null>(null);

  // A camera command may follow a rebuild in the same stream chunk. The old
  // viewport can still resolve the path, but to the previous part position.
  const shown = useRef({ key: null as string | null, threadId, covered });
  const pendingPlayback = useRef<(PlaybackCommand & { decline: () => void }) | null>(null);
  const pendingFocus = useRef<{
    key: string;
    batch: symbol;
    captures: number;
    decline: () => void;
    apply: (beforeCapture?: boolean) => void;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wait for the revised scene and its pointer to finish mounting before starting a gesture
  useEffect(() => {
    const key = loadingBundle ? null : loadedScene.bundleKey;
    const previous = shown.current;
    shown.current = { key, threadId, covered };
    if (previous.threadId !== threadId || previous.covered !== covered) {
      discardCommand(pendingFocus);
      discardCommand(pendingPlayback);
    }
    if (previous.threadId !== threadId) {
      // Threads share the loaded project, but each bot starts with a clean inspection.
      const viewer = useInkViewerStore.getState();
      viewer.actions.selectOverlay({ kind: "none" });
      if (viewer.selectedPart) viewer.actions.clearSelection();
      viewer.clearInspection();
      useInkMarkupStore.getState().setActive(false);
      useInkSectionCutStore.getState().close();
      useInkProcurementStore.getState().setPartKey(null);
    }
    // The engine can issue Play as soon as the build finishes. Wait for the matching
    // bundle and this commit's motion controller before starting the local clock.
    const playback = pendingPlayback.current;
    if (playback && playback.key === key) {
      queueMicrotask(() => {
        if (pendingPlayback.current !== playback || loadedBundleKeyRef.current !== key) return;
        pendingPlayback.current = null;
        if (!applyPlaybackCommand(playback, refs)) playback.decline();
      });
    }
    const pending = pendingFocus.current;
    if (!pending || pending.key !== key) return;
    // Strict Mode replays the new pointer's cleanup during this commit. Starting
    // inside it would cancel the gesture before the first frame.
    queueMicrotask(() => {
      if (pendingFocus.current !== pending || loadedBundleKeyRef.current !== key) return;
      const latest = useInkViewerStore.getState().engineState;
      if (latest && engineBundleKey(latest) === key) pending.apply();
    });
  }, [loadedScene, loadedBundleKeyRef, loadingBundle, threadId, covered, refs]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep latest theme & localized error copy available to the long-lived viewport effect without tearing down WebGPU
  useEffect(() => {
    resolvedThemeRef.current = resolvedTheme;
    copyRef.current = copy;
  });

  // Another project's state (a shared engine another tab switched) never stays on screen: drop
  // it and point the engine back at this session's project.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- imperative sync to the session's ink-engine daemon and viewport reset
  useEffect(() => {
    if (engineStateBelongsToProject(engineState, projectRoot)) return;
    forgetSceneRef.current?.();
    if (engineState !== null) useInkViewerStore.getState().clearSceneForProject(projectRoot);
    useInkProcurementStore.getState().setRevision(null);
    requestProjectSync(lastRequestedProjectRef, activeTargetRef.current, projectRoot);
  }, [activeTargetRef, engineState, projectRoot]);

  // Mount the session's WebGPU viewport once and maintain a self-healing SSE stream.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- imperative WebGPU viewport and resilient SSE subscription
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const sessionTarget = activeTargetRef.current;
    const viewer = useInkViewerStore.getState();
    viewer.setActiveTarget(sessionTarget);
    useInkProcurementStore.getState().setTarget(sessionTarget);
    useInkExportStore.getState().setTarget(sessionTarget);
    requestProjectSync(lastRequestedProjectRef, sessionTarget, projectRoot);
    let disposed = false;
    let initialModelHandled = false;
    let eventsStream: InkEventsStreamHandle | null = null;
    let rebootTimer: number | null = null;
    let bootNoticeTimer: number | null = null;
    let engineStallTimer: number | null = null;
    /** When the engine was last seen starting (mount counts); null once it is up. */
    let engineStartingSince: number | null = performance.now();
    /** Bumps whenever SSE proves the engine live or a newer check starts, dropping stale status replies. */
    let statusRequestGeneration = 0;
    let receivedEngineState = false;
    /** Device losses since a scene last loaded; reset by a loaded scene or a manual Retry. */
    let deviceLossRetries = 0;
    /** Bumps per boot and per teardown, so a superseded viewport's callbacks are ignored. */
    let bootGeneration = 0;
    let lastEngineTime: number | null = null;
    // Same-file reloads can preserve the camera even on engines without a stable instance ID.
    // Only identified engines can establish scene ownership beyond this stage.
    let lastReady: {
      instanceId: string | undefined;
      target: string | null;
      file: string | null;
    } | null = null;
    const isDisposed = () => disposed;

    // Only the tab displaying the requested scene can speak for a command. Old engines
    // and witness flights have no request ID and keep their existing reporting path.
    const commandReply = (
      payload: InkSseEventPayload,
      key: string,
      target: InkApiTarget | null,
    ) => {
      if (payload.request_id == null) return undefined;
      const owner = shown.current.threadId;
      // Leave time for the final flight and reply within the engine's 30s deadline.
      const deadline = performance.now() + 25_000;
      const current = () => {
        const { open, engineState } = useInkViewerStore.getState();
        return !(
          disposed ||
          useInkMarkupStore.getState().active ||
          !open ||
          document.hidden ||
          shown.current.covered ||
          shown.current.threadId !== owner ||
          shown.current.key !== key ||
          !engineState ||
          engineBundleKey(engineState) !== key ||
          loadedBundleKeyRef.current !== key
        );
      };
      const send = (result: Record<string, unknown>) => {
        if (!current()) return;
        void inkJsonRequest(
          "/api/ink/command-reply",
          {
            request_id: payload.request_id,
            bundle_revision: payload.bundle_revision,
            ...result,
          },
          target,
        ).catch(() => undefined);
      };
      // Only expire queued work. The engine can still accept a slow flight's result.
      return { canStart: () => performance.now() <= deadline && current(), send };
    };

    const pointAt = (part: string | null, command?: InkSseEventPayload) => {
      const viewport = viewportRef.current;
      const { engineState, open } = useInkViewerStore.getState();
      if (!viewport || !pointAtRef.current) return;
      const current =
        open && engineState && loadedBundleKeyRef.current === engineBundleKey(engineState);
      pointAtRef.current(
        viewport.player,
        current ? part : null,
        command ? (command.origin ?? null) : undefined,
      );
    };
    const camera = createCameraSync(refs, isDisposed);
    const cancelCamera = () => {
      discardCommand(pendingFocus);
      camera.cancel();
    };
    // Remember the last box we actually framed, even if a later edit shrinks the model.
    // A deliberate camera move gives the user control for the rest of this model.
    let framedBounds: ReturnType<typeof readSceneBounds> = null;
    const stopFollowing = () => {
      // An inspection retains its own camera until its capture settles.
      if (pendingFocus.current?.captures) pendingFocus.current = null;
      else discardCommand(pendingFocus);
      framedBounds = null;
      if (viewportRef.current) stopStageReframe(viewportRef.current);
    };
    const bundles = createBundleLoader({
      refs,
      projectRoot,
      isDisposed,
      setLoadingBundle,
      setLoadedScene,
      bumpSceneRevision: () => setSceneRevision((revision) => revision + 1),
      onSceneShown: (freshModel) => {
        // A scene on screen is what proves the GPU is healthy again, not a booted handle.
        deviceLossRetries = 0;
        setStageError(keepModelError);
        const viewport = viewportRef.current;
        if (freshModel) {
          stageActions.dismissSceneNotes();
          camera.cancel();
          camera.syncWhenSettled(true);
          framedBounds = pendingFocus.current ? null : readSceneBounds(viewport);
        } else if (framedBounds && useInkMarkupStore.getState().strokes.length === 0) {
          const bounds = readSceneBounds(viewport);
          if (sceneOutgrows(bounds, framedBounds)) {
            if (viewport?.focusPart("", animateCamera())) {
              framedBounds = bounds;
              camera.syncWhenSettled(true);
            }
          }
        }
      },
      onLoadFailed: (detail) => {
        discardCommand(pendingFocus);
        discardCommand(pendingPlayback);
        setStageError({ kind: "bundle", title: copyRef.current.bundleFailedTitle, detail });
      },
    });
    const resetSceneLoad = () => {
      discardCommand(pendingPlayback);
      bundles.cancel();
      bundles.forgetFile();
      bundles.distrustDelta();
      loadedBundleKeyRef.current = null;
      pushedOverlayKeyRef.current = null;
      setLoadedScene(EMPTY_LOADED_VIEWPORT_SCENE);
      setLoadingBundle(false);
    };
    const handleSnapshotRequest = createSnapshotResponder({
      canvas,
      refs,
      projectRoot,
      copyRef,
      bundles,
      afterCapture: async (payload, lostScene) => {
        const viewport = viewportRef.current;
        if (!viewport || isDisposed()) return;
        const { engineState } = useInkViewerStore.getState();
        if (lostScene) {
          // The next upload must start from a full scene. Never wait on our own capture queue.
          resetSceneLoad();
          if (engineState && showsOwnScene(engineState)) void bundles.loadEngineScene(engineState);
          return;
        }
        // The player restores the time it saved, even if the user scrubbed (or swept) meanwhile.
        driveViewportTime(viewport, refs.loadedBundleKeyRef.current);
        if (payload.bundle_url != null || payload.only?.length || payload.hide?.length) {
          syncPartOverrides(refs);
        }
        // The player restores the old section even if flow was switched off mid-capture; the
        // user's own section cut, if open, is the one to keep.
        if ((payload.bundle_url != null || payload.slice) && !flowVisualActiveRef.current)
          viewport.setSlicePlane(sectionCutPlane());
        if (payload.bundle_url != null || (payload.slice && flowVisualActiveRef.current)) {
          // Reloading the original clears simulation layers without changing its revision.
          pushedOverlayKeyRef.current = null;
          await pushActiveOverlays(refs);
        }
      },
    });

    const inspectEngineStatusForRecovery = (target?: InkApiTarget | null) => {
      const resolved = target === undefined ? activeTargetRef.current : target;
      statusRequestGeneration += 1;
      const requestGen = statusRequestGeneration;
      void inkJsonRequest("/api/ink/status", undefined, resolved)
        .then((answer) => (answer.ok ? (answer.body as InkEngineStatusReply | null) : null))
        .then((status) => {
          if (
            disposed ||
            requestGen !== statusRequestGeneration ||
            !status ||
            status.available !== false
          ) {
            return;
          }
          const now = performance.now();
          let startingForMs = 0;
          if (status.bootState === "starting") {
            if (engineStartingSince === null) engineStartingSince = now;
            startingForMs = now - engineStartingSince;
            // Look again once the start runs past the ceiling, so a stall never reads as normal.
            if (engineStallTimer === null && startingForMs < ENGINE_START_TIMEOUT_MS) {
              engineStallTimer = window.setTimeout(() => {
                engineStallTimer = null;
                if (!disposed && engineStartingSince !== null) inspectEngineStatusForRecovery();
              }, ENGINE_START_TIMEOUT_MS - startingForMs);
            }
          } else {
            engineStartingSince = null;
          }
          const notice = engineRecoveryNotice(status, copyRef.current, startingForMs);
          setRecoveryNotice((prev) => (prev?.kind === "webgpu" ? prev : notice));
        })
        .catch(() => undefined);
    };

    const forgetScene = () => {
      resetSceneLoad();
      cancelCamera();
      stageActions.dismissSceneNotes();
      viewportRef.current?.clearSimOverlays();
      viewportRef.current?.selectPart(null);
      if (viewportRef.current) clearFlowVisuals(refs, viewportRef.current);
      setStageError(keepModelError);
      useInkMarkupStore.getState().reset();
    };
    forgetSceneRef.current = forgetScene;

    const handlePick = (hit: PickResult | null) => {
      if (disposed) return;
      // A newer model may already be downloading. Identify the picture that was clicked.
      const shown = parseBundleKey(loadedBundleKeyRef.current);
      if (!shown || viewportRef.current?.bundleRevision !== shown.revision) return;
      const viewer = useInkViewerStore.getState();
      const { motion } = viewer;
      // Local playback and joint previews have no corresponding world-space point
      // at the engine's last reported time. Keep the occurrence selectable.
      const localPose =
        motion.playing ||
        motion.scrubbing ||
        selectManualJointsActive(viewer) ||
        (motion.span && motion.time !== viewer.engineState?.t);
      const selection = hit ? { part: hit.path, instance: hit.instance } : null;
      useInkViewerStore.getState().setSelectedPart(selection);
      bundles.postSelection(
        hit?.path ?? null,
        {
          instance: hit?.instance ?? null,
          point: localPose || hit?.fromPreviousScene ? null : (hit?.point ?? null),
          instanceId: shown.instanceId,
          bundleRevision: shown.revision,
        },
        () => {
          // Only retract this click, even if the next click picked the very same part.
          const store = useInkViewerStore.getState();
          if (!selection || store.selectedPart !== selection) return;
          store.setSelectedPart(null);
          viewportRef.current?.selectPart(null);
        },
      );
    };

    // An engine on this project with nothing open lands on the project's primary model, once per
    // session so a model that will not open never loops.
    const autoOpenPrimaryModel = (state: InkEngineStateSummary, target: InkApiTarget | null) => {
      const buildState = state.build?.state;
      if (initialModelHandled || buildState === "building" || buildState === "failed") return;
      const primary = scopeCatalogToProject(state.catalog ?? [], projectRoot)[0];
      if (!primary) return;
      initialModelHandled = true;
      const ticket = useInkViewerStore.getState().beginModelOpen(primary.path);
      const giveUp = () => {
        if (!disposed) useInkViewerStore.getState().failModelOpen(ticket);
      };
      void inkJsonRequest("/api/ink/open", { file: primary.path }, target)
        .then(({ ok }) => {
          if (!ok) giveUp();
          else if (!disposed) useInkViewerStore.getState().acceptModelOpen(ticket);
        })
        .catch(giveUp);
    };

    const handleEngineState = (state: InkEngineStateSummary, streamTarget: InkApiTarget | null) => {
      receivedEngineState = true;
      statusRequestGeneration += 1;
      engineStartingSince = null;
      bootNoticeTimer = clearTimer(bootNoticeTimer);
      engineStallTimer = clearTimer(engineStallTimer);
      setRecoveryNotice((prev) =>
        prev && (prev.kind === "engine_starting" || prev.kind === "engine_error") ? null : prev,
      );
      const store = useInkViewerStore.getState();
      if (!engineStateBelongsToProject(state, projectRoot)) {
        // Engine is still on another project; drop any stale scene and keep syncing.
        dismissedBuildFailureRef.current = null;
        forgetScene();
        setStageError(null);
        store.clearSceneForProject(projectRoot);
        requestProjectSync(lastRequestedProjectRef, streamTarget, projectRoot);
        return;
      }
      store.settleModelOpen(state);
      // An engine that already had a model can come back deliberately empty
      // after repeated crashes. Let the user choose what to open next.
      if (state.fileAbs || state.file || store.openingModelPath) initialModelHandled = true;
      else autoOpenPrimaryModel(state, streamTarget);
      // Prune immediately on every SSE state frame so a same-chunk removal + re-add cannot
      // bypass React's effect diff and serve the removed overlay's stale payload.
      const overlaysPruned = pruneDecodedOverlays(
        refs,
        streamTarget,
        state.overlays ?? NO_OVERLAYS,
      );
      if (pendingFocus.current && pendingFocus.current.key !== engineBundleKey(state))
        discardCommand(pendingFocus);
      if (pendingPlayback.current && pendingPlayback.current.key !== engineBundleKey(state))
        discardCommand(pendingPlayback);
      store.setEngineState(state);
      // The engine sends full state frames. Repaint only a changed map for the scene on screen.
      const previous = store.engineState;
      if (
        loadedBundleKeyRef.current === engineBundleKey(state) &&
        (state.partColors || previous?.partColors || state.ghosting || previous?.ghosting) &&
        (!previous ||
          engineBundleKey(previous) !== loadedBundleKeyRef.current ||
          JSON.stringify(previous.partColors ?? {}) !== JSON.stringify(state.partColors ?? {}) ||
          JSON.stringify(inspectionKeep(previous)) !== JSON.stringify(inspectionKeep(state)))
      ) {
        syncPartOverrides(refs);
      }
      if (overlaysPruned) {
        queueMicrotask(() => {
          if (!disposed) void pushActiveOverlays(refs);
        });
      }
      store.setCheckTone(
        summarizeChecks(state.checks ?? [], state.checksState, checksCoverage(state.checksMeta))
          .tone,
      );
      // A swept parameter's `t` is a place along its sweep, not a moment of the routine: while one
      // is asked, or the scene shown was drawn along one, the routine's playhead stays put.
      if (
        typeof state.t === "number" &&
        Number.isFinite(state.t) &&
        state.t !== lastEngineTime &&
        !state.sweep &&
        !state.shownSweep
      ) {
        lastEngineTime = state.t;
        adoptEngineTime(refs, state.t, motionSpan(state, projectRoot));
      }
      // Nothing of this model to draw yet: an empty project, a first build, or another model
      // building or failing while the engine still serves the last one's scene under the new
      // file's name. Drop the previous scene at once, so it never stands in for this model.
      const stateModelPath = state.fileAbs || state.file || null;
      const renderable = showsOwnScene(state);
      if (!renderable) forgetScene();
      if (state.build?.state === "failed") {
        if (renderable) void bundles.loadEngineScene(state);
        const modelName = engineModelName(state);
        const failure: StageError = {
          kind: "build",
          title: modelName
            ? copyRef.current.buildFailedNamed(modelName)
            : copyRef.current.buildFailedTitle,
          detail: state.build.message?.trim() || null,
          modelName,
          modelPath: stateModelPath,
        };
        const failureKey = buildFailureKey(failure);
        if (dismissedBuildFailureRef.current?.key !== failureKey) {
          dismissedBuildFailureRef.current = null;
          setStageError((prev) => (sameStageError(prev, failure) ? prev : failure));
        }
        return;
      }
      const dismissed = dismissedBuildFailureRef.current;
      if (
        dismissed !== null &&
        (state.build?.state !== "building" ||
          (stateModelPath !== null && stateModelPath !== dismissed.modelPath))
      ) {
        dismissedBuildFailureRef.current = null;
      }
      setStageError((prev) => {
        if (prev?.kind === "build") return null;
        if (prev?.kind === "open" && isSamePath(prev.modelPath, stateModelPath)) return null;
        return prev;
      });
      if (!renderable) return;
      // During a rebuild the engine reports the requested target (often null). Compare
      // resolved models only, including a switch superseded before its download finishes.
      if (isInkBuildReady(state)) {
        if (
          !lastReady ||
          lastReady.instanceId !== state.instanceId ||
          lastReady.target !== (state.target ?? null) ||
          !isSamePath(lastReady.file, stateModelPath)
        ) {
          bundles.forgetFile();
        }
        lastReady = {
          instanceId: state.instanceId,
          target: state.target ?? null,
          file: stateModelPath,
        };
        if (state.instanceId) {
          // Keep each recent project's last good revision, never the scenes themselves.
          builtByEngine.delete(state.instanceId);
          builtByEngine.set(state.instanceId, {
            revision: state.bundleRevision,
            file: stateModelPath,
          });
          if (builtByEngine.size > 16) {
            const oldest = builtByEngine.keys().next().value;
            if (oldest !== undefined) builtByEngine.delete(oldest);
          }
        }
      } else if (
        state.refining === true &&
        lastReady &&
        loadedBundleKeyRef.current !== engineBundleKey(state) &&
        (lastReady.instanceId !== state.instanceId ||
          (state.target != null && state.target !== lastReady.target))
      ) {
        // A preview of another target or engine frames afresh; one of the same file keeps the view.
        bundles.forgetFile();
      }
      void bundles.loadEngineScene(state);
    };

    const pendingJobs = new Map<string, { job: PendingOverlayJob; timer: number | null }>();
    const earlyEvents = new Map<string, InkSseEventPayload>();
    const finishOverlayJob = (job: PendingOverlayJob, payload: InkSseEventPayload) => {
      if (!job.finish()) return;
      const latest = useInkViewerStore.getState();
      if (payload.type === "overlay_ready" && payload.overlay) {
        mergeOverlaySummary(payload.overlay);
        if (job.onReady) job.onReady(payload.overlay);
        else latest.setOverlaySelection(payload.overlay.id);
      } else if (!payload.cancelled && payload.error) {
        setStageError({
          kind: "overlay",
          title: copyRef.current.overlayFailedTitle,
          detail: payload.error,
        });
      }
    };

    const registerOverlayJob = (jobId: string, job: PendingOverlayJob) => {
      const early = earlyEvents.get(jobId);
      if (early) {
        earlyEvents.delete(jobId);
        finishOverlayJob(job, early);
        return;
      }
      // Verify has a three-minute server limit. Its final event is not replayed after a reconnect.
      const timer = job.verify
        ? window.setTimeout(() => {
            pendingJobs.delete(jobId);
            if (job.finish())
              setStageError({
                kind: "overlay",
                title: copyRef.current.overlayFailedTitle,
                detail: copyRef.current.connectionTimeout,
              });
          }, 210_000)
        : null;
      pendingJobs.set(jobId, { job, timer });
    };

    const settleOverlayJob = (payload: InkSseEventPayload) => {
      const jobId = payload.jobId;
      if (!jobId) return;
      const pending = pendingJobs.get(jobId);
      if (pending) {
        pendingJobs.delete(jobId);
        clearTimer(pending.timer);
        finishOverlayJob(pending.job, payload);
        return;
      }
      // Do not merge an unknown job's overlay: it may belong to a prior model whose HTTP 202 has
      // not arrived yet. Buffer briefly so our own 202 can still settle it if it belongs to this model.
      if (earlyEvents.size >= 16) {
        const oldest = earlyEvents.keys().next().value;
        if (oldest !== undefined) earlyEvents.delete(oldest);
      }
      earlyEvents.set(jobId, payload);
    };

    let inspections = 0;
    const inspect = (payload: InkSseEventPayload) => {
      const preceding = pendingFocus.current;
      if (preceding) preceding.captures++;
      inspections += 1;
      const beforeCapture = () => {
        if (
          preceding &&
          pendingFocus.current?.batch === preceding.batch &&
          preceding.key === loadedBundleKeyRef.current
        )
          preceding.apply(true);
      };
      const done = () => {
        inspections -= 1;
        if (preceding && --preceding.captures === 0 && pendingFocus.current !== preceding)
          preceding.decline();
        const pending = pendingFocus.current;
        if (disposed || inspections || !pending) return;
        if (pending.key === loadedBundleKeyRef.current && pending.key === shown.current.key)
          pending.apply();
      };
      void handleSnapshotRequest(payload, beforeCapture).then(done, done);
    };

    const connectStream = () => {
      if (disposed) return;
      eventsStream?.close();
      eventsStream = null;
      bundles.distrustDelta();
      const streamTarget = activeTargetRef.current;
      const stream = openInkEventsStream(streamTarget, {
        onOpen: () => {
          if (!disposed) setStageError(keepModelError);
        },
        onMessage: (message) => {
          if (disposed || eventsStream !== stream) return;
          if (message.event !== "ink") return;
          try {
            const payload = JSON.parse(message.data) as InkSseEventPayload;
            // A decline belongs to this subscription even when it is not the
            // current view. Never apply the successful reply's scene guard to it.
            const expires = performance.now() + 30_000;
            let declined = false;
            const decline = () => {
              if (payload.request_id == null || declined || performance.now() > expires) return;
              declined = true;
              void inkJsonRequest(
                "/api/ink/command-reply",
                {
                  kind: "declined",
                  request_id: payload.request_id,
                  bundle_revision: payload.bundle_revision,
                },
                streamTarget,
              ).catch(() => undefined);
            };
            if (isViewerControlEvent(payload)) {
              void answerViewerControl(
                payload,
                { refs, shown: () => shown.current, isDisposed },
                streamTarget,
              );
            } else if (payload.type === "state" && payload.state) {
              handleEngineState(payload.state, streamTarget);
            } else if (payload.type === "playhead_request") {
              // A read must never open a hidden view, seek, or replace a pending demonstration.
              const { engineState, sceneVisible, motion } = useInkViewerStore.getState();
              const reply =
                engineState && commandReply(payload, engineBundleKey(engineState), streamTarget);
              if (
                engineState &&
                reply?.canStart() &&
                sceneVisible &&
                motion.span &&
                payload.bundle_revision === engineState.bundleRevision &&
                (!payload.origin || payload.origin === shown.current.threadId)
              ) {
                reply.send({
                  kind: "playback",
                  playing: motion.playing,
                  t: motion.time,
                });
              } else decline();
            } else if (payload.type === "playback_command") {
              const viewer = useInkViewerStore.getState();
              const state = viewer.engineState;
              const { action } = payload;
              if (
                !state ||
                !showsOwnScene(state) ||
                payload.bundle_revision !== state.bundleRevision ||
                (action !== "play" &&
                  action !== "pause" &&
                  action !== "restart" &&
                  !(action === "seek" && Number.isFinite(payload.t))) ||
                (payload.request_id != null && document.hidden) ||
                shown.current.covered ||
                useInkMarkupStore.getState().active ||
                (payload.origin && payload.origin !== shown.current.threadId)
              )
                return decline();
              // An explicit demonstration from this chat can reveal its own stage.
              // Unlabelled clients cannot dismiss the chat or interrupt another conversation.
              if (!viewer.open && !viewer.waitingForDesign) {
                if (!payload.origin || (action !== "play" && action !== "restart"))
                  return decline();
                viewer.setOpen(true);
              }
              const key = engineBundleKey(state);
              // Play and pause only change the clock. Preserve any queued position
              // for this revision until its viewport is ready.
              const pending = pendingPlayback.current;
              let from = pending?.key === key ? pending.from : undefined;
              if (action === "restart") from = "start";
              if (action === "seek") from = payload.t ?? undefined;
              const playing = action === "play" || action === "restart";
              const reply = commandReply(payload, key, streamTarget);
              discardCommand(pendingPlayback);
              const command = {
                key,
                decline,
                playing,
                from,
                canStart: reply?.canStart,
                confirm: reply
                  ? (t: number) => reply.send({ kind: "playback", playing, t })
                  : undefined,
              };
              if (key === shown.current.key && key === loadedBundleKeyRef.current) {
                if (!applyPlaybackCommand(command, refs)) decline();
              } else pendingPlayback.current = command;
            } else if (payload.type === "camera_command") {
              const state = useInkViewerStore.getState().engineState;
              if (
                payload.bundle_revision != null &&
                payload.bundle_revision !== state?.bundleRevision
              )
                return decline();
              if (payload.request_id != null) {
                const viewer = useInkViewerStore.getState();
                if (
                  !state ||
                  !showsOwnScene(state) ||
                  document.hidden ||
                  shown.current.covered ||
                  useInkMarkupStore.getState().active ||
                  (payload.origin && payload.origin !== shown.current.threadId)
                )
                  return decline();
                if (!viewer.open && !viewer.waitingForDesign) {
                  if (!payload.origin) return decline();
                  viewer.setOpen(true);
                }
              }
              if (payload.request_id == null && stageActions.consumeWitnessEcho(payload)) return;
              // Another bot command can replace the final gesture, but an already
              // queued picture still needs its camera. User input cancels both.
              const batch = pendingFocus.current?.batch ?? Symbol();
              stopFollowing();
              stageActions.cancelPendingFocus();
              if (payload.focus && (!state || !showsOwnScene(state))) return;
              const key = state && engineBundleKey(state);
              const reply = key ? commandReply(payload, key, streamTarget) : undefined;
              let applied = false;
              let pointedPart: string | null | undefined;
              const apply = (beforeCapture = false) => {
                if (!beforeCapture && inspections) return;
                if (!beforeCapture) pendingFocus.current = null;
                if (!applied) {
                  if (reply && !reply.canStart()) {
                    if (!beforeCapture) decline();
                    return;
                  }
                  applied = true;
                  if (viewportRef.current) stopStageReframe(viewportRef.current);
                  applyCameraCommand(
                    viewportRef.current,
                    payload,
                    camera,
                    (part) => {
                      pointedPart = part;
                    },
                    reply
                      ? (pose) =>
                          reply.send(
                            typeof pose === "string"
                              ? { kind: pose }
                              : {
                                  kind: "camera",
                                  camera: pose,
                                  focus: payload.pose ? null : payload.focus,
                                  view: payload.pose ? null : payload.view,
                                },
                          )
                      : undefined,
                  );
                }
                if (!beforeCapture && pointedPart !== undefined) pointAt(pointedPart, payload);
              };
              // A picture reads the camera. Apply preceding focus before the
              // picture and start the gesture once the live view is back.
              if (
                key &&
                (inspections ||
                  ((payload.focus || payload.request_id != null) &&
                    (key !== loadedBundleKeyRef.current || key !== shown.current.key)))
              ) {
                pendingFocus.current = {
                  key,
                  batch,
                  apply,
                  captures: 0,
                  decline: () => {
                    if (!applied) decline();
                  },
                };
              } else apply();
            } else if (payload.type === "snapshot_request") {
              inspect(payload);
            } else if (
              (payload.type === "overlay_ready" && payload.overlay) ||
              payload.type === "overlay_failed"
            ) {
              settleOverlayJob(payload);
            }
          } catch {
            // Ignore malformed SSE frames.
          }
        },
        onError: () => {
          if (disposed || eventsStream !== stream) return;
          bundles.distrustDelta();
          inspectEngineStatusForRecovery(streamTarget);
        },
      });
      eventsStream = stream;
    };

    const stopCanvasCameraInput = listenForCanvasCameraInput(
      canvas,
      () => camera.reportLocalMove(),
      () => {
        camera.interrupt();
        stopFollowing();
        stageActions.cancelPendingFocus();
      },
    );

    const stageActions = createInkStageActions({
      refs,
      isDisposed,
      setStageError,
      clearOverlayError: () => setStageError((error) => (error?.kind === "overlay" ? null : error)),
      clearDismissedBuildFailure: () => {
        dismissedBuildFailureRef.current = null;
      },
      registerOverlayJob,
      verifyUnsupportedRef,
      postSelection: bundles.postSelection,
      syncCamera: (post) => {
        camera.interrupt();
        stopFollowing();
        camera.syncWhenSettled(post);
      },
      pointAt,
    });
    useInkViewerStore.getState().setActions(stageActions);

    const showWebGpuNotice = (notice: WebGpuNotice, detail: string) =>
      setRecoveryNotice(webGpuRecoveryNotice(copyRef.current, notice, detail));

    /** Frees a viewport whose GPU device is gone, so a reboot or Retry starts from nothing. */
    const teardownLostViewport = () => {
      bootGeneration += 1;
      cancelCamera();
      viewportRef.current?.destroy();
      viewportRef.current = null;
      loadedBundleKeyRef.current = null;
      bundles.distrustDelta();
      setLoadedScene(EMPTY_LOADED_VIEWPORT_SCENE);
      setLoadingBundle(false);
      pushedOverlayKeyRef.current = null;
      flowVisualActiveRef.current = false;
      refs.visualOverridesRef.current = null;
      bundles.cancel();
      rebootTimer = clearTimer(rebootTimer);
    };

    const onDeviceLost = () => {
      if (disposed) return;
      teardownLostViewport();
      if (deviceLossRetries >= MAX_DEVICE_LOSS_REBOOTS) {
        showWebGpuNotice("webGpuDeviceLost", copyRef.current.webGpuDeviceLost);
        return;
      }
      deviceLossRetries += 1;
      rebootTimer = window.setTimeout(() => {
        rebootTimer = null;
        if (!disposed) void bootViewport(true);
      }, 300 * deviceLossRetries);
    };

    const bootViewport = async (isReboot: boolean) => {
      if (typeof navigator === "undefined" || !("gpu" in navigator)) {
        showWebGpuNotice("webGpuUnavailable", copyRef.current.webGpuUnavailable);
        return;
      }
      bootGeneration += 1;
      const generation = bootGeneration;
      const superseded = () => disposed || generation !== bootGeneration;
      try {
        const handleOrTimeout = await bootInkViewport(canvas, {
          theme: resolvedThemeRef.current,
          onPick: (hit) => {
            if (!superseded()) handlePick(hit);
          },
          onSpaceMouseInput: (phase) => {
            if (superseded()) return;
            if (phase === "move") {
              camera.interrupt();
              stopFollowing();
              stageActions.cancelPendingFocus();
            } else {
              camera.reportLocalMove();
            }
          },
          onError: (message) => {
            if (superseded()) return;
            // Device loss arrives here too; it reboots the viewport instead of showing raw text.
            if (message.startsWith(DEVICE_LOST_PREFIX)) {
              onDeviceLost();
              return;
            }
            // A cascade of "invalid due to a previous error" keeps the first, more telling error.
            setStageError((prev) =>
              prev && message.includes("is invalid due to a previous error")
                ? prev
                : { kind: "webgpu", title: copyRef.current.webGpuErrorTitle, detail: message },
            );
          },
        });
        if (handleOrTimeout === "timeout") {
          if (superseded()) return;
          // A timed-out player can still report device loss before its late handle is freed.
          bootGeneration += 1;
          showWebGpuNotice("webGpuTimeout", copyRef.current.webGpuTimeout);
          return;
        }
        const handle = handleOrTimeout;
        if (superseded()) {
          handle.destroy();
          return;
        }
        viewportRef.current = handle;
        loadedBundleKeyRef.current = null;
        handle.setStudio(studioForTheme(resolvedThemeRef.current));
        adoptInkViewportQuality(handle);
        if (useInkViewerStore.getState().orthographic) handle.player.setOrthographic(true);
        adoptInkStageFraming(handle);
        useInkViewerStore
          .getState()
          .setJointRotationLive(viewportSupportsTransformOverrides(handle));
        setRecoveryNotice((prev) => (prev?.kind === "webgpu" ? null : prev));
        const st = useInkViewerStore.getState().engineState;
        if (st && showsOwnScene(st) && engineStateBelongsToProject(st, projectRoot)) {
          void bundles.loadEngineScene(st);
        }
        if (!isReboot && !eventsStream) {
          connectStream();
        }
      } catch (error) {
        if (!superseded()) showWebGpuNotice("webGpuInitFailed", formatInkError(error));
      }
    };

    retryViewportRef.current = () => {
      deviceLossRetries = 0;
      statusRequestGeneration += 1;
      // A restarted engine gets a fresh start window before a stall warns again.
      engineStartingSince = performance.now();
      engineStallTimer = clearTimer(engineStallTimer);
      setRecoveryNotice(null);
      if (!viewportRef.current && rebootTimer === null) {
        void bootViewport(false);
      }
      if (!eventsStream) {
        connectStream();
      }
    };

    retryStageErrorRef.current = (kind) => {
      setStageError(null);
      if (!viewportRef.current) {
        retryViewportRef.current?.();
      } else if (kind === "webgpu") {
        // A GPU error can leave the live viewport unusable, so Retry re-boots it from nothing.
        teardownLostViewport();
        void bootViewport(true);
      } else {
        const latest = useInkViewerStore.getState().engineState;
        if (latest && showsOwnScene(latest) && engineStateBelongsToProject(latest, projectRoot)) {
          void bundles.loadEngineScene(latest);
        }
      }
    };

    // Start SSE stream immediately alongside WebGPU init so engine diagnostics/errors surface even if WebGPU stalls.
    connectStream();
    bootNoticeTimer = window.setTimeout(() => {
      bootNoticeTimer = null;
      if (!disposed && !receivedEngineState) {
        inspectEngineStatusForRecovery();
      }
    }, ENGINE_BOOT_NOTICE_MS);
    void bootViewport(false);
    useInkMarkupStore.getState().setStageSource(() => {
      const viewport = viewportRef.current;
      return viewport ? { viewport, canvas } : null;
    });

    return () => {
      for (const { timer } of pendingJobs.values()) clearTimer(timer);
      disposed = true;
      retryViewportRef.current = null;
      retryStageErrorRef.current = null;
      bootNoticeTimer = clearTimer(bootNoticeTimer);
      engineStallTimer = clearTimer(engineStallTimer);
      cancelCamera();
      discardCommand(pendingPlayback);
      stageActions.dismissSceneNotes();
      stopCanvasCameraInput();
      rebootTimer = clearTimer(rebootTimer);
      bundles.cancel();
      eventsStream?.close();
      eventsStream = null;
      viewportRef.current?.destroy();
      viewportRef.current = null;
      loadedBundleKeyRef.current = null;
      bundles.forgetFile();
      forgetSceneRef.current = null;
      resetStageStores();
    };
  }, [
    activeTargetRef,
    flowVisualActiveRef,
    loadedBundleKeyRef,
    projectRoot,
    pushedOverlayKeyRef,
    refs,
    viewportRef,
  ]);

  useInkViewportQualitySync(viewportRef);

  // Keep studio preset synced with theme and trigger a crisp repaint when returning from modals.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- imperative viewport studio theme sync
  useEffect(() => {
    if (covered) return;
    viewportRef.current?.setStudio(studioForTheme(resolvedTheme));
  }, [covered, resolvedTheme, viewportRef]);

  return {
    canvasRef,
    pointAtRef,
    loadedScene,
    sceneRevision,
    loadingBundle,
    stageError,
    dismissStageError: () => {
      if (stageError?.kind === "build") {
        dismissedBuildFailureRef.current = {
          key: buildFailureKey(stageError),
          modelPath: stageError.modelPath ?? null,
        };
      }
      setStageError(null);
    },
    retryStageError: () => {
      if (stageError) retryStageErrorRef.current?.(stageError.kind);
    },
    recoveryNotice,
    dismissRecoveryNotice: () => setRecoveryNotice(null),
    retryViewport: () => retryViewportRef.current?.(),
  };
}
