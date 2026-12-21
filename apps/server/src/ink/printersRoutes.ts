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
import { HttpRouter, HttpServerResponse as Response } from "effect/http";
import { NO_STORE, unauthorized, type InkHttpDeps } from "./http/shared.ts";
import { isRecord } from "./inkUtil.ts";
import {
  buildVolumes,
  makeStore,
  multiNozzleModels,
  noChamberModels,
  PrinterRefusal,
  refusal,
  rtspCameraModels,
  unknownPrinter,
  type Printer,
} from "./printersStore.ts";
import {
  chosenSpool,
  discover,
  monitor,
  projectCommand,
  upload,
  type Report,
} from "./printersLan.ts";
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
export type Monitor = Pick<
  ReturnType<typeof monitor>,
  "current" | "heard" | "token" | "close" | "send"
> &
  Partial<Pick<ReturnType<typeof monitor>, "problem">>;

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
  readonly job: SliceJob;
  readonly projectId: string;
  readonly timer: ReturnType<typeof NodeTimers.setTimeout>;
}

const STATES: Record<string, PrinterStatus> = {
  idle: "idle",
  running: "printing",
  pause: "paused",
  prepare: "preparing",
  slicing: "preparing",
  finish: "finished",
  failed: "failed",
  offline: "offline",
};
const BUSY: ReadonlyArray<PrinterStatus> = ["printing", "paused", "preparing"];
const PREPARED_TTL_MS = 15 * 60_000;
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
 * Printer connections, slicing and bot-prepared prints shared by the Printers panel and bots.
 * Nothing here starts a print: only the panel's confirmed Start print does.
 */
export function makePrinterHub(
  base: string,
  home: string,
  connectPrinter: (p: Printer) => Monitor = monitor,
) {
  const store = makeStore(base, home);
  const connections = new Map<string, { monitor: Monitor; since: number }>();
  const prepared = new Map<string, Prepared>();
  let expiry: ReturnType<typeof NodeTimers.setTimeout> | undefined;
  const shutdown = new AbortController();
  let slicing = false;

  function disconnect() {
    for (const connection of connections.values()) connection.monitor.close();
    connections.clear();
  }
  /** Keeps connections open while someone is looking, and closes them a minute after. */
  function touch() {
    NodeTimers.clearTimeout(expiry);
    expiry = NodeTimers.setTimeout(disconnect, IDLE_DISCONNECT_MS).unref();
  }
  function connect(p: Printer) {
    let connection = connections.get(p.id);
    if (!connection) {
      connection = { monitor: connectPrinter(p), since: performance.now() };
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
      return await slice(root, file, target, material, shutdown.signal);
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
    connections,
    touch,
    connect,
    sliceExclusive,
    slicers: () => {
      const tools = detectSlicers();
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
              ? "Ink Slicer packages prints only for the X2D. Export an STL to slice with Bambu Studio or OrcaSlicer."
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
      return entry.job;
    },
    drop,
    dispose() {
      shutdown.abort(refusal("The printer service shut down while slicing."));
      NodeTimers.clearTimeout(expiry);
      disconnect();
      for (const id of prepared.keys()) drop(id);
    },
  };
}
export type PrinterHub = ReturnType<typeof makePrinterHub>;

export function makePrinterRoutes(
  deps: InkHttpDeps,
  hub: PrinterHub = makePrinterHub(deps.config.baseDir, deps.homeDir),
  uploadJob = upload,
  openCamera: (p: Printer, options?: CameraOptions) => ReadableStream<Uint8Array> = camera,
  locateFfmpeg: () => string | null = findFfmpeg,
) {
  const base = deps.config.baseDir;
  const { store, connections } = hub;
  const jobs = new Map<string, SliceJob>();
  const previews = new Map<string, { name: string; preview: string }>();
  const sending = new Set<string>();
  /**
   * Whether a print may name its AMS slot. Not yet on multi-nozzle machines, where each AMS feeds
   * one nozzle and the print command must match them.
   */
  function spoolPick(p: Printer, report: Report) {
    return !multiNozzleModels.includes(p.model) && !report.nozzles;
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
      chamber_temper: noChamberModels.includes(p.model) ? undefined : report.chamber_temper,
      spoolPick: spoolPick(p, report),
      jobToken: connection.token(),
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
            },
          }
        : {}),
    };
  }
  /** Uploads a sliced job and starts it. Only reached from a confirmed request. */
  async function start(p: Printer, connection: Monitor, job: SliceJob, pick: unknown) {
    sending.add(p.id);
    try {
      try {
        await uploadJob(p, job.output, job.filename);
      } catch {
        // Only the print command starts a print, and it was never sent.
        return consumed("Couldn’t send the file to the printer. The print didn’t start.");
      }
      // A transfer can outlast a spool change. The file has already been sent, so this
      // cannot use the pre-upload 422 response that promises nothing was transferred.
      const current = connection.current();
      const choice = chosenSpool(current, pick);
      if (
        !["idle", "finish"].includes(current.state) ||
        !choice ||
        (choice.spool && !spoolPick(p, current))
      )
        return consumed("The printer or its spools changed while sending. The print didn’t start.");
      const { spool } = choice;
      await connection.send(projectCommand(p.model, job.filename, job.md5, job.name, spool));
      if (job.preview) previews.set(p.id, { name: job.name, preview: job.preview });
      return json({ ok: true });
    } finally {
      sending.delete(p.id);
      job.dispose();
    }
  }
  async function handle(body: Record<string, unknown>, root: string | null, session: string) {
    const { action, id, projectId } = body;
    if (action === "list") {
      hub.touch();
      return json({
        printers: store.list().map(status),
        importable: Boolean(store.detected()),
        ...hub.slicers(),
      });
    }
    if (action === "discover") return json({ devices: await discover() });
    if (action === "add" || action === "import") {
      store.add(body.config, action === "import");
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
      const jobKey = session + "/" + String(projectId) + "/" + job.id;
      jobs.set(jobKey, job);
      NodeTimers.setTimeout(() => {
        if (jobs.delete(jobKey)) job.dispose();
      }, 600000).unref();
      return json({
        job: job.id,
        filename: job.filename,
        printable: job.matches,
        preview: job.preview,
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
    if (action === "remove" && !sending.has(p.id)) {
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
      // Refuse before the stream starts: once it has, an error reaches the panel only as a drop.
      const ffmpeg = rtspCameraModels.includes(p.model) ? locateFfmpeg() : null;
      if (rtspCameraModels.includes(p.model) && !ffmpeg) throw refusal(FFMPEG_MISSING);
      return stream(() => openCamera(p, { ffmpeg }), "multipart/x-mixed-replace; boundary=ink");
    }
    if (!connection)
      throw refusal(
        action === "print"
          ? "The printer isn’t connected. Nothing was sent."
          : "The printer isn’t connected.",
      );
    const report = connection.current();
    if (
      (action === "pause" || action === "stop") &&
      body.confirm === true &&
      body.jobToken === connection.token() &&
      (report.state === "running" || (action === "stop" && report.state === "pause"))
    ) {
      await connection.send({ command: action });
      return json({ ok: true });
    }
    const ready = () => ["idle", "finish"].includes(connection.current().state);
    if (action !== "print" || body.confirm !== true) throw Error();
    if (sending.has(p.id))
      throw refusal("A print is already being sent to this printer. Nothing was sent.");
    if (!ready()) throw refusal("The printer isn’t ready for a new print. Nothing was sent.");
    // Checked before anything is claimed or uploaded, so a stale pick sends nothing.
    const choice = chosenSpool(connection.current(), body.spool);
    if (!choice) return json({ error: "Spool changed" }, 422);
    const { spool } = choice;
    if (spool && !spoolPick(p, connection.current()))
      throw refusal("This printer can’t print from a picked spool. Nothing was sent.");
    // A print a bot prepared starts only from the panel's own confirmed request.
    if (typeof body.prepared === "string") {
      const claimed = hub.claim(p.id, body.prepared);
      // Replaced, discarded or expired: nothing reached the printer, and the panel says so.
      if (!claimed) return json({ error: "Prepared print changed" }, 409);
      return start(p, connection, claimed, body.spool);
    }
    if (!job) return expired("Slice expired. Slice again to print.");
    if (root && job.matches && job.printer === p.id) {
      jobs.delete(key);
      return start(p, connection, job, body.spool);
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
