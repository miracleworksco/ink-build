import { useEffect } from "react";

import { sectionCutPlane, useInkSectionCutStore } from "../inkSectionCut";
import type { ViewportHandle } from "../vendor/ink-viewport.js";
import { syncSlicePlane } from "./overlayController";
import { isCapturingSnapshot } from "./stageFrame";
import type { InkStageRefs } from "./types";
import { readSectionBounds } from "./viewportCamera";

/** Which way the camera looks from, as a unit vector from the target to the eye. */
function eyeDirection(viewport: ViewportHandle): readonly number[] | null {
  const camera = viewport.player?.getCameraState?.();
  if (!camera) return null;
  const offset = [0, 1, 2].map((axis) => camera.eye[axis]! - camera.center[axis]!);
  const length = Math.hypot(...offset);
  return length > 1e-9 ? offset.map((value) => value / length) : null;
}

/** How often an open cut looks for a new box: soon enough to feel live, too seldom to cost a frame. */
const REFIT_MS = 200;

/** Fits the open cut to what is drawn now, or places one still waiting. With nothing drawn, it waits. */
function fitCut(refs: InkStageRefs): void {
  const viewport = refs.viewportRef.current;
  const state = useInkSectionCutStore.getState();
  // A capture borrows the viewport and hides parts of its own.
  if (!viewport || !state.active || isCapturingSnapshot(viewport)) return;
  const bounds = readSectionBounds(viewport);
  if (!bounds) return;
  if (state.position === null) state.place(bounds, eyeDirection(viewport));
  else state.refit(bounds);
}

/**
 * Keeps the viewport's slice plane on the section cut: places a new cut on the model's mid-plane,
 * and refits it as the scene is rebuilt or its parts are hidden, exploded or moved.
 * A new model or project (`sceneKey`) closes the cut.
 */
export function useInkSectionCutController({
  refs,
  sceneKey,
  sceneRevision,
}: {
  readonly refs: InkStageRefs;
  readonly sceneKey: string | null;
  readonly sceneRevision: number;
}): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a cut belongs to the model it was opened on, so switching models or leaving the stage closes it
  useEffect(() => {
    if (sceneKey === null) return;
    return () => useInkSectionCutStore.getState().close();
  }, [sceneKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the section cut store into the imperative WebGPU viewport
  useEffect(() => {
    let cutShown = false;
    const apply = () => {
      const viewport = refs.viewportRef.current;
      if (!viewport) return;
      const state = useInkSectionCutStore.getState();
      if (state.active && state.position === null) {
        // Placing it notifies this subscriber again, which then cuts.
        fitCut(refs);
        return;
      }
      const cutting = sectionCutPlane(state) !== null;
      if (!cutting && !cutShown) return;
      cutShown = cutting;
      syncSlicePlane(refs);
    };
    apply();
    return useInkSectionCutStore.subscribe(apply);
  }, [refs]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a rebuilt or reloaded scene can change the model's box; keep the cut inside it and on screen
  useEffect(() => {
    if (!useInkSectionCutStore.getState().active) return;
    fitCut(refs);
    syncSlicePlane(refs);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new sceneRevision means a new scene, whose box the cut must fit again.
  }, [refs, sceneRevision]);

  // The viewport works out the box of what it shows as it draws the next frame, and says nothing
  // when it has. Its box is two tree roots, so looking while a cut is open costs next to nothing.
  const active = useInkSectionCutStore((state) => state.active);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the imperative viewport's drawn box while a cut is open
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => fitCut(refs), REFIT_MS);
    return () => window.clearInterval(timer);
  }, [refs, active]);
}
