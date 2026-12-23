import { create } from "zustand";

import {
  cameraPoseMoved,
  commitMarkupStroke,
  type MarkupCameraPose,
  type MarkupStroke,
  type MarkupTool,
} from "./inkMarkup.logic";
import type { ViewportHandle } from "./vendor/ink-viewport.js";
import { readViewportCameraPose } from "./viewer/types";

/** The live WebGPU viewport and its canvas, which a capture composites and picks against. */
export interface InkMarkupStageSource {
  readonly viewport: ViewportHandle;
  readonly canvas: HTMLCanvasElement;
}

/** A composited markup image and the spatial context line that explains it to the agent. */
export interface InkMarkupAttachment {
  readonly file: File;
  readonly contextLine: string;
}

const NO_STROKES: readonly MarkupStroke[] = [];
const NO_STAGE_SOURCE = (): InkMarkupStageSource | null => null;

interface InkMarkupStore {
  /** Drawing mode: the markup canvas sits over the stage and takes the pointer. */
  readonly active: boolean;
  readonly tool: MarkupTool;
  readonly strokes: readonly MarkupStroke[];
  /** Earlier stroke lists, newest last: Undo steps back through draws and clears alike. */
  readonly history: readonly (readonly MarkupStroke[])[];
  readonly future: readonly (readonly MarkupStroke[])[];
  /** The camera the strokes (and their history) were drawn under; a real move away drops them. */
  readonly anchorPose: MarkupCameraPose | null;
  /** Bumps on every change to the marks (draw, undo, redo, clear, camera move, reset or model switch). */
  readonly marksRevision: number;
  /** Bumps whenever the composer that takes markup attachments mounts, changes thread or leaves. */
  readonly composerClaim: number;
  readonly compositing: boolean;
  readonly attachToComposer: ((attachment: InkMarkupAttachment) => void) | null;
  readonly stageSource: () => InkMarkupStageSource | null;
  readonly setActive: (active: boolean) => void;
  readonly toggleActive: () => void;
  readonly setTool: (tool: MarkupTool) => void;
  readonly addStroke: (stroke: MarkupStroke, pose: MarkupCameraPose | null) => void;
  /** Steps back one change, unless the live camera has left the marks' view: then drops them. */
  readonly undo: () => void;
  readonly redo: () => void;
  /** Clears the marks; Undo brings them back until the camera moves. */
  readonly clearStrokes: () => void;
  /** Drops the strokes and leaves drawing mode (scene change, attach, send). */
  readonly reset: () => void;
  readonly noteCameraPose: (pose: MarkupCameraPose) => void;
  readonly setCompositing: (compositing: boolean) => void;
  readonly setStageSource: (source: (() => InkMarkupStageSource | null) | null) => void;
  readonly claimComposer: (attach: (attachment: InkMarkupAttachment) => void) => () => void;
}

const NO_HISTORY: readonly (readonly MarkupStroke[])[] = [];
/** Undo steps kept; one per stroke drawn or clear, well past what a review session needs. */
const MAX_HISTORY = 64;

function emptyMarks(state: InkMarkupStore) {
  return {
    strokes: NO_STROKES,
    history: NO_HISTORY,
    future: NO_HISTORY,
    anchorPose: null,
    marksRevision: state.marksRevision + 1,
  };
}

/** `strokes` as the new marks, the old ones one Undo away. */
function withHistory(state: InkMarkupStore, strokes: readonly MarkupStroke[]) {
  return {
    strokes,
    history: [...state.history, state.strokes].slice(-MAX_HISTORY),
    future: NO_HISTORY,
    marksRevision: state.marksRevision + 1,
  };
}

function stepHistory(state: InkMarkupStore, direction: "undo" | "redo") {
  const undo = direction === "undo";
  const strokes = (undo ? state.history : state.future).at(-1);
  if (!strokes) return state;
  // The settled-camera probe can lag an orbit.
  const live = readViewportCameraPose(state.stageSource()?.viewport);
  if (state.anchorPose && live && cameraPoseMoved(state.anchorPose, live)) return emptyMarks(state);
  return {
    strokes,
    history: undo ? state.history.slice(0, -1) : [...state.history, state.strokes],
    future: undo ? [...state.future, state.strokes] : state.future.slice(0, -1),
    marksRevision: state.marksRevision + 1,
  };
}

export const useInkMarkupStore = create<InkMarkupStore>((set, get) => ({
  active: false,
  tool: "draw",
  strokes: NO_STROKES,
  history: NO_HISTORY,
  future: NO_HISTORY,
  anchorPose: null,
  marksRevision: 0,
  composerClaim: 0,
  compositing: false,
  attachToComposer: null,
  stageSource: NO_STAGE_SOURCE,
  setActive: (active) => set({ active }),
  toggleActive: () => set((state) => ({ active: !state.active })),
  setTool: (tool) => set({ tool }),
  addStroke: (stroke, pose) =>
    set((state) => {
      if (state.anchorPose && pose && cameraPoseMoved(state.anchorPose, pose)) {
        return {
          ...emptyMarks(state),
          strokes: commitMarkupStroke(NO_STROKES, stroke),
          history: [NO_STROKES],
          anchorPose: pose,
        };
      }
      return {
        ...withHistory(state, commitMarkupStroke(state.strokes, stroke)),
        anchorPose: state.anchorPose ?? pose,
      };
    }),
  undo: () => set((state) => stepHistory(state, "undo")),
  redo: () => set((state) => stepHistory(state, "redo")),
  clearStrokes: () =>
    set((state) => (state.strokes.length > 0 ? withHistory(state, NO_STROKES) : state)),
  reset: () => set((state) => ({ active: false, ...emptyMarks(state) })),
  noteCameraPose: (pose) =>
    set((state) =>
      state.anchorPose && cameraPoseMoved(state.anchorPose, pose) ? emptyMarks(state) : state,
    ),
  setCompositing: (compositing) => set({ compositing }),
  setStageSource: (source) => set({ stageSource: source ?? NO_STAGE_SOURCE }),
  claimComposer: (attachToComposer) => {
    const composerClaim = get().composerClaim + 1;
    set({ composerClaim, attachToComposer });
    return () => {
      if (get().composerClaim === composerClaim) {
        set({ composerClaim: composerClaim + 1, attachToComposer: null });
      }
    };
  },
}));

/**
 * True while moving the camera on the person's behalf would destroy marks they can still see or
 * bring back. Orbiting is theirs to do; a flight to something they asked about waits.
 */
export function marksHoldView(
  state: Pick<
    InkMarkupStore,
    "active" | "strokes" | "history" | "future"
  > = useInkMarkupStore.getState(),
): boolean {
  return (
    state.strokes.length > 0 ||
    (state.active && (state.history.length > 0 || state.future.length > 0))
  );
}
