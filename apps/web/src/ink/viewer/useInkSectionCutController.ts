import { useEffect } from "react";

import { sectionCutPlane, useInkSectionCutStore } from "../inkSectionCut";
import type { ViewportHandle } from "../vendor/ink-viewport.js";
import { restoreFlowSlice } from "./overlayController";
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

/**
 * Keeps the viewport's slice plane on the section cut: places a new cut on the model's mid-plane,
 * refits it to a rebuilt scene, and hands the plane back to a flow overlay's own cut when closed.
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
        const bounds = readSectionBounds(viewport);
        // Placing it notifies this subscriber again, which then cuts.
        if (bounds) state.place(bounds, eyeDirection(viewport));
        return;
      }
      const plane = sectionCutPlane(state);
      if (plane) {
        viewport.setSlicePlane(plane);
        cutShown = true;
        return;
      }
      if (!cutShown) return;
      cutShown = false;
      if (refs.flowVisualActiveRef.current) {
        // A flow overlay shown as a slice had the plane first; it takes its cut back.
        restoreFlowSlice(refs);
      } else {
        viewport.setSlicePlane(null);
      }
    };
    apply();
    const unsubscribe = useInkSectionCutStore.subscribe(apply);
    return () => {
      unsubscribe();
      if (cutShown && !refs.flowVisualActiveRef.current)
        refs.viewportRef.current?.setSlicePlane(null);
    };
  }, [refs]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a rebuilt or reloaded scene can change the model's box; keep the cut inside it and on screen
  useEffect(() => {
    const viewport = refs.viewportRef.current;
    const state = useInkSectionCutStore.getState();
    if (!viewport || !state.active) return;
    const bounds = readSectionBounds(viewport);
    if (!bounds) return;
    if (state.position === null) state.place(bounds, eyeDirection(viewport));
    else state.refit(bounds);
    const plane = sectionCutPlane();
    if (plane) viewport.setSlicePlane(plane);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new sceneRevision means a new scene, whose box the cut must fit again.
  }, [refs, sceneRevision]);
}
