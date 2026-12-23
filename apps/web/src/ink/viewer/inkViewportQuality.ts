import { useEffect, type RefObject } from "react";

import type { ViewportHandle, ViewportOptions } from "../vendor/ink-viewport.js";
import { useInkViewerStore } from "./viewerStore";

/** `createViewport` options that start at the saved quality and report the tier it resolves to. */
export function inkViewportQualityOptions(): Pick<ViewportOptions, "quality" | "onQualityChange"> {
  return {
    quality: useInkViewerStore.getState().quality,
    onQualityChange: ({ resolved }) => useInkViewerStore.getState().setResolvedQuality(resolved),
  };
}

/** Catches a booted viewport up with the settings, and any picked while it was starting. */
export function adoptInkViewportQuality(viewport: ViewportHandle): void {
  const store = useInkViewerStore.getState();
  viewport.setQuality(store.quality);
  viewport.setScrollPans(store.trackpadPan);
  store.setResolvedQuality(viewport.getResolvedQuality());
}

/** Applies each viewer setting the user picks to the live viewport, without reloading the scene. */
export function useInkViewportQualitySync(viewportRef: RefObject<ViewportHandle | null>): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the imperative WebGPU viewport's quality in step with the store
  useEffect(
    () =>
      useInkViewerStore.subscribe((state, previous) => {
        if (state.orthographic !== previous.orthographic)
          viewportRef.current?.player.setOrthographic(state.orthographic);
        if (state.trackpadPan !== previous.trackpadPan)
          viewportRef.current?.setScrollPans(state.trackpadPan);
        if (state.quality !== previous.quality) viewportRef.current?.setQuality(state.quality);
      }),
    [viewportRef],
  );
}
