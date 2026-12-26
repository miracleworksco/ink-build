import { create } from "zustand";
import { startsWithDock } from "../workspaceDock";

import type { Point } from "../inkMeasure.logic";
import { clampExplode, EXPLODE_DEFAULT } from "../inkExplode.logic";
import type { DraftId } from "../../composerDraftStore";
import { sameInkApiTarget, type InkApiTarget } from "../inkApi";
import type {
  LegacyQualityTier,
  QualityTier,
  ResolvedQualityTier,
} from "../vendor/ink-viewport.js";
import { focusQueryCandidates } from "../inkStageFocus";
import { modelMass, type InkModelMass } from "../inkMass";
import type { MotionCheck } from "../inkMotion.logic";
import {
  clampMotionTime,
  motionRestTime,
  sameMotionSpan,
  type InkMotionSpan,
} from "../inkMotion.logic";
import type {
  InkFlowPresentation,
  InkOverlaySelection,
  InkStudyDescriptor,
} from "../inkOverlays.logic";
import {
  IDLE_REQUIREMENTS,
  isInkBuildReady,
  type InkRequirementsReport,
  type InkRequirementsState,
} from "../inkEvidence.logic";
import {
  engineStateBelongsToProject,
  isSamePath,
  isSettledEmptyProject,
} from "../inkProjectsHome.logic";
import {
  advanceSpinningJoints,
  carryJointState,
  clampJointSpeed,
  clampJointValue,
  hasAnyActiveJointOverride,
  type JointFlags,
  type JointNumbers,
} from "./inkJoints.logic";
import {
  clampParamValue,
  hasParamPreview,
  isParamModified,
  knownParamValues,
  paramPosedJoints,
  paramValueOf,
  sameParamValues,
  sweepTime,
  type InkParamDescriptor,
  type InkParamSweepAxis,
} from "./inkParams.logic";
import type { AgentHighlight } from "./partOverrides";
import {
  engineBundleKey,
  IDLE_MOTION,
  NO_JOINTS,
  NO_WIRES,
  NO_STUDIES,
  NOOP_ACTIONS,
  type InkEngineStateSummary,
  type InkJointDescriptor,
  type InkMotionState,
  type InkSelectionSummary,
  type InkStageActions,
} from "./types";

type CheckTone = "idle" | "pass" | "warn" | "fail";

/** Checks follow the built target and its sources. Playback and selection leave them intact. */
function sceneKey(state: InkEngineStateSummary | null, openingModelPath: string | null): string {
  return [
    state?.instanceId,
    state?.fileAbs ?? state?.file,
    state?.bundleRevision,
    openingModelPath,
    state?.sourceFingerprint,
    state?.target,
    isInkBuildReady(state),
  ].join("\0");
}

export function modelCheckKey(
  state: InkEngineStateSummary | null,
  openingModelPath: string | null,
): string {
  return sceneKey(state, openingModelPath) + "\0" + (state?.caseRevision ?? 0);
}

/**
 * The same model in the same engine and project: an edit or rebuild of what is open, not a switch.
 * Progress frames can omit the target of the scene still on screen.
 */
export function isSameOpenModel(
  a: InkEngineStateSummary | null,
  b: InkEngineStateSummary | null,
): boolean {
  if (!a || !b) return false;
  const file = a.fileAbs || a.file;
  return (
    Boolean(file) &&
    file === (b.fileAbs || b.file) &&
    a.project === b.project &&
    a.instanceId === b.instanceId &&
    (a.target == null || b.target == null || a.target === b.target)
  );
}

/**
 * Which model the card describes. The card keeps its last checks only while this stays the same,
 * so an edit dims them and a switch (another file, target, engine or project) starts clean.
 */
export function selectSteadyModelKey(state: InkViewerStore): string {
  const engine = state.engineState;
  return [
    engine?.instanceId,
    engine?.project,
    engine?.fileAbs || engine?.file,
    state.resolvedTarget,
    state.openingModelPath,
  ].join("\0");
}

const NO_MASS = { displayMass: null, displayMassStale: false } as const;

/**
 * True while the engine's scene previews values the file does not say (asked or drawn): its
 * checks and mass are of the file's own values, so none describes what is on screen.
 */
function enginePreviewsValues(state: InkEngineStateSummary | null | undefined): boolean {
  if (!state) return false;
  return (
    state.showsFile === false ||
    Object.keys(state.params ?? {}).length > 0 ||
    state.sweep != null ||
    state.shownSweep != null
  );
}

/** The mass to show, and whether it is the last build's, kept while this one rebuilds or weighs. */
function massForDisplay(
  state: InkViewerStore,
  next: InkEngineStateSummary | null,
): Pick<InkViewerStore, "displayMass" | "displayMassStale"> {
  if (!next || enginePreviewsValues(next)) return NO_MASS;
  const kept =
    state.displayMass && isSameOpenModel(next, state.engineState)
      ? { displayMass: state.displayMass, displayMassStale: true }
      : NO_MASS;
  if (next.build?.state === "building") return kept;
  if (!isInkBuildReady(next)) return NO_MASS;
  if (next.massState === "failed" || next.massState === "unavailable") return NO_MASS;
  if (
    next.massState === "pending" ||
    next.mass?.status === "weighing" ||
    next.mass?.status === "moving"
  ) {
    if (next.bundleRevision == null || !(next.fileAbs || next.file)) return NO_MASS;
    // Playback re-weighs the scene on screen: its mass stays as current (or as stale) as it was.
    return kept.displayMass && sceneKey(next, null) === sceneKey(state.engineState, null)
      ? { displayMass: kept.displayMass, displayMassStale: state.displayMassStale }
      : kept;
  }
  const displayMass = modelMass(next.mass);
  return { displayMass, displayMassStale: false };
}

/** Requirements answered for another scene or a failed/loading rebuild read as never run. */
function requirementsFor(
  requirements: InkRequirementsState,
  state: InkEngineStateSummary | null,
  openingModelPath: string | null,
): InkRequirementsState {
  if (state !== null && !isInkBuildReady(state)) return IDLE_REQUIREMENTS;
  return requirements.modelKey === null ||
    requirements.modelKey === modelCheckKey(state, openingModelPath)
    ? requirements
    : IDLE_REQUIREMENTS;
}

/** What is still being worked out about a scene. Once the scene is another, the answer cannot land. */
function sceneAnswers(
  state: Pick<
    InkViewerStore,
    | "requirements"
    | "motionCheck"
    | "busyOverlayKey"
    | "overlaySelection"
    | "engineState"
    | "openingModelPath"
  >,
  engineState: InkEngineStateSummary | null,
  openingModelPath: string | null,
) {
  const sameScene =
    (state.motionCheck !== null ||
      state.busyOverlayKey !== null ||
      state.overlaySelection !== null) &&
    sceneKey(engineState, openingModelPath) === sceneKey(state.engineState, state.openingModelPath);
  return {
    requirements: requirementsFor(state.requirements, engineState, openingModelPath),
    motionCheck:
      sameScene &&
      sameMotionSpan(engineState?.timeSpan ?? null, state.engineState?.timeSpan ?? null)
        ? state.motionCheck
        : null,
    overlaySelection:
      sameScene && engineState?.overlays?.some((overlay) => overlay.id === state.overlaySelection)
        ? state.overlaySelection
        : null,
    busyOverlayKey: sameScene ? state.busyOverlayKey : null,
  };
}

/** How the 3D viewer spends the GPU (consistent moving and at rest; stopping only sharpens). */
export type InkViewportQuality = QualityTier;
/** The active quality tier, with `auto` resolved from measured frame time. */
export type InkResolvedViewportQuality = ResolvedQualityTier;

export const INK_VIEWPORT_QUALITIES = [
  "auto",
  "performance",
  "standard",
  "studio",
] as const satisfies readonly InkViewportQuality[];
export const INK_VIEWPORT_QUALITY_STORAGE_KEY = "ink.viewport.quality";

/** Mirrors the viewport's `normalizeQualityTier` (not exported from the vendored bundle). */
const LEGACY_QUALITY_MAP: Readonly<Record<LegacyQualityTier, InkResolvedViewportQuality>> = {
  low: "performance",
  light: "performance",
  medium: "standard",
  high: "standard",
  balanced: "standard",
  ultra: "studio",
};

function isLegacyQuality(value: string): value is LegacyQualityTier {
  return Object.hasOwn(LEGACY_QUALITY_MAP, value);
}

const PROJECTION_KEY = "ink.viewport.projection";

function readOrthographic() {
  try {
    return browserStorage()?.getItem(PROJECTION_KEY) === "orthographic";
  } catch {
    return false;
  }
}

export const TRACKPAD_PAN_KEY = "ink.viewport.trackpadPan";

function readTrackpadPan() {
  try {
    return browserStorage()?.getItem(TRACKPAD_PAN_KEY) === "true";
  } catch {
    return false;
  }
}

type QualityStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): QualityStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function isInkViewportQuality(value: unknown): value is InkViewportQuality {
  return (INK_VIEWPORT_QUALITIES as readonly unknown[]).includes(value);
}

/** The saved quality (migrating legacy tier names cleanly), or `auto` when unavailable. */
export function readInkViewportQuality(
  storage: QualityStorage | null = browserStorage(),
): InkViewportQuality {
  try {
    const stored = storage?.getItem(INK_VIEWPORT_QUALITY_STORAGE_KEY);
    if (isInkViewportQuality(stored)) return stored;
    if (typeof stored === "string" && isLegacyQuality(stored)) return LEGACY_QUALITY_MAP[stored];
    return "auto";
  } catch {
    return "auto";
  }
}

/** Mirrors the viewport: a fixed tier is drawn as itself, and `auto` restarts from performance. */
const qualityState = (quality: InkViewportQuality) => ({
  quality,
  resolvedQuality: quality === "auto" ? ("performance" as const) : quality,
});

function writeInkViewportQuality(quality: InkViewportQuality, storage = browserStorage()) {
  try {
    storage?.setItem(INK_VIEWPORT_QUALITY_STORAGE_KEY, quality);
  } catch {
    // Private windows and full storage keep the choice for this session only.
  }
}

/** Match picked bodies to BOM placements, including the bodies of a grouped assembly. */
export function matchesPartPath(query: string, picked: string): boolean {
  const path = picked.trim().toLowerCase();
  return focusQueryCandidates(query).some((candidate) => {
    const key = candidate.toLowerCase();
    return path === key || path.startsWith(`${key}/`) || path.endsWith(`/${key}`);
  });
}

/** Two picked points, and the instance each was picked on. */
export interface InkMeasurement {
  readonly points: readonly Point[];
  readonly anchors: readonly (number | null)[];
}

export type InspectPart = (
  query: string,
  name: string,
  focus: InkStageActions["focusPart"],
) => (() => void) | void;

interface InkViewerStore {
  readonly open: boolean;
  /**
   * The chat whose send is making a project's first model. The stage opens when that model is
   * drawn, however much the user types, clicks or scrolls meanwhile. Only choosing chat, or
   * leaving for another one, cancels it; the next send to a still-empty project asks again.
   */
  readonly waitingForDesign: string | null;
  readonly showBuildProgress: (threadKey: string) => void;
  readonly activeTarget: InkApiTarget | null;
  readonly checkTone: CheckTone;
  readonly engineState: InkEngineStateSummary | null;
  /** Display only. A pending engine payload can still contain the previous build's mass. */
  readonly displayMass: InkModelMass | null;
  /** True while `displayMass` is the last build's, kept on screen while an edit rebuilds. */
  readonly displayMassStale: boolean;
  /** Progress frames can omit the target of the scene still on screen. */
  readonly resolvedTarget: string | null;
  /** Ordered occurrences. The last one remains the primary selection for Parts and the engine. */
  readonly selectedParts: readonly InkSelectionSummary[];
  readonly measuring: boolean;
  /** Picked points where the parts sit assembled, so a distance never counts an explosion. */
  readonly measurePoints: readonly Point[];
  /**
   * The instance each point was picked on, by position in `measurePoints`, so its pin rides with
   * that part while the view is exploded. Null for a free point.
   */
  readonly measureAnchors: readonly (number | null)[];
  /** The last finished measurement, kept on screen after Measure until dismissed or replaced. */
  readonly measured: InkMeasurement | null;
  /**
   * The menu a right-click opened: where, and the parts it is for (none over empty space), by
   * instances of the scene `revision` alone.
   */
  readonly canvasMenu: {
    readonly revision: number | null;
    readonly x: number;
    readonly y: number;
    readonly parts: readonly InkSelectionSummary[];
  } | null;
  /** True while the Explode tool is on and its slider shows, including at 0%. */
  readonly explodeOpen: boolean;
  /** How far apart the parts are asked to be, 0 (assembled) to 1; the stage eases toward it. */
  readonly explode: number;
  /** Turns Explode on at its default spread, or collapses and closes it. */
  readonly toggleExplode: () => void;
  /** Sets the spread; any spread above 0 opens the tool. */
  readonly setExplode: (factor: number) => void;
  /** Collapses the model and closes the tool. */
  readonly closeExplode: () => void;
  readonly isolated: boolean;
  readonly hidden: readonly number[];
  readonly selectedPart: InkSelectionSummary | null;
  /** Shows a placement open in Parts on the mounted stage, until the returned cleanup runs. */
  readonly inspectPart: InspectPart | null;
  /** Preview all placements without navigating the camera or changing the user's selection. */
  readonly inspectParts:
    | ((placements: readonly string[], name: string) => (() => void) | void)
    | null;
  /** The agent's fade and colors as drawn on the scene on screen, which a rebuild may lag behind. */
  readonly agent: AgentHighlight | null;
  /** The highlight last asked to be cleared, until the engine or another scene replaces it. */
  readonly agentClearing: AgentHighlight | null;
  /** The part open in Parts that the stage is showing, and the instance paths it keeps solid. */
  readonly inspected: { readonly name: string; readonly paths: readonly string[] } | null;
  /** Asking to see parts shows them, so nothing hidden earlier leaves a hole where they are. */
  readonly reveal: (instances: readonly number[]) => void;
  readonly actions: InkStageActions;
  readonly pendingBotFocus: DraftId | null;
  readonly pendingPartPrompt: { readonly part: string; readonly nonce: number } | null;
  /** A whole prompt waiting to go into the chat composer, such as "fix these warnings". */
  readonly pendingChatPrompt: {
    readonly text: string;
    readonly nonce: number;
    readonly checkReport?: string | undefined;
  } | null;
  readonly overlaySelection: InkOverlaySelection;
  /** Studies the open model declares, tagged with the file they were read from. */
  readonly availableStudies: {
    readonly fileAbs: string | null;
    readonly studies: readonly InkStudyDescriptor[];
  };
  /**
   * `verify`, `study:<name>`, `flow:<name>:<field>` or `check:<key>` while that overlay is being
   * computed for the scene it was asked about. An edit, another model or a restarted engine ends it.
   */
  readonly motionCheck: MotionCheck | null;
  readonly busyOverlayKey: string | null;
  /** User's chosen 3D presentation (`streamlines` or `slice`) per flow overlay id. */
  readonly flowPresentationByOverlay: Readonly<Record<string, InkFlowPresentation>>;
  readonly setOpen: (open: boolean) => void;
  readonly setActiveTarget: (target: InkApiTarget | null) => void;
  readonly toggle: () => void;
  readonly setCheckTone: (tone: CheckTone) => void;
  readonly setEngineState: (state: InkEngineStateSummary | null) => void;
  readonly clearInspection: () => void;
  /** Drops every trace of the open scene: model, checks, overlays, motion, joints. */
  readonly clearScene: () => void;
  /** Drops the cached scene unless it belongs to `projectRoot`; `null` always drops it. */
  readonly clearSceneForProject: (projectRoot: string | null) => void;
  /**
   * The model the stage asked the engine to open (a pick or the primary model's auto-open), until
   * the engine reports that very file open or the open fails.
   */
  readonly openingModelPath: string | null;
  /** The ticket of the latest open; an older open's failure never touches a newer one. */
  readonly openingModelTicket: number;
  /** The file already open when the latest open began, so its stale SSE echoes don't settle it. */
  readonly openingModelFrom: string | null;
  /** True once the latest `/api/ink/open` HTTP call returned ok. */
  readonly openingModelAccepted: boolean;
  /** Starts an open that supersedes every earlier one, and returns its ticket. */
  readonly beginModelOpen: (path: string) => number;
  /** Once the request succeeds, a later engine switch or close can also settle it. */
  readonly acceptModelOpen: (ticket: number) => void;
  /** Ends a failed open; false (and nothing changes) when a newer open has taken over. */
  readonly failModelOpen: (ticket: number) => boolean;
  /** Settles a pending open when engine state confirms the model opened, switched, or closed. */
  readonly settleModelOpen: (state: InkEngineStateSummary) => void;
  readonly setSelectedPart: (part: InkSelectionSummary | null) => void;
  readonly setActions: (actions: InkStageActions) => void;
  readonly askAboutPart: (part: string) => void;
  readonly clearPendingPartPrompt: (nonce: number) => void;
  /** Puts `text` in the message box, which stays on screen beside the open viewer. */
  readonly askInChat: (text: string, checkReport?: string) => void;
  readonly suggestStarter: (text: string) => void;
  readonly clearPendingChatPrompt: (nonce: number) => void;
  readonly setOverlaySelection: (selection: InkOverlaySelection) => void;
  readonly setAvailableStudies: (
    fileAbs: string | null,
    studies: readonly InkStudyDescriptor[],
  ) => void;
  readonly setBusyOverlayKey: (key: string | null) => void;
  readonly setFlowPresentation: (overlayId: string, mode: InkFlowPresentation) => void;
  /** The latest on-demand requirements run; any other model, revision or source drops it. */
  readonly requirements: InkRequirementsState;
  readonly beginRequirements: (
    modelKey: string,
  ) => (
    outcome:
      | { readonly report: InkRequirementsReport }
      | { readonly error: string }
      | { readonly stale: true },
  ) => void;
  readonly motion: InkMotionState;
  /**
   * Points the playhead at a scene. Another scene starts stopped at `time`. The same scene keeps
   * its playhead: hidden (`span` null) it stops there and reports it, and an edit to how long it
   * runs keeps it playing.
   */
  readonly setMotionScene: (
    sceneKey: string | null,
    span: InkMotionSpan | null,
    time: number | undefined,
  ) => void;
  /** Moves the playhead within its range, or within `span` when the time came with its own. */
  readonly setMotionTime: (time: number, span?: InkMotionSpan | null) => void;
  /** Seek like a completed scrub, including when the play bar was hidden. */
  readonly showWrittenPose: (time: number | null | undefined) => void;
  /** Playing hands the stage back to the demo routine, so it ends manual joint mode. */
  readonly setMotionPlaying: (playing: boolean, from?: number | "start") => void;
  readonly toggleMotionPlaying: () => void;
  /** Playing, but the scene on screen has no motion in it yet: it starts by itself once one that has is there. */
  readonly motionWaits: boolean;
  readonly setMotionWaits: (waits: boolean) => void;
  readonly toggleMotionMode: () => void;
  /** Starts a scrub: pauses playback, ends manual joint mode, holds off engine time updates. */
  readonly beginMotionScrub: () => void;
  /** The user let go: the scrubbed time stands, and the stage tells the engine. */
  readonly endMotionScrub: () => void;
  /** The scrub was cut short (the stage closed mid-drag): back to where it began, untold. */
  readonly cancelMotionScrub: () => void;

  /** The open model's movable joints, from `GET /api/ink/joints`. */
  readonly joints: readonly InkJointDescriptor[];
  /** Which scene `joints` describe; a new one resets every pose. */
  readonly jointsSceneKey: string | null;
  /** Positions the user set (degrees or mm); a joint absent here sits at its default. */
  readonly jointValues: JointNumbers;
  readonly jointSpins: JointFlags;
  /** Wires carried between parts a pose has moved apart, by path: drawn by a guess. */
  readonly carriedWires: readonly string[];
  readonly setCarriedWires: (paths: readonly string[]) => void;
  /** Drive speeds the user dialed; absent means the joint's default speed. */
  readonly jointSpeeds: JointNumbers;
  readonly controlsOpen: boolean;
  readonly motionDockOpen: boolean;
  /** True while the open model is drawn on the stage, so stage chrome over it has something to sit on. */
  readonly sceneVisible: boolean;
  readonly setSceneVisible: (visible: boolean) => void;
  /** True once the viewport applies rotation overrides, so turning joints move live in 3D. */
  readonly jointRotationLive: boolean;
  readonly setJointRotationLive: (live: boolean) => void;
  /** A new scene starts every joint and parameter at home; the same one carries what still fits. */
  readonly setJointsForScene: (
    sceneKey: string | null,
    joints: readonly InkJointDescriptor[],
    params?: readonly InkParamDescriptor[],
  ) => void;
  /** Moving a joint pauses the demo routine and enters manual joint mode. */
  readonly setJointValue: (jointId: string, value: number) => void;
  /** Takes the model back from the routine, to rest. */
  readonly restMotion: () => void;
  /** Homes the joint, stops it if it is a drive, and forgets its dialed speed. */
  readonly resetJoint: (jointId: string) => void;
  readonly toggleJointSpin: (jointId: string) => void;
  readonly setJointSpeed: (jointId: string, speed: number) => void;
  /** Advances every spinning drive by `dt` seconds. */
  readonly stepJointSpins: (dt: number) => void;
  /** Homes every joint, stops every drive and forgets dialed speeds. */
  readonly resetAllJoints: () => void;
  /** Stops drives where they are (leaving the 3D viewer or starting markup). */
  readonly pauseJointSpins: () => void;
  readonly setControlsOpen: (open: boolean) => void;

  /** The open model's geometry parameters with a slider, from `GET /api/ink/joints`. */
  readonly params: readonly InkParamDescriptor[];
  /** Values the user previews, in each parameter's unit; one absent sits at the file's value. */
  readonly paramValues: JointNumbers;
  /**
   * The parameter slider held down, every previewed value when it was grabbed, and the gesture
   * that holds it: only that gesture's release or cancel ends it.
   */
  readonly paramDrag: {
    readonly name: string;
    readonly from: JointNumbers;
    readonly gesture: number;
  } | null;
  /** Bumps when the previewed values stand and are built exactly now: a release, reset or pick. */
  readonly paramsCommitSeq: number;
  /**
   * Bumps when the user moves a value (a drag, a key step). Values the engine reports, and a new
   * scene's, never do: only a move is the user's to send.
   */
  readonly paramsMoveSeq: number;
  /** Values the engine refused and dropped, by parameter, with the kernel's reason. */
  readonly paramsRefused: Readonly<Record<string, string>>;
  /** True when the engine could not be reached with the last values: the sliders show its own. */
  readonly paramsWriteFailed: boolean;
  /** Sweep parameters the engine would not sweep; they rebuild for the rest of the scene. */
  readonly paramsRebuildOnly: JointFlags;
  /** Recent scenes the engine drew with a parameter swept as the timeline, by bundle key. */
  readonly paramSweepScenes: Readonly<Record<string, InkParamSweepScene>>;
  /** Moves a parameter's preview; a held sweep follows at frame rate, a rebuild after a pause. */
  readonly setParamValue: (name: string, value: number) => void;
  /** Sets a value that stands at once (a case picked). */
  readonly commitParamValue: (name: string, value: number) => void;
  /**
   * Grabs a parameter's slider: playback pauses, and the joints it poses go home. The gesture
   * that holds it, or null when another already does.
   */
  readonly beginParamDrag: (name: string) => number | null;
  /** Gesture `gesture` lets go: the value stands. */
  readonly endParamDrag: (gesture: number) => void;
  /**
   * Gesture `gesture` was cut short: every value goes back to where it was at the grab, inside
   * the limits the parameters have now.
   */
  readonly cancelParamDrag: (gesture: number) => void;
  readonly resetParam: (name: string) => void;
  readonly resetAllParams: () => void;
  readonly markParamRebuildOnly: (name: string) => void;
  /**
   * Takes the values the engine reports previewing (one it dropped, another tab's, a restart),
   * and why it refused any it dropped.
   */
  readonly adoptEngineParams: (
    values: JointNumbers,
    dropped?: readonly { readonly name: string; readonly reason: string }[],
  ) => void;
  /** Records whether the last values reached the engine. */
  readonly noteParamsWrite: (failed: boolean) => void;

  /** The quality the user picked, saved on this device. */
  readonly quality: InkViewportQuality;
  readonly orthographic: boolean;
  readonly toggleProjection: () => void;
  /** Two fingers on a trackpad pan the model instead of zooming it. Saved on this device. */
  readonly trackpadPan: boolean;
  readonly setTrackpadPan: (trackpadPan: boolean) => void;
  /** The tier the viewport draws moving views at now, as it reports. */
  readonly resolvedQuality: InkResolvedViewportQuality;
  readonly setQuality: (quality: InkViewportQuality) => void;
  readonly setResolvedQuality: (resolved: InkResolvedViewportQuality) => void;
}

export type ViewerState = InkViewerStore;

/** A scene drawn with `name` swept as its timeline, and where the engine's playhead stood on it. */
export interface InkParamSweepScene extends InkParamSweepAxis {
  readonly at: number;
}

const NO_NUMBERS: JointNumbers = {};
const NO_FLAGS: JointFlags = {};
const NO_PARAMS: readonly InkParamDescriptor[] = [];
const NO_SWEEP_SCENES: Readonly<Record<string, InkParamSweepScene>> = {};
const NO_REFUSALS: Readonly<Record<string, string>> = {};
/** Drag gestures only grow, so a gesture from before a scene clear never ends a later drag. */
let lastParamGesture = 0;
/** Swept scenes remembered: enough for the one on screen and the builds racing it. */
const SWEEP_SCENES_KEPT = 8;

const withMotion = (state: ViewerState, patch: Partial<InkMotionState>) => ({
  motion: { ...state.motion, ...patch },
});

/**
 * The moment the stage shows. The playhead holds it once it points at a scene, including what
 * this tab has told the engine and not yet heard back.
 */
function selectStageTime(state: ViewerState): number | undefined {
  return state.motion.sceneKey !== null ? state.motion.time : state.engineState?.t;
}

/** True while any joint is moved or spinning, so its pose overrides the demo routine. */
export function selectManualJointsActive(state: ViewerState): boolean {
  return hasAnyActiveJointOverride(state.joints, state.jointValues, state.jointSpins);
}

/** The routine moves this joint, and is not at rest: its angle now is not one the page knows. */
export function selectJointLed(state: ViewerState, joint: InkJointDescriptor): boolean {
  const { span, playing, scrubbing, time } = state.motion;
  return joint.readsT && span !== null && (playing || scrubbing || time !== motionRestTime(span));
}

export function selectShowControls(state: ViewerState): boolean {
  return state.sceneVisible && (state.joints.length > 0 || state.params.length > 0);
}

/** Changes the local controls can reset. The engine may still be drawing another preview. */
export function selectLocalParamPreview(state: ViewerState): boolean {
  return hasParamPreview(state.params, state.paramValues);
}

/** The model card and motion controls must agree on whether the saved checks apply. */
export function selectParamsPreviewing(state: ViewerState): boolean {
  return enginePreviewsValues(state.engineState) || selectLocalParamPreview(state);
}

export function selectMotionPreview(state: ViewerState): boolean {
  return selectManualJointsActive(state) || selectParamsPreviewing(state);
}

/** True while `Reset all` has something to undo: a pose, a dialed drive speed or a previewed value. */
export function selectJointsResettable(state: ViewerState): boolean {
  return (
    selectManualJointsActive(state) ||
    Object.keys(state.jointSpeeds).length > 0 ||
    selectLocalParamPreview(state)
  );
}

/** Joint controls whose pose a previewed or held parameter already sets in the engine's picture. */
export function selectParamPosedJoints(state: ViewerState): ReadonlySet<string> {
  return paramPosedJoints(state.params, state.paramValues, state.paramDrag?.name ?? null);
}

/**
 * The moment the viewport shows for scene `loadedBundleKey`. A scene the engine drew with a
 * parameter swept as its timeline shows that parameter's value; any other shows the playhead.
 * Keyed on the scene on screen, not on what was asked: an armed sweep is never pulled back to the
 * playhead, and the playhead never lands on a sweep's axis.
 */
export function selectViewportTime(
  state: ViewerState,
  loadedBundleKey: string | null,
): number | undefined {
  const swept = loadedBundleKey ? state.paramSweepScenes[loadedBundleKey] : undefined;
  if (!swept) return selectStageTime(state);
  const param = state.params.find((candidate) => candidate.name === swept.name);
  return param ? sweepTime(swept, paramValueOf(param, state.paramValues)) : swept.at;
}

/** Remembers the scene of an engine state drawn with a parameter swept as its timeline. */
function rememberSweepScene(
  scenes: Readonly<Record<string, InkParamSweepScene>>,
  state: InkEngineStateSummary | null,
): Readonly<Record<string, InkParamSweepScene>> {
  if (!state || typeof state.bundleRevision !== "number") return scenes;
  // The engine names the sweep each drawable bundle was drawn with, a preview frame included,
  // so the first frame of a swept scene never starts on the routine's clock. An engine that does
  // not (no `showsFile`) has only the sweep asked for, which its finished builds draw.
  const axis =
    state.showsFile !== undefined ? state.shownSweep : isInkBuildReady(state) ? state.sweep : null;
  if (!axis) return scenes;
  const key = engineBundleKey(state);
  const known = scenes[key];
  if (known && known.name === axis.name && known.lo === axis.lo && known.hi === axis.hi)
    return scenes;
  const at = typeof state.t === "number" ? sweepTime({ lo: 0, hi: 1 }, state.t) : 0;
  const kept = Object.entries(scenes)
    .filter(([other]) => other !== key)
    .slice(-(SWEEP_SCENES_KEPT - 1));
  return Object.fromEntries([...kept, [key, { ...axis, at }]]);
}

/** True while any drive is turning, so Space stops the drives before it touches the routine. */
export function selectAnyJointSpinning(state: ViewerState): boolean {
  return Object.values(state.jointSpins).some(Boolean);
}

const CLEARED_JOINT_POSES = { jointValues: NO_NUMBERS, jointSpins: NO_FLAGS } as const;

const CLEARED_PARAMS = {
  params: NO_PARAMS,
  paramValues: NO_NUMBERS,
  paramDrag: null,
  paramsRebuildOnly: NO_FLAGS,
  paramsRefused: NO_REFUSALS,
  paramsWriteFailed: false,
} as const;

const CLEARED_JOINTS = {
  joints: NO_JOINTS,
  jointsSceneKey: null,
  ...CLEARED_JOINT_POSES,
  jointSpeeds: NO_NUMBERS,
  ...CLEARED_PARAMS,
} as const;

/** Every way a measurement ends clears its points and their anchors together. */
export const CLEARED_MEASURE = { measurePoints: [], measureAnchors: [] } as const;

const CLEARED_SELECTION = {
  selectedPart: null,
  selectedParts: [],
  isolated: false,
  carriedWires: NO_WIRES,
  hidden: [],
  measuring: false,
  ...CLEARED_MEASURE,
  measured: null,
  canvasMenu: null,
} as const;

const CLOSED_EXPLODE = { explodeOpen: false, explode: 0 } as const;

const CLEARED_SCENE = {
  engineState: null,
  agent: null,
  agentClearing: null,
  ...NO_MASS,
  resolvedTarget: null,
  ...CLEARED_SELECTION,
  ...CLOSED_EXPLODE,
  checkTone: "idle",
  overlaySelection: null,
  availableStudies: { fileAbs: null, studies: NO_STUDIES },
  motionCheck: null,
  busyOverlayKey: null,
  flowPresentationByOverlay: {},
  requirements: IDLE_REQUIREMENTS,
  openingModelPath: null,
  openingModelTicket: 0,
  openingModelFrom: null,
  openingModelAccepted: false,
  motion: IDLE_MOTION,
  motionWaits: false,
  ...CLEARED_JOINTS,
  paramSweepScenes: NO_SWEEP_SCENES,
  controlsOpen: false,
  motionDockOpen: false,
  sceneVisible: false,
} as const satisfies Partial<ViewerState>;

/** Pausing the local clock reports its final time. Cancelling a drag stays silent. */
const pausedMotion = (state: ViewerState) =>
  state.motion.playing || state.motion.scrubbing
    ? withMotion(state, {
        playing: false,
        scrubbing: false,
        timeCommitSeq: state.motion.timeCommitSeq + (state.motion.playing ? 1 : 0),
      })
    : {};

/** A hand on a joint takes the model back from the routine: what it sets starts from rest. */
const restedMotion = (state: ViewerState) => {
  const { span, playing, scrubbing, time, timeCommitSeq } = state.motion;
  if (!span) return {};
  const rest = motionRestTime(span);
  if (!playing && !scrubbing && time === rest) return {};
  return withMotion(state, {
    playing: false,
    scrubbing: false,
    time: rest,
    timeCommitSeq: timeCommitSeq + 1,
  });
};

/** Starting the demo routine takes the pose back from manual joints. */
const releasedJoints = (state: ViewerState) =>
  state.jointValues === NO_NUMBERS && state.jointSpins === NO_FLAGS ? {} : CLEARED_JOINT_POSES;

function findJoint(state: ViewerState, jointId: string): InkJointDescriptor | undefined {
  return state.joints.find((joint) => joint.id === jointId);
}

function findParam(state: ViewerState, name: string): InkParamDescriptor | undefined {
  return state.params.find((param) => param.name === name);
}

function sameRecord(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** Homes `ids`: their pose is in the engine's picture now, and an override would add to it. */
function homedJoints(state: ViewerState, ids: readonly string[] | undefined) {
  if (!ids?.some((id) => id in state.jointValues || state.jointSpins[id])) return {};
  const away = new Set(ids);
  const keep = <T>(record: Readonly<Record<string, T>>) =>
    Object.fromEntries(Object.entries(record).filter(([id]) => !away.has(id)));
  return { jointValues: keep(state.jointValues), jointSpins: keep(state.jointSpins) };
}

/** `values` with `param` at `value`, its key dropped once it is back at the file's value. */
function withParamValue(values: JointNumbers, param: InkParamDescriptor, value: number) {
  const { [param.name]: _previous, ...rest } = values;
  return isParamModified(param, value) ? { ...rest, [param.name]: value } : rest;
}

/** The open is over. An overlay run started while it was pending was asked about a scene now gone. */
const OPEN_ENDED = {
  openingModelPath: null,
  openingModelFrom: null,
  openingModelAccepted: false,
  busyOverlayKey: null,
} as const;

/** Open tickets only grow, so a ticket from before a scene clear never matches a later open. */
let lastModelOpenTicket = 0;

export const useInkViewerStore = create<InkViewerStore>((set, get) => ({
  // Start in the viewer before the first bundle arrives. Revealing a scene
  // later must not override the user’s choice of chat or viewer.
  open: startsWithDock(),
  activeTarget: null,
  checkTone: "idle",
  engineState: null,
  ...NO_MASS,
  resolvedTarget: null,
  ...CLEARED_SELECTION,
  ...CLOSED_EXPLODE,
  toggleExplode: () =>
    set((state) =>
      state.explodeOpen ? CLOSED_EXPLODE : { explodeOpen: true, explode: EXPLODE_DEFAULT },
    ),
  setExplode: (factor) => {
    const explode = clampExplode(factor);
    set((state) => ({ explode, explodeOpen: state.explodeOpen || explode > 0 }));
  },
  closeExplode: () => set(CLOSED_EXPLODE),
  inspectPart: null,
  inspectParts: null,
  inspected: null,
  agent: null,
  agentClearing: null,
  reveal: (instances) =>
    set((state) =>
      state.hidden.some((index) => instances.includes(index))
        ? { hidden: state.hidden.filter((index) => !instances.includes(index)) }
        : state,
    ),
  actions: NOOP_ACTIONS,
  pendingBotFocus: null,
  pendingPartPrompt: null,
  pendingChatPrompt: null,
  overlaySelection: null,
  availableStudies: { fileAbs: null, studies: NO_STUDIES },
  motionCheck: null,
  busyOverlayKey: null,
  flowPresentationByOverlay: {},
  waitingForDesign: null,
  showBuildProgress: (threadKey) =>
    set((state) =>
      !state.sceneVisible &&
      !state.openingModelPath &&
      isSettledEmptyProject(state.engineState, state.engineState?.project)
        ? { open: false, waitingForDesign: threadKey }
        : state,
    ),
  setOpen: (open) => set({ open, waitingForDesign: null }),
  setActiveTarget: (activeTarget) =>
    set((state) => ({
      activeTarget,
      waitingForDesign: null,
      motionCheck: sameInkApiTarget(activeTarget, state.activeTarget) ? state.motionCheck : null,
    })),
  toggle: () => get().setOpen(!get().open),
  setCheckTone: (checkTone) => set({ checkTone }),
  setEngineState: (engineState) =>
    set((state) => ({
      engineState,
      paramSweepScenes: rememberSweepScene(state.paramSweepScenes, engineState),
      ...massForDisplay(state, engineState),
      resolvedTarget:
        engineState && !isInkBuildReady(engineState)
          ? (engineState.refining && engineState.target) || state.resolvedTarget
          : (engineState?.target ?? null),
      ...sceneAnswers(state, engineState, state.openingModelPath),
    })),
  clearInspection: () =>
    set({
      ...CLEARED_SELECTION,
      ...CLOSED_EXPLODE,
      ...CLEARED_JOINT_POSES,
      controlsOpen: false,
    }),
  clearScene: () => set(CLEARED_SCENE),
  clearSceneForProject: (projectRoot) =>
    set((state) =>
      projectRoot !== null && engineStateBelongsToProject(state.engineState, projectRoot)
        ? state
        : CLEARED_SCENE,
    ),
  openingModelPath: null,
  openingModelTicket: 0,
  openingModelFrom: null,
  openingModelAccepted: false,
  beginModelOpen: (openingModelPath) => {
    const openingModelTicket = ++lastModelOpenTicket;
    const current = get().engineState;
    const openingModelFrom = current?.fileAbs || current?.file || null;
    set((state) => ({
      openingModelPath,
      openingModelTicket,
      openingModelFrom,
      openingModelAccepted: false,
      ...sceneAnswers(state, state.engineState, openingModelPath),
    }));
    return openingModelTicket;
  },
  acceptModelOpen: (ticket) =>
    set((state) =>
      state.openingModelTicket === ticket && state.openingModelPath !== null
        ? { openingModelAccepted: true }
        : state,
    ),
  failModelOpen: (ticket) => {
    if (get().openingModelTicket !== ticket || get().openingModelPath === null) return false;
    set(OPEN_ENDED);
    return true;
  },
  settleModelOpen: (engineState) =>
    set((state) => {
      if (state.openingModelPath === null) return state;
      const hasFile = Boolean(engineState.fileAbs || engineState.file);
      if (hasFile) {
        const matchesRequested =
          isSamePath(engineState.fileAbs, state.openingModelPath) ||
          isSamePath(engineState.file, state.openingModelPath);
        const isEchoOfPrevious =
          state.openingModelFrom !== null &&
          (isSamePath(engineState.fileAbs, state.openingModelFrom) ||
            isSamePath(engineState.file, state.openingModelFrom));
        // An earlier open (including the project's automatic one) can still be building
        // while the user's pick is on its way. Its result must not swallow a failed pick.
        return matchesRequested || (state.openingModelAccepted && !isEchoOfPrevious)
          ? OPEN_ENDED
          : state;
      }
      // After the open request succeeded, a non-building state with no open file means models closed.
      return state.openingModelAccepted && engineState.build?.state !== "building"
        ? OPEN_ENDED
        : state;
    }),
  setSelectedPart: (selectedPart) =>
    set((state) => ({
      selectedPart,
      selectedParts: selectedPart ? [selectedPart] : [],
      // Another part ends isolation; the same one, named again or at a new index, does not.
      isolated:
        state.isolated &&
        state.selectedParts.length === 1 &&
        state.selectedPart?.part === selectedPart?.part,
    })),
  setActions: (actions) => set({ actions }),
  askAboutPart: (part) =>
    set({
      pendingPartPrompt: { part, nonce: Date.now() },
    }),
  clearPendingPartPrompt: (nonce) =>
    set((state) =>
      state.pendingPartPrompt?.nonce === nonce ? { pendingPartPrompt: null } : state,
    ),
  askInChat: (text, checkReport) =>
    set({
      waitingForDesign: null,
      pendingChatPrompt: { text, nonce: Date.now(), checkReport },
    }),
  suggestStarter: (text) => set({ pendingChatPrompt: { text, nonce: Date.now() } }),
  clearPendingChatPrompt: (nonce) =>
    set((state) =>
      state.pendingChatPrompt?.nonce === nonce ? { pendingChatPrompt: null } : state,
    ),
  setOverlaySelection: (overlaySelection) => set({ overlaySelection }),
  setAvailableStudies: (fileAbs, studies) => set({ availableStudies: { fileAbs, studies } }),
  setBusyOverlayKey: (busyOverlayKey) => set({ busyOverlayKey }),
  setFlowPresentation: (overlayId, mode) =>
    set((state) => ({
      flowPresentationByOverlay: { ...state.flowPresentationByOverlay, [overlayId]: mode },
    })),
  requirements: IDLE_REQUIREMENTS,
  beginRequirements: (modelKey) => {
    const run: InkRequirementsState = { modelKey, status: "running", report: null, error: null };
    set({ requirements: run });
    return (outcome) => {
      const state = get();
      // A failed pick can return to the same key with a new run.
      if (state.requirements !== run) return;
      if (
        "stale" in outcome ||
        !isInkBuildReady(state.engineState) ||
        modelKey !== modelCheckKey(state.engineState, state.openingModelPath)
      ) {
        set({ requirements: IDLE_REQUIREMENTS });
        return;
      }
      set({
        requirements:
          "report" in outcome
            ? { modelKey, status: "ready", report: outcome.report, error: null }
            : { modelKey, status: "error", report: null, error: outcome.error },
      });
    };
  },
  motion: IDLE_MOTION,
  motionWaits: false,
  setMotionScene: (sceneKey, span, time) =>
    set((state) => {
      const motion = state.motion;
      if (motion.sceneKey !== sceneKey) {
        const start = typeof time === "number" && Number.isFinite(time) ? time : (span?.[0] ?? 0);
        return withMotion(state, {
          sceneKey,
          span,
          time: span ? clampMotionTime(start, span) : start,
          playing: false,
          scrubbing: false,
        });
      }
      if (sameMotionSpan(motion.span, span)) return state;
      if (!span) {
        // Off screen nothing plays. A drag cut short returns to where it began, untold.
        return withMotion(state, {
          span,
          time: motion.scrubbing ? motion.scrubOrigin : motion.time,
          playing: false,
          scrubbing: false,
          timeCommitSeq: motion.timeCommitSeq + (motion.playing ? 1 : 0),
        });
      }
      const clamped = clampMotionTime(motion.time, span);
      const movedStop = !motion.playing && !motion.scrubbing && clamped !== motion.time;
      return withMotion(state, {
        span,
        time: clamped,
        timeCommitSeq: motion.timeCommitSeq + (movedStop ? 1 : 0),
        scrubOrigin: clampMotionTime(motion.scrubOrigin, span),
      });
    }),
  setMotionTime: (time, span = get().motion.span) =>
    set((state) => {
      const next = span ? clampMotionTime(time, span) : time;
      if (next === state.motion.time) return state;
      return {
        ...withMotion(state, { time: next }),
        // (A joint moved by hand is posed from rest, and so belongs to no other moment.)
        ...(span && next !== motionRestTime(span) ? releasedJoints(state) : {}),
      };
    }),
  showWrittenPose: (time) =>
    set((state) => ({
      ...(time != null &&
        withMotion(state, {
          playing: false,
          time,
          timeCommitSeq: state.motion.timeCommitSeq + 1,
        })),
      ...releasedJoints(state),
    })),
  setMotionPlaying: (playing, from) =>
    set((state) => {
      const { motion } = state;
      if (!motion.span || (from === undefined && playing === motion.playing)) return state;
      // A held geometry slider owns the timeline; the routine waits where the grab paused it.
      if (playing && state.paramDrag) return state;
      if (!playing && from === undefined) return pausedMotion(state);
      // A numeric seek came from the engine. Only a restart paused during loading
      // leaves a new local time to report before the first frame.
      const time =
        from === "start" ? motion.span[0] : clampMotionTime(from ?? motion.time, motion.span);
      return {
        ...withMotion(state, {
          time,
          playing,
          scrubbing: false,
          timeCommitSeq: motion.timeCommitSeq + (from === "start" && !playing ? 1 : 0),
        }),
        // (As in `setMotionTime`.)
        ...(playing || from === "start" || time !== motionRestTime(motion.span)
          ? releasedJoints(state)
          : {}),
      };
    }),
  toggleMotionPlaying: () => get().setMotionPlaying(!get().motion.playing),
  setMotionWaits: (motionWaits) =>
    set((state) => (state.motionWaits === motionWaits ? state : { motionWaits })),
  toggleMotionMode: () =>
    set((state) => withMotion(state, { mode: state.motion.mode === "loop" ? "pingpong" : "loop" })),
  beginMotionScrub: () =>
    set((state) =>
      state.motion.span && !state.motion.scrubbing
        ? {
            ...withMotion(state, {
              playing: false,
              scrubbing: true,
              scrubOrigin: state.motion.time,
            }),
            ...releasedJoints(state),
          }
        : state,
    ),
  endMotionScrub: () =>
    set((state) =>
      state.motion.scrubbing
        ? withMotion(state, {
            scrubbing: false,
            timeCommitSeq: state.motion.timeCommitSeq + 1,
          })
        : state,
    ),
  cancelMotionScrub: () =>
    set((state) =>
      state.motion.scrubbing
        ? withMotion(state, { scrubbing: false, time: state.motion.scrubOrigin })
        : state,
    ),

  ...CLEARED_JOINTS,
  controlsOpen: false,
  motionDockOpen: false,
  sceneVisible: false,
  setSceneVisible: (sceneVisible) =>
    set((state) =>
      sceneVisible && state.waitingForDesign !== null
        ? { sceneVisible, open: true, waitingForDesign: null }
        : state.sceneVisible === sceneVisible
          ? state
          : { sceneVisible },
    ),
  jointRotationLive: false,
  setJointRotationLive: (jointRotationLive) => set({ jointRotationLive }),
  setJointsForScene: (sceneKey, joints, params = NO_PARAMS) =>
    set((state) => {
      if (sceneKey !== state.jointsSceneKey) {
        // A new model starts with its controls closed, so no stale drawer survives the switch.
        return {
          ...CLEARED_JOINTS,
          joints,
          params,
          jointsSceneKey: sceneKey,
          controlsOpen: false,
          motionDockOpen: false,
        };
      }
      const carried = carryJointState(
        joints,
        state.jointValues,
        state.jointSpins,
        state.jointSpeeds,
      );
      const clamped: Record<string, number> = {};
      for (const param of params) {
        if (param.name in state.paramValues)
          clamped[param.name] = clampParamValue(param, state.paramValues[param.name]!);
      }
      const paramValues = knownParamValues(params, clamped);
      const held = state.paramDrag && params.some((param) => param.name === state.paramDrag!.name);
      return {
        joints,
        jointValues: carried.values,
        jointSpins: carried.spins,
        jointSpeeds: carried.speeds,
        params,
        paramValues: sameParamValues(paramValues, state.paramValues)
          ? state.paramValues
          : paramValues,
        paramDrag: held ? state.paramDrag : null,
      };
    }),
  setCarriedWires: (paths) =>
    set((state) =>
      paths.length === state.carriedWires.length &&
      paths.every((path, k) => path === state.carriedWires[k])
        ? state
        : { carriedWires: paths },
    ),
  setJointValue: (jointId, value) =>
    set((state) => {
      const joint = findJoint(state, jointId);
      if (!joint || selectParamPosedJoints(state).has(jointId)) return state;
      const next = clampJointValue(joint, value);
      const motion = restedMotion(state);
      // A drag pinned at a stop or detent repeats its value. Re-posing the viewport would be waste.
      if (state.jointValues[jointId] === next && !("motion" in motion)) return state;
      return { ...motion, jointValues: { ...state.jointValues, [jointId]: next } };
    }),
  restMotion: () => set(restedMotion),
  resetJoint: (jointId) =>
    set((state) => {
      if (
        !(jointId in state.jointValues) &&
        !state.jointSpins[jointId] &&
        !(jointId in state.jointSpeeds)
      ) {
        return state;
      }
      const { [jointId]: _value, ...jointValues } = state.jointValues;
      const { [jointId]: _spin, ...jointSpins } = state.jointSpins;
      const { [jointId]: _speed, ...jointSpeeds } = state.jointSpeeds;
      return { jointValues, jointSpins, jointSpeeds };
    }),
  toggleJointSpin: (jointId) =>
    set((state) => {
      const joint = findJoint(state, jointId);
      if (
        !joint ||
        joint.controlKind !== "continuous" ||
        selectParamPosedJoints(state).has(jointId)
      )
        return state;
      if (state.jointSpins[jointId]) {
        const { [jointId]: _spin, ...jointSpins } = state.jointSpins;
        return { jointSpins };
      }
      return { ...restedMotion(state), jointSpins: { ...state.jointSpins, [jointId]: true } };
    }),
  setJointSpeed: (jointId, speed) =>
    set((state) => {
      const joint = findJoint(state, jointId);
      if (!joint) return state;
      const next = clampJointSpeed(joint, speed);
      const motion = selectJointLed(state, joint) ? restedMotion(state) : {};
      if (state.jointSpeeds[jointId] === next && !("motion" in motion)) return state;
      return { ...motion, jointSpeeds: { ...state.jointSpeeds, [jointId]: next } };
    }),
  stepJointSpins: (dt) =>
    set((state) => {
      const jointValues = advanceSpinningJoints(
        state.joints,
        state.jointValues,
        state.jointSpins,
        state.jointSpeeds,
        dt,
      );
      return jointValues === state.jointValues ? state : { jointValues };
    }),
  resetAllJoints: () => set({ ...CLEARED_JOINT_POSES, jointSpeeds: NO_NUMBERS }),
  pauseJointSpins: () =>
    set((state) => (Object.keys(state.jointSpins).length > 0 ? { jointSpins: NO_FLAGS } : state)),
  setControlsOpen: (controlsOpen) => set({ controlsOpen }),

  paramsCommitSeq: 0,
  paramsMoveSeq: 0,
  paramSweepScenes: NO_SWEEP_SCENES,
  setParamValue: (name, value) =>
    set((state) => {
      const param = findParam(state, name);
      if (!param) return state;
      const next = clampParamValue(param, value);
      // A drag pinned at an end repeats its value; nothing to send or draw.
      if (paramValueOf(param, state.paramValues) === next) return state;
      return {
        paramValues: withParamValue(state.paramValues, param, next),
        paramsMoveSeq: state.paramsMoveSeq + 1,
        // A reason under another slider leaves only once the drag ends, or it would move this one.
        paramsRefused: state.paramDrag ? state.paramsRefused : NO_REFUSALS,
        ...homedJoints(state, param.joints),
      };
    }),
  commitParamValue: (name, value) =>
    set((state) => {
      const param = findParam(state, name);
      if (!param) return state;
      const next = clampParamValue(param, value);
      if (paramValueOf(param, state.paramValues) === next) return state;
      return {
        paramValues: withParamValue(state.paramValues, param, next),
        paramsCommitSeq: state.paramsCommitSeq + 1,
        paramsRefused: NO_REFUSALS,
        ...homedJoints(state, param.joints),
      };
    }),
  beginParamDrag: (name) => {
    const state = get();
    const param = findParam(state, name);
    // One drag at a time: a second pointer never takes over, nor ends, the first one's.
    if (!param || state.paramDrag) return null;
    const gesture = ++lastParamGesture;
    // A sweep borrows the timeline, so the routine stops where it is.
    set({
      ...pausedMotion(state),
      paramDrag: { name, from: state.paramValues, gesture },
      ...homedJoints(state, param.joints),
    });
    return gesture;
  },
  endParamDrag: (gesture) =>
    set((state) =>
      state.paramDrag?.gesture === gesture
        ? {
            paramDrag: null,
            paramsCommitSeq: state.paramsCommitSeq + 1,
            paramsRefused: NO_REFUSALS,
          }
        : state,
    ),
  cancelParamDrag: (gesture) =>
    set((state) => {
      if (state.paramDrag?.gesture !== gesture) return state;
      // A save mid-drag can tighten a limit: the grab's value goes back inside it.
      const from: Record<string, number> = {};
      for (const param of state.params) {
        const value = state.paramDrag.from[param.name];
        if (value !== undefined) from[param.name] = clampParamValue(param, value);
      }
      const restored = knownParamValues(state.params, from);
      return {
        paramDrag: null,
        paramValues: sameParamValues(restored, state.paramDrag.from)
          ? state.paramDrag.from
          : restored,
        paramsCommitSeq: state.paramsCommitSeq + 1,
        paramsRefused: NO_REFUSALS,
      };
    }),
  resetParam: (name) =>
    set((state) => {
      if (!(name in state.paramValues)) return state;
      const { [name]: _value, ...paramValues } = state.paramValues;
      return {
        paramValues,
        paramsCommitSeq: state.paramsCommitSeq + 1,
        paramsRefused: NO_REFUSALS,
      };
    }),
  resetAllParams: () =>
    set((state) =>
      Object.keys(state.paramValues).length > 0
        ? {
            paramValues: NO_NUMBERS,
            paramsCommitSeq: state.paramsCommitSeq + 1,
            paramsRefused: NO_REFUSALS,
          }
        : state,
    ),
  markParamRebuildOnly: (name) =>
    set((state) =>
      state.paramsRebuildOnly[name]
        ? state
        : { paramsRebuildOnly: { ...state.paramsRebuildOnly, [name]: true } },
    ),
  adoptEngineParams: (values, dropped = []) =>
    set((state) => {
      const known = knownParamValues(state.params, values);
      const refused: Record<string, string> = {};
      for (const { name, reason } of dropped)
        if (state.params.some((param) => param.name === name)) refused[name] = reason;
      const sameValues = sameParamValues(known, state.paramValues);
      const sameRefusals = sameRecord(refused, state.paramsRefused);
      if (sameValues && sameRefusals) return state;
      return {
        paramValues: sameValues ? state.paramValues : known,
        paramsRefused: sameRefusals
          ? state.paramsRefused
          : Object.keys(refused).length > 0
            ? refused
            : NO_REFUSALS,
      };
    }),
  noteParamsWrite: (failed) =>
    set((state) => (state.paramsWriteFailed === failed ? state : { paramsWriteFailed: failed })),

  orthographic: readOrthographic(),
  toggleProjection: () =>
    set((state) => {
      const orthographic = !state.orthographic;
      try {
        browserStorage()?.setItem(PROJECTION_KEY, orthographic ? "orthographic" : "perspective");
      } catch {
        // Storage can be disabled. Keep the choice for this session.
      }
      return { orthographic };
    }),
  trackpadPan: readTrackpadPan(),
  setTrackpadPan: (trackpadPan) => {
    try {
      browserStorage()?.setItem(TRACKPAD_PAN_KEY, String(trackpadPan));
    } catch {
      // Storage can be disabled. Keep the choice for this session.
    }
    set({ trackpadPan });
  },
  ...qualityState(readInkViewportQuality()),
  setQuality: (quality) =>
    set((state) => {
      if (!isInkViewportQuality(quality) || quality === state.quality) return state;
      writeInkViewportQuality(quality);
      return qualityState(quality);
    }),
  setResolvedQuality: (resolvedQuality) =>
    set((state) => (state.resolvedQuality === resolvedQuality ? state : { resolvedQuality })),
}));
