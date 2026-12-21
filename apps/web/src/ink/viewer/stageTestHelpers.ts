import { vi } from "vite-plus/test";

import type { InkApiTarget } from "../inkApi";
import type { ViewportHandle } from "../vendor/ink-viewport.js";
import { createInkStageActions } from "./stageActions";
import type { InkStageRefs } from "./types";

export function makeStageRefs(
  viewport: object | null,
  bundleKey: string | null = null,
  target: InkApiTarget | null = null,
): InkStageRefs {
  return {
    viewportRef: { current: viewport as ViewportHandle | null },
    activeTargetRef: { current: target },
    loadedBundleKeyRef: { current: bundleKey },
    pushedOverlayKeyRef: { current: null },
    flowVisualActiveRef: { current: false },
    decodedOverlaysRef: { current: new Map() },
    overlayPushGenerationRef: { current: 0 },
    visualOverridesRef: { current: null },
    jointOverridesRef: { current: new Map() },
    playbackReplyRef: { current: null },
    motionStopsRef: { current: null },
  };
}

export function makeTestStage(
  viewport: object | null,
  bundleKey: string | null,
  target: InkApiTarget | null = null,
) {
  const refs = makeStageRefs(viewport, bundleKey, target);
  const postSelection = vi.fn();
  const actions = createInkStageActions({
    refs,
    isDisposed: () => false,
    setStageError: vi.fn(),
    clearOverlayError: vi.fn(),
    registerOverlayJob: vi.fn(),
    verifyUnsupportedRef: { current: false },
    postSelection,
    syncCamera: vi.fn(),
  });
  return { refs, postSelection, actions };
}
