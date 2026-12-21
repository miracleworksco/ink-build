// oxlint-disable effecttsgo/node-builtin-import -- Exports share bundles in a temporary directory and uploads them to Ink Cloud.
/**
 * One-click interactive 3D share link creation and removal:
 * exports the active project-scoped `.ink` model via the bundled `ink` CLI (`ink share` +
 * `ink render`) into a cleaned temporary directory and uploads the bundle to Ink Cloud
 * (`POST ${cloudBaseUrl}/shares`) forwarding the caller's `x-ink-cloud-token`.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { INK_CLOUD_API_KEY_ENV, type InkCloudAuth, type InkCloudConfig } from "../inkCloud.ts";
import {
  formatInkError,
  isFile,
  isPathInsideDir,
  isRecord,
  parseJsonEnvelope,
  runInkCli,
  type RunCli,
} from "../inkUtil.ts";
import {
  decodeSingleSegment,
  jsonError,
  NO_STORE,
  procurementContext,
  authorizeSession,
  resolveRequestCloud,
  writeScope,
  type EngineHandle,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";

const SHARE_CLI_TIMEOUT_MS = 120_000;
const RENDER_CLI_TIMEOUT_MS = 90_000;
const UPLOAD_TIMEOUT_MS = 120_000;
const DELETE_TIMEOUT_MS = 30_000;
const PREVIEW_SIZE_PX = 1200;
const MAX_INKB_BYTES = 16 << 20;
const MAX_META_BYTES = 1 << 20;
const MAX_PREVIEW_BYTES = 8 << 20;
const MAX_TOTAL_UPLOAD_BYTES = 20 << 20;
const MAX_TITLE_CODEPOINTS = 120;
const SHARE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/u;
const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const INKB_MAGIC = Uint8Array.from([0x49, 0x4e, 0x4b, 0x42]); // "INKB"
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Overrides for testing the share creation/deletion routes without spawning real binaries or hitting the network. */
export interface InkShareHttpOptions {
  readonly runCli?: RunCli;
  readonly fetch?: typeof globalThis.fetch;
  readonly resolveCloud?: () => InkCloudConfig | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export type InkShareHandlers = ReturnType<typeof makeShareHandlers>;

function hasMagic(bytes: Uint8Array, expected: Uint8Array): boolean {
  if (bytes.byteLength < expected.byteLength) return false;
  for (let i = 0; i < expected.byteLength; i++) {
    if (bytes[i] !== expected[i]) return false;
  }
  return true;
}

function isSafeShareUrl(raw: unknown): raw is string {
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

/** Truncates by Unicode codepoints so multi-unit emoji are never split. */
function cleanTitle(raw: unknown, fallback: string): string {
  const candidate = typeof raw === "string" ? raw : fallback;
  const printable = candidate.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
  if (!printable) return "design";
  const chars = Array.from(printable);
  if (chars.length <= MAX_TITLE_CODEPOINTS) return printable;
  return chars.slice(0, MAX_TITLE_CODEPOINTS).join("").trim() || "design";
}

function extractCliError(stdout: string, stderr: string): string | null {
  const envelope = parseJsonEnvelope(stdout) ?? parseJsonEnvelope(stderr);
  if (envelope && typeof envelope.error === "string" && envelope.error.trim()) {
    return envelope.error.trim();
  }
  const line = stderr
    .split(/\r?\n/u)
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  return line || null;
}

function relativeModelFile(projectRoot: string | null, fileAbs: string): string | undefined {
  if (!projectRoot) return NodePath.basename(fileAbs);
  const rel = NodePath.relative(projectRoot, fileAbs).replaceAll("\\", "/");
  if (!rel || rel.startsWith("..") || NodePath.isAbsolute(rel)) return undefined;
  return rel;
}

type CloudFailure = {
  readonly ok: false;
  readonly status: number;
  readonly code: string;
  readonly error: string;
};

/**
 * One authorized Ink Cloud request. Answers the reply, or the failure to report when it was
 * cancelled, could not reach Ink Cloud, or was refused for the credential. Never echoes the token.
 */
async function callInkCloud(input: {
  readonly url: string;
  readonly method: "POST" | "DELETE";
  readonly body?: string;
  readonly token: string;
  readonly authSource: InkCloudAuth["source"];
  readonly fetchImpl: typeof globalThis.fetch;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly messages: {
    readonly cancelled: string;
    readonly timedOut: string;
    readonly expired: string;
  };
}): Promise<
  | CloudFailure
  | {
      readonly ok: true;
      readonly response: Response;
      readonly reply: Record<string, unknown> | null;
      readonly serverError: string | null;
    }
> {
  const { token, signal, messages } = input;
  const redact = (message: string) => message.replaceAll(token, "[REDACTED]");
  const timeout = AbortSignal.timeout(input.timeoutMs);
  let response: Response;
  try {
    response = await input.fetchImpl(input.url, {
      method: input.method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(input.body !== undefined ? { "content-type": "application/json" } : {}),
        accept: "application/json",
      },
      ...(input.body !== undefined ? { body: input.body } : {}),
      signal: AbortSignal.any([signal, timeout]),
    });
  } catch (cause) {
    if (signal.aborted) {
      return { ok: false, status: 499, code: "aborted", error: messages.cancelled };
    }
    return {
      ok: false,
      status: 502,
      code: "unreachable",
      error: timeout.aborted
        ? messages.timedOut
        : redact(`Could not reach Ink Cloud: ${formatInkError(cause)}`),
    };
  }
  const parsed: unknown = await response.json().catch(() => null);
  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      error:
        input.authSource === "api-key"
          ? `Ink Cloud rejected $${INK_CLOUD_API_KEY_ENV} (${response.status}).`
          : messages.expired,
    };
  }
  const reply = isRecord(parsed) ? parsed : null;
  const serverError =
    typeof reply?.error === "string" && reply.error.trim() ? redact(reply.error.trim()) : null;
  return { ok: true, response, reply, serverError };
}

type ShareUploadOutcome =
  | {
      readonly ok: true;
      readonly data: {
        readonly id: string;
        readonly url: string;
        readonly viewerUrl: string;
        readonly previewUrl: string | null;
        readonly title: string;
      };
    }
  | CloudFailure;

async function exportAndUploadShare(input: {
  readonly inkCli: string;
  readonly fileAbs: string;
  readonly cwd: string;
  readonly title: string;
  readonly relFile: string | undefined;
  readonly cloud: InkCloudConfig;
  readonly token: string;
  readonly authSource: InkCloudAuth["source"];
  readonly runCli: RunCli;
  readonly fetchImpl: typeof globalThis.fetch;
  readonly signal: AbortSignal;
}): Promise<ShareUploadOutcome> {
  const {
    inkCli,
    fileAbs,
    cwd,
    title,
    relFile,
    cloud,
    token,
    authSource,
    runCli,
    fetchImpl,
    signal,
  } = input;
  const redact = (message: string) => message.replaceAll(token, "[REDACTED]");
  let tempDir: string | null = null;
  try {
    tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ink-share-"));
    const inkbPath = NodePath.join(tempDir, "share.inkb");
    const metaPath = NodePath.join(tempDir, "share.json");
    const previewPath = NodePath.join(tempDir, "preview.png");

    const [shareRun, renderRun] = await Promise.all([
      runCli(inkCli, ["share", fileAbs, "--out", inkbPath, "--meta", metaPath, "--compact"], {
        cwd,
        timeoutMs: SHARE_CLI_TIMEOUT_MS,
        signal,
      }),
      runCli(
        inkCli,
        [
          "render",
          fileAbs,
          "--out",
          previewPath,
          "--view",
          "iso",
          "--clean",
          "--size",
          String(PREVIEW_SIZE_PX),
          "--compact",
        ],
        { cwd, timeoutMs: RENDER_CLI_TIMEOUT_MS, signal },
      ),
    ]);

    if (signal.aborted) {
      return {
        ok: false,
        status: 499,
        code: "aborted",
        error: "Share creation was cancelled.",
      };
    }

    if (shareRun.timedOut) {
      return {
        ok: false,
        status: 504,
        code: "share-timeout",
        error: "Building the 3D share bundle timed out. Simplify the model and try again.",
      };
    }
    if (shareRun.code !== 0 || !isFile(inkbPath)) {
      const detail = extractCliError(shareRun.stdout, shareRun.stderr);
      return {
        ok: false,
        status: 422,
        code: "share-export-failed",
        error: detail
          ? `Could not build 3D share bundle: ${detail}`
          : "Could not build 3D share bundle for this model.",
      };
    }

    const inkbBytes = new Uint8Array(NodeFS.readFileSync(inkbPath));
    if (inkbBytes.byteLength < 8 || !hasMagic(inkbBytes, INKB_MAGIC)) {
      return {
        ok: false,
        status: 500,
        code: "invalid-bundle",
        error: "The ink CLI produced an invalid 3D share bundle.",
      };
    }
    if (inkbBytes.byteLength > MAX_INKB_BYTES) {
      return {
        ok: false,
        status: 413,
        code: "bundle-too-large",
        error: "This 3D share bundle exceeds the 16 MB upload limit.",
      };
    }

    let meta: Record<string, unknown> | undefined;
    let metaBytes = 0;
    if (isFile(metaPath)) {
      const rawMeta = NodeFS.readFileSync(metaPath, "utf8");
      const rawMetaBytes = Buffer.byteLength(rawMeta, "utf8");
      if (rawMetaBytes <= MAX_META_BYTES) {
        try {
          const parsed: unknown = JSON.parse(rawMeta);
          if (isRecord(parsed)) {
            const serializedBytes = Buffer.byteLength(JSON.stringify(parsed), "utf8");
            if (
              serializedBytes <= MAX_META_BYTES &&
              inkbBytes.byteLength + serializedBytes <= MAX_TOTAL_UPLOAD_BYTES
            ) {
              meta = parsed;
              metaBytes = serializedBytes;
            }
          }
        } catch {
          // Optional metadata; skip if malformed.
        }
      }
    }

    // Gracefully drop the optional preview if adding it would push the payload past the 20 MB total limit.
    let previewPngBase64: string | undefined;
    if (renderRun.code === 0 && !renderRun.timedOut && isFile(previewPath)) {
      const pngBytes = new Uint8Array(NodeFS.readFileSync(previewPath));
      if (
        pngBytes.byteLength >= 24 &&
        pngBytes.byteLength <= MAX_PREVIEW_BYTES &&
        inkbBytes.byteLength + metaBytes + pngBytes.byteLength <= MAX_TOTAL_UPLOAD_BYTES &&
        hasMagic(pngBytes, PNG_SIGNATURE)
      ) {
        previewPngBase64 = Buffer.from(pngBytes).toString("base64");
      }
    }

    const uploadUrl = `${cloud.baseUrl}/shares`;
    const payload = {
      title,
      ...(relFile ? { file: relFile } : {}),
      inkbBase64: Buffer.from(inkbBytes).toString("base64"),
      ...(meta ? { meta } : {}),
      ...(previewPngBase64 ? { previewPngBase64 } : {}),
    };

    const call = await callInkCloud({
      url: uploadUrl,
      method: "POST",
      body: JSON.stringify(payload),
      token,
      authSource,
      fetchImpl,
      signal,
      timeoutMs: UPLOAD_TIMEOUT_MS,
      messages: {
        cancelled: "Share upload was cancelled.",
        timedOut: "Timed out uploading to Ink Cloud. Check your connection and try again.",
        expired: "Your Ink Account sign-in expired. Sign in again to share.",
      },
    });
    if (!call.ok) return call;
    const { response, reply: replyRecord, serverError } = call;
    const serverCode =
      typeof replyRecord?.code === "string" && replyRecord.code.trim()
        ? replyRecord.code.trim()
        : null;

    if (response.status === 413) {
      return {
        ok: false,
        status: 413,
        code: serverCode ?? "too-large",
        error: serverError ?? "This 3D model is too large to upload.",
      };
    }
    if (response.status === 429) {
      return {
        ok: false,
        status: 429,
        code: "rate-limited",
        error: serverError ?? "Too many share uploads. Try again shortly.",
      };
    }
    if (response.status === 503) {
      return {
        ok: false,
        status: 503,
        code: "busy",
        error: serverError ?? "Ink Cloud is busy right now. Try again shortly.",
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        status: 502,
        code: "upload-failed",
        error: serverError ?? `Ink Cloud returned HTTP ${response.status}.`,
      };
    }

    const id = typeof replyRecord?.id === "string" ? replyRecord.id.trim() : "";
    const url = replyRecord?.url;
    if (!id || !isSafeShareUrl(url)) {
      return {
        ok: false,
        status: 502,
        code: "invalid-response",
        error: "Ink Cloud returned an invalid share link.",
      };
    }

    const viewerUrl = isSafeShareUrl(replyRecord?.viewerUrl) ? replyRecord.viewerUrl : `${url}/`;
    const previewUrl = isSafeShareUrl(replyRecord?.previewUrl) ? replyRecord.previewUrl : null;
    const returnedTitle =
      typeof replyRecord?.title === "string" && replyRecord.title.trim()
        ? replyRecord.title.trim()
        : title;

    return {
      ok: true,
      data: {
        id,
        url,
        viewerUrl,
        previewUrl,
        title: returnedTitle,
      },
    };
  } catch (cause) {
    return {
      ok: false,
      status: 500,
      code: "export-error",
      error: redact(`Could not prepare 3D share bundle: ${formatInkError(cause)}`),
    };
  } finally {
    if (tempDir) {
      await NodeFS.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

type ShareDeleteOutcome =
  | { readonly ok: true; readonly data: { readonly id: string; readonly deleted: true } }
  | CloudFailure;

async function deleteCloudShare(input: {
  readonly id: string;
  readonly cloud: InkCloudConfig;
  readonly token: string;
  readonly authSource: InkCloudAuth["source"];
  readonly fetchImpl: typeof globalThis.fetch;
  readonly signal: AbortSignal;
}): Promise<ShareDeleteOutcome> {
  const { id, cloud, token, authSource, fetchImpl, signal } = input;
  const call = await callInkCloud({
    url: `${cloud.baseUrl}/shares/${encodeURIComponent(id)}`,
    method: "DELETE",
    token,
    authSource,
    fetchImpl,
    signal,
    timeoutMs: DELETE_TIMEOUT_MS,
    messages: {
      cancelled: "Share removal was cancelled.",
      timedOut: "Timed out reaching Ink Cloud. Try again shortly.",
      expired: "Your Ink Account sign-in expired. Sign in again to manage share links.",
    },
  });
  if (!call.ok) return call;
  const { response, serverError } = call;
  if (response.status === 404) {
    return {
      ok: false,
      status: 404,
      code: "not-found",
      error: serverError ?? "Share link not found.",
    };
  }
  if (response.status === 429) {
    return {
      ok: false,
      status: 429,
      code: "rate-limited",
      error: serverError ?? "Too many requests. Try again shortly.",
    };
  }
  if (!response.ok) {
    return {
      ok: false,
      status: 502,
      code: "delete-failed",
      error: serverError ?? `Ink Cloud returned HTTP ${response.status}.`,
    };
  }
  return { ok: true, data: { id, deleted: true } };
}

export function makeShareHandlers(deps: InkHttpDeps, options: InkShareHttpOptions = {}) {
  const { auth } = deps;
  const runCli = options.runCli ?? runInkCli;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const createShare = Effect.fn("ink.http.createShare")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    // Publishing or removing a public link is a change: a read-only session may not.
    const denied = yield* authorizeSession(auth, request, writeScope(request));
    if (denied) return denied;

    const { cloudAuth, cloud } = resolveRequestCloud(request, options);
    if (!cloud) {
      return jsonError(503, "Ink Cloud is not configured on this host.", "not-configured");
    }
    if (!cloudAuth.token) {
      return jsonError(
        401,
        "Sign in to your Ink Account to create a shareable 3D link.",
        "signed-out",
      );
    }

    const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
    if (body !== null && !isRecord(body)) {
      return jsonError(400, "Share request body must be a JSON object.", "invalid-request");
    }

    const ctx = yield* procurementContext(handle, { fresh: true });
    if (!ctx.inkCli) {
      return jsonError(503, "The ink CLI is not available on this host.", "missing-cli");
    }
    if (!ctx.fileAbs || !isFile(ctx.fileAbs)) {
      return jsonError(409, "Open a 3D model before creating a share link.", "no-model");
    }
    if (!/\.ink$/iu.test(ctx.fileAbs)) {
      return jsonError(400, "Only .ink model files can be shared.", "invalid-model");
    }
    if (ctx.project && !isPathInsideDir(ctx.project, ctx.fileAbs)) {
      return jsonError(403, "The active model is outside the current project.", "outside-project");
    }

    const fileAbs = ctx.fileAbs;
    const inkCli = ctx.inkCli;
    const cwd = ctx.project ?? NodePath.dirname(fileAbs);
    const fallbackTitle = NodePath.basename(fileAbs, NodePath.extname(fileAbs)) || "design";
    const title = cleanTitle(isRecord(body) ? body.title : undefined, fallbackTitle);
    const relFile = relativeModelFile(ctx.project, fileAbs);

    const outcome = yield* Effect.promise((signal) =>
      exportAndUploadShare({
        inkCli,
        fileAbs,
        cwd,
        title,
        relFile,
        cloud,
        token: cloudAuth.token!,
        authSource: cloudAuth.source,
        runCli,
        fetchImpl,
        signal,
      }),
    );

    if (!outcome.ok) {
      return jsonError(outcome.status, outcome.error, outcome.code);
    }
    return HttpServerResponse.jsonUnsafe(outcome.data, { status: 201, headers: NO_STORE });
  });

  const deleteShare = Effect.fn("ink.http.deleteShare")(function* (request: Request, id: string) {
    const denied = yield* authorizeSession(auth, request, writeScope(request));
    if (denied) return denied;
    if (!SHARE_ID_RE.test(id)) {
      return jsonError(400, "Invalid share id.", "invalid-id");
    }
    const { cloudAuth, cloud } = resolveRequestCloud(request, options);
    if (!cloud) {
      return jsonError(503, "Ink Cloud is not configured on this host.", "not-configured");
    }
    if (!cloudAuth.token) {
      return jsonError(401, "Sign in to your Ink Account to remove a share link.", "signed-out");
    }
    const outcome = yield* Effect.promise((signal) =>
      deleteCloudShare({
        id,
        cloud,
        token: cloudAuth.token!,
        authSource: cloudAuth.source,
        fetchImpl,
        signal,
      }),
    );
    if (!outcome.ok) {
      return jsonError(outcome.status, outcome.error, outcome.code);
    }
    return HttpServerResponse.jsonUnsafe(outcome.data, { status: 200, headers: NO_STORE });
  });

  return { createShare, deleteShare };
}

function shareIdFromPath(url: string): string {
  const pathname = url.split("?", 1)[0] ?? "";
  const prefix = "/api/ink/share/";
  if (!pathname.startsWith(prefix)) return "";
  return decodeSingleSegment(pathname.slice(prefix.length));
}

export function makeShareRoutes(deps: InkHttpDeps, handlers: InkShareHandlers) {
  return HttpRouter.addAll([
    HttpRouter.route("POST", "/api/ink/share", (request) =>
      handlers.createShare(deps.engine, request),
    ),
    HttpRouter.route("DELETE", "/api/ink/share/:id", (request) =>
      handlers.deleteShare(request, shareIdFromPath(request.url)),
    ),
  ]);
}
