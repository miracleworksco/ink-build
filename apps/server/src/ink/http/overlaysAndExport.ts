/**
 * Overlay, export, procurement (BOM/buy/part thumbnails), and shop profile routes.
 * The handlers take an engine handle so `/api/ink/*` and `/api/ink/p/:projectId/*` share them.
 */
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { makeShopProfileHttpHandler } from "../benchStore.ts";
import { parseExportKind, type ExportBridge } from "../export.ts";
import type { StoredServeFile } from "../exportFiles.ts";
import type { InkProxyRequest } from "../engine/types.ts";
import { bridgeFailure, formatInkError, isPathInsideDir, isRecord } from "../inkUtil.ts";
import {
  overlayPathSegments,
  parseSolveRequest,
  type EngineRequest,
  type OverlayContext,
} from "../overlays.ts";
import type { BridgeAnswer, ProcurementContext } from "../procurement.ts";
import { parseBomQuery, parsePlanRequest } from "../procurementPacket.ts";
import { listStepFiles } from "../projectsHome.ts";
import { importStepFile } from "../stepImport.ts";
import { supplierAccess } from "../supplierAccess.ts";
import {
  OVERLAY_PATH_PREFIX,
  SNAPSHOT_BUNDLE_PREFIX,
  answerResponse,
  authorizeSession,
  etagMatches,
  jsonError,
  liveProcurementContext,
  overlayContext,
  procurementContext,
  proxyResponse,
  queryParams,
  readPostJson,
  requireSignedAssetParam,
  resolveRequestCloud,
  signCustomPartThumbnailsInPayload,
  signExportUrlsInPayload,
  writeScope,
  type EngineHandle,
  type InkCloudRequestOptions,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";

type OverlayTarget = InkProxyRequest | string;

class StoredFileChangedError extends Schema.TaggedError<StoredFileChangedError>()(
  "StoredFileChangedError",
  {},
) {
  override get message(): string {
    return "The stored file was replaced before its download started.";
  }
}

const EXPORT_HTML_CSP = "sandbox allow-scripts allow-forms allow-popups allow-downloads";
const EXPORT_SVG_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
const EXPORT_DOWNLOAD_CSP = "default-src 'none'; sandbox";

function storedFileSecurityHeaders(stored: StoredServeFile): Record<string, string> {
  const base: Record<string, string> = { "x-content-type-options": "nosniff" };
  if (!stored.openInline) {
    return { ...base, "content-security-policy": EXPORT_DOWNLOAD_CSP };
  }
  const mime = stored.contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (mime === "text/html") {
    return { ...base, "content-security-policy": EXPORT_HTML_CSP };
  }
  if (mime === "image/svg+xml") {
    return { ...base, "content-security-policy": EXPORT_SVG_CSP };
  }
  return base;
}

/**
 * Streams a stored file from disk, so a multi-megabyte STEP or print file never sits in memory.
 * The file is checked through a handle owned by the request scope, which closes on every path:
 * sent, `HEAD`, abandoned or failed. The body opens its own handle only once it is actually read,
 * owned by the body stream, and refuses to send a different file than the one checked.
 */
/**
 * Node refuses header text outside Latin-1, so a name like `图纸.pdf` gets an ASCII fallback plus
 * the exact name in RFC 6266's `filename*`.
 */
function contentDisposition(type: "inline" | "attachment", filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  if (ascii === filename) return `${type}; filename="${ascii}"`;
  const exact = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${ascii}"; filename*=UTF-8''${exact}`;
}

export const serveStoredFile = Effect.fnUntraced(function* (
  exporter: Pick<ExportBridge, "openStoredFile">,
  stored: StoredServeFile | null,
) {
  if (!stored) return HttpServerResponse.empty({ status: 404 });
  const open = Effect.acquireRelease(
    Effect.promise(() => exporter.openStoredFile(stored)),
    (file) => (file ? Effect.promise(file.close) : Effect.void),
  );
  const checked = yield* open;
  if (!checked) return HttpServerResponse.empty({ status: 404 });
  const body = Stream.unwrap(
    Effect.map(open, (file) =>
      file?.identity === checked.identity
        ? Stream.fromReadableStream({ evaluate: file.read, onError: (cause) => cause })
        : Stream.fail(new StoredFileChangedError()),
    ),
  );
  return HttpServerResponse.stream(body, {
    contentType: stored.contentType,
    headers: {
      "cache-control": "no-store",
      "content-length": String(checked.size),
      "content-disposition": contentDisposition(
        stored.openInline ? "inline" : "attachment",
        stored.filename,
      ),
      ...storedFileSecurityHeaders(stored),
    },
  });
});

export type OverlayExportHandlers = ReturnType<typeof makeOverlayExportHandlers>;

export function makeOverlayExportHandlers(
  deps: InkHttpDeps,
  cloudOptions: InkCloudRequestOptions = {},
) {
  const { auth, signer, procurement, exporter, overlayBridge, requirements } = deps;

  /** Runs a bridge call; a rejection answers 502 with its message. */
  const settle = (run: (signal: AbortSignal) => Promise<BridgeAnswer>) =>
    Effect.tryPromise({ try: run, catch: formatInkError }).pipe(
      Effect.catch((message) => Effect.succeed(bridgeFailure(502, message))),
    );

  const runProcurement = Effect.fn("ink.http.procurementWithHandle")(function* (
    handle: EngineHandle,
    projectId: string | null,
    request: Request,
    run: (
      ctx: ProcurementContext,
      request: Request,
      body: unknown,
      current: () => Promise<ProcurementContext | null>,
      signal: AbortSignal,
    ) => Promise<BridgeAnswer>,
    mode: "procurement" | "packet" | "export",
  ) {
    // Reads (export options, BOM) need a session; exports and live quotes need operate.
    const denied = yield* authorizeSession(auth, request, writeScope(request));
    if (denied) return denied;
    const body = yield* readPostJson(request);
    // A direct viewer open can change models while another /state read is still in flight.
    const ctx = yield* procurementContext(handle, { fresh: true });
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    const answer = yield* settle((signal) =>
      run(ctx, request, body, () => runPromise(liveProcurementContext(handle)), signal),
    );
    let responseBody = answer.body;
    if (answer.status === 409 && isRecord(responseBody) && typeof responseBody.error === "string") {
      yield* Effect.logWarning("Ink request refused", { mode, reason: responseBody.error });
    }
    if (answer.status === 200 && mode === "procurement") {
      responseBody = yield* signCustomPartThumbnailsInPayload(
        signer,
        responseBody,
        ctx.bundleRevision,
        projectId,
      );
    } else if (answer.status === 200 && mode === "export") {
      responseBody = yield* signExportUrlsInPayload(signer, responseBody, projectId);
    }
    return answerResponse({ status: answer.status, body: responseBody });
  });

  const runOverlayBridge = Effect.fn("ink.http.overlayBridgeWithHandle")(function* (
    handle: EngineHandle,
    request: Request,
    run: (
      ctx: OverlayContext,
      engineRequest: EngineRequest,
      body: unknown,
    ) => Promise<BridgeAnswer>,
    options: { readonly fresh?: boolean; readonly includeSourceIdentity?: boolean } = {},
  ) {
    const denied = yield* authorizeSession(auth, request, writeScope(request));
    if (denied) return denied;
    const body = yield* readPostJson(request);
    const ctx = yield* overlayContext(handle, options);
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    const engineRequest: EngineRequest = (proxied) => runPromise(handle.proxyRequest(proxied));
    return answerResponse(yield* settle(() => run(ctx, engineRequest, body)));
  });

  const runOverlayProxy = Effect.fn("ink.http.overlayProxyWithHandle")(function* (
    handle: EngineHandle,
    request: Request,
    route: (request: Request) => Effect.Effect<OverlayTarget>,
  ) {
    const denied = yield* authorizeSession(auth, request, writeScope(request));
    if (denied) return denied;
    const target = yield* route(request);
    if (typeof target === "string") return jsonError(400, target);
    return proxyResponse(yield* handle.proxyRequest(target));
  });

  /** `<prefix><overlay-id>` -> a single-overlay engine request. */
  const singleOverlay = (
    request: Request,
    prefix: string,
    method: "GET" | "DELETE",
  ): Effect.Effect<OverlayTarget> => {
    const segments = overlayPathSegments(request.url, prefix);
    if (!segments || segments.length !== 1) return Effect.succeed("Expected an overlay id");
    const accept = method === "GET" ? request.headers.accept : undefined;
    return Effect.succeed({
      method,
      subpath: `/overlay/${encodeURIComponent(segments[0]!)}`,
      ...(accept ? { accept } : {}),
    });
  };

  const overlayPostBody = (request: Request): Effect.Effect<OverlayTarget> =>
    request.arrayBuffer.pipe(
      Effect.map((buffer): OverlayTarget => {
        const body = new Uint8Array(buffer);
        if (body.byteLength === 0) return "Overlay body is empty";
        const inkv =
          body.byteLength >= 4 &&
          body[0] === 0x49 &&
          body[1] === 0x4e &&
          body[2] === 0x4b &&
          body[3] === 0x56;
        return {
          method: "POST",
          subpath: "/overlay",
          body,
          contentType: inkv ? "application/octet-stream" : "application/json",
        };
      }),
      Effect.orElseSucceed(() => "Could not read overlay body"),
    );

  /** CORS-safe POST `<overlay>/delete` and `<overlay>/focus/<witness>`. */
  const overlayPostSubpath = (request: Request, prefix: string): Effect.Effect<OverlayTarget> => {
    const expected = "Expected <overlay>/focus/<witness> or <overlay>/delete";
    const segments = overlayPathSegments(request.url, prefix);
    if (!segments) return Effect.succeed(expected);
    if (segments.length === 2 && segments[1] === "delete") {
      return Effect.succeed({
        method: "DELETE",
        subpath: `/overlay/${encodeURIComponent(segments[0]!)}`,
      });
    }
    if (segments.length === 3 && segments[1] === "focus") {
      return Effect.succeed({
        method: "POST",
        subpath: `/overlay/${encodeURIComponent(segments[0]!)}/focus/${encodeURIComponent(segments[2]!)}`,
      });
    }
    return Effect.succeed(expected);
  };

  const clearOverlays = () =>
    Effect.succeed<OverlayTarget>({ method: "DELETE", subpath: "/overlay" });

  return {
    overlayGet: (handle: EngineHandle, request: Request, prefix: string) =>
      runOverlayProxy(handle, request, (req) => singleOverlay(req, prefix, "GET")),
    overlayDelete: (handle: EngineHandle, request: Request, prefix: string) =>
      runOverlayProxy(handle, request, (req) => singleOverlay(req, prefix, "DELETE")),
    overlayPostSubpath: (handle: EngineHandle, request: Request, prefix: string) =>
      runOverlayProxy(handle, request, (req) => overlayPostSubpath(req, prefix)),
    overlayPost: (handle: EngineHandle, request: Request) =>
      runOverlayProxy(handle, request, overlayPostBody),
    overlaysClear: (handle: EngineHandle, request: Request) =>
      runOverlayProxy(handle, request, clearOverlays),
    overlaysAvailable: (handle: EngineHandle, request: Request) =>
      runOverlayBridge(handle, request, (ctx) => overlayBridge.available(ctx), {
        fresh: true,
        includeSourceIdentity: false,
      }),
    overlaysVerify: (handle: EngineHandle, request: Request) =>
      runOverlayBridge(handle, request, (ctx, engineRequest) =>
        overlayBridge.startVerify(ctx, engineRequest, {
          emitEvent: (event) => handle.publishEvent(event),
          trackJob: () => handle.trackJob(),
        }),
      ),
    overlaysSolve: (handle: EngineHandle, request: Request) =>
      runOverlayBridge(handle, request, async (ctx, engineRequest, body) => {
        const parsed = parseSolveRequest(body);
        if (!parsed) return bridgeFailure(400, "Invalid solve request.");
        return overlayBridge.runSolve(ctx, engineRequest, parsed);
      }),
    checksRun: Effect.fn("ink.http.checksRun")(function* (
      handle: EngineHandle,
      request: Request,
      kind: "require" | "motion",
    ) {
      const denied = yield* authorizeSession(auth, request, writeScope(request));
      if (denied) return denied;
      const ctx = yield* overlayContext(handle, { fresh: true });
      const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
      return answerResponse(
        yield* settle(() =>
          requirements.run(
            ctx,
            () => runPromise(overlayContext(handle, { fresh: true })),
            kind,
            (proxied) => runPromise(handle.proxyRequest(proxied)),
          ),
        ),
      );
    }),
    overlaysCancel: (handle: EngineHandle, request: Request) =>
      runOverlayBridge(handle, request, async (_ctx, engineRequest, body) => {
        const jobId = isRecord(body) && typeof body.jobId === "string" ? body.jobId : "";
        if (!jobId.trim()) return bridgeFailure(400, "Job id is required.");
        return overlayBridge.cancelJob(jobId, engineRequest);
      }),
    snapshotBundle: (handle: EngineHandle, request: Request, prefix: string) =>
      runOverlayProxy(handle, request, () => {
        const segments = overlayPathSegments(request.url, prefix);
        if (!segments || segments.length !== 1) {
          return Effect.succeed("Expected a snapshot request id");
        }
        return Effect.succeed({
          method: "GET",
          subpath: `/snapshot-bundle/${encodeURIComponent(segments[0]!)}`,
        });
      }),

    exportOptions: (handle: EngineHandle, projectId: string | null, request: Request) =>
      runProcurement(handle, projectId, request, (ctx) => exporter.options(ctx), "export"),
    exportRun: (handle: EngineHandle, projectId: string | null, request: Request) =>
      runProcurement(
        handle,
        projectId,
        request,
        (ctx, _req, body, current, signal) => {
          const kind = parseExportKind(body);
          if (!kind || !isRecord(body))
            return Promise.resolve(bridgeFailure(400, "Unknown export format"));
          if (
            (typeof body.expectedFileAbs === "string" && ctx.fileAbs !== body.expectedFileAbs) ||
            (typeof body.expectedRevision === "number" &&
              ctx.bundleRevision !== body.expectedRevision) ||
            ("expectedTarget" in body && body.expectedTarget !== (ctx.target ?? null)) ||
            ("expectedInstanceId" in body &&
              body.expectedInstanceId !== (ctx.instanceId ?? null)) ||
            ("expectedSourceFingerprint" in body &&
              body.expectedSourceFingerprint !== (ctx.sourceFingerprint ?? null))
          ) {
            return Promise.resolve(bridgeFailure(409, "Model changed before export started"));
          }
          const projection = body.projection;
          if (
            projection !== undefined &&
            (kind !== "drawing" || (projection !== "first" && projection !== "third"))
          ) {
            return Promise.resolve(
              bridgeFailure(400, "Choose first or third angle for a drawing."),
            );
          }
          return exporter.run(ctx, kind, current, signal, projection);
        },
        "export",
      ),
    exportArtifact: Effect.fn("ink.http.handleExportArtifact")(function* (
      handle: EngineHandle,
      projectId: string | null,
      request: Request,
    ) {
      const id = yield* requireSignedAssetParam(deps, request, {
        param: "id",
        scope: "export-artifact",
        projectId,
      });
      if (typeof id !== "string") return id;
      const ctx = yield* procurementContext(handle, { fresh: true });
      return yield* serveStoredFile(exporter, exporter.resolveArtifact(ctx, id));
    }),
    exportFile: Effect.fn("ink.http.handleExportFile")(function* (
      handle: EngineHandle | null,
      projectId: string | null,
      request: Request,
    ) {
      const id = yield* requireSignedAssetParam(deps, request, {
        param: "id",
        scope: "export-file",
        projectId,
      });
      if (typeof id !== "string") return id;
      const stored = exporter.resolveExportedFile(id);
      if (
        stored &&
        handle &&
        projectId !== null &&
        !isPathInsideDir(handle.projectRoot, stored.absPath)
      ) {
        return HttpServerResponse.empty({ status: 404 });
      }
      return yield* serveStoredFile(exporter, stored);
    }),

    stepFiles: (handle: EngineHandle, projectId: string | null, request: Request) =>
      runProcurement(
        handle,
        projectId,
        request,
        async ({ project }) => ({
          status: 200,
          body: { names: project ? listStepFiles(project) : [] },
        }),
        "packet",
      ),
    stepImport: (handle: EngineHandle, projectId: string | null, request: Request) =>
      runProcurement(
        handle,
        projectId,
        request,
        (ctx, _req, body, _current, signal) => importStepFile(ctx, body, signal),
        "packet",
      ),

    bom: (handle: EngineHandle, projectId: string | null, request: Request) =>
      runProcurement(
        handle,
        projectId,
        request,
        (ctx, req) => procurement.bom(ctx, parseBomQuery(queryParams(req)), handle.onBundleRetired),
        "procurement",
      ),
    buyPlan: (handle: EngineHandle, projectId: string | null, request: Request) =>
      runProcurement(
        handle,
        projectId,
        request,
        (ctx, req, body, current) =>
          procurement.plan({ ...ctx, current }, parsePlanRequest(body), () =>
            supplierAccess(resolveRequestCloud(req, cloudOptions)),
          ),
        "procurement",
      ),
    buyExport: (handle: EngineHandle, projectId: string | null, request: Request) =>
      runProcurement(
        handle,
        projectId,
        request,
        (ctx, req, body, current) =>
          procurement.exportPacket({ ...ctx, current }, parsePlanRequest(body), () =>
            supplierAccess(resolveRequestCloud(req, cloudOptions)),
          ),
        "packet",
      ),
    partThumbnail: Effect.fn("ink.http.handlePartThumbnail")(function* (
      handle: EngineHandle,
      projectId: string | null,
      request: Request,
    ) {
      const target = yield* requireSignedAssetParam(deps, request, {
        param: "target",
        scope: "part-thumbnail",
        projectId,
      });
      if (typeof target !== "string") return target;
      const ctx = yield* procurementContext(handle);
      const thumbnail = yield* Effect.tryPromise({
        try: (signal) => procurement.partThumbnail(ctx, target, signal),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!thumbnail) return HttpServerResponse.empty({ status: 404 });
      // The URL's `rev` is the engine's build counter, which restarts with the engine, so it can
      // repeat for different geometry; revalidate against the source-keyed ETag instead.
      const headers = { etag: thumbnail.etag, "cache-control": "private, no-cache" };
      if (etagMatches(request, thumbnail.etag)) {
        return HttpServerResponse.empty({ status: 304, headers });
      }
      return HttpServerResponse.uint8Array(thumbnail.png, {
        status: 200,
        contentType: "image/png",
        headers,
      });
    }),
  };
}

export function makeOverlayExportRoutes(deps: InkHttpDeps, h: OverlayExportHandlers) {
  const { engine } = deps;
  return HttpRouter.addAll([
    HttpRouter.route("GET", "/api/ink/export/options", (r) => h.exportOptions(engine, null, r)),
    HttpRouter.route("POST", "/api/ink/export/run", (r) => h.exportRun(engine, null, r)),
    HttpRouter.route("GET", "/api/ink/export/artifact", (r) => h.exportArtifact(engine, null, r)),
    HttpRouter.route("GET", "/api/ink/export/file", (r) => h.exportFile(null, null, r)),
    HttpRouter.route("GET", "/api/ink/step", (r) => h.stepFiles(engine, null, r)),
    HttpRouter.route("POST", "/api/ink/step", (r) => h.stepImport(engine, null, r)),
    HttpRouter.route("GET", "/api/ink/bom", (r) => h.bom(engine, null, r)),
    HttpRouter.route("POST", "/api/ink/buy/plan", (r) => h.buyPlan(engine, null, r)),
    HttpRouter.route("POST", "/api/ink/buy/export", (r) => h.buyExport(engine, null, r)),
    HttpRouter.route("GET", "/api/ink/part-thumbnail", (r) => h.partThumbnail(engine, null, r)),
    HttpRouter.route("GET", `${SNAPSHOT_BUNDLE_PREFIX}*`, (r) =>
      h.snapshotBundle(engine, r, SNAPSHOT_BUNDLE_PREFIX),
    ),
    HttpRouter.route("POST", "/api/ink/overlay", (r) => h.overlayPost(engine, r)),
    HttpRouter.route("DELETE", "/api/ink/overlay", (r) => h.overlaysClear(engine, r)),
    HttpRouter.route("POST", "/api/ink/overlays/clear", (r) => h.overlaysClear(engine, r)),
    HttpRouter.route("GET", `${OVERLAY_PATH_PREFIX}*`, (r) =>
      h.overlayGet(engine, r, OVERLAY_PATH_PREFIX),
    ),
    HttpRouter.route("DELETE", `${OVERLAY_PATH_PREFIX}*`, (r) =>
      h.overlayDelete(engine, r, OVERLAY_PATH_PREFIX),
    ),
    HttpRouter.route("POST", `${OVERLAY_PATH_PREFIX}*`, (r) =>
      h.overlayPostSubpath(engine, r, OVERLAY_PATH_PREFIX),
    ),
    HttpRouter.route("GET", "/api/ink/overlays/available", (r) => h.overlaysAvailable(engine, r)),
    HttpRouter.route("POST", "/api/ink/overlays/verify", (r) => h.overlaysVerify(engine, r)),
    HttpRouter.route("POST", "/api/ink/overlays/solve", (r) => h.overlaysSolve(engine, r)),
    HttpRouter.route("POST", "/api/ink/overlays/cancel", (r) => h.overlaysCancel(engine, r)),
    HttpRouter.route("POST", "/api/ink/checks/require", (r) => h.checksRun(engine, r, "require")),
    HttpRouter.route("POST", "/api/ink/checks/motion", (r) => h.checksRun(engine, r, "motion")),

    HttpRouter.route(
      "*",
      "/api/ink/shop-profile",
      makeShopProfileHttpHandler({
        authorize: (request) =>
          authorizeSession(deps.auth, request, writeScope(request, AuthSettingsWriteScope)),
        resolveProjectRoot: deps.resolveProjectRoot,
      }),
    ),
  ]);
}
