import { playerFrame } from "./viewportPlayer";
import { msg, part as gtPart, plural } from "gt-react";
import type { RefObject } from "react";
import { flushSync } from "react-dom";

import { toastManager } from "../../components/ui/toast";
import { m } from "../../i18n/messages";
import {
  formatInkError,
  getPendingInkHomeSwitch,
  inkAnswerError,
  inkFetch,
  inkJsonRequest,
} from "../inkApi";
import {
  asRequirementsReport,
  asRequirementsScene,
  findWitnessForRequirement,
  isInkBuildReady,
  requirementsSceneMatchesState,
  witnessCameraPose,
  type InkRequirementItem,
} from "../inkEvidence.logic";
import type { InkCheckSummary } from "../InkModelCard";
import { motionSpan, withinMotionSpan } from "../inkMotion.logic";
import {
  activeOverlayIds,
  findWitnessForCheck,
  inkCheckKey,
  overlayForFlowField,
  overlayForStudy,
  verifyOverlay,
  type InkOverlaySummary,
} from "../inkOverlays.logic";
import { cameraPoseMoved, shortPartName } from "../inkMarkup.logic";
import { holdViewForMarks } from "../inkMarkupCapture";
import { isSamePath, modelNameFromFile } from "../inkProjectsHome.logic";
import { sectionCutPlane, useInkSectionCutStore, type InkSectionCutState } from "../inkSectionCut";
import { animateCamera, resolveParts, showPartInStage } from "../inkStageFocus";
import { useInkProcurementStore } from "../useInkProcurement";
import type { WitnessOverlay } from "../vendor/ink-viewport.js";
import {
  mergeOverlaySummary,
  pushActiveOverlays,
  requestOverlay,
  setFlowLayer,
  type OverlayResult,
} from "./overlayController";
import {
  asCameraPose,
  engineBundleKey,
  NO_OVERLAYS,
  type CameraPosePayload,
  type InkEngineStateSummary,
  type InkSelectionSummary,
  type InkSseEventPayload,
  type InkStageActions,
  type InkStageRefs,
  readViewportCameraPose,
  type StageError,
} from "./types";
import { exactParts, selectHit, selectedIndices } from "../inkMeasure.logic";
import { assembledPoint } from "../inkExplode.logic";
import { explodeOffsetOf } from "./explodeState";
import { partTrips } from "./partTrips";
import { parseBundleKey, type BundleLoader } from "./viewportBundles";
import { assembleNow } from "./useInkExplodeController";
import { closePartDetail, isolateParts } from "./viewerModes";
import { modelCheckKey, useInkViewerStore, selectManualJointsActive } from "./viewerStore";

/** How long after flying to a witness the engine's echo of that camera move is ignored. */
const POSE_ECHO_WINDOW_MS = 1500;

export interface PendingOverlayJob {
  readonly verify: boolean;
  /** Release only the run that is still current. A retired result cannot land. */
  readonly finish: () => boolean;
  readonly onReady?: (overlay: InkOverlaySummary) => void;
}

interface StageActionsContext {
  readonly refs: InkStageRefs;
  readonly isDisposed: () => boolean;
  readonly setStageError: (error: StageError | null) => void;
  readonly clearOverlayError: () => void;
  readonly clearDismissedBuildFailure?: () => void;
  /** Registers an accepted (`202`) overlay job, or settles it immediately if its SSE event already arrived. */
  readonly registerOverlayJob: (jobId: string, job: PendingOverlayJob) => void;
  /** Set once this Ink Verify answered 501 (missing, or too old for 3D checks). */
  readonly verifyUnsupportedRef: RefObject<boolean>;
  readonly postSelection: BundleLoader["postSelection"];
  /**
   * Checks the camera once it rests after a move these actions made: drops marks drawn over the
   * old view, and with `post` tells the engine the new pose (false when it already knows).
   */
  readonly syncCamera: (post: boolean) => void;
  readonly pointAt?: (part: string | null) => void;
}

/** The actions, plus what the stage session calls when its scene goes or it unmounts. */
interface InkStageActionsHandle extends InkStageActions {
  /** Takes back the offer to undo what a check put away: its parts are another revision's now. */
  readonly dismissUndo: () => void;
  /** Names the parts the view at rest could not be drawn whole for; none takes the note back. */
  readonly noteUndrawn: (paths: readonly string[]) => void;
  /** Manual navigation cancels any focus still waiting for a check or overlay. */
  readonly cancelPendingFocus: () => void;
  readonly consumeWitnessEcho: (command: InkSseEventPayload) => boolean;
}

/** One calm note at a time: the next one replaces it, and so does the scene or the session it was about going away. */
function createSceneNote() {
  let toastId: string | null = null;
  const dismiss = () => {
    if (toastId !== null) toastManager.close(toastId);
    toastId = null;
  };
  const show = (title: string, description: string) => {
    dismiss();
    toastId = toastManager.add({ type: "info", title, description });
  };
  return { show, dismiss };
}

/** About a part the scene has no shape for: a second miss replaces the first, a hit closes it. */
function createMissingPartNote() {
  const note = createSceneNote();
  const show = (part: string) =>
    note.show(
      m(msg`${{ part: shortPartName(part) }} isn't in the viewer`),
      m(msg("It's on the parts list, but this model has no shape for it.")),
    );
  return { show, dismiss: note.dismiss };
}

/** About the parts the view at rest could not be drawn whole for: none closes it. */
function createUndrawnNote() {
  const note = createSceneNote();
  const show = (paths: readonly string[]) => {
    const [first] = paths;
    if (first === undefined) return note.dismiss();
    const part = shortPartName(first);
    const count = paths.length - 1;
    note.show(
      count === 0
        ? m(msg`${{ part }} isn't fully drawn`)
        : m(
            msg`${plural(
              { count },
              {
                one: gtPart`${{ part }} and ${{ count }} more part aren't fully drawn`,
                other: gtPart`${{ part }} and ${{ count }} more parts aren't fully drawn`,
              },
            )}`,
          ),
      m(msg("The picture has a gap from this view. The model itself is not changed.")),
    );
  };
  return { show, dismiss: note.dismiss };
}

/** What showing a check put away, each as it was before, so Undo can bring it back. */
interface PutAway {
  explode?: number;
  /** Instances shown again. */
  hidden?: readonly number[];
  /** The selection that was isolated. */
  isolated?: readonly InkSelectionSummary[];
  /** The part open in Parts. */
  inspected?: string;
  cut?: Pick<InkSectionCutState, "axis" | "position" | "chosen" | "flipped" | "bounds">;
}

/** One note at a time about what showing a check put away, with the way to undo it. */
function createPutAwayNote() {
  let open: { readonly id: string; readonly scene: string | null; readonly away: PutAway } | null =
    null;
  const dismiss = () => {
    const closing = open;
    open = null;
    if (closing) toastManager.close(closing.id);
  };
  const undo = ({ explode, hidden, isolated, inspected, cut }: PutAway) => {
    // Opening the part selects it and shows it, so it opens before the rest is put back over it.
    if (inspected) flushSync(() => useInkProcurementStore.getState().setPartKey(inspected));
    const store = useInkViewerStore.getState();
    if (explode) store.setExplode(explode);
    if (hidden) useInkViewerStore.setState({ hidden: [...new Set([...store.hidden, ...hidden])] });
    if (isolated) isolateParts(isolated);
    if (cut) useInkSectionCutStore.setState({ ...cut, active: true });
  };
  /** Tells what `more` put away, with whatever the note still open for this scene did. */
  const show = (more: PutAway, scene: string | null) => {
    const before = open?.scene === scene ? open.away : {};
    const away = {
      ...before,
      ...more,
      ...(before.hidden && more.hidden ? { hidden: [...before.hidden, ...more.hidden] } : {}),
    };
    dismiss();
    const said = [
      away.explode ? m(msg("Explode is off")) : null,
      away.hidden ? m(msg("Hidden parts are shown")) : null,
      away.isolated ? m(msg("Isolate is off")) : null,
      away.inspected ? m(msg("The open part is closed")) : null,
      away.cut ? m(msg("The section cut is closed")) : null,
    ].filter((line) => line !== null);
    const id = toastManager.add({
      type: "info",
      title: m(msg("Showing where the check points")),
      description: said.join(" · "),
      // Read and gone, so the next check starts a note of its own.
      onClose: () => {
        if (open?.id === id) open = null;
      },
      actionProps: {
        children: m(msg("Undo")),
        onClick: () => {
          const current = open?.id === id;
          dismiss();
          if (current) undo(away);
        },
      },
    });
    open = { id, scene, away };
  };
  return { show, dismiss };
}

/** Where a witness flight lands: the spot the viewport centers on. */
function witnessCenter({ camera_focus, geometry }: WitnessOverlay): readonly number[] {
  if (camera_focus) return camera_focus.target_mm;
  if (geometry.kind === "point") return geometry.at_mm;
  return geometry.a_mm.map((value, axis) => (value + geometry.b_mm[axis]!) / 2);
}

/**
 * What to call the model an engine state is about. While another model builds or fails, the
 * engine still reports the last one's name. The project's own list of models is asked first, and
 * the engine's name counts only for a model it has built. Failing both, the file names it.
 */
export function engineModelName(
  state: InkEngineStateSummary | null,
  openingModelPath: string | null = null,
): string | null {
  const file = state?.fileAbs || state?.file || openingModelPath;
  const listed = file
    ? state?.catalog?.find((entry) => isSamePath(entry.path, file))?.name?.trim()
    : null;
  const built = isInkBuildReady(state) ? state?.modelName?.trim() : null;
  return listed || built || (file ? modelNameFromFile(file) : null);
}

/** The stage's imperative actions the model card, Thread Details and chat call into. */
export function createInkStageActions(ctx: StageActionsContext): InkStageActionsHandle {
  const { refs } = ctx;
  const missingPartNote = createMissingPartNote();
  const undrawnNote = createUndrawnNote();
  const putAwayNote = createPutAwayNote();
  const target = () => refs.activeTargetRef.current;
  // Every camera request takes a number; async work that finishes after a newer one moves nothing.
  let cameraRequest = 0;
  let witnessEcho: { pose: CameraPosePayload; expires: number; scene: string | null } | null = null;
  // Every overlay run (and model switch) takes a number so a late reply never clears a newer job's busy state.
  let overlayRunSeq = 0;
  let pendingVerifyCheck: {
    readonly request: number;
    readonly check: InkCheckSummary;
    readonly modelKey: string;
  } | null = null;
  const cancelPendingFocus = () => {
    cameraRequest += 1;
    pendingVerifyCheck = null;
  };
  const currentModelKey = () => {
    const store = useInkViewerStore.getState();
    return modelCheckKey(store.engineState, store.openingModelPath);
  };
  const beginOverlayRun = (busyKey: string) => {
    ctx.clearOverlayError();
    const modelKey = currentModelKey();
    const seq = ++overlayRunSeq;
    useInkViewerStore.getState().setBusyOverlayKey(busyKey);
    return () => {
      const latest = useInkViewerStore.getState();
      if (seq !== overlayRunSeq || latest.busyOverlayKey !== busyKey) return false;
      latest.setBusyOverlayKey(null);
      return modelKey === currentModelKey();
    };
  };

  /**
   * A check speaks of the assembled model, so its spot is shown on that: nothing exploded, and
   * none of its parts hidden, faded or, at `spot`, cut away.
   */
  const showEvidence = (parts: readonly string[], spot: readonly number[] | null = null) => {
    const player = refs.viewportRef.current?.player;
    if (!player) return;
    const { found } = resolveParts(player, parts);
    const store = useInkViewerStore.getState();
    const { explode, hidden, inspected, isolated, selectedParts } = store;
    const away: PutAway = {};
    if (explode > 0) away.explode = explode;
    assembleNow(refs);
    const instances = found.map((part) => part.instance);
    const revealed = instances.filter((index) => hidden.includes(index));
    if (revealed.length) away.hidden = revealed;
    store.reveal(instances);
    if (isolated) {
      const shown = selectedIndices(player, selectedParts);
      if (instances.some((index) => !shown.includes(index))) {
        away.isolated = selectedParts;
        useInkViewerStore.setState({ isolated: false });
      }
    }
    if (inspected && found.some((part) => !inspected.paths.includes(part.part))) {
      const { partKey } = useInkProcurementStore.getState();
      if (partKey) away.inspected = partKey;
      // The view goes to the check, not back to where it was before the part was opened.
      partTrips.delete(refs);
      closePartDetail();
    }
    const cut = spot && sectionCutPlane();
    if (cut) {
      const side = cut.normal.reduce((sum, n, i) => sum + n * (spot[i]! - cut.origin[i]!), 0);
      if (side < 0) {
        const { axis, position, chosen, flipped, bounds, close } = useInkSectionCutStore.getState();
        away.cut = { axis, position, chosen, flipped, bounds };
        close();
      }
    }
    if (Object.keys(away).length) putAwayNote.show(away, refs.loadedBundleKeyRef.current);
  };

  // When a check has no precise witness, Show in 3D falls back to the first part with geometry.
  const focusCheckPart = (parts: readonly string[]) => {
    showEvidence(parts);
    const viewport = refs.viewportRef.current;
    const hit = parts.find((part) => part && viewport?.focusPart(part, animateCamera()));
    ctx.pointAt?.(hit ?? null);
    if (hit) ctx.syncCamera(true);
  };

  // Both check paths use the same playhead. Its subscribers apply the new pose
  // and release manual joint overrides synchronously before framing the parts.
  const showCheckPose = (time: number | null | undefined, parts: readonly string[]) => {
    const store = useInkViewerStore.getState();
    const state = store.engineState;
    const span = motionSpan(state, null);
    const viewport = refs.viewportRef.current;
    if (
      !state ||
      !isInkBuildReady(state) ||
      store.openingModelPath ||
      !viewport ||
      refs.loadedBundleKeyRef.current !== engineBundleKey(state) ||
      (time != null && !withinMotionSpan(time, span)) ||
      store.motion.scrubbing ||
      ctx.isDisposed()
    )
      return;
    store.showWrittenPose(time);
    ctx.pointAt?.(null);
    if (!parts.length) return;
    const paths = viewport.player.getInstancePaths();
    if (!parts.every((part) => paths.includes(part))) return;
    showEvidence(parts);
    const indices = paths.flatMap((path, i) => (parts.includes(path) ? [i] : []));
    if (viewport.player.focusInstances(indices, animateCamera())) ctx.syncCamera(true);
  };

  const focusWitnessMatch = async (
    match: { overlayId: string; witness: { id: string } },
    request: number,
  ) => {
    // Verify can answer long after the click, and the overlay can take a while to arrive. Marks
    // drawn meanwhile hold the view, so ask at each point where the flight could start.
    if (holdViewForMarks()) return;
    ctx.pointAt?.(null);
    const store = useInkViewerStore.getState();
    const current = store.engineState?.overlays ?? NO_OVERLAYS;
    if (!activeOverlayIds(current, store.overlaySelection).includes(match.overlayId)) {
      store.setOverlaySelection(match.overlayId);
    }
    const witness = current
      .find((overlay) => overlay.id === match.overlayId)
      ?.witnesses?.find((candidate) => candidate.id === match.witness.id);
    if (witness) showEvidence(witness.parts ?? [], witnessCenter(witness));
    await pushActiveOverlays(refs);
    if (ctx.isDisposed() || request !== cameraRequest || holdViewForMarks()) return;
    // Without the scene or overlay shown here yet, the engine's camera command flies instead.
    const viewport = refs.viewportRef.current;
    if (viewport?.focusWitness(match.overlayId, match.witness.id, animateCamera())) {
      // Match the echo against the requested destination even if a drag takes over in flight.
      const { eye, center } =
        playerFrame(viewport.player).fly?.to ?? viewport.player.getCameraState();
      witnessEcho = {
        pose: { eye, target: center },
        expires: performance.now() + POSE_ECHO_WINDOW_MS,
        scene: refs.loadedBundleKeyRef.current,
      };
      // The focus POST below tells the engine; the settle check only clears stale marks.
      ctx.syncCamera(false);
    }
    void inkFetch(
      target(),
      `/api/ink/overlay/${encodeURIComponent(match.overlayId)}/focus/${encodeURIComponent(match.witness.id)}`,
      { method: "POST" },
    ).catch(() => undefined);
  };

  /** Selects the first part at a requirement's witness, so the spot reads in its part's context. */
  const selectWitnessPart = (requirement: InkRequirementItem) => {
    const store = useInkViewerStore.getState();
    // Parts still isolated already show the spot, and selecting one of them would end that.
    if (store.isolated) return;
    const viewport = refs.viewportRef.current;
    const part = requirement.atWitnessParts.find(
      (candidate) => (viewport?.selectPart(candidate).length ?? 0) > 0,
    );
    if (!part) return;
    store.setSelectedPart({ part, instance: null });
    ctx.postSelection(part);
  };

  const runOverlayJob = (busyKey: string, job: () => Promise<OverlayResult>) => {
    const store = useInkViewerStore.getState();
    if (store.busyOverlayKey !== null) return;
    const finish = beginOverlayRun(busyKey);
    void job()
      .then((result) => {
        if (ctx.isDisposed()) return;
        if (result.ok && "acceptedJobId" in result) {
          // Register the server's job even if the model already changed so its SSE event is dropped.
          ctx.registerOverlayJob(result.acceptedJobId, { finish, verify: busyKey === "verify" });
          return;
        }
        if (!finish()) return;
        if (!result.ok) {
          if (result.status === 501 && busyKey === "verify")
            ctx.verifyUnsupportedRef.current = true;
          ctx.setStageError({
            kind: "overlay",
            title: m(msg`Couldn't run overlay`),
            detail: result.error,
          });
          return;
        }
        mergeOverlaySummary(result.overlay);
        useInkViewerStore.getState().setOverlaySelection(result.overlay.id);
      })
      .catch(finish);
  };

  const frameParts = (parts: readonly InkSelectionSummary[]) => {
    const viewport = refs.viewportRef.current;
    if (!viewport || holdViewForMarks()) return;
    cancelPendingFocus();
    const part = parts.at(-1)?.part;
    const animate = animateCamera();
    const framedGroup =
      parts.length > 1 &&
      viewport.player.focusInstances(selectedIndices(viewport.player, parts), animate);
    if (!framedGroup && (!part || !viewport.focusPart(part, animate)))
      viewport.focusPart("", animate);
    ctx.syncCamera(true);
  };

  return {
    cancelPendingFocus,
    consumeWitnessEcho: (command) => {
      if (!witnessEcho || command.origin || command.focus || command.view) return false;
      const pose = asCameraPose(command.pose);
      if (
        !pose ||
        witnessEcho.scene !== refs.loadedBundleKeyRef.current ||
        performance.now() >= witnessEcho.expires ||
        cameraPoseMoved(pose, witnessEcho.pose)
      )
        return false;
      witnessEcho = null;
      return true;
    },
    focusPart: (query) => {
      cancelPendingFocus();
      useInkViewerStore.getState().setOpen(true);
      if (holdViewForMarks()) return;
      const outcome = showPartInStage(
        query,
        refs.viewportRef.current,
        refs.loadedBundleKeyRef.current !== null,
        {
          reveal: () => useInkViewerStore.getState().setOpen(true),
          select: (part) => {
            const viewport = refs.viewportRef.current;
            const store = useInkViewerStore.getState();
            if (viewport) store.reveal(viewport.player.matchParts(part));
            ctx.pointAt?.(part);
            // Showing the very instance just picked keeps the pick, not every part of its name.
            const picked = store.selectedParts.length === 1 ? store.selectedPart : null;
            if (picked?.part === part && picked.instance != null) {
              viewport?.selectInstances([picked.instance]);
              return;
            }
            store.setSelectedPart({ part, instance: null });
            ctx.postSelection(part);
          },
        },
      );
      if (outcome !== "shown") ctx.pointAt?.(null);
      if (outcome === "missing" && query.trim()) {
        missingPartNote.show(query);
      } else if (outcome === "shown") {
        missingPartNote.dismiss();
        ctx.syncCamera(true);
      }
    },
    focusCheck: (check) => {
      const request = ++cameraRequest;
      const store = useInkViewerStore.getState();
      store.setOpen(true);
      if (holdViewForMarks()) return;
      if (check.id?.startsWith("require:")) {
        pendingVerifyCheck = null;
        if (
          (check.witnessT != null || check.witnessPair) &&
          store.engineState?.checks?.includes(check)
        ) {
          showCheckPose(check.witnessT, check.witnessPair ?? []);
        }
        return;
      }
      const current = store.engineState?.overlays ?? NO_OVERLAYS;
      const match = findWitnessForCheck(check, current);
      if (match) {
        pendingVerifyCheck = null;
        void focusWitnessMatch(match, request);
        return;
      }
      const part = check.part || check.subsystem || null;
      focusCheckPart(part ? [part] : []);
      const problem = check.status === "fail" || check.status === "warn";
      const canAwaitVerify =
        Boolean(part) && problem && !verifyOverlay(current) && !ctx.verifyUnsupportedRef.current;
      if (!canAwaitVerify) {
        pendingVerifyCheck = null;
        return;
      }
      const modelKey = currentModelKey();
      pendingVerifyCheck = { request, check, modelKey };
      if (store.busyOverlayKey !== null) {
        return;
      }
      // No Checks overlay yet: run Ink Verify once for this revision, then fly to the witness.
      const busyKey = `check:${inkCheckKey(check)}`;
      const finish = beginOverlayRun(busyKey);
      // Verify answers only a check still waiting for it on the same model revision.
      const onVerifyReady = (overlay: InkOverlaySummary) => {
        const pending = pendingVerifyCheck;
        if (
          pending === null ||
          pending.request !== cameraRequest ||
          pending.modelKey !== currentModelKey()
        ) {
          return;
        }
        pendingVerifyCheck = null;
        const found = findWitnessForCheck(pending.check, [overlay]);
        if (found) void focusWitnessMatch(found, pending.request);
      };
      void requestOverlay(target(), "/api/ink/overlays/verify")
        .then((result) => {
          if (ctx.isDisposed()) return;
          if (result.ok && "acceptedJobId" in result) {
            ctx.registerOverlayJob(result.acceptedJobId, {
              finish,
              verify: true,
              onReady: onVerifyReady,
            });
            return;
          }
          if (!finish()) return;
          // On failure the part focus above already answered the click.
          if (!result.ok) {
            if (result.status === 501) ctx.verifyUnsupportedRef.current = true;
            return;
          }
          mergeOverlaySummary(result.overlay);
          onVerifyReady(result.overlay);
        })
        .catch(finish);
    },
    focusWitness: (overlayId, witnessId) => {
      pendingVerifyCheck = null;
      useInkViewerStore.getState().setOpen(true);
      void focusWitnessMatch({ overlayId, witness: { id: witnessId } }, ++cameraRequest);
    },
    runRequirements: () => {
      const store = useInkViewerStore.getState();
      const modelKey = modelCheckKey(store.engineState, store.openingModelPath);
      if (store.requirements.status === "running" && store.requirements.modelKey === modelKey) {
        return;
      }
      const settle = store.beginRequirements(modelKey);
      void inkJsonRequest("/api/ink/checks/require", {}, target(), { timeoutMs: 180_000 }).then(
        (answer) => {
          if (ctx.isDisposed()) return;
          const report = answer.ok ? asRequirementsReport(answer.body?.report) : null;
          if (report) {
            const latest = useInkViewerStore.getState();
            const scene = asRequirementsScene(answer.body?.scene);
            if (
              !requirementsSceneMatchesState(scene, latest.engineState, latest.openingModelPath)
            ) {
              settle({ stale: true });
              return;
            }
            settle({ report });
          } else if (answer.status === 409) {
            settle({ stale: true });
          } else {
            settle({ error: inkAnswerError(answer) });
          }
        },
        (error: unknown) => {
          if (!ctx.isDisposed()) settle({ error: formatInkError(error) });
        },
      );
    },
    focusRequirement: (requirement) => {
      const request = ++cameraRequest;
      pendingVerifyCheck = null;
      const store = useInkViewerStore.getState();
      store.setOpen(true);
      if (holdViewForMarks()) return;
      if (requirement.witnessT !== undefined) {
        if (
          requirement.witnessT !== null &&
          store.requirements.modelKey === currentModelKey() &&
          store.requirements.report?.requirements.includes(requirement)
        )
          showCheckPose(requirement.witnessT, requirement.atWitnessParts);
        return;
      }
      const match = findWitnessForRequirement(
        requirement,
        store.engineState?.overlays ?? NO_OVERLAYS,
      );
      if (match) {
        void focusWitnessMatch(match, request);
        return;
      }
      const viewport = refs.viewportRef.current;
      if (!viewport) return;
      if (requirement.witness) {
        ctx.pointAt?.(null);
        showEvidence(requirement.atWitnessParts, requirement.witness);
        const pose = witnessCameraPose(
          requirement.witness,
          readViewportCameraPose(viewport),
          requirement.depth,
        );
        viewport.setCameraPose(pose.eye, pose.target, animateCamera());
        selectWitnessPart(requirement);
        ctx.syncCamera(true);
        return;
      }
      focusCheckPart(requirement.atWitnessParts);
    },
    selectOverlay: (choice) => {
      const store = useInkViewerStore.getState();
      const current = store.engineState?.overlays ?? NO_OVERLAYS;
      const selectLoaded = (id: string | null) => {
        // Neither a late solve nor a pending witness flight may override this choice.
        cancelPendingFocus();
        overlayRunSeq += 1;
        store.setBusyOverlayKey(null);
        store.setOverlaySelection(id);
      };
      if (choice.kind === "none") {
        selectLoaded(null);
        const viewport = refs.viewportRef.current;
        viewport?.clearSimOverlays();
        setFlowLayer(refs, null);
        refs.pushedOverlayKeyRef.current = null;
      } else if (choice.kind === "overlay") {
        selectLoaded(choice.id);
      } else if (choice.kind === "study") {
        const existing = overlayForStudy(choice.name, current);
        if (existing) {
          selectLoaded(existing.id);
        } else {
          runOverlayJob(`study:${choice.name}`, () =>
            requestOverlay(target(), "/api/ink/overlays/solve", { study: choice.name }),
          );
        }
      } else if (choice.kind === "flow") {
        const existing = overlayForFlowField(choice.name, choice.field, current);
        if (existing) {
          selectLoaded(existing.id);
        } else {
          runOverlayJob(`flow:${choice.name}:${choice.field}`, () =>
            requestOverlay(target(), "/api/ink/overlays/solve", {
              flow: choice.name,
              field: choice.field,
            }),
          );
        }
      } else {
        const existing = verifyOverlay(current);
        if (existing) {
          selectLoaded(existing.id);
        } else {
          runOverlayJob("verify", () => requestOverlay(target(), "/api/ink/overlays/verify"));
        }
      }
    },
    openModel: (file) => {
      missingPartNote.dismiss();
      ctx.clearDismissedBuildFailure?.();
      // Bump the run sequence without deleting pending jobs: late SSE frames for old jobs must
      // still find their job record and fail the ownership check.
      overlayRunSeq += 1;
      ctx.setStageError(null);
      const store = useInkViewerStore.getState();
      if (store.busyOverlayKey !== null) store.setBusyOverlayKey(null);
      // Reads as building until the engine reports this model; a newer open (pick or auto-open)
      // takes the ticket, so only the latest open may report a failure.
      const ticket = store.beginModelOpen(file);
      store.setOpen(true);
      const fail = () => {
        if (ctx.isDisposed() || !useInkViewerStore.getState().failModelOpen(ticket)) return;
        ctx.setStageError({
          kind: "open",
          modelPath: file,
          title: m(msg`Couldn't open ${{ model: modelNameFromFile(file) }}. Try opening it again.`),
        });
      };
      const sendOpen = () => {
        if (ctx.isDisposed() || useInkViewerStore.getState().openingModelTicket !== ticket) return;
        void inkJsonRequest("/api/ink/open", { file }, target()).then(({ ok }) => {
          if (!ok) fail();
          else if (!ctx.isDisposed()) useInkViewerStore.getState().acceptModelOpen(ticket);
        }, fail);
      };
      const pendingSwitch = getPendingInkHomeSwitch(target());
      if (pendingSwitch) {
        void pendingSwitch.finally(sendOpen);
      } else {
        sendOpen();
      }
    },
    pickPart: (hit, extend) => {
      const viewport = refs.viewportRef.current;
      const shown = parseBundleKey(refs.loadedBundleKeyRef.current);
      if (!shown || !viewport || viewport.bundleRevision !== shown.revision) return;
      const state = useInkViewerStore.getState();
      // Picks keep the point where the part sits assembled, so distances never count an explosion.
      const assembled = hit && {
        ...hit,
        point: assembledPoint(hit.point, explodeOffsetOf(viewport, hit.instance)),
      };
      const before = extend
        ? exactParts(viewport.player, state.selectedParts)
        : state.selectedParts;
      const selectedParts = selectHit(before, assembled, extend);
      const selectedPart = selectedParts.at(-1) ?? null;
      // Empty space is the plain model: no part selected, none open in Parts.
      if (!hit && state.inspected) closePartDetail();
      if (!selectedPart) {
        state.actions.clearSelection();
        return;
      }
      useInkViewerStore.setState({ selectedParts, selectedPart });
      viewport.selectInstances(selectedIndices(viewport.player, selectedParts));
      // The engine tracks one primary occurrence and only knows its own pose.
      const { motion } = state;
      const localPose =
        motion.playing ||
        motion.scrubbing ||
        selectManualJointsActive(state) ||
        (motion.span && motion.time !== state.engineState?.t);
      ctx.postSelection(
        selectedPart.part,
        {
          instance: selectedPart.instance,
          point: localPose || selectedPart.instance !== hit?.instance ? null : selectedPart.point,
          instanceId: shown.instanceId,
          bundleRevision: shown.revision,
        },
        () => {
          if (useInkViewerStore.getState().selectedParts !== selectedParts) return;
          state.setSelectedPart(null);
          viewport.selectPart(null);
        },
      );
    },
    selectParts: (parts) => {
      const viewport = refs.viewportRef.current;
      const shown = parseBundleKey(refs.loadedBundleKeyRef.current);
      const primary = parts.at(-1);
      if (!primary) {
        useInkViewerStore.getState().actions.clearSelection();
        return;
      }
      if (!shown || !viewport || viewport.bundleRevision !== shown.revision) return;
      useInkViewerStore.setState({ selectedParts: parts, selectedPart: primary });
      viewport.selectInstances(selectedIndices(viewport.player, parts));
      ctx.pointAt?.(primary.part);
      ctx.postSelection(
        primary.part,
        {
          instance: primary.instance,
          point: null,
          instanceId: shown.instanceId,
          bundleRevision: shown.revision,
        },
        () => {
          if (useInkViewerStore.getState().selectedParts !== parts) return;
          useInkViewerStore.getState().setSelectedPart(null);
          viewport.selectPart(null);
        },
      );
    },
    clearSelection: () => {
      ctx.pointAt?.(null);
      useInkViewerStore.getState().setSelectedPart(null);
      refs.viewportRef.current?.selectPart(null);
      ctx.postSelection(null);
    },
    showCameraPose: (pose) => {
      const viewport = refs.viewportRef.current;
      if (!viewport) return;
      cancelPendingFocus();
      // The orbit center of an inset fit can be off-axis. Aiming at it would turn the view.
      const player = playerFrame(viewport.player);
      if (player.flyTo) player.flyTo(pose, animateCamera());
      else viewport.setCameraPose([...pose.eye], [...pose.center], animateCamera());
      ctx.syncCamera(true);
    },
    resetView: () => {
      const viewport = refs.viewportRef.current;
      if (!viewport || holdViewForMarks()) return;
      cancelPendingFocus();
      viewport.resetHome(animateCamera());
      ctx.syncCamera(true);
    },
    setView: (view) => {
      const viewport = refs.viewportRef.current;
      if (!viewport || holdViewForMarks()) return;
      cancelPendingFocus();
      viewport.setView(typeof view === "string" ? view : { ...view }, animateCamera());
      ctx.syncCamera(true);
    },
    noteOrbit: () => {
      cancelPendingFocus();
      ctx.syncCamera(true);
    },
    frameSelection: () => {
      const { selectedPart, selectedParts } = useInkViewerStore.getState();
      frameParts(selectedParts.length > 1 ? selectedParts : selectedPart ? [selectedPart] : []);
    },
    frameParts,
    noteUndrawn: undrawnNote.show,
    dismissUndo: putAwayNote.dismiss,
    dismissSceneNotes: () => {
      missingPartNote.dismiss();
      undrawnNote.dismiss();
      putAwayNote.dismiss();
    },
  };
}
