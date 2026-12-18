// oxlint-disable effecttsgo/node-builtin-import -- Names the order-packet folder `ink buy export` writes.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  bridgeFailure,
  isRecord,
  parseJsonEnvelope,
  writeFileAtomic,
  type BridgeAnswer,
  type CliRun,
  type RunCli,
} from "./inkUtil.ts";
import type { LiveWork } from "./procurementSnapshot.ts";
import { modelCliEnv } from "./requirements.ts";

/**
 * What procurement hands `ink bom` / `ink buy` and reads back: request parsing, CLI arguments, and order packets (plans, and the packet folders `ink buy export` writes).
 */

/** The open model as `ink buy` is handed it; never a path the client sent. */
interface PacketModel {
  readonly fileAbs: string;
  readonly benchPath: string;
}

export interface BomQuery {
  readonly trust?: string;
  readonly bench: boolean;
  readonly volume: boolean;
}

/** `bench=0` and `volume=0` turn those off; anything else (including absent) leaves them on. */
export function parseBomQuery(search: URLSearchParams): BomQuery {
  const trust = search.get("trust");
  return {
    ...(trust ? { trust } : {}),
    bench: search.get("bench") !== "0",
    volume: search.get("volume") !== "0",
  };
}

/** The model the buyer agreed to send out for live quotes, as their client saw the engine show it. */
export interface ConfirmedModel {
  readonly fileAbs: string;
  readonly revision: number;
  /** The engine's `instanceId` and `sourceFingerprint`; null where the engine reports none. */
  readonly instanceId: string | null;
  readonly sourceFingerprint: string | null;
}

export interface PlanRequest {
  readonly planId?: string;
  readonly live: boolean;
  readonly liveCatalog: boolean;
  readonly refresh: boolean;
  readonly bench: boolean;
  /** Echoed back only: it never narrows the plan, which always covers every vendor. */
  readonly vendor: string | null;
  /**
   * With `live`, asks only this vendor live (`ink buy plan --live-vendor`); every other vendor keeps
   * catalog prices. An `ink` without the flag is asked for the whole order only when
   * `wholeOrderFallback` says no other shop would receive part files.
   */
  readonly liveVendor?: string | null;
  /** A `liveVendor` was sent but is not a vendor name; the request is refused, never widened. */
  readonly liveVendorInvalid?: true;
  /** Set by the server, never by a client. */
  readonly wholeOrderFallback?: boolean;
  /** The plan on screen, whose live quotes from other vendors a single-vendor answer keeps. */
  readonly basePlanId?: string;
  /** Only a `live` plan needs it; null when the client named no file or no revision. */
  readonly confirmed: ConfirmedModel | null;
}

/** Reads a POST body into a plan request, ignoring unknown keys and wrong types. */
export function parsePlanRequest(body: unknown): PlanRequest {
  const record = isRecord(body) ? body : {};
  const vendorName = (value: unknown) =>
    typeof value === "string" && /^[\w .:-]{1,64}$/.test(value) && value.trim() ? value : null;
  const vendor = vendorName(record.vendor);
  const live = record.live === true;
  // A vendor name never starts with a dash, so it can never read as an option.
  const liveVendor =
    live &&
    typeof record.liveVendor === "string" &&
    /^[\w.:][\w .:-]{0,63}$/.test(record.liveVendor)
      ? record.liveVendor.trim()
      : null;
  const liveVendorInvalid = live && record.liveVendor !== undefined && !liveVendor;
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  const fileAbs = text(record.expectedFileAbs);
  const revision = typeof record.expectedRevision === "number" ? record.expectedRevision : null;
  return {
    ...(typeof record.planId === "string" ? { planId: record.planId } : {}),
    ...(liveVendor ? { liveVendor } : {}),
    ...(liveVendorInvalid ? { liveVendorInvalid: true as const } : {}),
    ...(liveVendor && typeof record.basePlanId === "string"
      ? { basePlanId: record.basePlanId }
      : {}),
    live,
    liveCatalog: record.liveCatalog === true,
    refresh: record.refresh === true,
    bench: record.bench !== false,
    vendor,
    confirmed:
      fileAbs !== null && revision !== null
        ? {
            fileAbs,
            revision,
            instanceId: text(record.expectedInstanceId),
            sourceFingerprint: text(record.expectedSourceFingerprint),
          }
        : null,
  };
}

/** Strips the CLI envelope keys (`command`, `passed`, `action`, `files`) off a flattened payload. */
export function stripEnvelope(envelope: Record<string, unknown>): Record<string, unknown> {
  const { command: _command, passed: _passed, action: _action, files: _files, ...rest } = envelope;
  return rest;
}

export function describeRunFailure(
  label: string,
  run: CliRun,
  envelope: Record<string, unknown> | null,
) {
  if (run.timedOut) return `${label} timed out.`;
  if (envelope && typeof envelope.error === "string") return envelope.error;
  const stderr = run.stderr.trim().split("\n").slice(-3).join(" ").trim();
  return stderr || `${label} exited with code ${run.code ?? "unknown"}.`;
}

export function slugifyAssembly(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || "assembly";
}

function benchArgs(ctx: PacketModel, bench: boolean): string[] {
  return bench ? ["--bench", ctx.benchPath] : ["--no-bench"];
}

/**
 * Procurement always prices the whole open design: no `--target`, so `ink bom` lists every item
 * the document builds. Answers say so with `scope`.
 */
export const PROCUREMENT_SCOPE = "whole-design";

export function bomArgs(ctx: PacketModel, query: BomQuery): string[] {
  return [
    "bom",
    ctx.fileAbs,
    "--json",
    ...benchArgs(ctx, query.bench),
    ...(query.volume ? [] : ["--skip-volume"]),
  ];
}

function planArgs(ctx: PacketModel, req: PlanRequest, useBomStdin: boolean): string[] {
  // One vendor live keeps the rest at the live catalog prices the order already shows.
  const liveFlag = req.live
    ? req.liveVendor
      ? ["--live-catalog", `--live-vendor=${req.liveVendor}`]
      : ["--live"]
    : req.liveCatalog
      ? ["--live-catalog"]
      : [];
  const refreshFlag = (req.live || req.liveCatalog) && req.refresh ? ["--refresh"] : [];
  if (useBomStdin) {
    return [
      "buy",
      "plan",
      "--bom",
      "-",
      "--json",
      ...benchArgs(ctx, req.bench),
      ...liveFlag,
      ...refreshFlag,
    ];
  }
  return [
    "buy",
    "plan",
    ctx.fileAbs,
    "--json",
    ...benchArgs(ctx, req.bench),
    ...liveFlag,
    ...refreshFlag,
  ];
}

function exportArgs(ctx: PacketModel, outDir: string, live: boolean): string[] {
  return [
    "buy",
    "export",
    ctx.fileAbs,
    "--out",
    outDir,
    "--json",
    ...benchArgs(ctx, true),
    ...(live ? ["--live"] : []),
  ];
}

function isOrderPacket(value: Record<string, unknown>): boolean {
  return Array.isArray(value.handoffs) && typeof value.summary === "object";
}

/** `ink buy` exits 2 on a usage error and names the option it did not know. */
function rejectsLiveVendor(run: CliRun, envelope: Record<string, unknown> | null): boolean {
  if (run.code !== 2) return false;
  const said = `${typeof envelope?.error === "string" ? envelope.error : ""}\n${run.stdout}\n${run.stderr}`;
  return /(unknown|unrecognized|unexpected)[^\n]*--live-vendor/i.test(said);
}

type Handoff = Record<string, unknown>;

const LIVE_WORKFLOWS = ["live_quote", "automated_quote", "draft_cart", "automatic_quote"];
const LIVE_ADAPTERS = ["oshcut_mcp", "slant3d_mcp", "fabworks_mcp", "ssgmfg_mcp"];

/** A custom-fab handoff a whole-order live run would upload part files for (the web's `quotesLive`). */
function uploadsLive(handoff: Handoff): boolean {
  const preflight = record(handoff.preflight);
  const workflow = handoff.workflow_kind ?? handoff.workflow;
  if (
    handoff.credentials_required === true ||
    preflight.credentials_required === true ||
    handoff.readiness === "credentials_required" ||
    workflow === "credentials_required" ||
    (Array.isArray(handoff.holds) && handoff.holds.includes("credentials_required"))
  )
    return false;
  if (typeof workflow === "string" && workflow && workflow !== "cart_link")
    return LIVE_WORKFLOWS.includes(workflow);
  return typeof handoff.adapter === "string" && LIVE_ADAPTERS.includes(handoff.adapter);
}

/** True when the plan on screen sends part files to `vendor` and to no other shop. */
export function onlyShopForUploads(packet: Record<string, unknown>, vendor: string): boolean {
  const asked = vendor.trim().toLowerCase();
  const uploads = (Array.isArray(packet.custom_fabrication) ? packet.custom_fabrication : [])
    .map(record)
    .filter(uploadsLive);
  return uploads.length > 0 && uploads.every((handoff) => vendorKey(handoff) === asked);
}
const HANDOFF_LISTS = ["handoffs", "custom_fabrication"] as const;
const SUMMARY_COUNTS = [
  "live_priced_usd",
  "observed_catalog_usd",
  "budgetary_estimate_usd",
  "quote_required_handoffs",
  "budgetary_handoffs",
  "unpriced_lines",
  "preflight_failures",
  "preflight_warnings",
] as const;
type SummaryCount = (typeof SUMMARY_COUNTS)[number];

const vendorKey = (handoff: Handoff) =>
  typeof handoff.vendor === "string" ? handoff.vendor.trim().toLowerCase() : "";
const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const finiteCost = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const isUsd = (value: unknown) => typeof value === "string" && value.toUpperCase() === "USD";

/** A vendor's own answer to a live ask: a priced quote, or a draft cart it built. */
function quotedLive(handoff: Handoff, list: (typeof HANDOFF_LISTS)[number]): boolean {
  if (record(handoff.pricing).freshness === "live_quote") return true;
  const kind = record(handoff.handoff).kind;
  return (
    list === "custom_fabrication" && (kind === "open_cart_url" || kind === "open_checkout_url")
  );
}

/** What one handoff adds to the packet summary, as `ink buy`'s `summarize_packet` counts it. */
function summaryShare(handoff: Handoff): Record<SummaryCount, number> {
  const share = Object.fromEntries(SUMMARY_COUNTS.map((key) => [key, 0])) as Record<
    SummaryCount,
    number
  >;
  const bucket = (freshness: unknown): SummaryCount | null =>
    freshness === "live_quote" || freshness === "live_store_price"
      ? "live_priced_usd"
      : freshness === "observed_catalog"
        ? "observed_catalog_usd"
        : freshness === "budgetary_estimate"
          ? "budgetary_estimate_usd"
          : null;
  const pricing = record(handoff.pricing);
  const items = Array.isArray(handoff.items) ? handoff.items.map(record) : [];
  if (
    pricing.freshness === "budgetary_estimate" ||
    items.some((item) => item.price_freshness === "budgetary_estimate")
  )
    share.budgetary_handoffs = 1;
  if (pricing.freshness === "quote_required") share.quote_required_handoffs = 1;
  let countedItems = false;
  for (const item of items) {
    const cost = finiteCost(item.order_cost);
    if (cost === null || !isUsd(item.currency)) continue;
    countedItems = true;
    const key = bucket(item.price_freshness);
    if (key) share[key] += cost;
  }
  const total = finiteCost(pricing.order_total);
  const key = bucket(pricing.freshness);
  if (!countedItems && isUsd(pricing.currency) && total !== null && key) share[key] += total;
  const unpriced = pricing.unpriced_items;
  share.unpriced_lines = typeof unpriced === "number" && Number.isFinite(unpriced) ? unpriced : 0;
  const status = record(handoff.preflight).status;
  if (status === "fail") share.preflight_failures = 1;
  if (status === "warn") share.preflight_warnings = 1;
  return share;
}

/**
 * A single-vendor live answer prices only that vendor live. Every other vendor that the plan on
 * screen already had a live quote or draft cart from keeps it, unless this answer quoted it too
 * (an older `ink` prices the whole order). The summary moves by exactly the swapped handoffs.
 */
export function keepEarlierLiveQuotes(
  base: Record<string, unknown>,
  fresh: Record<string, unknown>,
  liveVendor: string,
): Record<string, unknown> {
  const asked = liveVendor.trim().toLowerCase();
  const kept: Handoff[] = [];
  const dropped: Handoff[] = [];
  const merged: Record<string, unknown> = { ...fresh };
  for (const list of HANDOFF_LISTS) {
    const freshList = Array.isArray(fresh[list]) ? fresh[list].map(record) : [];
    const baseList = Array.isArray(base[list]) ? base[list].map(record) : [];
    const keep = new Set<string>();
    for (const vendor of new Set(freshList.map(vendorKey))) {
      if (!vendor || vendor === asked) continue;
      const own = (handoffs: Handoff[]) => handoffs.filter((h) => vendorKey(h) === vendor);
      const earlier = own(baseList);
      if (
        own(freshList).some((h) => quotedLive(h, list)) ||
        !earlier.some((h) => quotedLive(h, list))
      )
        continue;
      keep.add(vendor);
    }
    if (!keep.size) continue;
    const next: Handoff[] = [];
    const placed = new Set<string>();
    for (const handoff of freshList) {
      const vendor = vendorKey(handoff);
      if (!keep.has(vendor)) {
        next.push(handoff);
        continue;
      }
      dropped.push(handoff);
      if (placed.has(vendor)) continue;
      placed.add(vendor);
      const earlier = baseList.filter((h) => vendorKey(h) === vendor);
      kept.push(...earlier);
      next.push(...earlier);
    }
    merged[list] = next;
  }
  if (!kept.length || !isRecord(fresh.summary)) return merged;
  const summary: Record<string, unknown> = { ...fresh.summary };
  for (const key of SUMMARY_COUNTS) {
    if (typeof summary[key] !== "number") continue;
    const delta =
      kept.reduce((sum, h) => sum + summaryShare(h)[key], 0) -
      dropped.reduce((sum, h) => sum + summaryShare(h)[key], 0);
    summary[key] = Math.max(0, Math.round(((summary[key] as number) + delta) * 100) / 100);
  }
  const count = (key: string) => (typeof summary[key] === "number" ? summary[key] : 0);
  if (typeof summary.pricing_complete === "boolean") {
    summary.pricing_complete =
      count("unclassified_parts") === 0 &&
      count("unpriced_lines") === 0 &&
      count("quote_required_handoffs") === 0 &&
      count("budgetary_handoffs") === 0;
  }
  // Its other conditions were worked out for the fresh handoffs, so it only ever narrows here.
  if (typeof summary.ready_to_procure === "boolean") {
    summary.ready_to_procure =
      summary.ready_to_procure &&
      summary.pricing_complete !== false &&
      count("preflight_failures") === 0;
  }
  merged.summary = summary;
  return merged;
}

/** Vendor keys saved in Ink Build (`vendorSecrets.ts`), as `ink buy` reads them. */
export interface VendorCredentialEnv {
  readonly env: () => Readonly<Record<string, string>>;
  readonly version: () => number;
}

/**
 * Hands saved vendor keys to every `ink buy` run and to nothing else. A saved key replaces the
 * same variable from the server's environment; vendors without one keep whatever the shell set.
 */
export function withVendorCredentials(runCli: RunCli, credentials: VendorCredentialEnv): RunCli {
  return (cli, args, options) => {
    if (args[0] !== "buy") return runCli(cli, args, options);
    const saved = credentials.env();
    if (Object.keys(saved).length === 0) return runCli(cli, args, options);
    return runCli(cli, args, { ...options, env: { ...(options.env ?? process.env), ...saved } });
  };
}

/** One `ink buy plan` run, answered with the order packet it prints. */
export async function runBuyPlan(
  runCli: RunCli,
  job: PacketModel & {
    readonly cli: string;
    readonly cwd: string;
    readonly revision: number | null;
    readonly env: NodeJS.ProcessEnv;
    /** A full (volume-on) BOM report already built for this revision, piped in to skip rebuilding it. */
    readonly bomJson: string | undefined;
  },
  req: PlanRequest,
  timeoutMs: number,
): Promise<BridgeAnswer> {
  const runPlan = (request: PlanRequest) =>
    runCli(job.cli, planArgs(job, request, job.bomJson !== undefined), {
      cwd: request.live ? NodePath.dirname(job.fileAbs) : job.cwd,
      env: job.env,
      timeoutMs,
      ...(job.bomJson !== undefined ? { stdin: job.bomJson } : {}),
    });
  let run = await runPlan(req);
  let envelope = parseJsonEnvelope(run.stdout);
  // An `ink` from before `--live-vendor` refuses the flag as a usage error. Ask every vendor
  // live only when the buyer's click could not send part files anywhere else.
  const scope = req.liveVendor && rejectsLiveVendor(run, envelope) ? "order" : null;
  if (scope && !req.wholeOrderFallback) {
    return bridgeFailure(
      409,
      `This version of ink can't ask ${req.liveVendor} alone, and asking every shop would send part files to others too. Use Check live prices in the order menu.`,
    );
  }
  if (scope) {
    run = await runPlan({ ...req, liveVendor: null });
    envelope = parseJsonEnvelope(run.stdout);
  }
  // `ink buy` exits 1 with a full packet when a vendor preflight fails; that is still an answer.
  if (!envelope || (run.code !== 0 && run.code !== 1) || !isOrderPacket(envelope)) {
    return bridgeFailure(502, describeRunFailure("ink buy", run, envelope));
  }
  if (req.live && req.confirmed && envelope.source_file === job.fileAbs) {
    envelope.source_file = req.confirmed.fileAbs;
  }
  return {
    status: 200,
    body: {
      available: true,
      revision: job.revision,
      scope: PROCUREMENT_SCOPE,
      live: req.live,
      liveCatalog: req.live || req.liveCatalog,
      passed: envelope.passed !== false,
      ...(req.vendor ? { vendor: req.vendor } : {}),
      ...(req.live && req.liveVendor
        ? { liveVendor: req.liveVendor, liveScope: scope ?? "vendor" }
        : {}),
      packet: stripEnvelope(envelope),
    },
  };
}

/** The CLI prints its input path in the saved packet. Keep the buyer's real source after cleanup. */
async function restorePacketSource(
  outDir: string,
  files: Record<string, unknown>,
  copy: string,
  source: string,
) {
  for (const ext of ["json", "md"]) {
    const path = NodePath.join(outDir, "order-packet." + ext);
    if (files[ext] !== path) continue;
    const original = await NodeFSP.readFile(path, "utf8");
    const contents =
      ext === "json"
        ? original.replaceAll(JSON.stringify(copy), () => JSON.stringify(source))
        : original.replaceAll(copy, () => source);
    if (contents !== original) writeFileAtomic(path, contents, { mode: 0o600 });
  }
}

/** Writes order packets into `orders/<assembly>` under the project with `ink buy export`. */
export function makeOrderPacketWriter(runCli: RunCli) {
  // One `ink buy export` per output folder at a time, whichever client revision asked: a later
  // save waits for the earlier one, so an older job never finishes over a newer packet.
  const exportQueues = new Map<string, Promise<void>>();
  const serializeExport = <T>(outDir: string, job: () => Promise<T>): Promise<T> => {
    const next = (exportQueues.get(outDir) ?? Promise.resolve()).then(job);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    exportQueues.set(outDir, tail);
    void tail.then(() => {
      if (exportQueues.get(outDir) === tail) exportQueues.delete(outDir);
    });
    return next;
  };

  return async (
    job: PacketModel & {
      readonly cli: string;
      readonly cwd: string;
      readonly modelName: string | null;
    },
    timeoutMs: number,
    withLiveInputs?: (work: LiveWork) => Promise<BridgeAnswer>,
  ): Promise<BridgeAnswer> => {
    const stem = job.modelName || NodePath.basename(job.fileAbs, NodePath.extname(job.fileAbs));
    const relativeDir = NodePath.join("orders", slugifyAssembly(stem));
    const outDir = NodePath.join(job.cwd, relativeDir);
    const write: LiveWork = async (fileAbs, env) => {
      const run = await runCli(
        job.cli,
        exportArgs({ ...job, fileAbs }, outDir, Boolean(withLiveInputs)),
        {
          cwd: withLiveInputs ? NodePath.dirname(fileAbs) : job.cwd,
          env,
          timeoutMs,
        },
      );
      const envelope = parseJsonEnvelope(run.stdout);
      const files = envelope?.files;
      if (!envelope || (run.code !== 0 && run.code !== 1) || !isRecord(files)) {
        return bridgeFailure(502, describeRunFailure("ink buy export", run, envelope));
      }
      if (withLiveInputs) await restorePacketSource(outDir, files, fileAbs, job.fileAbs);
      return {
        status: 200,
        body: { available: true, dir: outDir, relativeDir, files },
      };
    };
    // A queued save must check the current model after the earlier writer finishes.
    return serializeExport(outDir, () =>
      withLiveInputs
        ? withLiveInputs(write)
        : write(job.fileAbs, modelCliEnv(job.fileAbs, job.cli, process.env)),
    );
  };
}
