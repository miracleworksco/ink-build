import { useGT } from "gt-react";

import { isElectron } from "../../env";
import {
  createViewport,
  prepareViewport,
  type PickResult,
  type ViewportHandle,
} from "../vendor/ink-viewport.js";
import { inkViewportQualityOptions } from "./inkViewportQuality";
import type { InkEngineStatusReply, ViewportRecoveryNotice } from "./types";

const VIEWPORT_BOOT_TIMEOUT_MS = 10_000;
export const ENGINE_BOOT_NOTICE_MS = 3_500;
/** A start that runs past this stops reading as normal and offers Retry and diagnostics. */
export const ENGINE_START_TIMEOUT_MS = 30_000;
export const DEVICE_LOST_PREFIX = "WebGPU device lost";
/** Automatic reboots after device losses with no scene that stayed up in between; then Retry is the user's. */
export const MAX_DEVICE_LOSS_REBOOTS = 3;
/** A scene up this long proves the GPU healthy again. */
export const SCENE_PROVES_GPU_MS = 10_000;

/** Localized copy the long-lived viewport effect reads without tearing WebGPU down. */
export function useViewportCopy() {
  const gt = useGT();
  return {
    webGpuUnavailable: gt`Use HTTPS or localhost.`,
    webGpuUnavailableTitle: gt`3D viewer requires WebGPU`,
    webGpuUnavailableHint: gt`Enable hardware acceleration in Chrome or Edge.`,
    webGpuTimeoutTitle: gt`3D viewer timed out starting`,
    webGpuTimeout: gt`No response after 10 seconds.`,
    webGpuTimeoutHint: gt`Check hardware acceleration and GPU drivers.`,
    webGpuDeviceLostTitle: gt`3D graphics device lost`,
    webGpuDeviceLost: gt`The GPU crashed or reset.`,
    webGpuDeviceLostHint: gt`Check for GPU driver updates.`,
    webGpuInitFailedTitle: gt`3D viewer failed to initialize`,
    webGpuInitFailedHint: gt`Check hardware acceleration and GPU drivers.`,
    engineStartingTitle: gt`Starting Ink engine…`,
    engineStarting: gt`First launch may take longer.`,
    engineSlowTitle: gt`Ink engine is taking too long to start`,
    engineSlow: gt`Still starting after 30 seconds.`,
    engineFailedTitle: gt`Ink engine isn't running`,
    engineFailed: gt`Retry restarts the engine.`,
    engineMissingTitle: gt`Ink isn't installed`,
    engineMissing: gt`Install Ink 0.3.2 or later to see your models in 3D.`,
    // The desktop app ships its engine, so a missing one was removed or blocked, not never installed.
    engineBlockedTitle: gt`Ink Build's engine is missing or was blocked`,
    engineBlocked: gt`Security software may have blocked or removed it. Reinstall Ink Build to restore it.`,
    buildFailedTitle: gt`Couldn't build model`,
    buildFailedNamed: (model: string) => gt`Couldn't build ${{ model }}`,
    bundleFailedTitle: gt`Couldn't load the 3D scene`,
    webGpuErrorTitle: gt`Graphics error in the 3D viewer`,
    connectionTimeout: gt`Connection timed out`,
    overlayFailedTitle: gt`Couldn't run overlay`,
    viewportUnmounted: gt`The 3D viewer is not mounted.`,
    snapshotUploadFailed: gt`Failed to upload viewer snapshot.`,
  };
}

export type ViewportCopy = ReturnType<typeof useViewportCopy>;
export type WebGpuNotice =
  | "webGpuUnavailable"
  | "webGpuTimeout"
  | "webGpuDeviceLost"
  | "webGpuInitFailed";

export function webGpuRecoveryNotice(
  text: ViewportCopy,
  notice: WebGpuNotice,
  detail: string,
): ViewportRecoveryNotice {
  return { kind: "webgpu", title: text[`${notice}Title`], detail, hint: text[`${notice}Hint`] };
}

/**
 * What to tell the user about an engine that reports itself unavailable. A start is normal and
 * calm until it runs past `ENGINE_START_TIMEOUT_MS`; only then, or on a real failure, does it warn.
 * The engine's raw error stays in Copy diagnostics, never the headline.
 */
export function engineRecoveryNotice(
  status: InkEngineStatusReply,
  text: ViewportCopy,
  startingForMs: number,
  desktop = isElectron,
): ViewportRecoveryNotice | null {
  if (status.bootState === "idle") return null;
  if (status.viewerMissing === true) {
    return {
      kind: "engine_missing",
      title: desktop ? text.engineBlockedTitle : text.engineMissingTitle,
      detail: desktop ? text.engineBlocked : text.engineMissing,
      hint: null,
    };
  }
  if (status.bootState === "starting" && startingForMs < ENGINE_START_TIMEOUT_MS) {
    return {
      kind: "engine_starting",
      title: text.engineStartingTitle,
      detail: text.engineStarting,
      hint: null,
    };
  }
  const stalled = status.bootState === "starting";
  return {
    kind: "engine_error",
    title: stalled ? text.engineSlowTitle : text.engineFailedTitle,
    detail: stalled ? text.engineSlow : text.engineFailed,
    hint: status.lastErrorHint ?? null,
  };
}

export function studioForTheme(theme: string) {
  return theme === "dark" ? "dark" : "lightbox";
}

/** Clears a pending timeout; returns null so the caller can reset its handle. */
export function clearTimer(timer: number | null): null {
  if (timer !== null) window.clearTimeout(timer);
  return null;
}

/** Makes the shaders nearly every model is drawn with once the page is idle, so that one opened next waits for none. */
export function prepareInkViewport(): () => void {
  const prepare = () => {
    // (What keeps it from being made here, the viewer meets again as it opens, and says.)
    if (navigator.gpu) prepareViewport().catch(() => undefined);
  };
  if (!("requestIdleCallback" in window)) {
    prepare();
    return () => undefined;
  }
  const idle = window.requestIdleCallback(prepare);
  return () => window.cancelIdleCallback(idle);
}

interface BootInkViewportInput {
  readonly theme: string;
  readonly onFrame: FrameRequestCallback;
  readonly canSleep: () => boolean;
  readonly onPick: (hit: PickResult | null) => void;
  readonly onError: (message: string) => void;
  readonly onUndrawn: (paths: readonly string[]) => void;
  readonly onSpaceMouseInput?: (phase: "move" | "end" | "action") => void;
}

/**
 * Boots the stage's WebGPU viewport, or resolves "timeout" when it does not come up in time. A
 * viewport that finishes booting after its timeout is never adopted, so it is freed.
 */
export async function bootInkViewport(
  canvas: HTMLCanvasElement,
  input: BootInkViewportInput,
): Promise<ViewportHandle | "timeout"> {
  let bootTimer: number | null = null;
  try {
    const booting = createViewport(canvas, {
      studio: studioForTheme(input.theme),
      // Native resolution on 2x and 5K displays: low-power mode keeps interaction smooth on
      // weak GPUs, and the view sharpens to full resolution in tiles once it settles.
      maxDpr: 2,
      nativeHiRes: true,
      lowPowerMode: "auto",
      ...inkViewportQualityOptions(),
      keyboard: false,
      onFrame: input.onFrame,
      canSleep: input.canSleep,
      onPick: input.onPick,
      onError: input.onError,
      onUndrawn: input.onUndrawn,
      ...(input.onSpaceMouseInput ? { onSpaceMouseInput: input.onSpaceMouseInput } : {}),
    });
    const handleOrTimeout = await Promise.race([
      booting,
      new Promise<"timeout">((resolve) => {
        bootTimer = window.setTimeout(() => resolve("timeout"), VIEWPORT_BOOT_TIMEOUT_MS);
      }),
    ]);
    bootTimer = clearTimer(bootTimer);
    if (handleOrTimeout === "timeout") {
      void booting.then((late) => late.destroy()).catch(() => undefined);
      return handleOrTimeout;
    }
    const bridge = typeof window !== "undefined" ? window.desktopBridge?.spaceMouse : undefined;
    if (!bridge) {
      return handleOrTimeout;
    }
    const unsubscribe = bridge.onEvent((event) => {
      if (event.type === "state") {
        handleOrTimeout.spaceMouse.setExternalActive(event.connected);
      } else {
        handleOrTimeout.spaceMouse.pushExternalInput(event.axes, event.buttons);
      }
    });
    const baseDestroy = handleOrTimeout.destroy.bind(handleOrTimeout);
    return {
      ...handleOrTimeout,
      get bundleRevision() {
        return handleOrTimeout.bundleRevision;
      },
      destroy() {
        unsubscribe();
        baseDestroy();
      },
    };
  } catch (error) {
    clearTimer(bootTimer);
    throw error;
  }
}
