/** Auth, proxying, payload signing and engine-context helpers shared by every Ink HTTP route module. */
import {
  AuthOrchestrationOperateScope,
  sessionGrantsScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import type * as AssetSigner from "../../assets/AssetSigner.ts";
import type * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import type * as ServerConfig from "../../config.ts";
import type * as ExternalLauncher from "../../process/externalLauncher.ts";
import type * as ProcessRunner from "../../processRunner.ts";
import {
  signInkRelativeAssetUrl,
  verifyInkAssetSignature,
  type InkAssetScope,
} from "../assetSigning.ts";
import { resolveBenchPath } from "../benchStore.ts";
import type { ExportBridge } from "../export.ts";
import type * as InkEngineService from "../InkEngineService.ts";
import { resolveInkCloudAuth, resolveInkCloudConfig, type InkCloudConfig } from "../inkCloud.ts";
import { inkSourceIdentity, isRecord, type RunCli } from "../inkUtil.ts";
import type { InkCloudHttpOptions } from "./cloudRoutes.ts";
import type { InkShareHttpOptions } from "./shareRoutes.ts";
import type { JointsLoader } from "../joints.ts";
import { readOverlayScene, type OverlayBridge, type OverlayContext } from "../overlays.ts";
import {
  readEngineModel,
  type BridgeAnswer,
  type ProcurementBridge,
  type ProcurementContext,
} from "../procurement.ts";
import type { RequirementsBridge } from "../requirements.ts";
import { siblingInkCli } from "../toolbelt.ts";
import type { ModelThumbnails } from "../modelThumbnail.ts";

export type EngineHandle = InkEngineService.InkProjectEngineHandle;
export type Request = HttpServerRequest.HttpServerRequest;

export interface InkHttpOptions {
  /** Optional override for resolving `/api/ink/p/:projectId/...` into a canonical workspace root (used by tests). */
  readonly resolveProjectRoot?: (projectId: string) => Effect.Effect<string | null>;
  /** Optional `ink check` runner for `/joints` (used by tests). */
  readonly runJointsCheck?: RunCli;
  /** Optional CLI runner for Home thumbnails (used by tests). */
  readonly runThumbnailCli?: RunCli;
  /** Optional home directory override for managed-project and example discovery (used by tests). */
  readonly homeDir?: string;
  /** Automatically pre-warms Home thumbnails in the background right after layer boot. */
  readonly startupPrewarm?: boolean;
  /** Optional interactive render concurrency cap for model thumbnails (used by tests). */
  readonly thumbnailMaxConcurrent?: number;
  /** Optional background prewarm concurrency cap for model thumbnails (used by tests). */
  readonly thumbnailPrewarmMaxConcurrent?: number;
  readonly cloud?: InkCloudHttpOptions;
  readonly share?: InkShareHttpOptions;
  readonly publish?: InkCloudRequestOptions;
}

/** Everything the route modules need, resolved once when the HTTP layer is built. */
export interface InkHttpDeps {
  readonly auth: EnvironmentAuth.EnvironmentAuth["Service"];
  readonly engine: InkEngineService.InkEngineServiceShape;
  readonly signer: Option.Option<AssetSigner.AssetSigner["Service"]>;
  readonly externalLauncher: Option.Option<ExternalLauncher.ExternalLauncher["Service"]>;
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly homeDir: string;
  readonly procurement: ProcurementBridge;
  readonly exporter: ExportBridge;
  readonly overlayBridge: OverlayBridge;
  readonly requirements: RequirementsBridge;
  readonly thumbnails: ModelThumbnails;
  readonly joints: JointsLoader;
  /** Runs git for new and copied projects; it ends a timed-out git's whole process group. */
  readonly processRunner: ProcessRunner.ProcessRunner["Service"];
  readonly resolveProjectRoot: (projectId: string) => Effect.Effect<string | null>;
}

export const OVERLAY_PATH_PREFIX = "/api/ink/overlay/";
export const SNAPSHOT_BUNDLE_PREFIX = "/api/ink/snapshot-bundle/";

export const NO_STORE = { "cache-control": "no-store" } as const;

/** The query string of a request URL as `URLSearchParams`. */
export const queryParams = (request: Request) =>
  new URLSearchParams(request.url.split("?", 2)[1] ?? "");

/** Whether the request's `If-None-Match` already names `etag` (or `*`). */
export const etagMatches = (request: Request, etag: string) =>
  (request.headers["if-none-match"] ?? "").split(",").some((tag) => {
    const trimmed = tag.trim().replace(/^W\//, "");
    return trimmed === etag || trimmed === "*";
  });

export const unauthorized = () => HttpServerResponse.empty({ status: 401 });

/** A POST's JSON body; null for other methods or an unreadable body. */
export const readPostJson = (request: Request): Effect.Effect<unknown> =>
  request.method === "POST"
    ? request.json.pipe(Effect.orElseSucceed(() => null))
    : Effect.succeed(null);

/** Overrides for testing routes that call Ink Cloud without the network or this process's settings. */
export interface InkCloudRequestOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly resolveCloud?: () => InkCloudConfig | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** The caller's Ink Cloud credential and config; a per-request sign-in implies an Ink account. */
export function resolveRequestCloud(request: Request, options: InkCloudRequestOptions) {
  const cloudAuth = resolveInkCloudAuth(request, options.env);
  const cloud = options.resolveCloud
    ? options.resolveCloud()
    : resolveInkCloudConfig(
        options.env,
        cloudAuth.source === "token" ? { inkAccountConfigured: true } : undefined,
      );
  return { cloudAuth, cloud };
}

/**
 * The permission a request needs beyond a session: none for a read, `scope` (by default
 * `orchestration:operate`, as the agent RPCs require) for anything that changes, spends or
 * publishes something.
 */
export const writeScope = (
  request: Request,
  scope: AuthEnvironmentScope = AuthOrchestrationOperateScope,
): AuthEnvironmentScope | null =>
  request.method === "GET" || request.method === "HEAD" ? null : scope;

/**
 * Null once the request's session holds `scope` (any session when null); otherwise the answer to
 * send instead: 401 without a session, 403 when the session (a read-only agent, say) lacks it.
 */
export const authorizeSession = Effect.fn("ink.http.authorizeSession")(function* (
  auth: EnvironmentAuth.EnvironmentAuth["Service"],
  request: Request,
  scope: AuthEnvironmentScope | null,
) {
  const session = yield* auth
    .getSessionState(request)
    .pipe(Effect.orElseSucceed(() => ({ authenticated: false as const })));
  if (!session.authenticated) return unauthorized();
  if (scope === null || sessionGrantsScope(session, scope)) return null;
  return HttpServerResponse.jsonUnsafe(
    { error: "This session doesn't have permission for that.", requiredPermission: scope },
    { status: 403, headers: NO_STORE },
  );
});

/**
 * The Ink Cloud and credential to call it with, once the session may change things; otherwise the
 * answer to send instead. `signedOut` is what to say without an Ink account; null when the call
 * needs none.
 */
export const authorizeInkCloud = Effect.fn("ink.http.authorizeInkCloud")(function* (
  auth: EnvironmentAuth.EnvironmentAuth["Service"],
  request: Request,
  options: InkCloudRequestOptions,
  { signedOut }: { readonly signedOut: string | null },
) {
  const denied = yield* authorizeSession(auth, request, AuthOrchestrationOperateScope);
  if (denied) return { denied };
  const { cloudAuth, cloud } = resolveRequestCloud(request, options);
  if (!cloud) {
    return {
      denied: jsonError(503, "Ink Cloud is not configured on this host.", "not-configured"),
    };
  }
  if (signedOut !== null && !cloudAuth.token) {
    return { denied: jsonError(401, signedOut, "signed-out") };
  }
  return { cloud, cloudAuth };
});

/**
 * The signed-asset query param `param` once a session or a matching `sig` authorizes it; otherwise
 * the response to send instead (400 when the param is missing, 401 when unauthorized).
 */
export const requireSignedAssetParam = Effect.fn("ink.http.requireSignedAssetParam")(function* (
  deps: Pick<InkHttpDeps, "auth" | "signer">,
  request: Request,
  expected: {
    readonly param: string;
    readonly scope: InkAssetScope;
    readonly projectId: string | null;
    /** What a session needs to fetch it unsigned; any session when omitted. */
    readonly sessionScope?: AuthEnvironmentScope;
  },
) {
  const query = queryParams(request);
  const key = query.get(expected.param) ?? "";
  if (!key) return HttpServerResponse.empty({ status: 400 });
  const sig = query.get("sig");
  if (sig && Option.isSome(deps.signer)) {
    const { scope, projectId } = expected;
    if (yield* verifyInkAssetSignature(deps.signer.value, sig, { scope, key, projectId })) {
      return key;
    }
  }
  return (yield* authorizeSession(deps.auth, request, expected.sessionScope ?? null)) ?? key;
});

export function proxyResponse(result: InkEngineService.InkProxyResult) {
  return HttpServerResponse.uint8Array(result.body, {
    status: result.status,
    contentType: result.contentType,
    headers: NO_STORE,
  });
}

/** A single URL path segment, decoded; empty when it is missing, nested or malformed. */
export function decodeSingleSegment(raw: string): string {
  if (!raw || raw.includes("/")) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

/** `{ error }`, with an optional machine-readable `code`, as a never-cached JSON response. */
export function jsonError(status: number, error: string, code?: string) {
  return HttpServerResponse.jsonUnsafe(code ? { error, code } : { error }, {
    status,
    headers: NO_STORE,
  });
}

/** A JSON bridge answer as a never-cached response. */
export function answerResponse(answer: BridgeAnswer) {
  return HttpServerResponse.jsonUnsafe(answer.body, { status: answer.status, headers: NO_STORE });
}

/** The engine's `/state` JSON (null when it has none) with the CLI and project current as of it. */
const readOpenModelState = Effect.fn("ink.http.readOpenModelState")(function* (
  engine: EngineHandle,
  fresh = false,
) {
  const before = engine.status();
  const result = yield* engine.proxyRequest({ method: "GET", subpath: "/state", fresh });
  const status = result.status === 200 ? engine.status() : before;
  const stateJson = result.status === 200 ? new TextDecoder().decode(result.body) : null;
  const model = readEngineModel(stateJson ?? "");
  return {
    // A separate CLI may have been installed beside the engine since it started.
    inkCli: status.inkCli ?? siblingInkCli(status.binaryPath, yield* HostProcess.Platform),
    // Prefer the project `/state` actually reports over the engine's startup project after switches.
    project: model.project ?? status.project,
    // The process that answered, not whichever runs now: a restart may land in between.
    engineInstance: result.engineInstance ?? null,
    stateJson,
    model,
  };
});

/** The open model as the engine reports it; the client never names a file for procurement. */
export const procurementContext = Effect.fn("ink.http.procurementContext")(function* (
  engine: EngineHandle,
  options: { readonly fresh?: boolean } = {},
) {
  const { stateJson: _stateJson, model, ...cli } = yield* readOpenModelState(engine, options.fresh);
  const benchPath = resolveBenchPath({ projectRoot: cli.project });
  return { ...model, ...cli, benchPath } satisfies ProcurementContext;
});

/**
 * The open model read fresh from the engine running now, or null when the engine that answered
 * was replaced while the read was in flight (its state may not hold for the new one).
 */
export const liveProcurementContext = Effect.fn("ink.http.liveProcurementContext")(function* (
  engine: EngineHandle,
) {
  const latest = yield* procurementContext(engine, { fresh: true });
  return latest.engineInstance === (engine.status().engineInstance ?? null) ? latest : null;
});

/** The open model plus the overlays the engine holds; the client never names a file. */
export const overlayContext = Effect.fn("ink.http.overlayContext")(function* (
  engine: EngineHandle,
  options: { readonly fresh?: boolean; readonly includeSourceIdentity?: boolean } = {},
) {
  const { stateJson, model, ...cli } = yield* readOpenModelState(engine, options.fresh);
  if (stateJson === null) {
    return { ...cli, fileAbs: null, bundleRevision: null } satisfies OverlayContext;
  }
  const { fileAbs, bundleRevision } = model;
  return {
    ...cli,
    fileAbs,
    bundleRevision,
    sourceIdentity:
      options.includeSourceIdentity !== false && fileAbs ? inkSourceIdentity(fileAbs) : null,
    ...readOverlayScene(stateJson),
  } satisfies OverlayContext;
});

/** Attaches short-lived signed `thumbnail_url` entries to custom parts in BOM/plan payloads. */
export const signCustomPartThumbnailsInPayload = Effect.fn("ink.http.signCustomPartThumbnails")(
  function* (
    signer: Option.Option<AssetSigner.AssetSigner["Service"]>,
    body: unknown,
    bundleRevision: number | null,
    projectId: string | null,
  ): Effect.fn.Return<unknown> {
    if (Option.isNone(signer) || !body || typeof body !== "object") return body;
    const signTarget = (target: string) =>
      signInkRelativeAssetUrl(signer.value, {
        route: "/part-thumbnail",
        params: {
          target,
          ...(bundleRevision !== null ? { rev: String(bundleRevision) } : {}),
        },
        scope: "part-thumbnail",
        key: target,
        projectId,
      }).pipe(Effect.orElseSucceed(() => null));

    const visitRecord = Effect.fn("ink.http.visitThumbnailRecord")(function* (
      node: unknown,
    ): Effect.fn.Return<void> {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) yield* visitRecord(item);
        return;
      }
      const rec = node as Record<string, unknown>;
      if (
        typeof rec.id === "string" &&
        (rec.id.startsWith("custom:") || Array.isArray(rec.instance_paths)) &&
        typeof rec.thumbnail_url !== "string" &&
        typeof rec.image_url !== "string"
      ) {
        const target = rec.id.startsWith("custom:")
          ? rec.id.slice("custom:".length).trim()
          : Array.isArray(rec.instance_paths)
            ? rec.instance_paths.find(
                (path): path is string =>
                  typeof path === "string" &&
                  /^[A-Za-z0-9._:/][A-Za-z0-9._:/ -]{0,159}$/.test(path) &&
                  !path.includes(".."),
              )
            : undefined;
        if (target) {
          const signed = yield* signTarget(target);
          if (signed) rec.thumbnail_url = signed;
        }
      }
      for (const value of Object.values(rec)) {
        if (value && typeof value === "object") {
          yield* visitRecord(value);
        }
      }
    });

    const clone = structuredClone(body);
    yield* visitRecord(clone);
    return clone;
  },
);

/** Rewrites export artifact/file download URLs into signed, project-scoped relative URLs. */
export const signExportUrlsInPayload = Effect.fn("ink.http.signExportUrls")(function* (
  signer: Option.Option<AssetSigner.AssetSigner["Service"]>,
  body: unknown,
  projectId: string | null,
): Effect.fn.Return<unknown> {
  if (Option.isNone(signer) || !body || typeof body !== "object") return body;
  const signUrl = (rawUrl: string): Effect.Effect<string> => {
    const id = new URLSearchParams(rawUrl.split("?", 2)[1] ?? "").get("id");
    if (!id) return Effect.succeed(rawUrl);
    const route = rawUrl.startsWith("/api/ink/export/artifact")
      ? ("/export/artifact" as const)
      : rawUrl.startsWith("/api/ink/export/file")
        ? ("/export/file" as const)
        : null;
    if (!route) return Effect.succeed(rawUrl);
    return signInkRelativeAssetUrl(signer.value, {
      route,
      params: { id },
      scope: route === "/export/artifact" ? "export-artifact" : "export-file",
      key: id,
      projectId,
    }).pipe(Effect.orElseSucceed(() => rawUrl));
  };

  const clone = structuredClone(body) as Record<string, unknown>;
  if (Array.isArray(clone.artifacts)) {
    for (const art of clone.artifacts) {
      if (isRecord(art) && typeof art.url === "string") art.url = yield* signUrl(art.url);
    }
  }
  if (Array.isArray(clone.files)) {
    for (const file of clone.files) {
      if (isRecord(file) && typeof file.downloadUrl === "string") {
        file.downloadUrl = yield* signUrl(file.downloadUrl);
      }
    }
  }
  if (typeof clone.primaryDownloadUrl === "string") {
    clone.primaryDownloadUrl = yield* signUrl(clone.primaryDownloadUrl);
  }
  return clone;
});

/** Projects Home routes: a session holding `scope` (any, when null), JSON in and out, never cached. */
export const homeHandler = Effect.fn("ink.http.home")(function* (
  auth: EnvironmentAuth.EnvironmentAuth["Service"],
  scope: AuthEnvironmentScope | null,
  run: (body: unknown) => Effect.Effect<BridgeAnswer>,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const denied = yield* authorizeSession(auth, request, scope);
  if (denied) return denied;
  return answerResponse(yield* run(yield* readPostJson(request)));
});

/** Parses `/api/ink/p/:projectId/<rest>` into `{ projectId, subPath }`, or null if malformed. */
export function parseProjectScopedInkPath(
  url: string,
): { readonly projectId: string; readonly subPath: string } | null {
  const pathname = url.split("?", 1)[0] ?? "";
  const prefix = "/api/ink/p/";
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  try {
    const projectId = decodeURIComponent(rest.slice(0, slash)).trim();
    const subPath = rest.slice(slash);
    if (!projectId || !subPath.startsWith("/")) return null;
    return { projectId, subPath };
  } catch {
    return null;
  }
}
