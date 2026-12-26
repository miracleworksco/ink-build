import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { BoxIcon } from "lucide-react";
import { useEffect, useLayoutEffect, type ReactNode } from "react";

import { WorkspaceFileDropOverlay } from "../components/chat/TimelineOverlays";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { useTheme } from "../hooks/useTheme";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { INK_UI_FEATURES } from "./features";
import { inkApiTarget } from "./inkApi";
import { InkMarkupCanvas, InkMarkupControls, useInkMarkupStore } from "./InkMarkupOverlay";
import { holdViewForMarks } from "./inkMarkupCapture";
import { marksHoldView } from "./inkMarkupStore";
import { useToolLane } from "./InkSelectionPill";
import { InkMeasureOverlay, InkMeasureReadout, useInkPicking } from "./InkMeasureOverlay";
import { selectedIndices } from "./inkMeasure.logic";
import { InkModelLoadingBar } from "./InkModelLoadingBar";
import { normalizeBuildProgress } from "./inkModelLoading.logic";
import { motionSpan } from "./inkMotion.logic";
import {
  resolveInkStageSession,
  resolveProjectSceneVisibility,
  type InkStageSession,
} from "./inkProjectsHome.logic";
import { useInkSectionCutStore } from "./inkSectionCut";
import { InkSectionCutBar } from "./InkSectionCutBar";
import { InkStepFiles } from "./InkStepFiles";
import { InkExplodeBar } from "./InkExplodeBar";
import { getInkStarterPrompts } from "./inkStarterPrompts";
import { InkViewCube } from "./InkViewCube";
import { useActiveInkProject } from "./useActiveInkProject";
import { stageBackdropColor } from "./workshopBotArt";
import { InkPartPointer, useStageBot, type StageBot } from "./viewer/InkPartPointer";
import { resolvePart } from "./inkStageFocus";
import { engineBundleKey, readViewportCameraPose, type InkStageRefs } from "./viewer/types";
import { playerFrame } from "./viewer/viewportPlayer";
import { cameraPoseMoved } from "./inkMarkup.logic";
import type { ViewportHandle } from "./vendor/ink-viewport.js";
import { InkContactLostCard, InkStageRecoveryBanner } from "./viewer/InkStageRecoveryBanner";
import { engineModelName } from "./viewer/stageActions";
import { INK_STAGE_X, ownCamera, useInkStageFraming } from "./viewer/stageFrame";
import { InkCanvasMenu } from "./viewer/InkCanvasMenu";
import { InkModeHud } from "./viewer/InkModeHud";
import { partTrips, type PartTrip } from "./viewer/partTrips";
import {
  syncPartOverrides,
  useInkAvailableStudiesSync,
  useInkOverlayPush,
} from "./viewer/overlayController";
import { useInkJointsController } from "./viewer/useInkJointsController";
import { useInkParamsController } from "./viewer/useInkParamsController";
import { useInkMotionController } from "./viewer/useInkMotionController";
import { useInkSectionCutController } from "./viewer/useInkSectionCutController";
import { useInkExplodeController } from "./viewer/useInkExplodeController";
import { useInkStageRefs, useInkViewportLifecycle } from "./viewer/useInkViewportLifecycle";
import { matchesPartPath, useInkViewerStore, type InspectPart } from "./viewer/viewerStore";
import { useViewerFileDrop, type InkFileDropZone } from "./inkFileDrop";
import { INK_INSET_FOCUS_RING } from "./inkFocus";

export {
  InkChatShadeToggle,
  InkStagePane,
  useInkThreadDetailsSection,
  type InkThreadDetailsSection,
} from "./viewer/InkStageChrome";
export { useInkViewerStore } from "./viewer/viewerStore";

/**
 * Full-window 3D WebGPU world mounted at the root of AppSidebarLayout so both sidebars, the top
 * bar, the chat shade, and the docked prompt box all float as glass layers over one backdrop.
 */
export function InkStageWorld() {
  if (!INK_UI_FEATURES.stageBackdrop) {
    return null;
  }
  return <InkStageWorldSurface />;
}

function InkStageWorldSurface() {
  const { resolvedTheme } = useTheme();
  const { modalOpen, shownTarget } = useShownThreadRouteTarget();
  const { activeProject, routeThread, routeDraft } = useActiveInkProject();
  const bot = useStageBot(activeProject, routeThread?.id);
  const fileDrop = useViewerFileDrop();
  const session = resolveInkStageSession({
    hasShownTarget: shownTarget !== null,
    routeProjectResolved: shownTarget?.kind !== "server" || routeThread !== null,
    activeProject,
  });
  return (
    <InkStageWorldSession
      bot={bot}
      threadId={routeThread?.id ?? routeDraft?.threadId ?? null}
      session={session}
      covered={modalOpen}
      fileDrop={fileDrop}
      resolvedTheme={resolvedTheme}
    />
  );
}

/**
 * The live stage for one project session, or just its backdrop outside a project. A new session
 * key unmounts the previous stage, which destroys its WebGPU viewport and event stream.
 */
export function InkStageWorldSession({
  session,
  bot = null,
  threadId,
  covered,
  fileDrop,
  resolvedTheme,
}: {
  readonly bot?: StageBot;
  readonly threadId?: string | null;
  readonly session: InkStageSession<EnvironmentId> | null;
  readonly covered: boolean;
  readonly fileDrop?: InkFileDropZone | undefined;
  readonly resolvedTheme: string;
}) {
  if (!session) {
    return (
      <div
        data-ink-stage="idle"
        className="fixed inset-0 z-0 overflow-hidden"
        style={{ backgroundColor: stageBackdropColor(resolvedTheme) }}
      >
        <div aria-hidden="true" className="absolute inset-0 surface-grain bg-background" />
      </div>
    );
  }
  return (
    <InkStageWorldActive
      key={session.key}
      bot={bot}
      threadId={threadId === undefined ? (bot?.threadId ?? null) : threadId}
      session={session}
      covered={covered}
      fileDrop={fileDrop}
      resolvedTheme={resolvedTheme}
    />
  );
}

/** How often a part's flight is checked for having come to rest. */
const CAMERA_SETTLE_MS = 120;

function openModelFile(): string | null {
  const state = useInkViewerStore.getState().engineState;
  return state?.fileAbs || state?.file || null;
}

function cameraSettling(viewport: ViewportHandle): boolean {
  const frame = playerFrame(viewport.player);
  return Boolean(frame?.fly || frame?.zoomLeft);
}

/** Flies home once the detail has really closed; an inspection in the same commit cancels it. */
function scheduleHome(refs: InkStageRefs, trip: PartTrip) {
  window.clearTimeout(trip.timer);
  trip.timer = window.setTimeout(() => {
    if (partTrips.get(refs) !== trip) return;
    partTrips.delete(refs);
    if (marksHoldView()) return;
    const shown = refs.viewportRef.current;
    const now = readViewportCameraPose(shown);
    if (!shown || !now || refs.loadedBundleKeyRef.current === null) return;
    if (openModelFile() !== trip.model) return;
    // After the flight landed, any move, even one still easing, is the person's own.
    if (trip.landed && (cameraSettling(shown) || cameraPoseMoved(trip.landed, now))) return;
    const { actions } = useInkViewerStore.getState();
    if (trip.whole) actions.frameParts([]);
    else actions.showCameraPose(trip.home);
  }, 0);
}

/** Only inspect a placement against the model actually on screen. A loading stage waits
 * for the new bundle instead of applying a stale selection to the previous one. */
export function usePartInspection(
  refs: InkStageRefs,
  bundle: string | null,
  sceneRevision: number,
) {
  // Marks belong to the view they were drawn on, so a part opened over them waits until they are
  // attached or cleared. One already showing when the first mark lands stays.
  const held = useInkMarkupStore(marksHoldView);
  const nothingShown = useInkViewerStore((state) => state.inspected === null);
  const waiting = held && nothingShown;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind the Parts panel to the current imperative viewport for this scene only
  useLayoutEffect(() => {
    const inspectPart: InspectPart = (query, name, focus) => {
      // A trip home still pending waits for what this inspection finds.
      const before = partTrips.get(refs);
      if (before) window.clearTimeout(before.timer);
      const resumeTrip = () => {
        if (before && partTrips.get(refs) === before) scheduleHome(refs, before);
      };
      const viewport = refs.viewportRef.current;
      // A rebuild downloading, or a cover over the stage, keeps the trip for the bundle to come.
      if (!viewport || !bundle || refs.loadedBundleKeyRef.current !== bundle) return resumeTrip;
      if (holdViewForMarks()) return resumeTrip;
      const { player } = viewport;
      const found = resolvePart(player, query);
      // With nothing to show, a detail that was showing a part flies home.
      if (!found) {
        resumeTrip();
        return;
      }
      const home = before?.home ?? readViewportCameraPose(viewport);
      const whole = before?.whole ?? ownCamera(viewport) === null;
      const model = before?.model ?? openModelFile();
      partTrips.delete(refs);
      focus(found.candidate);
      const away: PartTrip | null = home ? { home, whole, model, landed: null, timer: 0 } : null;
      if (away) partTrips.set(refs, away);
      const watchLanding = () => {
        const shown = refs.viewportRef.current;
        if (!away || partTrips.get(refs) !== away || !shown) return;
        if (cameraSettling(shown)) away.timer = window.setTimeout(watchLanding, CAMERA_SETTLE_MS);
        else away.landed = readViewportCameraPose(shown);
      };
      if (away) away.timer = window.setTimeout(watchLanding, CAMERA_SETTLE_MS);
      const paths = player.getInstancePaths();
      const inspected = { name, paths: found.instances.flatMap((index) => paths[index] ?? []) };
      const show = (next: typeof inspected | null) => {
        useInkViewerStore.setState({ inspected: next });
        syncPartOverrides(refs);
      };
      show(inspected);
      return () => {
        // Stepping to another placement inspects again before this fires, and keeps the trip.
        if (away && partTrips.get(refs) === away) scheduleHome(refs, away);
        if (useInkViewerStore.getState().inspected === inspected) show(null);
      };
    };
    const inspectParts = (placements: readonly string[], name: string) => {
      const viewport = refs.viewportRef.current;
      if (!viewport || !bundle || refs.loadedBundleKeyRef.current !== bundle) return;
      if (!placements.length || holdViewForMarks()) return;
      // BOM placements are paths. A fuzzy search for a missing screw-1 could show screw-10.
      const paths = viewport.player.getInstancePaths();
      const instances = paths.flatMap((path, index) =>
        placements.some((placement) => matchesPartPath(placement, path)) ? [index] : [],
      );
      if (!instances.length) return;
      const inspected = { name, paths: instances.map((index) => paths[index]!) };
      // Keep the pick, but leave isolation if it would fade any of this part's placements.
      const { isolated, selectedParts } = useInkViewerStore.getState();
      const kept = isolated && new Set(selectedIndices(viewport.player, selectedParts));
      useInkViewerStore.setState({
        inspected,
        isolated: kept && instances.every((index) => kept.has(index)),
      });
      syncPartOverrides(refs);
      // Borrow only the outline. A real pick always takes priority and survives Back.
      const outline = !useInkViewerStore.getState().selectedPart;
      if (outline) viewport.selectInstances(instances);
      return () => {
        const current = useInkViewerStore.getState();
        if (current.inspected !== inspected) return;
        if (
          outline &&
          !current.selectedPart &&
          refs.viewportRef.current === viewport &&
          refs.loadedBundleKeyRef.current === bundle
        ) {
          viewport.selectInstances([]);
        }
        useInkViewerStore.setState({ inspected: null });
        syncPartOverrides(refs);
      };
    };
    useInkViewerStore.setState({ inspectPart, inspectParts });
    return () => {
      if (useInkViewerStore.getState().inspectPart === inspectPart)
        useInkViewerStore.setState({ inspectPart: null, inspectParts: null });
    };
  }, [
    refs,
    bundle,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a replacement viewport can reload the same bundle, and a part that waited for marks shows once they go
    sceneRevision,
    waiting,
  ]);
}

function InkStageWorldActive({
  session,
  bot = null,
  threadId,
  covered,
  fileDrop,
  resolvedTheme,
}: {
  readonly bot?: StageBot;
  readonly threadId: string | null;
  readonly session: InkStageSession<EnvironmentId>;
  /** A modal page (Settings, Usage) covers the stage; the WebGPU context stays alive beneath. */
  readonly covered: boolean;
  readonly fileDrop?: InkFileDropZone | undefined;
  readonly resolvedTheme: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { projectRoot } = session;
  const activeTarget = inkApiTarget(session.environmentId, session.projectId);
  const refs = useInkStageRefs(activeTarget);

  const panelCoversStage = useRightPanelStore((state) => {
    if (!threadId) return false;
    const panel = selectThreadRightPanelState(
      state.byThreadKey,
      scopeThreadRef(session.environmentId, ThreadId.make(threadId)),
    );
    return panel.isOpen && panel.maximized === true;
  });
  const stageActive = useInkViewerStore((state) => state.open) && !panelCoversStage;
  const engineState = useInkViewerStore((state) => state.engineState);
  const openingModelPath = useInkViewerStore((state) => state.openingModelPath);
  const measuring = useInkViewerStore((s) => s.measuring);
  const points = useInkViewerStore((s) => s.measurePoints);
  const anchors = useInkViewerStore((s) => s.measureAnchors);
  const selectedPart = useInkViewerStore((state) => state.selectedPart);
  const askAboutPart = useInkViewerStore((state) => state.askAboutPart);
  const stageActions = useInkViewerStore((state) => state.actions);
  const markupActive = useInkMarkupStore((state) => state.active);
  const markupStrokeCount = useInkMarkupStore((state) => state.strokes.length);

  const {
    canvasRef,
    pointAtRef,
    loadedScene,
    sceneRevision,
    loadingBundle,
    awaitingFrame,
    stageError,
    dismissStageError,
    retryStageError,
    recoveryNotice,
    contactLost,
    dismissRecoveryNotice,
    retryViewport,
  } = useInkViewportLifecycle({
    refs,
    projectRoot,
    covered,
    resolvedTheme,
    engineState,
    threadId,
  });

  const { scopedEngineState, canvasVisible, showEmptyPrompt } = resolveProjectSceneVisibility({
    engineState,
    loadedScene,
    activeProjectRoot: projectRoot,
    covered,
  });
  // The camera has a vertical field of view. While the GPU finishes an older
  // frame, fit it by height, even when a browser sidebar makes the window wider.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- match canvas CSS to the GPU backing image until a resized frame arrives
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const fit = () => {
      canvas.style.objectFit =
        canvas.clientWidth * canvas.height > canvas.clientHeight * canvas.width
          ? "contain"
          : "cover";
    };
    const stopResize = observeResize(canvas, fit);
    const backing = new MutationObserver(fit);
    backing.observe(canvas, { attributes: true, attributeFilter: ["width", "height"] });
    fit();
    return () => {
      stopResize();
      backing.disconnect();
      canvas.style.removeProperty("object-fit");
    };
  }, [canvasRef]);
  const stageBoundsRef = useInkStageFraming(refs.viewportRef);
  const engineFileAbs = scopedEngineState?.fileAbs ?? null;
  const engineBundleRevision = scopedEngineState?.bundleRevision ?? null;
  usePartInspection(
    refs,
    canvasVisible &&
      !openingModelPath &&
      scopedEngineState &&
      loadedScene.bundleKey === engineBundleKey(scopedEngineState)
      ? loadedScene.bundleKey
      : null,
    sceneRevision,
  );
  useInkOverlayPush(refs, sceneRevision);
  useInkAvailableStudiesSync(
    activeTarget,
    engineFileAbs,
    engineBundleRevision,
    scopedEngineState?.studies,
  );

  const resolvedTarget = useInkViewerStore((state) => state.resolvedTarget);
  const poseFile = engineFileAbs || scopedEngineState?.file;
  const poseSceneKey = poseFile
    ? [session.key, scopedEngineState?.instanceId, poseFile, resolvedTarget].join("\0")
    : null;
  const visibleMotionSpan = canvasVisible ? motionSpan(engineState, projectRoot) : null;
  useInkPicking(
    refs,
    canvasRef,
    stageActive && !covered && canvasVisible && !openingModelPath,
    sceneRevision,
    markupActive,
    threadId,
  );
  useInkMotionController({
    refs,
    covered: covered || panelCoversStage,
    stageActive,
    canvasVisible,
    markupActive,
    motionSceneKey: poseSceneKey,
    visibleMotionSpan,
  });
  useInkJointsController({
    refs,
    target: activeTarget,
    sceneKey: poseSceneKey,
    engineBundleRevision,
    sceneRevision,
  });
  useInkParamsController({ refs, target: activeTarget });
  useInkSectionCutController({ refs, sceneKey: poseSceneKey, sceneRevision });
  useInkExplodeController({ refs, sceneKey: poseSceneKey, sceneRevision });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the derived scene-on-screen flag to joint controls in the Inspector
  useEffect(() => {
    useInkViewerStore.getState().setSceneVisible(canvasVisible);
  }, [canvasVisible]);

  /** Markup only makes sense over the live model: stage open, uncovered, scene on screen. */
  const markupOnStage = stageActive && !covered && canvasVisible;
  // The primary model being auto-opened reads as building, so "No model" never flashes.
  const openingModel =
    openingModelPath !== null && !(scopedEngineState?.fileAbs || scopedEngineState?.file);
  const modelBuilding = scopedEngineState?.build?.state === "building" || openingModel;
  const errorShown = Boolean(stageError || recoveryNotice);
  const showCube = markupOnStage && !markupActive && !errorShown;
  const canPoint =
    canvasVisible &&
    !markupActive &&
    !markupStrokeCount &&
    !openingModelPath &&
    !loadingBundle &&
    !modelBuilding &&
    !errorShown &&
    scopedEngineState &&
    loadedScene.bundleKey === engineBundleKey(scopedEngineState);

  return (
    // Publishes the unobstructed stage's horizontal bounds to the fixed overlays below.
    <div
      ref={stageBoundsRef}
      data-ink-stage-bounds=""
      className="contents"
      inert={panelCoversStage}
      {...(stageActive && !covered ? fileDrop?.handlers : null)}
    >
      {/* Full-window persistent 3D world (soft rack-focus blur + full-window veil behind lighter sidebars & chat) */}
      <div
        className="fixed inset-0 z-0 overflow-hidden"
        data-ink-stage="active"
        style={{ backgroundColor: stageBackdropColor(resolvedTheme) }}
      >
        <div
          // Inert behind the chat: the canvas gives up focus, so typing reaches the message box.
          inert={!stageActive}
          className={cn(
            "absolute inset-0 [[data-panel-animations=true]_&]:motion-safe:transition-[filter] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
            stageActive ? "pointer-events-auto" : "pointer-events-none",
            stageActive ? "blur-none" : "blur-xl",
            !canvasVisible && "invisible",
          )}
        >
          <canvas
            ref={canvasRef}
            tabIndex={-1}
            aria-label={gt`3D viewer`}
            data-ink-model-canvas=""
            className={cn(
              "block h-full w-full touch-none object-cover outline-none",
              measuring && "cursor-crosshair",
            )}
          />
        </div>
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-0 surface-grain [[data-panel-animations=true]_&]:motion-safe:transition-opacity [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
            covered
              ? "bg-background opacity-100"
              : stageActive
                ? "bg-background/68 opacity-0"
                : "bg-background/68 opacity-100",
          )}
        />
        {measuring && markupOnStage ? (
          <InkMeasureOverlay points={points} anchors={anchors} viewportRef={refs.viewportRef} />
        ) : null}
        {bot && canPoint ? (
          <InkPartPointer
            key={`${bot.threadId}:${bot.character}:${bot.accent}:${sceneRevision}`}
            ref={pointAtRef}
            bot={bot}
            active={stageActive}
          />
        ) : null}
        {markupOnStage && (markupActive || markupStrokeCount > 0) ? (
          <InkMarkupCanvas interactive={markupActive} />
        ) : null}
        {stageActive && !covered && fileDrop?.active ? (
          <div className={cn("pointer-events-none fixed inset-y-0", INK_STAGE_X)}>
            <WorkspaceFileDropOverlay />
          </div>
        ) : null}
      </div>

      {stageActive && showEmptyPrompt && !modelBuilding && !loadingBundle ? (
        <div
          data-ink-empty-stage="true"
          className={cn(
            "pointer-events-none fixed inset-y-0 z-10 flex items-center justify-center p-6",
            INK_STAGE_X,
          )}
        >
          <div className="pointer-events-auto flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border border-border/60 bg-background/80 px-6 py-6 text-center shadow-sm backdrop-blur-md">
            <div className="flex size-10 items-center justify-center rounded-xl border border-border/70 bg-muted/60 text-muted-foreground">
              <BoxIcon className="size-5" aria-hidden />
            </div>
            <p className="text-sm font-medium text-foreground">{gt`No 3D model yet`}</p>
            <InkStepFiles onOpenModel={stageActions.openModel}>
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {getInkStarterPrompts(messages).map((starter) => (
                  <button
                    key={starter.id}
                    type="button"
                    data-ink-starter-chip={starter.id}
                    className={cn(
                      INK_INSET_FOCUS_RING,
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/80 bg-background/90 px-3 py-1.5 text-xs font-medium text-foreground/85 transition-colors hover:border-foreground/30 hover:bg-accent hover:text-foreground",
                    )}
                    onClick={() => useInkViewerStore.getState().suggestStarter(starter.prompt)}
                  >
                    <BoxIcon className="size-3 text-muted-foreground" aria-hidden />
                    <span>{starter.label}</span>
                  </button>
                ))}
              </div>
            </InkStepFiles>
          </div>
        </div>
      ) : null}

      <InkStageTopLane>
        {contactLost && !covered && !panelCoversStage && !recoveryNotice ? (
          <InkContactLostCard hasVisibleScene={canvasVisible} />
        ) : null}
        <InkStageRecoveryBanner
          covered={covered || panelCoversStage}
          recoveryNotice={recoveryNotice}
          stageError={!stageActive && stageError?.kind === "build" ? null : stageError}
          hasVisibleScene={canvasVisible}
          onDismissNotice={dismissRecoveryNotice}
          onDismissError={dismissStageError}
          onRetryViewport={retryViewport}
          onRetryError={retryStageError}
        />
        <InkMarkupControls
          visible={markupOnStage}
          selectedPart={markupActive ? (selectedPart?.part ?? null) : null}
          onAskAboutPart={askAboutPart}
          onClearSelection={stageActions.clearSelection}
          onFrameSelection={stageActions.frameSelection}
        />
        {markupOnStage && measuring ? <InkMeasureReadout points={points} /> : null}
        {markupOnStage ? <InkSectionCutBar /> : null}
        {markupOnStage ? <InkExplodeBar /> : null}
        <InkModelLoadingBar
          visible={stageActive && !covered && !errorShown}
          modelName={engineModelName(scopedEngineState, openingModelPath)}
          building={modelBuilding}
          refining={
            scopedEngineState?.refining === true ||
            (loadingBundle && loadedScene.partial === true) ||
            awaitingFrame
          }
          older={scopedEngineState?.older === true}
          buildProgress={normalizeBuildProgress(scopedEngineState?.buildProgress)}
          loadingBundle={loadingBundle}
          hasVisibleScene={canvasVisible && loadedScene.bare !== true}
        />
      </InkStageTopLane>

      {markupOnStage ? (
        <InkModeHud
          motionDockVisible={showCube}
          viewportRef={refs.viewportRef}
          environmentId={session.environmentId}
          threadId={threadId}
        />
      ) : null}
      {markupOnStage && !markupActive ? (
        <InkCanvasMenu
          viewportRef={refs.viewportRef}
          canvasRef={canvasRef}
          environmentId={session.environmentId}
          threadId={threadId}
        />
      ) : null}
      {showCube ? (
        <InkViewCube
          viewportRef={refs.viewportRef}
          onSetView={stageActions.setView}
          onOrbit={stageActions.noteOrbit}
          onResetView={stageActions.resetView}
        />
      ) : null}
    </div>
  );
}

/**
 * One column under the top bar, centered on the unobstructed stage, that stacks the stage banner
 * above the marks and selected-part pills and the section cut's controls (the viewer's tools sit
 * in the top bar itself). Only its interactive children take the pointer, so orbiting and picking
 * pass through the gaps.
 */
export function InkStageTopLane({ children }: { readonly children: ReactNode }) {
  const toolsOpen = useInkViewerStore((s) => s.measuring || s.explodeOpen);
  const cutting = useInkSectionCutStore((s) => s.active);
  const drawing = useInkMarkupStore((s) => s.active);
  const root = useToolLane(toolsOpen || cutting || drawing, false);
  return (
    <div
      ref={root}
      data-ink-stage-top-lane=""
      className={cn(
        "@container/hud pointer-events-none fixed top-[calc(var(--workspace-topbar-height)+0.75rem)] z-30 flex flex-col items-center gap-2 px-2",
        INK_STAGE_X,
      )}
    >
      {children}
    </div>
  );
}
