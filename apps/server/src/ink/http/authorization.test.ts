// oxlint-disable effecttsgo/node-builtin-import -- Builds throwaway state and project folders.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { EMPTY_TOOLBELT } from "../engine/spawn.ts";
import type {
  InkEngineServiceShape,
  InkEngineStatus,
  InkProjectEngineHandle,
  InkProxyRequest,
} from "../engine/types.ts";
import { makeInkHttpLayer } from "../http.ts";
import { INK_CLOUD_TOKEN_HEADER } from "../inkCloud.ts";
import { InkEngineService } from "../InkEngineService.ts";
import {
  createTempDirTracker,
  inkTestProcessRunnerLayer,
  ownerSession,
  readOnlySession,
} from "../testHelpers.ts";
import type { InkCloudRequestOptions } from "./shared.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-http-authz-");
const disposers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (disposers.length > 0) await disposers.pop()!();
  cleanup();
});

const OWNER = "Bearer owner";
const READ_ONLY = "Bearer read-only";

/** An engine that answers every call with `{}` and records each one, so a test can tell what reached it. */
function recordingEngine(root: string) {
  const calls: InkProxyRequest[] = [];
  const status = {
    available: false,
    bootState: "failed",
    mcpUrl: null,
    inkCli: null,
    project: root,
    reason: "test engine",
    binaryPath: null,
    engineVersion: null,
    startupMs: null,
    startupAttempts: 0,
    startedAt: null,
    lastError: null,
    lastErrorHint: null,
    stderrTail: [],
  } as unknown as InkEngineStatus;
  const answer = (request: InkProxyRequest) => {
    calls.push(request);
    return Effect.succeed({
      status: 200,
      contentType: "application/json",
      body: new TextEncoder().encode("{}"),
    });
  };
  const handle = (projectRoot: string): InkProjectEngineHandle => ({
    projectRoot,
    status: () => status,
    getToolbelt: () => EMPTY_TOOLBELT,
    probeEngineJson: () => Effect.succeed(null),
    restart: () => {
      calls.push({ method: "POST", subpath: "/restart" });
      return Effect.succeed(status);
    },
    getMcpServers: () => [],
    proxyRequest: answer,
    proxyJson: (method, subpath, body) =>
      answer({ method, subpath, ...(body === undefined ? {} : { body }) }),
    openEventsStream: () => Effect.succeed(null),
    publishEvent: () => 0,
    trackJob: () => () => undefined,
  });
  const service: InkEngineServiceShape = {
    ...handle(root),
    forProject: handle,
    activeProjectRoots: () => [],
    reapIdleProjects: () => 0,
  };
  return { service, calls };
}

function makeHost(sync: InkCloudRequestOptions = { env: { INK_CLOUD_API_URL: "off" } }) {
  const base = makeTempDir();
  const stateDir = NodePath.join(base, "state");
  const project = NodePath.join(base, "project");
  NodeFS.mkdirSync(stateDir, { recursive: true });
  NodeFS.mkdirSync(NodePath.join(project, "reference"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(project, "reference", "sheet.png"), "PNG");
  const engine = recordingEngine(project);
  const roots = new Map([["proj", project]]);
  const archivedThreads: Array<{
    projectId: string;
    worktreePath: string | null;
    activityRunStatus: string;
  }> = [];
  const sessions: Record<string, unknown> = { [OWNER]: ownerSession, [READ_ONLY]: readOnlySession };
  const layer = makeInkHttpLayer({
    homeDir: base,
    resolveProjectRoot: (id) => Effect.succeed(roots.get(id) ?? null),
    share: { resolveCloud: () => null },
    publish: { resolveCloud: () => null },
    sync,
    cloud: { resolveCloud: () => null, localCapabilities: null },
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        inkTestProcessRunnerLayer,
        Layer.succeed(
          EnvironmentAuth.EnvironmentAuth,
          EnvironmentAuth.EnvironmentAuth.of({
            getSessionState: (request: { readonly headers: Record<string, string | undefined> }) =>
              Effect.succeed(
                (sessions[request.headers.authorization ?? ""] ?? {
                  authenticated: false,
                }) as never,
              ),
          } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
        ),
        Layer.succeed(
          ServerConfig.ServerConfig,
          ServerConfig.ServerConfig.of({
            cwd: project,
            baseDir: base,
            stateDir,
          } as unknown as ServerConfig.ServerConfig["Service"]),
        ),
        Layer.succeed(InkEngineService, InkEngineService.of(engine.service)),
        Layer.succeed(ProjectionStoreV2, {
          getShellSnapshot: () => Effect.succeed({ threads: [], archivedThreads }),
        } as unknown as ProjectionStoreV2["Service"]),
      ),
    ),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(layer, { disableLogger: true });
  disposers.push(dispose);
  const send = (route: Route, authorization?: string, cloudToken?: string) => {
    const [method, path, body] = route;
    const headers = new Headers({ "content-type": "application/json" });
    if (authorization) headers.set("authorization", authorization);
    if (cloudToken) headers.set(INK_CLOUD_TOKEN_HEADER, cloudToken);
    return handler(
      new Request(`http://localhost${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  };
  return { send, base, stateDir, project, calls: engine.calls, roots, archivedThreads };
}

type Route = readonly [method: string, path: string, body?: unknown];

/** Every Ink route that changes, spends, publishes or reads arbitrary host paths. */
function protectedRoutes(base: string, project: string): Route[] {
  const root = encodeURIComponent(project);
  const engineChanges = [
    "/restart",
    "/open",
    "/project",
    "/camera",
    "/select",
    "/inspect",
    "/snapshot-reply",
    "/command-reply",
    "/viewer-control-reply",
    "/params",
    "/params/sweep",
    "/overlay",
    "/overlays/clear",
    "/overlay/witness-1/delete",
    "/overlay/witness-1/focus/w",
    "/overlays/verify",
    "/overlays/solve",
    "/overlays/cancel",
    "/checks/require",
    "/checks/motion",
    "/export/run",
    "/step",
    "/buy/plan",
    "/buy/export",
    "/share",
    "/publish",
    "/publish/git",
  ];
  return [
    ...engineChanges.map((path): Route => ["POST", `/api/ink${path}`, {}]),
    ...engineChanges.map((path): Route => ["POST", `/api/ink/p/proj${path}`, {}]),
    ["DELETE", "/api/ink/params/sweep"],
    ["DELETE", "/api/ink/p/proj/params/sweep"],
    ["DELETE", "/api/ink/overlay"],
    ["DELETE", "/api/ink/overlay/witness-1"],
    ["DELETE", "/api/ink/share/abc123"],
    ["DELETE", "/api/ink/p/proj/overlay"],
    ["DELETE", "/api/ink/p/proj/overlay/witness-1"],
    ["DELETE", "/api/ink/p/proj/share/abc123"],
    ["GET", "/api/ink/publish"],
    ["GET", "/api/ink/p/proj/publish"],
    ["GET", "/api/ink/cloud/sync"],
    ["GET", "/api/ink/cloud/projects"],
    ["POST", "/api/ink/home/open-cloud", {}],
    ["GET", "/api/ink/sync"],
    ["POST", "/api/ink/sync", { action: "auto" }],
    ["GET", "/api/ink/p/proj/sync"],
    ["GET", "/api/ink/p/missing/sync"],
    ["POST", "/api/ink/p/proj/sync", { action: "auto" }],
    ["POST", "/api/ink/cloud/username", { username: "pwned" }],
    ["POST", "/api/ink/home/open-published", { owner: "pwned", project: "x", release: 1 }],
    ["POST", "/api/ink/home/create-project", { name: "Pwned", parentDir: base }],
    ["POST", "/api/ink/home/copy-example", { exampleId: "x", parentDir: base }],
    ["POST", "/api/ink/home/reveal", { path: project }],
    ["POST", "/api/ink/home/projects", { roots: ["/etc", project] }],
    ["GET", `/api/ink/reference?root=${root}`],
    ["GET", `/api/ink/reference/file?root=${root}&path=reference%2Fsheet.png`],
    ["GET", `/api/ink/model-thumbnail?path=${encodeURIComponent("/etc/model.ink")}`],
    ["GET", "/api/ink/diagnostics"],
    ["GET", "/api/ink/p/proj/diagnostics"],
    [
      "PUT",
      "/api/ink/project-folders",
      { folders: [{ id: "f", name: "Pwned" }], assignments: { [project]: "f" } },
    ],
    ["POST", "/api/ink/shop-profile", { action: "set", profile: { altitude: 1 } }],
  ];
}

/** Model, preview and status reads a read-only session keeps. */
const READS: Route[] = [
  ["GET", "/api/ink/status"],
  ["GET", "/api/ink/state"],
  ["GET", "/api/ink/bundle"],
  ["GET", "/api/ink/joints"],
  ["GET", "/api/ink/overlays/available"],
  ["GET", "/api/ink/overlay/witness-1"],
  ["GET", "/api/ink/export/options"],
  ["GET", "/api/ink/bom"],
  ["GET", "/api/ink/home/defaults"],
  ["GET", "/api/ink/home/discovered"],
  ["GET", "/api/ink/project-folders"],
  ["GET", "/api/ink/shop-profile"],
  ["GET", "/api/ink/p/proj/status"],
  ["GET", "/api/ink/p/proj/state"],
  ["GET", "/api/ink/p/proj/bom"],
];

const statuses = async (send: (route: Route) => Promise<Response>, routes: Route[]) => {
  const answers: Record<string, number> = {};
  for (const route of routes) answers[`${route[0]} ${route[1]}`] = (await send(route)).status;
  return answers;
};

describe("Ink HTTP authorization", () => {
  it("refuses every change, spend, publish and host-path read to a read-only session", async () => {
    const host = makeHost();
    const routes = protectedRoutes(host.base, host.project);
    const answers = await statuses((route) => host.send(route, READ_ONLY), routes);
    expect(answers).toEqual(Object.fromEntries(Object.keys(answers).map((key) => [key, 403])));
    // Nothing reached the engine or the disk.
    expect(host.calls).toEqual([]);
    expect(NodeFS.existsSync(NodePath.join(host.base, "Pwned"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(host.stateDir, "ink-project-folders.json"))).toBe(false);
    expect(NodeFS.readdirSync(host.base).toSorted()).toEqual(["project", "state"]);
  });

  it("still answers 401 without a session", async () => {
    const host = makeHost();
    const routes = [...protectedRoutes(host.base, host.project), ...READS];
    const answers = await statuses((route) => host.send(route), routes);
    expect(answers).toEqual(Object.fromEntries(Object.keys(answers).map((key) => [key, 401])));
  });

  it("lets the owner through every route and a read-only session through reads", async () => {
    const host = makeHost();
    const routes = protectedRoutes(host.base, host.project);
    const refused = (answers: Record<string, number>) =>
      Object.entries(answers).filter(([, status]) => status === 401 || status === 403);
    const owned = await statuses((route) => host.send(route, OWNER), routes);
    expect(refused(owned)).toEqual([]);
    // Wired up, and stopped only by this host having no Ink Cloud.
    for (const route of ["GET /api/ink/publish", "POST /api/ink/p/proj/publish"])
      expect(owned[route]).toBe(503);
    expect(owned["POST /api/ink/home/open-published"]).toBe(503);
    expect(owned["GET /api/ink/cloud/projects"]).toBe(503);
    expect(owned["GET /api/ink/p/missing/sync"]).toBe(404);
    expect(refused(await statuses((route) => host.send(route, OWNER), READS))).toEqual([]);
    expect(refused(await statuses((route) => host.send(route, READ_ONLY), READS))).toEqual([]);
  });
});

describe("Ink HTTP project sync", () => {
  const env = { INK_CLOUD_API_URL: "https://cloud.example" };
  const owner = { installationId: "05865448-ad77-4221-8051-154cb8586dbb", accountId: "23" };
  const limits = { bytes: 1024, files: 5 };

  it("reads status locally and previews just the selected folder with each caller’s sign-in", async () => {
    const callers: (string | null)[] = [];
    const host = makeHost({
      env,
      fetch: async (input, init) => {
        if (String(input).endsWith("/installation")) return Response.json(owner);
        callers.push(new Headers(init?.headers).get("authorization"));
        return Response.json({ ...owner, projects: [], limits });
      },
    });
    const other = NodePath.join(host.base, "other");
    NodeFS.mkdirSync(other);
    NodeFS.writeFileSync(NodePath.join(other, "other.ink"), "(part other)");
    NodeFS.writeFileSync(NodePath.join(host.project, "main.ink"), "(part main)");
    host.roots.set("second project", other);
    const scoped = "/api/ink/p/second%20project/sync";
    const config = await host.send(["GET", "/api/ink/cloud/sync"], OWNER);
    expect(await config.json()).toEqual({ managed: false, configured: true });
    const local = await host.send(["GET", scoped], OWNER);
    expect(local.headers.get("cache-control")).toBe("no-store");
    expect(await local.json()).toEqual({
      configured: true,
      managed: false,
      linked: false,
      state: "local",
    });
    const signedOut = await host.send(["GET", "/api/ink/cloud/projects"], OWNER);
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toMatchObject({ code: "signed-out" });
    expect(callers).toEqual([]);

    const list = await host.send(["GET", "/api/ink/cloud/projects"], OWNER, "first");
    expect(await list.json()).toMatchObject({ ...owner, projects: [], limits });
    const preview = await host.send(["POST", scoped, { action: "preview" }], OWNER, "second");
    expect(await preview.json()).toMatchObject({
      files: ["other.ink"],
      review: expect.any(String),
    });
    const main = await host.send(["POST", "/api/ink/sync", { action: "preview" }], OWNER, "third");
    expect(await main.json()).toMatchObject({ files: ["main.ink"] });
    expect(callers).toEqual(["Bearer first", "Bearer second", "Bearer third"]);
    expect(host.calls).toEqual([]);
  });

  it("previews the chosen save without opening it and passes a stale review back as a conflict", async () => {
    const project = {
      id: "38",
      name: "hinge",
      save: 4,
      version: "v4",
      updated: "2026-12-25",
      release: 0,
      linked: true,
    };
    const head = { ...owner, project, limits };
    const snapshot = {
      ...head,
      save: 4,
      version: "v4",
      files: { "hinge.ink": "private" },
      excluded: [],
    };
    const requests: string[] = [];
    const host = makeHost({
      env,
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname;
        requests.push(init?.method ?? "GET");
        if (path.endsWith("/installation")) return Response.json(owner);
        if (path.endsWith("/projects/38")) return Response.json(head);
        if (path.endsWith("/projects/38/saves/4")) return Response.json(snapshot);
        return Response.json({}, { status: 404 });
      },
    });
    const path = "/api/ink/home/open-cloud";
    const choice = { ...owner, projectId: project.id, expectedSave: project.save };
    const preview = await host.send(["POST", path, choice], OWNER, "first");
    expect(await preview.json()).toEqual({
      name: "hinge",
      files: ["hinge.ink"],
      excluded: [],
      review: expect.any(String),
    });
    const stale = await host.send(["POST", path, { ...choice, confirm: "stale" }], OWNER, "first");
    expect(stale.status).toBe(409);
    expect(stale.headers.get("cache-control")).toBe("no-store");
    expect(await stale.json()).toMatchObject({ error: expect.any(String), code: "changed" });
    expect(new Set(requests)).toEqual(new Set(["GET"]));
    expect(NodeFS.readdirSync(host.base).toSorted()).toEqual(["project", "state"]);
  });

  it("rejects malformed actions before contacting Ink Cloud or changing files", async () => {
    let requests = 0;
    const host = makeHost({
      env,
      fetch: async () => {
        requests++;
        return Response.json({});
      },
    });
    const path = "/api/ink/p/proj/sync";
    const restore = { action: "restore", save: 1, expectedSave: 2 };
    const invalid: Route[] = [
      ["POST", path, null],
      ["POST", path, { action: "preview", root: host.base }],
      ["POST", path, { action: "link", projectId: "42", expectedSave: 1 }],
      ["POST", path, restore],
      ["POST", path, { ...restore, ...owner }],
      ["POST", path, { ...restore, installationId: owner.installationId, projectId: "38" }],
      ["POST", path, { ...restore, accountId: owner.accountId, projectId: "38" }],
      ["POST", path, { ...restore, ...owner, projectId: "38", save: 1.5 }],
      ["POST", path, { action: "resolve", choice: "overwrite", review: "ok" }],
      ["POST", "/api/ink/home/open-cloud", { projectId: "42", expectedSave: 1, confirm: true }],
    ];
    for (const route of invalid) {
      const response = await host.send(route, OWNER, "first");
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({ code: "invalid", error: expect.any(String) });
    }
    expect(requests).toBe(0);
    expect(NodeFS.readdirSync(host.stateDir)).toEqual([]);
  });

  it("pauses only the copy where an agent is working, even in an archived thread", async () => {
    const host = makeHost();
    const thread = {
      projectId: "proj",
      worktreePath: null as string | null,
      activityRunStatus: "running",
    };
    host.archivedThreads.push(thread);
    const post = async (body: unknown) => {
      const response = await host.send(["POST", "/api/ink/p/proj/sync", body], OWNER);
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await post({ action: "auto" })).toMatchObject({ state: "paused" });
    expect(await post({ action: "history" })).toMatchObject({ state: "paused" });
    expect(
      await post({ action: "restore", ...owner, projectId: "38", save: 1, expectedSave: 2 }),
    ).toMatchObject({ state: "paused" });
    thread.worktreePath = NodePath.join(host.base, "separate");
    expect(await post({ action: "auto" })).toMatchObject({ state: "local" });
  });
});
