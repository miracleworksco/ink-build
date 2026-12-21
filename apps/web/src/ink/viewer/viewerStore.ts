import { create } from "zustand";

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
import { clampMotionTime, sameMotionSpan, type InkMotionSpan } from "../inkMotion.logic";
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
import { engineStateBelongsToProject, isSamePath } from "../inkProjectsHome.logic";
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
  IDLE_MOTION,
  NO_JOINTS,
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

function massForDisplay(state: InkViewerStore, next: InkEngineStateSummary | null) {
  if (!next || !isInkBuildReady(next)) return null;
  if (next.massState === "failed" || next.massState === "unavailable") return null;
  if (
    next.massState === "pending" ||
    next.mass?.status === "weighing" ||
    next.mass?.status === "moving"
  ) {
    if (next.bundleRevision == null || !(next.fileAbs || next.file)) return null;
    return next.project === state.engineState?.project &&
      sceneKey(next, null) === sceneKey(state.engineState, null)
      ? state.displayMass
      : null;
  }
  return modelMass(next.mass);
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

export type InspectPart = (
  query: string,
  focus: InkStageActions["focusPart"],
) => (() => void) | void;

interface InkViewerStore {
  readonly open: boolean;
  /** A foreground send from an empty stage shows progress until its first model arrives. */
  readonly waitingForDesign: string | null;
  readonly showBuildProgress: (threadKey: string) => void;
  readonly activeTarget: InkApiTarget | null;
  readonly checkTone: CheckTone;
  readonly engineState: InkEngineStateSummary | null;
  /** Display only. A pending engine payload can still contain the previous build's mass. */
  readonly displayMass: InkModelMass | null;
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
  /** A mounted stage owns the temporary appearance of the placement open in Parts. */
  readonly inspectPart: InspectPart | null;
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
  /** Drive speeds the user dialed; absent means the joint's default speed. */
  readonly jointSpeeds: JointNumbers;
  readonly controlsOpen: boolean;
  /** True while the open model is drawn on the stage, so stage chrome over it has something to sit on. */
  readonly sceneVisible: boolean;
  readonly setSceneVisible: (visible: boolean) => void;
  /** True once the viewport applies rotation overrides, so turning joints move live in 3D. */
  readonly jointRotationLive: boolean;
  readonly setJointRotationLive: (live: boolean) => void;
  readonly setJointsForScene: (
    sceneKey: string | null,
    joints: readonly InkJointDescriptor[],
  ) => void;
  /** Moving a joint pauses the demo routine and enters manual joint mode. */
  readonly setJointValue: (jointId: string, value: number) => void;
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

  /** The quality the user picked, saved on this device. */
  readonly quality: InkViewportQuality;
  readonly orthographic: boolean;
  readonly toggleProjection: () => void;
  /** The tier the viewport draws moving views at now, as it reports. */
  readonly resolvedQuality: InkResolvedViewportQuality;
  readonly setQuality: (quality: InkViewportQuality) => void;
  readonly setResolvedQuality: (resolved: InkResolvedViewportQuality) => void;
}

type ViewerState = InkViewerStore;

const NO_NUMBERS: JointNumbers = {};
const NO_FLAGS: JointFlags = {};

const withMotion = (state: ViewerState, patch: Partial<InkMotionState>) => ({
  motion: { ...state.motion, ...patch },
});

/**
 * The moment the stage shows. The playhead holds it once it points at a scene, including what
 * this tab has told the engine and not yet heard back.
 */
export function selectStageTime(state: ViewerState): number | undefined {
  return state.motion.sceneKey !== null ? state.motion.time : state.engineState?.t;
}

/** True while any joint is moved or spinning, so its pose overrides the demo routine. */
export function selectManualJointsActive(state: ViewerState): boolean {
  return hasAnyActiveJointOverride(state.joints, state.jointValues, state.jointSpins);
}

/** True while `Reset all` has something to undo: a manual pose or a dialed drive speed. */
export function selectJointsResettable(state: ViewerState): boolean {
  return selectManualJointsActive(state) || Object.keys(state.jointSpeeds).length > 0;
}

/** True while any drive is turning, so Space stops the drives before it touches the routine. */
export function selectAnyJointSpinning(state: ViewerState): boolean {
  return Object.values(state.jointSpins).some(Boolean);
}

const CLEARED_JOINT_POSES = { jointValues: NO_NUMBERS, jointSpins: NO_FLAGS } as const;

const CLEARED_JOINTS = {
  joints: NO_JOINTS,
  jointsSceneKey: null,
  ...CLEARED_JOINT_POSES,
  jointSpeeds: NO_NUMBERS,
} as const;

/** Every way a measurement ends clears its points and their anchors together. */
export const CLEARED_MEASURE = { measurePoints: [], measureAnchors: [] } as const;

const CLEARED_SELECTION = {
  selectedPart: null,
  selectedParts: [],
  isolated: false,
  hidden: [],
  measuring: false,
  ...CLEARED_MEASURE,
} as const;

const CLOSED_EXPLODE = { explodeOpen: false, explode: 0 } as const;

const CLEARED_SCENE = {
  engineState: null,
  displayMass: null,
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
  ...CLEARED_JOINTS,
  controlsOpen: false,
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

/** Starting the demo routine takes the pose back from manual joints. */
const releasedJoints = (state: ViewerState) =>
  state.jointValues === NO_NUMBERS && state.jointSpins === NO_FLAGS ? {} : CLEARED_JOINT_POSES;

function findJoint(state: ViewerState, jointId: string): InkJointDescriptor | undefined {
  return state.joints.find((joint) => joint.id === jointId);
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
  open: false,
  activeTarget: null,
  checkTone: "idle",
  engineState: null,
  displayMass: null,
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
      state.open && !state.sceneVisible ? { open: false, waitingForDesign: threadKey } : state,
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
      displayMass: massForDisplay(state, engineState),
      resolvedTarget:
        engineState && !isInkBuildReady(engineState)
          ? state.resolvedTarget
          : (engineState?.target ?? null),
      ...sceneAnswers(state, engineState, state.openingModelPath),
    })),
  clearInspection: () =>
    set({ ...CLEARED_SELECTION, ...CLOSED_EXPLODE, jointSpins: NO_FLAGS, controlsOpen: false }),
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
    set({ selectedPart, selectedParts: selectedPart ? [selectedPart] : [], isolated: false }),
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
      open: false,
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
      return next === state.motion.time ? state : withMotion(state, { time: next });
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
        ...(playing || from === "start" ? releasedJoints(state) : {}),
      };
    }),
  toggleMotionPlaying: () => get().setMotionPlaying(!get().motion.playing),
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
  setJointsForScene: (sceneKey, joints) =>
    set((state) => {
      if (sceneKey !== state.jointsSceneKey) {
        // A new model starts with its controls closed, so no stale drawer survives the switch.
        return { ...CLEARED_JOINTS, joints, jointsSceneKey: sceneKey, controlsOpen: false };
      }
      const carried = carryJointState(
        joints,
        state.jointValues,
        state.jointSpins,
        state.jointSpeeds,
      );
      return {
        joints,
        jointValues: carried.values,
        jointSpins: carried.spins,
        jointSpeeds: carried.speeds,
      };
    }),
  setJointValue: (jointId, value) =>
    set((state) => {
      const joint = findJoint(state, jointId);
      if (!joint) return state;
      return {
        ...pausedMotion(state),
        jointValues: { ...state.jointValues, [jointId]: clampJointValue(joint, value) },
      };
    }),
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
      if (!joint || joint.controlKind !== "continuous") return state;
      if (state.jointSpins[jointId]) {
        const { [jointId]: _spin, ...jointSpins } = state.jointSpins;
        return { jointSpins };
      }
      return { ...pausedMotion(state), jointSpins: { ...state.jointSpins, [jointId]: true } };
    }),
  setJointSpeed: (jointId, speed) =>
    set((state) => {
      const joint = findJoint(state, jointId);
      if (!joint) return state;
      return { jointSpeeds: { ...state.jointSpeeds, [jointId]: clampJointSpeed(joint, speed) } };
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
