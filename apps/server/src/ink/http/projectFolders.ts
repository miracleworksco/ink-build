// oxlint-disable effecttsgo/node-builtin-import -- Stores a small metadata snapshot under the server state directory.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { isRecord, writeFileAtomic } from "../inkUtil.ts";
import {
  authorizeSession,
  jsonError,
  NO_STORE,
  writeScope,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";

function parseFolders(value: unknown) {
  if (
    !isRecord(value) ||
    !Array.isArray(value.folders) ||
    !isRecord(value.assignments) ||
    Array.isArray(value.assignments)
  )
    return null;
  const folders: { id: string; name: string }[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const entry of value.folders) {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" ||
      !/^[\w-]{1,100}$/.test(entry.id) ||
      ids.has(entry.id) ||
      typeof entry.name !== "string"
    )
      return null;
    const name = entry.name.trim();
    if (!name || name.length > 80 || names.has(name.toLowerCase())) return null;
    names.add(name.toLowerCase());
    ids.add(entry.id);
    folders.push({ id: entry.id, name });
  }
  const assignments: Record<string, string> = {};
  for (const [path, id] of Object.entries(value.assignments)) {
    if (typeof id !== "string" || !ids.has(id) || path.includes("\0")) return null;
    const root = path
      .replaceAll("\\", "/")
      .replace(/\/+/g, "/")
      .replace(/^([A-Z]):/, (drive) => drive.toLowerCase())
      .replace(/(.)\/$/, "$1");
    if (!/^(\/|[a-z]:(\/|$))/.test(root) || root in assignments) return null;
    assignments[root] = id;
  }
  return { folders, assignments };
}

function readFolders(file: string) {
  if (!NodeFS.existsSync(file)) return { folders: [], assignments: {} };
  return parseFolders(JSON.parse(NodeFS.readFileSync(file, "utf8")));
}

const endpoint = "/api/ink/project-folders";
export const handleProjectFolders = Effect.fn("ink.http.projectFolders")(function* (
  auth: InkHttpDeps["auth"],
  stateDir: string,
  request: Request,
) {
  const denied = yield* authorizeSession(
    auth,
    request,
    writeScope(request, AuthSettingsWriteScope),
  );
  if (denied) return denied;
  const file = NodePath.join(stateDir, "ink-project-folders.json");
  const body =
    request.method === "PUT" ? yield* request.json.pipe(Effect.orElseSucceed(() => null)) : null;
  return processFolders(file, request.method, body);
});

function processFolders(file: string, method: string, body: unknown) {
  const failure = (status: number) => jsonError(status, "Could not process project folders.");
  try {
    const current = readFolders(file);
    if (!current) return failure(500);
    if (method === "GET") return HttpServerResponse.jsonUnsafe(current, { headers: NO_STORE });
    const next = parseFolders(body);
    if (!next) return failure(400);
    // A stale PWA tab must not overwrite edits made on desktop while it was asleep.
    if (
      isRecord(body) &&
      "previous" in body &&
      JSON.stringify(body.previous) !== JSON.stringify(current)
    )
      return failure(409);
    writeFileAtomic(file, JSON.stringify(next), { mode: 0o600 });
    return HttpServerResponse.jsonUnsafe(next, { headers: NO_STORE });
  } catch {
    return failure(500);
  }
}

export function makeProjectFolderRoutes({ auth, config }: InkHttpDeps) {
  const handle = (request: Request) => handleProjectFolders(auth, config.stateDir, request);
  return HttpRouter.addAll([
    HttpRouter.route("GET", endpoint, handle),
    HttpRouter.route("PUT", endpoint, handle),
  ]);
}
