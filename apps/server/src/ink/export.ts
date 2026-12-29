// oxlint-disable effecttsgo/node-builtin-import -- Runs local ink export commands and serves generated fabrication files & sheets.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { readShopProfileAtPath } from "@t3tools/provider-core/server/inkShopProfile";
import {
  bridgeFailure,
  canonicalizePath,
  exportSourcesMatch,
  inkSourceIdentity,
  isRecord,
  parseTrailingJsonEnvelope,
  runInkCli,
  type BridgeAnswer,
  type CliRun,
  type RunCli,
} from "./inkUtil.ts";
import {
  makeExportRunStore,
  modelSlug,
  openStoredFile,
  publish,
  resolveProjectArtifact,
  scanProjectArtifacts,
  type InkExportedFile,
  type InkProjectArtifact,
  type OpenedServeFile,
  type StoredServeFile,
} from "./exportFiles.ts";
import { checkModelSources, isEngineBuildHealthy, modelCliEnv } from "./requirements.ts";
import type { ProcurementContext } from "./procurement.ts";

type DrawingProjection = "first" | "third";
const DRAWING_DPI = 300;

type ExportKind = "step" | "drawing" | "gcode-3mf" | "3mf" | "stl";

interface InkExportPrinter {
  readonly id: string;
  readonly name: string;
  readonly machine: string;
  readonly model: string | null;
  readonly summary: string | null;
}

interface InkExportOption {
  readonly id: ExportKind;
  readonly label: string;
  readonly format: string;
  readonly drawingDpi?: number;
  readonly detail: string;
  readonly available: boolean;
  readonly recommended: boolean;
  readonly printerName: string | null;
  readonly unavailableHint: string | null;
}

export interface InkExportOptionsResponse {
  readonly modelName: string | null;
  readonly hasModel: boolean;
  readonly printer: InkExportPrinter | null;
  readonly options: readonly InkExportOption[];
  readonly artifacts: readonly InkProjectArtifact[];
}

export interface InkExportRunResponse {
  readonly ok: true;
  readonly kind: ExportKind;
  readonly warnings?: readonly string[];
  readonly missingParts?: readonly string[];
  /** Parts whose mesh drops thin material or closes a thin gap, measured rather than suspected. */
  readonly coarseParts?: readonly string[];
  /** The mesher's own account of what its resolution did, part by part. */
  readonly meshNotes?: readonly string[];
  readonly drawing?: {
    readonly sheet: string | null;
    readonly projection?: DrawingProjection;
    readonly scale: string | null;
    readonly callouts: readonly string[];
    readonly uncalledHoles: readonly string[];
    readonly bends?: readonly unknown[];
  };
  readonly relativeDir: string;
  readonly dir: string;
  readonly summary: string;
  readonly files: readonly InkExportedFile[];
  readonly primaryDownloadUrl: string | null;
}

/** Cells found to hold material or a gap the mesh leaves out, beyond those it could not settle. */
function losesDetail(unresolved: unknown): boolean {
  if (!isRecord(unresolved)) return false;
  const count = (value: unknown) => (typeof value === "number" ? value : 0);
  const { cells, undecided_at_least: undecided, untried } = unresolved;
  return count(cells) - count(undecided) - count(untried) > 0;
}

const EXPORT_TIMEOUTS_MS: Record<ExportKind | "probe", number> = {
  probe: 8_000,
  // Whole designs of 32 and 61 parts took 2.5 and 4.5 minutes on 16 cores.
  step: 600_000,
  drawing: 120_000,
  "gcode-3mf": 180_000,
  "3mf": 120_000,
  stl: 120_000,
};

/** The try after a refusal. Shorter: where it fails too, the wait has only put off the same no. */
const FITTED_STEP_TIMEOUT_MS = 300_000;

const PROBE_RETRY_MS = 30_000;

const VALID_EXPORT_KINDS = new Set<string>(["step", "drawing", "gcode-3mf", "3mf", "stl"]);

export function parseExportKind(body: unknown): ExportKind | null {
  if (!isRecord(body)) return null;
  const kind = body.kind;
  return typeof kind === "string" && VALID_EXPORT_KINDS.has(kind) ? (kind as ExportKind) : null;
}

const PRINTER_MODEL =
  /\b(X2D|H3C|H2D|H2C|H2S|X1C|X1E|X1|P2S|P1S|P1P|A1\s*Mini|A1|Prusa\s+MINI|MK4S|MK4|XL|Core\s*One)\b/i;
const PRINTER_LINE = new RegExp(`\\b(printer|bambu|prusa)\\b|${PRINTER_MODEL.source}`, "i");

/** Ink Slicer packages `.gcode.3mf` for the X2D only. Every other printer it knows gets plain G-code. */
const PACKAGED_MACHINE = "x2d";
/** Ink Slicer's own machine for each Bambu model. G-code for a near relative can miss its bed. */
const BAMBU_MACHINES: Readonly<Record<string, string>> = {
  x1: "bambu",
  x1c: "x1c",
  p1s: "p1s",
  x2d: PACKAGED_MACHINE,
  a1: "a1",
  a1mini: "a1mini",
};
const slicesFor = (printer: InkExportPrinter | null) =>
  printer !== null && printer.machine !== "generic";

/** The Shop Profile's 3D printer, read from its Markdown bullets when it lists one. */
export function detectBenchPrinter(benchPath: string): InkExportPrinter | null {
  try {
    const profile = readShopProfileAtPath(benchPath, "default");
    const lines = (profile?.body ?? "")
      .split("\n")
      .map((entry) => /^\s*[-*]\s+(.+)$/.exec(entry)?.[1]?.trim() ?? "")
      .filter((entry) => PRINTER_LINE.test(entry));
    // A preset starts with a generic printer. One that names its model says more.
    const line = lines.find((entry) => PRINTER_MODEL.test(entry)) ?? lines[0];
    if (!profile || (!profile.capabilities.includes("3d-printer") && !line)) return null;
    const text = line ?? "";
    const [head = "", ...rest] = text.split(": ");
    const name = head.replace(/\s+\(.*$/, "").trim() || "3D printer";
    const lower = text.toLowerCase();
    const model = PRINTER_MODEL.exec(name)?.[1] ?? PRINTER_MODEL.exec(text)?.[1] ?? null;
    const bambu = BAMBU_MACHINES[(model ?? "").toLowerCase().replace(/\s+/g, "")];
    const machine = bambu
      ? bambu
      : /prusa\s+mini\b/.test(lower)
        ? "mini"
        : /mk4/.test(lower)
          ? "mk4s"
          : /core\s*one/.test(lower)
            ? "coreone"
            : /prusa|\bxl\b/.test(lower)
              ? "prusa"
              : "generic";
    return {
      id:
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "") || "printer",
      name,
      machine,
      model,
      summary: rest.join(": ").trim() || null,
    };
  } catch {
    return null;
  }
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

function envelopeMessage(envelope: Record<string, unknown>): string | null {
  const { error, verification, refusal } = envelope;
  const primary = [
    error,
    isRecord(error) ? error.message : null,
    envelope.reason,
    envelope.message,
    isRecord(verification) ? verification.error : null,
    isRecord(refusal) ? refusal.message : null,
  ]
    .find((candidate): candidate is string => typeof candidate === "string" && !!candidate.trim())
    ?.trim();
  if (!primary) return null;
  const routeTo =
    isRecord(refusal) && typeof refusal.route_to === "string" ? refusal.route_to.trim() : "";
  if (!routeTo || primary.includes(routeTo)) return primary;
  return `${/[.!?)]$/.test(primary) ? primary : `${primary}.`} ${routeTo}`;
}

/** The CLI declined this model's geometry: running it again cannot help, changing the model can. */
function isRefusalEnvelope(envelope: Record<string, unknown>): boolean {
  return (
    isRecord(envelope.refusal) ||
    (typeof envelope.status === "string" && envelope.status.startsWith("refused"))
  );
}

/** STEP turned a surface down for its shape, not for a fault in the model or a failed check. */
function hasNoExactForm(run: CliRun): boolean {
  return [run.stdout, run.stderr].some(
    (stream) => parseTrailingJsonEnvelope(stream)?.status === "refused_unsupported_geometry",
  );
}

interface CliFailure {
  readonly error: string;
  readonly refused: boolean;
}

function stepVerificationFailure(report: Record<string, unknown>): string {
  const opening =
    isRecord(report.opening_check) && report.opening_check.ok === false
      ? report.opening_check
      : null;
  const instances = opening ? opening.failed_instances : report.per_instance_verification;
  const part = Array.isArray(instances)
    ? instances.find(
        (entry): entry is Record<string, unknown> => isRecord(entry) && entry.ok === false,
      )
    : null;
  const target = part?.target ?? report.target;
  const prefix = typeof target === "string" && target ? target + ": " : "";
  const reason = opening ? "STEP opening check failed." : "STEP verification failed.";
  const verification = (opening ?? report).verification;
  const reasons = part?.reasons ?? (isRecord(verification) ? verification.reasons : null);
  const message =
    (part && envelopeMessage(part)) ??
    envelopeMessage(opening ?? report) ??
    (Array.isArray(reasons)
      ? reasons.find((reason): reason is string => typeof reason === "string" && !!reason.trim())
      : null);
  if (message) return prefix + reason + " " + message;
  const check = part ?? opening ?? verification;
  if (isRecord(check)) {
    const deviation = isRecord(check.surface) ? check.surface.hausdorff_mm : check.hausdorff_mm;
    const tolerance = check.tol_mm;
    if (typeof deviation === "number" && typeof tolerance === "number" && deviation > tolerance) {
      return (
        prefix +
        reason +
        ` Maximum deviation ${deviation} mm exceeds the ${tolerance} mm tolerance.`
      );
    }
  }
  return prefix + reason;
}

/** STEP has no exact helix, so a tapped hole is written as the hole the shop drills for it. */
const STEP_THREADS = ["--threads", "tap-drill"] as const;

// A drawing can read extra files for a published weight, material or thread.
// Recheck the exact lookup paths (including misses) after staging the files.
// A swap and undo can leave all the original file metadata intact.
async function drawingRecordsMatch(records: Record<string, unknown>, cwd: string) {
  for (const [name, expected] of Object.entries(records)) {
    // Preserve symlinks followed by ".." exactly as the drawing process opened them.
    const path = NodePath.isAbsolute(name) ? name : `${cwd}${NodePath.sep}${name}`;
    // The drawing reports null when it couldn't read a regular file.
    const bytes = await NodeFS.promises
      .stat(path)
      .then((stat) => (stat.isFile() ? NodeFS.promises.readFile(path) : null))
      .catch(() => null);
    const actual =
      bytes && Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
    if (actual !== expected) return false;
  }
  return true;
}

function drawingDetails(
  report: Record<string, unknown>,
  warnings: string[],
): InkExportRunResponse["drawing"] {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() || null : null);
  const sheet = text(report.sheet);
  const scale = text(report.scale);
  const callouts = new Set<string>();
  const uncalledHoles = new Set<string>();
  for (const features of [report.holes, report.slots, report.pockets, report.grooves]) {
    if (!Array.isArray(features)) continue;
    for (const feature of features) {
      if (!isRecord(feature)) continue;
      const callout = text(feature.callout);
      const view = text(feature.view);
      if (callout) callouts.add(view ? `${view} · ${callout}` : callout);
    }
  }
  // A sheet can be saved even when holes intersect or a cutout has no dimension.
  const location = (feature: unknown) => {
    if (!isRecord(feature)) return null;
    const frame = text(feature.frame);
    if (frame) return frame;
    const { at } = feature;
    return Array.isArray(at) && at.length === 3 && at.every(Number.isFinite)
      ? `(${at.join(", ")}) mm`
      : text(feature.view);
  };
  const holes = Array.isArray(report.uncalled_holes) ? report.uncalled_holes : [];
  for (const hole of holes) {
    const where = location(hole);
    if (where) uncalledHoles.add(where);
  }
  if ((report.passed === false || holes.length > 0) && !uncalledHoles.size) {
    warnings.push("Check the drawing for missing dimensions before fabrication.");
  }
  if (Array.isArray(report.uncalled_cutouts)) {
    for (const cutout of report.uncalled_cutouts) {
      const where = location(cutout);
      warnings.push(where ? `Missing cutout dimension at ${where}.` : "Missing cutout dimension.");
    }
  }
  const bends = Array.isArray(report.bends) ? report.bends : [];
  if (!sheet && !scale && !callouts.size && !uncalledHoles.size && !bends.length) return;
  return {
    sheet,
    scale,
    ...(report.projection === "first" || report.projection === "third"
      ? { projection: report.projection }
      : {}),
    callouts: [...callouts],
    uncalledHoles: [...uncalledHoles],
    ...(bends.length ? { bends } : {}),
  };
}

function cleanCliFailure(run: CliRun, kind: ExportKind, fallback: string): CliFailure {
  if (run.timedOut) return { error: "Export timed out", refused: false };
  // Ink can print structured refusals on either stream.
  for (const stream of [run.stdout, run.stderr]) {
    const envelope = parseTrailingJsonEnvelope(stream);
    if (kind === "step" && envelope?.status === "verification_failed") {
      return { error: stepVerificationFailure(envelope), refused: true };
    }
    const message = envelope ? envelopeMessage(envelope) : null;
    if (envelope && message) return { error: message, refused: isRefusalEnvelope(envelope) };
  }
  const raw = (run.stderr || run.stdout).trim();
  const firstLine =
    raw && !parseTrailingJsonEnvelope(raw)
      ? raw.split(/\r?\n/).find((line) => line.trim().length > 0)
      : undefined;
  if (!firstLine) return { error: fallback, refused: false };
  return {
    error: firstLine.length > 140 ? `${firstLine.slice(0, 137)}…` : firstLine,
    refused: false,
  };
}

/** A 502 whose body says `refused: true` when the failure was a geometry refusal. */
function exportFailure({ error, refused }: CliFailure): BridgeAnswer {
  return refused ? { status: 502, body: { error, refused: true } } : bridgeFailure(502, error);
}

export interface ExportBridge {
  readonly options: (ctx: ProcurementContext) => Promise<BridgeAnswer>;
  /**
   * `current` re-reads the open model when the run reaches the front of its queue (null when that
   * cannot be confirmed against the engine running now); a model that changed while the run waited
   * answers 409 instead of exporting the newer geometry.
   */
  readonly run: (
    ctx: ProcurementContext,
    kind: ExportKind,
    current?: () => Promise<ProcurementContext | null>,
    signal?: AbortSignal,
    projection?: DrawingProjection,
  ) => Promise<BridgeAnswer>;
  readonly resolveArtifact: (ctx: ProcurementContext, id: string) => StoredServeFile | null;
  readonly resolveExportedFile: (id: string) => StoredServeFile | null;
  /** The file's bytes once it is a readable regular file; null otherwise, before any byte is sent. */
  readonly openStoredFile: (stored: StoredServeFile) => Promise<OpenedServeFile | null>;
}

interface ExportPlan {
  readonly label: string;
  readonly projection?: DrawingProjection | undefined;
  /** File names the run writes into the folder `args` is given. */
  readonly outputs: readonly string[];
  readonly machine: string | null;
  readonly args: (outDir: string) => Promise<string[]>;
}

function targetSuffix(file: string, target?: string | null): string {
  if (!target || target === "root") return "";
  const slug = modelSlug(file, target).slice(0, 80);
  // Avoid aliases with sibling files, flattened instance paths and the .gcode.3mf suffix.
  const id = NodeCrypto.createHash("sha256")
    .update(NodePath.basename(file))
    .update("\0")
    .update(target)
    .digest("hex")
    .slice(0, 12);
  return `-${slug}~${id}`;
}

export function makeExportBridge(
  deps: {
    readonly runCli?: RunCli;
    readonly now?: () => number;
    readonly platform?: NodeJS.Platform;
  } = {},
): ExportBridge {
  const runCli = deps.runCli ?? runInkCli;
  const now = deps.now ?? Date.now;
  const platform = deps.platform ?? HostProcess.Platform.defaultValue();
  /**
   * One queue per file a run publishes: the folder's real path plus the name (case-folded where
   * the filesystem ignores case). The file itself is not resolved, so swapping it for a symlink
   * mid-queue cannot move later runs to another queue.
   */
  const destinationKey = (outDir: string, name: string) => {
    const key = `${canonicalizePath(outDir)}${NodePath.sep}${name}`;
    return platform === "win32" || platform === "darwin" ? key.toLowerCase() : key;
  };

  const probeCache = new Map<string, { readonly help: string | null; readonly at: number }>();
  const probeInFlight = new Map<string, Promise<string | null>>();
  /** Runs by their inputs, so a repeat request joins one queued or running anywhere. */
  const runsByInputs = new Map<string, (signal?: AbortSignal) => Promise<BridgeAnswer>>();
  /** The last run queued per destination; each run starts once the one before it settles. */
  const destinationTails = new Map<string, Promise<void>>();
  const runs = makeExportRunStore();

  const probeCommand = (cli: string, command: string, cwd: string): Promise<string | null> => {
    const key = `${cli}|${process.env.INK_PLUGINS ?? ""}|${command}`;
    const cached = probeCache.get(key);
    if (cached && (cached.help !== null || now() - cached.at < PROBE_RETRY_MS)) {
      return Promise.resolve(cached.help);
    }
    const pending = probeInFlight.get(key);
    if (pending) return pending;
    const probe = runCli(cli, ["help", command], { cwd, timeoutMs: EXPORT_TIMEOUTS_MS.probe })
      .then(
        (res) => (res.code === 0 ? res.stdout : null),
        () => null,
      )
      .then((help) => {
        probeCache.set(key, { help, at: now() });
        probeInFlight.delete(key);
        return help;
      });
    probeInFlight.set(key, probe);
    return probe;
  };

  // Older Drawings plugins can still export PDF, SVG and DXF without the new flags.
  const resolveDrawingCommand = async (cli: string, cwd: string) => {
    for (const command of ["drawing", "draw"]) {
      const help = await probeCommand(cli, command, cwd);
      if (help !== null)
        return { command, supportsPng: help.includes("--dpi") && help.includes("projection") };
    }
    return null;
  };

  const options = async (ctx: ProcurementContext): Promise<BridgeAnswer> => {
    const printer = detectBenchPrinter(ctx.benchPath);
    const artifacts = scanProjectArtifacts(ctx.fileAbs, ctx.modelName).map((a) => a.artifact);
    const hasModel = Boolean(ctx.fileAbs);
    const cwd = ctx.fileAbs ? NodePath.dirname(ctx.fileAbs) : (ctx.project ?? process.cwd());
    const answer = (list: InkExportOption[]): BridgeAnswer => {
      const payload: InkExportOptionsResponse = {
        modelName: ctx.modelName,
        hasModel,
        printer,
        options: list,
        artifacts,
      };
      return { status: 200, body: payload };
    };
    if (!ctx.inkCli) return answer([]);

    const [step, drawing, slicer] = await Promise.all([
      probeCommand(ctx.inkCli, "step", cwd),
      resolveDrawingCommand(ctx.inkCli, cwd),
      probeCommand(ctx.inkCli, "slicer", cwd),
    ]);

    const hasStep = step !== null;
    const hasDrawing = drawing !== null;
    const hasSlicer = slicer !== null;
    const printLabel = "3D Print";
    const noModel = hasModel ? null : "Open a model to export";
    const needs = (has: boolean, plugin: string) => noModel ?? (has ? null : `Needs the ${plugin}`);

    const list: InkExportOption[] = [];

    if (hasSlicer) {
      list.push({
        id: "gcode-3mf",
        label: printLabel,
        format: printer?.machine === PACKAGED_MACHINE ? ".gcode.3mf" : ".gcode",
        detail: printer ? printer.name : "Sliced for your printer",
        available: hasModel && slicesFor(printer),
        recommended: slicesFor(printer),
        printerName: printer?.name ?? null,
        // G-code is for one machine, so there is none to write until Ink knows which.
        unavailableHint:
          noModel ??
          (slicesFor(printer)
            ? null
            : printer
              ? `Ink can't slice for ${printer.name} yet. Export .3mf for its own slicer`
              : "Add your printer in Settings, Shop"),
      });
    }

    list.push({
      id: "3mf",
      label: hasSlicer ? "3D Mesh" : printLabel,
      format: ".3mf",
      detail: printer && !hasSlicer ? printer.name : "Multi-part 3D print mesh",
      available: hasModel,
      recommended: Boolean(printer) && !hasSlicer,
      printerName: printer?.name ?? null,
      unavailableHint: noModel,
    });

    list.push({
      id: "stl",
      label: "3D Mesh",
      format: ".stl",
      detail: "Universal print mesh",
      available: hasModel,
      recommended: false,
      printerName: null,
      unavailableHint: noModel,
    });

    list.push({
      id: "step",
      label: "Certified STEP",
      format: ".step",
      detail: "Analytic CAD exchange",
      available: hasModel && hasStep,
      recommended: false,
      printerName: null,
      unavailableHint: needs(hasStep, "Ink STEP plugin"),
    });

    list.push({
      id: "drawing",
      label: "Annotated drawing",
      format: drawing?.supportsPng ? ".pdf / .png / .svg / .dxf" : ".pdf / .svg / .dxf",
      ...(drawing?.supportsPng ? { drawingDpi: DRAWING_DPI } : {}),
      detail: "DXF for reference only",
      available: hasModel && hasDrawing,
      recommended: false,
      printerName: null,
      unavailableHint: needs(hasDrawing, "Ink Drawings plugin"),
    });

    return answer(list);
  };

  const planExport = (
    ctx: ProcurementContext & { readonly inkCli: string; readonly fileAbs: string },
    kind: ExportKind,
    projection?: DrawingProjection,
  ): ExportPlan | null => {
    const { inkCli, fileAbs } = ctx;
    const target = ctx.target ? ["--target", ctx.target] : [];
    const suffix = targetSuffix(fileAbs, ctx.target);
    const slug = modelSlug(fileAbs, ctx.modelName) + suffix;
    switch (kind) {
      case "step":
        return {
          label: "Certified STEP",
          outputs: [`${slug}.step`],
          machine: null,
          args: async (dir) => [
            "step",
            "export",
            fileAbs,
            NodePath.join(dir, `${slug}.step`),
            ...target,
            ...STEP_THREADS,
            "--json",
          ],
        };
      case "drawing": {
        // Copy path must still point at this projection after another tab saves a different one.
        const model = NodePath.basename(fileAbs, NodePath.extname(fileAbs)) + suffix;
        const stem = projection ? `${model}-${projection}-angle` : model;
        return {
          label: "Annotated drawing",
          projection,
          // A projection requests the four-file sheet. Older clients and plugins omit it.
          outputs: [
            `${stem}.pdf`,
            ...(projection ? [`${stem}.png`] : []),
            `${stem}.svg`,
            `${stem}.dxf`,
          ],
          machine: null,
          args: async (dir) => [
            (await resolveDrawingCommand(inkCli, NodePath.dirname(fileAbs)))?.command ?? "drawing",
            fileAbs,
            ...target,
            ...(projection ? ["--projection", projection, "--dpi", String(DRAWING_DPI)] : []),
            "--out",
            NodePath.join(dir, `${stem}.pdf`),
            "--json",
          ],
        };
      }
      case "gcode-3mf": {
        const printer = detectBenchPrinter(ctx.benchPath);
        if (!printer || !slicesFor(printer)) return null;
        const machine = printer.machine;
        const plain = machine !== PACKAGED_MACHINE;
        const name = slug + (plain ? ".gcode" : ".gcode.3mf");
        return {
          label: printer?.model ? `${printer.model} print file` : "3D print file",
          outputs: [name],
          machine,
          args: async (dir) => [
            "slicer",
            fileAbs,
            ...target,
            "--machine",
            machine,
            plain ? "--gcode" : "--gcode-3mf",
            NodePath.join(dir, name),
            "--verify",
            "--json",
          ],
        };
      }
      case "3mf":
      case "stl": {
        const name = `${slug}.${kind}`;
        return {
          label: kind === "3mf" ? "3MF mesh" : "STL mesh",
          outputs: [name],
          machine: null,
          args: async (dir) => ["mesh", fileAbs, ...target, "--out", NodePath.join(dir, name)],
        };
      }
    }
  };

  /**
   * Runs writing one destination file queue behind each other, so a newer export never races an
   * older one onto disk; a request with the same inputs as a queued or running one joins it.
   */
  const run = (
    ctx: ProcurementContext,
    kind: ExportKind,
    current?: () => Promise<ProcurementContext | null>,
    signal?: AbortSignal,
    projection?: DrawingProjection,
  ): Promise<BridgeAnswer> => {
    if (signal?.aborted) return Promise.resolve(bridgeFailure(499, "Export canceled"));
    const { inkCli, fileAbs } = ctx;
    if (!inkCli) {
      return Promise.resolve(bridgeFailure(503, "The ink CLI is not available."));
    }
    if (!fileAbs) {
      return Promise.resolve(bridgeFailure(400, "Open a model before exporting."));
    }
    const stale = () => bridgeFailure(409, "Model changed before export started");
    if (!isEngineBuildHealthy(ctx)) return Promise.resolve(stale());
    // The CLI reads saved values. A slider preview has the same source fingerprint.
    if (ctx.showsFile === false) {
      return Promise.resolve(
        bridgeFailure(409, "Reset or apply the previewed values before exporting."),
      );
    }
    // A save can precede the engine's next watcher tick. Never share a mesh
    // across disk changes even if the engine still reports the old revision.
    const env = modelCliEnv(fileAbs, inkCli, process.env);
    const sourceOptions = { env, includeAssets: true };
    const source = inkSourceIdentity(fileAbs, sourceOptions);
    const model = { ...ctx, inkCli, fileAbs };
    const plan = planExport(model, kind, projection);
    if (!plan) return Promise.resolve(bridgeFailure(422, "Add your printer in Settings, Shop"));
    const outDir = NodePath.join(NodePath.dirname(fileAbs), "exports");
    const destination = plan.outputs.map((name) => destinationKey(outDir, name)).join("\0");
    // An engine that hashes its sources can show the same ones again under a new revision:
    // reopening the project from Home or an agent opening the open file both do. Nothing an
    // export writes depends on that number then. Older engines have only the revision.
    const sameSources = (latest: ProcurementContext) =>
      ctx.sourceFingerprint
        ? latest.sourceFingerprint === ctx.sourceFingerprint
        : !latest.sourceFingerprint && latest.bundleRevision === ctx.bundleRevision;
    const inputs = [
      inkCli,
      canonicalizePath(fileAbs),
      ctx.engineInstance ?? "?",
      ctx.instanceId,
      ctx.target,
      ctx.sourceFingerprint || `revision ${ctx.bundleRevision ?? "?"}`,
      source,
      kind,
      plan.machine ?? "",
      destination,
    ].join("\0");
    const existing = runsByInputs.get(inputs);
    if (existing) return existing(signal);

    const controller = new AbortController();
    let callers = 0;
    // Callers can disconnect independently. Stop accepting joins as soon as the last one
    // leaves, but keep the destination queued until the child exits and its files are gone.
    const join = (caller?: AbortSignal) => {
      callers++;
      if (!caller) return answer;
      const leave = () => {
        if (--callers === 0 && runsByInputs.get(inputs) === join) {
          runsByInputs.delete(inputs);
          controller.abort();
        }
      };
      caller.addEventListener("abort", leave, { once: true });
      return answer.finally(() => caller.removeEventListener("abort", leave));
    };
    const matchesScene = async (records?: Record<string, unknown>) => {
      if (ctx.sourceFingerprint) {
        const check = await checkModelSources(runCli, inkCli, fileAbs, {
          cwd: NodePath.dirname(fileAbs),
          env,
          signal: controller.signal,
        });
        if (!check.ok || check.sources !== ctx.sourceFingerprint) return false;
      }
      if (records && !(await drawingRecordsMatch(records, NodePath.dirname(fileAbs)))) return false;
      const latest = current ? await current() : ctx;
      return (
        latest !== null &&
        isEngineBuildHealthy(latest) &&
        latest.fileAbs === fileAbs &&
        (latest.target ?? null) === (ctx.target ?? null) &&
        (latest.instanceId ?? null) === (ctx.instanceId ?? null) &&
        (latest.engineInstance ?? null) === (ctx.engineInstance ?? null) &&
        sameSources(latest) &&
        inkSourceIdentity(fileAbs, sourceOptions) === source
      );
    };
    const answer = (destinationTails.get(destination) ?? Promise.resolve())
      .then(async () => {
        if (controller.signal.aborted) return bridgeFailure(499, "Export canceled");
        if (!(await matchesScene())) return stale();
        return runExport(model, kind, plan, outDir, controller.signal, env, matchesScene);
      })
      // Forgotten before the answer reaches anyone, so a request after it starts a new run.
      .finally(() => {
        if (destinationTails.get(destination) === settled) destinationTails.delete(destination);
        if (runsByInputs.get(inputs) === join) runsByInputs.delete(inputs);
      });
    const settled = answer.then(
      () => undefined,
      () => undefined,
    );
    destinationTails.set(destination, settled);
    runsByInputs.set(inputs, join);
    return join(signal);
  };

  const runExport = (
    ctx: ProcurementContext & { readonly inkCli: string; readonly fileAbs: string },
    kind: ExportKind,
    plan: ExportPlan,
    outDir: string,
    signal: AbortSignal,
    env: NodeJS.ProcessEnv,
    matchesScene: (records?: Record<string, unknown>) => Promise<boolean>,
  ): Promise<BridgeAnswer> => {
    const modelDir = NodePath.dirname(ctx.fileAbs);
    return runs.withRunDir(outDir, async (runDir, keep) => {
      const args = await plan.args(runDir);
      if (signal.aborted) return bridgeFailure(499, "Export canceled");
      const runPlan = (timeoutMs: number, extra: readonly string[] = []) =>
        runCli(ctx.inkCli, [...args, ...extra], {
          cwd: modelDir,
          env,
          timeoutMs,
          signal,
        });
      let res = await runPlan(EXPORT_TIMEOUTS_MS[kind]);
      // Exact surfaces first. A gear's teeth or an insert's knurl have none, so those are fitted.
      if (kind === "step" && !signal.aborted && res.code !== 0 && hasNoExactForm(res)) {
        const fitted = await runPlan(FITTED_STEP_TIMEOUT_MS, ["--freeform"]);
        if (fitted.code === 0) res = fitted;
      }
      if (signal.aborted) return bridgeFailure(499, "Export canceled");
      if (res.code !== 0) {
        return exportFailure(cleanCliFailure(res, kind, `Couldn't export ${plan.label}`));
      }
      const warnings: string[] = [];
      const report = parseTrailingJsonEnvelope(res.stdout);
      const records =
        kind === "drawing" && isRecord(report?.record_sources) ? report.record_sources : undefined;
      if (ctx.sourceFingerprint && plan.projection && (!report?.sources || !records)) {
        return bridgeFailure(502, "Update Ink Drawings to confirm which model was drawn.");
      }
      if (ctx.sourceFingerprint && kind !== "drawing" && !report) {
        return bridgeFailure(502, "Ink did not return an export report.");
      }
      if (report && !exportSourcesMatch(ctx.sourceFingerprint, report)) {
        return bridgeFailure(409, "Model changed during export. Export again.");
      }
      const drawing = kind === "drawing" && report ? drawingDetails(report, warnings) : undefined;
      if (plan.projection && drawing?.projection !== plan.projection) {
        return bridgeFailure(502, "The drawing plugin did not confirm the requested projection.");
      }
      const written = plan.outputs;
      for (const name of written) {
        const stat = NodeFS.lstatSync(NodePath.join(runDir, name), { throwIfNoEntry: false });
        if (!stat?.isFile() || stat.size === 0) {
          const reason =
            kind === "drawing"
              ? `Drawing incomplete. Missing ${name}. Check your Drawings plugin version.`
              : "Export finished without writing a file";
          return exportFailure(cleanCliFailure(res, kind, reason));
        }
      }
      try {
        const saved = await publish(
          runDir,
          outDir,
          written,
          async () => (await matchesScene(records)) && !signal.aborted,
        );
        if (!saved) {
          return signal.aborted
            ? bridgeFailure(499, "Export canceled")
            : bridgeFailure(409, "Model changed during export. Export again.");
        }
      } catch {
        return bridgeFailure(
          502,
          `Couldn't save ${written.join(", ")} to the exports folder. Is it open in another app?`,
        );
      }
      const files = written.map((name) =>
        runs.register(NodePath.join(runDir, name), NodePath.join(outDir, name), modelDir),
      );
      keep();
      const totalSize = files.reduce((sum, f) => sum + f.sizeBytes, 0);
      // A successful mesh export can still leave out a thin part.
      const mesh = kind === "stl" || kind === "3mf" ? report : null;
      const said = Array.isArray(mesh?.warnings)
        ? mesh.warnings.filter(
            (note): note is string => typeof note === "string" && note.trim() !== "",
          )
        : [];
      const missingParts = new Set<string>();
      const coarseParts = new Set<string>();
      if (Array.isArray(mesh?.objects)) {
        for (const part of mesh.objects) {
          if (!isRecord(part) || typeof part.target !== "string") continue;
          if (part.triangles === 0) missingParts.add(part.target);
          else if (losesDetail(part.unresolved)) coarseParts.add(part.target);
        }
      }
      // Nearly every curved part has cells its bounds cannot settle. Those notes are for whoever
      // tunes the mesh, not a warning on the saved file.
      const isMeshNote = (note: string) => /: its mesh at res [\d.]+: /.test(note);
      const meshNotes: string[] = [];
      for (const note of said) (isMeshNote(note) ? meshNotes : warnings).push(note);
      if (kind === "step") {
        const threads = report?.threads;
        if (Array.isArray(threads) && threads.length) {
          warnings.push(
            "Threads are smooth in this file, at tap-drill size. Tell the shop which holes to tap.",
          );
        }
        if (report?.fitted) {
          warnings.push(
            "Some surfaces are fitted curves, checked to 0.01 mm of the design: STEP has no exact shape for gear teeth or a knurl.",
          );
        }
      }
      // The CLI omits targets with empty bounds from objects altogether.
      const empty = ": empty target; the file has no triangles of it";
      for (const note of warnings) {
        if (note.endsWith(empty) && note.length > empty.length)
          missingParts.add(note.slice(0, -empty.length));
      }
      const payload: InkExportRunResponse = {
        ...(drawing ? { drawing } : {}),
        ...(warnings.length ? { warnings } : {}),
        ...(missingParts.size ? { missingParts: [...missingParts] } : {}),
        ...(coarseParts.size ? { coarseParts: [...coarseParts] } : {}),
        ...(meshNotes.length ? { meshNotes } : {}),
        ok: true,
        kind,
        relativeDir: NodePath.relative(ctx.project ?? modelDir, outDir) || "exports",
        dir: outDir,
        summary: `${plan.label} · ${formatSize(totalSize)}`,
        files,
        primaryDownloadUrl: files[0]?.downloadUrl ?? null,
      };
      return { status: 200, body: payload };
    });
  };

  return {
    options,
    run,
    resolveArtifact: (ctx, id) => resolveProjectArtifact(ctx.fileAbs, ctx.modelName, id),
    resolveExportedFile: runs.resolve,
    openStoredFile,
  };
}
