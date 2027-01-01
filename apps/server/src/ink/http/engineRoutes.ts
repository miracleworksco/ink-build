// oxlint-disable effecttsgo/node-builtin-import -- Gzips plain (pre-`framed`) `/bundle` frames with node:zlib.
/** Engine lifecycle and scene routes: status, diagnostics, restart, state, bundle, events, joints, params and JSON proxies. */
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

import * as NodeStreams from "@effect/platform-node/NodeStream";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import type { InkJointsResponse } from "@t3tools/shared/inkJoints";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { isSameMachineRequest } from "../../auth/utils.ts";
import { collectInkDiagnostics } from "../diagnostics.ts";
import { viewerEngineMissing } from "../engine/spawn.ts";
import {
  BUNDLE_REVISION_HEADER,
  ENGINE_INSTANCE_HEADER,
  type InkProxyResult,
} from "../engine/types.ts";
import {
  canonicalizePath,
  existingPathInside,
  formatInkError,
  isDir,
  isFile,
  isRecord,
} from "../inkUtil.ts";
import { readJointsModelState } from "../joints.ts";
import { readEngineModel } from "../procurement.ts";
import { listProjectModels } from "../projectsHome.ts";
import { settleViewerControlReply } from "../viewerControl.ts";
import {
  jsonError,
  NO_STORE,
  proxyResponse,
  queryParams,
  authorizeSession,
  writeScope,
  type EngineHandle,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";

const gzipAsync = NodeUtil.promisify(NodeZlib.gzip);

/**
 * True for a bundle frame whose sections are not already gzipped: INKB v2 and INKD v1, from
 * engines older than bundle.rs `framed`. Gzipping INKB v3 / INKD v2 again saves nothing and
 * holds the response ~13ms per MB.
 */
function isPlainBundleFrame(body: Uint8Array): boolean {
  if (body.byteLength < 8) return false;
  const magic = String.fromCharCode(body[0]!, body[1]!, body[2]!, body[3]!);
  const version = new DataView(body.buffer, body.byteOffset, 8).getUint32(4, true);
  return (magic === "INKB" && version <= 2) || (magic === "INKD" && version <= 1);
}

/**
 * The engine `/bundle` path for a browser's request. A delta passes `keep_motion=1` through: the
 * client then keeps its motion tables when the delta says `motion_kept`. A browser on this machine
 * asks for plain frames: compression only costs time on loopback. Remote browsers get the engine's
 * own gzipped frames.
 */
export function engineBundlePath(params: URLSearchParams, sameMachine: boolean): string {
  const query: string[] = [];
  const base = params.get("base");
  if (base !== null && /^\d+$/.test(base)) {
    query.push(`base=${base}`);
    if (params.get("keep_motion") === "1") query.push("keep_motion=1");
  }
  if (sameMachine) query.push("plain=1");
  return query.length > 0 ? `/bundle?${query.join("&")}` : "/bundle";
}

function acceptsEncoding(header: string, encoding: string): boolean {
  for (const part of header.split(",")) {
    const [token, ...params] = part.split(";").map((s) => s.trim().toLowerCase());
    if (token !== encoding) continue;
    const qParam = params.find((p) => p.startsWith("q="));
    if (!qParam) return true;
    const q = Number(qParam.slice(2));
    return Number.isFinite(q) && q > 0;
  }
  return false;
}

/**
 * Best first, each event flushed on its own. zstd reaches back a whole state and sends only what
 * changed (8 MB is the largest window browsers accept). gzip reaches back 32 KB, so it only packs
 * each state. No brotli: WebKit took over a second to unpack each 900 KB state.
 */
const EVENT_ENCODERS: ReadonlyArray<readonly [string, () => NodeStream.Duplex]> = [
  [
    "zstd",
    () =>
      NodeZlib.createZstdCompress({
        flush: NodeZlib.constants.ZSTD_e_flush,
        params: {
          [NodeZlib.constants.ZSTD_c_compressionLevel]: 3,
          [NodeZlib.constants.ZSTD_c_windowLog]: 23,
        },
      }),
  ],
  ["gzip", () => NodeZlib.createGzip({ flush: NodeZlib.constants.Z_SYNC_FLUSH, level: 1 })],
];

/**
 * Ink Connect's Cloudflare tunnel marks every request it carries. Compressed events stay off there
 * until one is seen to pass them on at once: held back, they would freeze the viewer. To test,
 * remove this check on a linked machine, open a design through Ink Connect, and see that a click
 * from another tab and the keep-alive every 15 s each arrive on their own. Then delete it.
 */
const cameThroughInkConnect = (request: Request) => request.headers["cf-ray"] !== undefined;

/** POST routes forwarded verbatim (JSON body in, engine JSON out) to the same engine subpath. */
export const ENGINE_JSON_POST_ROUTES = [
  "/open",
  "/project",
  "/camera",
  "/select",
  "/inspect",
  "/snapshot-reply",
  "/command-reply",
  // Preview values for the open file's params, and arm one as the timeline. A refused sweep
  // answers 409 `{ fallback: "rebuild", why }`, passed through for the viewer to rebuild instead.
  "/params",
  "/params/sweep",
  // Answered here, not by the engine: a tab's reply to an agent's view command.
  "/viewer-control-reply",
] as const;

export type EngineHandlers = ReturnType<typeof makeEngineHandlers>;

function parseRecord(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

const openBody = (file: string, request?: Record<string, unknown> | null) =>
  JSON.stringify({ ...request, file });
const projectBody = (
  request: Record<string, unknown> | null,
  project: string,
  model: string | null,
) => JSON.stringify({ ...request, project, ...(model ? { model } : {}) });
const WINDOWS_DRIVE_RELATIVE = /^[A-Za-z]:(?![\\/])/;

/** Resolve once before forwarding. The engine can be on a different working directory. */
function resolveProjectPath(
  root: string | undefined,
  raw: unknown,
  label: "Project" | "File" | "Model",
): string | InkProxyResult {
  const invalid = (status: number, error: string): InkProxyResult => ({
    status,
    contentType: "application/json",
    body: new TextEncoder().encode(JSON.stringify({ error })),
  });
  if (
    typeof raw !== "string" ||
    !raw.trim() ||
    raw.includes("\0") ||
    WINDOWS_DRIVE_RELATIVE.test(raw)
  ) {
    return invalid(400, `Invalid ${label.toLowerCase()} path.`);
  }
  const path = NodePath.resolve(root ?? ".", raw);
  const directory = label === "Project";
  // Only the unscoped /project route can select a new root.
  const target = existingPathInside(root ?? path, path, directory);
  if (
    raw.split(/[\\/]/).includes("..") ||
    !target ||
    !(directory ? isDir(target) : isFile(target))
  ) {
    return invalid(403, `${label} path is outside this project or unavailable.`);
  }
  return target;
}

function openModelPathInState(state: Record<string, unknown>, projectRoot: string): string | null {
  if (typeof state.fileAbs === "string" && state.fileAbs.trim()) return state.fileAbs.trim();
  if (typeof state.file === "string" && state.file.trim()) {
    return NodePath.resolve(projectRoot, state.file.trim());
  }
  return null;
}

function firstCatalogModelInProject(
  state: Record<string, unknown>,
  projectRoot: string,
): string | null {
  if (!Array.isArray(state.catalog)) return null;
  for (const entry of state.catalog) {
    if (!isRecord(entry) || typeof entry.path !== "string" || !entry.path.trim()) continue;
    const file = resolveProjectPath(projectRoot, entry.path, "File");
    // Keep the engine's catalog spelling for aliases its selection state keys by path.
    if (typeof file === "string") return NodePath.resolve(projectRoot, entry.path);
  }
  return null;
}

/**
 * `POST /project` that lands on a model whenever the folder has one. ink-engine only auto-opens
 * when its folder changes, but each project's pooled engine is spawned already on that folder, so
 * without this a freshly opened project sits on "No model selected".
 */
export const switchProject = Effect.fn("ink.http.switchProject")(function* (
  handle: Pick<EngineHandle, "proxyJson">,
  body: string,
  scopedRoot?: string,
) {
  const request = parseRecord(body);
  const project = resolveProjectPath(scopedRoot, request?.project, "Project");
  if (typeof project !== "string") return project;
  const model = typeof request?.model === "string" ? request.model.trim() : "";
  const explicitModel = model ? resolveProjectPath(project, model, "Model") : null;
  if (explicitModel && typeof explicitModel !== "string") return explicitModel;
  const switched = yield* handle.proxyJson(
    "POST",
    "/project",
    projectBody(request, project, explicitModel),
  );
  // When the stage owns the initial pick, pass the entire scene through without decoding it.
  if (switched.status !== 200 || (!explicitModel && request?.autoOpen === false)) return switched;
  const state = parseRecord(new TextDecoder().decode(switched.body));
  if (!state) return switched;

  const openPath = openModelPathInState(state, project);
  if (explicitModel) {
    if (openPath && canonicalizePath(openPath) === explicitModel) {
      return switched;
    }
    const opened = yield* handle.proxyJson("POST", "/open", openBody(explicitModel));
    return opened.status === 200 ? opened : switched;
  }

  if (openPath && existingPathInside(project, openPath)) return switched;
  const primary = listProjectModels(project)[0]?.path ?? firstCatalogModelInProject(state, project);
  if (!primary) return switched;
  const opened = yield* handle.proxyJson("POST", "/open", openBody(primary));
  return opened.status === 200 ? opened : switched;
});

export function makeEngineHandlers(deps: InkHttpDeps) {
  const { auth, config, platform, arch, joints } = deps;

  const handleState = Effect.fn("ink.http.handleState")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const denied = yield* authorizeSession(auth, request, null);
    if (denied) return denied;
    // (Asked only to see which scene is open: that starts no other work.)
    return proxyResponse(yield* handle.proxyJson("GET", "/state"));
  });

  const handleBundle = Effect.fn("ink.http.handleBundle")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const denied = yield* authorizeSession(auth, request, null);
    if (denied) return denied;
    const sameMachine = isSameMachineRequest(request);
    // (On this machine as it comes: read whole first, a large model reached the page 0.2 s later.)
    const result = yield* handle.proxyRequest({
      method: "GET",
      subpath: engineBundlePath(queryParams(request), sameMachine),
      streamed: sameMachine,
    });
    const revisionHeader: Record<string, string> = {};
    const exposedHeaders: string[] = [];
    if (result.bundleRevision !== undefined) {
      revisionHeader[BUNDLE_REVISION_HEADER] = result.bundleRevision;
      exposedHeaders.push(BUNDLE_REVISION_HEADER);
    }
    if (result.engineInstanceId !== undefined) {
      revisionHeader[ENGINE_INSTANCE_HEADER] = result.engineInstanceId;
      exposedHeaders.push(ENGINE_INSTANCE_HEADER);
    }
    if (exposedHeaders.length > 0) {
      revisionHeader["access-control-expose-headers"] = exposedHeaders.join(", ");
    }
    if (result.stream) {
      return HttpServerResponse.raw(NodeStream.Readable.fromWeb(result.stream), {
        status: result.status,
        contentType: result.contentType,
        headers: { "cache-control": "no-store", ...revisionHeader },
      });
    }
    const acceptEncoding = request.headers["accept-encoding"] ?? "";
    if (
      !sameMachine &&
      result.status === 200 &&
      acceptsEncoding(acceptEncoding, "gzip") &&
      isPlainBundleFrame(result.body)
    ) {
      // A failed compression falls through to the uncompressed body below.
      const compressed = yield* Effect.promise(() =>
        gzipAsync(result.body, { level: 1 }).catch(() => null),
      );
      if (compressed) {
        return HttpServerResponse.uint8Array(new Uint8Array(compressed), {
          status: 200,
          contentType: result.contentType,
          headers: {
            "cache-control": "no-store",
            "content-encoding": "gzip",
            vary: "accept-encoding",
            ...revisionHeader,
          },
        });
      }
    }
    return HttpServerResponse.uint8Array(result.body, {
      status: result.status,
      contentType: result.contentType,
      headers: { "cache-control": "no-store", ...revisionHeader },
    });
  });

  const handleEvents = Effect.fn("ink.http.handleEvents")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const denied = yield* authorizeSession(auth, request, null);
    if (denied) return denied;
    const stream = yield* handle.openEventsStream();
    if (!stream) {
      return jsonError(503, handle.status().reason ?? "ink-engine is not available");
    }
    const accepted = request.headers["accept-encoding"] ?? "";
    const encoder =
      isSameMachineRequest(request) || cameThroughInkConnect(request)
        ? undefined
        : EVENT_ENCODERS.find(([name]) => acceptsEncoding(accepted, name));
    const body = encoder
      ? stream.pipe(NodeStreams.pipeThroughDuplex({ evaluate: encoder[1] }))
      : stream;
    return HttpServerResponse.stream(body, {
      contentType: "text/event-stream",
      headers: {
        // no-transform keeps proxies from repacking the stream, and the shared middleware with them.
        "cache-control": "no-store, no-transform",
        "x-accel-buffering": "no",
        ...(encoder ? { "content-encoding": encoder[0], vary: "accept-encoding" } : {}),
      },
    });
  });

  const handleStatus = Effect.fn("ink.http.handleStatus")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const denied = yield* authorizeSession(auth, request, null);
    if (denied) return denied;
    const status = handle.status();
    return HttpServerResponse.jsonUnsafe(
      { ...status, viewerMissing: viewerEngineMissing(status) },
      { headers: NO_STORE },
    );
  });

  const handleDiagnostics = Effect.fn("ink.http.handleDiagnostics")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const denied = yield* authorizeSession(auth, request, AuthDiagnosticsReadScope);
    if (denied) return denied;
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    const now = yield* DateTime.now;
    const generatedAt = DateTime.formatIso(now);
    const report = yield* Effect.tryPromise({
      try: () =>
        collectInkDiagnostics({
          snapshot: { status: handle.status() },
          toolbelt: handle.getToolbelt(),
          cwd: handle.projectRoot || config.cwd,
          platform,
          arch,
          generatedAt,
          probeEngineEndpoint: (subpath) => runPromise(handle.probeEngineJson(subpath)),
        }),
      catch: formatInkError,
    }).pipe(
      Effect.catch((message) =>
        Effect.succeed({
          generatedAt,
          overallStatus: "error" as const,
          error: message,
        }),
      ),
    );
    return HttpServerResponse.jsonUnsafe(report, { headers: NO_STORE });
  });

  const handleRestart = Effect.fn("ink.http.handleRestart")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const denied = yield* authorizeSession(auth, request, writeScope(request));
    if (denied) return denied;
    const nextStatus = yield* handle.restart();
    return HttpServerResponse.jsonUnsafe(nextStatus, { headers: NO_STORE });
  });

  /** Interactive joints of the open model; always 200 once authenticated (failures answer `ok: false`). */
  const handleJoints = Effect.fn("ink.http.handleJoints")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const denied = yield* authorizeSession(auth, request, null);
    if (denied) return denied;
    const result = yield* handle.proxyJson("GET", "/state");
    const unavailable = (error: string): InkJointsResponse => ({
      ok: false,
      file: null,
      bundleRevision: null,
      joints: [],
      error,
    });
    const answer =
      result.status !== 200
        ? unavailable(
            handle.status().reason ?? `ink-engine state is unavailable (HTTP ${result.status}).`,
          )
        : yield* Effect.tryPromise({
            // A client that gave up (a newer edit) stops its check unless another still waits.
            try: (signal) =>
              joints.load({
                state: readJointsModelState(new TextDecoder().decode(result.body)),
                inkBin: handle.getToolbelt().inkBin ?? handle.status().inkCli,
                signal,
              }),
            catch: formatInkError,
          }).pipe(Effect.catch((message) => Effect.succeed(unavailable(message))));
    return HttpServerResponse.jsonUnsafe(answer, { headers: NO_STORE });
  });

  /**
   * `DELETE /params/sweep`: the timeline is the file's own again, at the previewed values. Its
   * body (the writing tab, and the model it was made against) lets the engine drop only that
   * tab's sweep, in that tab's order.
   */
  const handleDisarmSweep = Effect.fn("ink.http.handleDisarmSweep")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const denied = yield* authorizeSession(auth, request, writeScope(request));
    if (denied) return denied;
    const body = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
    return proxyResponse(
      yield* handle.proxyJson("DELETE", "/params/sweep", body.trim() ? body : undefined),
    );
  });

  const handleJsonPost = Effect.fn("ink.http.handleJsonPost")(function* (
    handle: EngineHandle,
    request: Request,
    subpath: string,
    scopedRoot?: string,
  ) {
    const denied = yield* authorizeSession(auth, request, writeScope(request));
    if (denied) return denied;
    if (subpath === "/viewer-control-reply") {
      const text = yield* request.text.pipe(Effect.orElseSucceed(() => "{}"));
      const settled = settleViewerControlReply(parseRecord(text));
      return HttpServerResponse.jsonUnsafe(
        { ok: settled },
        { status: settled ? 200 : 409, headers: NO_STORE },
      );
    }
    if (subpath === "/snapshot-reply") {
      // Match ink-engine's encoded image limit before forwarding. An early
      // engine disconnect can otherwise turn a size error into a generic 502.
      return yield* request.text.pipe(
        Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(24 * 1024 * 1024)),
        Effect.flatMap((body) => handle.proxyJson("POST", subpath, body)),
        Effect.map(proxyResponse),
        Effect.catch(HttpServerRespondable.toResponse),
      );
    }
    const body = yield* request.text.pipe(Effect.orElseSucceed(() => "{}"));
    if (subpath === "/project")
      return proxyResponse(yield* switchProject(handle, body, scopedRoot));
    if (subpath === "/open") {
      const parsed = parseRecord(body);
      let root = scopedRoot;
      if (!root) {
        // The default engine may have switched away from the folder it started in.
        const state = yield* handle.proxyJson("GET", "/state");
        if (state.status !== 200) return proxyResponse(state);
        root = readEngineModel(new TextDecoder().decode(state.body)).project ?? handle.projectRoot;
      }
      const file = resolveProjectPath(root, parsed?.file, "File");
      if (typeof file !== "string") return proxyResponse(file);
      return proxyResponse(yield* handle.proxyJson("POST", "/open", openBody(file, parsed)));
    }
    return proxyResponse(yield* handle.proxyJson("POST", subpath, body));
  });

  return {
    handleState,
    handleBundle,
    handleEvents,
    handleStatus,
    handleDiagnostics,
    handleRestart,
    handleJoints,
    handleDisarmSweep,
    handleJsonPost,
  };
}

/** Default-project routes under `/api/ink/*` for the engine handlers. */
export function makeEngineRoutes(deps: InkHttpDeps, h: EngineHandlers) {
  const { engine } = deps;
  return HttpRouter.addAll([
    HttpRouter.route("GET", "/api/ink/status", (r) => h.handleStatus(engine, r)),
    HttpRouter.route("GET", "/api/ink/diagnostics", (r) => h.handleDiagnostics(engine, r)),
    HttpRouter.route("POST", "/api/ink/restart", (r) => h.handleRestart(engine, r)),
    HttpRouter.route("GET", "/api/ink/state", (r) => h.handleState(engine, r)),
    HttpRouter.route("GET", "/api/ink/bundle", (r) => h.handleBundle(engine, r)),
    HttpRouter.route("GET", "/api/ink/events", (r) => h.handleEvents(engine, r)),
    HttpRouter.route("GET", "/api/ink/joints", (r) => h.handleJoints(engine, r)),
    HttpRouter.route("DELETE", "/api/ink/params/sweep", (r) => h.handleDisarmSweep(engine, r)),
    ...ENGINE_JSON_POST_ROUTES.map((subpath) =>
      HttpRouter.route("POST", `/api/ink${subpath}`, (r) => h.handleJsonPost(engine, r, subpath)),
    ),
  ]);
}
