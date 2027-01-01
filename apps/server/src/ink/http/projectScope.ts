/** `/api/ink/p/:projectId/*`: the same domain handlers, routed to that project's isolated engine. */
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { ENGINE_JSON_POST_ROUTES, type EngineHandlers } from "./engineRoutes.ts";
import type { makePrintRoutes } from "./printRoutes.ts";
import type { OverlayExportHandlers } from "./overlaysAndExport.ts";
import type { InkPublishHandlers } from "./publishRoutes.ts";
import type { InkShareHandlers } from "./shareRoutes.ts";
import type { makeSyncRoutes } from "./syncRoutes.ts";
import {
  decodeSingleSegment,
  jsonError,
  parseProjectScopedInkPath,
  authorizeSession,
  type EngineHandle,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";

/** Signed-asset routes authorize by signature, so they may 404 an unknown project without a session. */
const SIGNED_GET_ROUTES = new Set(["/part-thumbnail", "/export/artifact", "/export/file"]);
const JSON_POST_ROUTES = new Set<string>(ENGINE_JSON_POST_ROUTES);

type ScopedRoute = (
  handle: EngineHandle,
  projectId: string,
  request: Request,
) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, Scope.Scope>;

export function makeProjectScopedDispatcher(
  deps: InkHttpDeps,
  engineHandlers: EngineHandlers,
  h: OverlayExportHandlers,
  print: ReturnType<typeof makePrintRoutes>["handle"],
  shareHandlers: InkShareHandlers,
  publishHandlers: InkPublishHandlers,
  sync: Effect.Success<ReturnType<typeof makeSyncRoutes>>["project"],
) {
  const { auth, engine, resolveProjectRoot } = deps;
  const e = engineHandlers;

  const exactGet: Record<string, ScopedRoute> = {
    "/status": (handle, _id, r) => e.handleStatus(handle, r),
    "/diagnostics": (handle, _id, r) => e.handleDiagnostics(handle, r),
    "/state": (handle, _id, r) => e.handleState(handle, r),
    "/bundle": (handle, _id, r) => e.handleBundle(handle, r),
    "/events": (handle, _id, r) => e.handleEvents(handle, r),
    "/joints": (handle, _id, r) => e.handleJoints(handle, r),
    "/overlays/available": (handle, _id, r) => h.overlaysAvailable(handle, r),
    "/export/options": (handle, id, r) => h.exportOptions(handle, id, r),
    "/export/artifact": (handle, id, r) => h.exportArtifact(handle, id, r),
    "/export/file": (handle, id, r) => h.exportFile(handle, id, r),
    "/step": (handle, id, r) => h.stepFiles(handle, id, r),
    "/bom": (handle, id, r) => h.bom(handle, id, r),
    "/part-thumbnail": (handle, id, r) => h.partThumbnail(handle, id, r),
    "/publish": (handle, _id, r) => publishHandlers.preview(handle, r),
  };

  const exactPost: Record<string, ScopedRoute> = {
    "/restart": (handle, _id, r) => e.handleRestart(handle, r),
    "/overlay": (handle, _id, r) => h.overlayPost(handle, r),
    "/overlays/clear": (handle, _id, r) => h.overlaysClear(handle, r),
    "/overlays/verify": (handle, _id, r) => h.overlaysVerify(handle, r),
    "/overlays/solve": (handle, _id, r) => h.overlaysSolve(handle, r),
    "/overlays/cancel": (handle, _id, r) => h.overlaysCancel(handle, r),
    "/checks/require": (handle, _id, r) => h.checksRun(handle, r, "require"),
    "/checks/motion": (handle, _id, r) => h.checksRun(handle, r, "motion"),
    "/export/run": (handle, id, r) => h.exportRun(handle, id, r),
    "/step": (handle, id, r) => h.stepImport(handle, id, r),
    "/buy/plan": (handle, id, r) => h.buyPlan(handle, id, r),
    "/buy/export": (handle, id, r) => h.buyExport(handle, id, r),
    "/share": (handle, _id, r) => shareHandlers.createShare(handle, r),
    "/publish": (handle, _id, r) => publishHandlers.publish(handle, r),
    "/publish/git": (handle, _id, r) => publishHandlers.setUpGit(handle, r),
  };

  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const parsed = parseProjectScopedInkPath(request.url);
    if (!parsed) {
      return jsonError(400, "Invalid project-scoped Ink path.");
    }
    const { projectId, subPath } = parsed;
    const method = request.method;
    // Sync authorizes before looking up the workspace and needs no running viewer.
    if (subPath === "/sync") return yield* sync(request, projectId);
    const workspaceRoot = yield* resolveProjectRoot(projectId);
    if (!workspaceRoot) {
      // Verify session before leaking project existence on non-signed routes.
      if (!(method === "GET" && SIGNED_GET_ROUTES.has(subPath))) {
        const denied = yield* authorizeSession(auth, request, null);
        if (denied) return denied;
      }
      return jsonError(404, `Unknown project: ${projectId}`);
    }
    const handle = engine.forProject(workspaceRoot);
    if (subPath.startsWith("/print/")) {
      return yield* print(
        handle,
        projectId,
        request,
        subPath.slice("/print/".length),
        workspaceRoot,
      );
    }
    const projectPrefix = `/api/ink/p/${encodeURIComponent(projectId)}`;
    const overlayPrefix = `${projectPrefix}/overlay/`;
    const snapshotPrefix = `${projectPrefix}/snapshot-bundle/`;

    if (method === "GET") {
      const route = exactGet[subPath];
      if (route) return yield* route(handle, projectId, request);
      if (subPath.startsWith("/overlay/"))
        return yield* h.overlayGet(handle, request, overlayPrefix);
      if (subPath.startsWith("/snapshot-bundle/")) {
        return yield* h.snapshotBundle(handle, request, snapshotPrefix);
      }
    }

    if (method === "POST") {
      const route = exactPost[subPath];
      if (route) return yield* route(handle, projectId, request);
      if (JSON_POST_ROUTES.has(subPath))
        return yield* e.handleJsonPost(handle, request, subPath, handle.projectRoot);
      if (subPath.startsWith("/overlay/")) {
        return yield* h.overlayPostSubpath(handle, request, overlayPrefix);
      }
    }

    if (method === "DELETE") {
      if (subPath === "/params/sweep") return yield* e.handleDisarmSweep(handle, request);
      if (subPath === "/overlay") return yield* h.overlaysClear(handle, request);
      if (subPath.startsWith("/overlay/")) {
        return yield* h.overlayDelete(handle, request, overlayPrefix);
      }
      if (subPath.startsWith("/share/")) {
        return yield* shareHandlers.deleteShare(
          request,
          decodeSingleSegment(subPath.slice("/share/".length)),
        );
      }
    }

    return HttpServerResponse.empty({ status: 404 });
  });
}
