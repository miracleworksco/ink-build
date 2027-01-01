// oxlint-disable effecttsgo/node-builtin-import -- Spins up real loopback HTTP mock engines and temp directories in tests.
// oxlint-disable effecttsgo/any-unknown-in-error-context -- Upstream SSE Stream uses unknown error type in tests.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpRouter from "effect/http/HttpRouter";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { EMPTY_TOOLBELT, resolveStartupTimeoutMs, viewerEngineMissing } from "./engine/spawn.ts";
import type { SpawnInkEngineFn } from "./engine/types.ts";
import { makeInkHttpLayer } from "./http.ts";
import { liveProcurementContext, parseProjectScopedInkPath } from "./http/shared.ts";
import { sendViewerControl } from "./viewerControl.ts";
import {
  BUNDLE_REVISION_HEADER,
  InkEngineService,
  InkEngineStartupError,
  layer as inkEngineLayer,
  acquireInkEnginePool,
  classifyEngineFailureHint,
  createInkEnginePool,
  createStderrRingBuffer,
  getActiveInkMcpServers,
  sessionInkMcpServers,
  resolveInkEngineLaunch,
  spawnInkEngine,
  type SpawnedInkEngine,
} from "./InkEngineService.ts";
import {
  buildInkBackgroundSubprocessEnv,
  buildInkSubprocessEnv,
  computeInkBackgroundRayonThreads,
  computeInkWorkerRayonThreads,
  runInkCli,
  stopInkTree,
} from "./inkUtil.ts";
import {
  createTempDirTracker,
  writeExecutableScript,
  writeTestFile,
  inkTestProcessRunnerLayer,
  ownerSession,
} from "./testHelpers.ts";

const { makeTempDir, cleanup: cleanupTempDirs } = createTempDirTracker("ink-engine-");

interface MockEngineServer {
  readonly url: string;
  readonly token: string;
  readonly requests: Array<{
    readonly method: string;
    readonly url: string;
    readonly body: string;
  }>;
  readonly emitSse: (payload: Record<string, unknown>) => void;
  readonly close: () => Promise<void>;
}

/** Well-formed 16-byte frame header (`magic`, `version`, `jsonLen`, `binLen`) plus payload. */
function bundleFrame(magic: "INKB" | "INKD", version: number): Buffer {
  const json = Buffer.from("{}");
  const binLen = 4096 - 16 - json.length;
  const frame = Buffer.alloc(4096, 7);
  frame.write(magic, 0, "latin1");
  frame.writeUInt32LE(version, 4);
  frame.writeUInt32LE(json.length, 8);
  frame.writeUInt32LE(binLen, 12);
  json.copy(frame, 16);
  return frame;
}

async function startMockInkEngine(
  projectRoot: string,
  instanceId: string,
): Promise<MockEngineServer> {
  const token = `tok-${instanceId}`;
  const requests: Array<{ readonly method: string; readonly url: string; readonly body: string }> =
    [];
  const sseClients = new Set<NodeHttp.ServerResponse>();
  let overlayDeleted: string | null = null;

  const server = NodeHttp.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, instanceId }));
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const url = req.url ?? "/";
      const method = req.method ?? "GET";
      requests.push({ method, url, body });

      if (method === "GET" && url === "/state") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            instanceId,
            project: projectRoot,
            file: "model.ink",
            fileAbs: NodePath.join(projectRoot, "model.ink"),
            bundleRevision: 4,
            overlays: overlayDeleted ? [] : [{ id: "verify:clashes", title: "Checks" }],
          }),
        );
        return;
      }
      if (method === "GET" && url.startsWith("/bundle")) {
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          [BUNDLE_REVISION_HEADER]: "4",
          "access-control-expose-headers": BUNDLE_REVISION_HEADER,
        });
        // Cover all four supported wire versions: self-gzipped (INKB v3, INKD v2) and plain legacy (INKB v2, INKD v1).
        const responseFrame =
          url === "/bundle?base=1"
            ? bundleFrame("INKB", 2)
            : url === "/bundle?base=2"
              ? bundleFrame("INKD", 2)
              : url === "/bundle?base=3"
                ? bundleFrame("INKD", 1)
                : bundleFrame("INKB", 3);
        res.end(responseFrame);
        return;
      }
      if (method === "GET" && url === "/events") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
        });
        res.write(
          `event: ink\ndata: ${JSON.stringify({ type: "state", state: { instanceId, project: projectRoot, bundleRevision: 4 } })}\n\n`,
        );
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }
      // A pooled project engine is spawned on its folder, so `/project` is no folder change.
      if (method === "POST" && url === "/project") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ instanceId, project: projectRoot, file: null, fileAbs: null }));
        return;
      }
      if (method === "POST" && url === "/open") {
        const { file } = JSON.parse(body) as { file: string };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ instanceId, project: projectRoot, file, fileAbs: file }));
        return;
      }
      if (method === "POST" && url === "/params") {
        const { values } = JSON.parse(body) as { values: Record<string, number> };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ instanceId, project: projectRoot, params: values }));
        return;
      }
      if (url === "/params/sweep" && (method === "POST" || method === "DELETE")) {
        const name = method === "POST" ? (JSON.parse(body) as { name: string }).name : null;
        // A count is read at load, so the kernel refuses to sweep it.
        if (name === "n") {
          const why = "sweep: 'n' is read at load (model.ink:9)";
          res.writeHead(409, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: why, fallback: "rebuild", why }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            instanceId,
            project: projectRoot,
            ...(name ? { sweep: { name } } : {}),
          }),
        );
        return;
      }
      if (method === "POST" && url === "/inspect") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, instanceId, inspect: JSON.parse(body || "{}") }));
        return;
      }
      if (method === "POST" && url === "/snapshot-reply") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, instanceId }));
        return;
      }
      if (method === "POST" && url === "/overlay/solve") {
        const jobId = `solve-${instanceId}-1`;
        res.writeHead(202, { "content-type": "application/json" });
        res.end(JSON.stringify({ jobId, status: "accepted" }));
        return;
      }
      if (method === "POST" && url.startsWith("/overlay/solve/") && url.endsWith("/cancel")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, cancelled: true }));
        return;
      }
      if (method === "DELETE" && url === "/overlay") {
        overlayDeleted = "*";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (method === "DELETE" && url.startsWith("/overlay/")) {
        overlayDeleted = url.slice("/overlay/".length);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: `not found: ${method} ${url}` }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    token,
    requests,
    emitSse: (payload) => {
      const frame = `event: ink\ndata: ${JSON.stringify(payload)}\n\n`;
      for (const client of sseClients) client.write(frame);
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of sseClients) client.end();
        sseClients.clear();
        server.close(() => resolve());
      }),
  };
}

const cleanupFns: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn();
  }
  cleanupTempDirs();
});

function recoveryPool() {
  const project = makeTempDir();
  const main = writeTestFile(project, "máin.ink");
  const lid = writeTestFile(project, "lid.ink");
  const starts: Array<{ child: NodeChildProcess.ChildProcess; model: string | null | undefined }> =
    [];
  const spawnEngine = vi.fn<SpawnInkEngineFn>(async (root, _default, _stderr, _signal, model) => {
    const child = new NodeChildProcess.ChildProcess();
    starts.push({ child, model });
    return {
      child,
      endpoint: {
        project: root,
        apiUrl: "http://127.0.0.1:1",
        apiToken: "unused",
        mcpUrl: "http://127.0.0.1:1/mcp",
        mcpToken: "unused",
        inkCli: null,
        instanceId: String(starts.length),
      },
    };
  });
  const pool = createInkEnginePool({ defaultProject: project, idleReapMs: 0, spawnEngine });
  cleanupFns.push(() => pool.dispose());
  return { engine: pool.service, main, lid, starts, spawnEngine };
}

describe("engine recovery", () => {
  effectIt.live("pauses repeated crashes just after ready even without a model to resume", () =>
    Effect.gen(function* () {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      cleanupFns.push(() => {
        vi.useRealTimers();
      });
      const { engine, starts } = recoveryPool();
      yield* engine.restart();
      for (const [index, delay] of [1000, 2000, 4000, 8000, 60_000].entries()) {
        expect(starts).toHaveLength(index + 1);
        starts[index]!.child.emit("exit", 1, null);
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(delay));
      }
      expect(starts).toHaveLength(5);
      expect(engine.status().reason).toContain("Retry");
      expect((yield* engine.proxyJson("GET", "/state")).status).toBe(503);
      expect((yield* engine.restart()).available).toBe(true);
      expect(starts).toHaveLength(6);
    }),
  );

  effectIt.live("aborts the event handshake when the viewer leaves before headers arrive", () =>
    Effect.gen(function* () {
      const { engine } = recoveryPool();
      const requested = Promise.withResolvers<AbortSignal>();
      const response = Promise.withResolvers<Response>();
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementationOnce((_url, init) => {
        requested.resolve(init!.signal!);
        return response.promise;
      });
      const opening = yield* Effect.forkChild(engine.openEventsStream());
      const signal = yield* Effect.promise(() => requested.promise);
      yield* Fiber.interrupt(opening);
      response.resolve(new Response(null));
      expect(signal.aborted).toBe(true);
    }),
  );

  effectIt.live("clears the missing binary reason when Retry discovers an installed engine", () =>
    Effect.gen(function* () {
      const { engine, spawnEngine } = recoveryPool();
      const pool = createInkEnginePool({
        defaultProject: engine.projectRoot,
        spawnEngine: null,
        unavailableReason: "No engine installed",
        rediscoverBinary: () => spawnEngine,
      });
      cleanupFns.push(() => pool.dispose());
      expect(pool.service.status().reason).toBe("No engine installed");
      expect(yield* pool.service.restart()).toMatchObject({ available: true, reason: null });
    }),
  );

  effectIt.live("orders delayed opens by state revision even while the bundle is unchanged", () =>
    Effect.gen(function* () {
      const { engine, main, lid, starts } = recoveryPool();
      const arrived = Promise.withResolvers<void>();
      const late = Promise.withResolvers<Response>();
      using _fetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementationOnce(() => {
          arrived.resolve();
          return late.promise;
        })
        .mockResolvedValueOnce(Response.json({ revision: 9, bundleRevision: 1, fileAbs: main }));
      const older = yield* Effect.forkChild(
        engine.proxyJson("POST", "/open", JSON.stringify({ file: lid })),
      );
      yield* Effect.promise(() => arrived.promise);
      yield* engine.proxyJson("POST", "/open", JSON.stringify({ file: main }));
      late.resolve(Response.json({ revision: 8, bundleRevision: 1, fileAbs: lid }));
      expect((yield* Fiber.join(older)).status).toBe(200);
      yield* engine.restart();
      expect(starts.at(-1)?.model).toBe(main);
    }),
  );

  effectIt.live(
    "resumes a direct viewer change reported by state and starts a new revision sequence per engine",
    () =>
      Effect.gen(function* () {
        const { engine, main, lid, starts } = recoveryPool();
        using fetch = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValueOnce(Response.json({ revision: 8, fileAbs: lid }))
          .mockResolvedValueOnce(Response.json({ revision: 9, fileAbs: main }));
        yield* engine.proxyJson("POST", "/open", JSON.stringify({ file: lid }));
        yield* engine.proxyJson("GET", "/state");
        const old = new TransformStream<Uint8Array>();
        fetch.mockResolvedValueOnce(new Response(old.readable));
        const stream = yield* engine.openEventsStream();
        yield* engine.restart();
        expect(starts.at(-1)?.model).toBe(main);

        fetch
          .mockResolvedValueOnce(Response.json({ revision: 1, fileAbs: lid }))
          .mockResolvedValueOnce(Response.json({ revision: 10, instanceId: "1", fileAbs: main }));
        yield* engine.proxyJson("GET", "/state");
        yield* engine.proxyJson("GET", "/state");

        // A late event from a replaced process is stale even without an instanceId.
        const writer = old.writable.getWriter();
        yield* Effect.promise(() =>
          writer.write(
            Buffer.from(
              'event: ink\ndata: {"type":"state","state":{"revision":11,"fileAbs":null}}\n\n',
            ),
          ),
        );
        yield* Effect.promise(() => writer.close());
        yield* Stream.runDrain(stream!);
        yield* engine.restart();
        expect(starts.at(-1)?.model).toBe(lid);
      }),
  );

  effectIt.live("resumes a viewer change from events alone across split and combined frames", () =>
    Effect.gen(function* () {
      const { engine, main, lid, starts } = recoveryPool();
      const frame = (state: unknown) =>
        `event: ink\r\ndata: ${JSON.stringify({ type: "state", state })}\r\n\r\n`;
      const bytes = Buffer.from(
        frame({ revision: 9, fileAbs: main, parts: ["x".repeat(100_000)] }) +
          frame({ revision: 7, fileAbs: lid }) +
          `event: ink\ndata: {"type":"camera_command","state":{"revision":10,"fileAbs":null}}\n\n`,
      );
      const split = bytes.indexOf("á") + 1;
      const events = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.subarray(0, split));
          controller.enqueue(bytes.subarray(split, split + 100));
          controller.enqueue(bytes.subarray(split + 100));
          controller.close();
        },
      });
      using fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({ revision: 8, fileAbs: lid }))
        .mockResolvedValueOnce(new Response(events));
      yield* engine.proxyJson("POST", "/open", JSON.stringify({ file: lid }));
      const stream = yield* engine.openEventsStream();
      const chunks = yield* Stream.runCollect(stream!);
      expect(Buffer.concat(chunks).equals(bytes)).toBe(true);
      yield* engine.restart();
      expect(starts.at(-1)?.model).toBe(main);
      expect(fetch).toHaveBeenCalledTimes(2);
    }),
  );

  effectIt.live(
    "skips a slow viewer to the newest state and keeps every command in its place",
    () =>
      Effect.gen(function* () {
        const { engine } = recoveryPool();
        const event = (payload: unknown) => `event: ink\ndata: ${JSON.stringify(payload)}\n\n`;
        const state = (revision: number) =>
          event({ type: "state", state: { revision, parts: ["x".repeat(20_000)] } });
        const command = event({ type: "camera_command", request_id: "1" });
        const upstream = new TransformStream<Uint8Array>();
        using _fetch = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValueOnce(new Response(upstream.readable));
        yield* engine.restart();
        const stream = yield* engine.openEventsStream();
        const writer = upstream.writable.getWriter();
        const half = state(3).length / 2;
        yield* Effect.promise(async () => {
          await writer.write(Buffer.from(state(1) + state(2) + state(3).slice(0, half)));
          // An event of the server's own must not land inside a state still arriving.
          engine.publishEvent({ type: "overlay_progress", jobId: "a" });
          await writer.write(Buffer.from(state(3).slice(half) + command + ": \n\n"));
          await writer.write(Buffer.from(state(4) + state(5) + state(6).slice(0, half)));
          await writer.close();
        });
        const chunks = yield* Stream.runCollect(stream!);
        expect(Buffer.concat(chunks).toString()).toBe(
          [
            state(2),
            event({ type: "overlay_progress", jobId: "a" }),
            state(3),
            command,
            state(5),
          ].join(""),
        );
      }),
  );

  effectIt.live(
    "ends a sleeping viewer's stream once too much waits, without stranding what was asked",
    () =>
      Effect.gen(function* () {
        const { engine } = recoveryPool();
        const event = (payload: unknown) =>
          Buffer.from(`event: ink\ndata: ${JSON.stringify(payload)}\n\n`);
        const upstream = new TransformStream<Uint8Array>();
        using _fetch = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValueOnce(new Response(upstream.readable));
        yield* engine.restart();
        const stream = yield* engine.openEventsStream();
        const scene = { bundleRevision: 1, instanceId: "1", build: { state: "ok" } };
        const ask = () =>
          Effect.promise(() =>
            sendViewerControl(engine, null, { kind: "explode", factor: 0 }, scene, 300),
          );
        const asked = yield* Effect.forkChild(ask());
        const writer = upstream.writable.getWriter();
        const parts = "x".repeat(1024 * 1024);
        // One command between states holds each of them. The viewer reads nothing.
        yield* Effect.promise(async () => {
          for (let revision = 1; revision <= 20; revision++) {
            await writer
              .write(event({ type: "state", state: { revision, parts } }))
              .catch(() => {});
            await writer.write(event({ type: "camera_command" })).catch(() => {});
          }
        });
        // It is gone at once for a new question, and the earlier one is answered at its deadline.
        expect(yield* ask()).toMatchObject({
          ok: false,
          message: expect.stringContaining("No Ink Build window"),
        });
        expect((yield* Fiber.join(asked)).ok).toBe(false);
        expect(yield* Stream.runCollect(stream!)).toEqual([]);
      }),
  );

  effectIt.live("retries startup but keeps a failed resume paused on viewer reconnect", () =>
    Effect.gen(function* () {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      cleanupFns.push(() => {
        vi.useRealTimers();
      });
      const { engine, main, starts, spawnEngine } = recoveryPool();
      spawnEngine.mockRejectedValueOnce(new Error("failed to start"));
      expect((yield* engine.restart()).available).toBe(false);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1000));
      expect(engine.status().available).toBe(true);
      using fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({ revision: 1, fileAbs: main }));
      yield* engine.proxyJson("POST", "/open", JSON.stringify({ file: main }));
      spawnEngine.mockRejectedValueOnce(new Error("killed while opening"));
      starts[0]!.child.emit("exit", null, "SIGKILL");
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(5000));
      expect(spawnEngine.mock.calls[2]?.[4]).toBe(main);
      for (const delay of [300, 600, 900]) {
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(delay));
        expect(yield* engine.openEventsStream()).toBeNull();
        expect((yield* engine.proxyJson("GET", "/state")).status).toBe(503);
      }
      expect(spawnEngine).toHaveBeenCalledTimes(3);
      expect(engine.status().reason).toContain("Retry");
      expect(fetch).toHaveBeenCalledTimes(1);
    }),
  );

  effectIt.live("stops reopening the same design after two slow kills until an edit", () =>
    Effect.gen(function* () {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      cleanupFns.push(() => {
        vi.useRealTimers();
      });
      const { engine, main, starts } = recoveryPool();
      using fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(Response.json({ revision: 1, fileAbs: main }));
      yield* engine.proxyJson("POST", "/open", JSON.stringify({ file: main }));
      for (const index of [0, 1]) {
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(703_000));
        starts[index]!.child.emit("exit", null, "SIGKILL");
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(60_000));
      }
      expect(starts[1]?.model).toBe(main);
      expect(starts).toHaveLength(2);
      NodeFS.writeFileSync(main, NodeFS.readFileSync(main));
      expect((yield* engine.proxyJson("GET", "/state")).status).toBe(503);
      expect(engine.status().lastErrorHint).toContain("memory");
      expect(engine.status().reason).toContain("Retry");
      NodeFS.appendFileSync(main, "\n; smaller design");
      fetch.mockResolvedValueOnce(Response.json({ revision: 1, fileAbs: main }));
      expect((yield* engine.proxyJson("GET", "/state")).status).toBe(200);
      expect(starts[2]?.model).toBe(main);
    }),
  );

  effectIt.live("counts healthy time only after the design finished refining", () =>
    Effect.gen(function* () {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      cleanupFns.push(() => {
        vi.useRealTimers();
      });
      const { engine, main, starts } = recoveryPool();
      using fetch = vi.spyOn(globalThis, "fetch");
      for (const [index, after] of [0, 600_000, 599_000].entries()) {
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(703_000));
        fetch.mockResolvedValueOnce(
          Response.json({
            revision: 1,
            fileAbs: main,
            refining: false,
            build: { state: "ok" },
            sourceFingerprint: "same",
          }),
        );
        yield* engine.proxyJson("GET", "/state");
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(after));
        starts[index]!.child.emit("exit", null, "SIGKILL");
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(60_000));
      }
      expect(starts).toHaveLength(3);
      expect(engine.status().reason).toContain("Retry");
    }),
  );

  effectIt.live("starts empty if the resumed model crashes again on explicit Retry", () =>
    Effect.gen(function* () {
      const { engine, main, lid, starts } = recoveryPool();
      using fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({ revision: 1, fileAbs: main }))
        .mockResolvedValueOnce(Response.json({ revision: 1, fileAbs: lid }));
      yield* engine.proxyJson("POST", "/open", JSON.stringify({ file: main }));
      yield* engine.restart();
      for (const start of [1, 2]) {
        expect(starts[start]?.model).toBe(main);
        starts[start]!.child.emit("exit", 1, null);
        expect(engine.status().reason).toContain("Retry");
        expect((yield* engine.restart()).available).toBe(true);
      }
      expect(starts[3]?.model).toBeNull();
      yield* engine.proxyJson("POST", "/open", JSON.stringify({ file: lid }));
      yield* engine.restart();
      expect(starts[4]?.model).toBe(lid);
      expect(fetch).toHaveBeenCalledTimes(2);
    }),
  );

  effectIt.live(
    "pauses after a failed resume even when passive clients reconnect, until explicit Retry",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        cleanupFns.push(() => {
          vi.useRealTimers();
        });
        const { engine, lid, starts, spawnEngine } = recoveryPool();
        using fetch = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValueOnce(Response.json({ revision: 8, fileAbs: lid }));
        yield* engine.proxyJson("POST", "/open", JSON.stringify({ file: lid }));
        starts[0]!.child.emit("exit", 1, null);
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1000));
        expect(starts[1]?.model).toBe(lid);

        starts[1]!.child.emit("exit", 1, null);
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(60_000));
        expect(starts).toHaveLength(2);
        expect((yield* engine.proxyJson("GET", "/state")).status).toBe(503);
        expect(yield* engine.openEventsStream()).toBeNull();
        expect(engine.status().reason).toContain("Retry");
        expect(fetch).toHaveBeenCalledTimes(1);

        // An explicit retry that fails before ready must not start another loop either.
        spawnEngine.mockRejectedValueOnce(new Error("model failed during startup"));
        expect((yield* engine.restart()).available).toBe(false);
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(60_000));
        expect(spawnEngine).toHaveBeenCalledTimes(3);
        expect((yield* engine.restart()).available).toBe(true);
        expect(spawnEngine.mock.calls[2]?.[4]).toBe(lid);
        expect(starts[2]?.model).toBeNull();

        // A deliberate pick after recovery is still remembered.
        fetch.mockResolvedValueOnce(Response.json({ revision: 1, fileAbs: lid }));
        yield* engine.proxyJson("POST", "/open", JSON.stringify({ file: lid }));
        // A stable process still gets automatic recovery on a later, unrelated crash.
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(60_000));
        starts[2]!.child.emit("exit", 1, null);
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1000));
        expect(starts[3]?.model).toBe(lid);
      }),
  );
});

describe("InkEngineService", () => {
  effectIt.effect(
    "registers the service while the default engine is still waiting to report ready",
    () => {
      const cwd = makeTempDir("ink-stalled-project-");
      const engine = NodePath.join(cwd, "ink-engine");
      // Wait for stdin to close instead of emitting a ready line.
      writeExecutableScript(engine, "#!/bin/sh\nread -r line\n");
      vi.stubEnv("INK_ENGINE_BIN", engine);
      vi.stubEnv("INK_PROJECT_DIR", cwd);
      vi.stubEnv("INK_ENGINE_STARTUP_TIMEOUT_MS", "2000");
      return Effect.gen(function* () {
        const service = yield* InkEngineService;
        expect(service.status()).toMatchObject({ bootState: "starting", startupAttempts: 1 });
        expect(service.activeProjectRoots()).toContain(NodeFS.realpathSync(cwd));
      }).pipe(
        Effect.provide(inkEngineLayer),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(ServerConfig.ServerConfig, {
          cwd,
        } as ServerConfig.ServerConfig["Service"]),
        Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
      );
    },
  );

  effectIt.effect("never catalogs home or an inherited project on desktop startup", () => {
    const cwd = makeTempDir();
    const stateDir = NodePath.join(cwd, ".ink-build", "userdata");
    for (const name of ["Desktop", "Documents", "Downloads"]) {
      const folder = NodePath.join(cwd, name);
      NodeFS.mkdirSync(folder);
      NodeFS.writeFileSync(NodePath.join(folder, "main.ink"), "(assembly test)");
    }
    const engine = NodePath.join(cwd, "ink/runtime/target/fast/ink");
    writeExecutableScript(NodePath.join(cwd, "ink/app/target/debug/ink-engine"));
    writeExecutableScript(engine, "#!/bin/sh\nread -r line\n");
    vi.stubEnv("INK_ENGINE_BIN", undefined);
    vi.stubEnv("INK_BIN", undefined);
    vi.stubEnv("PATH", "");
    vi.stubEnv("INK_PROJECT_DIR", cwd);
    vi.stubEnv("INK_INITIAL_MODEL", NodePath.join(cwd, "Documents", "main.ink"));
    return Effect.gen(function* () {
      const service = yield* InkEngineService;
      const empty = NodeFS.realpathSync(NodePath.join(stateDir, "empty-workspace"));
      expect(service.status().binaryPath).toBe(engine);
      expect(service.projectRoot).toBe(empty);
      expect(service.activeProjectRoots()).toEqual([]);
      expect(service.status()).toMatchObject({ bootState: "idle", startupAttempts: 0 });
      expect(yield* sessionInkMcpServers(empty)).toMatchObject([{ name: "ink" }]);
      expect(service.status().startupAttempts).toBe(0);
      expect(NodeFS.readdirSync(empty)).toEqual([]);
    }).pipe(
      Effect.provide(inkEngineLayer),
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(ServerConfig.ServerConfig, {
        cwd,
        mode: "desktop",
        stateDir,
      } as ServerConfig.ServerConfig["Service"]),
      Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
    );
  });

  it("returns no MCP servers when no engine is active", () => {
    expect(getActiveInkMcpServers()).toEqual([]);
  });

  effectIt.effect("joins a project's first viewer request when preparing its MCP session", () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      const server = yield* Effect.promise(() => startMockInkEngine(project, "first"));
      cleanupFns.push(server.close);
      const started = Promise.withResolvers<SpawnedInkEngine>();
      const pool = yield* acquireInkEnginePool({
        defaultProject: makeTempDir(),
        toolbelt: { ...EMPTY_TOOLBELT, inkBin: "/tools/ink" },
        spawnEngine: () => started.promise,
      });
      const handle = pool.service.forProject(project);
      const request = yield* Effect.forkChild(handle.proxyJson("GET", "/state"), {
        startImmediately: true,
      });
      const session = yield* Effect.forkChild(sessionInkMcpServers(project), {
        startImmediately: true,
      });
      started.resolve({
        child: null,
        endpoint: {
          project,
          apiUrl: server.url,
          apiToken: server.token,
          mcpUrl: server.url + "/mcp",
          mcpToken: "unused",
          inkCli: null,
        },
      });
      expect((yield* Fiber.join(request)).status).toBe(200);
      expect(yield* Fiber.join(session)).toMatchObject([{ name: "ink-viewer" }, { name: "ink" }]);
      expect(handle.status().startupAttempts).toBe(1);
      expect(pool.service.status().startupAttempts).toBe(0);
    }),
  );

  effectIt.effect("includes the viewer in a session prepared during default startup", () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      const started = Promise.withResolvers<SpawnedInkEngine>();
      const pool = yield* acquireInkEnginePool({
        defaultProject: project,
        toolbelt: { ...EMPTY_TOOLBELT, inkBin: "/tools/ink" },
        spawnEngine: () => started.promise,
      });
      const pending = pool.startDefault();
      const session = yield* Effect.forkChild(sessionInkMcpServers(project), {
        startImmediately: true,
      });
      started.resolve({
        child: null,
        endpoint: {
          project,
          apiUrl: "http://127.0.0.1:41001",
          apiToken: "unused",
          mcpUrl: "http://127.0.0.1:41001/mcp",
          mcpToken: "unused",
          inkCli: null,
        },
      });
      yield* Effect.promise(() => pending);
      expect(yield* Fiber.join(session)).toMatchObject([{ name: "ink-viewer" }, { name: "ink" }]);
    }),
  );

  effectIt.effect("keeps the CLI while the viewer starts or reports a different project", () =>
    Effect.gen(function* () {
      const project = makeTempDir("ink-mcp-project-");
      const other = makeTempDir("ink-mcp-other-");
      const started = Promise.withResolvers<SpawnedInkEngine>();
      const pool = yield* acquireInkEnginePool({
        defaultProject: project,
        toolbelt: { ...EMPTY_TOOLBELT, inkBin: "/tools/ink" },
        spawnEngine: () => started.promise,
      });
      const pending = pool.startDefault();
      const cli = [
        { name: "ink", transport: { type: "stdio", command: "/tools/ink", args: ["mcp"] } },
      ];
      expect(getActiveInkMcpServers(project)).toMatchObject(cli);
      const session = yield* Effect.forkChild(sessionInkMcpServers(project), {
        startImmediately: true,
      });
      yield* TestClock.adjust("5 seconds");
      expect(yield* Fiber.join(session)).toMatchObject(cli);
      started.resolve({
        child: null,
        endpoint: {
          project: other,
          apiUrl: "http://127.0.0.1:41001",
          apiToken: "unused",
          mcpUrl: "http://127.0.0.1:41001/mcp",
          mcpToken: "other",
          inkCli: null,
        },
      });
      yield* Effect.promise(() => pending);
      expect(getActiveInkMcpServers(project)).toMatchObject(cli);
      expect(getActiveInkMcpServers()).toMatchObject(cli);
    }),
  );

  it("resolves Windows .exe binaries in paths with spaces and surrounding quotes", () => {
    const root = makeTempDir("ink-engine-win-");
    const spacedBinDir = NodePath.join(root, "Program Files", "Ink Build Portable", "bin");
    NodeFS.mkdirSync(spacedBinDir, { recursive: true });
    const exePath = NodePath.join(spacedBinDir, "ink-engine.exe");
    NodeFS.writeFileSync(exePath, "MZ", "utf8");

    const barePath = NodePath.join(spacedBinDir, "ink-engine");
    expect(
      resolveInkEngineLaunch(root, "win32", {
        INK_ENGINE_BIN: `"${barePath}"`,
      })?.binary ?? null,
    ).toBe(exePath);

    expect(
      resolveInkEngineLaunch(root, "win32", {
        Path: `"${spacedBinDir}";C:\\Windows\\System32`,
      })?.binary ?? null,
    ).toBe(exePath);

    expect(resolveInkEngineLaunch(root, "linux", { INK_ENGINE_BIN: barePath })).toBeNull();
  });

  it("bounds stderr ring buffer to the latest N lines", () => {
    const ring = createStderrRingBuffer(3);
    ring.push("line 1");
    ring.push("line 2");
    ring.push("line 3");
    ring.push("line 4");
    expect(ring.lines()).toEqual(["line 2", "line 3", "line 4"]);
    ring.clear();
    expect(ring.lines()).toEqual([]);
  });

  it("times out a stalled engine process, captures stderr tail, and says Windows may still be scanning", async () => {
    const root = makeTempDir("ink-engine-timeout-");
    const spacedProject = NodePath.join(root, "My Robot Project");
    NodeFS.mkdirSync(spacedProject, { recursive: true });

    let caught: unknown = null;
    try {
      await spawnInkEngine(process.execPath, spacedProject, {
        platform: "win32",
        startupTimeoutMs: 250,
        extraArgs: [
          "-e",
          "console.error('[ink-engine] starting version=0.1.0'); console.error('[ink-engine] waiting on scan'); setTimeout(() => {}, 10000);",
          "--",
        ],
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(InkEngineStartupError);
    const err = caught as InkEngineStartupError;
    expect(err.timedOut).toBe(true);
    expect(err.message).toContain("did not report ready");
    expect(err.stderrTail.some((l) => l.includes("waiting on scan"))).toBe(true);
    expect(err.hint).toContain("while Windows scans it");
    expect(err.hint).not.toMatch(/Unblock-File|exclu/i);
  });

  it("captures stderr tail when ink-engine exits before ready", async () => {
    const root = makeTempDir("ink-engine-crash-");
    let caught: unknown = null;
    try {
      await spawnInkEngine(process.execPath, root, {
        platform: "win32",
        startupTimeoutMs: 2_000,
        extraArgs: [
          "-e",
          "console.error('[ink-engine] startup_failed missing vcruntime140.dll'); process.exit(1);",
          "--",
        ],
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(InkEngineStartupError);
    const err = caught as InkEngineStartupError;
    expect(err.timedOut).toBe(false);
    expect(err.exitCode).toBe(1);
    expect(err.stderrTail).toEqual(["[ink-engine] startup_failed missing vcruntime140.dll"]);
    expect(err.hint).toContain("Visual C++");
  });

  it("explains that a public Ink CLI without the engine cannot drive the viewer", async () => {
    const root = makeTempDir("ink-engine-public-cli-");
    let caught: unknown = null;
    try {
      // Mirrors `ink engine` from the public Ink 0.3.0 kernel: JSON on stdout, exit 1, no stderr.
      await spawnInkEngine(process.execPath, root, {
        platform: "linux",
        startupTimeoutMs: 2_000,
        extraArgs: [
          "-e",
          `console.log(JSON.stringify({ok:false,error:{message:"unknown command 'engine'",hint:"commands: check inspect"}},null,2)); process.exit(1);`,
          "--",
        ],
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(InkEngineStartupError);
    const err = caught as InkEngineStartupError;
    expect(err.exitCode).toBe(1);
    expect(err.message).toContain("has no engine command");
    expect(err.hint).toContain("Install Ink 0.3.2 or later");
    expect(err.hint).toContain("INK_BIN");
  });

  it("completes ready handshake with spaced project path and parses version", async () => {
    const root = makeTempDir("ink-engine-ready-");
    const spacedProject = NodePath.join(root, "Space Project Folder");
    NodeFS.mkdirSync(spacedProject, { recursive: true });

    const { child, endpoint } = await spawnInkEngine(process.execPath, spacedProject, {
      platform: "linux",
      startupTimeoutMs: 3_000,
      extraArgs: [
        "-e",
        "console.log(JSON.stringify({ready:true,version:'0.1.0',startupMs:12,apiUrl:'http://127.0.0.1:45555',apiToken:'tok-a',mcpUrl:'http://127.0.0.1:45556/mcp',mcpToken:'tok-m',project:process.argv[2]})); setTimeout(() => {}, 10000);",
        "--",
      ],
    });
    try {
      expect(endpoint.version).toBe("0.1.0");
      expect(endpoint.startupMs).toBe(12);
      expect(endpoint.apiUrl).toBe("http://127.0.0.1:45555");
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("tells Home when no viewer engine exists, but not while one starts or after a crash", () => {
    const publicKernel = classifyEngineFailureHint(
      "ink has no engine command (unknown command 'engine')",
      "linux",
      "/usr/local/bin/ink",
    );
    expect(viewerEngineMissing({ bootState: "unavailable", lastErrorHint: null })).toBe(true);
    expect(viewerEngineMissing({ bootState: "failed", lastErrorHint: publicKernel })).toBe(true);
    expect(viewerEngineMissing({ bootState: "starting", lastErrorHint: publicKernel })).toBe(true);
    expect(viewerEngineMissing({ bootState: "ready", lastErrorHint: publicKernel })).toBe(false);
    expect(viewerEngineMissing({ bootState: "starting", lastErrorHint: null })).toBe(false);
    expect(viewerEngineMissing({ bootState: "failed", lastErrorHint: "port in use" })).toBe(false);
  });

  it("gives Windows engine failures advice that fits how Ink was installed", () => {
    const installed = String.raw`C:\Users\Ada\AppData\Local\Programs\Ink Build\resources\ink\bin\ink.exe`;
    const unzipped = String.raw`C:\Tools\ink-0.3.7\ink.exe`;
    const hint = (message: string, binary: string | null = installed) =>
      classifyEngineFailureHint(message, "win32", binary);
    const quarantined = "spawn " + installed + " ENOENT";

    expect(hint("exit 3221225781")).toContain("Visual C++");
    // Defender quarantine removes the file, so Node reports ENOENT; a blocked launch is EPERM.
    for (const message of [quarantined, "spawn EPERM", "EACCES blocked"]) {
      expect(hint(message)).toBe(
        "Windows Security may have blocked or removed ink.exe. Open Windows Security → Protection history, allow it, then Retry. If it keeps happening, reinstall Ink Build.",
      );
    }
    // Unblock-File only helps a binary that came from a downloaded zip.
    expect(hint("spawn EPERM", unzipped)).toContain("Unblock-File on ink.exe");
    expect(hint("ink-engine did not report ready within 45.0s")).toContain(
      "while Windows scans it",
    );
    for (const message of [quarantined, "spawn EPERM", "did not report ready", "EACCES blocked"]) {
      for (const binary of [installed, unzipped, null]) {
        const text = hint(message, binary);
        // No security exclusions, no environment variables, no portable-bundle jargon.
        expect(text).not.toMatch(/exclu|INK_[A-Z_]+|Re-extract|SmartScreen/);
        if (binary === installed) expect(text).not.toContain("Unblock-File");
      }
    }
  });

  it("gives a Windows engine longer to start the first time it is scanned", () => {
    expect(resolveStartupTimeoutMs({}, "win32")).toBe(45_000);
    expect(resolveStartupTimeoutMs({}, "linux")).toBe(15_000);
    expect(resolveStartupTimeoutMs({}, "darwin")).toBe(15_000);
    expect(resolveStartupTimeoutMs({ INK_ENGINE_STARTUP_TIMEOUT_MS: "5000" }, "win32")).toBe(5_000);
    expect(resolveStartupTimeoutMs({ INK_ENGINE_STARTUP_TIMEOUT_MS: "x" }, "win32")).toBe(45_000);
  });

  effectIt.live(
    "isolates per-project engines, deduplicates lazy spawns, merges server SSE events, and reaps idle engines",
    () =>
      Effect.gen(function* () {
        const tmpRoot = makeTempDir("ink-pool-test-");
        const dirDefault = NodePath.join(tmpRoot, "default");
        const dirA = NodePath.join(tmpRoot, "proj-a");
        const dirB = NodePath.join(tmpRoot, "proj-b");
        NodeFS.mkdirSync(dirDefault, { recursive: true });
        NodeFS.mkdirSync(dirA, { recursive: true });
        NodeFS.mkdirSync(dirB, { recursive: true });

        let fakeNow = 1_000_000;
        const spawnedRoots: string[] = [];
        const mockServers = new Map<string, MockEngineServer>();
        let seq = 0;

        const pool = createInkEnginePool({
          defaultProject: dirDefault,
          idleReapMs: 10_000,
          now: () => fakeNow,
          spawnEngine: async (projectRoot): Promise<SpawnedInkEngine> => {
            spawnedRoots.push(projectRoot);
            seq += 1;
            const instanceId = `inst-${seq}`;
            const mock = await startMockInkEngine(projectRoot, instanceId);
            mockServers.set(projectRoot, mock);
            cleanupFns.push(() => mock.close());
            return {
              child: null,
              endpoint: {
                apiUrl: mock.url,
                apiToken: mock.token,
                mcpUrl: `http://127.0.0.1:999${seq}/mcp`,
                mcpToken: `mcp-${instanceId}`,
                inkCli: null,
                project: projectRoot,
                instanceId,
              },
              stop: () => {
                void mock.close();
              },
            };
          },
        });
        cleanupFns.push(() => pool.dispose());
        yield* Effect.promise(() => pool.startDefault());

        // Concurrent calls to Project A spawn only ONE engine; Project B gets its own isolated engine.
        const handleA = pool.service.forProject(dirA);
        const handleB = pool.service.forProject(dirB);
        const [resA1, resA2, resB] = yield* Effect.all(
          [
            handleA.proxyJson("GET", "/state"),
            handleA.proxyJson("GET", "/state"),
            handleB.proxyJson("GET", "/state"),
          ],
          { concurrency: "unbounded" },
        );
        const stateA = JSON.parse(new TextDecoder().decode(resA1.body)) as {
          instanceId: string;
          project: string;
        };
        const stateA2 = JSON.parse(new TextDecoder().decode(resA2.body)) as { instanceId: string };
        const stateB = JSON.parse(new TextDecoder().decode(resB.body)) as {
          instanceId: string;
          project: string;
        };
        expect(stateA.instanceId).toBe(stateA2.instanceId);
        expect(stateA.instanceId).not.toBe(stateB.instanceId);
        expect(stateA.project).toBe(NodeFS.realpathSync(dirA));
        expect(stateB.project).toBe(NodeFS.realpathSync(dirB));
        expect(spawnedRoots.filter((r) => r === NodeFS.realpathSync(dirA))).toHaveLength(1);

        // Merged SSE stream delivers both initial engine state AND server-originated overlay_progress.
        const stream = yield* handleA.openEventsStream();
        expect(stream).not.toBeNull();
        handleA.publishEvent({ type: "overlay_progress", jobId: "verify-1", stage: "verifying" });
        const chunks = yield* Stream.runCollect(Stream.take(stream!, 2));
        const combined = chunks.map((c) => new TextDecoder().decode(c)).join("");
        expect(combined).toContain(`"instanceId":"${stateA.instanceId}"`);
        expect(combined).toContain(`"type":"overlay_progress"`);

        // Active job prevents reaping even past idleReapMs; once released, idle reaper reaps Project A
        // (and Project B), while keeping default alive.
        const releaseJob = handleA.trackJob();
        fakeNow += 20_000;
        expect(pool.service.reapIdleProjects(fakeNow)).toBe(1); // Project B reaped, A kept by active job.
        expect(pool.service.activeProjectRoots()).toContain(NodeFS.realpathSync(dirA));
        expect(pool.service.activeProjectRoots()).not.toContain(NodeFS.realpathSync(dirB));

        releaseJob();
        fakeNow += 20_000;
        expect(pool.service.reapIdleProjects(fakeNow)).toBe(1); // Now Project A reaped, default kept.
        expect(pool.service.activeProjectRoots()).toEqual([NodeFS.realpathSync(dirDefault)]);
      }),
  );

  effectIt.live(
    "shares one engine round trip between identical concurrent reads, never across a write or engine",
    () =>
      Effect.gen(function* () {
        const project = makeTempDir("ink-reads-");
        let generation = 0;
        const reads: string[] = [];
        const held: Array<() => void> = [];
        let holding = true;
        let onRead: (() => void) | null = null;
        const server = NodeHttp.createServer((req, res) => {
          if (req.method === "GET") {
            reads.push(req.url ?? "");
            const body = JSON.stringify({ generation });
            const respond = () =>
              res.writeHead(200, { "content-type": "application/json" }).end(body);
            if (holding) held.push(respond);
            else respond();
            onRead?.();
            return;
          }
          generation += 1;
          res.writeHead(200, { "content-type": "application/json" }).end("{}");
        });
        yield* Effect.promise(
          () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve())),
        );
        cleanupFns.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        const pool = createInkEnginePool({
          defaultProject: project,
          idleReapMs: 0,
          spawnEngine: async (root) => ({
            child: null,
            endpoint: {
              apiUrl: `http://127.0.0.1:${port}`,
              apiToken: "tok",
              mcpUrl: "http://127.0.0.1:1/mcp",
              mcpToken: "mcp",
              inkCli: null,
              project: root,
              instanceId: "reads",
            },
          }),
        });
        cleanupFns.push(() => pool.dispose());
        yield* Effect.promise(() => pool.startDefault());
        const engine = pool.service;
        const nextRead = () =>
          new Promise<void>((resolve) => {
            onRead = resolve;
          });
        const releaseReads = () => {
          holding = false;
          for (const respond of held.splice(0)) respond();
        };
        const generationOf = (result: { readonly body: Uint8Array }) =>
          (JSON.parse(new TextDecoder().decode(result.body)) as { generation: number }).generation;

        const readState = engine.proxyJson("GET", "/state");
        // Started immediately, so each read has reached the engine handle before the next line runs.
        const fork = <A>(effect: Effect.Effect<A>) =>
          Effect.forkChild(effect, { startImmediately: true });

        const arrived = nextRead();
        const burst = yield* fork(
          Effect.all(
            Array.from({ length: 5 }, () => readState),
            { concurrency: "unbounded" },
          ),
        );
        yield* Effect.promise(() => arrived);
        releaseReads();
        expect((yield* Fiber.join(burst)).map(generationOf)).toEqual([0, 0, 0, 0, 0]);
        expect(reads).toEqual(["/state"]);

        holding = true;
        const beforeWriteArrived = nextRead();
        const beforeWrite = yield* fork(readState);
        yield* Effect.promise(() => beforeWriteArrived);
        yield* engine.proxyJson("POST", "/open", "{}");
        // Issued while the pre-write read is still in flight, so it could have joined it.
        const afterWrite = yield* fork(readState);
        releaseReads();
        expect(generationOf(yield* Fiber.join(beforeWrite))).toBe(0);
        expect(generationOf(yield* Fiber.join(afterWrite))).toBe(1);
        expect(reads).toHaveLength(3);

        // A restart replaces the engine: a later read neither joins the old engine's read nor
        // keeps its instance number.
        const instanceBefore = engine.status().engineInstance;
        holding = true;
        const beforeRestartArrived = nextRead();
        const beforeRestart = yield* fork(readState);
        yield* Effect.promise(() => beforeRestartArrived);
        yield* engine.restart();
        const instanceAfter = engine.status().engineInstance;
        expect(instanceAfter).not.toBe(instanceBefore);
        const afterRestart = yield* fork(readState);
        releaseReads();
        // Each answer names the engine it was sent to, even one that arrives after the restart.
        expect((yield* Fiber.join(beforeRestart)).engineInstance).toBe(instanceBefore);
        expect((yield* Fiber.join(afterRestart)).engineInstance).toBe(instanceAfter);
        expect(reads).toHaveLength(5);

        // An export's queue-head check trusts only state from the engine running when it lands.
        expect((yield* liveProcurementContext(engine))?.engineInstance).toBe(instanceAfter);
        holding = true;
        const replacedArrived = nextRead();
        const replaced = yield* fork(liveProcurementContext(engine));
        yield* Effect.promise(() => replacedArrived);
        yield* engine.restart();
        releaseReads();
        expect(yield* Fiber.join(replaced)).toBeNull();

        // A fresh read never joins one in flight, so it sees a change the engine made on its own.
        holding = true;
        const sharedArrived = nextRead();
        const shared = yield* fork(readState);
        yield* Effect.promise(() => sharedArrived);
        generation += 1;
        const fresh = yield* fork(
          engine.proxyRequest({ method: "GET", subpath: "/state", fresh: true }),
        );
        releaseReads();
        expect(generationOf(yield* Fiber.join(fresh))).toBe(
          generationOf(yield* Fiber.join(shared)) + 1,
        );
        expect(reads).toHaveLength(9);

        // Same after an idle project engine is reaped and respawned.
        const otherReadState = engine
          .forProject(makeTempDir("ink-reads-other-"))
          .proxyJson("GET", "/state");
        holding = true;
        const beforeReapArrived = nextRead();
        const beforeReap = yield* fork(otherReadState);
        yield* Effect.promise(() => beforeReapArrived);
        expect(engine.reapIdleProjects()).toBe(1);
        const afterReap = yield* fork(otherReadState);
        releaseReads();
        yield* Fiber.join(beforeReap);
        yield* Fiber.join(afterReap);
        expect(reads).toHaveLength(11);
      }),
  );

  it("routes /api/ink/* and /api/ink/p/:projectId/* end-to-end with auth, CORS headers, async 202 solve and diagnostics/restart", async () => {
    expect(parseProjectScopedInkPath("/api/ink/p/proj-1/state?x=1")).toEqual({
      projectId: "proj-1",
      subPath: "/state",
    });
    expect(parseProjectScopedInkPath("/api/ink/state")).toBeNull();

    const tmpRoot = makeTempDir("ink-http-e2e-");
    const dirDefault = NodePath.join(tmpRoot, "default");
    const dirA = NodePath.join(tmpRoot, "proj-a");
    const dirB = NodePath.join(tmpRoot, "proj-b");
    NodeFS.mkdirSync(dirDefault, { recursive: true });
    NodeFS.mkdirSync(dirA, { recursive: true });
    NodeFS.mkdirSync(dirB, { recursive: true });
    cleanupFns.push(() => {
      NodeFS.rmSync(tmpRoot, { recursive: true, force: true });
    });

    const inkCli = NodePath.join(tmpRoot, "ink");
    const inkRuns = NodePath.join(tmpRoot, "ink-runs");
    NodeFS.writeFileSync(inkCli, `#!/bin/sh\necho "$@" >> '${inkRuns}'\n`, { mode: 0o755 });

    const mocks = new Map<string, MockEngineServer>();
    const resumedModels = new Map<string, string | null | undefined>();
    let seq = 0;
    const pool = createInkEnginePool({
      defaultProject: dirDefault,
      spawnEngine: async (projectRoot, _isDefault, _stderr, _signal, resumeModel) => {
        resumedModels.set(projectRoot, resumeModel);
        seq += 1;
        const mock = await startMockInkEngine(projectRoot, `http-inst-${seq}`);
        mocks.set(projectRoot, mock);
        cleanupFns.push(() => mock.close());
        return {
          child: null,
          endpoint: {
            apiUrl: mock.url,
            apiToken: mock.token,
            mcpUrl: `http://127.0.0.1:888${seq}/mcp`,
            mcpToken: `mcp-${seq}`,
            inkCli,
            project: projectRoot,
            instanceId: `http-inst-${seq}`,
          },
        };
      },
    });
    cleanupFns.push(() => pool.dispose());
    await pool.startDefault();

    const authHeader = "Bearer test-env-session";
    const mockAuth = Layer.succeed(
      EnvironmentAuth.EnvironmentAuth,
      EnvironmentAuth.EnvironmentAuth.of({
        getSessionState: (req: { readonly headers: Record<string, string | undefined> }) =>
          Effect.succeed(
            req.headers.authorization === authHeader
              ? (ownerSession as never)
              : ({ authenticated: false } as never),
          ),
      } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
    );
    const hmacSecret = "e2e-asset-secret";
    const mockSigner = Layer.succeed(
      AssetSigner.AssetSigner,
      AssetSigner.AssetSigner.of({
        sign: (payload) =>
          Effect.succeed(
            NodeCrypto.createHmac("sha256", hmacSecret).update(payload).digest("base64url"),
          ),
        verify: (payload, sig) =>
          Effect.succeed(
            NodeCrypto.createHmac("sha256", hmacSecret).update(payload).digest("base64url") === sig,
          ),
      }),
    );
    const mockConfig = Layer.succeed(
      ServerConfig.ServerConfig,
      ServerConfig.ServerConfig.of({
        cwd: dirDefault,
        baseDir: tmpRoot,
      } as unknown as ServerConfig.ServerConfig["Service"]),
    );

    const projectRoots: Record<string, string> = {
      "proj-a": dirA,
      "proj-b": dirB,
    };
    const appLayer = makeInkHttpLayer({
      resolveProjectRoot: (id) => Effect.succeed(projectRoots[id] ?? null),
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          inkTestProcessRunnerLayer,
          mockAuth,
          mockSigner,
          mockConfig,
          Layer.succeed(InkEngineService, InkEngineService.of(pool.service)),
        ),
      ),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(appLayer);
    cleanupFns.push(() => dispose());

    const authed = (path: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set("Authorization", authHeader);
      return handler(
        new Request(`http://localhost${path}`, {
          ...init,
          headers,
        }),
      );
    };

    // 1) Unauthenticated requests fail closed with 401.
    const unauthState = await handler(new Request("http://localhost/api/ink/state"));
    expect(unauthState.status).toBe(401);
    const unauthDiagnostics = await handler(new Request("http://localhost/api/ink/diagnostics"));
    expect(unauthDiagnostics.status).toBe(401);

    // 2) Default /api/ink/state, /api/ink/bundle, /api/ink/diagnostics, and /api/ink/restart.
    const stateDefault = await authed("/api/ink/state");
    expect(stateDefault.status).toBe(200);
    const stateDefaultJson = (await stateDefault.json()) as { project: string; instanceId: string };
    expect(stateDefaultJson.project).toBe(NodeFS.realpathSync(dirDefault));

    const diagRes = await authed("/api/ink/diagnostics");
    expect(diagRes.status).toBe(200);
    const diagJson = (await diagRes.json()) as {
      engine: { available: boolean; bootState: string };
    };
    expect(diagJson.engine.available).toBe(true);
    expect(diagJson.engine.bootState).toBe("ready");

    const bundleRes = await authed("/api/ink/bundle");
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.headers.get(BUNDLE_REVISION_HEADER)).toBe("4");
    expect(bundleRes.headers.get("x-ink-engine-instance")).toBe(stateDefaultJson.instanceId);
    expect(bundleRes.headers.get("access-control-expose-headers")).toContain(
      BUNDLE_REVISION_HEADER,
    );
    expect(bundleRes.headers.get("access-control-expose-headers")).toContain(
      "x-ink-engine-instance",
    );

    // Self-gzipped frames (INKB v3, INKD v2) pass through untouched; plain legacy frames (INKB v2, INKD v1) gzip when accepted.
    const gzipAccepted = { headers: { "accept-encoding": "gzip" } };
    for (const [path, expected] of [
      ["/api/ink/bundle", bundleFrame("INKB", 3)],
      ["/api/ink/bundle?base=2", bundleFrame("INKD", 2)],
    ] as const) {
      const res = await authed(path, gzipAccepted);
      expect(res.headers.get("content-encoding")).toBeNull();
      expect(Buffer.from(await res.arrayBuffer()).equals(expected)).toBe(true);
    }
    for (const [path, expected] of [
      ["/api/ink/bundle?base=1", bundleFrame("INKB", 2)],
      ["/api/ink/bundle?base=3", bundleFrame("INKD", 1)],
    ] as const) {
      const res = await authed(path, gzipAccepted);
      expect(res.headers.get("content-encoding")).toBe("gzip");
      expect(NodeZlib.gunzipSync(Buffer.from(await res.arrayBuffer())).equals(expected)).toBe(true);
    }
    const gzipRejected = await authed("/api/ink/bundle?base=3", {
      headers: { "accept-encoding": "GZIP;q=0" },
    });
    expect(gzipRejected.headers.get("content-encoding")).toBeNull();
    expect(Buffer.from(await gzipRejected.arrayBuffer()).equals(bundleFrame("INKD", 1))).toBe(true);

    // 3) Project-scoped /api/ink/p/:projectId/* isolates Project A and Project B (and 404s unknown).
    const stateA = (await (await authed("/api/ink/p/proj-a/state")).json()) as {
      project: string;
      instanceId: string;
    };
    const stateB = (await (await authed("/api/ink/p/proj-b/state")).json()) as {
      project: string;
      instanceId: string;
    };
    expect(stateA.project).toBe(NodeFS.realpathSync(dirA));
    expect(stateB.project).toBe(NodeFS.realpathSync(dirB));
    expect(stateA.instanceId).not.toBe(stateB.instanceId);
    expect((await authed("/api/ink/p/no-such-proj/state")).status).toBe(404);

    // A project's wiring sheet streams from disk through its signed artifact URL.
    const sheet = `<html><title>Wiring sheet</title>${"<p>row</p>".repeat(50_000)}</html>`;
    NodeFS.writeFileSync(NodePath.join(dirA, "model-wiring.html"), sheet);
    const exportOptions = (await (await authed("/api/ink/p/proj-a/export/options")).json()) as {
      artifacts: Array<{ kind: string; url: string }>;
    };
    expect(exportOptions.artifacts.map((artifact) => artifact.kind)).toEqual(["wiring-sheet"]);
    const sheetUrl = exportOptions.artifacts[0]!.url;
    const sheetRes = await handler(new Request(`http://localhost${sheetUrl}`));
    expect(sheetRes.status).toBe(200);
    expect(sheetRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(sheetRes.headers.get("content-disposition")).toBe(
      'inline; filename="model-wiring.html"',
    );
    expect(sheetRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(sheetRes.headers.get("content-security-policy")).toContain("sandbox");
    expect(await sheetRes.text()).toBe(sheet);
    // An unreadable, deleted or replaced-by-a-folder sheet answers a clean 404.
    const sheetPath = NodePath.join(dirA, "model-wiring.html");
    const sheetStatus = async () =>
      (await handler(new Request(`http://localhost${sheetUrl}`))).status;
    if (HostProcess.Platform.defaultValue() !== "win32" && process.getuid?.() !== 0) {
      NodeFS.chmodSync(sheetPath, 0o000);
      expect(await sheetStatus()).toBe(404);
    }
    NodeFS.rmSync(sheetPath);
    expect(await sheetStatus()).toBe(404);
    NodeFS.mkdirSync(sheetPath);
    expect(await sheetStatus()).toBe(404);
    NodeFS.rmdirSync(sheetPath);

    // Select a model in A before opening B. Each engine should resume its own model.
    const realA = NodeFS.realpathSync(dirA);
    const lid = NodePath.join(realA, "sensor lid.ink");
    NodeFS.writeFileSync(lid, '(import "std")\n(body lid (shape (box 80 56 2)))\n');
    const openA = await authed("/api/ink/p/proj-a/open", {
      method: "POST",
      body: JSON.stringify({ file: lid }),
    });
    expect(openA.status).toBe(200);

    // Project-scoped /open and /project reject traversal, cross-project paths, escaping symlinks,
    // null bytes, and Windows drive-relative paths.
    const outsideModel = NodePath.join(dirB, "outside.ink");
    NodeFS.writeFileSync(outsideModel, "(body x (shape (box 1 1 1)))\n");
    const escapeLink = NodePath.join(dirA, "escape.ink");
    let hasEscapeLink = false;
    try {
      NodeFS.symlinkSync(outsideModel, escapeLink);
      hasEscapeLink = true;
    } catch {
      hasEscapeLink = false;
    }
    if (hasEscapeLink) {
      NodeFS.symlinkSync("loop.ink", NodePath.join(dirA, "loop.ink"));
      NodeFS.symlinkSync("missing", NodePath.join(dirA, "broken.ink"));
      NodeFS.symlinkSync(dirB, NodePath.join(dirA, "linked"), "junction");
    }
    for (const [badFile, expectedStatus] of [
      [outsideModel, 403],
      ["../../outside.ink", 403],
      ["bad\0.ink", 400],
      ["C:drive-relative.ink", 400],
      ...(hasEscapeLink
        ? ([
            [escapeLink, 403],
            ["linked/outside.ink", 403],
            ["loop.ink", 403],
            ["broken.ink", 403],
          ] as const)
        : []),
    ] as const) {
      const badOpen = await authed("/api/ink/p/proj-a/open", {
        method: "POST",
        body: JSON.stringify({ file: badFile }),
      });
      expect(badOpen.status).toBe(expectedStatus);
    }
    const hijackProject = await authed("/api/ink/p/proj-a/project", {
      method: "POST",
      body: JSON.stringify({ project: dirB }),
    });
    expect(hijackProject.status).toBe(403);
    const hijackModel = await authed("/api/ink/p/proj-a/project", {
      method: "POST",
      body: JSON.stringify({ project: dirA, model: outsideModel }),
    });
    expect(hijackModel.status).toBe(403);
    if (hasEscapeLink) NodeFS.unlinkSync(escapeLink);

    // Opening Project B (Home → B) lands on its only model, and never touches Project A's engine.
    const espresso = NodePath.join(dirB, "espresso_press.ink");
    NodeFS.writeFileSync(espresso, "(part p (box 1 1 1))\n");
    const realB = NodeFS.realpathSync(dirB);
    const aRequestsBefore = mocks.get(realA)!.requests.length;
    const switchB = await authed("/api/ink/p/proj-b/project", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: dirB }),
    });
    expect(switchB.status).toBe(200);
    expect(((await switchB.json()) as { fileAbs: string }).fileAbs).toBe(espresso);
    expect(
      mocks
        .get(realB)!
        .requests.filter((r) => r.method === "POST")
        .map((r) => r.url),
    ).toEqual(["/project", "/open"]);
    expect(mocks.get(realA)!.requests).toHaveLength(aRequestsBefore);

    // Project-scoped restart re-spawns only that project's engine slot.
    const restartARes = await authed("/api/ink/p/proj-a/restart", { method: "POST" });
    expect(restartARes.status).toBe(200);
    const restartAJson = (await restartARes.json()) as {
      available: boolean;
      startupAttempts: number;
    };
    expect(restartAJson.available).toBe(true);
    expect(restartAJson.startupAttempts).toBe(2);
    expect(resumedModels.get(realA)).toBe(lid);
    expect(resumedModels.get(realB)).toBeUndefined();

    // A removed file must not be passed to the next engine.
    NodeFS.unlinkSync(lid);
    await authed("/api/ink/p/proj-a/restart", { method: "POST" });
    expect(resumedModels.get(realA)).toBeUndefined();

    // All that asked which scene is open priced no parts for it.
    expect(NodeFS.existsSync(inkRuns) ? NodeFS.readFileSync(inkRuns, "utf8") : "").not.toMatch(
      /^bom /m,
    );

    // 4) Inspect, snapshot-reply, async 202 solve, cancel, and CORS-safe POST overlay delete/clear.
    const inspectRes = await authed("/api/ink/p/proj-a/inspect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ghost: true }),
    });
    expect(inspectRes.status).toBe(200);
    expect(((await inspectRes.json()) as { instanceId: string }).instanceId).not.toBe(
      stateA.instanceId,
    );

    const snapReply = await authed("/api/ink/p/proj-a/snapshot-reply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: "r1", error: "none" }),
    });
    expect(snapReply.status).toBe(200);

    // A streamed reply need not have a Content-Length. Reject it locally
    // before the engine closes the upload and the proxy loses the reason.
    const tooLarge = await authed("/api/ink/p/proj-a/snapshot-reply", {
      method: "POST",
      body: new Uint8Array(24 * 1024 * 1024 + 1),
    });
    expect(tooLarge.status).toBe(413);

    const solveRes = await authed("/api/ink/p/proj-a/overlays/solve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ flow: "channel", field: "velocity" }),
    });
    expect(solveRes.status).toBe(202);
    const solveJson = (await solveRes.json()) as { jobId: string; status: string };
    expect(solveJson.status).toBe("accepted");

    const cancelRes = await authed("/api/ink/p/proj-a/overlays/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobId: solveJson.jobId }),
    });
    expect(cancelRes.status).toBe(200);

    const delOverlayRes = await authed("/api/ink/p/proj-a/overlay/verify%3Aclashes/delete", {
      method: "POST",
    });
    expect(delOverlayRes.status).toBe(200);
    const clearOverlaysRes = await authed("/api/ink/p/proj-a/overlays/clear", { method: "POST" });
    expect(clearOverlaysRes.status).toBe(200);

    // Previewed values, sweeps and their disarm reach the project's own engine as sent, and a
    // refused sweep's 409 comes back whole, so the viewer can rebuild instead.
    const sent = (path: string, method: string, payload?: unknown) =>
      authed(path, {
        method,
        ...(payload === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }),
      });
    const values = { values: { wall: 2.4 }, units: { wall: "mm" }, settle: true };
    const previewed = await sent("/api/ink/p/proj-a/params", "POST", values);
    expect(previewed.status).toBe(200);
    expect(await previewed.json()).toMatchObject({ params: { wall: 2.4 } });
    const refused = await sent("/api/ink/p/proj-a/params/sweep", "POST", {
      name: "n",
      lo: 0,
      hi: 4,
      value: 2,
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: "sweep: 'n' is read at load (model.ink:9)",
      fallback: "rebuild",
      why: "sweep: 'n' is read at load (model.ink:9)",
    });
    const armed = await sent("/api/ink/p/proj-a/params/sweep", "POST", {
      name: "wall",
      lo: 1.2,
      hi: 4,
      value: 2,
    });
    expect(armed.status).toBe(200);
    expect(await armed.json()).toMatchObject({ sweep: { name: "wall" } });
    expect((await sent("/api/ink/p/proj-a/params/sweep", "DELETE")).status).toBe(200);
    expect(
      mocks
        .get(realA)!
        .requests.filter((r) => r.url.startsWith("/params"))
        .map((r) => [r.method, r.url, r.body ? JSON.parse(r.body) : null]),
    ).toEqual([
      ["POST", "/params", values],
      ["POST", "/params/sweep", { name: "n", lo: 0, hi: 4, value: 2 }],
      ["POST", "/params/sweep", { name: "wall", lo: 1.2, hi: 4, value: 2 }],
      ["DELETE", "/params/sweep", null],
    ]);
    // The default project's routes go to the default engine.
    const realDefault = NodeFS.realpathSync(dirDefault);
    expect((await sent("/api/ink/params", "POST", { values: {} })).status).toBe(200);
    expect((await sent("/api/ink/params/sweep", "DELETE")).status).toBe(200);
    expect(
      mocks
        .get(realDefault)!
        .requests.filter((r) => r.url.startsWith("/params"))
        .map((r) => [r.method, r.url]),
    ).toEqual([
      ["POST", "/params"],
      ["DELETE", "/params/sweep"],
    ]);
  });

  it("serves /api/ink/joints and /api/ink/p/:projectId/joints behind auth from the open model", async () => {
    const tmpRoot = makeTempDir("ink-http-joints-");
    const dirDefault = NodePath.join(tmpRoot, "default");
    const dirA = NodePath.join(tmpRoot, "proj-a");
    for (const dir of [dirDefault, dirA]) {
      NodeFS.mkdirSync(dir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(dir, "model.ink"), "(assembly root)\n", "utf8");
    }

    const pool = createInkEnginePool({
      defaultProject: dirDefault,
      toolbelt: {
        path: "",
        inkBin: "/opt/ink/bin/ink",
        inkPath: null,
        inkPlugins: null,
        skillPath: null,
        builderAltitude: "adaptive",
        pluginManifests: [],
      },
      spawnEngine: async (projectRoot): Promise<SpawnedInkEngine> => {
        const mock = await startMockInkEngine(
          projectRoot,
          `joints-${NodePath.basename(projectRoot)}`,
        );
        cleanupFns.push(() => mock.close());
        return {
          child: null,
          endpoint: {
            apiUrl: mock.url,
            apiToken: mock.token,
            mcpUrl: "http://127.0.0.1:1/mcp",
            mcpToken: "mcp",
            inkCli: null,
            project: projectRoot,
          },
        };
      },
    });
    cleanupFns.push(() => pool.dispose());
    await pool.startDefault();

    const checkCalls: Array<readonly string[]> = [];
    const authHeader = "Bearer joints-session";
    const appLayer = makeInkHttpLayer({
      resolveProjectRoot: (id) => Effect.succeed(id === "proj-a" ? dirA : null),
      runJointsCheck: async (cli, args) => {
        checkCalls.push([cli, ...args]);
        return {
          code: 0,
          stderr: "",
          timedOut: false,
          stdout: JSON.stringify({
            ok: true,
            assemblies: [
              {
                name: "root",
                instances: [
                  {
                    name: "intake-deploy",
                    child: "arm",
                    kind: "body",
                    rotation: [
                      [1, 0, 0],
                      [0, 1, 0],
                      [0, 0, 1],
                    ],
                    translation: [0, 0, 0],
                    joint: {
                      kind: "turn",
                      axis: "y",
                      anchor: { origin: [5, 0, 20], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
                      drive: "deploy",
                      value: 10,
                      params: ["deploy"],
                      reads_t: false,
                      limits: [0, 95],
                    },
                  },
                ],
              },
            ],
          }),
        };
      },
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          inkTestProcessRunnerLayer,
          Layer.succeed(
            EnvironmentAuth.EnvironmentAuth,
            EnvironmentAuth.EnvironmentAuth.of({
              getSessionState: (req: { readonly headers: Record<string, string | undefined> }) =>
                Effect.succeed(
                  (req.headers.authorization === authHeader
                    ? ownerSession
                    : { authenticated: false }) as never,
                ),
            } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
          ),
          Layer.succeed(
            ServerConfig.ServerConfig,
            ServerConfig.ServerConfig.of({
              cwd: dirDefault,
              baseDir: tmpRoot,
            } as unknown as ServerConfig.ServerConfig["Service"]),
          ),
          Layer.succeed(InkEngineService, InkEngineService.of(pool.service)),
        ),
      ),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(appLayer);
    cleanupFns.push(() => dispose());
    const get = (path: string, authed: boolean) =>
      handler(
        new Request(`http://localhost${path}`, {
          headers: authed ? { Authorization: authHeader } : {},
        }),
      );

    expect((await get("/api/ink/joints", false)).status).toBe(401);
    expect((await get("/api/ink/p/proj-a/joints", false)).status).toBe(401);
    expect((await get("/api/ink/p/no-such/joints", false)).status).toBe(401);
    expect((await get("/api/ink/p/no-such/joints", true)).status).toBe(404);

    const expectedJoint = {
      id: "root/intake-deploy",
      name: "intake-deploy",
      label: "Intake Deploy",
      subsystem: null,
      kind: "turn",
      axis: "y",
      worldOrigin: [5, 0, 20],
      worldAxis: [0, 1, 0],
      controlKind: "bounded",
      defaultValue: 10,
      limits: [0, 95],
      speedLimits: null,
      defaultSpeed: 0,
      readsT: false,
      affectedParts: ["root/intake-deploy"],
      parentJointId: null,
    };
    for (const [path, dir] of [
      ["/api/ink/joints", dirDefault],
      ["/api/ink/p/proj-a/joints", dirA],
    ] as const) {
      const res = await get(path, true);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const fileAbs = NodePath.join(NodeFS.realpathSync(dir), "model.ink");
      expect(await res.json()).toEqual({
        ok: true,
        file: fileAbs,
        bundleRevision: 4,
        joints: [expectedJoint],
      });
      expect(checkCalls.at(-1)).toEqual([
        "/opt/ink/bin/ink",
        "check",
        fileAbs,
        "--load",
        "--imports",
      ]);
    }
    // A repeat request for the same model revision is served from cache.
    await get("/api/ink/joints", true);
    expect(checkCalls).toHaveLength(2);
  });

  it("caps RAYON_NUM_THREADS on low-core machines (<= 8 cores) unless user overrides it", async () => {
    expect(computeInkWorkerRayonThreads(1)).toBe(1);
    expect(computeInkWorkerRayonThreads(4)).toBe(3);
    expect(computeInkWorkerRayonThreads(8)).toBe(7);
    expect(computeInkWorkerRayonThreads(9)).toBeNull();
    expect(computeInkWorkerRayonThreads(16)).toBeNull();

    expect(buildInkSubprocessEnv({}, 4).RAYON_NUM_THREADS).toBe("3");
    expect(buildInkSubprocessEnv({ RAYON_NUM_THREADS: "2" }, 4).RAYON_NUM_THREADS).toBe("2");
    expect(buildInkSubprocessEnv({}, 16).RAYON_NUM_THREADS).toBeUndefined();

    // Verify spawnInkEngine forwards the capped RAYON_NUM_THREADS into the spawned process env.
    const dir = makeTempDir("ink-engine-rayon-");
    const envDump = NodePath.join(dir, "rayon.txt");
    const fakeEngine = NodePath.join(dir, "fake-ink-engine.sh");
    writeExecutableScript(
      fakeEngine,
      [
        "#!/bin/sh",
        `printf '%s:%s' "$RAYON_NUM_THREADS" "$INK_BACKGROUND_RAYON_THREADS" > "${envDump}"`,
        'printf \'{"ready":true,"apiUrl":"http://127.0.0.1:1","apiToken":"a","mcpUrl":"http://127.0.0.1:2","mcpToken":"b"}\\n\'',
        "sleep 5",
      ].join("\n"),
    );

    const spawned = await spawnInkEngine(fakeEngine, dir, {
      platform: "linux",
      env: { PATH: process.env.PATH },
      logicalCores: 4,
      startupTimeoutMs: 5_000,
    });
    cleanupFns.push(() => {
      try {
        spawned.child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    });
    expect(NodeFS.readFileSync(envDump, "utf8")).toBe("3:1");
  });

  it("keeps a silent exit free of argv and reports a missing executable", async () => {
    const options = { cwd: process.cwd(), timeoutMs: 10_000 };
    expect(await runInkCli(process.execPath, ["-e", "process.exit(7)"], options)).toMatchObject({
      code: 7,
      stderr: "",
    });
    const missing = await runInkCli(NodePath.join(makeTempDir("ink-missing-"), "ink"), [], options);
    expect(missing.stderr).toContain("ENOENT");
  });

  // (macOS leaves the priority and clamps its quality of service, which Node cannot read.)
  const niced = HostProcess.Platform.defaultValue() !== "darwin";
  it.runIf(niced)("runs what nobody waits for at the lowest priority", async () => {
    // (Read after it was set: it is set once the process is there, not as it starts.)
    const script = "setTimeout(() => console.log(require('node:os').getPriority()), 300)";
    const priority = async (background: boolean) => {
      const options = { cwd: process.cwd(), timeoutMs: 10_000, background };
      return Number((await runInkCli(process.execPath, ["-e", script], options)).stdout);
    };
    const [usual, low] = await Promise.all([priority(false), priority(true)]);
    expect(usual).toBe(NodeOS.getPriority());
    expect(low).toBe(NodeOS.constants.priority.PRIORITY_LOW);
  });

  // `ink` runs plugins as child processes. The stand-in is Node itself, so the same test runs on
  // every OS: Windows refuses to spawn a `.cmd` without a shell, and `ink.exe` never needs one.
  describe("stops a plugin the ink CLI launched", () => {
    const startWithPlugin = (beforeWait = "") => {
      const dir = makeTempDir("ink-cli-plugin-");
      const pidFile = NodePath.join(dir, "plugin.pid");
      // The plugin inherits ink's stdout and stderr, as a real plugin does.
      const script = [
        "const cp = require('node:child_process');",
        "const fs = require('node:fs');",
        "const plugin = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });",
        `fs.writeFileSync(${JSON.stringify(pidFile)}, String(plugin.pid));`,
        beforeWait,
        "setInterval(() => {}, 1000);",
      ].join("\n");
      const pluginPid = () => {
        try {
          return Number(NodeFS.readFileSync(pidFile, "utf8")) || 0;
        } catch {
          return 0;
        }
      };
      const alive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      cleanupFns.push(() => {
        try {
          if (pluginPid()) process.kill(pluginPid(), "SIGKILL");
        } catch {
          // Already stopped.
        }
      });
      return { cli: process.execPath, args: ["-e", script], dir, pluginPid, alive };
    };

    it("on timeout", async () => {
      const { cli, args, dir, pluginPid, alive } = startWithPlugin();
      const run = await runInkCli(cli, args, { cwd: dir, timeoutMs: 1_500 });
      expect(run.timedOut).toBe(true);
      expect(pluginPid()).toBeGreaterThan(0);
      await expect.poll(() => alive(pluginPid()), { timeout: 5_000 }).toBe(false);
    });

    it("on cancel, and settles without waiting for the plugin to finish", async () => {
      const { cli, args, dir, pluginPid, alive } = startWithPlugin();
      const controller = new AbortController();
      let settled = false;
      const running = runInkCli(cli, args, {
        cwd: dir,
        timeoutMs: 600_000,
        signal: controller.signal,
      });
      void running.finally(() => (settled = true));
      await expect.poll(pluginPid).toBeGreaterThan(0);
      controller.abort();
      // The plugin inherits ink's stdout, so only its exit lets the run settle.
      await expect.poll(() => settled, { timeout: 5_000 }).toBe(true);
      expect((await running).timedOut).toBe(false);
      await expect.poll(() => alive(pluginPid()), { timeout: 5_000 }).toBe(false);
    });

    it("when the app quits, however long its timeout", async () => {
      const { args, cli, dir, pluginPid, alive } = startWithPlugin("setInterval(() => {}, 1000);");
      const app = NodeChildProcess.spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const { runInkCli } = await import(${JSON.stringify(NodeURL.pathToFileURL(NodePath.join(import.meta.dirname, "inkUtil.ts")).href)});
           process.once("SIGTERM", () => process.exit(0));
           void runInkCli(${JSON.stringify(cli)}, ${JSON.stringify(args)}, { cwd: ${JSON.stringify(dir)}, timeoutMs: 600_000 });`,
        ],
        { stdio: ["ignore", "ignore", "inherit"] },
      );
      await expect.poll(pluginPid, { timeout: 10_000 }).toBeGreaterThan(0);
      app.kill();
      await expect.poll(() => alive(pluginPid()), { timeout: 5_000 }).toBe(false);
    });

    it("when its output overflows", async () => {
      const { cli, args, dir, pluginPid, alive } = startWithPlugin(
        "process.stdout.write('0'.repeat(4096));",
      );
      const run = await runInkCli(cli, args, {
        cwd: dir,
        timeoutMs: 600_000,
        maxBuffer: 1024,
      });
      expect(run).toMatchObject({ code: null, timedOut: false });
      expect(run.stdout).toHaveLength(1024);
      expect(run.stderr).toContain("maxBuffer");
      await expect.poll(() => alive(pluginPid()), { timeout: 5_000 }).toBe(false);
    });

    it("on Windows through taskkill on the whole tree, and ends ink itself if taskkill fails", () => {
      const launches: { file: string; args: readonly string[]; options: unknown }[] = [];
      const exitWith = (code: number | null, error = false) =>
        ((file: string, args: readonly string[], options: unknown) => {
          launches.push({ file, args, options });
          const taskkill = new NodeEvents.EventEmitter();
          queueMicrotask(() =>
            error ? taskkill.emit("error", new Error("ENOENT")) : taskkill.emit("exit", code),
          );
          return taskkill;
        }) as unknown as typeof NodeChildProcess.spawn;
      const fakeInk = () => {
        const kills: unknown[] = [];
        const child = Object.assign(new NodeEvents.EventEmitter(), {
          pid: 4242,
          exitCode: null,
          signalCode: null,
          kill: (signal: unknown) => kills.push(signal),
        }) as unknown as NodeChildProcess.ChildProcess;
        return { child, kills };
      };
      const env = { SystemRoot: String.raw`D:\Win` };

      const ok = fakeInk();
      stopInkTree(ok.child, { platform: "win32", env, spawn: exitWith(0) });
      expect(launches).toEqual([
        {
          file: String.raw`D:\Win\System32\taskkill.exe`,
          args: ["/pid", "4242", "/T", "/F"],
          options: { stdio: "ignore", windowsHide: true },
        },
      ]);

      const failed = fakeInk();
      const missing = fakeInk();
      stopInkTree(failed.child, { platform: "win32", env, spawn: exitWith(1) });
      stopInkTree(missing.child, { platform: "win32", env, spawn: exitWith(null, true) });
      // ink already exited, but an orphaned plugin holds its pipes: let go of them, kill nothing.
      const destroyed: string[] = [];
      const pipe = (name: string) => ({ destroy: () => destroyed.push(name) });
      const exited = Object.assign(fakeInk().child, {
        exitCode: 101,
        stdin: pipe("stdin"),
        stdout: pipe("stdout"),
        stderr: pipe("stderr"),
      });
      stopInkTree(exited, { platform: "win32", env, spawn: exitWith(0) });
      expect(destroyed).toEqual(["stdin", "stdout", "stderr"]);
      expect(launches).toHaveLength(3);
      return Promise.resolve().then(() => {
        expect(ok.kills).toEqual([]);
        expect(failed.kills).toEqual(["SIGKILL"]);
        expect(missing.kills).toEqual(["SIGKILL"]);
      });
    });
  });

  it("survives a CLI that exits without reading its input", async () => {
    const run = await runInkCli(process.execPath, ["-e", "process.exit(3)"], {
      cwd: process.cwd(),
      timeoutMs: 10_000,
      stdin: "x".repeat(8 * 1024 * 1024),
    });
    expect(run.code).toBe(3);
  });

  it("caps background thumbnail renders on every host, and runInkCli keeps that cap", async () => {
    expect(
      [2, 4, 8, 12, 16, 32, 128].map((cores) => computeInkBackgroundRayonThreads(cores)),
    ).toEqual([1, 1, 2, 3, 4, 4, 4]);
    expect(buildInkBackgroundSubprocessEnv({}, 32).RAYON_NUM_THREADS).toBe("4");
    expect(buildInkBackgroundSubprocessEnv({}, 8).RAYON_NUM_THREADS).toBe("2");
    expect(buildInkBackgroundSubprocessEnv({ RAYON_NUM_THREADS: "12" }, 32).RAYON_NUM_THREADS).toBe(
      "12",
    );

    // runInkCli re-applies the foreground env builder; a background cap must survive it, even on a
    // 4-core host where the foreground cap (3) differs.
    const echoRayon = (env: NodeJS.ProcessEnv) =>
      runInkCli(
        process.execPath,
        ["-e", "process.stdout.write(process.env.RAYON_NUM_THREADS ?? '')"],
        {
          cwd: process.cwd(),
          timeoutMs: 10_000,
          env,
        },
      );
    expect(
      (await echoRayon(buildInkBackgroundSubprocessEnv({ PATH: process.env.PATH }, 32))).stdout,
    ).toBe("4");
    expect(
      (await echoRayon(buildInkBackgroundSubprocessEnv({ PATH: process.env.PATH }, 4))).stdout,
    ).toBe("1");
  });
});

describe("unified ink runtime launch", () => {
  const writeUnifiedManifest = (dir: string, manifest: Record<string, unknown>) => {
    NodeFS.mkdirSync(dir, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dir, "manifest.json"), JSON.stringify(manifest), "utf8");
  };

  it("launches `ink engine` from INK_BIN when the bundle manifest declares unified", () => {
    const root = makeTempDir("ink-unified-manifest-");
    const binDir = NodePath.join(root, "bin");
    const ink = NodePath.join(binDir, "ink");
    writeExecutableScript(ink);
    // A stale split engine next to a unified bundle must not win.
    writeExecutableScript(NodePath.join(binDir, "ink-engine"));
    writeUnifiedManifest(binDir, { binaries: { unified: true } });

    expect(resolveInkEngineLaunch(root, "linux", { INK_BIN: ink, PATH: "" })).toEqual({
      binary: ink,
      baseArgs: ["engine"],
      runtimeMode: "unified",
    });
  });

  it("falls back to unified `ink engine` when INK_BIN has no sibling ink-engine", () => {
    const root = makeTempDir("ink-unified-fallback-");
    const ink = NodePath.join(root, "bin", "ink");
    writeExecutableScript(ink);

    expect(resolveInkEngineLaunch(root, "linux", { INK_BIN: ink, PATH: "" })).toEqual({
      binary: ink,
      baseArgs: ["engine"],
      runtimeMode: "unified",
    });
  });

  it("prefers a sibling legacy ink-engine when the manifest is not unified", () => {
    const root = makeTempDir("ink-legacy-sibling-");
    const binDir = NodePath.join(root, "bin");
    const ink = NodePath.join(binDir, "ink");
    const engine = NodePath.join(binDir, "ink-engine");
    writeExecutableScript(ink);
    writeExecutableScript(engine);
    writeUnifiedManifest(binDir, { unified: false });

    expect(resolveInkEngineLaunch(root, "linux", { INK_BIN: ink, PATH: "" })).toEqual({
      binary: engine,
      baseArgs: [],
      runtimeMode: "separate",
    });
  });

  it("honors an explicit INK_ENGINE_BIN and never silently falls back", () => {
    const root = makeTempDir("ink-explicit-engine-");
    const engine = NodePath.join(root, "legacy", "ink-engine");
    const ink = NodePath.join(root, "unified", "ink");
    writeExecutableScript(engine);
    writeExecutableScript(ink);

    expect(resolveInkEngineLaunch(root, "linux", { INK_ENGINE_BIN: engine, INK_BIN: ink })).toEqual(
      { binary: engine, baseArgs: [], runtimeMode: "separate" },
    );
    expect(resolveInkEngineLaunch(root, "linux", { INK_ENGINE_BIN: ink })).toEqual({
      binary: ink,
      baseArgs: ["engine"],
      runtimeMode: "unified",
    });
    expect(
      resolveInkEngineLaunch(root, "linux", {
        INK_ENGINE_BIN: NodePath.join(root, "missing", "ink-engine"),
        INK_BIN: ink,
      }),
    ).toBeNull();
  });

  it("scans PATH: unified bundle first, then legacy ink-engine, then a bare ink", () => {
    const root = makeTempDir("ink-path-scan-");
    const bareInkDir = NodePath.join(root, "bare");
    const legacyDir = NodePath.join(root, "legacy");
    const unifiedDir = NodePath.join(root, "unified");
    writeExecutableScript(NodePath.join(bareInkDir, "ink"));
    writeExecutableScript(NodePath.join(legacyDir, "ink-engine"));
    writeExecutableScript(NodePath.join(unifiedDir, "ink"));
    writeUnifiedManifest(unifiedDir, { unified: true });

    expect(
      resolveInkEngineLaunch(root, "linux", {
        PATH: [bareInkDir, legacyDir, unifiedDir].join(":"),
      }),
    ).toEqual({
      binary: NodePath.join(unifiedDir, "ink"),
      baseArgs: ["engine"],
      runtimeMode: "unified",
    });
    expect(
      resolveInkEngineLaunch(root, "linux", { PATH: [bareInkDir, legacyDir].join(":") }),
    ).toEqual({
      binary: NodePath.join(legacyDir, "ink-engine"),
      baseArgs: [],
      runtimeMode: "separate",
    });
    expect(resolveInkEngineLaunch(root, "linux", { PATH: bareInkDir })).toEqual({
      binary: NodePath.join(bareInkDir, "ink"),
      baseArgs: ["engine"],
      runtimeMode: "unified",
    });
  });

  it("uses the runtime from the checkout root and Ink Build launch directories", () => {
    const root = makeTempDir();
    writeExecutableScript(NodePath.join(root, "ink/app/target/release/ink-engine"));
    for (const profile of ["debug", "fast", "release"]) {
      const binary = NodePath.join(root, "ink/runtime/target", profile, "ink");
      writeExecutableScript(binary);
      for (const dir of [".", "ink/build", "ink/build/apps/server"]) {
        expect(resolveInkEngineLaunch(NodePath.join(root, dir), "linux", {})).toEqual({
          binary,
          baseArgs: ["engine"],
          runtimeMode: "unified",
        });
      }
    }
  });

  it("finds a dev-built unified ink when no ink-engine exists anywhere", () => {
    const root = makeTempDir("ink-dev-unified-");
    const devInk = NodePath.join(root, "ink", "sim", "target", "release", "ink");
    writeExecutableScript(devInk);

    expect(resolveInkEngineLaunch(root, "linux", { PATH: "" })).toEqual({
      binary: devInk,
      baseArgs: ["engine"],
      runtimeMode: "unified",
    });
    expect(resolveInkEngineLaunch(makeTempDir("ink-dev-empty-"), "linux", { PATH: "" })).toBeNull();
  });

  // A signal would end it before it can stop the checks it started, which then run on for minutes.
  it("shuts down an engine by closing stdin after the ready line", async () => {
    const project = makeTempDir("Ink Project ");
    const script = NodePath.join(project, "test engine.cjs");
    NodeFS.writeFileSync(
      script,
      [
        'process.stdin.on("end", () => {',
        // Signal 0 only checks that the engine leads its own group. Otherwise
        // quitting the desktop kills it along with the backend, before EOF.
        '  if (process.platform !== "win32") process.kill(-process.pid, 0);',
        "  process.exit(0);",
        "}).resume();",
        'console.log(JSON.stringify({ready:true,apiUrl:"http://127.0.0.1:1",apiToken:"a",mcpUrl:"http://127.0.0.1:2/mcp",mcpToken:"b"}));',
        "setTimeout(() => process.exit(1), 5000);",
      ].join("\n"),
    );
    const platform = HostProcess.Platform.defaultValue();
    const started = await spawnInkEngine(process.execPath, project, {
      platform,
      extraArgs: [script],
    });
    const pool = createInkEnginePool({
      defaultProject: project,
      platform,
      spawnEngine: async () => started,
    });
    const exit = new Promise<number | null>((resolve) => started.child.once("exit", resolve));
    await pool.startDefault();
    pool.dispose();
    expect(await exit).toBe(0);
    expect(started.child.killed).toBe(false);
  });

  it("resolves a unified Windows ink.exe bundle from PATH and INK_BIN", () => {
    const root = makeTempDir("ink-unified-win-");
    const binDir = NodePath.join(root, "Program Files", "Ink Build", "bin");
    NodeFS.mkdirSync(binDir, { recursive: true });
    const inkExe = NodePath.join(binDir, "ink.exe");
    NodeFS.writeFileSync(inkExe, "MZ", "utf8");
    writeUnifiedManifest(binDir, { unified: true });

    const expected = { binary: inkExe, baseArgs: ["engine"], runtimeMode: "unified" };
    expect(
      resolveInkEngineLaunch(root, "win32", { Path: `"${binDir}";C:\\Windows\\System32` }),
    ).toEqual(expected);
    expect(
      resolveInkEngineLaunch(root, "win32", { INK_BIN: `"${NodePath.join(binDir, "ink")}"` }),
    ).toEqual(expected);
    expect(resolveInkEngineLaunch(root, "win32", { INK_ENGINE_BIN: inkExe })).toEqual(expected);
  });

  it("spawns `ink engine --project ...` and reports the unified binary as the ink CLI", async () => {
    const dir = makeTempDir("ink-unified-spawn-");
    const project = NodePath.join(dir, "My Project");
    NodeFS.mkdirSync(project, { recursive: true });
    const argsDump = NodePath.join(dir, "args.json");
    const ink = NodePath.join(dir, "bin", "ink");
    writeExecutableScript(
      ink,
      [
        `#!${process.execPath}`,
        `require("node:fs").writeFileSync(${JSON.stringify(argsDump)}, JSON.stringify(process.argv.slice(2)));`,
        'console.log(JSON.stringify({ready:true,apiUrl:"http://127.0.0.1:1",apiToken:"a",mcpUrl:"http://127.0.0.1:2/mcp",mcpToken:"b"}));',
        "setTimeout(() => {}, 5000);",
      ].join("\n"),
    );

    const resumeModel = NodePath.join(project, "sensor lid.ink");
    for (const options of [
      {},
      { extraArgs: ["engine"], runtimeMode: "unified" as const },
      { resumeModel },
      { resumeModel: null, includeInitialModel: true },
    ]) {
      const spawned = await spawnInkEngine(ink, project, {
        platform: "linux",
        env: { PATH: process.env.PATH, INK_INITIAL_MODEL: resumeModel },
        startupTimeoutMs: 5_000,
        includeInitialModel: false,
        ...options,
      });
      try {
        expect(JSON.parse(NodeFS.readFileSync(argsDump, "utf8"))).toEqual([
          "engine",
          "--project",
          project,
          "--port",
          "0",
          "--exit-on-stdin-eof",
          ...(options.resumeModel ? ["--model", resumeModel] : []),
        ]);
        expect(spawned.endpoint.inkCli).toBe(ink);
      } finally {
        spawned.child.kill("SIGKILL");
      }
    }
  });

  effectIt.effect(
    "fails fast when a project folder is missing, times out hung proxy/SSE requests cleanly, and pauses failing project slots",
    () =>
      Effect.gen(function* () {
        const missingDir = NodePath.join(makeTempDir("ink-missing-parent-"), "deleted-project");
        const spawnErr: unknown = yield* Effect.promise(() =>
          spawnInkEngine(process.execPath, missingDir, { platform: "linux" }).then(
            () => null,
            (error) => error,
          ),
        );
        expect(spawnErr).toBeInstanceOf(InkEngineStartupError);
        expect((spawnErr as InkEngineStartupError).message).toContain(
          "Project folder no longer exists",
        );
        expect((spawnErr as InkEngineStartupError).hint).toContain("moved or deleted");

        // Hung loopback server: never responds to /state or /events, and resets /crash.
        const project = makeTempDir("ink-resilience-");
        const hungServer = NodeHttp.createServer((req, res) => {
          if (req.url === "/crash") {
            res.socket?.destroy();
            return;
          }
          // Leave /state and /events hanging intentionally.
        });
        yield* Effect.promise(
          () => new Promise<void>((resolve) => hungServer.listen(0, "127.0.0.1", resolve)),
        );
        const port = (hungServer.address() as { readonly port: number }).port;
        const pool = createInkEnginePool({
          defaultProject: project,
          platform: "linux",
          proxyTimeoutMs: 120,
          eventsConnectTimeoutMs: 120,
          spawnEngine: async (root) => {
            if (root !== NodeFS.realpathSync(project)) {
              throw new Error("boom");
            }
            return {
              child: null,
              endpoint: {
                apiUrl: `http://127.0.0.1:${port}`,
                apiToken: "tok",
                mcpUrl: `http://127.0.0.1:${port}/mcp`,
                mcpToken: "mcp",
                inkCli: "/usr/bin/ink",
                project: root,
                version: "0.3.0",
                startupMs: 1,
                instanceId: "hung-1",
              },
            };
          },
        });

        try {
          const timeoutRes = yield* pool.service.proxyJson("GET", "/state");
          expect(timeoutRes.status).toBe(504);
          expect(JSON.parse(new TextDecoder().decode(timeoutRes.body))).toMatchObject({
            error: expect.stringContaining("timed out handling /state"),
          });

          const crashRes = yield* pool.service.proxyJson("GET", "/crash");
          expect(crashRes.status).toBe(502);
          expect(JSON.parse(new TextDecoder().decode(crashRes.body))).toMatchObject({
            error: expect.stringContaining("disconnected while handling /crash"),
          });

          const eventsStream = yield* pool.service.openEventsStream();
          expect(eventsStream).toBeNull();

          // Non-default failing project slot pauses auto-restart after 5 failed attempts.
          const brokenProject = makeTempDir("ink-broken-proj-");
          const brokenHandle = pool.service.forProject(brokenProject);
          for (let i = 0; i < 7; i++) {
            const res = yield* brokenHandle.proxyJson("GET", "/state");
            expect(res.status).toBe(503);
          }
          const st = brokenHandle.status();
          expect(st.startupAttempts).toBe(5);
          expect(st.reason).toContain("auto-restart paused");
        } finally {
          pool.dispose();
          hungServer.closeAllConnections?.();
          yield* Effect.promise(
            () => new Promise<void>((resolve) => hungServer.close(() => resolve())),
          );
        }
      }),
  );

  effectIt.effect("aborts a stalled startup and launches a fresh attempt on restart", () =>
    Effect.gen(function* () {
      const project = makeTempDir("ink-stalled-restart-");
      let attempts = 0;
      let firstSignal: AbortSignal | undefined;
      let firstStopped = false;
      const firstStart: { resolve: ((value: SpawnedInkEngine) => void) | null } = { resolve: null };

      const pool = createInkEnginePool({
        defaultProject: project,
        platform: "linux",
        spawnEngine: (_root, _isDefault, _stderr, signal) => {
          attempts += 1;
          if (attempts === 1) {
            firstSignal = signal;
            return new Promise<SpawnedInkEngine>((resolve) => {
              firstStart.resolve = resolve;
            });
          }
          return Promise.resolve({
            child: null,
            endpoint: {
              apiUrl: "http://127.0.0.1:41002",
              apiToken: "tok-2",
              mcpUrl: "http://127.0.0.1:41002/mcp",
              mcpToken: "mcp-2",
              inkCli: "/usr/bin/ink",
              project,
              version: "0.3.0",
              startupMs: 5,
              instanceId: "inst-2",
            },
          });
        },
      });

      try {
        // Kick off the initial stalled default startup.
        const pendingDefault = pool.startDefault();
        expect(attempts).toBe(1);
        expect(pool.service.status().bootState).toBe("starting");
        expect(firstSignal?.aborted).toBe(false);

        const restarted = yield* pool.service.restart();
        expect(firstSignal?.aborted).toBe(true);
        expect(attempts).toBe(2);
        expect(restarted.available).toBe(true);
        expect(restarted.bootState).toBe("ready");

        // Even if the superseded first startup resolves later, its handle is torn down and ignored.
        firstStart.resolve?.({
          child: null,
          stop: () => {
            firstStopped = true;
          },
          endpoint: {
            apiUrl: "http://127.0.0.1:41001",
            apiToken: "tok-1",
            mcpUrl: "http://127.0.0.1:41001/mcp",
            mcpToken: "mcp-1",
            inkCli: "/usr/bin/ink",
            project,
            version: "0.3.0",
            startupMs: 5,
            instanceId: "inst-1",
          },
        });
        yield* Effect.promise(() => pendingDefault);
        expect(firstStopped).toBe(true);
        expect(pool.service.status().available).toBe(true);
        expect(pool.service.status().startupAttempts).toBe(2);
      } finally {
        pool.dispose();
      }
    }),
  );
});
