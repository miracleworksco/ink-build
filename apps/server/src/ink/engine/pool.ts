// oxlint-disable effecttsgo/global-date -- Tracks wall-clock idle timestamps for background child process reaping outside Effect.
import { canonicalizePath, isInkCliBinaryName } from "../inkUtil.ts";
import type { InkToolbeltEnv } from "../toolbelt.ts";
import { EMPTY_TOOLBELT } from "./spawn.ts";
import {
  createSlot,
  makeSlotHandle,
  startSlot,
  stopSlotProcess,
  type SlotRuntime,
  type SlotState,
} from "./slot.ts";
import type {
  InkEnginePoolOptions,
  InkEngineServiceShape,
  InkProjectEngineHandle,
  SpawnInkEngineFn,
} from "./types.ts";

/** Default idle timeout before reaping a non-default project engine with no SSE viewers or jobs. */
const DEFAULT_PROJECT_ENGINE_IDLE_REAP_MS = 15 * 60 * 1000;
const IDLE_REAP_SCAN_INTERVAL_MS = 60 * 1000;

/**
 * Creates a multi-project `ink-engine` pool keyed by canonical project root.
 * - Default project engine starts eagerly on boot (matching single-engine behavior).
 * - Additional projects lazy-spawn on first request and are reaped once idle with zero SSE
 *   listeners and zero active jobs.
 */
export function createInkEnginePool(options: InkEnginePoolOptions): {
  readonly service: InkEngineServiceShape;
  readonly defaultStartup: Promise<void> | null;
  readonly startDefault: () => Promise<void>;
  readonly dispose: () => void;
} {
  const defaultCanonical = canonicalizePath(options.defaultProject);
  const idleReapMs = options.idleReapMs ?? DEFAULT_PROJECT_ENGINE_IDLE_REAP_MS;
  const platform: NodeJS.Platform = options.platform ?? "linux";
  let activeSpawnEngine: SpawnInkEngineFn | null = options.spawnEngine;
  const slots = new Map<string, SlotState>();
  const handles = new Map<string, InkProjectEngineHandle>();
  let disposed = false;
  let engineStarts = 0;

  const runtime: SlotRuntime = {
    platform,
    nextEngineInstance: () => ++engineStarts,
    now: options.now ?? (() => Date.now()),
    unavailableReason: options.unavailableReason ?? null,
    isDisposed: () => disposed,
    spawnEngine: () => activeSpawnEngine,
    rediscoverBinary: () => {
      if (options.rediscoverBinary) {
        activeSpawnEngine = options.rediscoverBinary();
      }
    },
    binaryPath: () => options.getBinaryPath?.() ?? options.binaryPath ?? null,
    toolbelt: (): InkToolbeltEnv => options.getToolbelt?.() ?? options.toolbelt ?? EMPTY_TOOLBELT,
    runtimeMode: () =>
      options.getRuntimeMode?.() ??
      options.runtimeMode ??
      (() => {
        const binary = options.getBinaryPath?.() ?? options.binaryPath ?? null;
        return binary && isInkCliBinaryName(binary) ? "unified" : "separate";
      })(),
    ...(options.onEndpointStarted ? { onEndpointStarted: options.onEndpointStarted } : {}),
    isLive: (slot) => slots.get(slot.canonicalRoot) === slot,
    getSlot: (canonicalRoot) => slots.get(canonicalRoot),
    getOrCreateSlot: (canonicalRoot) => getOrCreateSlot(canonicalRoot),
  };

  const getOrCreateSlot = (projectRoot: string): SlotState => {
    const canonicalRoot = canonicalizePath(projectRoot);
    let slot = slots.get(canonicalRoot);
    if (!slot) {
      slot = createSlot(runtime, canonicalRoot, canonicalRoot === defaultCanonical);
      slots.set(canonicalRoot, slot);
    }
    return slot;
  };

  const handleFor = (projectRoot: string): InkProjectEngineHandle => {
    const canonicalRoot = canonicalizePath(projectRoot);
    let handle = handles.get(canonicalRoot);
    if (!handle) {
      handle = makeSlotHandle(runtime, canonicalRoot);
      handles.set(canonicalRoot, handle);
    }
    return handle;
  };

  // Ensure default slot exists right away.
  const defaultSlot = getOrCreateSlot(defaultCanonical);
  const defaultHandle = handleFor(defaultCanonical);

  const reapIdleProjects = (nowMs: number = runtime.now()): number => {
    let reaped = 0;
    for (const [root, slot] of slots) {
      if (slot.isDefault) continue;
      if (slot.activeSseCount > 0 || slot.activeJobs > 0 || slot.startPromise !== null) continue;
      if (nowMs - slot.lastUsedAt < idleReapMs) continue;
      stopSlotProcess(slot, platform);
      slots.delete(root);
      reaped += 1;
    }
    return reaped;
  };

  const reapTimer =
    idleReapMs > 0
      ? // oxlint-disable-next-line effecttsgo/global-timers -- Periodic idle-reaper timer outside request scope.
        setInterval(
          () => {
            if (!disposed) reapIdleProjects();
          },
          Math.min(IDLE_REAP_SCAN_INTERVAL_MS, Math.max(1_000, Math.floor(idleReapMs / 2))),
        )
      : null;
  reapTimer?.unref?.();

  const service: InkEngineServiceShape = {
    ...defaultHandle,
    forProject: handleFor,
    activeProjectRoots: () =>
      Array.from(slots.values())
        .filter((slot) => slot.endpoint !== null || slot.startPromise !== null)
        .map((slot) => slot.canonicalRoot),
    reapIdleProjects,
  };

  const dispose = () => {
    disposed = true;
    if (reapTimer !== null) {
      clearInterval(reapTimer);
    }
    for (const slot of slots.values()) {
      stopSlotProcess(slot, platform);
    }
    slots.clear();
  };

  return {
    service,
    get defaultStartup() {
      return defaultSlot.startPromise;
    },
    startDefault: () => startSlot(runtime, defaultSlot),
    dispose,
  };
}
