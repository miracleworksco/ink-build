// oxlint-disable effecttsgo/node-builtin-import -- Streams the reference files directly off disk.
/** `/api/ink/reference` routes: lists and streams blueprints a project keeps in `reference/` or `tdp/`. */
import * as NodePath from "node:path";

import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { openStoredFile } from "../exportFiles.ts";
import { isDir } from "../inkUtil.ts";
import { listReferenceFiles, resolveReferenceFile } from "../referenceFolder.ts";
import {
  authorizeSession,
  jsonError,
  NO_STORE,
  queryParams,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";
import { serveStoredFile } from "./overlaysAndExport.ts";

function parseRoot(request: Request): string | null {
  const raw = queryParams(request).get("root");
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0") || !NodePath.isAbsolute(trimmed)) return null;
  return NodePath.resolve(trimmed);
}

export const handleReferenceList = Effect.fn("ink.http.referenceList")(function* (
  deps: Pick<InkHttpDeps, "auth">,
  request: Request,
) {
  // `root` may name any folder on the host, so this is a disk read like browsing the filesystem.
  const denied = yield* authorizeSession(deps.auth, request, AuthFilesystemReadScope);
  if (denied) return denied;
  const root = parseRoot(request);
  if (!root) {
    return jsonError(400, "Expected an absolute `root` folder.");
  }
  if (!isDir(root)) {
    return HttpServerResponse.jsonUnsafe({ files: [] }, { status: 200, headers: NO_STORE });
  }
  const files = listReferenceFiles(root);
  return HttpServerResponse.jsonUnsafe({ files }, { status: 200, headers: NO_STORE });
});

export const handleReferenceFile = Effect.fn("ink.http.referenceFile")(function* (
  deps: Pick<InkHttpDeps, "auth">,
  request: Request,
) {
  const denied = yield* authorizeSession(deps.auth, request, AuthFilesystemReadScope);
  if (denied) return denied;
  const root = parseRoot(request);
  if (!root) return HttpServerResponse.empty({ status: 400 });
  const relPath = queryParams(request).get("path");
  if (!relPath) return HttpServerResponse.empty({ status: 400 });
  const resolved = resolveReferenceFile(root, relPath);
  if (!resolved) return HttpServerResponse.empty({ status: 404 });
  // SVG gets the same sandboxing CSP as an exported drawing, so a planted file cannot script.
  return yield* Effect.scoped(
    serveStoredFile(
      { openStoredFile },
      {
        absPath: resolved.absPath,
        filename: NodePath.basename(resolved.absPath),
        contentType: resolved.contentType,
        openInline: true,
      },
    ),
  );
});

export function makeReferenceRoutes(deps: InkHttpDeps) {
  return HttpRouter.addAll([
    HttpRouter.route("GET", "/api/ink/reference", (request) => handleReferenceList(deps, request)),
    HttpRouter.route("GET", "/api/ink/reference/file", (request) =>
      handleReferenceFile(deps, request),
    ),
  ]);
}
