// oxlint-disable effecttsgo/global-date -- Measures live Ink Cloud probe latency outside Effect.
/**
 * Ink Cloud account status and credential resolution. Accepts either a per-request WorkOS access token (`x-ink-cloud-token`) or a
 * headless host API key (`INK_CLOUD_API_KEY`), never mixing either with server session auth.
 */
import { hasInkAccountConfig } from "../cloud/publicConfig.ts";
import { formatInkError, isRecord } from "./inkUtil.ts";

export const INK_CLOUD_API_URL_ENV = "INK_CLOUD_API_URL";
export const INK_CLOUD_API_KEY_ENV = "INK_CLOUD_API_KEY";

/**
 * The user's Ink account access token for Ink Cloud. Rides its own header so it never mixes with
 * this server's session auth (`authorization`), and is only ever forwarded to Ink Cloud.
 */
export const INK_CLOUD_TOKEN_HEADER = "x-ink-cloud-token";

const DEFAULT_INK_CLOUD_API_URL = "https://inkbuild.com";
const DEFAULT_API_PATH = "/api/v1";
const DEFAULT_STATUS_TIMEOUT_MS = 8_000;
const MAX_TOKEN_CHARS = 8192;
/** The largest release's files as JSON (publishedFiles.ts), and room for what describes it. */
const MAX_ANSWER_BYTES = 13 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const OPT_OUT_VALUES = new Set(["", "off", "false", "0", "none", "disabled"]);
const STRIP_LEAF_SUFFIXES = [
  "/electronics/run",
  "/electronics/status",
  "/ink/run",
  "/ink/status",
  "/capabilities",
  "/shares",
] as const;

export interface InkCloudConfig {
  /** Normalized `/api/v1` base URL without trailing slash. */
  readonly baseUrl: string;
  readonly capabilitiesUrl: string;
}

export type InkCloudAuthSource = "token" | "api-key" | "none";

export interface InkCloudAuth {
  readonly token: string | null;
  readonly source: InkCloudAuthSource;
}

export interface InkCloudBalance {
  /** Unspent credit includes reservations. Older services only report this total. */
  readonly remainingMicros: number | null;
  readonly availableMicros: number | null;
  readonly heldMicros: number | null;
  readonly weeklyLimitMicros: number | null;
  readonly remainingPercent: number | null;
  readonly summary: string | null;
  readonly resetsAt: string | null;
  readonly plan: string | null;
}

export type InkCloudStatusKind =
  | "ready"
  | "signed-out"
  | "unauthorized"
  | "unreachable"
  | "not-configured"
  | "error";

export interface InkCloudStatusResult {
  readonly configured: boolean;
  readonly authenticated: boolean;
  readonly authSource: InkCloudAuthSource;
  readonly reachable: boolean;
  readonly endpoint: string | null;
  readonly status: InkCloudStatusKind;
  readonly commands: readonly string[];
  readonly electronicsAvailable: boolean;
  readonly balance: InkCloudBalance | null;
  readonly latencyMs: number | null;
  readonly error: string | null;
}

function normalizeBearerSecret(raw: string | undefined): string | null {
  const cleaned = raw?.trim().replace(/^Bearer\s+/iu, "") ?? "";
  // A bearer token or API key is one printable ASCII word; anything else is not forwarded.
  return cleaned.length > 0 && cleaned.length <= MAX_TOKEN_CHARS && /^[\x21-\x7e]+$/u.test(cleaned)
    ? cleaned
    : null;
}

function readInkCloudApiKey(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  return normalizeBearerSecret(env[INK_CLOUD_API_KEY_ENV]);
}

/** Even an empty or incomplete operator setting rules out personal cloud access. */
export function hasManagedProjectSync(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  return (
    env.INK_PROJECT_SYNC_GRANT_FILE !== undefined || env.INK_PROJECT_SYNC_API_URL !== undefined
  );
}

/** Per-request WorkOS token first; falls back to headless host `INK_CLOUD_API_KEY`. */
export function resolveInkCloudAuth(
  request?: { readonly headers: Readonly<Record<string, string | undefined>> },
  env: Readonly<Record<string, string | undefined>> = process.env,
): InkCloudAuth {
  if (request) {
    const headerToken = normalizeBearerSecret(request.headers[INK_CLOUD_TOKEN_HEADER]);
    if (headerToken !== null) return { token: headerToken, source: "token" };
  }
  const apiKey = readInkCloudApiKey(env);
  if (apiKey !== null) return { token: apiKey, source: "api-key" };
  return { token: null, source: "none" };
}

/**
 * Resolves the Ink Cloud API base URL. Defaults to `https://inkbuild.com/api/v1` when WorkOS account
 * sign-in or `INK_CLOUD_API_KEY` is present and `INK_CLOUD_API_URL` is unset. Returns null when
 * disabled or unsafe for a bearer credential.
 */
export function resolveInkCloudConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: { readonly inkAccountConfigured?: boolean } = {},
): InkCloudConfig | null {
  const set = env[INK_CLOUD_API_URL_ENV];
  const raw =
    set === undefined
      ? (options.inkAccountConfigured ?? hasInkAccountConfig(env)) ||
        readInkCloudApiKey(env) !== null
        ? DEFAULT_INK_CLOUD_API_URL
        : ""
      : set.trim();
  if (OPT_OUT_VALUES.has(raw.toLowerCase())) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const secure =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname));
  if (!secure || url.username || url.password || url.search || url.hash) return null;

  let basePath = url.pathname.replace(/\/+$/u, "");
  for (const suffix of STRIP_LEAF_SUFFIXES) {
    if (basePath.endsWith(suffix)) {
      basePath = basePath.slice(0, -suffix.length);
      break;
    }
  }
  url.pathname = basePath || DEFAULT_API_PATH;
  const baseUrl = url.toString().replace(/\/+$/u, "");
  return {
    baseUrl,
    capabilitiesUrl: `${baseUrl}/capabilities`,
  };
}

/** A web address Ink Cloud answered with, safe to show and open: HTTPS (or loopback), no credentials. */
export function isSafeCloudUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = new URL(raw);
    const secure =
      parsed.protocol === "https:" ||
      (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname));
    return secure && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/**
 * An answer's text, read no further than any valid one goes; null past that. Ink Cloud is trusted
 * with a design, not with this computer's memory.
 */
async function readAnswer(response: Response): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > MAX_ANSWER_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export const redactToken = ({ token }: InkCloudAuth, message: string) =>
  token ? message.replaceAll(token, "[REDACTED]") : message;

export interface CloudFailure {
  readonly ok: false;
  readonly status: number;
  readonly code: string;
  readonly error: string;
}

export interface CloudReply {
  readonly ok: true;
  readonly response: Response;
  readonly reply: Record<string, unknown> | null;
  readonly serverError: string | null;
}

/**
 * One Ink Cloud request, with the caller's credential when there is one. Answers the reply, or the
 * failure to report when it was cancelled, could not reach Ink Cloud, or was refused for the
 * credential. Never echoes the token.
 */
export async function callInkCloud(input: {
  readonly url: string;
  readonly method: "GET" | "POST" | "DELETE";
  readonly body?: string;
  readonly prefer?: string;
  readonly auth: InkCloudAuth;
  readonly fetchImpl: typeof globalThis.fetch;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly messages: {
    readonly cancelled: string;
    readonly timedOut: string;
    readonly expired: string;
  };
}): Promise<CloudFailure | CloudReply> {
  const { auth, signal, messages } = input;
  const timeout = AbortSignal.timeout(input.timeoutMs);
  const lost = (cause: unknown): CloudFailure =>
    signal.aborted
      ? { ok: false, status: 499, code: "aborted", error: messages.cancelled }
      : {
          ok: false,
          status: 502,
          code: "unreachable",
          error: timeout.aborted
            ? messages.timedOut
            : redactToken(auth, `Could not reach Ink Cloud: ${formatInkError(cause)}`),
        };
  let response: Response;
  let text: string | null;
  try {
    response = await input.fetchImpl(input.url, {
      method: input.method,
      headers: {
        ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}),
        ...(input.prefer ? { prefer: input.prefer } : {}),
        ...(input.body !== undefined ? { "content-type": "application/json" } : {}),
        accept: "application/json",
      },
      ...(input.body !== undefined ? { body: input.body } : {}),
      // Another host would be sent the design.
      redirect: "error",
      signal: AbortSignal.any([signal, timeout]),
    });
    text = await readAnswer(response);
  } catch (cause) {
    return lost(cause);
  }
  if (text === null)
    return {
      ok: false,
      status: 502,
      code: "invalid-response",
      error: "Ink Cloud sent more than any release holds.",
    };
  const parsed = parseJson(text);
  const reply = isRecord(parsed) ? parsed : null;
  // A 403 that names its reason (not invited, say) is about the request, not the sign-in.
  if (response.status === 401 || (response.status === 403 && typeof reply?.code !== "string")) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      error:
        auth.source === "api-key"
          ? `Ink Cloud rejected $${INK_CLOUD_API_KEY_ENV} (${response.status}).`
          : messages.expired,
    };
  }
  const serverError =
    typeof reply?.error === "string" && reply.error.trim()
      ? redactToken(auth, reply.error.trim())
      : null;
  return { ok: true, response, reply, serverError };
}

const asNonEmptyString = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const creditMicros = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** `credits` of `GET /api/v1/capabilities`, in millionths of a dollar. */
function parseCredits(credits: unknown, plan: unknown): InkCloudBalance | null {
  if (!isRecord(credits)) return null;
  const remainingMicros = creditMicros(credits.balance);
  const availableMicros = creditMicros(credits.available);
  const heldMicros = creditMicros(credits.held);
  const weeklyLimitMicros = creditMicros(credits.weeklyLimit);
  const resetsAt = asNonEmptyString(credits.resetsAt);
  if (
    [remainingMicros, availableMicros, heldMicros, weeklyLimitMicros, resetsAt].every(
      (v) => v === null,
    )
  )
    return null;
  const remainingPercent =
    remainingMicros !== null && weeklyLimitMicros !== null && weeklyLimitMicros > 0
      ? (100 * remainingMicros) / weeklyLimitMicros
      : null;
  return {
    remainingMicros,
    availableMicros,
    heldMicros,
    weeklyLimitMicros,
    remainingPercent,
    summary: null,
    resetsAt,
    plan: asNonEmptyString(plan),
  };
}

/** A section's command names, as the server filtered them for this caller. */
function parseCommandList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) =>
    typeof entry === "string" && entry.trim() ? [entry.trim().toLowerCase()] : [],
  );
}

/**
 * Platform's capabilities reply: `ink` (the kernel's commands) and `electronics` (the worker's) each
 * say whether they are available, apart; a section's commands count only when it is.
 */
function parseCapabilities(
  payload: unknown,
): Pick<InkCloudStatusResult, "commands" | "electronicsAvailable" | "balance"> | null {
  if (!isRecord(payload) || !isRecord(payload.ink) || !isRecord(payload.electronics)) return null;
  const inkAvailable = payload.ink.available === true;
  const electronicsAvailable = payload.electronics.available === true;
  const commands = new Set([
    ...(inkAvailable ? parseCommandList(payload.ink.commands) : []),
    ...(electronicsAvailable ? parseCommandList(payload.electronics.commands) : []),
  ]);
  return {
    commands: [...commands],
    electronicsAvailable,
    balance: parseCredits(payload.credits, payload.plan),
  };
}

/** Probes Ink Cloud live (`GET /api/v1/capabilities`). Never throws and never echoes credentials. */
export async function fetchInkCloudStatus(input: {
  readonly config: InkCloudConfig | null;
  readonly auth: InkCloudAuth;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<InkCloudStatusResult> {
  const { config, auth } = input;
  const result = (
    status: InkCloudStatusKind,
    fields: Partial<InkCloudStatusResult> = {},
  ): InkCloudStatusResult => ({
    configured: true,
    authenticated: true,
    authSource: auth.source,
    reachable: true,
    endpoint: config?.baseUrl ?? null,
    status,
    commands: [],
    electronicsAvailable: false,
    balance: null,
    latencyMs: null,
    error: null,
    ...fields,
  });
  if (!config) {
    return result("not-configured", {
      configured: false,
      authenticated: auth.token !== null,
      reachable: false,
    });
  }
  if (!auth.token) {
    return result("signed-out", { authenticated: false, authSource: "none", reachable: false });
  }

  const token = auth.token;
  const safe = (message: string) => message.replaceAll(token, "[REDACTED]");
  const timeoutMs = input.timeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const fetchImpl = input.fetch ?? globalThis.fetch;
  const headers = {
    authorization: `Bearer ${token}`,
    accept: "application/json",
  };
  const startedAt = Date.now();

  let response: Response;
  try {
    response = await fetchImpl(config.capabilitiesUrl, {
      method: "GET",
      headers,
      signal,
      redirect: "error",
    });
  } catch (cause) {
    return result("unreachable", {
      reachable: false,
      latencyMs: Date.now() - startedAt,
      error: timeout.aborted
        ? `Timed out reaching Ink Cloud after ${Math.round(timeoutMs / 1000)}s.`
        : safe(`Could not reach Ink Cloud: ${String(cause)}`),
    });
  }

  const latencyMs = Date.now() - startedAt;

  if (response.status === 401 || response.status === 403) {
    return result("unauthorized", {
      authenticated: false,
      latencyMs,
      error:
        auth.source === "api-key"
          ? `Ink Cloud rejected $${INK_CLOUD_API_KEY_ENV} (${response.status}).`
          : "Ink Cloud rejected the sign-in. Sign in to your Ink account again.",
    });
  }

  const text = await readAnswer(response).catch(() => null);
  if (!response.ok) {
    return result("error", {
      latencyMs,
      error: safe(`Ink Cloud returned HTTP ${response.status}.`),
    });
  }

  const capabilities = parseCapabilities(parseJson(text ?? ""));
  if (!capabilities) {
    return result("error", { latencyMs, error: "Ink Cloud answered without its capabilities." });
  }
  return result("ready", { ...capabilities, latencyMs });
}
