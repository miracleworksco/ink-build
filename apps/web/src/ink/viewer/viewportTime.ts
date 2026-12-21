import type { ViewportHandle } from "../vendor/ink-viewport.js";
import { isCapturingSnapshot } from "./stageFrame";
import { selectViewportTime, useInkViewerStore } from "./viewerStore";

/**
 * The one way the stage moves the viewport's clock (`selectViewportTime`), so no caller can snap
 * an armed sweep back to the playhead. A capture keeps the viewport until its restore calls back.
 */
export function driveViewportTime(viewport: ViewportHandle, loadedBundleKey: string | null): void {
  if (isCapturingSnapshot(viewport)) return;
  const time = selectViewportTime(useInkViewerStore.getState(), loadedBundleKey);
  if (typeof time !== "number" || !Number.isFinite(time)) return;
  if (viewport.player?.time === time) return;
  viewport.setTime(time);
}
