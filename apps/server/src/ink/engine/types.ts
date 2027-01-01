// oxlint-disable effecttsgo/node-builtin-import -- Engine handles reference the spawned ink-engine child process type.
import type * as NodeChildProcess from "node:child_process";

import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import type { InkToolbeltEnv } from "../toolbelt.ts";

const STDERR_RING_BUFFER_LINES = 80;
const MAX_STDERR_LINE_LENGTH = 500;

export class InkEngineStartupError extends Schema.TaggedError<InkEngineStartupError>()(
  "InkEngineStartupError",
  {
    reason: Schema.String,
    stderrTail: Schema.Array(Schema.String),
    timedOut: Schema.Boolean,
    exitCode: Schema.NullOr(Schema.Number),
    signal: Schema.NullOr(Schema.String),
    hint: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface InkEngineEndpoint {
  readonly apiUrl: string;
  readonly apiToken: string;
  readonly mcpUrl: string;
  readonly mcpToken: string;
  readonly inkCli: string | null;
  readonly project: string;
  readonly version?: string | null;
  readonly startupMs?: number | null;
  readonly instanceId?: string;
}

export type InkEngineBootState = "idle" | "starting" | "ready" | "failed" | "unavailable";

/** `unified`: one `ink` binary serving `ink engine ...`; `separate`: legacy `ink-engine` + plugins. */
export type InkRuntimeMode = "unified" | "separate";

/** How to launch the engine: `binary` plus `baseArgs` (`["engine"]` for the unified `ink`). */
export interface InkEngineLaunchSpec {
  readonly binary: string;
  readonly baseArgs: readonly string[];
  readonly runtimeMode: InkRuntimeMode;
}

export interface InkEngineStatus {
  readonly available: boolean;
  readonly bootState: InkEngineBootState;
  readonly mcpUrl: string | null;
  readonly inkCli: string | null;
  readonly project: string | null;
  readonly reason: string | null;
  readonly binaryPath: string | null;
  readonly engineVersion: string | null;
  readonly startupMs: number | null;
  readonly startupAttempts: number;
  readonly startedAt: string | null;
  readonly lastError: string | null;
  readonly lastErrorHint: string | null;
  readonly stderrTail: readonly string[];
  readonly runtimeMode?: InkRuntimeMode;
  /** Server-assigned number of the running engine process; a restart or respawn gets a new one. */
  readonly engineInstance?: number | null;
}

export interface InkEngineDiagnosticsSnapshot {
  readonly status: InkEngineStatus;
}

export const BUNDLE_REVISION_HEADER = "x-ink-bundle-revision";
export const ENGINE_INSTANCE_HEADER = "x-ink-engine-instance";

export interface InkProxyResult {
  readonly status: number;
  readonly contentType: string;
  readonly body: Uint8Array;
  /** The body of a `streamed` request's 200, still coming, in `body`'s place. */
  readonly stream?: ReadableStream<Uint8Array>;
  /** The engine's `x-ink-bundle-revision` (on `/bundle`): the revision of the scene sent. */
  readonly bundleRevision?: string;
  /** The engine process the request was sent to, even if it has since been replaced. */
  readonly engineInstance?: number | null;
  /** The engine's `/health` `instanceId` for the process that served this response. */
  readonly engineInstanceId?: string;
}

export type InkProxyMethod = "GET" | "POST" | "DELETE";

export interface InkProxyRequest {
  readonly method: InkProxyMethod;
  readonly subpath: string;
  /** UTF-8 text or raw bytes (e.g. an `.inkv` overlay). */
  readonly body?: string | Uint8Array;
  /** Defaults to `application/json` whenever a body is sent. */
  readonly contentType?: string;
  readonly accept?: string;
  /** Never join an identical read already in flight; for checks that must see live state. */
  readonly fresh?: boolean;
  /** Answer once the engine does, its body still to come (`InkProxyResult.stream`): a model's is 200 MB. */
  readonly streamed?: boolean;
}

export interface InkProjectEngineHandle {
  readonly projectRoot: string;
  readonly status: () => InkEngineStatus;
  readonly getToolbelt: () => InkToolbeltEnv;
  readonly probeEngineJson: (
    subpath: string,
    timeoutMs?: number,
  ) => Effect.Effect<Record<string, unknown> | null>;
  readonly restart: () => Effect.Effect<InkEngineStatus>;
  readonly getMcpServers: () => ReadonlyArray<ResolvedMcpServer>;
  /** Any engine call; failures answer 502/503 JSON rather than failing the Effect. */
  readonly proxyRequest: (request: InkProxyRequest) => Effect.Effect<InkProxyResult>;
  readonly proxyJson: (
    method: InkProxyMethod,
    subpath: string,
    body?: string,
  ) => Effect.Effect<InkProxyResult>;
  /** Wait for this engine's scene to expire. Release the wait when the job ends. */
  readonly onBundleRetired?: (
    engineInstance: number,
    revision: number,
    retire: () => void,
  ) => (() => void) | undefined;
  readonly openEventsStream: () => Effect.Effect<Stream.Stream<Uint8Array, unknown> | null>;
  /**
   * Emits a server-originated `event: ink` SSE frame (e.g. async verify progress/ready/failed) to
   * all listeners on this project, and returns how many there were.
   */
  readonly publishEvent: (payload: Record<string, unknown>) => number;
  /** Marks an active background job on this project so the idle reaper waits until it finishes. */
  readonly trackJob: () => () => void;
}

export interface InkEngineServiceShape extends InkProjectEngineHandle {
  /** Returns (and lazily spawns on first request) an isolated engine handle for `projectRoot`. */
  readonly forProject: (projectRoot: string) => InkProjectEngineHandle;
  /** Active per-project engine roots currently held in the pool (for diagnostics & tests). */
  readonly activeProjectRoots: () => ReadonlyArray<string>;
  /** Reap any non-default engines idle past `idleReapMs` with zero SSE listeners and zero active jobs. */
  readonly reapIdleProjects: (nowMs?: number) => number;
}

export interface StderrRingBuffer {
  readonly push: (line: string) => void;
  readonly lines: () => readonly string[];
  readonly clear: () => void;
}

export function createStderrRingBuffer(maxLines = STDERR_RING_BUFFER_LINES): StderrRingBuffer {
  const buf: string[] = [];
  return {
    push: (line: string) => {
      const cleaned = line.trimEnd();
      if (cleaned.length === 0) return;
      const truncated =
        cleaned.length > MAX_STDERR_LINE_LENGTH
          ? `${cleaned.slice(0, MAX_STDERR_LINE_LENGTH)}…`
          : cleaned;
      buf.push(truncated);
      if (buf.length > maxLines) {
        buf.splice(0, buf.length - maxLines);
      }
    },
    lines: () => [...buf],
    clear: () => {
      buf.length = 0;
    },
  };
}

export interface SpawnInkEngineOptions {
  readonly platform: NodeJS.Platform;
  readonly startupTimeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly logicalCores?: number;
  readonly stderrBuffer?: StderrRingBuffer;
  readonly extraArgs?: readonly string[];
  readonly includeInitialModel?: boolean;
  /** null requests an empty engine even when a startup model is configured. */
  readonly resumeModel?: string | null;
  readonly runtimeMode?: InkRuntimeMode;
  readonly signal?: AbortSignal;
}

export interface SpawnedInkEngine {
  readonly child: NodeChildProcess.ChildProcess | null;
  readonly endpoint: InkEngineEndpoint;
  readonly stop?: () => void;
}

export type SpawnInkEngineFn = (
  projectRoot: string,
  isDefault: boolean,
  stderrBuffer?: StderrRingBuffer,
  signal?: AbortSignal,
  resumeModel?: string | null,
) => Promise<SpawnedInkEngine>;

export interface InkEnginePoolOptions {
  readonly defaultProject: string;
  readonly spawnEngine: SpawnInkEngineFn | null;
  readonly platform?: NodeJS.Platform;
  readonly getBinaryPath?: () => string | null;
  readonly rediscoverBinary?: () => SpawnInkEngineFn | null;
  readonly unavailableReason?: string | null;
  readonly toolbelt?: InkToolbeltEnv | null;
  readonly getToolbelt?: () => InkToolbeltEnv;
  readonly onEndpointStarted?: (endpoint: InkEngineEndpoint, isDefault: boolean) => void;
  readonly idleReapMs?: number;
  readonly proxyTimeoutMs?: number;
  readonly eventsConnectTimeoutMs?: number;
  readonly now?: () => number;
  readonly getRuntimeMode?: () => InkRuntimeMode;
}
