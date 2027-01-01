// oxlint-disable effecttsgo/node-builtin-import -- Builds throwaway project folders for the switch tests.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";
import * as NodeZlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import type { InkProxyRequest, InkProxyResult } from "../engine/types.ts";
import { makeExportBridge } from "../export.ts";
import { scanProjectArtifacts } from "../exportFiles.ts";
import type { OverlayContext } from "../overlays.ts";
import { makeProcurementBridge, type ProcurementContext } from "../procurement.ts";
import { cliRun, createTempDirTracker, exportManifest, ownerSession } from "../testHelpers.ts";
import { engineBundlePath, makeEngineHandlers, switchProject } from "./engineRoutes.ts";
import { makeOverlayExportHandlers } from "./overlaysAndExport.ts";
import {
  overlayContext,
  procurementContext,
  type EngineHandle,
  type InkHttpDeps,
} from "./shared.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-switch-");
afterEach(cleanup);
afterEach(() => {
  vi.unstubAllEnvs();
});

const json = (status: number, body: unknown): InkProxyResult => ({
  status,
  contentType: "application/json",
  body: new TextEncoder().encode(JSON.stringify(body)),
});

/** An engine whose `/project` answers `state` and whose `/open` loads whatever it is given. */
function fakeEngine(state: Record<string, unknown>, openStatus = 200) {
  const calls: Array<{ readonly subpath: string; readonly body: unknown }> = [];
  const handle = {
    proxyJson: (_method: string, subpath: string, body?: string) => {
      const parsed: unknown = body ? JSON.parse(body) : null;
      calls.push({ subpath, body: parsed });
      if (subpath === "/open") {
        const file = (parsed as { file: string }).file;
        return Effect.succeed(json(openStatus, { ...state, fileAbs: file }));
      }
      return Effect.succeed(json(200, state));
    },
  };
  return { handle, calls };
}

const answerOf = (result: InkProxyResult) =>
  JSON.parse(new TextDecoder().decode(result.body)) as Record<string, unknown>;

describe("switchProject", () => {
  it.effect("opens the primary model when a project's own engine has nothing open", () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      const model = NodePath.join(project, "espresso_press.ink");
      NodeFS.writeFileSync(model, "(part p (box 1 1 1))\n");
      const { handle, calls } = fakeEngine({ project, file: null, fileAbs: null });

      const answer = answerOf(yield* switchProject(handle, JSON.stringify({ project })));

      expect(calls.map((call) => call.subpath)).toEqual(["/project", "/open"]);
      expect(calls[1]?.body).toEqual({ file: model });
      expect(answer.fileAbs).toBe(model);
    }),
  );

  it.effect("picks the same primary model Home shows (main.ink before the rest)", () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      for (const name of ["arm.ink", "main.ink", "wrist.ink"]) {
        NodeFS.writeFileSync(NodePath.join(project, name), "(part p (box 1 1 1))\n");
      }
      const { handle, calls } = fakeEngine({ project, file: null });

      yield* switchProject(handle, JSON.stringify({ project }));

      expect(calls[1]?.body).toEqual({ file: NodePath.join(project, "main.ink") });
    }),
  );

  it.effect("leaves an already-open in-project model, autoOpen:false and empty folders alone", () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      const model = NodePath.join(project, "a.ink");
      NodeFS.writeFileSync(model, "(part p (box 1 1 1))\n");
      const empty = makeTempDir();

      const alreadyOpen = fakeEngine({ project, fileAbs: model });
      yield* switchProject(alreadyOpen.handle, JSON.stringify({ project }));
      const explicitAlreadyOpen = fakeEngine({ project, fileAbs: model });
      yield* switchProject(explicitAlreadyOpen.handle, JSON.stringify({ project, model }));
      const optedOut = fakeEngine({ project, file: null });
      yield* switchProject(optedOut.handle, JSON.stringify({ project, autoOpen: false }));
      const blank = fakeEngine({ project: empty, file: null });
      yield* switchProject(blank.handle, JSON.stringify({ project: empty }));

      for (const engine of [alreadyOpen, explicitAlreadyOpen, optedOut, blank]) {
        expect(engine.calls.map((call) => call.subpath)).toEqual(["/project"]);
      }
    }),
  );

  it.effect("opens an explicit model when POST /project leaves no model open", () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      const model = NodePath.join(project, "arbor_press.ink");
      NodeFS.writeFileSync(model, "(part p (box 1 1 1))\n");
      const { handle, calls } = fakeEngine({ project, file: null, fileAbs: null });

      const answer = answerOf(yield* switchProject(handle, JSON.stringify({ project, model })));

      expect(calls.map((call) => call.subpath)).toEqual(["/project", "/open"]);
      expect(calls[1]?.body).toEqual({ file: model });
      expect(answer.fileAbs).toBe(model);

      const named = fakeEngine({ project, file: null });
      yield* switchProject(named.handle, JSON.stringify({ project, model, autoOpen: false }));
      expect(named.calls[1]?.body).toEqual({ file: model });
    }),
  );

  it.effect(
    "replaces a stale cross-project model from Project A with Project B's primary model",
    () =>
      Effect.gen(function* () {
        const projectA = makeTempDir();
        const projectB = makeTempDir();
        const modelA = NodePath.join(projectA, "limestone.ink");
        const modelB = NodePath.join(projectB, "arbor_press.ink");
        NodeFS.writeFileSync(modelA, "(part a (box 1 1 1))\n");
        NodeFS.writeFileSync(modelB, "(part b (box 2 2 2))\n");
        const { handle, calls } = fakeEngine({
          project: projectB,
          file: "limestone.ink",
          fileAbs: modelA,
        });

        const answer = answerOf(
          yield* switchProject(handle, JSON.stringify({ project: projectB })),
        );

        expect(calls.map((call) => call.subpath)).toEqual(["/project", "/open"]);
        expect(calls[1]?.body).toEqual({ file: modelB });
        expect(answer.fileAbs).toBe(modelB);
      }),
  );

  it.effect("rejects an escaping explicit model before switching the engine", () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      const outside = makeTempDir();
      NodeFS.writeFileSync(NodePath.join(outside, "model.ink"), "(assembly secret)");
      NodeFS.symlinkSync(outside, NodePath.join(project, "parts"));
      const { handle, calls } = fakeEngine({});
      const response = yield* switchProject(
        handle,
        JSON.stringify({ project, model: "parts/model.ink" }),
      );
      expect(response.status).toBe(403);
      expect(calls).toEqual([]);
    }),
  );

  it.effect("falls back to the engine's catalog entry when disk scan finds nothing", () =>
    Effect.gen(function* () {
      // Opened through a symlink, like macOS temp folders (/var -> /private/var).
      const project = NodePath.join(makeTempDir(), "linked-project");
      NodeFS.symlinkSync(makeTempDir(), project, "junction");
      // A real model deeper than Home's shallow scan.
      const catalogModel = NodePath.join(project, "nested", "parts", "arbor.ink");
      NodeFS.mkdirSync(NodePath.dirname(catalogModel), { recursive: true });
      NodeFS.writeFileSync(catalogModel, "(assembly arbor)");
      const { handle, calls } = fakeEngine({
        project,
        file: null,
        fileAbs: null,
        catalog: [{ name: "Arbor", path: catalogModel }],
      });

      const answer = answerOf(yield* switchProject(handle, JSON.stringify({ project })));

      expect(calls.map((call) => call.subpath)).toEqual(["/project", "/open"]);
      expect(calls[1]?.body).toEqual({ file: catalogModel });
      expect(answer.fileAbs).toBe(catalogModel);
    }),
  );

  it.effect("keeps the switch answer when opening the model fails", () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      NodeFS.writeFileSync(NodePath.join(project, "a.ink"), "(part p (box 1 1 1))\n");
      const { handle } = fakeEngine({ project, file: null }, 404);

      const answer = answerOf(yield* switchProject(handle, JSON.stringify({ project })));

      expect(answer).toEqual({ project, file: null });
    }),
  );
});

describe("overlayContext discovery options", () => {
  it.effect("reads fresh state without touching disk files when discovery opts out", () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      const top = NodePath.join(project, "top.ink");
      NodeFS.writeFileSync(top, '(import "sub.ink")\n(body b (shape (box 1 1 1)))\n');
      const seenRequests: Array<{ readonly subpath: string; readonly fresh?: boolean }> = [];
      const heldState = yield* Deferred.make<InkProxyResult>();
      const engine = {
        status: () => ({
          available: true,
          project,
          inkCli: null,
          engineInstance: 1,
        }),
        proxyRequest: (req: { readonly subpath: string; readonly fresh?: boolean }) => {
          seenRequests.push({
            subpath: req.subpath,
            ...(req.fresh !== undefined ? { fresh: req.fresh } : {}),
          });
          if (!req.fresh) {
            return Deferred.await(heldState);
          }
          return Effect.succeed(
            json(200, {
              project,
              fileAbs: top,
              bundleRevision: 2,
              studies: [{ name: "y.bend", kind: "stress" }],
            }),
          );
        },
      } as unknown as Parameters<typeof overlayContext>[0];

      // Hold a mid-load `/state` read that will settle with empty studies.
      const heldFiber = yield* Effect.forkChild(overlayContext(engine));
      yield* Effect.yieldNow;
      const discovery: OverlayContext = yield* overlayContext(engine, {
        fresh: true,
        includeSourceIdentity: false,
      });
      yield* Deferred.succeed(
        heldState,
        json(200, {
          project,
          fileAbs: top,
          bundleRevision: 1,
          studies: [],
        }),
      );
      const held: OverlayContext = yield* Fiber.join(heldFiber);

      expect(seenRequests).toEqual([
        { subpath: "/state", fresh: false },
        { subpath: "/state", fresh: true },
      ]);
      expect(discovery.sourceIdentity).toBeNull();
      expect(discovery.studies).toEqual([{ name: "y.bend", kind: "stress" }]);
      expect(held.sourceIdentity).not.toBeNull();
      expect(held.studies).toEqual([]);
    }),
  );
});

// A direct viewer open bypasses the proxy's write barrier. Shared reads still join
// the first model's pending /state, while fresh reads see the same revision on the next file.
function switchedEngine(project: string, old: string, current: string) {
  return {
    status: () => ({ project, inkCli: "fake", engineInstance: 1 }),
    proxyRequest: ({ fresh }: InkProxyRequest) =>
      Effect.succeed({
        ...json(200, { project, fileAbs: fresh ? current : old, bundleRevision: 4 }),
        engineInstance: 1,
      }),
  } as unknown as EngineHandle;
}

it.effect("rechecks for a CLI installed beside a running engine on retry", () =>
  Effect.gen(function* () {
    const project = makeTempDir();
    const bin = makeTempDir();
    const engine = {
      ...switchedEngine(project, "first.ink", "second.ink"),
      status: () => ({ project, inkCli: null, binaryPath: NodePath.join(bin, "ink-engine") }),
    } as unknown as EngineHandle;
    NodeFS.writeFileSync(NodePath.join(project, "ink"), "", { mode: 0o755 });
    expect((yield* procurementContext(engine)).inkCli).toBeNull();
    const cli = NodePath.join(bin, "ink");
    NodeFS.writeFileSync(cli, "", { mode: 0o755 });
    expect((yield* procurementContext(engine)).inkCli).toBe(cli);
    expect((yield* overlayContext(engine)).inkCli).toBe(cli);
  }),
);

it.effect(
  "uses the live model for export options, runs and sheet links after a direct engine switch",
  () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      vi.stubEnv("INK_SHOP_PROFILE", NodePath.join(project, "shop.md"));
      const old = NodePath.join(project, "first.ink");
      const current = NodePath.join(project, "next", "second.ink");
      NodeFS.mkdirSync(NodePath.dirname(current));
      NodeFS.writeFileSync(NodePath.join(project, "first-manual.html"), "old manual");
      NodeFS.writeFileSync(NodePath.join(project, "next", "wiring.html"), "project sheet");
      const oldId = scanProjectArtifacts(old, null)[0]!.artifact.id;
      const handlers = makeOverlayExportHandlers({
        auth: { getSessionState: () => Effect.succeed(ownerSession) },
        signer: Option.none(),
        exporter: makeExportBridge({
          runCli: async (_cli, args) => {
            if (args[0] === "capabilities") return cliRun(JSON.stringify(exportManifest()));
            if (args[0] === "mesh") NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, "mesh");
            return cliRun("{}");
          },
        }),
      } as unknown as InkHttpDeps);
      const engine = switchedEngine(project, old, current);
      const request = (path: string, init?: RequestInit) =>
        HttpServerRequest.fromWeb(new Request(`http://localhost/api/ink/export/${path}`, init));

      const options = yield* handlers.exportOptions(engine, null, request("options"));
      const artifact = yield* handlers.exportArtifact(
        engine,
        null,
        request(`artifact?id=${oldId}`),
      );
      const run = yield* handlers.exportRun(
        engine,
        null,
        request("run", {
          method: "POST",
          body: JSON.stringify({ kind: "stl", expectedFileAbs: current, expectedRevision: 4 }),
        }),
      );
      for (const expected of [
        { expectedTarget: "panel" },
        { expectedInstanceId: "previous-engine" },
        { expectedSourceFingerprint: "previous-sources" },
      ]) {
        const stale = yield* handlers.exportRun(
          engine,
          null,
          request("run", {
            method: "POST",
            body: JSON.stringify({
              kind: "stl",
              expectedFileAbs: current,
              expectedRevision: 4,
              ...expected,
            }),
          }),
        );
        expect(stale.status).toBe(409);
      }
      const body = yield* Effect.promise(() => HttpServerResponse.toWeb(options).json());
      expect({ body, artifact: artifact.status, run: run.status }).toMatchObject({
        body: { artifacts: [{ filename: "wiring.html" }] },
        artifact: 404,
        run: 200,
      });

      // Cross-project exportFile isolation and sandboxed CSP headers on exported downloads.
      const runBody = (yield* Effect.promise(() => HttpServerResponse.toWeb(run).json())) as {
        files: Array<{ downloadUrl: string }>;
      };
      const fileId = new URLSearchParams(runBody.files[0]!.downloadUrl.split("?", 2)[1]).get("id")!;
      const otherProject = makeTempDir();
      const ownHandle = { projectRoot: project } as unknown as EngineHandle;
      const otherHandle = { projectRoot: otherProject } as unknown as EngineHandle;
      const crossProjectFile = yield* handlers.exportFile(
        otherHandle,
        "proj-other",
        request(`file?id=${encodeURIComponent(fileId)}`),
      );
      expect(crossProjectFile.status).toBe(404);
      const ownProjectFile = yield* handlers.exportFile(
        ownHandle,
        "proj-own",
        request(`file?id=${encodeURIComponent(fileId)}`),
      );
      expect(ownProjectFile.status).toBe(200);
      expect(ownProjectFile.headers["x-content-type-options"]).toBe("nosniff");
      expect(ownProjectFile.headers["content-security-policy"]).toContain("sandbox");
    }),
);

it.effect(
  "uses the new model for Parts, order plans and saved packets after a direct engine switch",
  () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      vi.stubEnv("INK_SHOP_PROFILE", NodePath.join(project, "shop.md"));
      const current = NodePath.join(project, "second.ink");
      const engine = switchedEngine(project, NodePath.join(project, "first.ink"), current);
      const files: Array<string | null> = [];
      const record = async (ctx: ProcurementContext) => {
        files.push(ctx.fileAbs);
        return { status: 200, body: {} };
      };
      const handlers = makeOverlayExportHandlers({
        auth: { getSessionState: () => Effect.succeed(ownerSession) },
        signer: Option.none(),
        procurement: { bom: record, plan: record, exportPacket: record },
      } as unknown as InkHttpDeps);
      const request = (path: string, init?: RequestInit) =>
        HttpServerRequest.fromWeb(new Request(`http://localhost/api/ink/${path}`, init));
      const post = { method: "POST", body: JSON.stringify({ live: false }) };

      yield* handlers.bom(engine, null, request("bom"));
      yield* handlers.buyPlan(engine, null, request("buy/plan", post));
      yield* handlers.buyExport(engine, null, request("buy/export", post));

      expect(files).toEqual([current, current, current]);
    }),
);

it.effect("refuses a live quote for a model the server has already switched away from", () =>
  Effect.gen(function* () {
    vi.stubEnv("INK_OFFLINE", undefined);
    const project = makeTempDir();
    vi.stubEnv("INK_SHOP_PROFILE", NodePath.join(project, "shop.md"));
    vi.stubEnv("INK_PATH", project);
    const confirmed = NodePath.join(project, "first.ink");
    const current = NodePath.join(project, "second.ink");
    // The switch keeps revision 4, so a revision alone cannot tell the two files apart.
    NodeFS.writeFileSync(current, '(import "std")');
    const engine = switchedEngine(project, confirmed, current);
    const runs: Array<readonly string[]> = [];
    const accounts: unknown[] = [];
    const deps = {
      auth: { getSessionState: () => Effect.succeed(ownerSession) },
      signer: Option.none(),
      procurement: makeProcurementBridge(async (_cli, args, { supplierEnv }) => {
        if (args[1] !== "--version") runs.push(args);
        if (supplierEnv) accounts.push(supplierEnv.INK_CLOUD_API_KEY);
        return {
          code: 0,
          stdout: JSON.stringify({ ok: true, sources: "shown", handoffs: [], summary: {} }),
          stderr: "",
          timedOut: false,
        };
      }),
    } as unknown as InkHttpDeps;
    const cloud = { INK_CLOUD_API_URL: "https://cloud.example" };
    const handlers = (env: Record<string, string>) => makeOverlayExportHandlers(deps, { env });
    const plan = (
      body: Record<string, unknown>,
      action: "plan" | "export" = "plan",
      env: Record<string, string> = cloud,
      headers: Record<string, string> = { "x-ink-cloud-token": "personal" },
    ) =>
      (action === "plan" ? handlers(env).buyPlan : handlers(env).buyExport)(
        engine,
        null,
        HttpServerRequest.fromWeb(
          new Request(`http://localhost/api/ink/buy/${action}`, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
          }),
        ),
      ).pipe(
        Effect.flatMap((response) =>
          Effect.promise(async () => ({
            status: response.status,
            body: (await HttpServerResponse.toWeb(response).json()) as Record<string, unknown>,
          })),
        ),
      );

    // The buyer said yes to first.ink; their client has not heard the engine now shows second.ink.
    for (const body of [
      { live: true, expectedFileAbs: confirmed, expectedRevision: 4 },
      { live: true },
    ]) {
      for (const action of ["plan", "export"] as const) {
        expect(yield* plan(body, action)).toEqual({
          status: 409,
          body: {
            stalePlan: true,
            error: body.expectedFileAbs
              ? "The open model file changed."
              : "Reopen the model to confirm its file and revision.",
          },
        });
      }
    }
    expect(runs).toEqual([]);

    // A plan asked for as Parts opens contacts nobody and follows the open model, signed in or not.
    expect((yield* plan({ live: false, liveCatalog: true }, "plan", cloud, {})).status).toBe(200);
    expect(runs.at(-1)).toEqual(expect.arrayContaining(["plan", current]));
    expect(runs.at(-1)).not.toContain("--live-catalog");

    // A price check names the model it was asked about, so it never prices another one.
    const prices = { liveCatalog: true, refresh: true, expectedRevision: 4 };
    expect(yield* plan({ ...prices, expectedFileAbs: confirmed })).toMatchObject({
      status: 409,
      body: { stalePlan: true },
    });

    const quote = { live: true, expectedFileAbs: current, expectedRevision: 4 };
    const before = runs.length;
    for (const [env, headers, status, code] of [
      [cloud, {}, 401, "signed-out"],
      [{ INK_CLOUD_API_URL: "off" }, { "x-ink-cloud-token": "personal" }, 503, "not-configured"],
      // An operator's private workspace never spends a visitor's account or the host's key.
      [
        { ...cloud, INK_PROJECT_SYNC_API_URL: "off", INK_CLOUD_API_KEY: "host-key" },
        { "x-ink-cloud-token": "personal" },
        503,
        "not-configured",
      ],
    ] as const)
      expect(yield* plan(quote, "plan", env, headers)).toMatchObject({ status, body: { code } });
    expect(runs).toHaveLength(before);
    expect(accounts).toEqual([]);

    const live = yield* plan(quote);
    expect(accounts).toEqual(["personal"]);
    expect(live).toMatchObject({ status: 200, body: { available: true, live: true, revision: 4 } });
    expect(runs.at(-1)).toEqual(
      expect.arrayContaining(["plan", expect.stringContaining("ink-quote-"), "--live"]),
    );
    yield* plan(quote, "plan", { ...cloud, INK_CLOUD_API_KEY: "host-key" }, {});
    expect(accounts).toEqual(["personal", "host-key"]);
  }),
);

describe("engineBundlePath", () => {
  it.each([
    { query: "", sameMachine: false, path: "/bundle" },
    { query: "", sameMachine: true, path: "/bundle?plain=1" },
    { query: "base=4", sameMachine: false, path: "/bundle?base=4" },
    { query: "base=4&keep_motion=1", sameMachine: false, path: "/bundle?base=4&keep_motion=1" },
    {
      query: "base=4&keep_motion=1",
      sameMachine: true,
      path: "/bundle?base=4&keep_motion=1&plain=1",
    },
    // Motion reuse only means something for a delta; a browser cannot force plain frames.
    { query: "keep_motion=1&plain=1", sameMachine: false, path: "/bundle" },
    { query: "base=x&keep_motion=1", sameMachine: false, path: "/bundle" },
  ])("$query (same machine: $sameMachine) asks for $path", ({ query, sameMachine, path }) => {
    expect(engineBundlePath(new URLSearchParams(query), sameMachine)).toBe(path);
  });
});

describe("/bundle", () => {
  const ask = (host: string, remoteAddress: string) => {
    let engine!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start: (c) => void (engine = c) });
    const handle = {
      proxyRequest: ({ streamed }: InkProxyRequest) =>
        Effect.succeed({
          status: 200,
          contentType: "application/octet-stream",
          bundleRevision: "4",
          ...(streamed ? { body: new Uint8Array(), stream } : { body: Buffer.from("whole") }),
        }),
    } as unknown as EngineHandle;
    const handlers = makeEngineHandlers({
      auth: { getSessionState: () => Effect.succeed(ownerSession) },
    } as unknown as InkHttpDeps);
    const request = HttpServerRequest.fromWeb(
      Object.assign(new Request(`http://${host}/api/ink/bundle`, { headers: { host } }), {
        remoteAddress,
      }),
    );
    return Effect.map(handlers.handleBundle(handle, request), (r) => ({ engine, response: r }));
  };

  it.effect("goes to a page on this machine as the engine sends it, to another whole", () =>
    Effect.gen(function* () {
      const here = yield* ask("127.0.0.1:3773", "127.0.0.1");
      expect(here.response.headers["x-ink-bundle-revision"]).toBe("4");
      const body = (here.response.body as unknown as { body: NodeStream.Readable }).body;
      const parts = body[Symbol.asyncIterator]();
      for (const part of ["first", "second"]) {
        here.engine.enqueue(Buffer.from(part));
        const { value } = yield* Effect.promise(() => parts.next());
        expect(String(value)).toBe(part);
      }
      here.engine.close();
      expect((yield* Effect.promise(() => parts.next())).done).toBe(true);

      const there = yield* ask("desk.local", "192.168.1.9");
      const whole = HttpServerResponse.toWeb(there.response);
      expect(yield* Effect.promise(() => whole.text())).toBe("whole");
    }),
  );
});

describe("/events", () => {
  const frames = [1, 2, 3].map((revision) =>
    Buffer.from(
      `event: ink\ndata: ${JSON.stringify({
        revision,
        parts: Array.from({ length: 4000 }, (_, i) => `part ${i} ${(i * 7919) % 100_003}`),
      })}\n\n`,
    ),
  );
  const whole = Buffer.concat(frames);
  const read = (
    encoding: string,
    host: string,
    remoteAddress: string,
    marks: Record<string, string> = {},
  ) =>
    Effect.gen(function* () {
      const handlers = makeEngineHandlers({
        auth: { getSessionState: () => Effect.succeed(ownerSession) },
      } as unknown as InkHttpDeps);
      const handle = {
        openEventsStream: () => Effect.succeed(Stream.fromIterable(frames)),
      } as unknown as EngineHandle;
      const request = HttpServerRequest.fromWeb(
        Object.assign(
          new Request(`http://${host}/api/ink/events`, {
            headers: { host, "accept-encoding": encoding, ...marks },
          }),
          { remoteAddress },
        ),
      );
      const response = HttpServerResponse.toWeb(yield* handlers.handleEvents(handle, request));
      const body = Buffer.from(yield* Effect.promise(() => response.arrayBuffer()));
      return { headers: response.headers, body };
    }).pipe(Effect.scoped);

  it.effect("sends a viewer on another machine only what changed between states", () =>
    Effect.gen(function* () {
      // One state packed alone. Where the window reaches back, three cost little more than one.
      const one = NodeZlib.gzipSync(frames[0]!).length;
      for (const [accepted, name, unpack, states] of [
        ["gzip, deflate, br, zstd", "zstd", NodeZlib.zstdDecompressSync, 2],
        ["gzip, deflate, br", "gzip", NodeZlib.gunzipSync, 4],
      ] as const) {
        const { headers, body } = yield* read(accepted, "desk.local", "192.168.1.9");
        expect(headers.get("content-encoding")).toBe(name);
        expect(headers.get("cache-control")).toBe("no-store, no-transform");
        expect(unpack(body).equals(whole)).toBe(true);
        expect(body.length).toBeLessThan(one * states);
      }
    }),
  );

  it.effect(
    "sends plain bytes on this machine, through Ink Connect and to a client that takes no encoding",
    () =>
      Effect.gen(function* () {
        for (const [accepted, host, address, marks] of [
          ["gzip, br, zstd", "127.0.0.1:3000", "127.0.0.1", {}],
          ["gzip, br, zstd", "abc.example.com", "127.0.0.1", { "cf-ray": "1" }],
          ["identity, gzip;q=0", "desk.local", "192.168.1.9", {}],
        ] as const) {
          const { headers, body } = yield* read(accepted, host, address, marks);
          expect(headers.get("content-encoding")).toBeNull();
          expect(body.equals(whole)).toBe(true);
        }
      }),
  );
});
