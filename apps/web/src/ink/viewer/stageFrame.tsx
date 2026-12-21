import { useEffect, useRef, type RefObject } from "react";
import { create } from "zustand";

import { observeResize } from "../../lib/observeResize";
import { animateCamera } from "../inkStageFocus";
import { useInkMarkupStore } from "../inkMarkupStore";
import type { FitInsets, ViewportHandle } from "../vendor/ink-viewport.js";
import { useInkViewerStore } from "./viewerStore";

/**
 * The part of the full-window stage that no glass covers, in client pixels, with the stage's own
 * size. One probe in the chat canvas measures it; the WebGPU fit and the stage overlays follow it.
 */
export interface InkStageFrame {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

/** Clears the top bar, left sidebar, and bottom composer stack when nothing has been measured. */
const FALLBACK_FIT_INSETS: Required<FitInsets> = { top: 0.06, right: 0, bottom: 0.23, left: 0.09 };
/** The viewport's own per-side limit; past it the fit box would shift instead of shrink. */
const MAX_SIDE_INSET = 0.45;
/** Opposite sides together leave at least this much of the stage for the model. */
const MAX_AXIS_INSETS = 0.65;
/** Minimum unobstructed width before fixed top overlays clamp to the probe instead of full width. */
const MIN_OVERLAY_LANE_WIDTH_PX = 320;
/** The chat shade toggle (`h-7`) and the gap kept above the bottom chrome. */
const SHADE_TOGGLE_PX = 28;
const BOTTOM_CHROME_GAP_PX = 8;

/** Horizontal bounds of the unobstructed stage, for fixed overlays centered on it. */
export const INK_STAGE_X = "left-[var(--ink-stage-left,0px)] right-[var(--ink-stage-right,0px)]";

const useInkStageFrameStore = create<{ readonly frame: InkStageFrame | null }>(() => ({
  frame: null,
}));

export function currentStageFrame() {
  return useInkStageFrameStore.getState().frame;
}

/** Calls `listener` each time the measured stage frame changes. */
export function subscribeStageFrame(listener: () => void): () => void {
  return useInkStageFrameStore.subscribe((state, previous) => {
    if (state.frame !== previous.frame) listener();
  });
}

/** A narrow window can put Details in a popover outside the measured chat lane. */
export function stageDetailsRect(doc: Document) {
  const card = doc.querySelector('[data-workspace-area="details"]')?.getBoundingClientRect();
  return card && card.width > 0 && card.height > 0 ? card : null;
}

const activeProbes = new Set<() => void>();

function fraction(value: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), MAX_SIDE_INSET) : 0;
}

/** Both insets of one axis, shrunk together so the box stays centered where the gaps say. */
function axisInsets(start: number, end: number): readonly [number, number] {
  const a = fraction(start);
  const b = fraction(end);
  const scale = a + b > MAX_AXIS_INSETS ? MAX_AXIS_INSETS / (a + b) : 1;
  const floor = (value: number) => Math.floor(value * scale * 1000) / 1000;
  return [floor(a), floor(b)];
}

/** Normalized `setFitInsets` for a measured frame, never collapsing or inverting the fit box. */
function stageFitInsets(frame: InkStageFrame | null): Required<FitInsets> {
  if (!frame || !(frame.width > 0) || !(frame.height > 0)) return FALLBACK_FIT_INSETS;
  const [left, right] = axisInsets(frame.left / frame.width, 1 - frame.right / frame.width);
  const [top, bottom] = axisInsets(frame.top / frame.height, 1 - frame.bottom / frame.height);
  return { top, right, bottom, left };
}

function fitInsetsKey(insets: Required<FitInsets>): string {
  return `${insets.top} ${insets.right} ${insets.bottom} ${insets.left}`;
}

/** Upper bound on a viewport fly glide; a snapshot starting within it may have interrupted a reframe. */
const REFRAME_GLIDE_WINDOW_MS = 1000;
const appliedFitInsets = new WeakMap<ViewportHandle, string>();
const lastReframeAt = new WeakMap<ViewportHandle, number>();
const activeSnapshots = new WeakMap<ViewportHandle, number>();
const snapshotStartState = new WeakMap<
  ViewportHandle,
  { readonly key: string; readonly interruptedReframe: boolean }
>();

/** A capture can temporarily replace the live camera and model. */
export function isCapturingSnapshot(viewport: ViewportHandle): boolean {
  return activeSnapshots.has(viewport);
}

function applyFitInsets(
  viewport: ViewportHandle,
  frame: InkStageFrame | null,
  reframe: boolean,
): void {
  const insets = stageFitInsets(frame);
  const key = fitInsetsKey(insets);
  const hadPrevious = appliedFitInsets.has(viewport);
  if (appliedFitInsets.get(viewport) === key) return;
  appliedFitInsets.set(viewport, key);
  if (typeof viewport.setFitInsets === "function") {
    viewport.setFitInsets(insets);
  }
  if (
    reframe &&
    hadPrevious &&
    frame !== null &&
    !isCapturingSnapshot(viewport) &&
    useInkViewerStore.getState().sceneVisible &&
    useInkMarkupStore.getState().strokes.length === 0 &&
    typeof viewport.focusPart === "function"
  ) {
    lastReframeAt.set(viewport, performance.now());
    viewport.focusPart("", animateCamera());
  }
}

/** A camera command supersedes any earlier automatic fit, even if it was still moving. */
export function stopStageReframe(viewport: ViewportHandle) {
  lastReframeAt.delete(viewport);
  snapshotStartState.delete(viewport);
}

/** Gives a freshly booted (or rebooted) viewport the current framing before its first fit. */
export function adoptInkStageFraming(viewport: ViewportHandle): void {
  applyFitInsets(viewport, useInkStageFrameStore.getState().frame, false);
}

// A snapshot can swap in another assembly and restore the original on completion.
// Keep that operation and live uploads in order. Downloads can still overlap.
const sceneChanges = new WeakMap<ViewportHandle, Promise<unknown>>();

export async function withViewportScene<T>(
  viewport: ViewportHandle,
  work: () => Promise<T>,
): Promise<T> {
  const previous = sceneChanges.get(viewport);
  const current = previous ? previous.then(work, work) : work();
  sceneChanges.set(viewport, current);
  try {
    return await current;
  } finally {
    if (sceneChanges.get(viewport) === current) sceneChanges.delete(viewport);
  }
}

/**
 * Runs a viewport snapshot capture and re-applies live fit insets afterward: `captureSnapshot`
 * restores whatever insets it read at start, which would otherwise overwrite a panel resize that
 * happened while capture was pending, and cancels any fly glide already in progress.
 */
export async function runViewportSnapshot<T>(
  viewport: ViewportHandle,
  capture: () => Promise<T>,
): Promise<T> {
  if (!snapshotStartState.has(viewport)) {
    const lastReframe = lastReframeAt.get(viewport);
    snapshotStartState.set(viewport, {
      key: fitInsetsKey(stageFitInsets(useInkStageFrameStore.getState().frame)),
      interruptedReframe:
        lastReframe !== undefined && performance.now() - lastReframe < REFRAME_GLIDE_WINDOW_MS,
    });
  }
  activeSnapshots.set(viewport, (activeSnapshots.get(viewport) ?? 0) + 1);
  try {
    return await capture();
  } finally {
    const remaining = (activeSnapshots.get(viewport) ?? 1) - 1;
    if (remaining > 0) {
      activeSnapshots.set(viewport, remaining);
    } else {
      activeSnapshots.delete(viewport);
      const startState = snapshotStartState.get(viewport);
      snapshotStartState.delete(viewport);
      const currentFrame = useInkStageFrameStore.getState().frame;
      const currentKey = fitInsetsKey(stageFitInsets(currentFrame));
      const shouldReframe =
        startState !== undefined &&
        (currentKey !== startState.key || startState.interruptedReframe);
      appliedFitInsets.delete(viewport);
      if (shouldReframe) {
        // Seed a sentinel key so `applyFitInsets` knows a prior framing existed and finishes reframing.
        appliedFitInsets.set(viewport, "");
      }
      applyFitInsets(viewport, currentFrame, shouldReframe);
    }
  }
}

function writeStageBounds(element: HTMLElement | null, frame: InkStageFrame | null): void {
  if (!element) return;
  // The open stage's bottom-right corner, for the overlay colorbar: clear of the details card, the
  // right panel and the composer even when the stage is too narrow for the centered top lane.
  if (frame) {
    element.style.setProperty("--ink-stage-width", `${Math.max(0, frame.right - frame.left)}px`);
    element.style.setProperty(
      "--ink-stage-inset-right",
      `${Math.max(0, frame.width - frame.right)}px`,
    );
    element.style.setProperty(
      "--ink-stage-inset-bottom",
      `${Math.max(0, frame.height - frame.bottom)}px`,
    );
  } else {
    element.style.removeProperty("--ink-stage-width");
    element.style.removeProperty("--ink-stage-inset-right");
    element.style.removeProperty("--ink-stage-inset-bottom");
  }
  if (!frame || frame.right - frame.left < MIN_OVERLAY_LANE_WIDTH_PX) {
    element.style.removeProperty("--ink-stage-left");
    element.style.removeProperty("--ink-stage-right");
    return;
  }
  element.style.setProperty("--ink-stage-left", `${Math.max(0, frame.left)}px`);
  element.style.setProperty("--ink-stage-right", `${Math.max(0, frame.width - frame.right)}px`);
}

/**
 * Keeps the live viewport's fit insets and the stage overlays' horizontal bounds on the measured
 * frame. Returns the ref for the element whose descendants read `--ink-stage-left/right`.
 */
export function useInkStageFraming(
  viewportRef: RefObject<ViewportHandle | null>,
): RefObject<HTMLDivElement | null> {
  const boundsRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes measured framing into the imperative WebGPU viewport and CSS variables without re-rendering the stage every resize frame
  useEffect(() => {
    const apply = (frame: InkStageFrame | null, reframe: boolean) => {
      writeStageBounds(boundsRef.current, frame);
      if (viewportRef.current) applyFitInsets(viewportRef.current, frame, reframe);
    };
    apply(useInkStageFrameStore.getState().frame, false);
    return useInkStageFrameStore.subscribe((state, previous) => {
      if (state.frame !== previous.frame) apply(state.frame, true);
    });
  }, [viewportRef]);
  return boundsRef;
}

function sameFrame(a: InkStageFrame | null, b: InkStageFrame | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.left === b.left &&
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.width === b.width &&
    a.height === b.height
  );
}

/** Collects the probe, its ancestors up to `root`, and their direct children so pure translations fire too. */
function collectLayoutTargets(probe: HTMLElement, root: HTMLElement) {
  const resizeTargets = new Set<Element>([probe, root]);
  const ancestors: Element[] = [];
  let current: Element | null = probe.parentElement;
  while (current && current !== root) {
    ancestors.push(current);
    resizeTargets.add(current);
    for (const child of current.children) {
      resizeTargets.add(child);
    }
    current = current.parentElement;
  }
  return { resizeTargets: [...resizeTargets], ancestors };
}

/**
 * Invisible box over the stage area the chat canvas leaves clear: between the left sidebar and the
 * right panel, inside the lane insets the details card reserves, below the top controls row and
 * above the composer and shade toggle.
 */
export function InkStageFrameProbe({ bottomOffsetPx }: { readonly bottomOffsetPx: number }) {
  const probeRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the probe's layout box with ResizeObserver + ancestor MutationObserver and publishes it to the stage outside this tree
  useEffect(() => {
    const probe = probeRef.current;
    // A thread popped out into another window does not frame the main window's stage.
    if (!probe || probe.ownerDocument !== document) return;
    const root = probe.ownerDocument.documentElement;
    let rafId: number | null = null;

    const measure = () => {
      const rect = probe.getBoundingClientRect();
      // The details popover is portalled outside the chat canvas.
      root.style.setProperty("--ink-details-height", `${rect.height}px`);
      // A zero-size chat column (e.g. maximized right panel) has no usable stage box; fall back.
      const frame: InkStageFrame | null =
        rect.width > 0 && rect.height > 0
          ? {
              left: Math.round(rect.left),
              top: Math.round(rect.top),
              right: Math.round(rect.right),
              bottom: Math.round(rect.bottom),
              width: root.clientWidth,
              height: root.clientHeight,
            }
          : null;
      if (!sameFrame(useInkStageFrameStore.getState().frame, frame)) {
        useInkStageFrameStore.setState({ frame });
      }
    };

    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measure();
      });
    };

    let stopResize: () => void = () => undefined;
    const bindResize = () => {
      stopResize();
      const { resizeTargets } = collectLayoutTargets(probe, root);
      stopResize = observeResize(resizeTargets, measure);
    };

    activeProbes.add(measure);
    measure();
    bindResize();

    const { ancestors } = collectLayoutTargets(probe, root);
    const mutationObserver = new MutationObserver((records) => {
      if (records.some((record) => record.type === "childList")) bindResize();
      scheduleMeasure();
    });
    mutationObserver.observe(probe, { attributes: true, attributeFilter: ["style", "class"] });
    for (const ancestor of ancestors) {
      mutationObserver.observe(ancestor, {
        childList: true,
        attributes: true,
        attributeFilter: ["style", "class"],
      });
    }
    const onMotionEnd = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(probe)) {
        scheduleMeasure();
      }
    };
    window.addEventListener("resize", scheduleMeasure);
    root.addEventListener("transitionend", onMotionEnd);
    root.addEventListener("animationend", onMotionEnd);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      mutationObserver.disconnect();
      stopResize();
      window.removeEventListener("resize", scheduleMeasure);
      root.removeEventListener("transitionend", onMotionEnd);
      root.removeEventListener("animationend", onMotionEnd);
      activeProbes.delete(measure);
      if (activeProbes.size === 0) {
        root.style.removeProperty("--ink-details-height");
        useInkStageFrameStore.setState({ frame: null });
      } else {
        const surviving = [...activeProbes].at(-1);
        surviving?.();
      }
    };
  }, []);
  const bottomChromePx = SHADE_TOGGLE_PX + BOTTOM_CHROME_GAP_PX;
  return (
    <div
      ref={probeRef}
      aria-hidden
      data-ink-stage-frame-probe=""
      className="pointer-events-none invisible absolute start-[var(--chat-lane-inset-start,0px)] end-[var(--chat-lane-inset-end,0px)] top-11"
      style={{ bottom: `${bottomOffsetPx + bottomChromePx}px` }}
    />
  );
}
