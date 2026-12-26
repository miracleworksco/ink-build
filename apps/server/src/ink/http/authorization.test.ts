// oxlint-disable effecttsgo/node-builtin-import -- Builds throwaway state and project folders.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import { EMPTY_TOOLBELT } from "../engine/spawn.ts";
import type {
  InkEngineServiceShape,
  InkEngineStatus,
  InkProjectEngineHandle,
  InkProxyRequest,
} from "../engine/types.ts";
import { makeInkHttpLayer } from "../http.ts";
import { InkEngineService } from "../InkEngineService.ts";
import {
  createTempDirTracker,
  inkTestProcessRunnerLayer,
  ownerSession,
  readOnlySession,
} from "../testHelpers.ts";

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

function makeHost() {
  const base = makeTempDir();
  const stateDir = NodePath.join(base, "state");
  const project = NodePath.join(base, "project");
  NodeFS.mkdirSync(stateDir, { recursive: true });
  NodeFS.mkdirSync(NodePath.join(project, "reference"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(project, "reference", "sheet.png"), "PNG");
  const engine = recordingEngine(project);
  const sessions: Record<string, unknown> = { [OWNER]: ownerSession, [READ_ONLY]: readOnlySession };
  const layer = makeInkHttpLayer({
    homeDir: base,
    resolveProjectRoot: (id) => Effect.succeed(id === "proj" ? project : null),
    share: { resolveCloud: () => null },
    publish: { resolveCloud: () => null },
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
      ),
    ),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(layer, { disableLogger: true });
  disposers.push(dispose);
  const send = (route: Route, authorization?: string) => {
    const [method, path, body] = route;
    const headers = new Headers({ "content-type": "application/json" });
    if (authorization) headers.set("authorization", authorization);
    return handler(
      new Request(`http://localhost${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  };
  return { send, base, stateDir, project, calls: engine.calls };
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
    expect(refused(await statuses((route) => host.send(route, OWNER), READS))).toEqual([]);
    expect(refused(await statuses((route) => host.send(route, READ_ONLY), READS))).toEqual([]);
  });
});
