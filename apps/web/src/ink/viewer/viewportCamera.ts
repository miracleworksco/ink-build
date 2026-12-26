import { playerFrame } from "./viewportPlayer";
import { inkJsonRequest } from "../inkApi";
import { animateCamera } from "../inkStageFocus";
import { cameraPoseMoved } from "../inkMarkup.logic";
import { useInkMarkupStore } from "../InkMarkupOverlay";
import type { ViewportHandle } from "../vendor/ink-viewport.js";
import { isCapturingSnapshot } from "./stageFrame";
import {
  asCameraPose,
  asViewPreset,
  type CameraPosePayload,
  type InkSseEventPayload,
  type InkStageRefs,
  readViewportCameraPose,
} from "./types";
import { clearTimer } from "./viewportBoot";

const CAMERA_PUSH_DEBOUNCE_MS = 350;
/** A camera still moving at the first look is looked at again this often until it rests. */
const CAMERA_SETTLE_PROBE_MS = 120;

type CameraConfirmation = (
  result: CameraPosePayload | "camera_interrupted" | "missing_focus",
) => void;

interface CameraSync {
  /**
   * Report the destination when the viewport computes it, including for a bot's focus or
   * preset. The engine already knows an explicit pose or a witness flight.
   */
  readonly syncWhenSettled: (post: boolean, confirm?: CameraConfirmation) => void;
  /** Drops a pending settle check, so it can neither post nor clear marks for a gone view. */
  readonly cancel: () => void;
  readonly interrupt: () => void;
  readonly reportLocalMove: () => void;
}

/**
 * The runtime reports no camera moves, so after anything that can move the camera the pose is
 * read once the view rests. Marks drawn over the old view go stale, and the engine hears the new
 * pose (debounced for HTTP/1.1's 6-connection cap) so viewer_mcp knows the view.
 */
export function createCameraSync(
  refs: Pick<InkStageRefs, "viewportRef" | "activeTargetRef">,
  isDisposed: () => boolean,
): CameraSync {
  let cameraPushTimer: number | null = null;
  /** The pose the stage last came to rest at, and the look that may confirm a new one. */
  let settledCameraPose: CameraPosePayload | null = null;
  let probedCameraPose: CameraPosePayload | null = null;
  let postSettledCameraPose = false;
  let confirmation: CameraConfirmation | undefined;

  const probeCamera = () => {
    cameraPushTimer = null;
    if (isDisposed()) return;
    const viewport = refs.viewportRef.current;
    if (
      viewport &&
      (isCapturingSnapshot(viewport) ||
        playerFrame(viewport.player)?.fly ||
        playerFrame(viewport.player)?.zoomLeft)
    ) {
      probedCameraPose = null;
      cameraPushTimer = window.setTimeout(probeCamera, CAMERA_SETTLE_PROBE_MS);
      return;
    }
    const pose = readViewportCameraPose(viewport);
    if (!pose) return;
    if (!probedCameraPose || cameraPoseMoved(probedCameraPose, pose)) {
      probedCameraPose = pose;
      cameraPushTimer = window.setTimeout(probeCamera, CAMERA_SETTLE_PROBE_MS);
      return;
    }
    // Check marks on every confirmed settle (even returning to an earlier pose), and use
    // `settledCameraPose` only to deduplicate `/api/ink/camera` POSTs.
    const changedSincePost = !settledCameraPose || cameraPoseMoved(settledCameraPose, pose);
    settledCameraPose = pose;
    probedCameraPose = null;
    useInkMarkupStore.getState().noteCameraPose(pose);
    if (confirmation) {
      confirmation(pose);
      confirmation = undefined;
    } else if (postSettledCameraPose && changedSincePost) {
      void inkJsonRequest(
        "/api/ink/camera",
        {
          camera: { eye: pose.eye, target: pose.target },
        },
        refs.activeTargetRef.current,
      ).catch(() => undefined);
    }
    postSettledCameraPose = false;
  };

  return {
    syncWhenSettled: (post, confirm) => {
      confirmation = confirm;
      postSettledCameraPose = post;
      probedCameraPose = null;
      clearTimer(cameraPushTimer);
      cameraPushTimer = window.setTimeout(probeCamera, CAMERA_PUSH_DEBOUNCE_MS);
    },
    // A pointer release can also be a pick with no drag. Keep the flight in that case.
    reportLocalMove() {
      if (!confirmation) this.syncWhenSettled(true);
    },
    interrupt: () => {
      confirmation?.("camera_interrupted");
      confirmation = undefined;
      cameraPushTimer = clearTimer(cameraPushTimer);
    },
    cancel: () => {
      confirmation = undefined;
      cameraPushTimer = clearTimer(cameraPushTimer);
      settledCameraPose = null;
      probedCameraPose = null;
      postSettledCameraPose = false;
    },
  };
}

/**
 * Treats only canvas drags and wheel zooms as local camera input (never arbitrary window clicks
 * or keyups). Returns the listener cleanup.
 */
export function listenForCanvasCameraInput(
  canvas: HTMLCanvasElement,
  onLocalMove: () => void,
  onNavigate: () => void,
): () => void {
  let canvasDragActive = false;
  const onCanvasPointerDown = () => {
    canvasDragActive = true;
  };
  // A click may pick a part, but only dragging it changes the camera.
  const onCanvasPointerMove = () => {
    if (canvasDragActive) onNavigate();
  };
  const onCanvasPointerEnd = () => {
    if (!canvasDragActive) return;
    canvasDragActive = false;
    onLocalMove();
  };
  const onCanvasWheel = () => {
    onNavigate();
    onLocalMove();
  };
  canvas.addEventListener("pointerdown", onCanvasPointerDown, { passive: true });
  canvas.addEventListener("pointermove", onCanvasPointerMove, { passive: true });
  window.addEventListener("pointerup", onCanvasPointerEnd, { capture: true, passive: true });
  window.addEventListener("pointercancel", onCanvasPointerEnd, { capture: true, passive: true });
  canvas.addEventListener("wheel", onCanvasWheel, { passive: true });
  return () => {
    canvas.removeEventListener("pointerdown", onCanvasPointerDown);
    canvas.removeEventListener("pointermove", onCanvasPointerMove);
    window.removeEventListener("pointerup", onCanvasPointerEnd, { capture: true });
    window.removeEventListener("pointercancel", onCanvasPointerEnd, { capture: true });
    canvas.removeEventListener("wheel", onCanvasWheel);
  };
}

type SceneBounds = readonly [readonly number[], readonly number[]];

/** Slice the model itself. The camera's swept box also includes travel over the animation. */
export function readSectionBounds(viewport: ViewportHandle): SceneBounds | null {
  const state = playerFrame(viewport.player)?.state;
  const manifest = state?.bundle?.manifest;
  if (state?.visibleBounds) return state.visibleBounds();
  return manifest ? [manifest.lo, manifest.hi] : null;
}

/** A copy of the [lo, hi] box the viewport fits for the scene shown, or null without one. */
export function readSceneBounds(viewport: ViewportHandle | null): SceneBounds | null {
  const bounds = viewport && playerFrame(viewport.player)?.state?.sweptBounds?.();
  return bounds ? [[...bounds[0]], [...bounds[1]]] : null;
}

/** Whether `next` reaches past `shown` on any side, so a view of all of `shown` may cut it off. */
export function sceneOutgrows(next: SceneBounds | null, shown: SceneBounds | null): boolean {
  if (!next || !shown) return false;
  for (let axis = 0; axis < 3; axis++) {
    const slack = 1e-6 * Math.max(1, shown[1][axis]! - shown[0][axis]!);
    if (next[0][axis]! < shown[0][axis]! - slack || next[1][axis]! > shown[1][axis]! + slack) {
      return true;
    }
  }
  return false;
}

/** Flies the viewport to the view requested by the engine. */
export function applyCameraCommand(
  viewport: ViewportHandle | null,
  payload: InkSseEventPayload,
  camera: Pick<CameraSync, "syncWhenSettled">,
  pointAt: (part: string | null) => void,
  confirm?: CameraConfirmation,
) {
  if (!viewport) return;
  const animate = animateCamera();
  const pose = asCameraPose(payload.pose);
  const view = asViewPreset(payload.view);
  let focused: string | null = null;
  if (payload.focus && !pose) {
    // Fit a long part at the requested angle in one move.
    const hit = view
      ? viewport.focusPart(payload.focus, animate, view)
      : viewport.focusPart(payload.focus, animate);
    if (hit) focused = payload.focus;
    else if (confirm) {
      confirm("missing_focus");
      pointAt(null);
      return;
    }
  }
  if (view && !focused && !pose) {
    // A standard view after a close-up should fit the whole model in the same flight.
    if (confirm) {
      if (!viewport.focusPart("", animate, view)) return;
    } else viewport.setView(view, animate);
  }
  if (pose) {
    viewport.setCameraPose(pose.eye, pose.target, animate);
  }
  if (pose || focused || view) camera.syncWhenSettled(!pose, confirm);
  pointAt(focused);
}
