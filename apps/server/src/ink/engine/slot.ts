// oxlint-disable effecttsgo/node-builtin-import -- Supervises local loopback ink-engine child processes.
// oxlint-disable effecttsgo/global-fetch -- Proxies loopback HTTP and SSE streams to ink-engine child processes.
import type * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  canonicalizePath,
  formatInkError,
  isFile,
  isPathInsideDir,
  isRecord,
  readSourceBytes,
} from "../inkUtil.ts";
import type { InkToolbeltEnv } from "../toolbelt.ts";
import { ENGINE_NOT_FOUND_REASON, buildMcpServers, classifyEngineFailureHint } from "./spawn.ts";
import {
  BUNDLE_REVISION_HEADER,
  InkEngineStartupError,
  createStderrRingBuffer,
  type InkEngineBootState,
  type InkEngineEndpoint,
  type InkEngineStatus,
  type InkProjectEngineHandle,
  type InkProxyRequest,
  type InkProxyResult,
  type InkRuntimeMode,
  type SpawnInkEngineFn,
  type StderrRingBuffer,
} from "./types.ts";

const MAX_AUTO_RESTART_ATTEMPTS = 5;
const MAX_RESTART_DELAY_MS = 15_000;
const DEFAULT_PROXY_TIMEOUT_MS = 30_000;
const SLOW_PROXY_TIMEOUT_MS = 210_000;
const DEFAULT_EVENTS_CONNECT_TIMEOUT_MS = 15_000;
const isInkEngineStartupError = Schema.is(InkEngineStartupError);

/** Mutable lifecycle state for one project's engine process. */
export interface SlotState {
  readonly canonicalRoot: string;
  readonly isDefault: boolean;
  /** Last confirmed selection. undefined uses startup settings, null starts empty. */
  resumeModel: string | null | undefined;
  /** Highest state revision seen in this engine process only. */
  resumeRevision: number | undefined;
  failedDesign: string | undefined;
  refinedAt: number | undefined;
  retryRequired: boolean;
  child: NodeChildProcess.ChildProcess | null;
  stopCustom: (() => void) | null;
  endpoint: InkEngineEndpoint | null;
  readonly stderrBuffer: StderrRingBuffer;
  bootState: InkEngineBootState;
  startupAttempts: number;
  consecutiveFailures: number;
  startedAtIso: string | null;
  lastError: string | null;
  lastErrorHint: string | null;
  unavailableReason: string | null;
  startPromise: Promise<void> | null;
  startAbort: AbortController | null;
  /** Bumps on every stop/restart so a superseded in-flight start cannot mutate this slot. */
  startGeneration: number;
  restartTimer: ReturnType<typeof setTimeout> | null;
  restartDelayMs: number;
  lastUsedAt: number;
  activeSseCount: number;
  activeJobs: number;
  readonly serverListeners: Set<(frame: EventFrame) => void>;
  /** The running process's `nextEngineInstance()` number; null while none runs. */
  engineInstance: number | null;
  /**
   * Identical concurrent GETs to this process share one round trip. Cleared whenever the process
   * stops, exits or is replaced, and around every write, so no read joins one from an older engine
   * or from before a write.
   */
  readonly pendingReads: Map<string, Promise<InkProxyResult>>;
}

/** What a slot needs from the pool that owns it. */
export interface SlotRuntime {
  readonly platform: NodeJS.Platform;
  readonly now: () => number;
  readonly proxyTimeoutMs?: number;
  readonly eventsConnectTimeoutMs?: number;
  /** The pool's configured reason when no engine binary exists. */
  readonly unavailableReason: string | null;
  readonly isDisposed: () => boolean;
  readonly nextEngineInstance: () => number;
  readonly spawnEngine: () => SpawnInkEngineFn | null;
  /** Re-runs binary discovery before a manual restart (no-op when the pool cannot rediscover). */
  readonly rediscoverBinary: () => void;
  readonly binaryPath: () => string | null;
  readonly toolbelt: () => InkToolbeltEnv;
  readonly runtimeMode: () => InkRuntimeMode;
  readonly onEndpointStarted?: (endpoint: InkEngineEndpoint, isDefault: boolean) => void;
  /** True while `slot` is still the pool's live slot for its root (not reaped or replaced). */
  readonly isLive: (slot: SlotState) => boolean;
  readonly getSlot: (canonicalRoot: string) => SlotState | undefined;
  readonly getOrCreateSlot: (canonicalRoot: string) => SlotState;
}

export function createSlot(
  runtime: SlotRuntime,
  canonicalRoot: string,
  isDefault: boolean,
): SlotState {
  const hasSpawner = runtime.spawnEngine() !== null;
  const initialReason = hasSpawner ? null : runtime.unavailableReason;
  return {
    canonicalRoot,
    isDefault,
    resumeModel: undefined,
    resumeRevision: undefined,
    failedDesign: undefined,
    refinedAt: undefined,
    retryRequired: false,
    child: null,
    stopCustom: null,
    endpoint: null,
    stderrBuffer: createStderrRingBuffer(),
    bootState: hasSpawner ? "starting" : "unavailable",
    startupAttempts: 0,
    consecutiveFailures: 0,
    startedAtIso: null,
    lastError: initialReason,
    lastErrorHint: initialReason
      ? classifyEngineFailureHint(initialReason, runtime.platform, runtime.binaryPath())
      : null,
    unavailableReason: initialReason,
    startPromise: null,
    startAbort: null,
    startGeneration: 0,
    restartTimer: null,
    restartDelayMs: 1000,
    lastUsedAt: runtime.now(),
    activeSseCount: 0,
    activeJobs: 0,
    serverListeners: new Set(),
    engineInstance: null,
    pendingReads: new Map(),
  };
}

function stopEngineChild(child: NodeChildProcess.ChildProcess): void {
  if (child.killed || child.exitCode !== null || child.signalCode !== null) return;
  // A signal ends the engine before it can stop the checks and mass it started, which then run on
  // for minutes. --exit-on-stdin-eof stops them first, also where this process is itself exiting.
  if (!child.stdin?.writable) {
    child.kill();
    return;
  }
  // oxlint-disable-next-line effecttsgo/global-timers -- Allow the engine its two-second shutdown grace before forcing exit.
  const fallback = setTimeout(() => child.kill(), 3000).unref();
  child.once("exit", () => clearTimeout(fallback));
  child.stdin.end();
}

export function stopSlotProcess(slot: SlotState): void {
  if (slot.restartTimer !== null) {
    clearTimeout(slot.restartTimer);
    slot.restartTimer = null;
  }
  slot.startGeneration += 1;
  const startAbort = slot.startAbort;
  slot.startAbort = null;
  slot.startPromise = null;
  if (startAbort) startAbort.abort();
  const child = slot.child;
  slot.child = null;
  const stopCustom = slot.stopCustom;
  slot.stopCustom = null;
  slot.endpoint = null;
  slot.engineInstance = null;
  slot.pendingReads.clear();
  if (stopCustom) {
    try {
      stopCustom();
    } catch {
      // Ignore custom teardown failures.
    }
  }
  if (child) stopEngineChild(child);
}

function scheduleRestart(runtime: SlotRuntime, slot: SlotState, failedResume: boolean): void {
  // The viewer reconnects automatically, including to lazy project engines. Only
  // explicit Retry may relaunch a model that just brought down its replacement, or
  // an engine that failed to start repeatedly (e.g. deleted folder or broken install).
  if (failedResume || slot.consecutiveFailures >= MAX_AUTO_RESTART_ATTEMPTS) {
    slot.retryRequired = true;
    const why = failedResume
      ? "after the model failed to reopen"
      : `after ${MAX_AUTO_RESTART_ATTEMPTS} attempts`;
    const retry =
      slot.resumeModel === null ? "Use Retry to start without a model." : "Use Retry to restart.";
    slot.unavailableReason = `${slot.lastError} (auto-restart paused ${why}. ${retry})`;
    return;
  }
  if (
    runtime.isDisposed() ||
    !slot.isDefault ||
    !runtime.spawnEngine() ||
    slot.restartTimer !== null
  ) {
    return;
  }
  const delay = slot.restartDelayMs;
  slot.restartDelayMs = Math.min(slot.restartDelayMs * 2, MAX_RESTART_DELAY_MS);
  // oxlint-disable-next-line effecttsgo/global-timers -- Background child supervision backoff timer outside request scope.
  slot.restartTimer = setTimeout(() => {
    slot.restartTimer = null;
    if (runtime.isDisposed()) return;
    void startSlot(runtime, slot);
  }, delay);
}

function recordFailure(runtime: SlotRuntime, slot: SlotState, message: string, hint?: string) {
  slot.bootState = "failed";
  slot.lastError = message;
  slot.lastErrorHint =
    hint ?? classifyEngineFailureHint(message, runtime.platform, runtime.binaryPath());
  slot.unavailableReason = message;
}

// A large design can take minutes to exhaust memory, long after startup succeeded.
function designVersion(slot: SlotState): string | undefined {
  const file = slot.resumeModel;
  if (!file || !isPathInsideDir(slot.canonicalRoot, file)) return undefined;
  const bytes = readSourceBytes(file);
  return bytes ? NodeCrypto.createHash("sha256").update(bytes).digest("hex") : undefined;
}

/** Starts the slot's engine once; concurrent callers share the same in-flight start. */
export function startSlot(runtime: SlotRuntime, slot: SlotState, retry = false): Promise<void> {
  if (runtime.isDisposed()) return Promise.resolve();
  if (slot.retryRequired && slot.failedDesign && designVersion(slot) !== slot.failedDesign) {
    slot.retryRequired = false;
    slot.failedDesign = undefined;
  }
  if (slot.retryRequired && !retry) return Promise.resolve();
  if (slot.endpoint) return Promise.resolve();
  if (slot.startPromise) return slot.startPromise;
  const spawn = runtime.spawnEngine();
  if (!spawn) {
    slot.bootState = "unavailable";
    slot.unavailableReason = runtime.unavailableReason ?? ENGINE_NOT_FOUND_REASON;
    slot.lastError = slot.unavailableReason;
    slot.lastErrorHint = classifyEngineFailureHint(
      slot.unavailableReason,
      runtime.platform,
      runtime.binaryPath(),
    );
    return Promise.resolve();
  }
  const generation = slot.startGeneration;
  const startAbort = new AbortController();
  slot.startAbort = startAbort;
  slot.startupAttempts += 1;
  slot.bootState = "starting";
  slot.stderrBuffer.clear();
  if (
    slot.resumeModel &&
    (!isFile(slot.resumeModel) || !isPathInsideDir(slot.canonicalRoot, slot.resumeModel))
  ) {
    slot.resumeModel = undefined;
  }
  const resumeModel = slot.resumeModel;
  const startingVersion = designVersion(slot);
  const retrying = slot.retryRequired;
  slot.refinedAt = undefined;
  const recover = (failedResume: boolean) => {
    // One explicit retry can recover a transient failure. If the same file brings
    // down that retry too, leave the next engine empty so another file can open.
    if (failedResume && retrying) {
      slot.resumeModel = null;
      slot.failedDesign = undefined;
    }
    scheduleRestart(runtime, slot, failedResume);
  };
  const run = spawn(
    slot.canonicalRoot,
    slot.isDefault,
    slot.stderrBuffer,
    startAbort.signal,
    resumeModel,
  )
    .then((started) => {
      if (runtime.isDisposed() || !runtime.isLive(slot) || slot.startGeneration !== generation) {
        if (started.stop) started.stop();
        if (started.child) stopEngineChild(started.child);
        return;
      }
      slot.retryRequired = false;
      slot.child = started.child;
      slot.stopCustom = started.stop ?? null;
      slot.endpoint = started.endpoint;
      slot.engineInstance = runtime.nextEngineInstance();
      slot.resumeRevision = undefined;
      slot.bootState = "ready";
      slot.startedAtIso = DateTime.formatIso(DateTime.nowUnsafe());
      slot.unavailableReason = null;
      slot.lastError = null;
      slot.lastErrorHint = null;
      const readyAt = runtime.now();
      slot.lastUsedAt = readyAt;
      runtime.onEndpointStarted?.(started.endpoint, slot.isDefault);
      if (started.child) {
        const proc = started.child;
        proc.on("exit", (code, signal) => {
          if (slot.child !== proc) return;
          slot.child = null;
          slot.endpoint = null;
          slot.engineInstance = null;
          slot.pendingReads.clear();
          const tail = slot.stderrBuffer.lines();
          const tailSuffix = tail.length > 0 ? `: ${tail.slice(-4).join(" | ")}` : "";
          recordFailure(
            runtime,
            slot,
            `ink-engine exited (code=${code ?? "null"}, signal=${signal ?? "null"})${tailSuffix}`,
          );
          // A ready line alone must not renew the retry budget for a crash loop.
          const stable = runtime.now() - readyAt >= MAX_RESTART_DELAY_MS;
          if (stable) {
            slot.consecutiveFailures = 0;
            slot.restartDelayMs = 1000;
          } else {
            slot.consecutiveFailures += 1;
          }
          const crash = code !== 0 && signal !== "SIGTERM" && signal !== "SIGINT";
          const resumed = typeof resumeModel === "string" && slot.resumeModel === resumeModel;
          const current = crash ? designVersion(slot) : undefined;
          // A save during startup belongs to the next attempt, not this one.
          const unchanged = !resumed || current === startingVersion;
          const healthy =
            slot.refinedAt !== undefined && runtime.now() - slot.refinedAt >= 10 * 60_000;
          const repeated =
            unchanged && !healthy && current !== undefined && current === slot.failedDesign;
          slot.failedDesign = unchanged ? current : undefined;
          if (repeated && signal === "SIGKILL") {
            slot.lastErrorHint = retrying
              ? "This design may need more memory than this computer has free. Retry to open the viewer without a design."
              : "This design stopped the viewer twice. It may need more memory than this computer has free. Close other apps or edit the design, then choose Retry.";
          }
          recover(repeated || (crash && unchanged && !stable && resumed));
        });
      }
    })
    .catch((cause: unknown) => {
      if (runtime.isDisposed() || !runtime.isLive(slot) || slot.startGeneration !== generation) {
        return;
      }
      slot.consecutiveFailures += 1;
      if (isInkEngineStartupError(cause)) {
        recordFailure(runtime, slot, cause.message, cause.hint);
      } else {
        recordFailure(runtime, slot, `ink-engine failed to start: ${formatInkError(cause)}`);
      }
      recover(typeof resumeModel === "string");
    })
    .finally(() => {
      if (slot.startPromise === run) {
        slot.startPromise = null;
        slot.startAbort = null;
      }
    });
  slot.startPromise = run;
  return run;
}

function encodeErrorJson(message: string): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ error: message }));
}

function encodeSseEvent(payload: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(`event: ink\ndata: ${JSON.stringify(payload)}\n\n`);
}

// Protocol v1 sends revision and fileAbs ahead of the (potentially multi-MB) scene.
// Bound the extra work for both HTTP and the engine's single-line SSE data records.
const STATE_PREFIX_BYTES = 16 * 1024;

function rememberModel(slot: SlotState, text: string, event: boolean, now: () => number): void {
  const end = text.search(/,\s*"(?:sourceFingerprint|parts)"\s*:/u);
  let state: unknown;
  try {
    state = JSON.parse(end < 0 ? text : text.slice(0, end) + (event ? "}}" : "}"));
  } catch {
    return;
  }
  if (event) {
    if (!isRecord(state) || state.type !== "state") return;
    state = state.state;
  }
  if (!isRecord(state)) return;
  const { instanceId, revision, fileAbs } = state;
  if (slot.endpoint?.instanceId && instanceId != null && instanceId !== slot.endpoint.instanceId)
    return;
  if (fileAbs !== null && typeof fileAbs !== "string") return;

  // State revisions advance on selection, before the next geometry bundle is built.
  // Older engines without revisions cannot supersede a numbered state.
  if (revision !== undefined) {
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) return;
    if (slot.resumeRevision !== undefined && revision <= slot.resumeRevision) return;
    slot.resumeRevision = revision;
  } else if (slot.resumeRevision !== undefined) return;
  const model = fileAbs?.endsWith(".ink") && NodePath.isAbsolute(fileAbs) ? fileAbs : null;
  if (model !== slot.resumeModel) slot.failedDesign = undefined;
  slot.resumeModel = model;
  if (
    slot.failedDesign &&
    isRecord(state.build) &&
    state.build.state === "ok" &&
    state.refining === false
  ) {
    slot.refinedAt ??= now();
  } else {
    slot.refinedAt = undefined;
  }
}

/** One whole server-sent event, blank line included, in the pieces it arrived in. */
interface EventFrame {
  readonly pieces: readonly Uint8Array[];
  readonly bytes: number;
  readonly isComment: boolean;
  /** The engine state's revision; null for any other event. */
  readonly revision: number | null;
}

/** A viewer with more than this waiting, or four of its states if they are larger, starts over. */
const MAX_WAITING_BYTES = 16 * 1024 * 1024;

const STATE_REVISION = /^data: ?\{"type":"state","state":\{[^{[]*?"revision":(\d+)/u;

/** Cuts the engine's `/events` bytes into frames, and notes the model each state names. */
function readEngineEvents(
  slot: SlotState,
  engineInstance: number | null,
  emit: (frame: EventFrame) => void,
  now: () => number,
) {
  // Network chunks can split even a UTF-8 path or contain several events. Keep only
  // each line's prefix, skipping the rest in bytes without changing what Ink Build sees.
  const prefix = Buffer.alloc(STATE_PREFIX_BYTES);
  let size = 0;
  let ink = false;
  let isComment = true;
  let revision: number | null = null;
  let pieces: Uint8Array[] = [];
  let bytes = 0;
  const keep = (piece: Uint8Array) => {
    pieces.push(piece);
    bytes += piece.length;
  };
  return (chunk: Uint8Array) => {
    let start = 0;
    let frameStart = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start);
      const end = lf < 0 ? chunk.length : lf;
      const count = Math.min(end - start, prefix.length - size);
      prefix.set(chunk.subarray(start, start + count), size);
      size += count;
      if (lf < 0) break;
      const line = prefix.toString("utf8", 0, size);
      size = 0;
      start = lf + 1;
      if (line === "" || line === "\r") {
        keep(chunk.subarray(frameStart, start));
        emit({ pieces, bytes, isComment, revision });
        pieces = [];
        bytes = 0;
        frameStart = start;
        ink = false;
        isComment = true;
        revision = null;
      } else if (!line.startsWith(":")) {
        isComment = false;
        if (line.startsWith("event:")) ink = line.slice(6).trim() === "ink";
        else if (ink && line.startsWith("data:")) {
          const stated = STATE_REVISION.exec(line)?.[1];
          if (stated !== undefined) revision = Number(stated);
          if (slot.engineInstance === engineInstance) rememberModel(slot, line.slice(5), true, now);
        }
      }
    }
    if (frameStart < chunk.length) keep(chunk.subarray(frameStart));
  };
}

function timeoutForProxyRequest(subpath: string, configuredTimeoutMs?: number): number {
  if (configuredTimeoutMs !== undefined) return configuredTimeoutMs;
  if (subpath === "/checks/require" || subpath === "/overlay/solve") {
    return SLOW_PROXY_TIMEOUT_MS;
  }
  return DEFAULT_PROXY_TIMEOUT_MS;
}

function isTimeoutError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  return cause.name === "TimeoutError" || cause.name === "AbortError";
}

async function fetchProxy(
  endpoint: InkEngineEndpoint | null,
  unavailableReason: string | null,
  { method, subpath, body, contentType, accept, streamed }: InkProxyRequest,
  timeoutMs: number,
): Promise<InkProxyResult> {
  if (!endpoint) {
    return {
      status: 503,
      contentType: "application/json",
      body: encodeErrorJson(unavailableReason ?? "ink-engine is not running"),
    };
  }
  const res = await fetch(`${endpoint.apiUrl}${subpath}`, {
    method,
    headers: {
      Authorization: `Bearer ${endpoint.apiToken}`,
      ...(body !== undefined ? { "Content-Type": contentType ?? "application/json" } : {}),
      ...(accept ? { Accept: accept } : {}),
    },
    ...(body !== undefined ? { body } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const stream = streamed && res.status === 200 ? res.body : null;
  const buf = stream ? new Uint8Array() : new Uint8Array(await res.arrayBuffer());
  const bundleRevision = res.headers.get(BUNDLE_REVISION_HEADER);
  return {
    status: res.status,
    contentType: res.headers.get("content-type") ?? "application/json",
    body: buf,
    ...(stream ? { stream } : {}),
    ...(bundleRevision !== null ? { bundleRevision } : {}),
  };
}

async function fetchEngineProbeJson(
  endpoint: InkEngineEndpoint | null,
  subpath: string,
  timeoutMs = 2_000,
): Promise<Record<string, unknown> | null> {
  if (!endpoint) return null;
  try {
    const res = await fetch(`${endpoint.apiUrl}${subpath}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${endpoint.apiToken}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const parsed: unknown = await res.json();
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Merges the upstream engine's `/events` SSE stream with any server-originated `publishEvent`
 * events for this project slot, tracking `activeSseCount` for idle reaping. Events never
 * interleave. A viewer that reads slower than the engine writes skips to the newest state. One that
 * still falls too far behind has its stream ended: it reconnects and starts from a fresh state.
 */
async function openMergedEventsStream(
  slot: SlotState,
  now: () => number,
  signal: AbortSignal,
  connectTimeoutMs: number = DEFAULT_EVENTS_CONNECT_TIMEOUT_MS,
): Promise<Stream.Stream<Uint8Array, unknown> | null> {
  const { endpoint, engineInstance } = slot;
  if (!endpoint || signal.aborted) return null;
  const controller = new AbortController();
  // Bound only the initial SSE handshake so a hung engine cannot stall /events forever.
  // oxlint-disable-next-line effecttsgo/global-timers -- Cleared immediately once SSE response headers arrive.
  const connectTimer = setTimeout(() => controller.abort(), connectTimeoutMs);
  connectTimer.unref?.();
  let res: Response;
  try {
    res = await fetch(`${endpoint.apiUrl}/events`, {
      headers: {
        Authorization: `Bearer ${endpoint.apiToken}`,
        Accept: "text/event-stream",
      },
      signal: AbortSignal.any([signal, controller.signal]),
    });
  } finally {
    clearTimeout(connectTimer);
  }
  if (signal.aborted || !res.ok || !res.body) {
    controller.abort();
    return null;
  }

  const reader = res.body.getReader();
  let queue: EventFrame[] = [];
  let waitingBytes = 0;
  let largestState = 0;
  let sending: Iterator<Uint8Array> = [].values();
  let notify: (() => void) | null = null;
  let closed = false;

  const enqueue = (frame: EventFrame) => {
    if (closed) return;
    // Each state is whole, so a waiting one is stale once the next arrives. Commands keep their
    // place among states, and a waiting event makes a keep-alive comment pointless.
    if (frame.isComment && queue.length > 0) return;
    const last = queue.at(-1);
    if (frame.revision !== null) {
      largestState = Math.max(largestState, frame.bytes);
      if (last && last.revision !== null && last.revision < frame.revision) {
        queue.pop();
        waitingBytes -= last.bytes;
      }
    }
    queue.push(frame);
    waitingBytes += frame.bytes;
    if (waitingBytes > Math.max(MAX_WAITING_BYTES, 4 * largestState)) {
      // Commands dropped here time out where they were asked, as for a viewer that went away.
      queue = [];
      cleanup();
      return;
    }
    const wake = notify;
    notify = null;
    wake?.();
  };

  const cleanup = () => {
    if (closed) return;
    closed = true;
    slot.serverListeners.delete(enqueue);
    slot.activeSseCount = Math.max(0, slot.activeSseCount - 1);
    slot.lastUsedAt = now();
    controller.abort();
    const wake = notify;
    notify = null;
    wake?.();
    void reader.cancel().catch(() => undefined);
  };

  slot.activeSseCount += 1;
  slot.lastUsedAt = now();
  slot.serverListeners.add(enqueue);

  const read = readEngineEvents(slot, engineInstance, enqueue, now);
  void (async () => {
    try {
      while (!closed) {
        const chunk = await reader.read();
        if (chunk.done) break;
        read(chunk.value);
      }
    } catch {
      // Upstream stream closed or aborted.
    } finally {
      cleanup();
    }
  })();

  const iterable: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      async next(): Promise<IteratorResult<Uint8Array, undefined>> {
        for (;;) {
          const piece = sending.next();
          if (!piece.done) return { done: false, value: piece.value };
          const frame = queue.shift();
          if (frame) {
            waitingBytes -= frame.bytes;
            sending = frame.pieces.values();
          } else if (closed) return { done: true, value: undefined };
          else {
            await new Promise<void>((resolve) => {
              notify = resolve;
            });
          }
        }
      },
      async return(): Promise<IteratorResult<Uint8Array, undefined>> {
        cleanup();
        return { done: true, value: undefined };
      },
    }),
  };

  return Stream.fromAsyncIterable(iterable, (error) => error);
}

/** Builds the public handle for one project root; every call looks the slot up afresh so reaping is safe. */
export function makeSlotHandle(
  runtime: SlotRuntime,
  canonicalRoot: string,
): InkProjectEngineHandle {
  const ensureStarted = async (): Promise<SlotState> => {
    const slot = runtime.getOrCreateSlot(canonicalRoot);
    slot.lastUsedAt = runtime.now();
    if (!slot.endpoint) {
      await startSlot(runtime, slot);
    }
    return slot;
  };

  const send = async (request: InkProxyRequest): Promise<InkProxyResult> => {
    const slot = await ensureStarted();
    slot.lastUsedAt = runtime.now();
    const { engineInstance, endpoint } = slot;
    const result = await fetchProxy(
      endpoint,
      slot.unavailableReason,
      request,
      timeoutForProxyRequest(request.subpath, runtime.proxyTimeoutMs),
    );
    if (
      slot.engineInstance === engineInstance &&
      result.status === 200 &&
      ((request.method === "GET" && request.subpath === "/state") ||
        (request.method === "POST" &&
          (request.subpath === "/open" || request.subpath === "/project")))
    ) {
      rememberModel(
        slot,
        new TextDecoder().decode(result.body.subarray(0, STATE_PREFIX_BYTES)),
        false,
        runtime.now,
      );
    }
    return {
      ...result,
      engineInstance,
      ...(endpoint?.instanceId ? { engineInstanceId: endpoint.instanceId } : {}),
    };
  };

  const sendShared = (request: InkProxyRequest): Promise<InkProxyResult> => {
    // A reaped root gets a fresh slot here, so reads never outlive the engine they were sent to.
    const { pendingReads } = runtime.getOrCreateSlot(canonicalRoot);
    if (request.method !== "GET" || request.body !== undefined) {
      pendingReads.clear();
      return send(request).finally(() => pendingReads.clear());
    }
    if (request.fresh || request.streamed) return send(request);
    const key = `${request.subpath}\0${request.accept ?? ""}`;
    const pending = pendingReads.get(key);
    if (pending) return pending;
    const read = send(request).finally(() => {
      if (pendingReads.get(key) === read) pendingReads.delete(key);
    });
    pendingReads.set(key, read);
    return read;
  };

  const proxyRequest = (request: InkProxyRequest) =>
    Effect.promise(async (): Promise<InkProxyResult> => {
      try {
        return await sendShared(request);
      } catch (cause) {
        const timedOut = isTimeoutError(cause);
        const subpath = request.subpath.split("?", 1)[0] ?? request.subpath;
        return {
          status: timedOut ? 504 : 502,
          contentType: "application/json",
          body: encodeErrorJson(
            timedOut
              ? `ink-engine timed out handling ${subpath}. Try restarting the viewer engine.`
              : `ink-engine disconnected while handling ${subpath}. Try restarting the viewer engine.`,
          ),
        };
      }
    });

  const status = (): InkEngineStatus => {
    const slot = runtime.getSlot(canonicalRoot);
    const toolbelt = runtime.toolbelt();
    return {
      available: slot?.endpoint !== null && slot?.endpoint !== undefined,
      bootState: slot?.bootState ?? (runtime.spawnEngine() ? "starting" : "unavailable"),
      mcpUrl: slot?.endpoint?.mcpUrl ?? null,
      inkCli: slot?.endpoint?.inkCli ?? toolbelt.inkBin,
      project: slot?.endpoint?.project ?? canonicalRoot,
      reason: slot?.unavailableReason ?? (runtime.spawnEngine() ? null : runtime.unavailableReason),
      binaryPath: runtime.binaryPath(),
      engineVersion: slot?.endpoint?.version ?? null,
      startupMs: slot?.endpoint?.startupMs ?? null,
      startupAttempts: slot?.startupAttempts ?? 0,
      startedAt: slot?.startedAtIso ?? null,
      lastError: slot?.lastError ?? null,
      lastErrorHint: slot?.lastErrorHint ?? null,
      stderrTail: slot?.stderrBuffer.lines() ?? [],
      runtimeMode: runtime.runtimeMode(),
      engineInstance: slot?.engineInstance ?? null,
    };
  };

  return {
    projectRoot: canonicalRoot,
    status,
    getToolbelt: runtime.toolbelt,
    probeEngineJson: (subpath, timeoutMs) =>
      Effect.promise(() =>
        fetchEngineProbeJson(runtime.getSlot(canonicalRoot)?.endpoint ?? null, subpath, timeoutMs),
      ),
    restart: () =>
      Effect.promise(async () => {
        const slot = runtime.getOrCreateSlot(canonicalRoot);
        stopSlotProcess(slot);
        slot.consecutiveFailures = 0;
        slot.restartDelayMs = 1000;
        runtime.rediscoverBinary();
        await startSlot(runtime, slot, true);
        return status();
      }),
    getMcpServers: () => {
      const slot = runtime.getSlot(canonicalRoot);
      if (!slot?.endpoint?.project || canonicalizePath(slot.endpoint.project) !== canonicalRoot) {
        return buildMcpServers(null, runtime.toolbelt());
      }
      slot.lastUsedAt = runtime.now();
      return buildMcpServers(slot.endpoint, runtime.toolbelt());
    },
    proxyRequest,
    proxyJson: (method, subpath, body) =>
      proxyRequest({ method, subpath, ...(body !== undefined ? { body } : {}) }),
    onBundleRetired: (engineInstance, revision, retire) => {
      const slot = runtime.getSlot(canonicalRoot);
      if (!slot?.endpoint || slot.engineInstance !== engineInstance) {
        retire();
        return undefined;
      }
      const { endpoint, child } = slot;
      const wait = new AbortController();
      child?.once("exit", retire);
      void fetch(`${endpoint.apiUrl}/bundle/${revision}/retired`, {
        method: "HEAD",
        headers: { Authorization: `Bearer ${endpoint.apiToken}` },
        signal: wait.signal,
      }).then(
        (response) => {
          // Older engines have no such route. Only explicit retirement cancels the job.
          if (response.status === 204 && !wait.signal.aborted) retire();
        },
        () => undefined,
      );
      return () => {
        wait.abort();
        child?.off("exit", retire);
      };
    },
    openEventsStream: () =>
      Effect.promise(async (signal) => {
        try {
          return await openMergedEventsStream(
            await ensureStarted(),
            runtime.now,
            signal,
            runtime.eventsConnectTimeoutMs ?? DEFAULT_EVENTS_CONNECT_TIMEOUT_MS,
          );
        } catch {
          return null;
        }
      }),
    publishEvent: (payload) => {
      const slot = runtime.getSlot(canonicalRoot);
      if (!slot || slot.serverListeners.size === 0) return 0;
      const encoded = encodeSseEvent(payload);
      const frame: EventFrame = {
        pieces: [encoded],
        bytes: encoded.length,
        isComment: false,
        revision: null,
      };
      for (const listener of slot.serverListeners) {
        listener(frame);
      }
      return slot.serverListeners.size;
    },
    trackJob: () => {
      const slot = runtime.getOrCreateSlot(canonicalRoot);
      slot.activeJobs += 1;
      slot.lastUsedAt = runtime.now();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        slot.activeJobs = Math.max(0, slot.activeJobs - 1);
        slot.lastUsedAt = runtime.now();
      };
    },
  };
}
