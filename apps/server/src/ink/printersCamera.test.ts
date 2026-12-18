// oxlint-disable effecttsgo/node-builtin-import -- Stand-in transcoder processes and a real HTTP socket.
import type * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeDiagnosticsChannel from "node:diagnostics_channel";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer } from "effect/http";
import { it } from "@effect/vitest";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";
import type { InkHttpDeps } from "./http/shared.ts";
import { camera, rtspManifest } from "./printersCamera.ts";
import { makePrinterHub, makePrinterRoutes, type Monitor } from "./printersRoutes.ts";
import { parsePrinter } from "./printersStore.ts";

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
function observeChild(message: unknown) {
  children.add((message as { process: NodeChildProcess.ChildProcess }).process);
}
beforeEach(() => {
  channel.subscribe(observeChild);
});
afterEach(() => {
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
function rtspPrinter() {
  return parsePrinter({
    name: "Enclosed",
    host: "10.0.0." + NodeCrypto.randomInt(2, 200),
    serial: NodeCrypto.randomBytes(7).toString("hex"),
    accessCode: NodeCrypto.randomBytes(4).toString("hex"),
    model: "X2D",
  });
}

/** The stand-in records only a digest of stdin, then streams frames, stalls, or exits. */
function transcoder(mode: "frames" | "stall" | "exit") {
  const dir = temp();
  const digest = NodePath.join(dir, "digest");
  const script = NodePath.join(dir, "ffmpeg.cjs");
  NodeFS.writeFileSync(
    script,
    `const fs = require("node:fs");
setTimeout(() => process.exit(), 60000);
const hash = require("node:crypto").createHash("sha256");
process.stdin.on("data", (chunk) => hash.update(chunk)).on("end", () => {
  fs.writeFileSync(${JSON.stringify(digest)}, hash.digest("hex"));
});
const mode = ${JSON.stringify(mode)};
if (mode === "exit") process.exit(1);
setInterval(() => {
  if (mode === "frames") process.stdout.write(Buffer.from([255, 216, 42, 255, 217]));
}, 25);
`,
  );
  const bin = NodePath.join(dir, "ffmpeg");
  NodeFS.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, {
    mode: 0o755,
  });
  return {
    bin,
    child: () => {
      const child = [...children].find((entry) => entry.spawnfile === bin);
      if (!child) throw Error("Transcoder was not started");
      return child;
    },
    received: async (manifest: string) => {
      const expected = NodeCrypto.createHash("sha256").update(manifest).digest("hex");
      await vi.waitFor(() => expect(NodeFS.readFileSync(digest, "utf8")).toBe(expected), {
        timeout: 5000,
      });
    },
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
        const monitor: Monitor = {
          current: () => ({ state: "offline" }),
          heard: () => false,
          token: () => "0-0-0-0-0",
          close: () => ({}) as ReturnType<Monitor["close"]>,
          send: async () => {},
        };
        const hub = makePrinterHub(dir, dir, () => monitor);
        hub.store.add(rtspPrinter());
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
          undefined,
          (printer) => camera(printer, { ffmpeg: fake.bin }),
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
          await fake.received(rtspManifest(p));
          expect(process.spawnargs.some((arg) => arg.includes(p.accessCode))).toBe(false);
          return process;
        });
        // Leaving the printer, closing the panel or switching printers drops the HTTP request.
        request.destroy();
        yield* Effect.promise(() => exited(child));
      }),
    ),
);

it("lets go of a transcoder that stalls, exits or never starts, and ends the stream", async () => {
  const p = rtspPrinter();
  // Start the real process on a stopped clock, so slow startup cannot race the deadline.
  const stalled = transcoder("stall");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const stalledStream = camera(p, { ffmpeg: stalled.bin });
    const child = stalled.child();
    await stalled.received(rtspManifest(p));
    vi.advanceTimersByTime(20_000);
    expect(await drain(stalledStream)).toBe(0);
    await exited(child);
  } finally {
    vi.useRealTimers();
  }
  // A transcoder that gives up on its own (camera unreachable) ends the stream cleanly.
  const gone = transcoder("exit");
  expect(await drain(camera(p, { ffmpeg: gone.bin }))).toBe(0);
  // A missing transcoder ends the stream instead of throwing into the server.
  expect(await drain(camera(p, { ffmpeg: NodePath.join(temp(), "missing") }))).toBe(0);
});

it("kills the transcoder when the stream is cancelled before the first frame", async () => {
  const fake = transcoder("stall");
  const reader = camera(rtspPrinter(), { ffmpeg: fake.bin }).getReader();
  const child = fake.child();
  await reader.cancel();
  await exited(child);
});
