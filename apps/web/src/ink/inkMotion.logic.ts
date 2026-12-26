import { engineStateBelongsToProject, hasRenderableScene } from "./inkProjectsHome.logic";
import type { InkEngineSceneIdentity } from "./inkProjectsHome.logic";
import type { InkEngineStateSummary } from "./viewer/types";

/** `loop` wraps t1 → t0; `pingpong` bounces back and forth between the ends. */
export type InkMotionMode = "loop" | "pingpong";

export type InkMotionSpan = readonly [number, number];

export type MotionCheck =
  | { readonly status: "running" }
  | { readonly status: "error"; readonly message: string }
  | {
      /** `ink interfere`'s own verdict over the motion. */
      readonly status: "passed" | "failed" | "incomplete";
      readonly pair: string | null;
      readonly time: number | null;
    };

/** Spans shorter than this are a static model that happens to carry a time axis. */
const MIN_MOTION_SPAN = 1e-6;

export interface InkMotionSceneState
  extends InkEngineSceneIdentity, Pick<InkEngineStateSummary, "sweep" | "shownSweep"> {
  readonly timeSpan?: readonly [number, number] | null;
}

/**
 * The open model's motion range, or null when there is nothing to play: no scene, a scene from
 * another project, a static model (missing, non-finite or zero-length `timeSpan`), or a geometry
 * parameter swept as the timeline (asked, or drawn on the scene shown), whose `timeSpan` and `t`
 * are the sweep's, not a routine's.
 */
export function motionSpan(
  state: InkMotionSceneState | null | undefined,
  projectRoot: string | null | undefined,
): InkMotionSpan | null {
  if (
    !state ||
    !hasRenderableScene(state) ||
    !engineStateBelongsToProject(state, projectRoot) ||
    state.sweep ||
    state.shownSweep
  ) {
    return null;
  }
  const span = state.timeSpan;
  if (!Array.isArray(span) || span.length !== 2) return null;
  const [t0, t1] = span;
  if (typeof t0 !== "number" || typeof t1 !== "number") return null;
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 - t0 <= MIN_MOTION_SPAN) return null;
  return [t0, t1];
}

export function sameMotionSpan(a: InkMotionSpan | null, b: InkMotionSpan | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1];
}

export function withinMotionSpan(t: number, span: InkMotionSpan | null): boolean {
  return span !== null && Number.isFinite(t) && t >= span[0] && t <= span[1];
}

export function clampMotionTime(t: number, span: InkMotionSpan): number {
  if (!Number.isFinite(t)) return span[0];
  return Math.min(Math.max(t, span[0]), span[1]);
}

/** Where the routine leaves the model as its joints are told: their values, axes and limits are those at t = 0. */
export function motionRestTime(span: InkMotionSpan): number {
  return clampMotionTime(0, span);
}

export interface InkMotionPlayhead {
  readonly t: number;
  /** +1 forward, -1 backward (only ping-pong ever runs backward). */
  readonly direction: 1 | -1;
}

/** Advances the playhead `dt` seconds through `span`, wrapping (loop) or bouncing (ping-pong). */
export function stepMotion(
  playhead: InkMotionPlayhead,
  dt: number,
  span: InkMotionSpan,
  mode: InkMotionMode,
): InkMotionPlayhead {
  const [t0, t1] = span;
  const length = t1 - t0;
  const t = clampMotionTime(playhead.t, span);
  const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
  if (mode === "loop") {
    const offset = (((t - t0 + step) % length) + length) % length;
    // Landing exactly on t1 wraps to t0, so a loop never parks on the last frame.
    return { t: t0 + offset, direction: 1 };
  }
  // Unfold the bounce onto a sawtooth of period 2·length: [0, length) forward, the rest back.
  const unfolded = playhead.direction === 1 ? t - t0 : 2 * length - (t - t0);
  const phase = (((unfolded + step) % (2 * length)) + 2 * length) % (2 * length);
  return phase <= length
    ? { t: t0 + phase, direction: phase === length ? -1 : 1 }
    : { t: t0 + (2 * length - phase), direction: -1 };
}

/** The range input's step: fine enough to feel continuous, coarse enough to stay exact. */
export function motionStep(span: InkMotionSpan): number {
  return (span[1] - span[0]) / 1000;
}

/**
 * How far one scrubber keypress moves the playhead, in seconds: 1% of the span per arrow, 10%
 * with Shift or Page Up/Down. The range's own step (0.1%) would take a thousand presses to cross
 * a routine. Null for keys the range handles itself (Home, End) and every other key.
 */
export function motionKeyStep(key: string, shiftKey: boolean, span: InkMotionSpan): number | null {
  const length = span[1] - span[0];
  const fine = shiftKey ? length / 10 : length / 100;
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return fine;
    case "ArrowLeft":
    case "ArrowDown":
      return -fine;
    case "PageUp":
      return length / 10;
    case "PageDown":
      return -length / 10;
    default:
      return null;
  }
}

/** Fraction of the span already played, for the scrubber's progress fill. */
export function motionProgress(t: number, span: InkMotionSpan): number {
  return (clampMotionTime(t, span) - span[0]) / (span[1] - span[0]);
}

const FIGURE_SPACE = " ";

/**
 * `0.42 / 1.50 s`: elapsed over total with fixed decimals; the elapsed part is padded with
 * figure spaces to the total's width so the readout never changes width while playing.
 */
export function formatMotionReadout(t: number, span: InkMotionSpan): string {
  const total = span[1] - span[0];
  const decimals = total >= 100 ? 1 : 2;
  const totalText = total.toFixed(decimals);
  const elapsedText = (clampMotionTime(t, span) - span[0]).toFixed(decimals);
  return `${elapsedText.padStart(totalText.length, FIGURE_SPACE)} / ${totalText} s`;
}

/** Ink's own panels beside or over the model. They leave the viewer's keys alive. */
const VIEWER_PANEL = "[data-ink-viewer-panel], [data-thread-details-panel]";
/** Layers over the whole app. They own the keyboard outright, even before focus moves into them. */
export const MODAL_LAYER =
  '[aria-modal="true"], dialog[open], [role="alertdialog"], [role="menu"], [data-popup-open]:is([aria-haspopup="menu"], [aria-haspopup="listbox"], [aria-haspopup="true"])';
/** Those, and any popup or dialog that is not the viewer's own. */
const KEY_LAYER = [
  MODAL_LAYER,
  `[role="dialog"]:not(${VIEWER_PANEL}, :has(${VIEWER_PANEL}), [data-closed])`,
  `:is([data-slot="popover-popup"], [data-slot="select-popup"], [data-slot="combobox-popup"], [data-slot="autocomplete-popup"])[data-open]:not(:has(${VIEWER_PANEL}))`,
].join(",");

/** True when focus is in a control that reads every key itself, such as a shortcut recorder. */
export function readsOwnKeys(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-keybinding-capture], [role="listbox"]') !== null
  );
}

/** Chat owns its whole timeline and, before the first model, even an unfocused page. */
export function chatOwnsKey(target: EventTarget | null): boolean {
  return (
    (target instanceof Element && target.closest("[data-ink-dock]") !== null) ||
    document.querySelector('[data-ink-workspace="empty"]') !== null
  );
}

/** True when a viewer shortcut key belongs to something else. Escape is `useViewerEscape`'s. */
export function viewerKeyBlocked(event: KeyboardEvent, toggleStage = false): boolean {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return true;
  const target = event.target;
  if (readsOwnKeys(target)) return true;
  if (!toggleStage) {
    if (isEditableKeyTarget(target) || chatOwnsKey(target)) return true;
    // The right panel's other surfaces (a browser, a terminal, a file) read keys themselves.
    if (
      target instanceof Element &&
      target.closest("[data-preview-panel-mode]") &&
      !target.closest(VIEWER_PANEL)
    )
      return true;
  }
  return document.querySelector(KEY_LAYER) !== null;
}

/** True when a keypress belongs to text entry, so Space must type rather than play. */
export function isEditableKeyTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    // The scrubber is a range input, yet Space on it should still play or pause.
    return target.type !== "range" || !target.hasAttribute("data-ink-motion-scrubber");
  }
  return Boolean(target.closest("[contenteditable=''], [contenteditable='true']"));
}
