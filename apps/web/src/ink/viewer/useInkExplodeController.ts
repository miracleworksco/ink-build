import { useEffect } from "react";

import { easeExplode, explodeVectors, type ExplodeInstance, type Vec3 } from "../inkExplode.logic";
import { animateCamera } from "../inkStageFocus";
import { affineBox, composeXf, type ViewportHandle } from "../vendor/ink-viewport.js";
import { setShownExplosion, shownExplodeFactor } from "./explodeState";
import { syncPartOverrides } from "./overlayController";
import type { InkStageRefs } from "./types";
import { useInkViewerStore } from "./viewerStore";
import { playerFrame } from "./viewportPlayer";

/** How long a toggle or an agent's explode takes to land; slider drags follow at once. */
const EXPLODE_EASE_MS = 420;
const NO_BOX: Vec3 = [Number.NaN, Number.NaN, Number.NaN];

/**
 * Every drawn instance's world box where it sits assembled at the pose on screen: its placement at
 * this moment of the motion, turned by any joint the user posed (an override's `transform`), but
 * never moved by an explosion (`offset`). Null before a scene is loaded.
 */
export function readExplodeInstances(viewport: ViewportHandle): ExplodeInstance[] | null {
  const state = playerFrame(viewport.player).state;
  const manifest = state?.bundle?.manifest;
  const xf = state?.baseXf;
  if (!manifest || !xf) return null;
  return manifest.instances.map((instance, index) => {
    const body = manifest.bodies[instance.body];
    if (!body || body.empty || xf.length < (index + 1) * 12)
      return { path: instance.path, lo: NO_BOX, hi: NO_BOX };
    const pose = state.overrides?.get(index)?.transform;
    const posed =
      pose && pose.length === 12 && Array.from(pose).every(Number.isFinite)
        ? composeXf(pose, xf.subarray(index * 12, index * 12 + 12))
        : null;
    const [lo, hi] = posed
      ? affineBox(posed, 0, body.bounds_lo, body.bounds_hi, 0)
      : affineBox(xf, index * 12, body.bounds_lo, body.bounds_hi, 0);
    return { path: instance.path, lo, hi };
  });
}

/** Assembles the model at once and closes the tool, for a flight that must land where parts belong. */
export function assembleNow(refs: InkStageRefs): void {
  const viewport = refs.viewportRef.current;
  if (viewport && shownExplodeFactor(viewport) > 0) {
    setShownExplosion(viewport, null);
    syncPartOverrides(refs);
  }
  useInkViewerStore.getState().closeExplode();
}

/**
 * Keeps the viewport's part offsets on the Explode slider: works out the spread from the scene on
 * screen, eases toward each new amount, and works it out again for a rebuilt scene. A new model or
 * project (`sceneKey`) closes Explode, so the next model opens assembled.
 */
export function useInkExplodeController({
  refs,
  sceneKey,
  sceneRevision,
}: {
  readonly refs: InkStageRefs;
  readonly sceneKey: string | null;
  readonly sceneRevision: number;
}): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an explosion belongs to the model it was opened on, so switching models or leaving the stage collapses it
  useEffect(() => {
    if (sceneKey === null) return;
    return () => useInkViewerStore.getState().closeExplode();
  }, [sceneKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- eases the store's explode amount into the imperative WebGPU viewport's part offsets
  useEffect(() => {
    const viewport = refs.viewportRef.current;
    if (!viewport) return;
    let vectors: readonly Vec3[] | null = null;
    // The revision the vectors index: a rebuild landing mid-animation gets its own at once.
    let vectorsRevision: number | null = null;
    let shown = 0;
    let frame = 0;
    const show = (factor: number) => {
      shown = factor;
      const revision = viewport.bundleRevision ?? null;
      // Keep directions fixed through a drag, then let the next expansion sample the new pose.
      if (factor === 0) {
        vectors = null;
      } else if (!vectors || vectorsRevision !== revision) {
        const instances = readExplodeInstances(viewport);
        vectors = instances ? explodeVectors(instances) : null;
        vectorsRevision = revision;
      }
      setShownExplosion(viewport, vectors ? { vectors, factor, revision } : null);
      syncPartOverrides(refs);
    };
    const easeTo = (target: number, animate: boolean) => {
      cancelAnimationFrame(frame);
      shown = shownExplodeFactor(viewport);
      if (shown === 0) vectors = null;
      if (!animate || !animateCamera() || Math.abs(target - shown) < 1e-4) {
        if (target !== shown) show(target);
        return;
      }
      const from = shown;
      const start = performance.now();
      const step = (now: number) => {
        const progress = (now - start) / EXPLODE_EASE_MS;
        show(progress >= 1 ? target : easeExplode(from, target, progress));
        if (progress < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    };
    // A rebuilt scene keeps its amount, spread from its own parts at once.
    const initial = useInkViewerStore.getState().explode;
    if (initial > 0 || shownExplodeFactor(viewport) > 0) show(initial);
    const unsubscribe = useInkViewerStore.subscribe((state, previous) => {
      if (state.explode === previous.explode) return;
      // Toggles and agents jump the amount; a slider drag moves it a step at a time.
      const jump = Math.abs(state.explode - previous.explode) > 0.12;
      easeTo(state.explode, jump);
    });
    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
      if (refs.viewportRef.current !== viewport || shown === 0) return;
      setShownExplosion(viewport, null);
      syncPartOverrides(refs);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new sceneRevision is a new scene whose parts must be spread again.
  }, [refs, sceneRevision]);
}
