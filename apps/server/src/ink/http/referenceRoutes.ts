// oxlint-disable effecttsgo/node-builtin-import -- Streams the reference files directly off disk.
/** `/api/ink/reference` routes: lists and streams blueprints a project keeps in `reference/` or `tdp/`. */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { isDir } from "../inkUtil.ts";
import { listReferenceFiles, resolveReferenceFile } from "../referenceFolder.ts";
import {
  NO_STORE,
  queryParams,
  requireAuthenticatedSession,
  unauthorized,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";

/**
 * SVG runs inline script by default: a planted file could steal the session's origin. Served with
 * sandboxing and `X-Content-Type-Options: nosniff` so an image viewer renders the shape without
 * giving it the rest of the page's capabilities.
 */
const SVG_SECURITY_HEADERS = {
  "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
  "x-content-type-options": "nosniff",
} as const;

const PDF_INLINE_HEADERS = {
  "x-content-type-options": "nosniff",
} as const;

function statSize(path: string): number | null {
  try {
    return NodeFS.statSync(path).size;
  } catch {
    return null;
  }
}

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
  if (!(yield* requireAuthenticatedSession(deps.auth, request))) return unauthorized();
  const root = parseRoot(request);
  if (!root) {
    return HttpServerResponse.jsonUnsafe(
      { error: "Expected an absolute `root` folder." },
      { status: 400, headers: NO_STORE },
    );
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
  if (!(yield* requireAuthenticatedSession(deps.auth, request))) return unauthorized();
  const root = parseRoot(request);
  if (!root) return HttpServerResponse.empty({ status: 400 });
  const relPath = queryParams(request).get("path");
  if (!relPath) return HttpServerResponse.empty({ status: 400 });
  const resolved = resolveReferenceFile(root, relPath);
  if (!resolved) return HttpServerResponse.empty({ status: 404 });
  const size = statSize(resolved.absPath);
  if (size === null) return HttpServerResponse.empty({ status: 404 });
  const filename = NodePath.basename(resolved.absPath).replace(/["\\\r\n]/g, "_");
  const extraHeaders =
    resolved.contentType === "image/svg+xml"
      ? SVG_SECURITY_HEADERS
      : resolved.kind === "pdf"
        ? PDF_INLINE_HEADERS
        : {};
  const headers = {
    ...NO_STORE,
    "content-length": String(size),
    "content-disposition": `inline; filename="${filename}"`,
    ...extraHeaders,
  };
  const body = Stream.fromReadableStream({
    evaluate: () =>
      NodeStream.Readable.toWeb(
        NodeFS.createReadStream(resolved.absPath),
      ) as ReadableStream<Uint8Array>,
    onError: (cause) => cause,
  });
  return HttpServerResponse.stream(body, { contentType: resolved.contentType, headers });
});

export function makeReferenceRoutes(deps: InkHttpDeps) {
  return HttpRouter.addAll([
    HttpRouter.route("GET", "/api/ink/reference", (request) => handleReferenceList(deps, request)),
    HttpRouter.route("GET", "/api/ink/reference/file", (request) =>
      handleReferenceFile(deps, request),
    ),
  ]);
}
