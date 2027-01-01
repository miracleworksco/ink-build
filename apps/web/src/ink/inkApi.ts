import {
  prepareEnvironmentFetch,
  type PreparedEnvironmentFetch,
} from "@t3tools/client-runtime/state/environmentHttpAuth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as HttpMethod from "effect/http/HttpMethod";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg } from "gt-react";

import { inkAccount } from "../cloud/inkAccount";
import { connectionAtomRuntime } from "../connection/runtime";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readPreparedConnection } from "../state/session";
import { formatInkError, isRecord } from "./inkUtil";

export { formatInkError };

export interface InkApiTarget {
  readonly environmentId?: EnvironmentId | null;
  readonly projectId?: string | null;
}

export function sameInkApiTarget(
  left: InkApiTarget | null | undefined,
  right: InkApiTarget | null | undefined,
): boolean {
  return (
    (left?.environmentId ?? null) === (right?.environmentId ?? null) &&
    (left?.projectId ?? null) === (right?.projectId ?? null)
  );
}

/** The request target for an environment and/or project, or null when neither is set. */
export function inkApiTarget(
  environmentId?: EnvironmentId | null,
  projectId?: string | null,
): InkApiTarget | null {
  return environmentId || projectId
    ? { environmentId: environmentId ?? null, projectId: projectId ?? null }
    : null;
}

export interface InkJsonAnswer {
  readonly ok: boolean;
  readonly status: number;
  readonly body: Record<string, unknown> | null;
}

const INK_CLOUD_TOKEN_HEADER = "x-ink-cloud-token";

/** Only call after the target has been identified as a personal Ink Build host. */
export async function getInkCloudHeaders(
  account: Pick<NonNullable<typeof inkAccount>, "getAccessToken"> | null = inkAccount,
): Promise<Record<string, string>> {
  // A transient refresh failure must not silently switch to the host's API key.
  const token = (await account?.getAccessToken())?.trim();
  return token ? { [INK_CLOUD_TOKEN_HEADER]: token } : {};
}

/** The same client can switch between personal and operator-managed environments. */
export async function getInkCloudHeadersForHost(
  target: InkApiTarget | null | undefined,
  signal?: AbortSignal,
): Promise<Record<string, string>> {
  if (!inkAccount || inkAccount.getState()._tag === "SignedOut") return {};
  const options = { timeoutMs: 10_000, ...(signal && { signal }) };
  const config = await inkJsonRequest("/api/ink/cloud/sync", undefined, target, options);
  if (config.body?.managed === true) return {};
  if (config.ok && config.body?.managed === false && typeof config.body.configured === "boolean")
    return getInkCloudHeaders();

  // A server predating project sync serves a 404 or the app shell here. Verify
  // its existing Cloud route without credentials before trusting that fallback.
  if (config.status === 404 || (config.status === 200 && !config.body)) {
    const legacy = await inkJsonRequest("/api/ink/cloud/status", undefined, target, options);
    if (legacy.ok && legacy.body?.configured === false && legacy.body.status === "not-configured")
      return {};
    if (
      legacy.ok &&
      legacy.body?.configured === true &&
      legacy.body.managed === undefined &&
      typeof legacy.body.endpoint === "string" &&
      legacy.body.endpoint.length > 0 &&
      ((legacy.body.authSource === "none" && legacy.body.status === "signed-out") ||
        legacy.body.authSource === "api-key")
    )
      return getInkCloudHeaders();
  }
  // Never retry an uncertain account operation as the host's API key.
  throw new Error(inkAnswerError(config));
}

/** One JSON round trip to Ink Build's server; never throws for an HTTP error status. */
export async function inkJsonRequest(
  url: string,
  body?: Record<string, unknown>,
  target?: InkApiTarget | null,
  options: {
    readonly signal?: AbortSignal;
    readonly headers?: Record<string, string>;
    readonly timeoutMs?: number;
    /** Overrides the method a body implies (POST, else GET). */
    readonly method?: "DELETE";
  } = {},
): Promise<InkJsonAnswer> {
  const headers: Record<string, string> = {
    ...options.headers,
    ...(body ? { "Content-Type": "application/json" } : {}),
  };
  const send = async (signal?: AbortSignal) => {
    const response = await inkFetch(target, url, {
      method: options.method ?? (body ? "POST" : "GET"),
      cache: "no-store",
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(body ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
    const parsed: unknown = await response.json().catch(() => null);
    signal?.throwIfAborted();
    return { ok: response.ok, status: response.status, body: isRecord(parsed) ? parsed : null };
  };
  if (!options.timeoutMs) return send(options.signal);
  // Preparing a remote connection can stall before fetch receives its signal.
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(m(msg`Connection timed out`));
      controller.abort(error);
      reject(error);
    }, options.timeoutMs);
  });
  try {
    return await Promise.race([send(signal), deadline]);
  } catch (error) {
    if (error instanceof TypeError && error.message === "Failed to fetch")
      throw new Error(m(msg`Network error`), { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function inkAnswerError(answer: InkJsonAnswer): string {
  return typeof answer.body?.error === "string"
    ? answer.body.error
    : answer.ok
      ? m(msg`Something went wrong. Try again.`)
      : m(msg`Request failed (${{ status: answer.status }})`);
}

const HOST_SCOPED_PREFIXES = [
  "/api/ink/home/",
  "/api/ink/examples",
  "/api/ink/shop-profile",
  "/api/ink/cloud",
  "/api/ink/model-thumbnail",
  "/api/ink/reference",
  "/api/ink/p/",
] as const;

export function scopeInkApiPath(path: string, projectId?: string | null): string {
  const trimmed = projectId?.trim();
  if (!trimmed || !path.startsWith("/api/ink/")) return path;
  if (HOST_SCOPED_PREFIXES.some((prefix) => path.startsWith(prefix))) return path;
  const rest = path.slice("/api/ink/".length);
  return `/api/ink/p/${encodeURIComponent(trimmed)}/${rest}`;
}

/**
 * Resolves a server-returned relative asset URL (e.g. a signed `/api/ink/part-thumbnail?...&sig=...`
 * or `/api/ink/export/file?...&sig=...`) against the active environment's `PreparedConnection.httpBaseUrl`.
 */
export function resolveInkAssetUrl(
  environmentId: EnvironmentId | null | undefined,
  url: string | null | undefined,
  resolveBaseUrl: (id: EnvironmentId) => string | null = (id) =>
    readPreparedConnection(id)?.httpBaseUrl ?? null,
): string | null {
  if (!url) return null;
  if (/^(?:https?:|blob:|data:)/i.test(url)) return url;
  if (!environmentId) return url;
  const httpBaseUrl = resolveBaseUrl(environmentId);
  if (!httpBaseUrl) return null;
  const base = httpBaseUrl.endsWith("/") ? httpBaseUrl.slice(0, -1) : httpBaseUrl;
  const suffix = url.startsWith("/") ? url : `/${url}`;
  return `${base}${suffix}`;
}

export type PrepareFetchFn = (input: {
  readonly environmentId: EnvironmentId;
  readonly method: HttpMethod.HttpMethod;
  readonly path: string;
  readonly rejectedAccessToken?: string;
}) => Promise<PreparedEnvironmentFetch>;

const defaultPrepareFetch: PrepareFetchFn = (input) =>
  Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
      Effect.flatMap((context) => Effect.provide(prepareEnvironmentFetch(input), context)),
    ),
  );

let activePrepareFetch: PrepareFetchFn = defaultPrepareFetch;

/** Test hook for overriding environment fetch preparation without mounting the full connection runtime. */
export function setInkApiPrepareFetchForTests(fn: PrepareFetchFn | null): void {
  activePrepareFetch = fn ?? defaultPrepareFetch;
}

function mergeRequestHeaders(
  callerHeaders: HeadersInit | undefined,
  authHeaders: PreparedEnvironmentFetch["headers"],
): Headers {
  const headers = new Headers(callerHeaders);
  if (authHeaders.authorization) {
    headers.set("Authorization", authHeaders.authorization);
  }
  if (authHeaders.dpop) {
    headers.set("DPoP", authHeaders.dpop);
  }
  return headers;
}

function normalizeHttpMethod(method: string | undefined): HttpMethod.HttpMethod {
  const upper = (method ?? "GET").toUpperCase();
  if (
    upper === "GET" ||
    upper === "POST" ||
    upper === "PUT" ||
    upper === "DELETE" ||
    upper === "PATCH" ||
    upper === "HEAD" ||
    upper === "OPTIONS"
  ) {
    return upper;
  }
  return "GET";
}

/** True in packaged desktop builds served from a custom scheme (`t3://`), not `http:`/`https:`. */
export function isInkStaticOrigin(): boolean {
  return (
    typeof window !== "undefined" &&
    window.location.protocol !== "http:" &&
    window.location.protocol !== "https:"
  );
}

/**
 * Environment- and project-scoped `fetch()` for `/api/ink/*`.
 * Fails closed when `environmentId` is set (never falls back to same-origin) and retries once on 401 DPoP.
 */
export async function inkFetch(
  target: InkApiTarget | null | undefined,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  // A redirect can otherwise forward the custom account header to a different host.
  if (
    path === "/api/ink/cloud/sync" ||
    path === "/api/ink/cloud/status" ||
    (init.headers && new Headers(init.headers).has(INK_CLOUD_TOKEN_HEADER))
  )
    init = { ...init, redirect: "error" };
  const scopedPath = scopeInkApiPath(path, target?.projectId);
  const environmentId = target?.environmentId ?? null;
  if (!environmentId) {
    return fetch(scopedPath, {
      credentials: "same-origin",
      ...init,
    });
  }

  const method = normalizeHttpMethod(init.method);
  const execute = async (rejectedAccessToken?: string): Promise<Response> => {
    const prepared = await activePrepareFetch({
      environmentId,
      method,
      path: scopedPath,
      ...(rejectedAccessToken !== undefined ? { rejectedAccessToken } : {}),
    });
    init.signal?.throwIfAborted();
    const headers = mergeRequestHeaders(init.headers, prepared.headers);
    const { credentials: _ignoredCredentials, headers: _ignoredHeaders, ...restInit } = init;
    const response = await fetch(prepared.url, {
      ...restInit,
      method,
      headers,
      ...(prepared.credentials ? { credentials: prepared.credentials } : {}),
    });
    if (
      response.status === 401 &&
      prepared.accessToken !== undefined &&
      rejectedAccessToken === undefined
    ) {
      return execute(prepared.accessToken);
    }
    return response;
  };

  return execute();
}

export interface InkSseMessage {
  readonly event: string;
  readonly data: string;
  readonly id?: string;
}

/**
 * Incremental Server-Sent Events (SSE) parser supporting `\n` and `\r\n` line endings, multi-line
 * `data:` fields, comments (`:`), and arbitrary UTF-8 chunk boundaries.
 */
export class InkSseParser {
  private buffer = "";
  private eventName = "message";
  private dataLines: string[] = [];
  private lastEventId: string | undefined;

  push(chunk: string, onMessage: (msg: InkSseMessage) => void): void {
    this.buffer += chunk;
    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      let line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.processLine(line, onMessage);
      newlineIndex = this.buffer.indexOf("\n");
    }
  }

  flush(onMessage: (msg: InkSseMessage) => void): void {
    if (this.buffer.length > 0) {
      let line = this.buffer;
      this.buffer = "";
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.processLine(line, onMessage);
    }
    this.dispatch(onMessage);
  }

  private processLine(line: string, onMessage: (msg: InkSseMessage) => void): void {
    if (line === "") {
      this.dispatch(onMessage);
      return;
    }
    if (line.startsWith(":")) {
      return;
    }
    const colonIndex = line.indexOf(":");
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") {
      this.eventName = value || "message";
    } else if (field === "data") {
      this.dataLines.push(value);
    } else if (field === "id") {
      if (!value.includes("\0")) this.lastEventId = value;
    }
  }

  private dispatch(onMessage: (msg: InkSseMessage) => void): void {
    if (this.dataLines.length === 0) {
      this.eventName = "message";
      return;
    }
    const message: InkSseMessage = {
      event: this.eventName,
      data: this.dataLines.join("\n"),
      ...(this.lastEventId !== undefined ? { id: this.lastEventId } : {}),
    };
    this.eventName = "message";
    this.dataLines = [];
    onMessage(message);
  }
}

export interface InkEventsStreamHandlers {
  /** `doubtedAt`: since when the one before had said nothing for too long, or the network was another; else null. */
  readonly onOpen?: (doubtedAt: number | null) => void;
  readonly onMessage: (message: InkSseMessage) => void;
  readonly onError?: (error: Error, status?: number) => void;
  readonly initialReconnectDelayMs?: number;
  readonly maxReconnectDelayMs?: number;
  /** How long a stream whose sender keeps it alive may be silent before another is asked for. */
  readonly silentMs?: number;
  /** It was silent that long, and a request for another is not answered either (said at each). */
  readonly onSilent?: () => void;
}

export interface InkEventsStreamHandle {
  readonly close: () => void;
}

/**
 * Opens an authenticated, auto-reconnecting SSE stream over `fetch()` (`Accept: text/event-stream`).
 * Unlike `EventSource`, this attaches Bearer and fresh DPoP proofs on every connect and reconnect.
 */
export function openInkEventsStream(
  target: InkApiTarget | null | undefined,
  handlers: InkEventsStreamHandlers,
  path = "/api/ink/events",
): InkEventsStreamHandle {
  const initialDelay = handlers.initialReconnectDelayMs ?? 1000;
  const maxDelay = handlers.maxReconnectDelayMs ?? 5000;
  const { silentMs } = handlers;
  const closing = new AbortController();
  /** The stream that speaks. One gone silent stays until another opens, or a second passes without. */
  let live: AbortController | null = null;
  /** The requests for one not answered yet: the first that is takes over. */
  let asked: AbortController[] = [];
  let heardAt = Date.now();
  let askDelayMs = initialDelay;
  let askTimer: ReturnType<typeof setTimeout> | undefined;
  let doubtedAt: number | null = null;
  // By the time of day: a timer does not count the time a laptop sleeps, and this must find it
  // gone the moment it wakes. (A clock can be set back, too.)
  const silent = () => silentMs !== undefined && Math.abs(Date.now() - heardAt) > silentMs;

  const askLater = () => {
    clearTimeout(askTimer);
    if (closing.signal.aborted) return;
    askTimer = setTimeout(() => {
      if (silent()) {
        live?.abort();
        live = null;
        doubtedAt ??= Date.now();
        handlers.onSilent?.();
      }
      ask();
    }, askDelayMs);
    askDelayMs = Math.min(askDelayMs * 2, maxDelay);
  };

  const ask = () => {
    if (closing.signal.aborted) return;
    // (A slow engine may yet answer the first; of the rest only the newest is worth its connection.)
    if (asked.length === 2) asked.pop()!.abort();
    const request = new AbortController();
    asked.push(request);
    // A request sent down a dead connection gets no answer, nor an error: ask on another meanwhile.
    if (silentMs !== undefined) askLater();
    void listen(request);
  };

  const listen = async (mine: AbortController) => {
    const heard = () => {
      heardAt = Date.now();
      // (What the old one says may have come before the sleep: the new one takes over all the same.)
      if (live === mine) return;
      for (const other of [live, ...asked]) if (other !== mine) other?.abort();
      live = mine;
      asked = [];
      clearTimeout(askTimer);
      askDelayMs = initialDelay;
      const since = doubtedAt;
      doubtedAt = null;
      handlers.onOpen?.(since);
    };
    const failed = (error: Error, status?: number) => {
      if (mine.signal.aborted) return;
      mine.abort();
      asked = asked.filter((request) => request !== mine);
      const ended = live === mine;
      if (ended) live = null;
      if (live === null) handlers.onError?.(error, status);
      if (silentMs === undefined || (ended && asked.length === 0)) askLater();
    };
    const say = (message: InkSseMessage) => {
      if (!mine.signal.aborted) handlers.onMessage(message);
    };
    try {
      const response = await inkFetch(target, path, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "text/event-stream" },
        signal: mine.signal,
      });
      if (mine.signal.aborted) return;
      if (!response.ok || !response.body) {
        failed(new Error(`Ink event stream failed (${response.status})`), response.status);
        return;
      }
      heard();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const parser = new InkSseParser();
      while (!mine.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && !mine.signal.aborted) {
          heard();
          parser.push(decoder.decode(value, { stream: true }), say);
        }
      }
      parser.push(decoder.decode(), say);
      parser.flush(say);
      failed(new Error("Ink event stream ended unexpectedly"));
    } catch (error) {
      failed(error instanceof Error ? error : new Error(String(error)));
    }
  };

  if (silentMs !== undefined) {
    const again = () => {
      doubtedAt = Date.now();
      askDelayMs = initialDelay;
      ask();
    };
    const doubt = () => {
      if (live && asked.length === 0 && silent()) again();
    };
    const tick = setInterval(doubt, Math.min(1000, silentMs));
    closing.signal.addEventListener("abort", () => clearInterval(tick));
    if (typeof window !== "undefined") {
      const { signal } = closing;
      // Another network: what was open over the last one may be dead, though nothing says so.
      window.addEventListener("online", again, { signal });
      document.addEventListener(
        "visibilitychange",
        () => {
          if (live) doubt();
          else if (document.visibilityState === "visible") again();
        },
        { signal },
      );
    }
  }
  ask();

  return {
    close: () => {
      closing.abort();
      clearTimeout(askTimer);
      for (const request of [live, ...asked]) request?.abort();
      live = null;
      asked = [];
    },
  };
}

const pendingHomeSwitchByHost = new Map<string, Promise<void>>();
/** What an engine last answered a Home switch there with. */
const answeredHomeSwitchByHost = new Map<string, InkEngineMoment>();

/** An engine and how far it had come: its state's `revision` advances with everything it is asked. */
export interface InkEngineMoment {
  readonly instanceId?: unknown;
  readonly revision?: unknown;
}

function homeSwitchHostKey(target?: InkApiTarget | null): string {
  return target?.environmentId ?? "__local__";
}

/**
 * Serializes Home project-switch writes per host without aborting in-flight server requests,
 * so a slow switch finishes on the server before a newer Home switch or model pick starts.
 */
export function enqueueInkHomeSwitch(
  target: InkApiTarget | null | undefined,
  run: () => Promise<InkEngineMoment | null | void>,
): Promise<void> {
  const key = homeSwitchHostKey(target);
  const prior = pendingHomeSwitchByHost.get(key) ?? Promise.resolve();
  const next = prior.then(run, run).then((state) => {
    if (state) answeredHomeSwitchByHost.set(key, state);
  });
  const settled = next.finally(() => {
    if (pendingHomeSwitchByHost.get(key) === settled) {
      pendingHomeSwitchByHost.delete(key);
    }
  });
  pendingHomeSwitchByHost.set(key, settled);
  return settled;
}

/** Returns the in-flight Home project-switch promise for `target`'s host, or null when idle. */
export function getPendingInkHomeSwitch(target?: InkApiTarget | null): Promise<void> | null {
  return pendingHomeSwitchByHost.get(homeSwitchHostKey(target)) ?? null;
}

/**
 * Whether `state` is from before the engine did what Home last asked of that host. An event stream
 * can bring one after Home has its answer.
 */
export function isBeforeInkHomeSwitch(
  state: InkEngineMoment,
  target?: InkApiTarget | null,
): boolean {
  if (getPendingInkHomeSwitch(target)) return true;
  const answered = answeredHomeSwitchByHost.get(homeSwitchHostKey(target));
  return (
    typeof answered?.revision === "number" &&
    typeof state.revision === "number" &&
    state.instanceId === answered.instanceId &&
    state.revision <= answered.revision
  );
}
