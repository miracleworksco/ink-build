// oxlint-disable effecttsgo/node-builtin-import -- Names the order-packet folder `ink buy export` writes.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  bridgeFailure,
  describeRunFailure,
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
  readonly benchPath: string | null;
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
   * With `live`, contacts only this vendor (`ink buy plan --live-vendor`); every other vendor keeps
   * its catalog prices.
   * With `liveCatalog` too, stores are asked for prices and stock as well.
   */
  readonly liveVendor?: string | null;
  /** A `liveVendor` was sent but is not a vendor name; the request is refused, never widened. */
  readonly liveVendorInvalid?: true;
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
  return bench && ctx.benchPath !== null ? ["--bench", ctx.benchPath] : ["--no-bench"];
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

/**
 * Sent with every live request. Only an `ink buy` that reaches suppliers through Ink Cloud knows it.
 * Earlier ones contact shops directly, report the same version, and exit 2 on an unknown option
 * before they read the model or open a connection. So the run itself is the check.
 */
const VIA_INK_CLOUD = "--via-ink-cloud";

function planArgs(ctx: PacketModel, req: PlanRequest, useBomStdin: boolean): string[] {
  const liveFlag = req.live
    ? req.liveVendor
      ? [...(req.liveCatalog ? ["--live-catalog"] : []), `--live-vendor=${req.liveVendor}`]
      : ["--live"]
    : req.liveCatalog
      ? ["--live-catalog"]
      : [];
  const refreshFlag = (req.live || req.liveCatalog) && req.refresh ? ["--refresh"] : [];
  return [
    "buy",
    "plan",
    ...(useBomStdin ? ["--bom", "-"] : [ctx.fileAbs]),
    "--json",
    ...benchArgs(ctx, req.bench),
    ...(liveFlag.length ? [VIA_INK_CLOUD] : []),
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
    ...(live ? [VIA_INK_CLOUD, "--live"] : []),
  ];
}

function isOrderPacket(value: Record<string, unknown>): boolean {
  return Array.isArray(value.handoffs) && typeof value.summary === "object";
}

/** The answer when this `ink buy` predates Ink Cloud suppliers and so refused to run live. */
function refusedAsOutdated(
  run: CliRun,
  envelope: Record<string, unknown> | null,
): BridgeAnswer | null {
  if (run.code !== 2) return null;
  const said = `${typeof envelope?.error === "string" ? envelope.error : ""}\n${run.stderr}`;
  if (!/unknown option[^\n]*--via-ink-cloud/.test(said)) return null;
  return bridgeFailure(
    409,
    "Update Ink to get live prices and quotes. This version can still prepare an offline order.",
  );
}

type Handoff = Record<string, unknown>;

const HANDOFF_LISTS = ["handoffs", "custom_fabrication"] as const;
const SUMMARY_COUNTS = [
  "live_priced_usd",
  "observed_catalog_usd",
  "budgetary_estimate_usd",
  "quote_required_handoffs",
  "budgetary_handoffs",
  "unpriced_lines",
  "out_of_stock_lines",
  "preflight_failures",
  "preflight_warnings",
] as const;
type SummaryCount = (typeof SUMMARY_COUNTS)[number];

const vendorKey = (handoff: Handoff) =>
  typeof handoff.vendor === "string" ? handoff.vendor.trim().toLowerCase() : "";
const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const finiteCost = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const currencyOf = (value: unknown) =>
  typeof value === "string" ? value.trim().toUpperCase() : "";
const roundMoney = (value: number) => Math.round(value * 100) / 100;

/** A vendor's own answer to a live ask: a quote, its store prices, or a draft cart it built. */
function quotedLive(handoff: Handoff, list: (typeof HANDOFF_LISTS)[number]): boolean {
  const { freshness } = record(handoff.pricing);
  if (freshness === "live_quote" || freshness === "live_store_price") return true;
  const kind = record(handoff.handoff).kind;
  return (
    list === "custom_fabrication" && (kind === "open_cart_url" || kind === "open_checkout_url")
  );
}

const partIds = (handoffs: readonly Handoff[]) =>
  JSON.stringify(
    handoffs
      .flatMap(({ items }) => (Array.isArray(items) ? items.map((item) => record(item).id) : []))
      .toSorted(),
  );

interface SummaryShare {
  readonly counts: Record<SummaryCount, number>;
  /** Live and catalog prices in other currencies, by code. */
  readonly nonUsd: Record<string, number>;
}

/** What one handoff adds to the packet summary, as `ink buy`'s `summarize_packet` counts it. */
function summaryShare(handoff: Handoff): SummaryShare {
  const nonUsd: Record<string, number> = {};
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
  const add = (currency: string, freshness: unknown, cost: number) => {
    const key = bucket(freshness);
    if (!key) return;
    if (currency === "USD") share[key] += cost;
    else if (key !== "budgetary_estimate_usd") nonUsd[currency] = (nonUsd[currency] ?? 0) + cost;
  };
  const pricing = record(handoff.pricing);
  const items = Array.isArray(handoff.items) ? handoff.items.map(record) : [];
  share.out_of_stock_lines = items.filter((item) => item.in_stock === false).length;
  if (
    pricing.freshness === "budgetary_estimate" ||
    items.some((item) => item.price_freshness === "budgetary_estimate")
  )
    share.budgetary_handoffs = 1;
  if (pricing.freshness === "quote_required") share.quote_required_handoffs = 1;
  let countedItems = false;
  for (const item of items) {
    const cost = finiteCost(item.order_cost);
    const currency = currencyOf(item.currency);
    if (cost === null || !currency) continue;
    countedItems = true;
    add(currency, item.price_freshness, cost);
  }
  if (!countedItems) {
    const total = finiteCost(pricing.order_total);
    const currency = currencyOf(pricing.currency);
    if (total !== null && currency) add(currency, pricing.freshness, total);
    else
      for (const [code, amount] of Object.entries(record(pricing.non_usd_subtotals))) {
        const cost = finiteCost(amount);
        if (cost !== null) add(currencyOf(code), pricing.freshness, cost);
      }
  }
  const unpriced = pricing.unpriced_items;
  share.unpriced_lines = typeof unpriced === "number" && Number.isFinite(unpriced) ? unpriced : 0;
  const status = record(handoff.preflight).status;
  if (status === "fail") share.preflight_failures = 1;
  if (status === "warn") share.preflight_warnings = 1;
  return { counts: share, nonUsd };
}

/** Recounts `fresh`'s summary for the merged handoffs, by the rules `ink buy plan` uses. */
function mergeSummary(
  fresh: Record<string, unknown>,
  merged: Record<string, unknown>,
  kept: readonly Handoff[],
  dropped: readonly Handoff[],
): Record<string, unknown> {
  // These describe the order line by line, and only `ink buy` can work them out again. All are
  // optional in the packet, so leave them out instead of saving another order's answer.
  const {
    sourcing_readiness: _readiness,
    category_breakdown: _categories,
    custom_fab_estimate: _estimate,
    fab_batch_discounts: _discounts,
    ...summary
  } = fresh;
  const added = kept.map(summaryShare);
  const removed = dropped.map(summaryShare);
  for (const key of SUMMARY_COUNTS) {
    if (typeof summary[key] !== "number") continue;
    const sum = (shares: readonly SummaryShare[]) =>
      shares.reduce((total, share) => total + share.counts[key], 0);
    summary[key] = Math.max(0, roundMoney(summary[key] + sum(added) - sum(removed)));
  }

  const nonUsd = new Map<string, number>();
  const count = (amounts: Record<string, unknown>, sign: 1 | -1) => {
    for (const [code, amount] of Object.entries(amounts))
      nonUsd.set(code, (nonUsd.get(code) ?? 0) + sign * (finiteCost(amount) ?? 0));
  };
  count(record(fresh.non_usd_subtotals), 1);
  for (const share of added) count(share.nonUsd, 1);
  for (const share of removed) count(share.nonUsd, -1);
  const subtotals = [...nonUsd]
    .map(([code, amount]) => [code, roundMoney(amount)] as const)
    .filter(([, amount]) => amount > 0);
  if (subtotals.length) summary.non_usd_subtotals = Object.fromEntries(subtotals);
  else delete summary.non_usd_subtotals;

  const [stores, shops] = HANDOFF_LISTS.map((list) =>
    Array.isArray(merged[list]) ? merged[list].map(record) : [],
  ) as [Handoff[], Handoff[]];
  const handoffs = [...stores, ...shops];
  if (typeof summary.vendor_handoffs === "number") summary.vendor_handoffs = stores.length;
  if (typeof summary.custom_fab_handoffs === "number") summary.custom_fab_handoffs = shops.length;
  if (isRecord(summary.rung_counts)) {
    const rungs: Record<string, number> = {};
    for (const { rung } of handoffs) rungs[String(rung)] = (rungs[String(rung)] ?? 0) + 1;
    summary.rung_counts = rungs;
  }

  // An older `ink` may not report a count. Nothing it leaves out can make an order ready.
  const none = (key: string) => summary[key] === 0;
  const nothingIn = (value: unknown) => !Array.isArray(value) || value.length === 0;
  if (typeof summary.pricing_complete === "boolean") {
    summary.pricing_complete =
      none("unclassified_parts") &&
      none("unpriced_lines") &&
      none("quote_required_handoffs") &&
      none("budgetary_handoffs") &&
      nothingIn(summary.not_laid);
  }
  if (typeof summary.ready_to_order === "boolean") {
    summary.ready_to_order =
      // Holds, missing part numbers and unlaid wires come from the design, not from who was asked.
      summary.order_complete === true &&
      // An offcut too short for its cut blocks an order, and only shows here as a stock warning.
      (summary.ready_to_order || nothingIn(summary.stock_warnings)) &&
      none("sheet_lines_to_review") &&
      none("preflight_failures") &&
      none("out_of_stock_lines") &&
      handoffs.every((h) => {
        const preflight = record(h.preflight);
        return (
          preflight.credentials_required === false &&
          preflight.missing_export === false &&
          h.partial_coverage === false
        );
      });
  }
  if (typeof summary.ready_to_procure === "boolean") {
    summary.ready_to_procure = summary.ready_to_order === true && summary.pricing_complete === true;
  }
  return summary;
}

/**
 * A single-vendor live answer prices only that vendor live. Every other vendor that the plan on
 * screen already had a live answer from keeps it, unless this answer quoted it too or gives it
 * other parts, which would order some twice or not at all. The summary is recounted to match.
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
        !earlier.some((h) => quotedLive(h, list)) ||
        partIds(earlier) !== partIds(own(freshList))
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
  merged.summary = mergeSummary(fresh.summary, merged, kept, dropped);
  // Its suggestions compare prices from the handoffs just replaced.
  delete merged.optimization;
  return merged;
}

/** Match Ink's POSIX shell_word when writing instructions for a person. */
export function shellWord(path: string) {
  return /^[a-zA-Z0-9_@%+=:,./-]+$/.test(path) ? path : "'" + path.replaceAll("'", "'\\''") + "'";
}

/** Restore both the source field and its POSIX shell word in Ink's instructions.
 * The private file is deleted after pricing. Only replace its literal name, never run the text. */
function restoreModelPath(text: string, copy: string, source: string, json: boolean) {
  const encode = (value: string) => (json ? JSON.stringify(value).slice(1, -1) : value);
  const word = (path: string) => encode(shellWord(path));
  const instructions = text.replaceAll(" " + word(copy) + " ", () => " " + word(source) + " ");
  return json
    ? instructions.replaceAll(JSON.stringify(copy), () => JSON.stringify(source))
    : instructions.replaceAll(copy, () => source);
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
  const run = await runCli(job.cli, planArgs(job, req, job.bomJson !== undefined), {
    cwd: req.live ? NodePath.dirname(job.fileAbs) : job.cwd,
    env: job.env,
    timeoutMs,
    ...(job.bomJson !== undefined ? { stdin: job.bomJson } : {}),
  });
  const envelope = parseJsonEnvelope(
    req.live && req.confirmed
      ? restoreModelPath(run.stdout, job.fileAbs, req.confirmed.fileAbs, true)
      : run.stdout,
  );
  const outdated = refusedAsOutdated(run, envelope);
  if (outdated) return outdated;
  // `ink buy` exits 1 with a full packet when a vendor preflight fails; that is still an answer.
  if (!envelope || (run.code !== 0 && run.code !== 1) || !isOrderPacket(envelope)) {
    return bridgeFailure(502, describeRunFailure("ink buy", run, envelope));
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
        ? { liveVendor: req.liveVendor, liveScope: req.liveCatalog ? "order" : "vendor" }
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
    const contents = restoreModelPath(original, copy, source, ext === "json");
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
    run: RunCli = runCli,
  ): Promise<BridgeAnswer> => {
    const stem = job.modelName || NodePath.basename(job.fileAbs, NodePath.extname(job.fileAbs));
    const relativeDir = NodePath.join("orders", slugifyAssembly(stem));
    const outDir = NodePath.join(job.cwd, relativeDir);
    const write: LiveWork = async (fileAbs, env) => {
      const result = await run(
        job.cli,
        exportArgs({ ...job, fileAbs }, outDir, Boolean(withLiveInputs)),
        {
          cwd: withLiveInputs ? NodePath.dirname(fileAbs) : job.cwd,
          env,
          timeoutMs,
        },
      );
      const envelope = parseJsonEnvelope(result.stdout);
      const outdated = refusedAsOutdated(result, envelope);
      if (outdated) return outdated;
      const files = envelope?.files;
      if (!envelope || (result.code !== 0 && result.code !== 1) || !isRecord(files)) {
        return bridgeFailure(502, describeRunFailure("ink buy export", result, envelope));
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
