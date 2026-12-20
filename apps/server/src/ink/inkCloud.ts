// oxlint-disable effecttsgo/global-date -- Measures live Ink Cloud probe latency outside Effect.
/**
 * Ink Cloud account status and credential resolution. Accepts either a per-request WorkOS access token (`x-ink-cloud-token`) or a
 * headless host API key (`INK_CLOUD_API_KEY`), never mixing either with server session auth.
 */
import { hasInkAccountConfig } from "../cloud/publicConfig.ts";
import { isRecord } from "./inkUtil.ts";

const INK_CLOUD_API_URL_ENV = "INK_CLOUD_API_URL";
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
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const OPT_OUT_VALUES = new Set(["", "off", "false", "0", "none", "disabled"]);
const STRIP_LEAF_SUFFIXES = [
  "/electronics/run",
  "/electronics/status",
  "/ink/run",
  "/ink/status",
  "/capabilities",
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

function readInkCloudToken(request: {
  readonly headers: Readonly<Record<string, string | undefined>>;
}): string | null {
  return normalizeBearerSecret(request.headers[INK_CLOUD_TOKEN_HEADER]);
}

function readInkCloudApiKey(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  return normalizeBearerSecret(env[INK_CLOUD_API_KEY_ENV]);
}

function hasInkCloudApiKey(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return readInkCloudApiKey(env) !== null;
}

/** Per-request WorkOS token first; falls back to headless host `INK_CLOUD_API_KEY`. */
export function resolveInkCloudAuth(
  request?: { readonly headers: Readonly<Record<string, string | undefined>> },
  env: Readonly<Record<string, string | undefined>> = process.env,
): InkCloudAuth {
  if (request) {
    const headerToken = readInkCloudToken(request);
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
      ? (options.inkAccountConfigured ?? hasInkAccountConfig(env)) || hasInkCloudApiKey(env)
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
  if (!config) {
    return {
      configured: false,
      authenticated: auth.token !== null,
      authSource: auth.source,
      reachable: false,
      endpoint: null,
      status: "not-configured",
      commands: [],
      electronicsAvailable: false,
      balance: null,
      latencyMs: null,
      error: null,
    };
  }
  if (!auth.token) {
    return {
      configured: true,
      authenticated: false,
      authSource: "none",
      reachable: false,
      endpoint: config.baseUrl,
      status: "signed-out",
      commands: [],
      electronicsAvailable: false,
      balance: null,
      latencyMs: null,
      error: null,
    };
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
    response = await fetchImpl(config.capabilitiesUrl, { method: "GET", headers, signal });
  } catch (cause) {
    const latencyMs = Date.now() - startedAt;
    return {
      configured: true,
      authenticated: true,
      authSource: auth.source,
      reachable: false,
      endpoint: config.baseUrl,
      status: "unreachable",
      commands: [],
      electronicsAvailable: false,
      balance: null,
      latencyMs,
      error: timeout.aborted
        ? `Timed out reaching Ink Cloud after ${Math.round(timeoutMs / 1000)}s.`
        : safe(`Could not reach Ink Cloud: ${String(cause)}`),
    };
  }

  const latencyMs = Date.now() - startedAt;

  if (response.status === 401 || response.status === 403) {
    return {
      configured: true,
      authenticated: false,
      authSource: auth.source,
      reachable: true,
      endpoint: config.baseUrl,
      status: "unauthorized",
      commands: [],
      electronicsAvailable: false,
      balance: null,
      latencyMs,
      error:
        auth.source === "api-key"
          ? `Ink Cloud rejected $${INK_CLOUD_API_KEY_ENV} (${response.status}).`
          : "Ink Cloud rejected the sign-in. Sign in to your Ink account again.",
    };
  }

  const text = await response.text().catch(() => "");
  if (!response.ok) {
    return {
      configured: true,
      authenticated: true,
      authSource: auth.source,
      reachable: true,
      endpoint: config.baseUrl,
      status: "error",
      commands: [],
      electronicsAvailable: false,
      balance: null,
      latencyMs,
      error: safe(`Ink Cloud returned HTTP ${response.status}.`),
    };
  }

  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Decoded below as an unrecognised reply.
  }
  const capabilities = parseCapabilities(parsed);
  if (!capabilities) {
    return {
      configured: true,
      authenticated: true,
      authSource: auth.source,
      reachable: true,
      endpoint: config.baseUrl,
      status: "error",
      commands: [],
      electronicsAvailable: false,
      balance: null,
      latencyMs,
      error: "Ink Cloud answered without its capabilities.",
    };
  }

  return {
    configured: true,
    authenticated: true,
    authSource: auth.source,
    reachable: true,
    endpoint: config.baseUrl,
    status: "ready",
    ...capabilities,
    latencyMs,
    error: null,
  };
}
