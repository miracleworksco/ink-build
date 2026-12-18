import type { RefObject } from "react";

import type { InkApiTarget } from "../inkApi";
import type { InkRequirementItem } from "../inkEvidence.logic";
import type { InkCheckSummary } from "../inkChecks.logic";
import type { CameraPose, EngineEvent, EngineStateDto, Selection } from "../vendor/engine-dto";
import type { InkMotionMode, InkMotionSpan } from "../inkMotion.logic";
import type { InkOverlayChoice, InkOverlaySummary, InkStudyDescriptor } from "../inkOverlays.logic";
import type {
  PartOverride,
  PickResult,
  SimOverlay,
  ViewPresetName,
  ViewportHandle,
} from "../vendor/ink-viewport.js";

// Older engines and local picks carry only part of the current wire response.
export type InkSelectionSummary = Pick<Selection, "part"> &
  Partial<Selection> & {
    readonly instance?: number | null;
    readonly exact?: boolean;
  };

type WireState = Omit<
  EngineStateDto,
  | "selection"
  | "build"
  | "parts"
  | "mass"
  | "checks"
  | "overlays"
  | "timeSpan"
  | "partColors"
  | "keepParts"
  | "catalog"
  | "studies"
  | "checksMeta"
  | "declaredRequirements"
>;
type PartialBuild<T> = T extends unknown ? Partial<T> : never;
export type InkEngineStateSummary = Readonly<Partial<WireState>> & {
  readonly selection?: InkSelectionSummary | null;
  readonly build?: PartialBuild<EngineStateDto["build"]>;
  readonly parts?: readonly (Pick<EngineStateDto["parts"][number], "id"> &
    Partial<EngineStateDto["parts"][number]>)[];
  readonly mass?: Partial<Omit<NonNullable<EngineStateDto["mass"]>, "center_of_mass_mm">> | null;
  readonly timeSpan?: Readonly<EngineStateDto["timeSpan"]> | null;
  readonly partColors?: Readonly<Record<string, readonly number[]>>;
  readonly keepParts?: readonly string[];
  readonly catalog?: readonly EngineStateDto["catalog"][number][];
  readonly studies?: readonly InkStudyDescriptor[];
  readonly checks?: readonly InkCheckSummary[];
  readonly checksMeta?: import("../inkEvidence.logic").InkChecksMeta | null;
  readonly declaredRequirements?: readonly import("../inkEvidence.logic").InkDeclaredRequirement[];
  readonly overlays?: readonly InkOverlaySummary[];
};

export function engineBundleKey(state: InkEngineStateSummary): string {
  return `${state.instanceId ?? "default"}:${state.bundleRevision}`;
}

export type CameraPosePayload = Pick<CameraPose, "eye" | "target">;

// Shared helpers read optional fields across variants, including legacy events.
type EventFields<T> = T extends unknown ? keyof T : never;
type EventValue<T, K> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;
export type InkSseEventPayload = Pick<EngineEvent, "type"> & {
  readonly [
    K in Exclude<EventFields<EngineEvent>, "type" | "state" | "pose" | "camera" | "overlay">
  ]?: EventValue<EngineEvent, K>;
} & {
  readonly state?: InkEngineStateSummary;
  readonly pose?: CameraPosePayload | null;
  readonly camera?: CameraPosePayload | null;
  readonly overlay?: InkOverlaySummary;
};

const VALID_VIEWS = new Set<ViewPresetName>([
  "iso",
  "front",
  "back",
  "left",
  "right",
  "top",
  "bottom",
]);

export function asViewPreset(value: string | null | undefined): ViewPresetName | null {
  if (!value) return null;
  return VALID_VIEWS.has(value as ViewPresetName) ? (value as ViewPresetName) : null;
}

export function asCameraPose(value: unknown): CameraPosePayload | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { eye?: unknown; target?: unknown };
  const isVec3 = (v: unknown): v is [number, number, number] =>
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((n) => typeof n === "number" && Number.isFinite(n));
  if (!isVec3(candidate.eye) || !isVec3(candidate.target)) return null;
  return { eye: candidate.eye, target: candidate.target };
}

/**
 * The camera the viewport is showing. The runtime's handle has no camera getter and never
 * reports moves, so this reads its player's state, where `center` is the orbit target.
 */
export function readViewportCameraPose(
  viewport: Pick<ViewportHandle, "player"> | null | undefined,
): CameraPosePayload | null {
  const state = viewport?.player?.getCameraState?.();
  return state ? asCameraPose({ eye: state.eye, target: state.center }) : null;
}

/**
 * Controls where Space keeps its own meaning instead of playing: toggling a choice, or pressing a
 * button that belongs to the app around the viewer (a sidebar row, Send, a dialog's button).
 */
export function isChoiceControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      "[role='menuitem'], [role='option'], [role='tab'], [role='checkbox'], [role='switch'], [role='radio'], [data-ink-controls-panel]",
    ) !== null
  ) {
    return true;
  }
  // Only the viewer owns playback on its buttons. New app surfaces keep native activation.
  return (
    target.closest("button, a[href], summary, [role='button']") !== null &&
    target.closest("[data-ink-stage-bounds]") === null
  );
}

export interface InkStageActions {
  readonly focusPart: (query: string) => void;
  /** Fly to the check's witness in 3D, running Ink Verify first when no Checks overlay is loaded. */
  readonly focusCheck: (check: InkCheckSummary) => void;
  readonly selectOverlay: (choice: InkOverlayChoice) => void;
  readonly focusWitness: (overlayId: string, witnessId: string) => void;
  /** Runs the open model's requirements (`ink require`); only ever on the user's ask. */
  readonly runRequirements: () => void;
  /** Fly to where a requirement fails: its Verify witness, its witness point, else its part. */
  readonly focusRequirement: (requirement: InkRequirementItem) => void;
  readonly openModel: (file: string) => void;
  readonly pickPart: (hit: PickResult | null, extend: boolean) => void;
  /** Selects these occurrences as a Shift-click run would, the last one primary; empty clears. */
  readonly selectParts: (parts: readonly InkSelectionSummary[]) => void;
  readonly clearSelection: () => void;
  /** Fly back to the home view of the whole model. */
  readonly resetView: () => void;
  /** Fly to a named view (the view cube's faces) or a yaw and pitch (its edges and corners). */
  readonly setView: (
    view: ViewPresetName | { readonly yaw: number; readonly pitch: number },
  ) => void;
  /** Frame the selected part, or the whole model when nothing (on screen) is selected. */
  readonly frameSelection: () => void;
  /** Fly back to a view the stage showed earlier (where Parts found the camera before a part). */
  readonly showCameraPose: (pose: CameraPosePayload) => void;
}

export const NOOP_ACTIONS: InkStageActions = {
  focusPart: () => undefined,
  focusCheck: () => undefined,
  selectOverlay: () => undefined,
  focusWitness: () => undefined,
  runRequirements: () => undefined,
  focusRequirement: () => undefined,
  openModel: () => undefined,
  pickPart: () => undefined,
  selectParts: () => undefined,
  clearSelection: () => undefined,
  resetView: () => undefined,
  setView: () => undefined,
  frameSelection: () => undefined,
  showCameraPose: () => undefined,
};

/**
 * A stage failure as the user reads it: a short plain-English title, with the raw compiler, network
 * or GPU text kept aside as `detail` for Ask bot to fix and Copy details.
 */
export interface StageError {
  readonly kind: "build" | "bundle" | "overlay" | "webgpu" | "open";
  readonly title: string;
  readonly detail?: string | null;
  readonly modelName?: string | null;
  readonly modelPath?: string | null;
}

export interface ViewportRecoveryNotice {
  readonly kind: "webgpu" | "engine_starting" | "engine_error" | "engine_missing";
  readonly title: string;
  readonly detail: string;
  readonly hint?: string | null;
}

export interface InkEngineStatusReply {
  readonly available?: boolean;
  readonly bootState?: "starting" | "ready" | "failed" | "unavailable";
  readonly reason?: string | null;
  readonly lastError?: string | null;
  readonly lastErrorHint?: string | null;
  /** No viewer engine on this computer at all, so Retry cannot help. */
  readonly viewerMissing?: boolean;
}

export const NO_OVERLAYS: readonly InkOverlaySummary[] = [];
export const NO_STUDIES: readonly InkStudyDescriptor[] = [];

/** The stage's motion playhead. The stage mirrors `time` into the viewport on every change. */
export interface InkMotionState {
  /** Which scene the playhead belongs to; a new one resets playback. */
  readonly sceneKey: string | null;
  /** `[t0, t1]` while a moving model is on screen, else null (and the play bar hides). */
  readonly span: InkMotionSpan | null;
  readonly time: number;
  readonly playing: boolean;
  readonly mode: InkMotionMode;
  /** True while the user drags the scrubber; engine time updates wait until it ends. */
  readonly scrubbing: boolean;
  /** Where the playhead stood when the scrub began; a cancelled scrub returns there. */
  readonly scrubOrigin: number;
  /** A local pause or completed scrub needs reporting. An engine seek does not. */
  readonly timeCommitSeq: number;
}

export const IDLE_MOTION: InkMotionState = {
  sceneKey: null,
  span: null,
  time: 0,
  playing: false,
  mode: "loop",
  scrubbing: false,
  scrubOrigin: 0,
  timeCommitSeq: 0,
};

/** One movable joint of the open model, as `GET /api/ink/joints` describes it. */
export interface InkJointDescriptor {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly subsystem: string | null;
  readonly kind: "turn" | "slide";
  readonly axis: "x" | "y" | "z";
  readonly worldOrigin: readonly [number, number, number];
  readonly worldAxis: readonly [number, number, number];
  /** `bounded` joints get a position slider; `continuous` ones are drives with a spin toggle. */
  readonly controlKind: "bounded" | "continuous";
  /** Degrees for `turn`, millimetres for `slide`. */
  readonly defaultValue: number;
  readonly limits: readonly [number, number] | null;
  /** Degrees or millimetres per second. */
  readonly speedLimits: readonly [number, number] | null;
  readonly defaultSpeed: number;
  readonly readsT: boolean;
  readonly affectedParts: readonly string[];
  readonly parentJointId: string | null;
}

export interface InkJointsResponse {
  readonly ok: boolean;
  readonly file: string | null;
  readonly bundleRevision: number | null;
  readonly joints: readonly InkJointDescriptor[];
  readonly error?: string;
}

export const NO_JOINTS: readonly InkJointDescriptor[] = [];

export type PartOverrideRecord = Readonly<Record<string, PartOverride>>;

/**
 * The imperative viewport state the stage's hooks share. Fields end in `Ref` so hooks can
 * destructure and write them inside effects.
 */
export interface InkStageRefs {
  readonly viewportRef: RefObject<ViewportHandle | null>;
  readonly activeTargetRef: RefObject<InkApiTarget | null>;
  /** The scene shown; overlays wait for one, and a new one re-maps their parts. */
  readonly loadedBundleKeyRef: RefObject<string | null>;
  readonly pushedOverlayKeyRef: RefObject<string | null>;
  /** True while a flow overlay owns the slice plane or the ghosted housing. */
  readonly flowVisualActiveRef: RefObject<boolean>;
  readonly decodedOverlaysRef: RefObject<Map<string, Promise<SimOverlay | null>>>;
  /** Counts overlay pushes; one that finishes after a newer push started uploads nothing. */
  readonly overlayPushGenerationRef: RefObject<number>;
  /** Flow ghosting, merged with the joint poses on every push. */
  readonly visualOverridesRef: RefObject<PartOverrideRecord | null>;
  /** Joint poses keyed by part path, parents before children so a child's pose wins. */
  readonly jointOverridesRef: RefObject<ReadonlyMap<string, PartOverride>>;
  /** Observe a change in rendered time before confirming a demonstration. */
  readonly playbackReplyRef: RefObject<{
    after: number | null;
    confirm: (t: number) => void;
  } | null>;
  /** An outside seek cancels the queued stop but leaves the current write in flight. */
  readonly motionStopsRef: RefObject<{
    sending: { time: number; echoed: boolean } | null;
    waiting: number | null;
    unheard: number[];
  } | null>;
}
