// oxlint-disable effecttsgo/node-builtin-import -- Streams a generated slicer artifact.
// oxlint-disable effecttsgo/global-timers -- Node transport deadlines are canceled on socket or scope teardown.
import * as NodeTimers from "node:timers";
import * as NodeFS from "node:fs";
import * as NodeCrypto from "node:crypto";
import * as NodeStream from "node:stream";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Response from "effect/http/HttpServerResponse";
import { NO_STORE, unauthorized, type InkHttpDeps } from "./http/shared.ts";
import { isRecord } from "./inkUtil.ts";
import {
  buildVolumes,
  isKlipper,
  isPrusa,
  klipperHost,
  lanHost,
  makeStore,
  multiNozzleModels,
  PrinterRefusal,
  refusal,
  rtspCameraModels,
  unknownPrinter,
  type Printer,
} from "./printersStore.ts";
import {
  bridgePrinter,
  findBridge,
  isBridgeFailure,
  makePrintBridge,
  monitorPrinter,
  pollInterval,
  type BridgePrinter,
  type Discovered,
  type Monitor,
  type PrintBridge,
  type Report,
  type Spool,
} from "./printBridge.ts";
import { camera, type CameraOptions, FFMPEG_MISSING, findFfmpeg } from "./printersCamera.ts";
import { checklist, writeChecklistParts } from "./checklist.ts";
import {
  detectSlicers,
  slice,
  SliceFailed,
  type SliceStats,
  type SliceTarget,
} from "./slicerBridge.ts";

function json(data: unknown, status = 200) {
  return Response.jsonUnsafe(data, { status, headers: NO_STORE });
}
function stream(evaluate: () => ReadableStream<Uint8Array>, contentType: string, headers = {}) {
  return Response.stream(
    Stream.fromReadableStream({ evaluate, onError: () => new Error("Stream ended") }),
    { contentType, headers: { ...NO_STORE, ...headers } },
  );
}

type SliceJob = Awaited<ReturnType<typeof slice>>;
export type { Monitor };

/** Bambu takes a print package and a spool; the others start a file by name. */
const isBambu = (p: Pick<Printer, "model">) => !isPrusa(p.model) && !isKlipper(p.model);

/**
 * Checks a spool the panel picked against what the printer reports now: the same filament, in the
 * same slot. Null when it changed; no spool means the printer's own feed.
 */
function chosenSpool(current: Report, value: unknown): { spool?: Spool } | null {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) return null;
  const spool = current.spools?.find(
    (s) =>
      s.ams === value.ams &&
      s.tray === value.tray &&
      s.material === value.material &&
      s.colors[0] === value.color,
  );
  return spool ? { spool } : null;
}

/** A bridge's words as a sentence for a person. */
const sentence = (message: string) =>
  message.charAt(0).toUpperCase() + message.slice(1).replace(/[.]?$/, ".");

/** What the panel may connect to, in its own words. Ink Build saves only LAN addresses. */
function discoveries(found: readonly Discovered[]) {
  return found.flatMap(({ kind, host, port, name, model, serial }): Array<object> => {
    if (kind === "bambu" && lanHost(host) && serial) return [{ kind, host, serial, model, name }];
    if (kind === "prusalink" && lanHost(host)) return [{ kind: "prusa", host, name, model }];
    if (kind === "moonraker" && klipperHost(host)) return [{ kind, host, port, name, model }];
    return [];
  });
}

export type PrinterStatus =
  | "idle"
  | "printing"
  | "paused"
  | "preparing"
  | "finished"
  | "failed"
  | "offline"
  | "connecting"
  | "unknown";

/**
 * What bots may see of a printer. Built field by field: the LAN address, serial and access code
 * never leave the printer store.
 */
export interface PrinterView {
  readonly id: string;
  readonly name: string;
  readonly model: Printer["model"];
  /** Null where Ink Build has no published figure for the model. */
  readonly buildVolumeMm: { readonly x: number; readonly y: number; readonly z: number } | null;
  readonly status: PrinterStatus;
  readonly progressPercent?: number;
  readonly remainingMinutes?: number;
  readonly layer?: number;
  readonly totalLayers?: number;
  readonly job?: string;
  readonly nozzleC?: number;
  readonly nozzleTargetC?: number;
  readonly bedC?: number;
  readonly bedTargetC?: number;
  /** A print a bot prepared, waiting for someone to press Start print. */
  readonly preparedPrint?: { readonly file: string; readonly expiresAt: string };
}

export interface PreparedPrint {
  readonly token: string;
  readonly printer: Pick<PrinterView, "id" | "name" | "model">;
  readonly file: string;
  readonly material: string;
  readonly stats: SliceStats;
  readonly expiresAt: string;
}

interface Prepared extends PreparedPrint {
  /** When it expires, by `performance.now()`. */
  readonly deadline: number;
  readonly job: SliceJob;
  readonly projectId: string;
  readonly timer: ReturnType<typeof NodeTimers.setTimeout>;
}

const STATES: Record<string, PrinterStatus> = {
  idle: "idle",
  running: "printing",
  pause: "paused",
  prepare: "preparing",
  finish: "finished",
  failed: "failed",
  // Klipper starting up.
  connecting: "connecting",
  // Stopped until someone answers the printer's own screen, such as after a filament runout.
  attention: "paused",
  offline: "offline",
};
const BUSY: ReadonlyArray<PrinterStatus> = ["printing", "paused", "preparing"];
const PREPARED_TTL_MS = 15 * 60_000;
/** As the bridge's own: how long a start that was not confirmed may still be landing. */
const LANDING_MS = 60_000;
const IDLE_DISCONNECT_MS = 60_000;
/** How long a new connection that has neither reported nor failed counts as connecting. */
const CONNECTING_MS = 15_000;
const isRefusal = Schema.is(PrinterRefusal);
const isSliceFailure = Schema.is(SliceFailed);

/**
 * A failed panel request. A refusal gives a person the same plain words bots get; the slicer's own
 * lines stay in `detail` for a tooltip. Anything else says nothing more than that it failed.
 */
function failure(error: unknown) {
  return json(
    {
      error: "Printer request failed",
      ...(isRefusal(error)
        ? { message: error.message }
        : isBridgeFailure(error)
          ? { message: sentence(error.message) }
          : isSliceFailure(error)
            ? {
                message: "Slicing failed. Check the project file and slicer settings.",
                detail: error.message,
              }
            : {}),
    },
    400,
  );
}
/** A slice the panel holds that the server has let go of: nothing was sent. */
const expired = (next: string) => json({ error: "Slice expired", message: next }, 410);
// After a claim the slice is disposed even on failure. Never offer to retry that job.
const consumed = (message: string) => json({ error: "Slice consumed", message }, 410);

/** One printer's state in bot terms; a connection that has not reported yet is `connecting`. */
export function printerView(
  p: Pick<Printer, "id" | "name" | "model">,
  report: Report,
  heard: boolean,
  prepared?: { file: string; expiresAt: string },
): PrinterView {
  const status: PrinterStatus =
    !heard && report.state === "offline"
      ? "connecting"
      : Object.hasOwn(STATES, report.state)
        ? STATES[report.state]!
        : "unknown";
  const volume = buildVolumes[p.model];
  const active = BUSY.includes(status);
  const number = (value: number | undefined) =>
    value === undefined ? undefined : Math.round(value);
  const fields = {
    progressPercent: active ? number(report.mc_percent) : undefined,
    remainingMinutes: active ? number(report.mc_remaining_time) : undefined,
    layer: active ? number(report.layer_num) : undefined,
    totalLayers: active ? number(report.total_layer_num) : undefined,
    job: active || status === "finished" || status === "failed" ? report.job : undefined,
    nozzleC: heard ? number(report.nozzle_temper) : undefined,
    nozzleTargetC: heard ? number(report.nozzle_target_temper) : undefined,
    bedC: heard ? number(report.bed_temper) : undefined,
    bedTargetC: heard ? number(report.bed_target_temper) : undefined,
  };
  return {
    id: p.id,
    name: p.name,
    model: p.model,
    buildVolumeMm: volume ? { x: volume[0], y: volume[1], z: volume[2] } : null,
    status,
    ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
    ...(prepared ? { preparedPrint: { file: prepared.file, expiresAt: prepared.expiresAt } } : {}),
  };
}

/**
 * Printer connections, slicing and bot-prepared prints shared by the Printers panel and bots. Every
 * printer is reached through one print bridge. Nothing here starts a print: only the panel's
 * confirmed Start print does.
 */
export function makePrinterHub(
  base: string,
  home: string,
  providedBridge?: PrintBridge,
  idleMs = IDLE_DISCONNECT_MS,
  inkCli: () => string | null = () => null,
) {
  const bridge =
    providedBridge ??
    makePrintBridge(() => findBridge(process.cwd(), undefined, process.env, inkCli()));
  const store = makeStore(base, home);
  const connections = new Map<string, { monitor: Monitor; since: number }>();
  const prepared = new Map<string, Prepared>();
  /** Printers a file is being sent to. */
  const sending = new Set<string>();
  /** Certificates being asked for. */
  const pinning = new Map<string, Promise<string>>();
  let expiry: ReturnType<typeof NodeTimers.setTimeout> | undefined;
  const shutdown = new AbortController();
  let slicing = false;

  function disconnect(all = false) {
    for (const [id, connection] of connections) {
      // A print still being sent needs its connection, watched or not.
      if (!all && sending.has(id)) continue;
      connection.monitor.close();
      connections.delete(id);
    }
  }
  /** Keeps connections open while someone is looking, and closes them a minute after. */
  function touch() {
    NodeTimers.clearTimeout(expiry);
    expiry = NodeTimers.setTimeout(disconnect, idleMs).unref();
  }
  /**
   * A Bambu's certificate, asked for once and pinned. The access code goes only to a printer that
   * proves it holds it, so a changed one is never picked up on its own.
   */
  function pin(p: Printer): Promise<string> {
    const saved = store.list().find((item) => item.id === p.id)?.certificate;
    if (saved) return Promise.resolve(saved);
    let asking = pinning.get(p.id);
    if (!asking) {
      asking = bridge
        .certificate(p.host, p.serial)
        .then((certificate) => store.pin(p.id, certificate))
        .finally(() => pinning.delete(p.id));
      pinning.set(p.id, asking);
    }
    return asking;
  }
  /** The printer as the bridge is told of it, its certificate pinned first. */
  async function reach(p: Printer): Promise<BridgePrinter> {
    return bridgePrinter(isBambu(p) ? { ...p, certificate: await pin(p) } : p);
  }
  function connect(p: Printer) {
    let connection = connections.get(p.id);
    if (!connection) {
      const monitor = monitorPrinter(bridge, () => reach(p), pollInterval(p.model));
      connection = { monitor, since: performance.now() };
      connections.set(p.id, connection);
    }
    return connection.monitor;
  }
  function drop(id: string) {
    const entry = prepared.get(id);
    if (!entry) return;
    prepared.delete(id);
    NodeTimers.clearTimeout(entry.timer);
    entry.job.dispose();
  }
  async function sliceExclusive(
    root: string,
    file: string,
    target: SliceTarget | undefined,
    material: unknown,
  ) {
    if (slicing) throw refusal("Another slice is running. Try again when it finishes.");
    slicing = true;
    try {
      return await slice(root, file, target, material, shutdown.signal, bridge.vetGcode, inkCli());
    } finally {
      slicing = false;
    }
  }
  function find(id: unknown): Printer {
    const printers = store.list();
    const p = printers.find((item) => item.id === id);
    if (!p) throw unknownPrinter(printers.length);
    return p;
  }

  return {
    store,
    bridge,
    connections,
    sending,
    touch,
    pin,
    reach,
    connect,
    sliceExclusive,
    slicers: async () => {
      const tools = await detectSlicers(process.env, undefined, inkCli());
      return { ink: Boolean(tools.ink), studio: Boolean(tools.studio) };
    },
    /** The prepared print the panel offers for this printer. */
    prepared: (id: string) => prepared.get(id),
    /**
     * Every printer as bots see it. With `wait`, gives new connections up to that long to report,
     * so a first call does not read every printer as offline.
     */
    async views(options: { readonly connect?: boolean; readonly waitMs?: number } = {}) {
      const printers = store.list();
      if (options.connect !== false) {
        touch();
        for (const p of printers) connect(p);
      }
      const deadline = performance.now() + (options.waitMs ?? 0);
      while (
        performance.now() < deadline &&
        printers.some((p) => connections.get(p.id)?.monitor.heard() === false)
      )
        await new Promise((resolve) => NodeTimers.setTimeout(resolve, 100));
      return printers.map((p) => {
        const connection = connections.get(p.id);
        const recent = connection && performance.now() - connection.since < CONNECTING_MS;
        const report = connection?.monitor.current() ?? { state: "offline" };
        return printerView(
          p,
          report,
          connection ? connection.monitor.heard() || !recent : false,
          prepared.get(p.id),
        );
      });
    },
    /** Slices for a printer or model and throws the output away. Never touches a printer. */
    async dryRun(root: string, file: string, target: SliceTarget, material: string) {
      const job = await sliceExclusive(root, file, target, material);
      job.dispose();
      return job;
    },
    /**
     * Slices for a configured printer and holds the result until someone confirms Start print in
     * the Printers panel. A newer preparation for the same printer replaces it.
     */
    async prepare(
      root: string,
      projectId: string,
      file: string,
      printerId: string,
      material: string,
    ): Promise<PreparedPrint> {
      const p = find(printerId);
      const job = await sliceExclusive(root, file, p, material);
      if (!job.matches) {
        job.dispose();
        throw refusal(
          `The slicer made no print package for a ${p.model}. Download-only slices cannot be sent; ` +
            (file.toLowerCase().endsWith(".ink")
              ? "Ink Slicer makes prints only for the X2D, Prusa and Voron printers. Export an STL to slice with Bambu Studio or OrcaSlicer."
              : "check the slicer's printer profile."),
        );
      }
      if (!store.list().some((item) => item.id === p.id)) {
        job.dispose();
        throw refusal("That printer was removed while slicing. Nothing was prepared.");
      }
      drop(p.id);
      const token = NodeCrypto.randomUUID();
      const entry: Prepared = {
        token,
        printer: { id: p.id, name: p.name, model: p.model },
        file,
        material,
        stats: job.stats,
        expiresAt: DateTime.formatIso(
          DateTime.add(DateTime.nowUnsafe(), { minutes: PREPARED_TTL_MS / 60_000 }),
        ),
        job,
        projectId,
        deadline: performance.now() + PREPARED_TTL_MS,
        timer: NodeTimers.setTimeout(() => {
          if (prepared.get(p.id)?.token === token) drop(p.id);
        }, PREPARED_TTL_MS).unref(),
      };
      prepared.set(p.id, entry);
      return {
        token,
        printer: entry.printer,
        file,
        material,
        stats: entry.stats,
        expiresAt: entry.expiresAt,
      };
    },
    /** Hands a prepared print to a confirmed start, once. */
    claim(id: string, token: unknown) {
      const entry = prepared.get(id);
      if (!entry || entry.token !== token) return null;
      prepared.delete(id);
      NodeTimers.clearTimeout(entry.timer);
      return entry;
    },
    /** Offers a claimed print again, when nothing of it was sent and nothing has replaced it. */
    restore(entry: Prepared) {
      const id = entry.printer.id;
      if (shutdown.signal.aborted || prepared.has(id)) return entry.job.dispose();
      prepared.set(id, {
        ...entry,
        timer: NodeTimers.setTimeout(() => {
          if (prepared.get(id)?.token === entry.token) drop(id);
        }, entry.deadline - performance.now()).unref(),
      });
    },
    drop,
    dispose() {
      shutdown.abort(refusal("The printer service shut down while slicing."));
      NodeTimers.clearTimeout(expiry);
      disconnect(true);
      bridge.close();
      for (const id of prepared.keys()) drop(id);
    },
  };
}
export type PrinterHub = ReturnType<typeof makePrinterHub>;

export function makePrinterRoutes(
  deps: InkHttpDeps,
  hub: PrinterHub = makePrinterHub(
    deps.config.baseDir,
    deps.homeDir,
    undefined,
    undefined,
    () => deps.engine.status().inkCli,
  ),
  openCamera: (p: Printer, options?: CameraOptions) => ReadableStream<Uint8Array> = camera,
  locateFfmpeg: () => string | null = findFfmpeg,
) {
  const base = deps.config.baseDir;
  const { store, bridge, connections, sending } = hub;
  const jobs = new Map<string, SliceJob>();
  const previews = new Map<string, { name: string; preview: string }>();
  /** Printers a pause, resume or stop is on its way to, and how many. */
  const controlling = new Map<string, number>();
  /**
   * Until when a start nobody confirmed may still be landing, by the printer's address: removing a
   * printer and adding it again gives it a new id, and a new bridge has forgotten the start.
   */
  const landing = new Map<string, number>();
  const address = (p: Printer) => `${p.host}:${p.port ?? ""}`;
  /**
   * Whether a print may name its AMS slot. Not yet on multi-nozzle machines, where each AMS feeds
   * one nozzle and the print command must match them.
   */
  function spoolPick(p: Printer, report: Report) {
    return isBambu(p) && !multiNozzleModels.includes(p.model) && !report.nozzles;
  }
  function status(p: Printer) {
    const connection = hub.connect(p);
    const report = connection.current();
    const preview = previews.get(p.id);
    const ready = hub.prepared(p.id);
    const offline = report.state === "offline";
    const problem = offline ? connection.problem?.() : undefined;
    // A new connection that has neither reported nor failed is still connecting, not offline.
    const since = connections.get(p.id)?.since ?? -Infinity;
    const connecting =
      offline && !problem && !connection.heard() && performance.now() - since < CONNECTING_MS;
    return {
      id: p.id,
      name: p.name,
      model: p.model,
      ...report,
      state: connecting ? "connecting" : report.state,
      ...(problem ? { problem } : {}),
      spoolPick: spoolPick(p, report),
      jobToken: connection.token() ?? undefined,
      preview: preview && preview.name === report.job ? preview.preview : undefined,
      ...(ready
        ? {
            prepared: {
              token: ready.token,
              file: ready.file,
              material: ready.material,
              minutes: ready.stats.minutes,
              grams: ready.stats.grams,
              preview: ready.job.preview,
              levels: ready.job.levels,
            },
          }
        : {}),
    };
  }
  /** Whether this is no longer the printer's connection: it was removed, or the service shut it. */
  const gone = (p: Printer, connection: Monitor) => connections.get(p.id)?.monitor !== connection;
  /** Holds a sliced job for download or print for ten minutes. */
  function keep(key: string, job: SliceJob) {
    jobs.set(key, job);
    NodeTimers.setTimeout(() => {
      if (jobs.get(key) === job && jobs.delete(key)) job.dispose();
    }, 600000).unref();
  }
  /**
   * Has the bridge upload a sliced job and start it. Only reached from a confirmed request. The
   * bridge checks the printer and the file before the upload and again before the start, and never
   * sends either twice. `restore` offers the job again when nothing of it was sent.
   */
  async function start(
    p: Printer,
    connection: Monitor,
    job: SliceJob,
    spool: Spool | undefined,
    restore: () => void,
  ) {
    sending.add(p.id);
    let restored = false;
    const unsent = (why: string) => {
      restored = true;
      restore();
      return json({ error: "Printer request failed", message: `${why} Nothing was sent.` }, 400);
    };
    try {
      let printer: BridgePrinter;
      try {
        printer = await hub.reach(p);
      } catch (error) {
        if (!isBridgeFailure(error)) throw error;
        return unsent(sentence(error.message));
      }
      // Checked with nothing awaited before the request goes.
      if (gone(p, connection))
        return consumed("This printer was removed or disconnected. The print didn’t start.");
      try {
        await bridge.uploadAndStart(printer, {
          file: job.output,
          name: job.filename,
          ...(isBambu(p)
            ? { title: job.name.replace(/\p{Cc}/gu, "").slice(0, 180) || job.filename }
            : {}),
          // Each nozzle of a dual-nozzle machine has units of its own: it feeds as it is set up.
          ...(spool && !multiNozzleModels.includes(p.model)
            ? {
                spool: {
                  ams: spool.ams,
                  tray: spool.tray,
                  material: spool.material,
                  color: spool.colors[0]!,
                },
              }
            : {}),
        });
      } catch (error) {
        if (!isBridgeFailure(error)) throw error;
        if (error.sent === "nothing") return unsent(sentence(error.message));
        if (error.sent === "file")
          return consumed(`${sentence(error.message)} The print didn’t start.`);
        landing.set(address(p), performance.now() + LANDING_MS);
        return consumed(
          "Ink Build can’t confirm whether the print started. Check the printer before trying again.",
        );
      }
      if (job.preview) previews.set(p.id, { name: job.name, preview: job.preview });
      void connection.refresh?.();
      return json({ ok: true });
    } finally {
      sending.delete(p.id);
      if (!restored) job.dispose();
      // The idle countdown passed this connection by while it was sending.
      hub.touch();
    }
  }
  /** Pauses, resumes or stops the run the person was looking at. */
  async function control(p: Printer, action: string, runToken: unknown) {
    if (typeof runToken !== "string" || !runToken)
      throw refusal(
        "Ink Build can’t confirm which print is running, so it won’t pause or stop it. Use the printer’s own screen or page. Nothing was sent.",
      );
    // Counted before anything is awaited: the printer cannot be removed until this is over.
    controlling.set(p.id, (controlling.get(p.id) ?? 0) + 1);
    try {
      await bridge.control(await hub.reach(p), action, runToken);
    } catch (error) {
      if (!isBridgeFailure(error)) throw error;
      throw refusal(
        error.sent === "command"
          ? `${sentence(error.message)} Ink Build can’t tell whether that took effect. Check the printer.`
          : `${sentence(error.message)} Nothing was sent.`,
      );
    } finally {
      const left = controlling.get(p.id)! - 1;
      if (left) controlling.set(p.id, left);
      else controlling.delete(p.id);
    }
  }
  async function handle(body: Record<string, unknown>, root: string | null, session: string) {
    const { action, id, projectId } = body;
    if (action === "list") {
      hub.touch();
      const printers = store.list().map(status);
      const notice = printers.length ? bridge.unavailable() : undefined;
      return json({
        printers,
        importable: Boolean(store.detected()),
        ...(notice ? { notice } : {}),
        ...(await hub.slicers()),
      });
    }
    if (action === "discover") return json({ devices: discoveries(await bridge.discover()) });
    if (action === "add" || action === "import") {
      // A Bambu's certificate is pinned now; an unreachable one is asked again when connected.
      for (const added of store.add(body.config, action === "import"))
        if (isBambu(added)) void hub.pin(added).catch(() => undefined);
      return json({ ok: true });
    }
    if (action === "checklist" && root && typeof projectId === "string")
      return json(checklist(base, projectId, body.part, body.state));
    if (action === "checklist-parts" && root && typeof projectId === "string")
      return json({ changed: writeChecklistParts(base, projectId, body.parts) });
    const p = store.list().find((item) => item.id === id);
    const key = session + "/" + String(projectId) + "/" + String(body.job);
    if (action === "slice" && root && typeof body.file === "string" && jobs.size < 8) {
      const job = await hub.sliceExclusive(root, body.file, p, body.material);
      keep(session + "/" + String(projectId) + "/" + job.id, job);
      return json({
        job: job.id,
        filename: job.filename,
        printable: job.matches,
        preview: job.preview,
        levels: job.levels,
      });
    }
    const job = jobs.get(key);
    if (action === "download" && root && !job) return expired("Slice expired. Slice again.");
    if (action === "download" && job && root)
      return stream(
        () =>
          NodeStream.Readable.toWeb(
            NodeFS.createReadStream(job.output),
          ) as ReadableStream<Uint8Array>,
        "application/octet-stream",
        { "content-disposition": 'attachment; filename="' + job.filename + '"' },
      );
    if (!p) throw Error();
    const connection = connections.get(p.id)?.monitor;
    if (action === "rename") {
      store.rename(p.id, body.name);
      return json({ ok: true });
    }
    if (action === "remove") {
      // What is on its way to a printer must not arrive after it was removed.
      if (sending.has(p.id) || controlling.has(p.id))
        throw refusal(
          "A command is still on its way to this printer. Remove it once that is done.",
        );
      store.remove(p.id);
      connection?.close();
      connections.delete(p.id);
      previews.delete(p.id);
      hub.drop(p.id);
      return json({ ok: true });
    }
    if (action === "discard") {
      if (hub.prepared(p.id)?.token === body.prepared) hub.drop(p.id);
      return json({ ok: true });
    }
    if (action === "camera") {
      if (!isBambu(p)) throw refusal("This printer has no camera Ink Build can show.");
      // Refuse before the stream starts: once it has, an error reaches the panel only as a drop.
      const ffmpeg = rtspCameraModels.includes(p.model) ? locateFfmpeg() : null;
      if (rtspCameraModels.includes(p.model) && !ffmpeg) throw refusal(FFMPEG_MISSING);
      // The camera is given the access code only by a printer with its pinned certificate.
      const pinned = { ...p, certificate: await hub.pin(p) };
      return stream(
        () => openCamera(pinned, { ffmpeg }),
        "multipart/x-mixed-replace; boundary=ink",
      );
    }
    if (!connection)
      throw refusal(
        action === "print"
          ? "The printer isn’t connected. Nothing was sent."
          : "The printer isn’t connected.",
      );
    if (
      (action === "pause" || action === "stop" || (action === "resume" && isKlipper(p.model))) &&
      body.confirm === true
    ) {
      await control(p, action, body.jobToken);
      void connection.refresh?.();
      return json({ ok: true });
    }
    const ready = () => ["idle", "finish"].includes(connection.current().state);
    if (action !== "print" || body.confirm !== true) throw Error();
    // Asked now, so that an obvious refusal keeps the slice. The bridge checks all of it again.
    const answered = !connection.refresh || (await connection.refresh());
    // It may have been removed while being asked. Nothing is awaited from here to the upload.
    if (gone(p, connection))
      throw refusal("This printer was removed or disconnected. Nothing was sent.");
    if (!answered) throw refusal("The printer stopped answering. Nothing was sent.");
    if (sending.has(p.id))
      throw refusal("A print is already being sent to this printer. Nothing was sent.");
    if (!ready()) throw refusal("The printer isn’t ready for a new print. Nothing was sent.");
    if (performance.now() < (landing.get(address(p)) ?? 0))
      throw refusal(
        "The last start may still be landing. Check the printer, then try again in a minute. Nothing was sent.",
      );
    const hold = connection.current().hold;
    if (hold) throw refusal(`${sentence(hold)} Nothing was sent.`);
    // Checked before anything is claimed or uploaded, so a stale pick sends nothing.
    const choice = chosenSpool(connection.current(), body.spool);
    if (!choice) return json({ error: "Spool changed" }, 422);
    const { spool } = choice;
    // An external holder is the printer's own feed, so picking it asks for no AMS slot.
    if (spool && spool.ams < 254 && !spoolPick(p, connection.current()))
      throw refusal("This printer can’t print from a picked spool. Nothing was sent.");
    // A print a bot prepared starts only from the panel's own confirmed request.
    if (typeof body.prepared === "string") {
      const claimed = hub.claim(p.id, body.prepared);
      // Replaced, discarded or expired: nothing reached the printer, and the panel says so.
      if (!claimed) return json({ error: "Prepared print changed" }, 409);
      return start(p, connection, claimed.job, spool, () => hub.restore(claimed));
    }
    // Another request may have taken the slice while the printer was being asked.
    if (!job || jobs.get(key) !== job) return expired("Slice expired. Slice again to print.");
    if (root && job.matches && job.printer === p.id) {
      jobs.delete(key);
      return start(p, connection, job, spool, () => keep(key, job));
    }
    throw refusal("This slice can’t print on this printer. Slice again for it. Nothing was sent.");
  }
  return {
    hub,
    dispose() {
      hub.dispose();
      for (const job of jobs.values()) job.dispose();
      jobs.clear();
    },
    layer: HttpRouter.add("POST", "/api/ink/printers", (request) =>
      Effect.gen(function* () {
        const session = yield* deps.auth
          .getSessionState(request)
          .pipe(Effect.orElseSucceed(() => null));
        if (
          !session?.authenticated ||
          !(session.permissions ?? session.scopes ?? []).includes("orchestration:operate")
        )
          return unauthorized();
        if (request.headers["content-type"]?.split(";")[0] !== "application/json")
          return json({}, 415);
        const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
        if (!isRecord(body)) return json({}, 400);
        if (
          ["import", "add", "remove", "rename"].includes(String(body.action)) &&
          !(session.permissions ?? session.scopes ?? []).includes("settings:write")
        )
          return unauthorized();
        const sessionId = session.sessionId;
        if (!sessionId) return unauthorized();
        const root =
          typeof body.projectId === "string" && body.projectId
            ? yield* deps.resolveProjectRoot(body.projectId)
            : null;
        return yield* Effect.tryPromise({
          try: () => handle(body, root, sessionId).catch(failure),
          catch: () => "Printer request failed" as const,
        }).pipe(Effect.orElseSucceed(() => json({ error: "Printer request failed" }, 400)));
      }),
    ),
  };
}
