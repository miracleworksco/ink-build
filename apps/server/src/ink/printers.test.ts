// oxlint-disable effecttsgo/node-builtin-import -- Isolated temporary userdata and executable fixtures.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { HttpRouter } from "effect/http";
import { makePrinterHub, makePrinterRoutes, type Monitor } from "./printersRoutes.ts";
import type { InkHttpDeps } from "./http/shared.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeTls from "node:tls";
import { it, expect, afterEach, vi } from "vite-plus/test";
import { FFMPEG_MISSING, camera, findFfmpeg, jpegReader, rtspManifest } from "./printersCamera.ts";
import {
  chosenSpool,
  connectionProblem,
  ftpOptions,
  projectCommand,
  report,
  type ConnectionProblem,
  type Report,
} from "./printersLan.ts";
import { models, parsePrinter, makeStore, rtspCameraModels } from "./printersStore.ts";
import { checklist } from "./checklist.ts";
import { createTempDirTracker } from "./testHelpers.ts";
import { ErrorWithReasonCode } from "mqtt";
import { projectInput, detectSlicers } from "./slicerBridge.ts";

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
it("merges incremental reports and discards unrelated data", () => {
  const first = report(
    { state: "offline" },
    {
      print: {
        gcode_state: "RUNNING",
        mc_percent: 31,
        subtask_name: "Spool",
        nozzle_temper: 201,
        layer_num: 3,
        total_layer_num: 50,
        bed_target_temper: 60,
      },
    },
  );
  expect(
    report(first, {
      print: { mc_percent: "bad", bed_temper: 53, gcode_state: "PAUSE", unknown: 1 },
    }),
  ).toEqual({
    state: "pause",
    job: "Spool",
    mc_percent: 31,
    nozzle_temper: 201,
    bed_temper: 53,
    layer_num: 3,
    total_layer_num: 50,
    bed_target_temper: 60,
  });
  expect(report(first, null)).toBe(first);
});
const TAG = "A1B2C3D4E5F60718";
const UUID = "9F3E2D1C0B0A09080706050403020100";
/** A full AMS report as an X1C with two AMS units sends it, with identifiers that must not leak. */
const amsPushall = {
  print: {
    gcode_state: "IDLE",
    chamber_temper: 31,
    ams: {
      tray_now: "1",
      ams: [
        {
          id: "0",
          humidity: "4",
          tray: [
            {
              id: "0",
              tray_type: "PLA",
              tray_sub_brands: "PLA Matte",
              tray_color: "000000FF",
              remain: 80,
              tag_uid: TAG,
              tray_uuid: UUID,
            },
            {
              id: "1",
              tray_type: "PETG",
              tray_sub_brands: "",
              tray_color: "FF6A13FF",
              remain: -1,
            },
            { id: "2" },
            {
              id: "3",
              tray_type: "PLA",
              tray_sub_brands: "PLA Silk+",
              tray_color: "FFFFFFFF",
              cols: ["EC008CFF", "00AEEFFF"],
              remain: 55,
            },
          ],
        },
        { id: "1", tray: [{ id: "0", tray_type: "<script>", tray_color: "bad" }] },
        { id: "128", tray: [{ id: "0", tray_type: "PA-CF", tray_color: "2B2B2BFF" }] },
      ],
    },
    vt_tray: { id: "254", tray_type: "TPU", tray_color: "00FF00FF", remain: 0 },
  },
};
it("reads loaded AMS spools, the external holder and the feeding slot", () => {
  const first = report({ state: "offline" }, amsPushall);
  expect(first.tray_now).toBe(1);
  expect(first.chamber_temper).toBe(31);
  expect(first.spools).toEqual([
    {
      slot: "A1",
      ams: 0,
      tray: 0,
      material: "PLA",
      name: "PLA Matte",
      colors: ["#000000ff"],
      remain: 80,
    },
    { slot: "A2", ams: 0, tray: 1, material: "PETG", colors: ["#ff6a13ff"] },
    {
      slot: "A4",
      ams: 0,
      tray: 3,
      material: "PLA",
      name: "PLA Silk+",
      colors: ["#ec008cff", "#00aeefff"],
      remain: 55,
    },
    { slot: "HT-A", ams: 128, tray: 0, material: "PA-CF", colors: ["#2b2b2bff"] },
    { slot: "Ext", ams: 254, tray: 0, material: "TPU", colors: ["#00ff00ff"], remain: 0 },
  ]);
  // RFID tags and spool UUIDs identify a person's spools; they stay inside the connection.
  expect(JSON.stringify(first)).not.toMatch(new RegExp(TAG + "|" + UUID + "|script", "i"));

  // P1 machines send only what changed: a remaining-filament tick on one slot, a unit without its
  // trays and a feed change keep every spool the printer reported before.
  const tick = report(first, {
    print: {
      ams: { tray_now: "254", ams: [{ id: "0", tray: [{ id: "0", remain: 79 }] }, { id: "128" }] },
    },
  });
  expect(tick.tray_now).toBe(254);
  expect(tick.spools?.map((s) => [s.slot, s.remain, s.colors[0]])).toEqual([
    ["A1", 79, "#000000ff"],
    ["A2", undefined, "#ff6a13ff"],
    ["A4", 55, "#ec008cff"],
    ["HT-A", undefined, "#2b2b2bff"],
    ["Ext", 0, "#00ff00ff"],
  ]);
  // A new color replaces the old ones; a slot reported as its id and state alone is now empty.
  const swapped = report(tick, {
    print: {
      ams: {
        ams: [
          {
            id: "0",
            tray: [
              { id: "3", tray_color: "FFFFFFFF", remain: 99, state: 11 },
              { id: "1", state: 0 },
            ],
          },
        ],
      },
    },
  });
  expect(swapped.spools?.map((s) => [s.slot, s.colors])).toEqual([
    ["A1", ["#000000ff"]],
    ["A4", ["#ffffffff"]],
    ["HT-A", ["#2b2b2bff"]],
    ["Ext", ["#00ff00ff"]],
  ]);
  // A detached AMS drops out when the printer lists which of units A–D are attached.
  expect(
    report(swapped, { print: { ams: { ams_exist_bits: "0", ams: [] } } }).spools?.map(
      (s) => s.slot,
    ),
  ).toEqual(["HT-A", "Ext"]);
  // An external holder report replaces only the holder; emptying it removes it.
  const unloaded = report(first, { print: { vt_tray: { id: "254", tray_type: "" } } });
  expect(unloaded.spools?.map((s) => s.slot)).toEqual(["A1", "A2", "A4", "HT-A"]);
  expect(report(first, { print: { mc_percent: 4 } }).spools).toBe(first.spools);
});
it("reads both nozzles, the heated chamber and both holders of dual-nozzle machines", () => {
  // Current in the low 16 bits, target in the high: right nozzle (0) 220/220, left (1) 31/0.
  const status = report(
    { state: "offline" },
    {
      print: {
        gcode_state: "RUNNING",
        layer_num: 42,
        total_layer_num: 180,
        nozzle_temper: 220,
        nozzle_target_temper: 220,
        device: {
          extruder: {
            info: [
              { id: 0, temp: (220 << 16) | 220 },
              { id: 1, temp: 31 },
            ],
          },
          ctc: { info: { temp: (45 << 16) | 38 } },
        },
        vir_slot: [
          { id: "254", tray_type: "PLA", tray_color: "FFFFFFFF" },
          { id: "255", tray_type: "PETG", tray_color: "000000FF" },
        ],
      },
    },
  );
  expect(status).toMatchObject({
    state: "running",
    layer_num: 42,
    total_layer_num: 180,
    chamber_temper: 38,
    nozzles: [
      { id: 1, temp: 31, target: 0 },
      { id: 0, temp: 220, target: 220 },
    ],
  });
  expect(status.spools?.map((s) => s.slot)).toEqual(["Ext L", "Ext R"]);
  // One holder's change keeps the other, and its side.
  const left = report(status, { print: { vir_slot: [{ id: "254", remain: 40, state: 11 }] } });
  expect(left.spools?.map((s) => [s.slot, s.material])).toEqual([
    ["Ext L", "PLA"],
    ["Ext R", "PETG"],
  ]);
  // Nonsense readings are dropped rather than shown.
  expect(
    report(status, {
      print: {
        chamber_temper: 9999,
        bed_temper: -300,
        device: { extruder: { info: [{ id: 0, temp: -1 }, {}] } },
      },
    }),
  ).toMatchObject({ chamber_temper: 38, nozzles: status.nozzles });
  expect(report({ state: "idle", bed_temper: 60 }, { print: { bed_temper: 1e9 } }).bed_temper).toBe(
    60,
  );
});
it("maps the picked AMS slot into the print command and checks it still holds that spool", () => {
  const status: Report = report({ state: "idle" }, amsPushall);
  const plain = projectCommand("X1C", "part.3mf", "sum", "Bracket");
  expect(plain).toMatchObject({ use_ams: false, ams_mapping: [] });
  expect(plain).not.toHaveProperty("ams_mapping2");
  const pick = (ams: number, tray: number, material: string, color: string) =>
    chosenSpool(status, { ams, tray, material, color });
  const a2 = pick(0, 1, "PETG", "#ff6a13ff");
  expect(projectCommand("X1C", "part.3mf", "sum", "Bracket", a2?.spool)).toMatchObject({
    use_ams: true,
    ams_mapping: [1],
    ams_mapping2: [{ ams_id: 0, slot_id: 1 }],
  });
  const ht = pick(128, 0, "PA-CF", "#2b2b2bff");
  expect(projectCommand("P1S", "part.3mf", "sum", "Bracket", ht?.spool)).toMatchObject({
    use_ams: true,
    ams_mapping: [128],
    url: "file:///sdcard/part.3mf",
  });
  // The external holder feeds without the AMS, exactly as before spools could be picked.
  expect(pick(254, 0, "TPU", "#00ff00ff")).toEqual({});
  expect(chosenSpool(status, undefined)).toEqual({});
  // An empty slot, a spool swapped since the panel looked, or a malformed pick is refused
  // before anything is sent.
  for (const stale of [
    { ams: 0, tray: 2, material: "PLA", color: "#000000ff" },
    { ams: 0, tray: 1, material: "PLA", color: "#ff6a13ff" },
    { ams: 0, tray: 1, material: "PETG", color: "#000000ff" },
    { ams: 0, tray: 1 },
    "A2",
  ])
    expect(chosenSpool(status, stale)).toBeNull();
});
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
  const manifest = rtspManifest(parsePrinter({ ...fixture(), model: "X2D" }));
  expect(manifest).toContain("option rtsp_transport tcp");
  expect(manifest).toContain("option tls_verify 0");
});
it("streams camera frames and closes the printer socket when the viewer cancels", async () => {
  const fixtures = temp();
  NodeChildProcess.execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-keyout",
      "localhost-key.pem",
      "-out",
      "localhost-cert.pem",
    ],
    { cwd: fixtures, stdio: "ignore" },
  );
  const jpg = Buffer.from([255, 216, 42, 255, 217]);
  const header = Buffer.alloc(16);
  header.writeUInt32LE(jpg.length);
  let hello = Buffer.alloc(0);
  let closed!: () => void;
  const socketClosed = new Promise<void>((resolve) => (closed = resolve));
  const printer = NodeTls.createServer(
    {
      key: NodeFS.readFileSync(NodePath.join(fixtures, "localhost-key.pem")),
      cert: NodeFS.readFileSync(NodePath.join(fixtures, "localhost-cert.pem")),
    },
    (socket) => {
      socket.on("data", (chunk: Buffer) => {
        hello = Buffer.concat([hello, chunk]);
        if (hello.length >= 80) socket.write(Buffer.concat([header, jpg]));
      });
      socket.on("close", closed);
    },
  );
  await new Promise<void>((resolve) => printer.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = printer.address() as { port: number };
    const p = { ...parsePrinter({ ...fixture(), model: "P1S" }), host: "127.0.0.1" };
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
it("uses implicit FTPS and the model's storage URI", () => {
  expect(ftpOptions(parsePrinter(fixture()))).toMatchObject({
    port: 990,
    secure: "implicit",
    user: "bblp",
  });
  const root = ["H2D", "H2C", "H2S", "H3C", "X2D"];
  for (const model of models) {
    const cmd = projectCommand(model, "part.3mf", "checksum", "Bracket");
    expect(cmd.param).toBe("Metadata/plate_1.gcode");
    expect(cmd.url).toBe((root.includes(model) ? "ftp:///" : "file:///sdcard/") + "part.3mf");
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
it("cancels an in-flight local slicer when the printer hub closes", async () => {
  const dir = temp();
  const bin = NodePath.join(dir, "ink-slicer");
  NodeFS.writeFileSync(bin, '#!/bin/sh\nfor output do :; done\necho gcode > "$output"\n', {
    mode: 0o755,
  });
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
    NodeFS.writeFileSync(bin, `#!/bin/sh\nsleep 300 &\necho $! > "${pidFile}"\nwait\n`, {
      mode: 0o755,
    });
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

it("detects executable slicers and confines inputs to the project", () => {
  const dir = temp();
  const other = temp();
  expect(detectSlicers({ PATH: dir }).ink).toBeNull();
  for (const name of ["ink-slicer", "orca-slicer", "part.ink"])
    NodeFS.writeFileSync(NodePath.join(dir, name), "", { mode: 0o700 });
  expect(detectSlicers({ PATH: dir })).toEqual({
    ink: NodePath.join(dir, "ink-slicer"),
    studio: NodePath.join(dir, "orca-slicer"),
    problems: { ink: null, studio: null },
  });
  expect(projectInput(dir, "part.ink")).toBe(NodeFS.realpathSync(NodePath.join(dir, "part.ink")));
  expect(() => projectInput(other, NodePath.join(dir, "part.ink"))).toThrow();
});

it("finds slicers where Windows and macOS install them", () => {
  // Windows: `.exe` names on a quoted, `Path`-cased PATH, then Program Files.
  const bin = temp();
  NodeFS.writeFileSync(NodePath.join(bin, "bambu-studio.exe"), "");
  NodeFS.writeFileSync(NodePath.join(bin, "ink-slicer.exe"), "");
  expect(detectSlicers({ Path: `"${bin}";${temp()}` }, "win32")).toEqual({
    ink: NodePath.join(bin, "ink-slicer.exe"),
    studio: NodePath.join(bin, "bambu-studio.exe"),
    problems: { ink: null, studio: null },
  });
  // Node will not spawn a .cmd or .bat shim without a shell, so one earlier on PATH is passed over.
  const shims = temp();
  NodeFS.writeFileSync(NodePath.join(shims, "bambu-studio.cmd"), "");
  NodeFS.writeFileSync(NodePath.join(shims, "orca-slicer.bat"), "");
  expect(detectSlicers({ PATH: `${shims};${bin}` }, "win32").studio).toBe(
    NodePath.join(bin, "bambu-studio.exe"),
  );
  expect(detectSlicers({ PATH: shims }, "win32").studio).toBeNull();
  const programFiles = temp();
  NodeFS.mkdirSync(NodePath.join(programFiles, "OrcaSlicer"));
  NodeFS.writeFileSync(NodePath.join(programFiles, "OrcaSlicer", "orca-slicer.exe"), "");
  expect(detectSlicers({ PATH: temp(), ProgramFiles: programFiles }, "win32").studio).toBe(
    NodePath.join(programFiles, "OrcaSlicer", "orca-slicer.exe"),
  );
  // An explicit INK_STUDIO_BIN wins, and gains its `.exe` on Windows.
  const custom = temp();
  NodeFS.writeFileSync(NodePath.join(custom, "studio.exe"), "");
  expect(
    detectSlicers({ PATH: bin, INK_STUDIO_BIN: NodePath.join(custom, "studio") }, "win32").studio,
  ).toBe(NodePath.join(custom, "studio.exe"));
  // One that cannot run is reported, never swapped for the slicer on PATH.
  const broken = detectSlicers(
    { PATH: bin, INK_STUDIO_BIN: NodePath.join(custom, "missing") },
    "win32",
  );
  expect(broken.studio).toBeNull();
  expect(broken.ink).toBe(NodePath.join(bin, "ink-slicer.exe"));
  expect(broken.problems.studio).toMatch(
    /^INK_STUDIO_BIN is set to .*missing.*Fix it or unset it[.]$/,
  );
  NodeFS.writeFileSync(NodePath.join(custom, "studio.cmd"), "");
  expect(
    detectSlicers({ PATH: bin, INK_STUDIO_BIN: NodePath.join(custom, "studio.cmd") }, "win32")
      .problems.studio,
  ).toContain("(it must be an .exe)");

  // macOS: the app bundle's binary, outside PATH.
  const home = temp();
  const app = NodePath.join(home, "Applications", "BambuStudio.app", "Contents", "MacOS");
  NodeFS.mkdirSync(app, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(app, "BambuStudio"), "", { mode: 0o700 });
  expect(detectSlicers({ PATH: temp(), HOME: home }, "darwin").studio).toBe(
    NodePath.join(app, "BambuStudio"),
  );
  // A file that can't run is not a slicer on macOS or Linux.
  NodeFS.chmodSync(NodePath.join(app, "BambuStudio"), 0o600);
  // (Only where no real slicer can sit in /Applications.)
  if (HostProcess.Platform.defaultValue() === "linux")
    expect(detectSlicers({ PATH: temp(), HOME: home }, "darwin").studio).toBeNull();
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
    undefined,
    undefined,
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

it.runIf(Boolean(process.env.INK_SLICER_BIN && process.env.INK_SOURCE))(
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
  const routes = makePrinterRoutes({
    config: { baseDir: dir },
    homeDir: dir,
    resolveProjectRoot: (id: string) => Effect.succeed(id === "known" ? dir : null),
    auth: {
      getSessionState: () =>
        Effect.succeed({ authenticated: true, permissions, sessionId: "session" }),
    },
  } as unknown as InkHttpDeps);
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

it("shows the panel spools and temperatures but never the printer's address, serial or code", async () => {
  const dir = temp();
  const sent: unknown[] = [];
  let status: Report = report({ state: "offline" }, amsPushall);
  const fake: Monitor = {
    current: () => status,
    heard: () => true,
    token: () => "0-0-0-0-0",
    close: () => ({}) as ReturnType<Monitor["close"]>,
    send: async (command) => void sent.push(command),
  };
  const hub = makePrinterHub(dir, dir, () => fake);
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
    hub,
    async () => {
      // The selected AMS is detached while the file is transferring.
      status = report(status, { print: { ams: { ams_exist_bits: "0" } } });
    },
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
    const shop = [
      { ...fixture(), host: "10.0.0.11" },
      { ...fixture(), host: "10.0.0.12", model: "P1S", name: "Open frame" },
      { ...fixture(), host: "10.0.0.13", model: "H2D", name: "Dual" },
    ];
    await post("add", { config: { connections: shop } });
    const body = await (await post("list")).text();
    for (const secret of shop.flatMap((p) => [p.host, p.serial, p.accessCode]))
      expect(body).not.toContain(secret);
    expect(body).not.toContain(TAG);
    const [x1c, p1s, h2d] = (JSON.parse(body) as { printers: Array<Record<string, unknown>> })
      .printers;
    expect(x1c).toMatchObject({ chamber_temper: 31, tray_now: 1, spoolPick: true });
    expect(x1c?.spools).toHaveLength(5);
    // A P1S reports a placeholder chamber reading; it has no chamber sensor.
    expect(p1s).not.toHaveProperty("chamber_temper");
    // Each AMS on a dual-nozzle machine feeds one nozzle; picking a slot waits for hardware checks.
    expect(h2d).toMatchObject({ spoolPick: false });

    // A pick that no longer matches is refused before a prepared print is claimed or uploaded.
    status = report(status, { print: { ams: { ams: [{ id: "0", tray: [{ id: "1" }] }] } } });
    const stale = await post("print", {
      id: x1c?.id,
      confirm: true,
      prepared: "token",
      spool: { ams: 0, tray: 1, material: "PETG", color: "#ff6a13ff" },
    });
    expect(stale.status).toBe(422);
    const dual = await post("print", {
      id: h2d?.id,
      confirm: true,
      prepared: "token",
      spool: { ams: 0, tray: 0, material: "PLA", color: "#000000ff" },
    });
    expect(dual.status).toBe(400);
    expect((await post("print", { id: x1c?.id, confirm: true, prepared: "token" })).status).toBe(
      409,
    );
    expect(sent).toEqual([]);

    hub.claim = () => ({
      id: NodeCrypto.randomUUID(),
      printer: String(x1c?.id),
      filename: "test.3mf",
      output: "test.3mf",
      dispose: () => {},
      md5: "test",
      name: "Bracket",
      matches: true,
      stats: {
        slicer: "ink-slicer",
        minutes: 10,
        grams: 5,
        layers: 20,
        verified: true,
        warnings: [],
      },
    });
    const changed = await post("print", {
      id: x1c?.id,
      confirm: true,
      prepared: "token",
      spool: { ams: 0, tray: 0, material: "PLA", color: "#000000ff" },
    });
    expect(status.spools?.some((s) => s.ams === 0)).toBe(false);
    expect(sent).toEqual([]);
    expect(changed.status).toBe(410);
  } finally {
    routes.dispose();
    await dispose();
  }
});

it("retires a detached AMS even when the update omits the tray list", () => {
  const first = report({ state: "idle" }, amsPushall);
  const detached = report(first, { print: { ams: { ams_exist_bits: "0" } } });
  expect(detached.spools?.map((s) => s.slot)).toEqual(["HT-A", "Ext"]);
});

it("updates one nozzle without duplicating sides or losing the other reading", () => {
  const update = (info: unknown[]) => ({ print: { device: { extruder: { info } } } });
  const right = { id: 0, temp: 200 };
  const left = { id: 1, temp: 40 };
  const both = report({ state: "running" }, update([right, left]));
  const next = report(both, update([{ id: "1", temp: 52 }]));
  expect(next.nozzles?.map((n) => n.temp)).toEqual([52, 200]);
  expect(report(both, update([right, right])).nozzles).toEqual(both.nozzles);
  expect(report({ state: "idle" }, update([right, right])).nozzles).toBeUndefined();
});

it("tells a refused access code from a printer it cannot reach", () => {
  expect(connectionProblem(new ErrorWithReasonCode("Connection refused: Not authorized", 5))).toBe(
    "access",
  );
  expect(connectionProblem(new ErrorWithReasonCode("Bad User Name or Password", 134))).toBe(
    "access",
  );
  expect(connectionProblem(Object.assign(Error("connect"), { code: "EHOSTUNREACH" }))).toBe(
    "unreachable",
  );
  expect(connectionProblem(Error("connack timeout"))).toBe("unreachable");
});

it("says connecting until a printer reports, and tells people why a request was refused", async () => {
  const dir = temp();
  let state = "offline";
  let heard = false;
  let problem: ConnectionProblem | undefined;
  const sent: unknown[] = [];
  const fake: Monitor = {
    current: () => ({ state }),
    heard: () => heard,
    problem: () => problem,
    token: () => "0-0-0-0-0",
    close: () => ({}) as ReturnType<Monitor["close"]>,
    send: async (command) => void sent.push(command),
  };
  const hub = makePrinterHub(dir, dir, () => fake);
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
    async () => {
      throw Error("FTPS refused");
    },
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
  const listed = async () =>
    ((await post("list")).body.printers as Array<Record<string, unknown>>)[0];
  try {
    await post("add", { config: fixture() });
    // Before its first report the printer is connecting, not offline.
    expect(await listed()).toMatchObject({ state: "connecting" });
    expect(await listed()).not.toHaveProperty("problem");
    problem = "access";
    expect(await listed()).toMatchObject({ state: "offline", problem: "access" });
    problem = undefined;
    heard = true;
    state = "idle";
    const printer = await listed();
    expect(printer).toMatchObject({ state: "idle" });
    expect(printer).not.toHaveProperty("problem");
    const id = printer?.id;

    // A refusal reads as the same plain words a bot gets.
    expect(await post("slice", { file: "missing.stl" })).toEqual({
      status: 400,
      body: {
        error: "Printer request failed",
        message: 'No file at "missing.stl" in this project.',
      },
    });
    // A slice the server let go of sent nothing, and says so.
    expect(await post("download", { job: "gone" })).toMatchObject({
      status: 410,
      body: { message: "Slice expired. Slice again." },
    });
    expect(await post("print", { id, job: "gone", confirm: true })).toMatchObject({
      status: 410,
      body: { message: "Slice expired. Slice again to print." },
    });

    hub.claim = () => ({
      id: NodeCrypto.randomUUID(),
      printer: String(id),
      filename: "test.3mf",
      output: "test.3mf",
      dispose: () => {},
      md5: "test",
      name: "Bracket",
      matches: true,
      stats: {
        slicer: "ink-slicer",
        minutes: 10,
        grams: 5,
        layers: 20,
        verified: true,
        warnings: [],
      },
    });
    expect(await post("print", { id, prepared: "token", confirm: true })).toMatchObject({
      status: 410,
      body: {
        error: "Slice consumed",
        message: "Couldn’t send the file to the printer. The print didn’t start.",
      },
    });
    state = "running";
    expect(await post("print", { id, prepared: "token", confirm: true })).toMatchObject({
      status: 400,
      body: { message: "The printer isn’t ready for a new print. Nothing was sent." },
    });
    expect(sent).toEqual([]);
    // Anything else claims nothing it cannot know.
    expect(await post("print", { id, confirm: false })).toEqual({
      status: 400,
      body: { error: "Printer request failed" },
    });
  } finally {
    routes.dispose();
    await dispose();
  }
});
