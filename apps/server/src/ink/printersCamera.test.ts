// oxlint-disable effecttsgo/node-builtin-import -- Stand-in transcoder processes and a real HTTP socket.
import type * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeDiagnosticsChannel from "node:diagnostics_channel";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as NodeNet from "node:net";
import * as NodeTls from "node:tls";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { it } from "@effect/vitest";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";
import type { InkHttpDeps } from "./http/shared.ts";
import { camera, CAMERA_UNVERIFIED, rtspManifest } from "./printersCamera.ts";
import { makePrinterHub, makePrinterRoutes } from "./printersRoutes.ts";
import { parsePrinter } from "./printersStore.ts";
import { fakeBridge, selfSigned } from "./testHelpers.ts";

const dirs: string[] = [];
function temp() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "printer-camera-test-"));
  dirs.push(dir);
  return dir;
}
// Observe the actual child handle from spawn, including cancellation before Node starts.
// Never signal a numeric pid that may already have been reused.
const children = new Set<NodeChildProcess.ChildProcess>();
const channel = NodeDiagnosticsChannel.channel("child_process");
const closing: Array<() => void> = [];
function observeChild(message: unknown) {
  children.add((message as { process: NodeChildProcess.ChildProcess }).process);
}
beforeEach(() => {
  channel.subscribe(observeChild);
});
afterEach(() => {
  for (const close of closing.splice(0)) close();
  channel.unsubscribe(observeChild);
  for (const child of children) {
    if (
      dirs.some((dir) => child.spawnfile === NodePath.join(dir, "ffmpeg")) &&
      child.exitCode === null &&
      child.signalCode === null
    )
      child.kill("SIGKILL");
  }
  children.clear();
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});
const SERIAL = "01S00C3B0900417";
const own = selfSigned(SERIAL);
function printer(model = "X2D") {
  return parsePrinter({
    name: "Enclosed",
    host: "10.0.0." + NodeCrypto.randomInt(2, 200),
    serial: SERIAL,
    accessCode: NodeCrypto.randomBytes(4).toString("hex"),
    model,
    certificate: own.cert,
  });
}
/** The printer as the camera reaches it in these tests: on this machine. */
const here = (model?: string) => ({ ...printer(model), host: "127.0.0.1" });

/** A printer's camera port: keeps what it is sent and answers an RTSP request. */
async function cameraPort(credentials = own) {
  const received: Buffer[] = [];
  let closed!: () => void;
  const gone = new Promise<void>((resolve) => (closed = resolve));
  const sockets = new Set<NodeTls.TLSSocket>();
  const server = NodeTls.createServer(credentials, (socket) => {
    sockets.add(socket);
    socket.on("data", (chunk: Buffer) => {
      received.push(chunk);
      if (chunk.includes("RTSP/1.0")) socket.write("RTSP/1.0 200 OK\r\n\r\n");
    });
    socket.on("error", () => {});
  });
  // A caller that hangs up mid-handshake never becomes a TLS session, only a connection.
  server.on("connection", (raw) => raw.on("close", () => closed()));
  server.on("tlsClientError", () => {});
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return {
    port: (server.address() as NodeNet.AddressInfo).port,
    received: () => Buffer.concat(received).toString("latin1"),
    /** A connection to it has closed. */
    gone,
  };
}

/**
 * Stands in for ffmpeg: records the port and a digest of its stdin, then speaks through that port
 * and streams frames, stalls, or exits.
 */
function transcoder(mode: "frames" | "stall" | "exit") {
  const dir = temp();
  const seen = NodePath.join(dir, "seen");
  const script = NodePath.join(dir, "ffmpeg.cjs");
  NodeFS.writeFileSync(
    script,
    `const fs = require("node:fs");
setTimeout(() => process.exit(), 60000);
let input = "";
process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
  const port = Number(/@127[.]0[.]0[.]1:([0-9]+)/.exec(input)?.[1]);
  const digest = require("node:crypto").createHash("sha256").update(input).digest("hex");
  fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ port, digest }));
  const mode = ${JSON.stringify(mode)};
  if (mode === "exit") process.exit(1);
  if (mode !== "frames") return;
  const tunnel = require("node:net").connect(port, "127.0.0.1", () =>
    tunnel.write("OPTIONS * RTSP/1.0\\r\\n\\r\\n"));
  tunnel.once("data", () =>
    setInterval(() => process.stdout.write(Buffer.from([255, 216, 42, 255, 217])), 25));
});
`,
  );
  const bin = NodePath.join(dir, "ffmpeg");
  NodeFS.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, {
    mode: 0o755,
  });
  const started = () => [...children].find((entry) => entry.spawnfile === bin);
  return {
    bin,
    started,
    child: () => {
      const child = started();
      if (!child) throw Error("Transcoder was not started");
      return child;
    },
    /** Resolves once it was given exactly this printer's stream. */
    received: (p: ReturnType<typeof printer>) =>
      vi.waitFor(
        () => {
          const { port, digest } = JSON.parse(NodeFS.readFileSync(seen, "utf8")) as {
            port: number;
            digest: string;
          };
          const expected = NodeCrypto.createHash("sha256").update(rtspManifest(p, port));
          expect(digest).toBe(expected.digest("hex"));
        },
        { timeout: 5000 },
      ),
  };
}
async function exited(child: NodeChildProcess.ChildProcess) {
  await vi.waitFor(() => expect(child.signalCode).toBe("SIGKILL"), { timeout: 3000 });
}
async function drain(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return bytes;
    bytes += value.length;
  }
}

it.effect(
  "stops the transcoder when a viewer disconnects mid-stream from the real HTTP server",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = temp();
        const fake = transcoder("frames");
        const port = yield* Effect.promise(() => cameraPort());
        const hub = makePrinterHub(
          dir,
          dir,
          fakeBridge(() => ({ state: "offline" })),
        );
        hub.store.add(printer());
        const p = hub.store.list()[0]!;
        const routes = makePrinterRoutes(
          {
            config: { baseDir: dir },
            homeDir: dir,
            resolveProjectRoot: () => Effect.succeed(null),
            auth: {
              getSessionState: () =>
                Effect.succeed({
                  authenticated: true,
                  permissions: ["orchestration:operate"],
                  sessionId: "session",
                }),
            },
          } as unknown as InkHttpDeps,
          hub,
          (saved, options) =>
            camera({ ...saved, host: "127.0.0.1" }, { ...options, port: port.port }),
          () => fake.bin,
        );
        yield* Effect.addFinalizer(() => Effect.sync(() => routes.dispose()));
        const services = yield* Layer.build(
          HttpRouter.serve(routes.layer, { disableListenLog: true, disableLogger: true }).pipe(
            Layer.provideMerge(NodeHttpServer.layerTest),
          ),
        );
        const address = Context.get(services, HttpServer.HttpServer).address;
        if (address._tag === "UnixPathAddress") return yield* Effect.die("expected TCP address");
        const request = NodeHttp.request(`http://127.0.0.1:${address.port}/api/ink/printers`, {
          method: "POST",
          agent: false,
          headers: { "content-type": "application/json" },
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => request.destroy()));
        request.end(JSON.stringify({ action: "camera", id: p.id }));
        const child = yield* Effect.promise(async () => {
          const response = await new Promise<NodeHttp.IncomingMessage>((resolve, reject) =>
            request.once("response", resolve).once("error", reject),
          );
          expect(response.headers["content-type"]).toContain("multipart/x-mixed-replace");
          // HTTP may split a frame anywhere. Keep the socket open until the explicit disconnect.
          const jpeg = Buffer.from([255, 216, 42, 255, 217]);
          let first = Buffer.alloc(0);
          for await (const chunk of response.iterator({ destroyOnReturn: false })) {
            first = Buffer.concat([first, chunk]);
            if (first.includes(jpeg) || first.length > 1024) break;
          }
          expect(first.includes(jpeg)).toBe(true);
          const process = fake.child();
          await fake.received({ ...p, host: "127.0.0.1" });
          expect(process.spawnargs.some((arg) => arg.includes(p.accessCode))).toBe(false);
          // What the transcoder sends travels on the verified connection.
          expect(port.received()).toContain("OPTIONS * RTSP/1.0");
          return process;
        });
        // Leaving the printer, closing the panel or switching printers drops the HTTP request.
        request.destroy();
        yield* Effect.promise(() => exited(child));
        yield* Effect.promise(() => port.gone);
      }),
    ),
);

it("lets go of a transcoder that stalls, exits or never starts, and ends the stream", async () => {
  const p = here();
  const { port } = await cameraPort();
  // Start the real process on a stopped clock, so slow startup cannot race the deadline.
  const stalled = transcoder("stall");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const stalledStream = camera(p, { port, ffmpeg: stalled.bin });
    await stalled.received(p);
    const child = stalled.child();
    vi.advanceTimersByTime(20_000);
    expect(await drain(stalledStream)).toBe(0);
    await exited(child);
  } finally {
    vi.useRealTimers();
  }
  // A transcoder that gives up on its own (camera unreachable) ends the stream cleanly.
  const gone = transcoder("exit");
  expect(await drain(camera(p, { port, ffmpeg: gone.bin }))).toBe(0);
  // A missing transcoder ends the stream instead of throwing into the server.
  expect(await drain(camera(p, { port, ffmpeg: NodePath.join(temp(), "missing") }))).toBe(0);
});

it("kills the transcoder when the stream is cancelled before the first frame", async () => {
  const fake = transcoder("stall");
  const p = here();
  const server = await cameraPort();
  const reader = camera(p, { port: server.port, ffmpeg: fake.bin }).getReader();
  await fake.received(p);
  const child = fake.child();
  await reader.cancel();
  await exited(child);
  await server.gone;
});

it.each(["P1S", "X2D"])(
  "gives a camera that shows another certificate nothing (%s)",
  async (model) => {
    // It names the same serial: only the very certificate that was saved will do.
    const server = await cameraPort(selfSigned(SERIAL));
    const fake = transcoder("exit");
    const ended = drain(camera(here(model), { port: server.port, ffmpeg: fake.bin })).then(
      () => "closed",
      (error: Error) => error.message,
    );
    await Promise.race([server.gone, ended]);
    expect(server.received()).toBe("");
    expect(await ended).toBe(CAMERA_UNVERIFIED);
    expect(fake.started()).toBeUndefined();
  },
);

it("asks no camera anything without a certificate to hold it to", async () => {
  const server = await cameraPort();
  const { certificate: _, ...unpinned } = here("P1S");
  await expect(drain(camera(unpinned, { port: server.port }))).rejects.toMatchObject({
    message: CAMERA_UNVERIFIED,
  });
  expect(server.received()).toBe("");
});
