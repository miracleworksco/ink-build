// oxlint-disable effecttsgo/node-builtin-import -- One long-running native process, spoken to over its pipes.
// oxlint-disable effecttsgo/global-timers -- Deadlines and polls are cleared or unreferenced.
import * as NodeChildProcess from "node:child_process";
import type * as NodeStream from "node:stream";
import * as NodeReadline from "node:readline";
import * as NodeTimers from "node:timers";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Schema from "effect/Schema";
import { resolveInkEngineLaunch } from "./engine/spawn.ts";
import { inkTreeDetached, isRecord, stopInkTree } from "./inkUtil.ts";
import { findExecutable, detectSlicers } from "./slicerBridge.ts";
import { isKlipper, isPrusa, MOONRAKER_PORT, type Printer } from "./printersStore.ts";

/*
 * Ink's print bridge (`ink print-bridge`) is the only thing that talks to printers, with the print
 * server's drivers and safety rules: one JSON request and answer per line, matched by id (see the
 * slicer plugin's GUIDE.md). Credentials go only in requests, over the pipe.
 */

/** What a request had sent when it failed: nothing, the file (which starts nothing), or the command. */
export type Sent = "nothing" | "file" | "command";

export class BridgeFailure extends Schema.TaggedError<BridgeFailure>()("BridgeFailure", {
  message: Schema.String,
  /** `unavailable`: there is no bridge to ask, or it stopped before answering. */
  code: Schema.Literals([
    "access",
    "certificate",
    "unreachable",
    "refused",
    "internal",
    "unavailable",
  ]),
  /** For `upload_and_start` and `control` only. */
  sent: Schema.optionalKey(Schema.Literals(["nothing", "file", "command"])),
}) {}
export const isBridgeFailure = Schema.is(BridgeFailure);

export const WINDOWS_UNAVAILABLE =
  "Ink Build can’t control printers on Windows yet. Use it on Linux or macOS, or the printer’s own screen or page.";
export const NOT_FOUND =
  "Ink Build can’t control printers: it found no Ink with a printer bridge. Update Ink, or set INK_BIN to a current ink.";
const STOPPED = "Ink’s printer bridge stopped before answering.";

export interface BridgeCommand {
  readonly file: string;
  readonly args: readonly string[];
}

/** Whether a program answers as the print bridge does. An older Ink does not know the command. */
function hasBridge(file: string) {
  return new Promise<boolean>((resolve) => {
    NodeChildProcess.execFile(
      file,
      ["print-bridge", "--help"],
      { timeout: 10_000, windowsHide: true },
      (error, stdout) => resolve(!error && stdout.includes("print-bridge")),
    );
  });
}

/**
 * The first installed program that has the bridge: a slicer named in the environment, the `ink`
 * that runs the viewer engine, `ink` on PATH, then `ink-slicer`.
 */
export async function findBridge(
  cwd: string,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<BridgeCommand | null> {
  const launch = resolveInkEngineLaunch(cwd, platform, env);
  const candidates = [
    findExecutable([], { explicit: [env.INK_SLICER_BIN], env, platform }),
    launch?.runtimeMode === "unified" ? launch.binary : null,
    findExecutable(["ink"], { explicit: [env.INK_BIN], env, platform }),
    detectSlicers(env, platform).ink,
  ];
  for (const file of new Set(candidates))
    if (file && (await hasBridge(file))) return { file, args: ["print-bridge"] };
  return null;
}

/** A printer as the bridge takes it. Send the same one every time: its runs are told by it. */
export interface BridgePrinter {
  readonly kind: "bambu" | "prusalink" | "moonraker";
  readonly model: string;
  readonly host: string;
  readonly port?: number;
  readonly serial?: string;
  readonly username?: string;
  readonly secret?: string;
  /** A Bambu's pinned PEM. */
  readonly certificate?: string;
}
export function bridgePrinter(p: Printer): BridgePrinter {
  const { model, host, accessCode } = p;
  if (isPrusa(model))
    return {
      kind: "prusalink",
      model,
      host,
      secret: accessCode,
      ...(p.username === undefined ? {} : { username: p.username }),
    };
  if (isKlipper(model))
    return {
      kind: "moonraker",
      model,
      host,
      port: p.port ?? MOONRAKER_PORT,
      ...(accessCode ? { secret: accessCode } : {}),
    };
  return {
    kind: "bambu",
    model,
    host,
    serial: p.serial,
    secret: accessCode,
    ...(p.certificate === undefined ? {} : { certificate: p.certificate }),
  };
}

/**
 * One loaded spool as the printer reports it. The bridge builds it field by field: a spool's RFID
 * tag and UUID never leave the printer connection.
 */
export interface Spool {
  /** As the printer's screen names it: A1–D4 in an AMS, HT-A for an AMS HT, Ext for the holder. */
  readonly slot: string;
  /** AMS unit: 0–3, 128+ for an AMS HT, 254 or 255 for an external holder. */
  readonly ams: number;
  readonly tray: number;
  /** Filament type, e.g. PLA or PETG-CF. */
  readonly material: string;
  /** Bambu's product line where the spool has a tag, e.g. PLA Matte. */
  readonly name?: string;
  /** `#rrggbbaa`, more than one for a multicolor spool. */
  readonly colors: readonly string[];
  /** Percent left, where the printer can tell. */
  readonly remain?: number;
}
/** One nozzle of a dual-nozzle machine. Bambu numbers the right nozzle 0 and the left 1. */
export interface Nozzle {
  readonly id: number;
  readonly temp: number;
  readonly target: number;
}
/** A printer's status in the words the panel and bots read. */
export interface Report {
  state: string;
  job?: string;
  mc_percent?: number;
  mc_remaining_time?: number;
  /** Minutes since the print began, where the printer says. */
  elapsed_time?: number;
  layer_num?: number;
  total_layer_num?: number;
  nozzle_temper?: number;
  nozzle_target_temper?: number;
  bed_temper?: number;
  bed_target_temper?: number;
  chamber_temper?: number;
  /** Loaded spools, AMS slots first. Empty slots are left out. */
  spools?: Spool[];
  /** The spool feeding now: AMS slot as unit × 4 + slot, other units by id; 255 when none. */
  tray_now?: number;
  /** Both nozzles, on machines that report them separately. */
  nozzles?: Nozzle[];
  /** Klipper itself is down, rather than a print having failed. */
  klipper?: "down";
  /** The command that levels a Klipper gantry which has lost its level. */
  needsLevel?: string;
  /** The config section of a Klipper gantry that does not say whether it is level. */
  levelUnknown?: string;
  /** Klipper is still paused, whatever its print state says. */
  stillPaused?: boolean;
  /** Why the bridge will start nothing, though the printer looks idle. */
  hold?: string;
}

/** The bridge's states in Bambu's words, which the panel speaks. */
const STATES: Record<string, string> = {
  connecting: "connecting",
  idle: "idle",
  preparing: "prepare",
  printing: "running",
  paused: "pause",
  attention: "attention",
  finished: "finish",
  failed: "failed",
  unknown: "unknown",
};

const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

export function bridgeReport(answer: Record<string, unknown>): Report {
  const minutes = (value: unknown, round: (value: number) => number) => {
    const seconds = number(value);
    return seconds === undefined ? undefined : round(seconds / 60);
  };
  const fields = {
    job: text(answer.job),
    mc_percent: number(answer.progress_pct),
    mc_remaining_time: minutes(answer.remaining_s, Math.ceil),
    elapsed_time: minutes(answer.elapsed_s, Math.floor),
    layer_num: number(answer.layer),
    total_layer_num: number(answer.total_layers),
    nozzle_temper: number(answer.nozzle_c),
    nozzle_target_temper: number(answer.nozzle_target_c),
    bed_temper: number(answer.bed_c),
    bed_target_temper: number(answer.bed_target_c),
    chamber_temper: number(answer.chamber_c),
    spools: Array.isArray(answer.spools)
      ? records(answer.spools).map((s): Spool => {
          const name = text(s.name);
          const remain = number(s.remain);
          return {
            slot: String(s.slot),
            ams: Number(s.ams),
            tray: Number(s.tray),
            material: String(s.material),
            ...(name === undefined ? {} : { name }),
            colors: Array.isArray(s.colors) ? s.colors.map(String) : [],
            ...(remain === undefined ? {} : { remain }),
          };
        })
      : undefined,
    tray_now: number(answer.tray_now),
    nozzles: Array.isArray(answer.nozzles)
      ? records(answer.nozzles).map((n) => ({
          id: Number(n.id),
          temp: Number(n.temp),
          target: Number(n.target),
        }))
      : undefined,
    klipper: answer.klipper === "down" ? ("down" as const) : undefined,
    needsLevel: answer.gantry_leveled === false ? text(answer.leveling_command) : undefined,
    levelUnknown: answer.leveling_configured === false ? text(answer.leveling_section) : undefined,
    stillPaused: answer.still_paused === true || undefined,
    hold: text(answer.hold),
  };
  return {
    state: STATES[String(answer.state)] ?? "unknown",
    ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
  };
}

export interface Discovered {
  readonly kind: string;
  readonly host: string;
  readonly port: number;
  readonly name: string;
  readonly model: string;
  readonly serial: string;
}
export interface PrintRequest {
  /** An absolute path to the sliced file. */
  readonly file: string;
  /** What the printer stores it as. */
  readonly name: string;
  /** What a Bambu's screen calls the print. */
  readonly title?: string;
  readonly spool?: Pick<Spool, "ams" | "tray" | "material"> & { readonly color: string };
}
export interface StatusReading {
  readonly report: Report;
  /** Stands for the print now running; null when the printer cannot say which that is. */
  readonly runToken: string | null;
  /** The bridge process that answered: its tokens die with it. */
  readonly generation: number;
}

const DEADLINE_MS = 60_000;
/** An upload can take minutes on a slow link; the bridge's own transfer deadlines fire first. */
const UPLOAD_DEADLINE_MS = 30 * 60_000;

/** How long a search that found no bridge is believed, since each one tries every program. */
const MISSING_MS = 30_000;

interface Running {
  readonly child: NodeChildProcess.ChildProcessByStdio<
    NodeStream.Writable,
    NodeStream.Readable,
    null
  >;
  readonly generation: number;
  /** Who waits for which answer; null when none will come. */
  readonly pending: Map<number, (answer: Record<string, unknown> | null) => void>;
}

/**
 * Keeps one bridge process, started on the first request and again after it stops. A request whose
 * answer is lost is never sent twice: an upload or control may already have been carried out.
 */
export function makePrintBridge(
  find: () => Promise<BridgeCommand | null>,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
  /** How long to wait for an answer, and for an upload's, in ms. Tests shorten them. */
  { answerMs = DEADLINE_MS, uploadMs = UPLOAD_DEADLINE_MS } = {},
) {
  let running: Running | undefined;
  let starting: Promise<Running> | undefined;
  let command: BridgeCommand | null = null;
  let searched = -Infinity;
  let generation = 0;
  let nextId = 0;
  let closed = false;
  let unavailable = platform === "win32" ? WINDOWS_UNAVAILABLE : undefined;
  const cannot = (message: string) => new BridgeFailure({ message, code: "unavailable" });
  function missing() {
    command = null;
    searched = performance.now();
    unavailable = NOT_FOUND;
    return cannot(NOT_FOUND);
  }

  /**
   * Ends a process and everything it started. Whoever waits on it hears only once it is gone (its
   * `close`), so that nothing it was doing can reach a printer after they act on the answer.
   */
  function end(run: Running) {
    if (running === run) running = undefined;
    run.child.stdin.destroy();
    stopInkTree(run.child);
  }

  async function start(): Promise<Running> {
    if (platform === "win32") throw cannot(WINDOWS_UNAVAILABLE);
    if (!command && performance.now() - searched < MISSING_MS) throw cannot(NOT_FOUND);
    command ??= await find();
    if (closed) throw cannot(STOPPED);
    if (!command) throw missing();
    // No credential is ever an argument: those go in requests, down the pipe.
    const child = NodeChildProcess.spawn(command.file, [...command.args], {
      stdio: ["pipe", "pipe", "ignore"],
      // A group of its own, so that a wrapper script's bridge stops with it.
      detached: inkTreeDetached(),
    });
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    // It was removed since it was found.
    if (child.pid === undefined) throw missing();
    unavailable = undefined;
    const run: Running = { child, generation: ++generation, pending: new Map() };
    NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
      let answer: unknown;
      try {
        answer = JSON.parse(line);
      } catch {
        return;
      }
      if (!isRecord(answer) || typeof answer.id !== "number") return;
      const waiting = run.pending.get(answer.id);
      run.pending.delete(answer.id);
      waiting?.(answer);
    });
    child.on("exit", () => end(run));
    // Gone with all that held its pipes: answers already written have been read.
    child.on("close", () => {
      for (const answer of run.pending.values()) answer(null);
      run.pending.clear();
    });
    return (running = run);
  }

  async function request(
    op: string,
    fields: Record<string, unknown>,
    deadline = answerMs,
  ): Promise<Record<string, unknown> & { readonly generation: number }> {
    const acts = op === "upload_and_start" || op === "control";
    let run: Running;
    try {
      if (closed) throw cannot(STOPPED);
      run = running ?? (await (starting ??= start().finally(() => (starting = undefined))));
    } catch (error) {
      if (!isBridgeFailure(error)) throw error;
      // Never started, so nothing was asked of any printer.
      const { message, code } = error;
      throw new BridgeFailure({ message, code, ...(acts ? { sent: "nothing" as const } : {}) });
    }
    const id = ++nextId;
    const answer = await new Promise<Record<string, unknown> | null>((resolve) => {
      const timer = NodeTimers.setTimeout(() => {
        // An upload or control still running could start a print at any later moment. Stop the
        // process; `close` then answers this and everything else it held.
        if (acts) return end(run);
        run.pending.delete(id);
        resolve(null);
      }, deadline);
      run.pending.set(id, (answer) => {
        NodeTimers.clearTimeout(timer);
        resolve(answer);
      });
      run.child.stdin.write(JSON.stringify({ ...fields, id, op }) + "\n");
    });
    if (!answer)
      throw new BridgeFailure({
        message: STOPPED,
        code: "unavailable",
        // It was asked and did not say: what it did is unknown.
        ...(acts ? { sent: "command" as const } : {}),
      });
    if (answer.ok !== true) {
      const code = ["access", "certificate", "unreachable", "refused"].find(
        (known) => known === answer.code,
      ) as "access" | "certificate" | "unreachable" | "refused" | undefined;
      const sent = ["nothing", "file", "command"].find((known) => known === answer.sent) as
        | Sent
        | undefined;
      throw new BridgeFailure({
        message: text(answer.error) ?? "The printer request failed.",
        code: code ?? "internal",
        // An action that failed without saying how far it got may have been carried out.
        ...(acts ? { sent: sent ?? "command" } : {}),
      });
    }
    return { ...answer, generation: run.generation };
  }

  return {
    /** The bridge process now running; a token from another one is dead. */
    generation: () => running?.generation ?? 0,
    /** Why no printer can be reached from this machine, once that is known. */
    unavailable: () => unavailable,
    async discover() {
      const answer = await request("discover", {});
      return records(answer.printers).map((p): Discovered => ({
        kind: String(p.kind),
        host: String(p.host),
        port: Number(p.port),
        name: text(p.name) ?? "",
        model: text(p.model) ?? "",
        serial: text(p.serial) ?? "",
      }));
    },
    /** The certificate a Bambu shows, checked to name its serial. Pin it and send it from then on. */
    async certificate(host: string, serial: string) {
      const { certificate } = await request("certificate", { host, serial });
      if (typeof certificate !== "string")
        throw new BridgeFailure({ message: "The printer showed no certificate.", code: "refused" });
      return certificate;
    },
    /** Refuses a file unless a Voron levels before every move of it and stays within its height. */
    async vetGcode(model: string, file: string) {
      const answer = await request("vet_gcode", { model, file }, 2 * answerMs);
      const maxZ = number(answer.max_z_mm);
      const leveling = text(answer.leveling_command);
      if (maxZ === undefined || answer.self_levels !== true || !leveling)
        throw new BridgeFailure({ message: "The G-code check gave no verdict.", code: "internal" });
      return { maxZ, leveling };
    },
    async status(printer: BridgePrinter): Promise<StatusReading> {
      const answer = await request("status", { printer });
      return {
        report: bridgeReport(answer),
        runToken: text(answer.run_token) ?? null,
        generation: answer.generation,
      };
    },
    /** Sends the file and starts it. Call only for a print a person confirmed. */
    async uploadAndStart(printer: BridgePrinter, print: PrintRequest) {
      await request("upload_and_start", { ...print, printer, confirm: true }, uploadMs);
    },
    /** Acts on the run `runToken` stands for. Call only for a press a person confirmed. */
    async control(printer: BridgePrinter, action: string, runToken: string) {
      await request("control", { printer, action, run_token: runToken, confirm: true });
    },
    close() {
      closed = true;
      if (running) end(running);
    },
  };
}
export type PrintBridge = ReturnType<typeof makePrintBridge>;

/** Why a printer cannot be read: a refused credential, a changed certificate, or anything else. */
export type ConnectionProblem = "access" | "certificate" | "unreachable";

/** What the panel holds of one printer. */
export interface Monitor {
  current(): Report;
  /** False until the printer's first report; until then `current` is a guess. */
  heard(): boolean;
  problem?(): ConnectionProblem | undefined;
  /** The run now printing, to pause or stop; null when it cannot be told apart. */
  token(): string | null;
  /**
   * Asks now, for a decision that cannot rest on an earlier reading. False when the printer did
   * not answer: `current` may then still show what it said before.
   */
  refresh?(): Promise<boolean>;
  close(): unknown;
}

/** Every Bambu status is a new connection and a full report; P1 and A1 models answer it slowly. */
export function pollInterval(model: Printer["model"]) {
  if (isPrusa(model) || isKlipper(model)) return 2000;
  return ["P1P", "P1S", "A1", "A1 Mini"].includes(model) ? 10_000 : 4000;
}

/** Asks the bridge about one printer until closed. */
export function monitorPrinter(
  bridge: Pick<PrintBridge, "status" | "generation">,
  reach: () => Promise<BridgePrinter>,
  pollMs: number,
): Monitor {
  /** A printer unheard for this long is offline. */
  const staleMs = Math.max(15_000, 3 * pollMs);
  let reading: StatusReading | undefined;
  let last = -Infinity;
  let problem: ConnectionProblem | undefined;
  let closed = false;
  let timer: ReturnType<typeof NodeTimers.setTimeout> | undefined;
  let asking: Promise<boolean> | undefined;
  const fresh = () => (performance.now() - last > staleMs ? undefined : reading);

  async function read() {
    try {
      reading = await bridge.status(await reach());
      last = performance.now();
      problem = undefined;
      return true;
    } catch (error) {
      const code = isBridgeFailure(error) ? error.code : undefined;
      problem = code === "access" || code === "certificate" ? code : "unreachable";
      // These are certain. One missed answer is not: the reading ages out instead.
      if (problem !== "unreachable" || code === "unavailable") {
        reading = undefined;
        last = -Infinity;
      }
      return false;
    }
  }
  const ask = () => (asking ??= read().finally(() => (asking = undefined)));
  async function poll() {
    await ask();
    // A refused credential or certificate will not start working, so ask rarely.
    if (!closed)
      timer = NodeTimers.setTimeout(
        () => void poll(),
        problem && problem !== "unreachable" ? pollMs * 5 : pollMs,
      ).unref();
  }
  void poll();
  return {
    current: () => fresh()?.report ?? { state: "offline" },
    heard: () => last !== -Infinity,
    problem: () => (fresh() ? undefined : problem),
    token: () => {
      const now = fresh();
      return now && now.generation === bridge.generation() ? now.runToken : null;
    },
    async refresh() {
      // A poll already under way may have been answered before now, so it does not count.
      await asking;
      return !closed && (await ask()) && !closed;
    },
    close: () => {
      closed = true;
      NodeTimers.clearTimeout(timer);
    },
  };
}
