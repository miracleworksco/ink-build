// oxlint-disable effecttsgo/node-builtin-import -- Isolated temporary userdata and executable fixtures.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { makePrinterHub, makePrinterRoutes } from "./printersRoutes.ts";
import type { InkHttpDeps } from "./http/shared.ts";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeTls from "node:tls";
import { it, expect, afterEach, vi } from "vite-plus/test";
import { FFMPEG_MISSING, camera, findFfmpeg, jpegReader, rtspManifest } from "./printersCamera.ts";
import {
  bridgePrinter,
  BridgeFailure,
  type ConnectionProblem,
  type PrintBridge,
  type Report,
} from "./printBridge.ts";
import { models, parsePrinter, makeStore, rtspCameraModels } from "./printersStore.ts";
import { checklist } from "./checklist.ts";
import {
  createTempDirTracker,
  FAKE_PEM,
  fakeBridge,
  selfSigned,
  writeExecutableScript,
} from "./testHelpers.ts";
import { standaloneHelp, unifiedHelp } from "./printers.testkit.ts";
import { projectInput, detectSlicers, resolvePrint } from "./slicerBridge.ts";

const { makeTempDir: temp, cleanup } = createTempDirTracker("printers-test-");
afterEach(cleanup);
function fixture() {
  return {
    name: "Workshop",
    host: [10, 0, 0, NodeCrypto.randomInt(2, 200)].join("."),
    serial: NodeCrypto.randomBytes(7).toString("hex"),
    accessCode: NodeCrypto.randomBytes(4).toString("hex"),
    model: "X1C",
  };
}
it("reads split headers and coalesced frames from both camera families", () => {
  const jpg = Buffer.from([255, 216, 42, 255, 217]);
  const header = Buffer.alloc(16);
  header.writeUInt32LE(jpg.length);
  for (const native of [true, false]) {
    const parse = jpegReader(native);
    const frame = native ? Buffer.concat([header, jpg]) : jpg;
    expect(parse(frame.subarray(0, 3))).toEqual([]);
    expect(parse(Buffer.concat([frame.subarray(3), frame]))).toEqual([jpg, jpg]);
  }
  header.writeUInt32LE(0xffffffff);
  expect(() => jpegReader(true)(header)).toThrow();
  expect(() => jpegReader(false)(Buffer.alloc(4 * 1024 * 1024 + 1))).toThrow();
  const manifest = rtspManifest(parsePrinter({ ...fixture(), model: "X2D" }), 5000);
  expect(manifest).toContain("option rtsp_transport tcp");
  // ffmpeg speaks only to the near end of the connection Ink Build verified.
  expect(manifest).toContain("@127.0.0.1:5000/streaming/live/1'");
  expect(manifest).not.toContain("tls");
});
it("streams camera frames and closes the printer socket when the viewer cancels", async () => {
  const own = selfSigned("01S00C3B0900417");
  const jpg = Buffer.from([255, 216, 42, 255, 217]);
  const header = Buffer.alloc(16);
  header.writeUInt32LE(jpg.length);
  let hello = Buffer.alloc(0);
  let closed!: () => void;
  const socketClosed = new Promise<void>((resolve) => (closed = resolve));
  const printer = NodeTls.createServer(own, (socket) => {
    socket.on("data", (chunk: Buffer) => {
      hello = Buffer.concat([hello, chunk]);
      if (hello.length >= 80) socket.write(Buffer.concat([header, jpg]));
    });
    socket.on("close", closed);
  });
  await new Promise<void>((resolve) => printer.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = printer.address() as { port: number };
    const saved = parsePrinter({ ...fixture(), model: "P1S", certificate: own.cert });
    const p = { ...saved, host: "127.0.0.1" };
    const reader = camera(p, { port }).getReader();
    const { value } = await reader.read();
    expect(Buffer.from(value!).includes(jpg)).toBe(true);
    // The access code only ever travels inside the TLS session's hello.
    expect(hello.subarray(48, 56).toString()).toBe(p.accessCode);
    await reader.cancel();
    await socketClosed;
  } finally {
    printer.close();
  }
});
it("accepts every Bambu model under its slicer and marketing names", () => {
  const names = {
    "Bambu Lab X1 Carbon": "X1C",
    "Bambu Lab X1": "X1",
    "Bambu Lab X1E": "X1E",
    "Bambu Lab P2S": "P2S",
    "Bambu Lab A1 mini": "A1 Mini",
    "Bambu Lab H2C": "H2C",
    "Bambu Lab H2S": "H2S",
    "Bambu Lab H3C": "H3C",
    "Bambu Lab X2D": "X2D",
  };
  for (const [name, model] of Object.entries(names))
    expect(parsePrinter({ ...fixture(), model: name }).model).toBe(model);
  // H3C serials are 18 characters starting with 32X.
  expect(parsePrinter({ ...fixture(), model: "H3C", serial: "32X0AB123456789012" })).toMatchObject({
    model: "H3C",
    serial: "32X0AB123456789012",
  });
  expect(() => parsePrinter({ ...fixture(), model: "H4X" })).toThrow();
  // Enclosed X and H machines stream RTSPS; P and A machines send JPEG frames on port 6000.
  expect(models.filter((m) => !rtspCameraModels.includes(m))).toEqual([
    "P1S",
    "P1P",
    "P2S",
    "A1",
    "A1 Mini",
  ]);
});
it("roundtrips private printer settings with stable ids and rejects duplicates", () => {
  const dir = temp();
  const store = makeStore(dir, dir);
  const input = fixture();
  store.add({ connections: [input] });
  const [saved] = makeStore(dir, dir).list();
  expect(saved?.name).toBe("Workshop");
  expect(() => store.add(input)).toThrow();
  expect(() => parsePrinter({ ...input, host: "example.org" })).toThrow();
  if (NodePath.sep === "/")
    expect(NodeFS.statSync(NodePath.join(dir, "ink/printers.json")).mode & 0o777).toBe(0o600);
  store.remove(saved?.id ?? "");
  expect(store.list()).toEqual([]);
});
it("imports PancakeSlicer connection metadata with its separate local code", () => {
  const home = temp();
  const dir = NodePath.join(home, ".config", "PancakeSlicer", "printers");
  NodeFS.mkdirSync(dir, { recursive: true });
  const { accessCode, ...record } = fixture();
  NodeFS.writeFileSync(
    NodePath.join(dir, "connections.json"),
    JSON.stringify({ connections: [{ ...record, id: "one", kind: "bambu-lan" }] }),
  );
  NodeFS.writeFileSync(NodePath.join(dir, "one.code"), accessCode + "\n");
  const store = makeStore(temp(), home, {});
  store.add(undefined, true);
  expect(store.list()[0]?.accessCode === accessCode).toBe(true);
});

it("retains unrelated checklist entries and isolates projects", () => {
  const dir = temp();
  checklist(dir, "a", "part", "ordered");
  checklist(dir, "a", "washer", "onHand");
  expect(checklist(dir, "b", "part").state).toBeNull();
  expect(checklist(dir, "a", "part").state).toBe("ordered");
  expect(checklist(dir, "a", "part", null).state).toBeNull();
  expect(checklist(dir, "a", "washer").state).toBe("onHand");
  expect(() => checklist(dir, "a", "washer", "invalid")).toThrow();
});
it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "rejects a local slice of a project file that has since reverted",
  async () => {
    const dir = temp();
    const bin = NodePath.join(dir, "ink-slicer");
    NodeFS.writeFileSync(
      bin,
      `#!/bin/sh
${standaloneHelp}
if [ "$1" = fit ]; then
  echo '{"sources":"current"}'
else
  for output do :; done
  echo gcode > "$output"
  echo '{"passed":true,"verification":{},"sources":"discarded"}'
fi`,
      { mode: 0o755 },
    );
    NodeFS.writeFileSync(NodePath.join(dir, "part.ink"), "(box 1 1 1)");
    const oldInk = NodePath.join(dir, "ink");
    writeExecutableScript(
      oldInk,
      `#!/bin/sh
if [ "$1" = --help ]; then printf 'Commands:\\n  mesh  Export mesh\\n'; exit 0; fi
echo "unknown command 'capabilities'" >&2
exit 1`,
    );
    vi.stubEnv("PATH", dir);
    vi.stubEnv("INK_SLICER_BIN", undefined);
    const hub = makePrinterHub(dir, dir, undefined, undefined, () => oldInk);
    try {
      await expect(hub.dryRun(dir, "part.ink", { model: "A1" }, "pla")).rejects.toThrow(/changed/);
    } finally {
      vi.unstubAllEnvs();
      hub.dispose();
    }
  },
);

it("cancels an in-flight local slicer when the printer hub closes", async () => {
  const dir = temp();
  const bin = NodePath.join(dir, "ink-slicer");
  NodeFS.writeFileSync(
    bin,
    `#!/bin/sh\n${standaloneHelp}\nfor output do :; done\necho gcode > "$output"\n`,
    {
      mode: 0o755,
    },
  );
  NodeFS.writeFileSync(NodePath.join(dir, "part.ink"), "(box 1 1 1)");
  vi.stubEnv("INK_SLICER_BIN", bin);
  const hub = makePrinterHub(dir, dir);
  try {
    const slicing = hub.dryRun(dir, "part.ink", { model: "A1" }, "pla");
    hub.dispose();
    await expect(slicing).rejects.toThrow(/shut down/i);
  } finally {
    vi.unstubAllEnvs();
    hub.dispose();
  }
});
// Process groups are POSIX; Windows has no wrapper-script slicers to stop this way.
it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "stops a wrapped slicer's own children when the printer hub closes",
  async () => {
    // Packaged slicers are often wrapper scripts. The real slicer holds the pipes open.
    const dir = temp();
    const bin = NodePath.join(dir, "ink-slicer");
    const pidFile = NodePath.join(dir, "worker.pid");
    NodeFS.writeFileSync(
      bin,
      `#!/bin/sh\n${standaloneHelp}\nsleep 300 &\necho $! > "${pidFile}"\nwait\n`,
      {
        mode: 0o755,
      },
    );
    NodeFS.writeFileSync(NodePath.join(dir, "part.ink"), "(box 1 1 1)");
    vi.stubEnv("INK_SLICER_BIN", bin);
    const hub = makePrinterHub(dir, dir);
    const workerPid = () => {
      try {
        return Number(NodeFS.readFileSync(pidFile, "utf8")) || 0;
      } catch {
        return 0;
      }
    };
    try {
      let settled = false;
      const slicing = hub.dryRun(dir, "part.ink", { model: "A1" }, "pla");
      slicing.catch(() => undefined).finally(() => (settled = true));
      await expect.poll(workerPid).toBeGreaterThan(0);
      hub.dispose();
      // Only the worker's exit closes its inherited stderr and lets the slice settle.
      await expect.poll(() => settled, { timeout: 10_000 }).toBe(true);
      await expect(slicing).rejects.toThrow(/shut down/i);
    } finally {
      vi.unstubAllEnvs();
      hub.dispose();
      try {
        if (workerPid()) process.kill(workerPid(), "SIGKILL");
      } catch {
        // Already stopped.
      }
    }
  },
);

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "falls back from a kernel-only Ink and rechecks replaced binaries",
  async () => {
    const dir = temp();
    const env = { PATH: dir };
    const ink = NodePath.join(dir, "ink");
    const legacy = NodePath.join(dir, "ink-slicer");
    const calls = NodePath.join(dir, "calls");
    writeExecutableScript(
      ink,
      `#!/bin/sh
echo "$*" >> "${calls}"
echo '{"ok":true,"schema_version":1,"manifest_digest":"old","binary_version":"1","commands":["mesh"]}'`,
    );
    writeExecutableScript(
      legacy,
      `#!/bin/sh
echo "$*" >> "${calls}"
${standaloneHelp}`,
    );
    expect((await detectSlicers(env)).ink).toBe(legacy);
    expect(await resolvePrint(ink, env)).toMatchObject({ file: legacy, slice: [], fit: ["fit"] });
    expect(NodeFS.readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      "capabilities --json",
      "--help",
    ]);
    writeExecutableScript(legacy);
    expect((await detectSlicers(env)).ink).toBeNull();
    NodeFS.unlinkSync(legacy);
    expect((await detectSlicers(env)).ink).toBeNull();
    writeExecutableScript(ink, unifiedHelp.replace("print.fit", "other"));
    expect((await detectSlicers(env)).ink).toBeNull();
    writeExecutableScript(ink, unifiedHelp);
    expect((await detectSlicers(env)).ink).toBe(ink);
    writeExecutableScript(legacy);
    const broken = await resolvePrint(ink, { ...env, INK_SLICER_BIN: legacy });
    expect(broken.file).toBeNull();
    expect(broken.problem).toContain("INK_SLICER_BIN");
  },
);

it("detects executable slicers and confines inputs to the project", async () => {
  const dir = temp();
  const other = temp();
  expect((await detectSlicers({ PATH: dir })).ink).toBeNull();
  for (const name of ["orca-slicer", "part.ink"])
    NodeFS.writeFileSync(NodePath.join(dir, name), "", { mode: 0o700 });
  writeExecutableScript(NodePath.join(dir, "ink-slicer"), `#!/bin/sh\n${standaloneHelp}`);
  expect(await detectSlicers({ PATH: dir })).toEqual({
    ink: NodePath.join(dir, "ink-slicer"),
    studio: NodePath.join(dir, "orca-slicer"),
    problems: { ink: null, studio: null },
  });
  expect(projectInput(dir, "part.ink")).toBe(NodeFS.realpathSync(NodePath.join(dir, "part.ink")));
  expect(() => projectInput(other, NodePath.join(dir, "part.ink"))).toThrow();
});

it("keeps the viewer's Ink ahead of PATH and uses the same command for slice and fit", async () => {
  const dir = temp();
  const viewer = NodePath.join(temp(), "ink.exe");
  const legacy = NodePath.join(dir, "ink-slicer.exe");
  const ink = NodePath.join(dir, "ink.exe");
  for (const file of [viewer, ink]) writeExecutableScript(file, unifiedHelp);
  writeExecutableScript(legacy, `#!/bin/sh\n${standaloneHelp}`);
  const env = { Path: dir, INK_BIN: ink };
  expect(await resolvePrint(viewer, env, "win32")).toMatchObject({
    file: viewer,
    slice: ["print", "slice"],
    fit: ["print", "fit"],
  });
  expect((await resolvePrint(null, { Path: dir }, "win32")).file).toBe(ink);
  expect(await resolvePrint(viewer, { ...env, INK_SLICER_BIN: legacy }, "win32")).toMatchObject({
    file: legacy,
    slice: [],
    fit: ["fit"],
  });
  const broken = await resolvePrint(
    viewer,
    { ...env, INK_SLICER_BIN: legacy + ".missing" },
    "win32",
  );
  expect(broken.file).toBeNull();
  expect(broken.problem).toContain("INK_SLICER_BIN");
});

it("finds slicers where Windows and macOS install them", async () => {
  // Windows: `.exe` names on a quoted, `Path`-cased PATH, then Program Files.
  const bin = temp();
  NodeFS.writeFileSync(NodePath.join(bin, "bambu-studio.exe"), "");
  writeExecutableScript(NodePath.join(bin, "ink.exe"), unifiedHelp);
  expect(await detectSlicers({ Path: `"${bin}";${temp()}` }, "win32")).toEqual({
    ink: NodePath.join(bin, "ink.exe"),
    studio: NodePath.join(bin, "bambu-studio.exe"),
    problems: { ink: null, studio: null },
  });
  // Node will not spawn a .cmd or .bat shim without a shell, so one earlier on PATH is passed over.
  const shims = temp();
  NodeFS.writeFileSync(NodePath.join(shims, "ink-slicer.cmd"), "");
  NodeFS.writeFileSync(NodePath.join(shims, "ink.cmd"), "");
  expect((await detectSlicers({ PATH: `${shims};${bin}` }, "win32")).ink).toBe(
    NodePath.join(bin, "ink.exe"),
  );
  NodeFS.writeFileSync(NodePath.join(shims, "bambu-studio.cmd"), "");
  NodeFS.writeFileSync(NodePath.join(shims, "orca-slicer.bat"), "");
  expect((await detectSlicers({ PATH: `${shims};${bin}` }, "win32")).studio).toBe(
    NodePath.join(bin, "bambu-studio.exe"),
  );
  expect((await detectSlicers({ PATH: shims }, "win32")).studio).toBeNull();
  const programFiles = temp();
  NodeFS.mkdirSync(NodePath.join(programFiles, "OrcaSlicer"));
  NodeFS.writeFileSync(NodePath.join(programFiles, "OrcaSlicer", "orca-slicer.exe"), "");
  expect((await detectSlicers({ PATH: temp(), ProgramFiles: programFiles }, "win32")).studio).toBe(
    NodePath.join(programFiles, "OrcaSlicer", "orca-slicer.exe"),
  );
  // An explicit INK_STUDIO_BIN wins, and gains its `.exe` on Windows.
  const custom = temp();
  NodeFS.writeFileSync(NodePath.join(custom, "studio.exe"), "");
  expect(
    (await detectSlicers({ PATH: bin, INK_STUDIO_BIN: NodePath.join(custom, "studio") }, "win32"))
      .studio,
  ).toBe(NodePath.join(custom, "studio.exe"));
  // One that cannot run is reported, never swapped for the slicer on PATH.
  const broken = await detectSlicers(
    { PATH: bin, INK_STUDIO_BIN: NodePath.join(custom, "missing") },
    "win32",
  );
  expect(broken.studio).toBeNull();
  expect(broken.ink).toBe(NodePath.join(bin, "ink.exe"));
  expect(broken.problems.studio).toMatch(
    /^INK_STUDIO_BIN is set to .*missing.*Fix it or unset it[.]$/,
  );
  NodeFS.writeFileSync(NodePath.join(custom, "studio.cmd"), "");
  expect(
    (
      await detectSlicers(
        { PATH: bin, INK_STUDIO_BIN: NodePath.join(custom, "studio.cmd") },
        "win32",
      )
    ).problems.studio,
  ).toContain("(it must be an .exe)");

  // macOS: the app bundle's binary, outside PATH.
  const home = temp();
  const app = NodePath.join(home, "Applications", "BambuStudio.app", "Contents", "MacOS");
  NodeFS.mkdirSync(app, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(app, "BambuStudio"), "", { mode: 0o700 });
  expect((await detectSlicers({ PATH: temp(), HOME: home }, "darwin")).studio).toBe(
    NodePath.join(app, "BambuStudio"),
  );
  // A file that can't run is not a slicer on macOS or Linux.
  NodeFS.chmodSync(NodePath.join(app, "BambuStudio"), 0o600);
  // (Only where no real slicer can sit in /Applications.)
  if (HostProcess.Platform.defaultValue() === "linux")
    expect((await detectSlicers({ PATH: temp(), HOME: home }, "darwin")).studio).toBeNull();
});

it("finds ffmpeg on PATH, and an RTSP camera without it says so", async () => {
  const bin = temp();
  NodeFS.writeFileSync(NodePath.join(bin, "ffmpeg.exe"), "");
  expect(findFfmpeg({ PATH: bin }, "win32")).toBe(NodePath.join(bin, "ffmpeg.exe"));
  const shim = temp();
  NodeFS.writeFileSync(NodePath.join(shim, "ffmpeg.cmd"), "");
  expect(findFfmpeg({ PATH: `${shim};${bin}` }, "win32")).toBe(NodePath.join(bin, "ffmpeg.exe"));
  const links = NodePath.join(temp(), "Microsoft", "WinGet", "Links");
  NodeFS.mkdirSync(links, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(links, "ffmpeg.exe"), "");
  expect(
    findFfmpeg({ PATH: temp(), LOCALAPPDATA: NodePath.resolve(links, "../../..") }, "win32"),
  ).toBe(NodePath.join(links, "ffmpeg.exe"));

  const reader = camera(parsePrinter({ ...fixture(), model: "X1C" }), { ffmpeg: null }).getReader();
  await expect(reader.read()).rejects.toMatchObject({ message: FFMPEG_MISSING });
  expect(FFMPEG_MISSING).toMatch(/^Camera needs ffmpeg/);
});

it("refuses an RTSP camera without ffmpeg in plain words, before any stream starts", async () => {
  const dir = temp();
  const opened: { model: string; ffmpeg: string | null | undefined }[] = [];
  let ffmpeg: string | null = null;
  const routes = makePrinterRoutes(
    {
      config: { baseDir: dir },
      homeDir: dir,
      resolveProjectRoot: () => Effect.succeed(null),
      auth: {
        getSessionState: () =>
          Effect.succeed({
            authenticated: true,
            permissions: ["orchestration:operate", "settings:write"],
            sessionId: "session",
          }),
      },
    } as unknown as InkHttpDeps,
    makePrinterHub(
      dir,
      dir,
      fakeBridge(() => ({ state: "idle" })),
    ),
    (p, options) => {
      opened.push({ model: p.model, ffmpeg: options?.ffmpeg });
      return new ReadableStream({ start: (controller) => controller.close() });
    },
    () => ffmpeg,
  );
  const { handler, dispose } = HttpRouter.toWebHandler(routes.layer, { disableLogger: true });
  const post = (action: string, data: Record<string, unknown> = {}) =>
    handler(
      new Request("http://localhost/api/ink/printers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ...data }),
      }),
    );
  try {
    await post("add", {
      config: {
        connections: [
          { ...fixture(), host: "10.0.0.21" },
          { ...fixture(), host: "10.0.0.22", model: "A1", name: "Bench" },
        ],
      },
    });
    const [x1c, a1] = makeStore(dir, dir).list();
    const refused = await post("camera", { id: x1c?.id });
    expect(refused.status).toBe(400);
    expect(refused.headers.get("content-type")).toContain("application/json");
    expect(await refused.json()).toMatchObject({ message: FFMPEG_MISSING });
    // A JPEG-native camera needs no ffmpeg; an RTSP one streams once ffmpeg is found.
    expect((await post("camera", { id: a1?.id })).status).toBe(200);
    ffmpeg = "/usr/bin/ffmpeg";
    expect((await post("camera", { id: x1c?.id })).status).toBe(200);
    expect(opened).toEqual([
      { model: "A1", ffmpeg: null },
      { model: "X1C", ffmpeg: "/usr/bin/ffmpeg" },
    ]);
  } finally {
    routes.dispose();
    await dispose();
  }
});

it.runIf(Boolean((process.env.INK_BIN || process.env.INK_SLICER_BIN) && process.env.INK_SOURCE))(
  "packages the real SDF example for X2D",
  async () => {
    const { slice } = await import("./slicerBridge.ts");
    const root = NodePath.join(process.env.INK_SOURCE ?? "", "ink/plugins/slicer/examples");
    const result = await slice(
      root,
      "sdf-benchy.ink",
      parsePrinter({ ...fixture(), model: "X2D" }),
    );
    try {
      expect(result.matches).toBe(true);
      expect(result.md5).toHaveLength(32);
      // Ink Slicer's own JSON summary, not the package fallback, gives layers and verification.
      expect(result.stats).toMatchObject({ slicer: "ink-slicer", verified: true });
      expect(result.stats.minutes).toBeGreaterThan(0);
      expect(result.stats.grams).toBeGreaterThan(0);
      expect(result.stats.layers).toBeGreaterThan(0);
    } finally {
      result.dispose();
    }
  },
);

it("requires an operating session, settings rights and registered projects", async () => {
  const dir = temp();
  const permissions: string[] = [];
  const routes = makePrinterRoutes(
    {
      config: { baseDir: dir },
      homeDir: dir,
      resolveProjectRoot: (id: string) => Effect.succeed(id === "known" ? dir : null),
      auth: {
        getSessionState: () =>
          Effect.succeed({ authenticated: true, permissions, sessionId: "session" }),
      },
    } as unknown as InkHttpDeps,
    makePrinterHub(
      dir,
      dir,
      fakeBridge(() => ({ state: "idle" })),
    ),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(routes.layer, { disableLogger: true });
  const post = (action: string, data: Record<string, unknown> = {}) =>
    handler(
      new Request("http://localhost/api/ink/printers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ...data }),
      }),
    );
  try {
    expect((await post("camera")).status).toBe(401);
    permissions.push("orchestration:operate");
    expect((await post("list")).status).toBe(200);
    expect((await post("add")).status).toBe(401);
    expect((await post("checklist", { projectId: "unknown", part: "bolt" })).status).toBe(400);
    expect(
      await (
        await post("checklist", { projectId: "known", part: "bolt", state: "ordered" })
      ).json(),
    ).toEqual({ state: "ordered" });
    permissions.push("settings:write");
    const config = fixture();
    const result = await post("add", { config });
    expect(await result.json()).toEqual({ ok: true });
    const p = makeStore(dir, dir).list()[0];
    expect((await post("print", { id: p?.id, confirm: false })).status).toBe(400);
    expect((await post("remove", { id: p?.id })).status).toBe(200);
  } finally {
    routes.dispose();
    await dispose();
  }
});

/** The panel's requests over `bridge`, as someone allowed to do everything. */
function panel(dir: string, bridge: PrintBridge, idleMs?: number) {
  const hub = makePrinterHub(dir, dir, bridge, idleMs);
  const routes = makePrinterRoutes(
    {
      config: { baseDir: dir },
      homeDir: dir,
      resolveProjectRoot: () => Effect.succeed(dir),
      auth: {
        getSessionState: () =>
          Effect.succeed({
            authenticated: true,
            permissions: ["orchestration:operate", "settings:write"],
            sessionId: "session",
          }),
      },
    } as unknown as InkHttpDeps,
    hub,
  );
  const { handler, dispose } = HttpRouter.toWebHandler(routes.layer, { disableLogger: true });
  const post = async (action: string, data: Record<string, unknown> = {}) => {
    const response = await handler(
      new Request("http://localhost/api/ink/printers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, projectId: "project", ...data }),
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const cards = async () => (await post("list")).body.printers as Array<Record<string, unknown>>;
  /** The cards once every printer has answered its first poll. */
  const heard = () =>
    vi.waitFor(async () => {
      const shown = await cards();
      expect(shown.map((card) => card.state)).not.toContain("connecting");
      return shown;
    });
  return {
    hub,
    post,
    cards,
    heard,
    [Symbol.asyncDispose]: async () => {
      routes.dispose();
      await dispose();
    },
  };
}
/** A prepared print the next confirmed start claims, as if a bot had sliced it. */
function claimable(hub: ReturnType<typeof panel>["hub"], printer: unknown) {
  const disposed = vi.fn();
  const restore = vi.fn();
  hub.claim = () => ({
    token: "token",
    printer: { id: String(printer), name: "Workshop", model: "X1C" },
    file: "Bracket.ink",
    material: "pla",
    stats: {
      slicer: "ink-slicer",
      minutes: 10,
      grams: 5,
      layers: 20,
      verified: true,
      warnings: [],
    },
    expiresAt: "2099-01-01T00:00:00.000Z",
    projectId: "project",
    deadline: 0,
    timer: undefined as never,
    job: {
      id: NodeCrypto.randomUUID(),
      printer: String(printer),
      filename: "ink-test.gcode.3mf",
      output: "/tmp/ink-test.gcode.3mf",
      dispose: disposed,
      md5: "TEST",
      name: "Bracket.ink",
      matches: true,
      stats: {
        slicer: "ink-slicer",
        minutes: 10,
        grams: 5,
        layers: 20,
        verified: true,
        warnings: [],
      },
    },
  });
  hub.restore = restore;
  return { disposed, restore };
}
const spools = [
  { slot: "A1", ams: 0, tray: 0, material: "PLA", name: "PLA Matte", colors: ["#000000ff"] },
  { slot: "A2", ams: 0, tray: 1, material: "PETG", colors: ["#ff6a13ff"], remain: 40 },
  { slot: "Ext", ams: 254, tray: 0, material: "TPU", colors: ["#00ff00ff"] },
];
const pick = (spool: (typeof spools)[number]) => ({
  ams: spool.ams,
  tray: spool.tray,
  material: spool.material,
  color: spool.colors[0],
});

it("shows the panel spools and temperatures but never the printer's address, serial or code", async () => {
  const dir = temp();
  let report: Report = { state: "idle", spools, tray_now: 1, chamber_temper: 31 };
  const bridge = fakeBridge(() => report);
  await using app = panel(dir, bridge);
  const shop = [
    { ...fixture(), host: "10.0.0.11" },
    { ...fixture(), host: "10.0.0.12", model: "H2D", name: "Dual" },
  ];
  await app.post("add", { config: { connections: shop } });
  const [x1c, h2d] = await app.heard();
  const body = JSON.stringify(await app.post("list"));
  for (const secret of [...shop.flatMap((p) => [p.host, p.serial, p.accessCode]), "CERTIFICATE"])
    expect(body).not.toContain(secret);
  expect(x1c).toMatchObject({ chamber_temper: 31, tray_now: 1, spoolPick: true, spools });
  // Each AMS on a dual-nozzle machine feeds one nozzle; picking a slot waits for hardware checks.
  expect(h2d).toMatchObject({ spoolPick: false });

  // A pick that no longer matches is refused before a prepared print is claimed or sent.
  const claim = claimable(app.hub, x1c?.id);
  const stale = await app.post("print", {
    id: x1c?.id,
    confirm: true,
    prepared: "token",
    spool: { ...pick(spools[1]!), material: "PLA" },
  });
  expect(stale.status).toBe(422);
  const dual = await app.post("print", {
    id: h2d?.id,
    confirm: true,
    prepared: "token",
    spool: pick(spools[0]!),
  });
  expect(dual).toMatchObject({ status: 400 });
  expect(dual.body.message).toContain("can’t print from a picked spool");
  expect(bridge.acted()).toEqual([]);
  expect(claim.disposed).not.toHaveBeenCalled();

  // The picked slot goes to the bridge, which checks it is still loaded after the upload.
  await app.post("print", {
    id: x1c?.id,
    confirm: true,
    prepared: "token",
    spool: pick(spools[1]!),
  });
  // A dual-nozzle machine is never told a spool, not even the external holder's.
  report = { state: "idle", spools };
  await app.post("print", {
    id: h2d?.id,
    confirm: true,
    prepared: "token",
    spool: pick(spools[2]!),
  });
  expect(bridge.acted()).toMatchObject([
    {
      op: "upload_and_start",
      file: "/tmp/ink-test.gcode.3mf",
      name: "ink-test.gcode.3mf",
      title: "Bracket.ink",
      spool: pick(spools[1]!),
      printer: { kind: "bambu", model: "X1C", certificate: FAKE_PEM },
    },
    { op: "upload_and_start", printer: { model: "H2D" } },
  ]);
  expect(bridge.acted()[1]).not.toHaveProperty("spool");
});

it("pins a Bambu's certificate once, sends it from then on and never replaces it", async () => {
  const dir = temp();
  const shop = fixture();
  const seen: Array<string | undefined> = [];
  const bridge = fakeBridge((printer) => {
    seen.push(printer.certificate);
    return { state: "idle" };
  });
  await using app = panel(dir, bridge);
  await app.post("add", { config: shop });
  await app.heard();
  expect(bridge.calls).toEqual([{ op: "certificate", host: shop.host, serial: shop.serial }]);
  expect(seen).toEqual([FAKE_PEM]);
  const [saved] = makeStore(dir, dir).list();
  expect(saved?.certificate).toBe(FAKE_PEM);
  // Renaming keeps it, and a later certificate is ignored.
  await app.post("rename", { id: saved?.id, name: "Bench" });
  expect(app.hub.store.pin(saved!.id, FAKE_PEM.replace("ZmFrZQ", "b3RoZXI"))).toBe(FAKE_PEM);
  expect(makeStore(dir, dir).list()[0]).toMatchObject({ name: "Bench", certificate: FAKE_PEM });
});

it("maps printers to the bridge's kinds, and pins no certificate for one that is not a Bambu", () => {
  const prusa = parsePrinter({
    name: "MK",
    model: "Prusa MK4S",
    host: "10.0.0.5",
    password: "secret-password",
    username: "maker2",
  });
  expect(bridgePrinter(prusa)).toEqual({
    kind: "prusalink",
    model: "Prusa MK4S",
    host: "10.0.0.5",
    secret: "secret-password",
    username: "maker2",
  });
  const klipper = parsePrinter({ name: "V", model: "Voron 2.4 350", host: "10.0.0.6" });
  expect(bridgePrinter(klipper)).toEqual({
    kind: "moonraker",
    model: "Voron 2.4 350",
    host: "10.0.0.6",
    port: 7125,
  });
  expect(() => parsePrinter({ ...fixture(), certificate: "not a certificate" })).toThrow();
});

it("says why a start failed by what the bridge had sent, and never sends it again", async () => {
  const dir = temp();
  let failure = new BridgeFailure({ message: "x", code: "refused", sent: "nothing" });
  const sends = vi.fn(async () => Promise.reject(failure));
  const bridge = fakeBridge(() => ({ state: "idle" }), { uploadAndStart: sends });
  await using app = panel(dir, bridge);
  await app.post("add", { config: fixture() });
  const [printer] = await app.heard();
  const print = async () => {
    const claim = claimable(app.hub, printer?.id);
    const answer = await app.post("print", { id: printer?.id, prepared: "token", confirm: true });
    return { ...answer, claim };
  };
  failure = new BridgeFailure({
    message: "this file does not level the printer before it prints",
    code: "refused",
    sent: "nothing",
  });
  const nothing = await print();
  expect(nothing).toMatchObject({
    status: 400,
    body: {
      message: "This file does not level the printer before it prints. Nothing was sent.",
    },
  });
  // Nothing was sent, so the same prepared print is offered again.
  expect(nothing.claim.restore).toHaveBeenCalledOnce();
  expect(nothing.claim.disposed).not.toHaveBeenCalled();

  failure = new BridgeFailure({
    message: "printer FTPS connection failed",
    code: "unreachable",
    sent: "file",
  });
  const file = await print();
  expect(file).toMatchObject({
    status: 410,
    body: { message: "Printer FTPS connection failed. The print didn’t start." },
  });
  expect(file.claim.restore).not.toHaveBeenCalled();
  expect(file.claim.disposed).toHaveBeenCalledOnce();

  failure = new BridgeFailure({ message: "lost", code: "unavailable", sent: "command" });
  const command = await print();
  expect(command).toMatchObject({
    status: 410,
    body: {
      message:
        "Ink Build can’t confirm whether the print started. Check the printer before trying again.",
    },
  });
  expect(command.claim.restore).not.toHaveBeenCalled();
  expect(command.claim.disposed).toHaveBeenCalledOnce();
  expect(sends).toHaveBeenCalledTimes(3);
});

it("watches a print it cannot identify, and refuses to pause, resume or stop it", async () => {
  const dir = temp();
  const bridge = fakeBridge(() => ({ state: "running", mc_percent: 5 }), {
    status: async () => ({ report: { state: "running" }, runToken: null, generation: 1 }),
  });
  await using app = panel(dir, bridge);
  await app.post("add", {
    config: { name: "V", model: "Voron 2.4 350", host: "10.0.0.6" },
  });
  const [printer] = await app.heard();
  expect(printer).toMatchObject({ state: "running" });
  expect(printer).not.toHaveProperty("jobToken");
  for (const action of ["pause", "resume", "stop"])
    for (const jobToken of [undefined, null, "", 7]) {
      const answer = await app.post(action, { id: printer?.id, confirm: true, jobToken });
      expect(answer.status).toBe(400);
      expect(answer.body.message).toContain("can’t confirm which print is running");
    }
  expect(bridge.acted()).toEqual([]);
});

it("passes the token someone was looking at to the bridge, and says what a failed control did", async () => {
  const dir = temp();
  let failure: BridgeFailure | undefined;
  const control = vi.fn(async () => {
    if (failure) throw failure;
  });
  const bridge = fakeBridge(() => ({ state: "running" }), { control });
  await using app = panel(dir, bridge);
  await app.post("add", { config: fixture() });
  const [printer] = await app.heard();
  expect(printer).toMatchObject({ jobToken: "run-1" });
  const stop = (confirm: unknown = true) =>
    app.post("stop", { id: printer?.id, confirm, jobToken: "run-1" });
  expect((await stop("yes")).status).toBe(400);
  // Only a Klipper printer resumes from here.
  expect(
    (await app.post("resume", { id: printer?.id, confirm: true, jobToken: "run-1" })).status,
  ).toBe(400);
  expect(control).not.toHaveBeenCalled();
  expect((await stop()).body).toEqual({ ok: true });
  expect(control).toHaveBeenLastCalledWith(
    expect.objectContaining({ certificate: FAKE_PEM }),
    "stop",
    "run-1",
  );
  failure = new BridgeFailure({
    message: "a different print may be running now; check the printer's status again",
    code: "refused",
    sent: "nothing",
  });
  expect((await stop()).body.message).toBe(
    "A different print may be running now; check the printer's status again. Nothing was sent.",
  );
  failure = new BridgeFailure({
    message: "printer MQTT timeout",
    code: "unreachable",
    sent: "command",
  });
  expect((await stop()).body.message).toContain("can’t tell whether that took effect");
});

it("lists only what it can connect to from what the bridge finds", async () => {
  const found = (kind: string, host: string, extra = {}) => ({
    kind,
    host,
    port: 80,
    name: "n",
    model: "",
    serial: "",
    ...extra,
  });
  const bridge = fakeBridge(() => ({ state: "idle" }), {
    discover: async () => [
      found("bambu", "10.0.0.2", { port: 8883, serial: "01S00C3B0900417", model: "X1C" }),
      found("prusalink", "10.0.0.3", { model: "Prusa MK4S" }),
      found("moonraker", "127.0.0.1", { port: 7126, model: "Voron 2.4 350" }),
      found("octoprint", "10.0.0.4"),
      found("bambu", "8.8.8.8", { serial: "01S00C3B0900418" }),
      found("prusalink", "169.254.1.1"),
    ],
  });
  await using app = panel(temp(), bridge);
  expect((await app.post("discover")).body.devices).toEqual([
    { kind: "bambu", host: "10.0.0.2", serial: "01S00C3B0900417", model: "X1C", name: "n" },
    { kind: "prusa", host: "10.0.0.3", name: "n", model: "Prusa MK4S" },
    { kind: "moonraker", host: "127.0.0.1", port: 7126, name: "n", model: "Voron 2.4 350" },
  ]);
});

it("says once why this machine can reach no printer", async () => {
  const gone = async () => {
    throw new BridgeFailure({ message: "Not on this machine.", code: "unavailable" });
  };
  const bridge = fakeBridge(() => ({ state: "idle" }), {
    unavailable: () => "Not on this machine.",
    status: gone,
    discover: gone,
  });
  await using app = panel(temp(), bridge);
  expect((await app.post("list")).body).not.toHaveProperty("notice");
  await app.post("add", { config: fixture() });
  expect((await app.post("list")).body).toMatchObject({ notice: "Not on this machine." });
  expect(await app.post("discover")).toMatchObject({
    status: 400,
    body: { message: "Not on this machine." },
  });
});

it("says connecting until a printer reports, and tells people why a request was refused", async () => {
  const dir = temp();
  let report: Report = { state: "idle" };
  let problem: ConnectionProblem | undefined = "unreachable";
  let answers = false;
  const bridge = fakeBridge(() => report, {
    status: async () => {
      if (problem) throw new BridgeFailure({ message: "no", code: problem });
      if (!answers) return new Promise(() => {});
      return { report, runToken: null, generation: 1 };
    },
  });
  await using app = panel(dir, bridge);
  const card = async () => (await app.cards())[0]!;
  const ask = () => [...app.hub.connections.values()][0]!.monitor.refresh!();
  problem = undefined;
  await app.post("add", { config: fixture() });
  // Before its first report the printer is connecting, not offline.
  expect(await card()).toMatchObject({ state: "connecting" });
  expect(await card()).not.toHaveProperty("problem");
  app.hub.connections.clear();
  for (const refused of ["access", "certificate"] as const) {
    problem = refused;
    await card();
    await ask();
    expect(await card()).toMatchObject({ state: "offline", problem: refused });
    app.hub.connections.clear();
  }
  problem = undefined;
  answers = true;
  const [printer] = await app.heard();
  expect(printer).toMatchObject({ state: "idle" });
  expect(printer).not.toHaveProperty("problem");
  const id = printer?.id;

  // A refusal reads as the same plain words a bot gets.
  expect(await app.post("slice", { file: "missing.stl" })).toEqual({
    status: 400,
    body: {
      error: "Printer request failed",
      message: 'No file at "missing.stl" in this project.',
    },
  });
  // A slice the server let go of sent nothing, and says so.
  expect(await app.post("download", { job: "gone" })).toMatchObject({
    status: 410,
    body: { message: "Slice expired. Slice again." },
  });
  expect(await app.post("print", { id, job: "gone", confirm: true })).toMatchObject({
    status: 410,
    body: { message: "Slice expired. Slice again to print." },
  });
  claimable(app.hub, id);
  report = { state: "idle", hold: "a print was just started here" };
  expect(await app.post("print", { id, prepared: "token", confirm: true })).toMatchObject({
    status: 400,
    body: { message: "A print was just started here. Nothing was sent." },
  });
  report = { state: "running" };
  expect(await app.post("print", { id, prepared: "token", confirm: true })).toMatchObject({
    status: 400,
    body: { message: "The printer isn’t ready for a new print. Nothing was sent." },
  });
  expect(bridge.acted()).toEqual([]);
  // Anything else claims nothing it cannot know.
  expect(await app.post("print", { id, confirm: false })).toEqual({
    status: 400,
    body: { error: "Printer request failed" },
  });
});

it.each(["unavailable", "unreachable", "refused", "internal"] as const)(
  "holds a printer's address for a minute after a start it cannot confirm (%s), even added again",
  async (code) => {
    const dir = temp();
    const sends = vi.fn(async () => {
      throw new BridgeFailure({ message: "lost", code, sent: "command" });
    });
    await using app = panel(
      dir,
      fakeBridge(() => ({ state: "idle" }), { uploadAndStart: sends }),
    );
    const config = { name: "V", model: "Voron 2.4 350", host: "10.0.0.6" };
    const add = async (extra = {}) => {
      await app.post("add", { config: { ...config, ...extra } });
      return (await app.heard()).at(-1)!.id;
    };
    const print = (id: unknown) => {
      claimable(app.hub, id as string);
      return app.post("print", { id, prepared: "token", confirm: true });
    };
    const first = await add();
    expect((await print(first)).status).toBe(410);
    // The new bridge would not know of it, and an idle printer may not show it yet.
    const again = await print(first);
    expect(again).toMatchObject({ status: 400 });
    expect(again.body.message).toContain("may still be landing");

    // The same machine under a new id is still the machine the start may land on.
    await app.post("remove", { id: first });
    const second = await add();
    expect(second).not.toBe(first);
    expect((await print(second)).body.message).toContain("may still be landing");
    expect(sends).toHaveBeenCalledOnce();

    // Another machine, at another port of that host, is not held.
    expect((await print(await add({ port: 7126 }))).status).toBe(410);
    expect(sends).toHaveBeenCalledTimes(2);

    using _later = vi.spyOn(performance, "now").mockReturnValue(1e12);
    expect((await print(second)).status).toBe(410);
    expect(sends).toHaveBeenCalledTimes(3);
  },
);

const prusaConfig = (extra: Record<string, unknown> = {}) => ({
  name: "Prusa",
  model: "Prusa MINI",
  host: "192.168.1.50",
  password: "aB3!x",
  ...extra,
});

it("saves a Prusa beside Bambu printers and accepts PrusaSlicer's names for it", () => {
  const dir = temp();
  const store = makeStore(dir, dir);
  const prusa = { ...prusaConfig(), kind: "prusalink" };
  const bambu = { ...fixture(), host: "192.168.1.51" };
  store.add({ printers: [prusa, bambu, { ...prusa, name: "Second", host: "192.168.1.52" }] });
  expect(store.list().map((p) => [p.model, p.accessCode])).toEqual([
    ["Prusa MINI", "aB3!x"],
    ["X1C", bambu.accessCode],
    ["Prusa MINI", "aB3!x"],
  ]);
  expect(() => store.add(prusa)).toThrow();
  const names = {
    "Original Prusa MINI & MINI+": "Prusa MINI",
    "Prusa MINI+": "Prusa MINI",
    MINIIS: "Prusa MINI",
    MK4S: "Prusa MK4S",
    COREONE: "Prusa CORE One",
  };
  for (const [model, known] of Object.entries(names))
    expect(parsePrinter({ ...prusa, model }).model).toBe(known);
  for (const bad of [
    { host: "8.8.8.8" },
    { host: "192.168.1.50:8080" },
    { host: "169.254.169.254" },
    { password: "a\r\nX: 1" },
    { password: "" },
    { username: 'a"b' },
  ])
    expect(() => parsePrinter({ ...prusa, ...bad })).toThrow();
});

it("imports a PrusaLink connection with its password inline, as adding it by hand does", () => {
  const imported = (row: Record<string, unknown>, code?: string) => {
    const home = temp();
    const dir = NodePath.join(home, ".config/PancakeSlicer/printers");
    NodeFS.mkdirSync(dir, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dir, "connections.json"), JSON.stringify([row]));
    if (code !== undefined) NodeFS.writeFileSync(NodePath.join(dir, "bench.code"), code + "\n");
    const store = makeStore(temp(), home, {});
    store.add(undefined, true);
    return store.list()[0]?.accessCode;
  };
  const { password, ...rest } = prusaConfig();
  const row = { ...rest, id: "bench", kind: "prusalink" };
  for (const field of ["accessCode", "access_code", "password"]) {
    expect(parsePrinter({ ...row, [field]: password }).accessCode).toBe(password);
    expect(imported({ ...row, [field]: password })).toBe(password);
    expect(imported({ ...row, [field]: password }, "from-the-file")).toBe(password);
  }
  expect(imported(row, "from-the-file")).toBe("from-the-file");
  expect(imported({ ...row, access_code: "" }, "from-the-file")).toBe("from-the-file");
  expect(() => imported(row)).toThrow();
});

it("saves Klipper printers, several to a host, and only on the LAN or this machine", () => {
  const dir = temp();
  const store = makeStore(dir, dir);
  const base = { host: "192.168.1.30", kind: "moonraker" };
  store.add([
    { ...base, name: "Left", model: "Voron 2.4 350" },
    { ...base, name: "Right", driver: "moonraker", port: "7126", api_key: "abc" },
    { ...base, name: "Again", model: "Klipper", port: 7125 },
  ]);
  expect(store.list()).toMatchObject([
    { name: "Left", model: "Voron 2.4 350", port: 7125, accessCode: "" },
    { name: "Right", model: "Klipper", port: 7126, accessCode: "abc" },
  ]);
  // A driver that names another maker's machine is a mistake, not a guess.
  expect(() => parsePrinter({ ...base, name: "x", model: "Prusa MINI" })).toThrow();
  for (const host of [
    "8.8.8.8",
    "169.254.169.254",
    "0.0.0.0",
    "voron.local",
    "http://10.0.0.2",
    "10.0.0.2/x",
    "::1",
  ])
    expect(() => parsePrinter({ name: "v", model: "Klipper", host })).toThrow();
  for (const port of [0, 65536, 1.5, "http", -1, null])
    expect(() => parsePrinter({ name: "v", model: "Klipper", host: "10.0.0.2", port })).toThrow();
  for (const apiKey of ["a b", "a\r\nX: 1", "x".repeat(129), 7])
    expect(() => parsePrinter({ name: "v", model: "Klipper", host: "10.0.0.2", apiKey })).toThrow();
});

it("sends nothing for a printer removed while it is asked before the print", async () => {
  const dir = temp();
  let asked: (() => void) | undefined;
  let hold = false;
  const bridge = fakeBridge(() => ({ state: "idle" }), {
    status: async () => {
      if (hold) await new Promise<void>((resolve) => (asked = resolve));
      return { report: { state: "idle" }, runToken: null, generation: 1 };
    },
  });
  await using app = panel(dir, bridge);
  await app.post("add", { config: fixture() });
  const [printer] = await app.heard();
  claimable(app.hub, printer?.id);
  hold = true;
  const print = app.post("print", { id: printer?.id, prepared: "token", confirm: true });
  await vi.waitFor(() => expect(asked).toBeDefined());
  await app.post("remove", { id: printer?.id });
  asked!();
  expect((await print).body.message).toBe(
    "This printer was removed or disconnected. Nothing was sent.",
  );
  expect(bridge.acted()).toEqual([]);
});

it("keeps a printer connected and in place while its print is being sent", async () => {
  const dir = temp();
  let sent: (() => void) | undefined;
  const bridge = fakeBridge(() => ({ state: "idle" }), {
    uploadAndStart: () => new Promise<void>((resolve) => (sent = resolve)),
  });
  await using app = panel(dir, bridge, 50);
  // A second printer, with nothing being sent to it, shows when the idle sweep has run.
  await app.post("add", { config: [fixture(), { ...fixture(), host: "10.0.0.211" }] });
  const [printer, spare] = await app.heard();
  claimable(app.hub, printer?.id);
  const print = app.post("print", { id: printer?.id, prepared: "token", confirm: true });
  await vi.waitFor(() => expect(sent).toBeDefined());
  // It cannot be removed, sent to twice, or dropped by the idle sweep.
  expect((await app.post("remove", { id: printer?.id })).status).toBe(400);
  expect(
    (await app.post("print", { id: printer?.id, prepared: "token", confirm: true })).body.message,
  ).toBe("A print is already being sent to this printer. Nothing was sent.");
  await vi.waitFor(() => expect(app.hub.connections.has(String(spare?.id))).toBe(false));
  expect(app.hub.connections.has(String(printer?.id))).toBe(true);
  sent!();
  expect((await print).body).toEqual({ ok: true });
});
