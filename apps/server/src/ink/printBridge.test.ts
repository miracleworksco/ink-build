// oxlint-disable effecttsgo/node-builtin-import -- Stand-in bridge programs.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  bridgeReport,
  findBridge,
  makePrintBridge,
  monitorPrinter,
  NOT_FOUND,
  WINDOWS_UNAVAILABLE,
  type BridgePrinter,
} from "./printBridge.ts";
import { createTempDirTracker, writeExecutableScript } from "./testHelpers.ts";

const { makeTempDir: temp, cleanup } = createTempDirTracker("print-bridge-client-");
const closing: Array<() => void> = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
  cleanup();
});

const printer: BridgePrinter = {
  kind: "moonraker",
  model: "Voron 2.4 350",
  host: "10.0.0.6",
  secret: "s3cret-key",
};

/**
 * A program that speaks the bridge's NDJSON. It logs its arguments and every request, answers a
 * `status` for the host `slow` only after the next one, and dies on a request for `die`.
 */
function standIn({ exec = true } = {}) {
  const dir = temp();
  const log = NodePath.join(dir, "log");
  const script = NodePath.join(dir, "bridge.cjs");
  NodeFS.writeFileSync(
    script,
    `const fs = require("node:fs");
const log = (entry) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(entry) + "\\n");
log({ argv: process.argv.slice(2), pid: process.pid });
let held;
const say = (answer) => process.stdout.write(JSON.stringify(answer) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  log({ request });
  const host = request.printer?.host;
  if (host === "die" || request.host === "die") process.exit(1);
  if (host === "wedged") return;
  if (request.op === "control")
    return say({ id: request.id, ok: false, error: "printer MQTT timeout", code: "unreachable" });
  const answer = { id: request.id, ok: true, state: "printing", job: host, run_token: "t" };
  if (host === "slow") return void (held = answer);
  process.stdout.write("not json\\n");
  say(answer);
  if (held) say(held), (held = undefined);
});
`,
  );
  const bin = NodePath.join(dir, "ink");
  // Without `exec` the program that answers is a child of the one Ink Build started.
  const run = `"${process.execPath}" "${script}" "$@"`;
  writeExecutableScript(bin, `#!/bin/sh\n${exec ? "exec " : ""}${run}\n`);
  const entries = () =>
    NodeFS.readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map(
        (line) => JSON.parse(line) as { argv?: string[]; pid?: number; request?: { op: string } },
      );
  const bridge = makePrintBridge(async () => ({ file: bin, args: ["print-bridge"] }), "linux");
  closing.push(() => bridge.close());
  return { bridge, entries };
}

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("the bridge process", () => {
  it("matches answers by id and passes no credential as an argument", async () => {
    const { bridge, entries } = standIn();
    const [slow, fast] = await Promise.all([
      bridge.status({ ...printer, host: "slow" }),
      bridge.status({ ...printer, host: "fast" }),
    ]);
    expect([slow.report.job, fast.report.job]).toEqual(["slow", "fast"]);
    expect(entries().flatMap((entry) => (entry.argv ? [entry.argv] : []))).toEqual([
      ["print-bridge"],
    ]);
  });

  it("starts again after a crash, and never resends an upload or control it lost", async () => {
    const { bridge, entries } = standIn();
    const first = await bridge.status(printer);
    const dying = { ...printer, host: "die" };
    await expect(
      bridge.uploadAndStart(dying, { file: "/a.gcode", name: "a.gcode" }),
    ).rejects.toMatchObject({ code: "unavailable", sent: "command" });
    expect(bridge.generation()).toBe(0);
    const second = await bridge.status(printer);
    expect(second.generation).toBeGreaterThan(first.generation);
    await expect(bridge.control(dying, "stop", "t")).rejects.toMatchObject({ sent: "command" });
    await expect(bridge.status(dying)).rejects.toMatchObject({ code: "unavailable" });
    const asked = entries().flatMap((entry) => (entry.request ? [entry.request.op] : []));
    expect(asked.filter((op) => op === "upload_and_start")).toHaveLength(1);
    expect(asked.filter((op) => op === "control")).toHaveLength(1);
  });

  it.each(["upload_and_start", "control"])(
    "stops a bridge that does not answer %s, wrapper and all, before saying so",
    async (op) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], fakeNodeBuiltins: true });
      closing.push(() => vi.useRealTimers());
      const { bridge, entries } = standIn({ exec: false });
      const wedged = { ...printer, host: "wedged" };
      const asked =
        op === "control"
          ? bridge.control(wedged, "stop", "t")
          : bridge.uploadAndStart(wedged, { file: "/a.gcode", name: "a.gcode" });
      const stopped = expect(asked).rejects.toMatchObject({ code: "unavailable", sent: "command" });
      // Let the real child read the command before expiring its deadline.
      await vi.waitFor(() => expect(entries().at(-1)?.request?.op).toBe(op), { timeout: 15_000 });
      // The wait above moves the clock at most 15 s, so 20 s short of the deadline it still runs.
      vi.advanceTimersByTime((op === "control" ? 60_000 : 30 * 60_000) - 20_000);
      expect(bridge.generation()).toBe(1);
      vi.advanceTimersByTime(20_000);
      await stopped;
      expect(bridge.generation()).toBe(0);
      const [started] = entries().flatMap((entry) => (entry.pid ? [entry.pid] : []));
      // Signal 0 only asks whether it is there. A dead child of the wrapper is reaped shortly.
      await vi.waitFor(() => expect(() => process.kill(started!, 0)).toThrow());
    },
  );

  it("takes a failed action that does not say how far it got as possibly done", async () => {
    const { bridge } = standIn();
    await expect(bridge.control(printer, "pause", "t")).rejects.toMatchObject({
      message: "printer MQTT timeout",
      code: "unreachable",
      sent: "command",
    });
  });

  it("forgets a token when the process that gave it is gone", async () => {
    const { bridge } = standIn();
    const monitor = monitorPrinter(bridge, async () => printer, 60_000);
    closing.push(() => monitor.close());
    await monitor.refresh!();
    expect(monitor.token()).toBe("t");
    await expect(bridge.certificate("die", "serial")).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(monitor.token()).toBeNull();
    await monitor.refresh!();
    expect(monitor.token()).toBe("t");
  });

  it("refuses everything once closed", async () => {
    const { bridge } = standIn();
    await bridge.status(printer);
    bridge.close();
    await expect(
      bridge.uploadAndStart(printer, { file: "/a.gcode", name: "a.gcode" }),
    ).rejects.toMatchObject({ sent: "nothing" });
  });

  it("says that nothing was sent where there is no bridge to ask", async () => {
    const find = vi.fn(async () => null);
    const missing = makePrintBridge(find, "linux");
    await expect(missing.control(printer, "stop", "t")).rejects.toMatchObject({
      message: NOT_FOUND,
      sent: "nothing",
    });
    await expect(missing.status(printer)).rejects.toMatchObject({ message: NOT_FOUND });
    // One search tries every program, so its answer is kept for a while.
    expect(find).toHaveBeenCalledOnce();
    expect(missing.unavailable()).toBe(NOT_FOUND);
    const gone = makePrintBridge(
      async () => ({ file: NodePath.join(temp(), "ink"), args: [] }),
      "linux",
    );
    await expect(gone.status(printer)).rejects.toMatchObject({ message: NOT_FOUND });
  });

  it("uses the viewer's Ink for printer control even with a slicing override", async () => {
    const ink = NodePath.join(temp(), "ink");
    const override = NodePath.join(temp(), "custom");
    for (const file of [ink, override])
      writeExecutableScript(file, "#!/bin/sh\necho print-bridge\n");
    expect(await findBridge(temp(), "linux", { PATH: "", INK_SLICER_BIN: override }, ink)).toEqual({
      file: ink,
      args: ["print-bridge"],
    });
  });

  it("passes over a program that lacks the bridge, such as an older ink", async () => {
    const old = temp();
    const current = temp();
    writeExecutableScript(
      NodePath.join(old, "ink"),
      `#!/bin/sh\necho '{"error":"unknown command print-bridge"}'\nexit 2\n`,
    );
    writeExecutableScript(
      NodePath.join(current, "ink-slicer"),
      "#!/bin/sh\necho 'usage: ink-slicer print-bridge'\n",
    );
    const env = { PATH: `${old}:${current}` };
    expect(await findBridge(temp(), "linux", env)).toEqual({
      file: NodePath.join(current, "ink-slicer"),
      args: ["print-bridge"],
    });
    expect(await findBridge(temp(), "linux", { PATH: old })).toBeNull();
  });
});

it("says plainly that Windows cannot control printers, without starting anything", async () => {
  const find = vi.fn(async () => null);
  const bridge = makePrintBridge(find, "win32");
  expect(bridge.unavailable()).toBe(WINDOWS_UNAVAILABLE);
  await expect(bridge.discover()).rejects.toMatchObject({ message: WINDOWS_UNAVAILABLE });
  expect(find).not.toHaveBeenCalled();
});

it("reads the bridge's status into the panel's words", () => {
  expect(
    bridgeReport({
      state: "paused",
      job: "Bracket",
      progress_pct: 25,
      remaining_s: 61,
      elapsed_s: 119,
      nozzle_c: 215.5,
      bed_c: null,
      spools: [{ slot: "A1", ams: 0, tray: 0, material: "PLA", name: null, colors: ["#000000ff"] }],
      tray_now: 255,
      nozzles: null,
      klipper: "ready",
      still_paused: false,
      gantry_leveled: false,
      leveling_configured: true,
      leveling_command: "Z_TILT_ADJUST",
      leveling_section: "z_tilt",
      hold: null,
    }),
  ).toEqual({
    state: "pause",
    job: "Bracket",
    mc_percent: 25,
    mc_remaining_time: 2,
    elapsed_time: 1,
    nozzle_temper: 215.5,
    spools: [{ slot: "A1", ams: 0, tray: 0, material: "PLA", colors: ["#000000ff"] }],
    tray_now: 255,
    needsLevel: "Z_TILT_ADJUST",
  });
  expect(
    bridgeReport({
      state: "idle",
      leveling_configured: false,
      leveling_section: "quad_gantry_level",
      still_paused: true,
      hold: "why",
    }),
  ).toEqual({ state: "idle", levelUnknown: "quad_gantry_level", stillPaused: true, hold: "why" });
  expect(bridgeReport({ state: "preparing" }).state).toBe("prepare");
  expect(bridgeReport({ state: "finished" }).state).toBe("finish");
  expect(bridgeReport({ state: "something-new" }).state).toBe("unknown");
});
