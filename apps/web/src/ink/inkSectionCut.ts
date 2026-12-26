import { create } from "zustand";

import type { SlicePlane } from "./vendor/ink-viewport.js";

export type SectionAxis = 0 | 1 | 2;
export type SceneBox = readonly [readonly number[], readonly number[]];

interface InkSectionCutStore {
  readonly active: boolean;
  readonly axis: SectionAxis;
  /**
   * Where the plane crosses the axis, in world millimetres. Null until the stage places it on the
   * model's mid-plane, which happens on opening and on every axis change.
   */
  readonly position: number | null;
  /** Where the cut was last put, which `position` returns to once a box that shrank past it grows back. */
  readonly chosen: number | null;
  /** The plane keeps the half on the axis's negative side instead of its positive side. */
  readonly flipped: boolean;
  /** The scene box the slider spans, read from the viewport as the cut opens and whenever what is shown changes. */
  readonly bounds: SceneBox | null;
  readonly toggle: () => void;
  readonly close: () => void;
  readonly setAxis: (axis: SectionAxis) => void;
  readonly setPosition: (position: number) => void;
  readonly flip: () => void;
  readonly reset: () => void;
  /** The stage's answer to a cut waiting for a place: the box, and which way the camera looks. */
  readonly place: (bounds: SceneBox, eyeDirection: readonly number[] | null) => void;
  /** What is shown changed: keeps the cut where it was put, inside the new box. */
  readonly refit: (bounds: SceneBox) => void;
}

export type InkSectionCutState = InkSectionCutStore;

const CLOSED = {
  active: false,
  position: null,
  chosen: null,
  flipped: false,
  bounds: null,
} as const;

/** The box moves by float noise as the viewport refits it; less than this is no change. */
const SAME_BOX_MM = 1e-3;

function sameBox(a: SceneBox | null, b: SceneBox): boolean {
  return (
    a !== null &&
    [0, 1, 2].every(
      (axis) =>
        Math.abs(a[0][axis]! - b[0][axis]!) < SAME_BOX_MM &&
        Math.abs(a[1][axis]! - b[1][axis]!) < SAME_BOX_MM,
    )
  );
}

export const useInkSectionCutStore = create<InkSectionCutStore>((set, get) => ({
  ...CLOSED,
  axis: 1,
  toggle: () => (get().active ? set(CLOSED) : set({ active: true, position: null })),
  close: () => {
    if (get().active) set(CLOSED);
  },
  setAxis: (axis) => {
    if (get().axis !== axis) set({ axis, position: null });
  },
  setPosition: (position) => {
    const { bounds, axis } = get();
    const chosen = bounds ? clampToBox(position, bounds, axis) : position;
    set({ position: chosen, chosen });
  },
  flip: () => set({ flipped: !get().flipped }),
  // Ask the stage to re-center on this axis and choose the far half from the current view.
  reset: () => set({ position: null }),
  place: (bounds, eyeDirection) => {
    const { axis } = get();
    const middle = midPlane(bounds, axis);
    set({
      bounds,
      position: middle,
      chosen: middle,
      flipped: keepsFarSideFlipped(axis, eyeDirection),
    });
  },
  refit: (bounds) => {
    const { axis, position, chosen, bounds: before } = get();
    if (position === null || sameBox(before, bounds)) return;
    set({ bounds, position: clampToBox(chosen ?? position, bounds, axis) });
  },
}));

/** The plane the viewport should cut along, or null when the cut is off or not yet placed. */
export function sectionCutPlane(
  state: Pick<
    InkSectionCutStore,
    "active" | "axis" | "position" | "flipped"
  > = useInkSectionCutStore.getState(),
): SlicePlane | null {
  if (!state.active || state.position === null) return null;
  const origin: [number, number, number] = [0, 0, 0];
  const normal: [number, number, number] = [0, 0, 0];
  origin[state.axis] = state.position;
  normal[state.axis] = state.flipped ? -1 : 1;
  return { origin, normal };
}

function midPlane(bounds: SceneBox, axis: SectionAxis): number {
  return ((bounds[0][axis] ?? 0) + (bounds[1][axis] ?? 0)) / 2;
}

export function clampToBox(position: number, bounds: SceneBox, axis: SectionAxis): number {
  const lo = bounds[0][axis] ?? position;
  const hi = bounds[1][axis] ?? position;
  return Math.min(Math.max(position, Math.min(lo, hi)), Math.max(lo, hi));
}

/**
 * The plane's normal points at the half it keeps, so the cut face looks the other way. Keeping the
 * half away from the camera turns the cut face, the part worth seeing, toward the viewer.
 */
function keepsFarSideFlipped(axis: SectionAxis, eyeDirection: readonly number[] | null): boolean {
  return (eyeDirection?.[axis] ?? 0) > 1e-6;
}

/** Signed millimetres from the box's mid-plane. */
export function formatSectionOffset(position: number, bounds: SceneBox, axis: SectionAxis): string {
  const offset = position - midPlane(bounds, axis);
  const rounded = Math.abs(offset) < 0.05 ? 0 : offset;
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "";
  return `${sign}${Math.abs(rounded).toFixed(1)} mm`;
}

/** A keyboard step for fine adjustment: about 400 stops across the box, never under 0.01 mm. */
export function sectionSliderStep(bounds: SceneBox, axis: SectionAxis): number {
  const span = Math.abs((bounds[1][axis] ?? 0) - (bounds[0][axis] ?? 0));
  return Math.max(0.01, Number((span / 400).toPrecision(1)));
}
