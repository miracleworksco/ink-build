// oxlint-disable effecttsgo/node-builtin-import -- Runs local ink export commands and serves generated fabrication files & sheets.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { readShopProfileAtPath } from "@t3tools/provider-core/server/inkShopProfile";
import {
  bridgeFailure,
  canonicalizePath,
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
  readonly drawing?: {
    readonly sheet: string | null;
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

const EXPORT_TIMEOUTS_MS: Record<ExportKind | "probe", number> = {
  probe: 8_000,
  step: 120_000,
  drawing: 120_000,
  "gcode-3mf": 180_000,
  "3mf": 120_000,
  stl: 120_000,
};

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

const isPrusaMachine = (machine: string) => ["prusa", "mini", "mk4s", "coreone"].includes(machine);

/** The Shop Profile's 3D printer, read from its Markdown bullets when it lists one. */
export function detectBenchPrinter(benchPath: string): InkExportPrinter | null {
  try {
    const profile = readShopProfileAtPath(benchPath, "default");
    const line = profile?.body
      .split("\n")
      .map((entry) => /^\s*[-*]\s+(.+)$/.exec(entry)?.[1]?.trim() ?? "")
      .find((entry) => PRINTER_LINE.test(entry));
    if (!profile || (!profile.capabilities.includes("3d-printer") && !line)) return null;
    const text = line ?? "";
    const [head = "", ...rest] = text.split(": ");
    const name = head.replace(/\s+\(.*$/, "").trim() || "3D printer";
    const lower = text.toLowerCase();
    const model = PRINTER_MODEL.exec(name)?.[1] ?? PRINTER_MODEL.exec(text)?.[1] ?? null;
    const machine = /bambu|x2d|h[23][cds]\b|\bx1[ce]?\b|p[12][sp]\b|\ba1\b/.test(lower)
      ? "bambu"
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

function drawingDetails(stdout: string): InkExportRunResponse["drawing"] {
  const report = parseTrailingJsonEnvelope(stdout);
  if (!report) return;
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
  if (Array.isArray(report.uncalled_holes)) {
    for (const hole of report.uncalled_holes) {
      const frame = isRecord(hole) && text(hole.frame);
      if (frame) uncalledHoles.add(frame);
    }
  }
  const bends = Array.isArray(report.bends) ? report.bends : [];
  if (!sheet && !scale && !callouts.size && !uncalledHoles.size && !bends.length) return;
  return {
    sheet,
    scale,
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
  ) => Promise<BridgeAnswer>;
  readonly resolveArtifact: (ctx: ProcurementContext, id: string) => StoredServeFile | null;
  readonly resolveExportedFile: (id: string) => StoredServeFile | null;
  /** The file's bytes once it is a readable regular file; null otherwise, before any byte is sent. */
  readonly openStoredFile: (stored: StoredServeFile) => Promise<OpenedServeFile | null>;
}

interface ExportPlan {
  readonly label: string;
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

  const probeCache = new Map<string, { readonly ok: boolean; readonly at: number }>();
  const probeInFlight = new Map<string, Promise<boolean>>();
  /** Runs by their inputs, so a repeat request joins one queued or running anywhere. */
  const runsByInputs = new Map<string, (signal?: AbortSignal) => Promise<BridgeAnswer>>();
  /** The last run queued per destination; each run starts once the one before it settles. */
  const destinationTails = new Map<string, Promise<void>>();
  const runs = makeExportRunStore();

  const probeCommand = (cli: string, command: string, cwd: string): Promise<boolean> => {
    const key = `${cli}|${process.env.INK_PLUGINS ?? ""}|${command}`;
    const cached = probeCache.get(key);
    if (cached && (cached.ok || now() - cached.at < PROBE_RETRY_MS)) {
      return Promise.resolve(cached.ok);
    }
    const pending = probeInFlight.get(key);
    if (pending) return pending;
    const probe = runCli(cli, ["help", command], { cwd, timeoutMs: EXPORT_TIMEOUTS_MS.probe })
      .then(
        (res) => res.code === 0,
        () => false,
      )
      .then((ok) => {
        probeCache.set(key, { ok, at: now() });
        probeInFlight.delete(key);
        return ok;
      });
    probeInFlight.set(key, probe);
    return probe;
  };

  /** The unified `ink` names it `draw`; legacy plugin installs expose `drawing`. */
  const resolveDrawingCommand = async (
    cli: string,
    cwd: string,
  ): Promise<"drawing" | "draw" | null> => {
    if (await probeCommand(cli, "drawing", cwd)) return "drawing";
    return (await probeCommand(cli, "draw", cwd)) ? "draw" : null;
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

    const [hasStep, hasDrawing, hasSlicer] = await Promise.all([
      probeCommand(ctx.inkCli, "step", cwd),
      resolveDrawingCommand(ctx.inkCli, cwd).then((command) => command !== null),
      probeCommand(ctx.inkCli, "slicer", cwd),
    ]);

    const printLabel = "3D Print";
    const noModel = hasModel ? null : "Open a model to export";
    const needs = (has: boolean, plugin: string) => noModel ?? (has ? null : `Needs the ${plugin}`);

    const list: InkExportOption[] = [];

    if (hasSlicer) {
      list.push({
        id: "gcode-3mf",
        label: printLabel,
        format: printer && isPrusaMachine(printer.machine) ? ".gcode" : ".gcode.3mf",
        detail: printer ? printer.name : "Verified print package",
        available: hasModel,
        recommended: Boolean(printer),
        printerName: printer?.name ?? null,
        unavailableHint: noModel,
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
      format: ".svg / .dxf",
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
  ): ExportPlan => {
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
            "--json",
          ],
        };
      case "drawing": {
        const stem = NodePath.basename(fileAbs, NodePath.extname(fileAbs)) + suffix;
        const svg = `${stem}.svg`;
        const dxf = `${stem}.dxf`;
        return {
          label: "Annotated drawing",
          outputs: [svg, dxf],
          machine: null,
          args: async (dir) => [
            (await resolveDrawingCommand(inkCli, NodePath.dirname(fileAbs))) === "draw"
              ? "draw"
              : "drawing",
            fileAbs,
            ...target,
            ...(ctx.target
              ? ["--svg", NodePath.join(dir, svg), "--dxf", NodePath.join(dir, dxf)]
              : ["--out", dir]),
            "--json",
          ],
        };
      }
      case "gcode-3mf": {
        const printer = detectBenchPrinter(ctx.benchPath);
        const machine =
          printer?.machine && printer.machine !== "generic" ? printer.machine : "bambu";
        // Only Bambu printers take the package; a Prusa reads plain G-code.
        const plain = isPrusaMachine(machine);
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
    // A save can precede the engine's next watcher tick. Never share a mesh
    // across disk changes even if the engine still reports the old revision.
    const env = modelCliEnv(fileAbs, inkCli, process.env);
    const sourceOptions = { env, includeAssets: true };
    const source = inkSourceIdentity(fileAbs, sourceOptions);
    const model = { ...ctx, inkCli, fileAbs };
    const plan = planExport(model, kind);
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
    const matchesScene = async () => {
      if (ctx.sourceFingerprint) {
        const check = await checkModelSources(runCli, inkCli, fileAbs, {
          cwd: NodePath.dirname(fileAbs),
          env,
          signal: controller.signal,
        });
        if (!check.ok || check.sources !== ctx.sourceFingerprint) return false;
      }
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
    matchesScene: () => Promise<boolean>,
  ): Promise<BridgeAnswer> => {
    const modelDir = NodePath.dirname(ctx.fileAbs);
    return runs.withRunDir(outDir, async (runDir, keep) => {
      const args = await plan.args(runDir);
      if (signal.aborted) return bridgeFailure(499, "Export canceled");
      const res = await runCli(ctx.inkCli, args, {
        cwd: modelDir,
        env,
        timeoutMs: EXPORT_TIMEOUTS_MS[kind],
        signal,
      });
      if (signal.aborted) return bridgeFailure(499, "Export canceled");
      if (res.code !== 0) {
        return exportFailure(cleanCliFailure(res, kind, `Couldn't export ${plan.label}`));
      }
      const written = plan.outputs;
      for (const name of written) {
        const stat = NodeFS.lstatSync(NodePath.join(runDir, name), { throwIfNoEntry: false });
        if (!stat?.isFile() || stat.size === 0) {
          const reason =
            kind === "drawing"
              ? "Drawing incomplete. Expected both SVG and DXF files."
              : "Export finished without writing a file";
          return exportFailure(cleanCliFailure(res, kind, reason));
        }
      }
      try {
        const saved = await publish(
          runDir,
          outDir,
          written,
          async () => (await matchesScene()) && !signal.aborted,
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
      const mesh = kind === "stl" || kind === "3mf" ? parseTrailingJsonEnvelope(res.stdout) : null;
      const warnings = Array.isArray(mesh?.warnings)
        ? mesh.warnings.filter(
            (note): note is string => typeof note === "string" && note.trim() !== "",
          )
        : [];
      const missingParts = new Set<string>();
      if (Array.isArray(mesh?.objects)) {
        for (const part of mesh.objects) {
          if (isRecord(part) && part.triangles === 0 && typeof part.target === "string") {
            missingParts.add(part.target);
          }
        }
      }
      // The CLI omits targets with empty bounds from objects altogether.
      const empty = ": empty target; the file has no triangles of it";
      for (const note of warnings) {
        if (note.endsWith(empty) && note.length > empty.length)
          missingParts.add(note.slice(0, -empty.length));
      }
      const drawing = kind === "drawing" ? drawingDetails(res.stdout) : undefined;
      const payload: InkExportRunResponse = {
        ...(drawing ? { drawing } : {}),
        ...(warnings.length ? { warnings } : {}),
        ...(missingParts.size ? { missingParts: [...missingParts] } : {}),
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
