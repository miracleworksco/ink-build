// oxlint-disable effecttsgo/node-builtin-import -- Gzips plain (pre-`framed`) `/bundle` frames with node:zlib.
/** Engine lifecycle and scene routes: status, diagnostics, restart, state, bundle, events, joints and JSON proxies. */
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";

import { isSameMachineRequest } from "../../auth/utils.ts";
import { resolveBenchPath } from "../benchStore.ts";
import { collectInkDiagnostics } from "../diagnostics.ts";
import { viewerEngineMissing } from "../engine/spawn.ts";
import { BUNDLE_REVISION_HEADER, ENGINE_INSTANCE_HEADER } from "../engine/types.ts";
import { canonicalizePath, formatInkError, isPathInsideDir, isRecord } from "../inkUtil.ts";
import { readJointsModelState, type InkJointsResponse } from "../joints.ts";
import { readEngineModel } from "../procurement.ts";
import { listProjectModels } from "../projectsHome.ts";
import { settleViewerControlReply } from "../viewerControl.ts";
import {
  NO_STORE,
  proxyResponse,
  queryParams,
  requireAuthenticatedSession,
  unauthorized,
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

function acceptsGzip(header: string): boolean {
  for (const part of header.split(",")) {
    const [token, ...params] = part.split(";").map((s) => s.trim().toLowerCase());
    if (token !== "gzip") continue;
    const qParam = params.find((p) => p.startsWith("q="));
    if (!qParam) return true;
    const q = Number(qParam.slice(2));
    return Number.isFinite(q) && q > 0;
  }
  return false;
}

/** POST routes forwarded verbatim (JSON body in, engine JSON out) to the same engine subpath. */
export const ENGINE_JSON_POST_ROUTES = [
  "/open",
  "/project",
  "/camera",
  "/select",
  "/inspect",
  "/snapshot-reply",
  "/command-reply",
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

const openBody = (file: string) => JSON.stringify({ file });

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
    const candidate = NodePath.resolve(projectRoot, entry.path.trim());
    if (isPathInsideDir(projectRoot, candidate)) return entry.path.trim();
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
) {
  const switched = yield* handle.proxyJson("POST", "/project", body);
  if (switched.status !== 200) return switched;
  const request = parseRecord(body);
  if (typeof request?.project !== "string") return switched;
  const state = parseRecord(new TextDecoder().decode(switched.body));
  if (!state) return switched;

  const openPath = openModelPathInState(state, request.project);
  const explicitModel = typeof request.model === "string" ? request.model.trim() : "";
  if (explicitModel) {
    const resolvedExplicit = NodePath.resolve(request.project, explicitModel);
    if (openPath && canonicalizePath(openPath) === canonicalizePath(resolvedExplicit)) {
      return switched;
    }
    const opened = yield* handle.proxyJson("POST", "/open", openBody(explicitModel));
    return opened.status === 200 ? opened : switched;
  }

  if (request.autoOpen === false) return switched;
  if (openPath && isPathInsideDir(request.project, openPath)) return switched;
  const primary =
    listProjectModels(request.project)[0]?.path ??
    firstCatalogModelInProject(state, request.project);
  if (!primary) return switched;
  const opened = yield* handle.proxyJson("POST", "/open", openBody(primary));
  return opened.status === 200 ? opened : switched;
});

export function makeEngineHandlers(deps: InkHttpDeps) {
  const { auth, config, platform, arch, procurement, joints } = deps;

  const handleState = Effect.fn("ink.http.handleState")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const authenticated = yield* requireAuthenticatedSession(auth, request);
    if (!authenticated) return unauthorized();
    const result = yield* handle.proxyJson("GET", "/state");
    if (result.status === 200) {
      const status = handle.status();
      const model = readEngineModel(new TextDecoder().decode(result.body));
      const project = model.project ?? status.project;
      if (status.available && status.inkCli && model.fileAbs) {
        procurement.prewarm({
          ...model,
          inkCli: status.inkCli,
          project,
          engineInstance: result.engineInstance ?? null,
          benchPath: resolveBenchPath({ projectRoot: project }),
        });
      }
    }
    return proxyResponse(result);
  });

  const handleBundle = Effect.fn("ink.http.handleBundle")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const authenticated = yield* requireAuthenticatedSession(auth, request);
    if (!authenticated) return unauthorized();
    const sameMachine = isSameMachineRequest(request);
    const result = yield* handle.proxyJson(
      "GET",
      engineBundlePath(queryParams(request), sameMachine),
    );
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
    const acceptEncoding = request.headers["accept-encoding"] ?? "";
    if (
      !sameMachine &&
      result.status === 200 &&
      acceptsGzip(acceptEncoding) &&
      isPlainBundleFrame(result.body)
    ) {
      const compressed = yield* Effect.tryPromise({
        try: () => gzipAsync(result.body, { level: 1 }),
        catch: () => result.body,
      }).pipe(Effect.orElseSucceed(() => null));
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
    const authenticated = yield* requireAuthenticatedSession(auth, request);
    if (!authenticated) return unauthorized();
    const stream = yield* handle.openEventsStream();
    if (!stream) {
      return HttpServerResponse.jsonUnsafe(
        { error: handle.status().reason ?? "ink-engine is not available" },
        { status: 503, headers: NO_STORE },
      );
    }
    return HttpServerResponse.stream(stream, {
      contentType: "text/event-stream",
      headers: {
        "cache-control": "no-store, no-transform",
        "x-accel-buffering": "no",
      },
    });
  });

  const handleStatus = Effect.fn("ink.http.handleStatus")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const authenticated = yield* requireAuthenticatedSession(auth, request);
    if (!authenticated) return unauthorized();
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
    const authenticated = yield* requireAuthenticatedSession(auth, request);
    if (!authenticated) return unauthorized();
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    const now = yield* DateTime.now;
    const generatedAt = DateTime.formatIso(now);
    const report = yield* Effect.tryPromise({
      try: () =>
        collectInkDiagnostics({
          snapshot: handle.getDiagnosticsSnapshot(),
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
    const authenticated = yield* requireAuthenticatedSession(auth, request);
    if (!authenticated) return unauthorized();
    const nextStatus = yield* handle.restart();
    return HttpServerResponse.jsonUnsafe(nextStatus, { headers: NO_STORE });
  });

  /** Interactive joints of the open model; always 200 once authenticated (failures answer `ok: false`). */
  const handleJoints = Effect.fn("ink.http.handleJoints")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const authenticated = yield* requireAuthenticatedSession(auth, request);
    if (!authenticated) return unauthorized();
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
            try: () =>
              joints.load({
                state: readJointsModelState(new TextDecoder().decode(result.body)),
                inkBin: handle.getToolbelt().inkBin ?? handle.status().inkCli,
              }),
            catch: formatInkError,
          }).pipe(Effect.catch((message) => Effect.succeed(unavailable(message))));
    return HttpServerResponse.jsonUnsafe(answer, { headers: NO_STORE });
  });

  const handleJsonPost = Effect.fn("ink.http.handleJsonPost")(function* (
    handle: EngineHandle,
    request: Request,
    subpath: string,
  ) {
    const authenticated = yield* requireAuthenticatedSession(auth, request);
    if (!authenticated) return unauthorized();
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
    return proxyResponse(
      yield* subpath === "/project"
        ? switchProject(handle, body)
        : handle.proxyJson("POST", subpath, body),
    );
  });

  return {
    handleState,
    handleBundle,
    handleEvents,
    handleStatus,
    handleDiagnostics,
    handleRestart,
    handleJoints,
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
    ...ENGINE_JSON_POST_ROUTES.map((subpath) =>
      HttpRouter.route("POST", `/api/ink${subpath}`, (r) => h.handleJsonPost(engine, r, subpath)),
    ),
  ]);
}
