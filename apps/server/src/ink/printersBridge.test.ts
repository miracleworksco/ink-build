// oxlint-disable effecttsgo/node-builtin-import -- Builds the native bridge and stands in for printers.
/*
 * Ink Build against the real print bridge (`ink-slicer print-bridge`), with stand-in printers on
 * this machine. Runs wherever the slicer's source and cargo are: the public export has neither.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeDiagnosticsChannel from "node:diagnostics_channel";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTls from "node:tls";
import * as NodeURL from "node:url";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { HttpRouter } from "effect/http";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { InkHttpDeps } from "./http/shared.ts";
import { makePrintBridge, type BridgeFailure, type BridgePrinter } from "./printBridge.ts";
import { makePrinterHub, makePrinterRoutes } from "./printersRoutes.ts";
import { lanHost, makeStore } from "./printersStore.ts";
import { slice } from "./slicerBridge.ts";
import { createTempDirTracker, selfSigned, writeExecutableScript } from "./testHelpers.ts";

const workspace = NodeURL.fileURLToPath(new URL("../../../../../plugins/slicer", import.meta.url));
const available =
  HostProcess.Platform.defaultValue() !== "win32" &&
  NodeFS.existsSync(NodePath.join(workspace, "ink-slicer/Cargo.toml")) &&
  // In a box, a missing cargo is a failure, never a skip.
  (Boolean(process.env.MW_IN_BOX) ||
    NodeChildProcess.spawnSync("cargo", ["--version"]).status === 0);

/** This machine's own private address, for printers Ink Build reaches only on the LAN. */
const lan = Object.values(NodeOS.networkInterfaces())
  .flatMap((addresses) => addresses ?? [])
  .find((address) => address.family === "IPv4" && lanHost(address.address))?.address;

const { makeTempDir: temp, cleanup } = createTempDirTracker("print-bridge-test-");
const closing: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  cleanup();
  vi.unstubAllEnvs();
});

/** Every process started, to see its arguments and to stop one as a crash would. */
const children: NodeChildProcess.ChildProcess[] = [];
NodeDiagnosticsChannel.channel("child_process").subscribe((message) => {
  children.push((message as { process: NodeChildProcess.ChildProcess }).process);
});

/**
 * The slicer's own test build of `ink-slicer`, so warm artifacts are reused. Built while the file is
 * collected: a cold build outlasts any test's time limit.
 */
function build() {
  const built = NodeChildProcess.execFileSync(
    "cargo",
    [
      ..."build --locked --profile test -p ink-slicer --bin ink-slicer".split(" "),
      ..."--features print-server --message-format=json-render-diagnostics".split(" "),
    ],
    { cwd: workspace, maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] },
  );
  for (const line of built.toString().split("\n")) {
    if (!line.startsWith("{")) continue;
    const message = JSON.parse(line) as { executable?: string | null };
    if (message.executable && NodePath.basename(message.executable) === "ink-slicer")
      return message.executable;
  }
  throw Error("cargo built no ink-slicer");
}
const binary = available ? build() : "";
function bridge(deadlines?: { readonly uploadMs?: number }) {
  const made = makePrintBridge(
    async () => ({ file: binary, args: ["print-bridge"] }),
    undefined,
    deadlines,
  );
  closing.push(() => made.close());
  return made;
}

/** The panel's requests over the real bridge. */
function panel(dir = temp(), deadlines?: { readonly uploadMs?: number }) {
  const hub = makePrinterHub(dir, dir, bridge(deadlines));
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
  closing.push(async () => {
    routes.dispose();
    await dispose();
  });
  const answers: string[] = [];
  const post = async (action: string, data: Record<string, unknown> = {}) => {
    const response = await handler(
      new Request("http://localhost/api/ink/printers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, projectId: "project", ...data }),
      }),
    );
    const text = await response.text();
    answers.push(text);
    return { status: response.status, body: JSON.parse(text) as Record<string, unknown> };
  };
  const card = async () =>
    ((await post("list")).body.printers as Array<Record<string, unknown>>)[0]!;
  /** Asks the printer now, then reads its card. */
  const look = async () => {
    await post("list");
    await Promise.all([...hub.connections.values()].map((c) => c.monitor.refresh?.()));
    return card();
  };
  return {
    dir,
    hub,
    post,
    card,
    look,
    answers,
    until: (state: string) =>
      vi.waitFor(
        async () => {
          const shown = await look();
          expect(shown.state).toBe(state);
          return shown;
        },
        { timeout: 15_000, interval: 100 },
      ),
  };
}
type Panel = ReturnType<typeof panel>;

/** Answers as Moonraker does over a Klipper printer, keeping a print history. */
async function klipper() {
  const s = {
    key: "",
    klippy: "ready",
    state: "standby",
    filename: "",
    /** How long the current run has been going, in seconds, by Klipper's clock. */
    going: 0,
    jobs: [] as Array<{ job_id: string; filename: string; status: string; start_time: number }>,
    history: true,
    sections: ["print_stats", "z_tilt", "quad_gantry_level"],
    paused: false,
    /** Answers a start with this status instead; 0 drops the connection. */
    startStatus: undefined as number | undefined,
    files: new Map<string, string>(),
    /** Set, uploads wait here to be answered. */
    held: undefined as Array<() => void> | undefined,
    posts: [] as string[],
    /** A request whose path starts with this waits in `waiting` until released. */
    holdPath: "",
    waiting: [] as Array<() => void>,
    release() {
      s.holdPath = "";
      for (const answer of s.waiting.splice(0)) answer();
    },
    raw: "",
    uploaded: () => {},
    /** Begins a print of `file`, `seconds` ago, from here or at the printer's own screen. */
    begin(file: string, seconds = 0) {
      for (const job of s.jobs) if (job.status === "in_progress") job.status = "completed";
      Object.assign(s, { state: "printing", filename: file });
      s.going = seconds;
      s.jobs.unshift({
        job_id: String(s.jobs.length + 1).padStart(6, "0"),
        filename: file,
        status: "in_progress",
        start_time: 1_700_000_000 + s.jobs.length,
      });
    },
    end(state: "complete" | "cancelled" = "complete") {
      s.state = state;
      if (s.jobs[0]) s.jobs[0].status = state === "complete" ? "completed" : state;
    },
  };
  const server = NodeHttp.createServer((req, res) => {
    const { method = "", url = "" } = req;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    const answer = () => {
      const body = Buffer.concat(chunks).toString();
      s.raw += `${method} ${url}\n${req.rawHeaders.join("\n")}\n${body}`;
      const reply = (status: number, data?: unknown) => {
        const text = data === undefined ? "" : JSON.stringify(data);
        res.writeHead(status, {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(text),
        });
        res.end(text);
      };
      if (s.key && req.headers["x-api-key"] !== s.key) return reply(401);
      const { pathname, searchParams } = new URL(url, "http://printer");
      if (method === "POST") s.posts.push(url);
      if (pathname === "/server/info") return reply(200, { result: { klippy_state: s.klippy } });
      if (pathname === "/printer/objects/list")
        return reply(200, { result: { objects: s.sections } });
      if (pathname === "/printer/objects/query") {
        if (s.klippy !== "ready") return reply(503, { error: { message: "Klippy not connected" } });
        const running = s.state === "printing" || s.state === "paused";
        const seconds = running ? s.going : 0;
        return reply(200, {
          result: {
            status: {
              webhooks: { state: "ready" },
              print_stats: {
                state: s.state,
                filename: s.filename,
                total_duration: seconds,
                print_duration: seconds,
                info: { current_layer: 12, total_layer: 80 },
              },
              virtual_sdcard: { progress: 0.25, is_active: s.state === "printing" },
              display_status: { progress: 0.25 },
              extruder: { temperature: 214.8, target: 215 },
              heater_bed: { temperature: 59.9, target: 60 },
              quad_gantry_level: { applied: true },
              z_tilt: { applied: true },
              pause_resume: { is_paused: s.paused },
            },
          },
        });
      }
      if (pathname === "/server/history/list")
        return s.history ? reply(200, { result: { jobs: s.jobs.slice(0, 2) } }) : reply(404);
      if (pathname === "/server/files/metadata")
        return reply(200, { result: { estimated_time: 3600 } });
      if (pathname === "/server/files/upload") {
        const name = /name="file"; filename="([^"]+)"/.exec(body)?.[1] ?? "";
        expect(body).toMatch(/name="print"\r\n\r\nfalse\r\n/);
        s.files.set(name, body.split(/filename="[^"]+"[^]*?\r\n\r\n/)[1]!.split("\r\n--")[0]!);
        s.uploaded();
        const saved = () =>
          reply(201, { item: { path: name, root: "gcodes" }, print_started: false });
        return s.held ? void s.held.push(saved) : saved();
      }
      if (pathname === "/printer/print/start") {
        if (s.startStatus !== undefined)
          return s.startStatus ? reply(s.startStatus) : void req.socket.destroy();
        s.begin(searchParams.get("filename") ?? "");
        return reply(200, { result: "ok" });
      }
      if (pathname === "/printer/print/pause") s.state = "paused";
      else if (pathname === "/printer/print/resume") s.state = "printing";
      else if (pathname === "/printer/print/cancel") s.end("cancelled");
      else return reply(404);
      return reply(200, { result: "ok" });
    };
    req.on("end", () => {
      if (s.holdPath && url.startsWith(s.holdPath)) s.waiting.push(answer);
      else answer();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return Object.assign(s, { port: (server.address() as NodeNet.AddressInfo).port });
}
type Klipper = Awaited<ReturnType<typeof klipper>>;
const voron = (printer: Klipper, model = "Voron Trident 300") => ({
  name: "Voron",
  model,
  host: "127.0.0.1",
  port: printer.port,
  apiKey: printer.key,
});

/** A Trident's start and one move, as Ink Slicer writes them. */
const LEVELED = "G21\nG90\nM83\nG28\nZ_TILT_ADJUST\nG28 Z\nG1 X5 Z0.2 F600\n";

/** Points Ink Build at an `ink-slicer` that writes `gcode`, and at a part to give it. */
function slicerWriting(dir: string, gcode: string) {
  const written = NodePath.join(dir, "written.gcode");
  NodeFS.writeFileSync(written, gcode);
  const bin = NodePath.join(dir, "fake-slicer", "ink-slicer");
  writeExecutableScript(
    bin,
    [
      "#!/bin/sh",
      `prev=""; for a in "$@"; do [ "$prev" = --gcode ] && cp '${written}' "$a"; prev="$a"; done`,
      `echo '{"passed":true,"verification":{},"summary":{"estimated_time_s":600}}'`,
    ].join("\n"),
  );
  vi.stubEnv("INK_SLICER_BIN", bin);
  NodeFS.writeFileSync(NodePath.join(dir, "part.ink"), "(body b (box 1 1 1))");
}

/** Adds the printer, waits until it is ready and slices the part for it. */
async function sliced(app: Panel, printer: Klipper, gcode = LEVELED) {
  slicerWriting(app.dir, gcode);
  await app.post("add", { config: voron(printer) });
  const { id } = await app.until("idle");
  const print = async () => {
    const { job } = (await app.post("slice", { id, file: "part.ink" })).body;
    return app.post("print", { id, job, confirm: true });
  };
  return { id, print };
}
const printerPosts = (printer: Klipper) =>
  printer.posts.filter((url) => url.startsWith("/printer/"));

describe.skipIf(!available)("over the native print bridge", () => {
  it("slices with Ink Slicer for a Voron, starts once on confirmation, and controls the print", async () => {
    const printer = await klipper();
    printer.key = "s3cret-api-key";
    const app = panel();
    // The real slicer's own G-code must pass the bridge's check, at slicing and at the start.
    vi.stubEnv("INK_SLICER_BIN", binary);
    NodeFS.writeFileSync(
      NodePath.join(app.dir, "Bracket..v2.ink"),
      '(import "std") (body b (shape (box 8 8 2)))',
    );
    await app.post("add", { config: voron(printer) });
    const { id } = await app.until("idle");
    expect(await app.card()).toMatchObject({
      model: "Voron Trident 300",
      nozzle_temper: 214.8,
      bed_target_temper: 60,
      spoolPick: false,
    });

    const slice = await app.post("slice", { id, file: "Bracket..v2.ink", material: "pla" });
    expect(slice.body).toMatchObject({ printable: true, levels: "Z_TILT_ADJUST" });
    // A name the bridge takes, though the part's own has "..".
    expect(slice.body.filename).toMatch(/^Bracket[.]v2-[0-9a-f]{8}[.]gcode$/);
    const job = slice.body.job;
    expect((await app.post("print", { id, job, confirm: false })).status).toBe(400);
    expect(printer.posts).toEqual([]);
    expect((await app.post("print", { id, job, confirm: true })).body).toEqual({ ok: true });
    const file = String(slice.body.filename);
    expect(printer.files.get(file)).toContain("Z_TILT_ADJUST");
    expect(printer.posts).toEqual([
      "/server/files/upload",
      `/printer/print/start?filename=${file}`,
    ]);
    // The same slice cannot start twice.
    expect((await app.post("print", { id, job, confirm: true })).status).not.toBe(200);

    printer.going = 100;
    const running = await app.until("running");
    expect(running).toMatchObject({
      job: file.replace(".gcode", ""),
      mc_percent: 25,
      layer_num: 12,
      total_layer_num: 80,
      mc_remaining_time: 59,
    });
    const press = (action: string, jobToken: unknown) =>
      app.post(action, { id, confirm: true, jobToken });
    // No token, or one the bridge never gave: nothing is sent.
    for (const token of [null, "", NodeCrypto.randomUUID()])
      expect((await press("stop", token)).body.message).toContain("Nothing was sent.");
    expect((await press("resume", running.jobToken)).body.message).toContain("Nothing was sent.");
    expect(printerPosts(printer)).toHaveLength(1);
    expect((await press("pause", running.jobToken)).body).toEqual({ ok: true });
    const paused = await app.until("pause");
    expect((await press("resume", paused.jobToken)).body).toEqual({ ok: true });
    const resumed = await app.until("running");
    expect((await press("stop", resumed.jobToken)).body).toEqual({ ok: true });
    await app.until("idle");
    expect(printerPosts(printer).slice(1)).toEqual([
      "/printer/print/pause",
      "/printer/print/resume",
      "/printer/print/cancel",
    ]);

    // The key goes only in its header: never in an argument, an answer or the panel.
    expect(printer.raw).toMatch(/x-api-key\ns3cret-api-key/i);
    expect(app.answers.join()).not.toContain("s3cret-api-key");
    expect(app.answers.join()).not.toContain("127.0.0.1");
    const bridges = children.filter((child) => child.spawnargs.includes("print-bridge"));
    expect(bridges.length).toBeGreaterThan(0);
    for (const child of bridges)
      expect(child.spawnargs.slice(1).filter((arg) => arg !== "--help")).toEqual(["print-bridge"]);
    printer.key = "rotated";
    expect(await app.look()).toMatchObject({ state: "offline", problem: "access" });
  });

  it("never acts on a later print with a button meant for the one before, or after a crash", async () => {
    const printer = await klipper();
    printer.begin("bracket.gcode", 100);
    const app = panel();
    await app.post("add", { config: voron(printer) });
    const first = await app.until("running");
    const stop = (jobToken: unknown) => app.post("stop", { id: first.id, confirm: true, jobToken });
    printer.end();
    printer.begin("bracket.gcode");
    expect((await stop(first.jobToken)).body.message).toContain("Nothing was sent.");
    // A reprint the history has not recorded yet: its clock still gives it away.
    printer.going = 50;
    const second = await app.look();
    printer.going = 0;
    expect((await stop(second.jobToken)).body.message).toContain("Nothing was sent.");
    expect(printer.posts).toEqual([]);

    // A bridge that dies takes its tokens with it; the next one reads the printer afresh.
    const before = await app.look();
    const running = children.filter((child) => child.spawnargs.join().endsWith("print-bridge"));
    const crashed = running.at(-1)!;
    const exited = new Promise((resolve) => crashed.once("exit", resolve));
    crashed.kill("SIGKILL");
    await exited;
    expect((await app.card()).jobToken).not.toBe(before.jobToken);
    const after = await app.look();
    expect(after.jobToken).toEqual(expect.any(String));
    expect(after.jobToken).not.toBe(before.jobToken);
    expect((await stop(before.jobToken)).body.message).toContain("Nothing was sent.");
    expect(printer.posts).toEqual([]);
    expect((await stop(after.jobToken)).body).toEqual({ ok: true });
    expect(printer.posts).toEqual(["/printer/print/cancel"]);
  });

  it.each<[string, (printer: Klipper) => void]>([
    [
      "a reprint with history gone",
      (p) => Object.assign(p, { going: p.going - 0.6, history: false }),
    ],
    ["the same name from another folder", (p) => (p.filename = "B/same.gcode")],
    ["history that is missing", (p) => (p.history = false)],
    ["history interrupted by a restart", (p) => (p.jobs[0]!.status = "interrupted")],
    ["history naming another job", (p) => (p.jobs[0]!.job_id = "000099")],
  ])("sends no pause, resume or stop after %s", async (_name, change) => {
    for (const [action, state] of [
      ["pause", "printing"],
      ["resume", "paused"],
      ["stop", "printing"],
      ["stop", "paused"],
    ] as const) {
      const printer = await klipper();
      printer.begin("A/same.gcode", 100);
      printer.state = state;
      const app = panel();
      await app.post("add", { config: voron(printer) });
      const card = await app.until(state === "printing" ? "running" : "pause");
      change(printer);
      const answer = await app.post(action, {
        id: card.id,
        confirm: true,
        jobToken: card.jobToken,
      });
      expect([action, state, answer.status, printer.posts]).toEqual([action, state, 400, []]);
      expect(answer.body.message).toContain("Nothing was sent.");
    }
  });

  it("starts nothing when a print is begun at the printer while the file transfers", async () => {
    const printer = await klipper();
    const app = panel();
    const { print } = await sliced(app, printer);
    printer.uploaded = () => printer.begin("other.gcode");
    const answer = await print();
    expect(answer).toMatchObject({ status: 410 });
    expect(answer.body.message).toContain("The print didn’t start.");
    expect(printer.posts).toEqual(["/server/files/upload"]);
  });

  it("starts nothing when Ink Build closes while the file transfers", async () => {
    const printer = await klipper();
    const app = panel();
    const { print } = await sliced(app, printer);
    printer.held = [];
    const answer = print();
    await vi.waitFor(() => expect(printer.held).toHaveLength(1), { timeout: 15_000 });
    const running = children.filter((child) => child.spawnargs.join().endsWith("print-bridge"));
    const exited = new Promise((resolve) => running.at(-1)!.once("exit", resolve));
    app.hub.dispose();
    expect((await answer).body.message).toContain("can’t confirm whether the print started");
    // With the bridge gone, nothing is left that could send the start.
    await exited;
    for (const release of printer.held) release();
    expect(printer.posts).toEqual(["/server/files/upload"]);
  });

  it("kills a bridge whose upload times out before the printer can be removed", async () => {
    const printer = await klipper();
    const app = panel(temp(), { uploadMs: 3000 });
    const { id, print } = await sliced(app, printer);
    printer.held = [];
    const answer = print();
    await vi.waitFor(() => expect(printer.held).toHaveLength(1), { timeout: 15_000 });
    const running = children.filter((child) => child.spawnargs.join().endsWith("print-bridge"));
    const uploading = running.at(-1)!;
    // While the upload is on its way, the printer stays.
    expect((await app.post("remove", { id })).status).toBe(400);
    expect((await answer).body.message).toContain("can’t confirm whether the print started");
    // The answer came only once the process that could still send the start was gone.
    expect(uploading.signalCode).toBe("SIGKILL");
    expect((await app.post("remove", { id })).body).toEqual({ ok: true });
    for (const release of printer.held) release();
    expect(printer.posts).toEqual(["/server/files/upload"]);
  });

  it.each([
    ["pause", "printing", "running", "/printer/print/pause"],
    ["resume", "paused", "pause", "/printer/print/resume"],
    ["stop", "printing", "running", "/printer/print/cancel"],
  ] as const)(
    "keeps a printer while a %s is on its way to it",
    async (action, state, shown, path) => {
      const printer = await klipper();
      printer.begin("a.gcode", 100);
      printer.state = state;
      const app = panel();
      await app.post("add", { config: voron(printer) });
      const card = await app.until(shown);
      printer.holdPath = "/printer/objects/query";
      const control = app.post(action, { id: card.id, confirm: true, jobToken: card.jobToken });
      await vi.waitFor(() => expect(printer.waiting.length).toBeGreaterThan(0));
      const removal = await app.post("remove", { id: card.id });
      expect(removal).toMatchObject({ status: 400 });
      expect(removal.body.message).toContain("still on its way");
      printer.release();
      expect((await control).body).toEqual({ ok: true });
      expect(printer.posts).toEqual([path]);
      expect((await app.post("remove", { id: card.id })).body).toEqual({ ok: true });
    },
  );

  it("never follows a printer's redirect with its key", async () => {
    const elsewhere: string[] = [];
    const target = NodeHttp.createServer((req, res) => {
      elsewhere.push(req.url ?? "");
      res.end("{}");
    });
    const redirect = NodeHttp.createServer((_req, res) => {
      const { port } = target.address() as NodeNet.AddressInfo;
      res.writeHead(307, { location: `http://127.0.0.1:${port}/stolen`, "content-length": 0 });
      res.end();
    });
    for (const server of [target, redirect]) {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      closing.push(() => {
        server.closeAllConnections();
        server.close();
      });
    }
    const { port } = redirect.address() as NodeNet.AddressInfo;
    await expect(
      bridge().status({
        kind: "moonraker",
        model: "Klipper",
        host: "127.0.0.1",
        port,
        secret: "k",
      }),
    ).rejects.toMatchObject({ code: "refused" });
    expect(elsewhere).toEqual([]);
  });

  it("watches but cannot control a print on a Klipper printer without history", async () => {
    const printer = await klipper();
    printer.history = false;
    printer.begin("bracket.gcode", 100);
    const app = panel();
    await app.post("add", { config: voron(printer) });
    const card = await app.until("running");
    expect(card).not.toHaveProperty("jobToken");
    const answer = await app.post("pause", { id: card.id, confirm: true, jobToken: "x" });
    expect(answer.body.message).toContain("[history]");
    expect(answer.body.message).toContain("Nothing was sent.");
    expect(printer.posts).toEqual([]);
  });

  it.each([
    ["G92 E0Z-10 written together", "G92 E0Z-10", "runs 'G92'"],
    ["a move below the bed", "G1 X1 Z-0.5", "below the bed"],
    ["a move above the printer", "G1 Z260", "stops at 250 mm"],
    ["motors off and then a move", "M84\nG1 X10", "does not level"],
    ["a home after moving, as after the motors go off", "M84\nG28\nG1 X10", "runs 'G28'"],
    ["a height set by G92", "G92 Z0\nG1 Z240", "runs 'G92'"],
    ["a relative move", "G91\nG1 Z20", "runs 'G91'"],
  ])("sends no Voron file with %s", async (_name, lines, why) => {
    const printer = await klipper();
    const app = panel();
    const { id } = await sliced(app, printer, `${LEVELED}${lines}\n`);
    const answer = await app.post("slice", { id, file: "part.ink" });
    expect(answer.body.message).toContain("Ink Build won’t send this print");
    expect(answer.body.message).toContain(why);
    expect(printer.posts).toEqual([]);
  });

  it("accepts what Ink Slicer writes for each Voron and material", async () => {
    const dir = temp();
    vi.stubEnv("INK_SLICER_BIN", binary);
    NodeFS.writeFileSync(
      NodePath.join(dir, "part.ink"),
      [
        '(import "std")',
        "(body b (shape (subtract",
        "  (mirror-union-x (box-bounds -1 7 -4 4 0 3))",
        "  (rod-z 1.5 -1 4 2 0))))",
      ].join("\n"),
    );
    const native = bridge();
    for (const [model, leveling] of [
      ["Voron Trident 300", "Z_TILT_ADJUST"],
      ["Voron 2.4 350", "QUAD_GANTRY_LEVEL"],
    ] as const)
      for (const material of ["pla", "petg", "abs"]) {
        const job = await slice(dir, "part.ink", { model }, material, undefined, native.vetGcode);
        closing.push(job.dispose);
        expect([model, material, job.levels]).toEqual([model, material, leveling]);
      }
  });

  it("refuses every line whose effect on the height it cannot know", async () => {
    const file = NodePath.join(temp(), "part.gcode");
    const native = bridge();
    const vet = (gcode: string) => {
      NodeFS.writeFileSync(file, gcode);
      return native.vetGcode("Voron Trident 300", file);
    };
    expect(await vet(`${LEVELED}M84\n`)).toEqual({ maxZ: 0.2, leveling: "Z_TILT_ADJUST" });
    for (const lines of [
      "G91\nG1 Z260",
      "G1X5Z260",
      "G1 X5 Z 260",
      "g1 z260",
      "G0 Z260 ; lift",
      "G92 Z0\nG1 Z240",
      "G92\nG1 Z240",
      "G28",
      "G28 Z",
      "G28 R5",
      "G28 XY",
      "G028 Z",
      "G1 Znan",
      "G1 Zinf",
      `G1 Z1${"0".repeat(400)}`,
      "G1 Z",
      "G1 Z=5",
      "G1 Z5 ?",
      "G20\nG1 Z9",
      "G 90\nG1 Z60",
      "G090",
      "SET_GCODE_OFFSET Z=100",
      "SET_STEPPER_ENABLE STEPPER=stepper_z ENABLE=0",
      "LIFT_HIGH",
      "M 84\nG1 X10",
      "M084\nG1 X10",
      "M18\nG1 X10",
      "M84 S0\nG1 X10",
      "M84 X Y E\nG1 X10",
      "Z_TILT_ADJUST",
      "Z_TILT_ADJUST HORIZONTAL_MOVE_Z=400",
      "QUAD_GANTRY_LEVEL",
    ])
      await expect(vet(`${LEVELED}${lines}\n`), lines).rejects.toMatchObject({ code: "refused" });
  });

  it("sends nothing from an older slicer that only homes, or that moves unhomed or unleveled", async () => {
    const file = NodePath.join(temp(), "part.gcode");
    const native = bridge();
    const vet = (gcode: string) => {
      NodeFS.writeFileSync(file, gcode);
      return native.vetGcode("Voron Trident 300", file);
    };
    expect(await vet(LEVELED)).toEqual({ maxZ: 0.2, leveling: "Z_TILT_ADJUST" });
    for (const gcode of [
      "G90\nG28\nG1 Z0.2\n",
      LEVELED.replace("Z_TILT_ADJUST", "QUAD_GANTRY_LEVEL"),
      // Leveling moved Z, so Z must be homed again before anything moves.
      LEVELED.replace("G28 Z\n", ""),
      "",
    ])
      await expect(vet(gcode)).rejects.toMatchObject({ code: "refused" });
    await expect(native.vetGcode("Klipper", file)).rejects.toMatchObject({ code: "refused" });
  });

  it("starts nothing while Klipper is paused or lacks its leveling section, before or after the upload", async () => {
    const printer = await klipper();
    printer.paused = true;
    const app = panel();
    const { id } = await sliced(app, printer);
    const { job } = (await app.post("slice", { id, file: "part.ink" })).body;
    const print = () => app.post("print", { id, job, confirm: true });
    expect((await print()).body.message).toContain("CLEAR_PAUSE");
    printer.paused = false;
    printer.sections = ["print_stats"];
    // The bridge refused before sending, so the same slice can still be printed.
    expect((await print()).body.message).toContain("[z_tilt]");
    expect((await print()).body.message).toContain("Nothing was sent.");
    expect(printer.posts).toEqual([]);
    printer.sections = ["print_stats", "z_tilt"];
    printer.uploaded = () => (printer.paused = true);
    const after = await print();
    expect(after).toMatchObject({ status: 410 });
    expect(after.body.message).toContain("The print didn’t start.");
    expect(printer.posts).toEqual(["/server/files/upload"]);
  });

  it.each([
    ["turned down", 400, "The print didn’t start.", false],
    ["answered with a 502", 502, "can’t confirm whether the print started", true],
    ["never answered", 0, "can’t confirm whether the print started", true],
  ])(
    "says what it knows of a start that was %s, and sends it once",
    async (_name, status, says, unknown) => {
      const printer = await klipper();
      printer.startStatus = status;
      const app = panel();
      const { print } = await sliced(app, printer);
      const answer = await print();
      expect(answer.status).toBe(410);
      expect(answer.body.message).toContain(says);
      expect(printerPosts(printer)).toHaveLength(1);
      // While a start may still land, the bridge sends the printer no other.
      if (unknown) {
        printer.startStatus = undefined;
        expect((await print()).body.message).toContain("Nothing was sent.");
        expect(printerPosts(printer)).toHaveLength(1);
      }
    },
  );

  it("says when Klipper is down", async () => {
    const printer = await klipper();
    printer.klippy = "shutdown";
    const app = panel();
    await app.post("add", { config: voron(printer) });
    expect(await app.until("failed")).toMatchObject({ klipper: "down" });
  });

  it("drives a PrusaLink printer with Digest sign-in, never sending the password", async () => {
    const password = "correct-horse";
    let raw = "";
    let state = "PRINTING";
    const requests: string[] = [];
    const server = NodeHttp.createServer((req, res) => {
      raw += `${req.method} ${req.url}\n${req.rawHeaders.join("\n")}\n`;
      const md5 = (text: string) => NodeCrypto.createHash("md5").update(text).digest("hex");
      const fields = Object.fromEntries(
        [...(req.headers.authorization ?? "").matchAll(/(\w+)="?([^",]*)/g)].map((m) => [
          m[1],
          m[2],
        ]),
      );
      const expected = md5(
        `${md5(`maker:Printer API:${password}`)}:nonce:${fields.nc}:${fields.cnonce}:auth:${md5(`${req.method}:${req.url}`)}`,
      );
      const reply = (status: number, data?: unknown) => {
        const text = data === undefined ? "" : JSON.stringify(data);
        res.writeHead(status, {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(text),
          ...(status === 401
            ? { "www-authenticate": 'Digest realm="Printer API", nonce="nonce", qop="auth"' }
            : {}),
        });
        res.end(text);
      };
      if (fields.response !== expected) return reply(401);
      requests.push(`${req.method} ${req.url}`);
      if (req.url === "/api/v1/status")
        return reply(200, {
          printer: { state, temp_nozzle: 215 },
          job: { id: 7, progress: 40, time_printing: 100, time_remaining: 90 },
        });
      if (req.url === "/api/v1/job")
        return reply(200, {
          id: 7,
          file: { name: "PART~1.GCO", path: "/usb", display_name: "part.gcode" },
        });
      if (req.method === "PUT") state = "PAUSED";
      return reply(204);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closing.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const printer: BridgePrinter = {
      kind: "prusalink",
      model: "Prusa MK4S",
      host: "127.0.0.1",
      port: (server.address() as NodeNet.AddressInfo).port,
      secret: password,
    };
    const native = bridge();
    const { report, runToken } = await native.status(printer);
    expect(report).toMatchObject({ state: "running", job: "part", mc_percent: 40 });
    await expect(native.control(printer, "pause", "not-the-token")).rejects.toMatchObject({
      sent: "nothing",
    });
    await native.control(printer, "pause", runToken!);
    expect(requests.filter((r) => !r.startsWith("GET"))).toEqual(["PUT /api/v1/job/7/pause"]);
    expect(raw).not.toContain(password);
    await expect(native.status({ ...printer, secret: "wrong" })).rejects.toMatchObject({
      code: "access",
    } satisfies Partial<BridgeFailure>);
  });

  it.skipIf(!lan && !process.env.MW_IN_BOX)(
    "pins a Bambu's certificate, shows its spools and controls only the run it saw",
    async () => {
      expect(lan).toBeDefined();
      const serial = "01S00C3B0900417";
      const code = "9f3Kq7Zp";
      const report: Record<string, unknown> = {
        gcode_state: "RUNNING",
        subtask_name: "Bracket.ink",
        subtask_id: "12345",
        mc_percent: 30,
        ams: {
          tray_now: "0",
          ams: [
            {
              id: "0",
              tray: [{ id: "0", tray_type: "PLA", tray_color: "000000FF", tag_uid: "TAG" }],
            },
          ],
        },
      };
      const commands: string[] = [];
      const passwords: string[] = [];
      /** An MQTT broker just deep enough for the bridge, as a Bambu's is. */
      const listen = async (credentials: { key: string; cert: string }) => {
        const sockets = new Set<NodeTls.TLSSocket>();
        const server = NodeTls.createServer(credentials, (socket) => {
          sockets.add(socket);
          let buffer = Buffer.alloc(0);
          const packet = (type: number, body: Buffer) => {
            const length: number[] = [];
            let left = body.length;
            do {
              length.push((left % 128) | (left >= 128 ? 128 : 0));
              left = Math.floor(left / 128);
            } while (left);
            socket.write(Buffer.concat([Buffer.from([type, ...length]), body]));
          };
          const string = (text: string) =>
            Buffer.concat([Buffer.from([0, Buffer.byteLength(text)]), Buffer.from(text)]);
          socket.on("error", () => {});
          socket.on("data", (chunk: Buffer) => {
            buffer = Buffer.concat([buffer, chunk]);
            for (;;) {
              let length = 0;
              let at = 1;
              for (let shift = 0; ; shift += 7, at += 1) {
                if (at >= buffer.length) return;
                length |= (buffer[at]! & 127) << shift;
                if (!(buffer[at]! & 128)) break;
              }
              const start = at + 1;
              if (buffer.length < start + length) return;
              const type = buffer[0]! & 0xf0;
              const body = buffer.subarray(start, start + length);
              buffer = buffer.subarray(start + length);
              if (type === 0x10) {
                const password = body.subarray(body.length - code.length).toString();
                passwords.push(password);
                packet(0x20, Buffer.from([0, password === code ? 0 : 5]));
              } else if (type === 0x80) packet(0x90, Buffer.from([0, 1, 0]));
              else if (type === 0x30) {
                const topicEnd = 2 + body.readUInt16BE(0);
                const { pushing, print } = JSON.parse(body.subarray(topicEnd + 2).toString()) as {
                  pushing?: unknown;
                  print?: { command: string; sequence_id: string };
                };
                packet(0x40, body.subarray(topicEnd, topicEnd + 2));
                if (!pushing && print) {
                  commands.push(print.command);
                  if (print.command === "pause") report.gcode_state = "PAUSE";
                }
                const answer = pushing ? report : { ...print, result: "success" };
                packet(
                  0x30,
                  Buffer.concat([
                    string(`device/${serial}/report`),
                    Buffer.from(JSON.stringify({ print: answer })),
                  ]),
                );
              }
            }
          });
        });
        await new Promise<void>((resolve) => server.listen(8883, "0.0.0.0", resolve));
        const close = () => {
          for (const socket of sockets) socket.destroy();
          return new Promise<void>((resolve) => server.close(() => resolve()));
        };
        closing.push(close);
        return close;
      };
      const own = selfSigned(serial);
      let stop = await listen(own);
      const config = {
        name: "Bench",
        model: "X1C",
        host: lan,
        serial,
        accessCode: code,
      };
      const app = panel();
      await app.post("add", { config });
      const card = await app.until("running");
      expect(card).toMatchObject({
        job: "Bracket.ink",
        mc_percent: 30,
        tray_now: 0,
        spoolPick: true,
        spools: [{ slot: "A1", ams: 0, tray: 0, material: "PLA", colors: ["#000000ff"] }],
      });
      const [saved] = makeStore(app.dir, app.dir).list();
      expect(new NodeCrypto.X509Certificate(saved!.certificate!).fingerprint256).toBe(
        new NodeCrypto.X509Certificate(own.cert).fingerprint256,
      );
      const press = (jobToken: unknown) =>
        app.post("pause", { id: card.id, confirm: true, jobToken });
      expect((await press("wrong")).body.message).toContain("Nothing was sent.");
      expect(commands).toEqual([]);
      expect((await press(card.jobToken)).body).toEqual({ ok: true });
      expect(commands).toEqual(["pause"]);
      expect(app.answers.join()).not.toMatch(new RegExp(`${code}|${serial}|TAG|CERTIFICATE`));

      // Another certificate at the address gets no access code, and is not pinned on its own.
      await stop();
      stop = await listen(selfSigned(serial));
      passwords.length = 0;
      expect(await app.look()).toMatchObject({ state: "offline", problem: "certificate" });
      expect(passwords).toEqual([]);
      expect(makeStore(app.dir, app.dir).list()[0]!.certificate).toBe(saved!.certificate);
      await stop();

      // One that names another serial is never pinned.
      await listen(selfSigned("01S00C3B0900999"));
      const fresh = panel();
      await fresh.post("add", { config });
      await vi.waitFor(
        async () => expect(await fresh.look()).toMatchObject({ problem: "certificate" }),
        { timeout: 15_000 },
      );
      expect(makeStore(fresh.dir, fresh.dir).list()[0]).not.toHaveProperty("certificate");
      expect(passwords).toEqual([]);
    },
  );
});
