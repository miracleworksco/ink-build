// oxlint-disable effecttsgo/node-builtin-import -- Checks persistence and project contents in a temporary directory.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { createTempDirTracker, ownerSession } from "../testHelpers.ts";
import { handleProjectFolders } from "./projectFolders.ts";
import type { InkHttpDeps } from "./shared.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-folders-");
afterEach(cleanup);
const empty = { folders: [], assignments: {} };
const folder = { id: "cut", name: "OSH Cut" };
function request(dir: string, body?: unknown, authenticated = true) {
  const auth = {
    getSessionState: () => Effect.succeed(authenticated ? ownerSession : { authenticated }),
  } as unknown as InkHttpDeps["auth"];
  const req = HttpServerRequest.fromWeb(
    new Request(
      "http://localhost/api/ink/project-folders",
      body === undefined ? {} : { method: "PUT", body: JSON.stringify(body) },
    ),
  );
  return handleProjectFolders(auth, dir, req).pipe(
    Effect.map((response) => HttpServerResponse.toWeb(response)),
  );
}
it.effect("persists normalized assignments and deletes only metadata", () =>
  Effect.gen(function* () {
    const dir = makeTempDir();
    const project = NodePath.join(dir, "part.ink");
    NodeFS.writeFileSync(project, "keep");
    const get = () =>
      request(dir).pipe(Effect.flatMap((response) => Effect.promise(() => response.json())));
    expect(yield* get()).toEqual(empty);
    const root = dir.replaceAll("\\", "/").replace(/^[A-Z]:/, (drive) => drive.toLowerCase());
    expect(
      (yield* request(dir, { folders: [folder], assignments: { [dir + "/"]: folder.id } })).status,
    ).toBe(200);
    expect(yield* get()).toEqual({ folders: [folder], assignments: { [root]: folder.id } });
    expect((yield* request(dir, { ...empty, previous: empty })).status).toBe(409);
    expect((yield* request(dir, empty)).status).toBe(200);
    expect(yield* get()).toEqual(empty);
    expect(NodeFS.readFileSync(project, "utf8")).toBe("keep");
  }),
);
it.effect("requires authentication and rejects invalid snapshots", () =>
  Effect.gen(function* () {
    const dir = makeTempDir();
    expect((yield* request(dir, undefined, false)).status).toBe(401);
    expect((yield* request(dir, empty, false)).status).toBe(401);
    for (const body of [
      null,
      {},
      { ...empty, folders: [folder, folder] },
      { ...empty, folders: [{ ...folder, name: " " }] },
      { ...empty, assignments: { "/x": "missing" } },
      { folders: [folder], assignments: { relative: "cut" } },
    ]) {
      expect((yield* request(dir, body)).status).toBe(400);
    }
    expect(NodeFS.readdirSync(dir)).toEqual([]);
  }),
);
