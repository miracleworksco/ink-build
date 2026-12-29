import { useEffect, useRef, useState, type RefObject } from "react";

import {
  formatInkError,
  inkJsonRequest,
  isBeforeInkHomeSwitch,
  openInkEventsStream,
  type InkApiTarget,
  type InkEventsStreamHandle,
} from "../inkApi";
import { checksCoverage, isInkBuildReady } from "../inkEvidence.logic";
import { animateCamera } from "../inkStageFocus";
import { useInkMarkupStore } from "../InkMarkupOverlay";
import { holdViewForMarks } from "../inkMarkupCapture";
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
import { useInkSectionCutStore } from "../inkSectionCut";
import { useInkExportStore } from "../useInkExport";
import { useInkProcurementStore } from "../useInkProcurement";
import type { PartOverride, PickResult } from "../vendor/ink-viewport.js";
import { viewportSupportsTransformOverrides } from "./inkJoints.logic";
import { adoptInkViewportQuality, useInkViewportQualitySync } from "./inkViewportQuality";
import type { PointAt } from "./InkPartPointer";
import { adoptInkStageFraming, forgetSnapshotCamera, hasLiveFrame } from "./stageFrame";
import {
  adoptAgentHighlight,
  mergeOverlaySummary,
  pruneDecodedOverlays,
  pushActiveOverlays,
  setFlowLayer,
  syncPartOverrides,
  syncSlicePlane,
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
  SCENE_PROVES_GPU_MS,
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

/** The engine gives a sign of life every 15 s. A new stream starts from the scene it has now. */
const EVENTS_SILENT_MS = 20_000;

/** A connection is mostly back within a second of its end: only a longer loss is worth a word. */
const CONTACT_LOST_NOTICE_MS = 3_000;

const NO_JOINT_OVERRIDES: ReadonlyMap<string, PartOverride> = new Map();

function createInkStageRefs(activeTarget: InkApiTarget | null): InkStageRefs {
  return {
    viewportRef: { current: null },
    activeTargetRef: { current: activeTarget },
    loadedBundleKeyRef: { current: null },
    pushedOverlayKeyRef: { current: null },
    flowLayerRef: { current: null },
    decodedOverlaysRef: { current: new Map() },
    overlayPushGenerationRef: { current: 0 },
    jointOverridesRef: { current: NO_JOINT_OVERRIDES },
    motionFrameRef: { current: null },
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
 * Older engines can serve the last scene under another model's name. Remember what this
 * tab actually saw built across visits to Home.
 */
const builtByEngine = new Map<
  string,
  {
    readonly revision: InkEngineStateSummary["bundleRevision"];
    readonly file: string | null;
  }
>();

function showsOwnScene(state: InkEngineStateSummary): boolean {
  if (!hasRenderableScene(state)) return false;
  // A restarted engine can recover this file's drawing before the tab has seen it build.
  if (state.sceneForFile !== undefined) return state.sceneForFile;
  const lastBuilt = state.instanceId ? builtByEngine.get(state.instanceId) : undefined;
  return (
    isInkBuildReady(state) ||
    (state.refining === true && state.build?.state === "building") ||
    (lastBuilt !== undefined &&
      lastBuilt.revision === state.bundleRevision &&
      isSamePath(lastBuilt.file, state.fileAbs || state.file))
  );
}

function modelFailure(state: InkEngineStateSummary, copy: ViewportCopy): StageError {
  const modelName = engineModelName(state);
  return {
    kind: "build",
    savedDrawing: state.older === true && showsOwnScene(state),
    title: modelName ? copy.buildFailedNamed(modelName) : copy.buildFailedTitle,
    detail: state.build?.state === "failed" ? state.build.message?.trim() || null : null,
    modelName,
    modelPath: state.fileAbs || state.file || null,
  };
}

function sameStageError(a: StageError | null, b: StageError): boolean {
  return (
    a !== null &&
    a.kind === b.kind &&
    a.savedDrawing === b.savedDrawing &&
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
  readonly awaitingFrame: boolean;
  readonly stageError: StageError | null;
  readonly dismissStageError: () => void;
  /** Reloads the scene, or re-boots the 3D viewer, after a retryable stage error. */
  readonly retryStageError: () => void;
  readonly recoveryNotice: ViewportRecoveryNotice | null;
  /** The engine has not been heard since its last connection ended: what is shown may be old. */
  readonly contactLost: boolean;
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
  const { viewportRef, activeTargetRef, loadedBundleKeyRef, pushedOverlayKeyRef } = refs;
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
  const [awaitingFrame, setAwaitingFrame] = useState(false);
  const [stageError, setStageError] = useState<StageError | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<ViewportRecoveryNotice | null>(null);
  const [contactLost, setContactLost] = useState(false);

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
      viewer.actions.dismissSceneNotes();
      viewer.clearInspection();
      // Unsent marks and their undo were for the bot they were drawn for.
      useInkMarkupStore.getState().reset();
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
    /** The model the engine last had open, and which engine that was. */
    let lastOpen: { readonly path: string; readonly instanceId: string } | null = null;
    /** The engine was seen failed since then, so a model may be what brings it down. */
    let engineFailed = false;
    let eventsStream: InkEventsStreamHandle | null = null;
    let rebootTimer: number | null = null;
    let bootNoticeTimer: number | null = null;
    let engineStallTimer: number | null = null;
    let contactLostTimer: number | null = null;
    /** When the engine was last seen starting (mount counts); null once it is up. */
    let engineStartingSince: number | null = performance.now();
    /** Bumps whenever SSE proves the engine live or a newer check starts, dropping stale status replies. */
    let statusRequestGeneration = 0;
    let receivedEngineState = false;
    /** Device losses since a scene last stayed up; reset by one that did or a manual Retry. */
    let deviceLossRetries = 0;
    // Uploading a scene can finish well before the first frame that can answer a click.
    // Track that separately so the next download and camera commands never wait on drawing.
    let drawing = false;
    const noteDrawing = (pending: boolean) => {
      if (drawing === pending) return;
      drawing = pending;
      setAwaitingFrame(pending);
    };
    /** When this viewport's scene was last loaded; null before its first. */
    let sceneShownAt: number | null = null;
    /** Bumps per boot and per teardown, so a superseded viewport's callbacks are ignored. */
    let bootGeneration = 0;
    let lastEngineTime: number | null = null;
    // Same-file reloads can preserve the camera even on engines without a stable instance ID.
    // Only identified engines can establish scene ownership beyond this stage.
    interface ShownModel {
      readonly instanceId: string | undefined;
      readonly target: string | null;
      readonly file: string | null;
    }
    let lastReady: ShownModel | null = null;
    /** The model whose previews are shown, until it is ready: its exact scene is theirs, refined. */
    let previewed: ShownModel | null = null;
    const sameFile = (a: ShownModel | null, b: ShownModel): a is ShownModel =>
      a !== null && a.instanceId === b.instanceId && isSamePath(a.file, b.file);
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
    let cameraMoved = false;
    const stopFollowing = () => {
      cameraMoved = true;
      // An inspection retains its own camera until its capture settles.
      if (pendingFocus.current?.captures) pendingFocus.current = null;
      else discardCommand(pendingFocus);
      framedBounds = null;
      if (viewportRef.current) forgetSnapshotCamera(viewportRef.current);
    };
    const bundles = createBundleLoader({
      refs,
      projectRoot,
      isDisposed,
      setLoadingBundle,
      setLoadedScene,
      bumpSceneRevision: () => setSceneRevision((revision) => revision + 1),
      onNewModel: () => {
        cameraMoved = false;
      },
      cameraMoved: () => cameraMoved,
      onSceneShown: (freshModel) => {
        sceneShownAt = performance.now();
        noteDrawing(true);
        setStageError(keepModelError);
        const viewport = viewportRef.current;
        if (freshModel) {
          stageActions.dismissSceneNotes();
          camera.cancel();
          camera.syncWhenSettled(true);
          framedBounds = pendingFocus.current || cameraMoved ? null : readSceneBounds(viewport);
        } else {
          stageActions.dismissUndo();
        }
        if (!freshModel && framedBounds && useInkMarkupStore.getState().strokes.length === 0) {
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
        // Dismissing the error must not uncover an incomplete picture or wait for a failed upload.
        noteDrawing(false);
        const intact = loadedBundleKeyRef.current;
        setLoadedScene((scene) => (intact && !scene.partial ? scene : EMPTY_LOADED_VIEWPORT_SCENE));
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
      adoptAgentHighlight(refs);
      pushedOverlayKeyRef.current = null;
      noteDrawing(false);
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
        // The player restores the section it saved, even if that one closed mid-capture.
        if (payload.bundle_url != null || payload.slice) syncSlicePlane(refs);
        if (payload.bundle_url != null) {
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
      // (A dead connection gives no answer, and a browser has six to a server.)
      void inkJsonRequest("/api/ink/status", undefined, resolved, { timeoutMs: 5_000 })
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
          if (status.bootState === "failed") engineFailed = true;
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
      setFlowLayer(refs, null);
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
    // session so a model that will not open never loops. One Home has just opened is to come: Home
    // names its model, and the first on the engine's list may be another.
    const autoOpenPrimaryModel = (state: InkEngineStateSummary, target: InkApiTarget | null) => {
      const buildState = state.build?.state;
      if (initialModelHandled || buildState === "building" || buildState === "failed") return;
      if (isBeforeInkHomeSwitch(state, target)) return;
      const primary = scopeCatalogToProject(state.catalog ?? [], projectRoot)[0];
      if (!primary) return;
      initialModelHandled = true;
      openUnasked(primary.path, target);
    };

    const openUnasked = (file: string, target: InkApiTarget | null) => {
      const ticket = useInkViewerStore.getState().beginModelOpen(file);
      const giveUp = () => {
        if (!disposed) useInkViewerStore.getState().failModelOpen(ticket);
      };
      void inkJsonRequest("/api/ink/open", { file }, target)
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
      contactLostTimer = clearTimer(contactLostTimer);
      setContactLost(false);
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
      const openPath = state.fileAbs || state.file;
      if (openPath || store.openingModelPath) {
        initialModelHandled = true;
        if (openPath) {
          engineFailed = false;
          lastOpen = state.instanceId ? { path: openPath, instanceId: state.instanceId } : null;
        }
      } else if (lastOpen && state.instanceId && state.instanceId !== lastOpen.instanceId) {
        // A restarted server starts its engine empty: bring back the model that was on the stage.
        // One that comes back empty after failing did so deliberately, so the user chooses.
        const { path } = lastOpen;
        lastOpen = null;
        if (!engineFailed) openUnasked(path, streamTarget);
      } else autoOpenPrimaryModel(state, streamTarget);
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
        const failure = modelFailure(state, copyRef.current);
        const failureKey = buildFailureKey(failure);
        if (failure.savedDrawing || dismissedBuildFailureRef.current?.key !== failureKey) {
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
      const model: ShownModel = {
        instanceId: state.instanceId,
        target: state.target ?? null,
        file: stateModelPath,
      };
      if (isInkBuildReady(state)) {
        // A model first seen by its previews keeps the camera and takes its exact scene as a patch.
        // (They name only the target asked for: null for the file's own, which is resolved by now.)
        const refined =
          sameFile(previewed, model) &&
          (previewed.target === null || previewed.target === model.target);
        const shown = sameFile(lastReady, model) && lastReady.target === model.target;
        if (!shown && !refined) bundles.forgetFile();
        lastReady = model;
        previewed = null;
        if (state.instanceId && state.sceneForFile === undefined) {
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
      if (state.refining === true) previewed = model;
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
        silentMs: EVENTS_SILENT_MS,
        onOpen: (doubtedAt) => {
          if (disposed) return;
          bundles.distrustDelta();
          if (doubtedAt !== null) bundles.askAgain(doubtedAt);
          setStageError(keepModelError);
        },
        onSilent: () => {
          if (disposed || eventsStream !== stream) return;
          inspectEngineStatusForRecovery(streamTarget);
          setContactLost(true);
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
              const viewer = useInkViewerStore.getState();
              const reveal = payload.request_id != null && !viewer.open && !viewer.waitingForDesign;
              if (
                payload.request_id != null &&
                (!state ||
                  !showsOwnScene(state) ||
                  document.hidden ||
                  shown.current.covered ||
                  useInkMarkupStore.getState().active ||
                  (payload.origin && payload.origin !== shown.current.threadId) ||
                  (reveal && !payload.origin))
              )
                return decline();
              if (payload.request_id == null && stageActions.consumeWitnessEcho(payload)) return;
              const key = state && engineBundleKey(state);
              const waits =
                key &&
                (inspections ||
                  ((payload.focus || payload.request_id != null) &&
                    (key !== loadedBundleKeyRef.current || key !== shown.current.key)));
              // Unsent marks outlast Drawing. A refused command changes nothing else here; one
              // that waits asks again when it runs, since its scene may retire the marks.
              if (!waits && holdViewForMarks()) return decline();
              if (reveal) viewer.setOpen(true);
              // Another bot command can replace the final gesture, but an already
              // queued picture still needs its camera. User input cancels both.
              const batch = pendingFocus.current?.batch ?? Symbol();
              stopFollowing();
              stageActions.cancelPendingFocus();
              if (payload.focus && (!state || !showsOwnScene(state))) return;
              const reply = key ? commandReply(payload, key, streamTarget) : undefined;
              let applied = false;
              let pointedPart: string | null | undefined;
              const apply = (beforeCapture = false) => {
                if (!beforeCapture && inspections) return;
                if (!beforeCapture) pendingFocus.current = null;
                if (!applied) {
                  if ((reply && !reply.canStart()) || holdViewForMarks()) {
                    if (!beforeCapture) decline();
                    return;
                  }
                  applied = true;
                  if (viewportRef.current) forgetSnapshotCamera(viewportRef.current);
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
              if (waits) {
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
          // Repeated disconnects must not postpone the notice.
          if (contactLostTimer === null) {
            contactLostTimer = window.setTimeout(
              () => setContactLost(true),
              CONTACT_LOST_NOTICE_MS,
            );
          }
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
      if (viewportRef.current) bundles.keepCamera(viewportRef.current);
      viewportRef.current?.destroy();
      viewportRef.current = null;
      loadedBundleKeyRef.current = null;
      adoptAgentHighlight(refs);
      bundles.distrustDelta();
      noteDrawing(false);
      setLoadedScene(EMPTY_LOADED_VIEWPORT_SCENE);
      setLoadingBundle(false);
      pushedOverlayKeyRef.current = null;
      refs.flowLayerRef.current = null;
      bundles.cancel();
      rebootTimer = clearTimer(rebootTimer);
    };

    /** False once it has been tried often enough. */
    const bootAgainSoon = () => {
      if (deviceLossRetries >= MAX_DEVICE_LOSS_REBOOTS) return false;
      deviceLossRetries += 1;
      rebootTimer = window.setTimeout(() => {
        rebootTimer = null;
        if (!disposed) void bootViewport(true);
      }, 300 * deviceLossRetries);
      return true;
    };

    const onDeviceLost = () => {
      if (disposed) return;
      // Only a scene that stayed up proves the GPU works, not one that loaded: where the first
      // picture itself kills the device, each reboot loads the whole scene again, twice a second.
      if (sceneShownAt !== null && performance.now() - sceneShownAt > SCENE_PROVES_GPU_MS)
        deviceLossRetries = 0;
      sceneShownAt = null;
      teardownLostViewport();
      if (!bootAgainSoon()) showWebGpuNotice("webGpuDeviceLost", copyRef.current.webGpuDeviceLost);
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
          // Starting playback calls setPlaying(false), waking the clock for the first host tick.
          canSleep: () => !drawing && refs.motionFrameRef.current === null,
          onFrame: (now) => {
            if (superseded()) return;
            const viewport = viewportRef.current;
            if (drawing && viewport && loadedBundleKeyRef.current && hasLiveFrame(viewport)) {
              noteDrawing(false);
            }
            refs.motionFrameRef.current?.(now);
          },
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
          onUndrawn: (paths) => {
            if (!superseded()) stageActions.noteUndrawn(paths);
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
        handle.player.orbitZoomSurface = true;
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
        // (A device lost while the viewport is made fails it with whatever was being made then.)
        if (!superseded() && !bootAgainSoon())
          showWebGpuNotice("webGpuInitFailed", formatInkError(error));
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
    // Strict Mode immediately tears down the first mount. Its late GPU cleanup
    // would unconfigure the same canvas the surviving viewer has just acquired.
    queueMicrotask(() => {
      if (!disposed) void bootViewport(false);
    });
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
      contactLostTimer = clearTimer(contactLostTimer);
      setContactLost(false);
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
  }, [activeTargetRef, loadedBundleKeyRef, projectRoot, pushedOverlayKeyRef, refs, viewportRef]);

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
    awaitingFrame,
    // Dismissing an unrelated error must not leave a saved picture looking current.
    stageError:
      stageError ??
      (engineState?.older &&
      engineState.build?.state === "failed" &&
      engineStateBelongsToProject(engineState, projectRoot) &&
      showsOwnScene(engineState)
        ? modelFailure(engineState, copy)
        : null),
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
    contactLost,
    dismissRecoveryNotice: () => setRecoveryNotice(null),
    retryViewport: () => retryViewportRef.current?.(),
  };
}
