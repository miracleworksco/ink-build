// oxlint-disable effecttsgo/node-builtin-import -- Runs the local `ink bom` / `ink buy` CLIs and stats the Shop Profile.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { resolveShopProfileSource } from "@t3tools/provider-core/server/inkShopProfile";

import {
  BACKGROUND_RENDER_CONCURRENCY,
  bridgeFailure,
  buildInkBackgroundSubprocessEnv,
  createConcurrencyLimiter,
  describeRunFailure,
  inkSourceIdentity,
  isRecord,
  makePngCache,
  parseJsonEnvelope,
  rememberBounded,
  runInkCli,
  type BridgeAnswer,
  type CliRun,
  type RunCli,
} from "./inkUtil.ts";
import {
  bomArgs,
  makeOrderPacketWriter,
  PROCUREMENT_SCOPE,
  keepEarlierLiveQuotes,
  runBuyPlan,
  stripEnvelope,
  type BomQuery,
  type PlanRequest,
} from "./procurementPacket.ts";
import type { InkProjectEngineHandle } from "./engine/types.ts";
import { gradeReport, modelPartImports } from "./partTrust.ts";
import { saveViewedPacket } from "./procurementBundle.ts";
import { mismatch, stalePlan, withLiveModel } from "./procurementSnapshot.ts";
import { modelCliEnv } from "./requirements.ts";
import { framePartRenderPng } from "./modelThumbnail.ts";
import {
  SUPPLIERS_OFFLINE,
  SUPPLIERS_SIGNED_OUT,
  withSupplierAccess,
  type SupplierAccess,
  type SupplierAccount,
} from "./supplierAccess.ts";

/**
 * Bridge to `ink bom` / `ink buy`: a missing capability answers 200 `{ available: false }`, real
 * failures 502 `{ error }`. Suppliers are contacted only when someone asks, with an Ink account:
 * `liveCatalog` with `refresh` asks stores for prices and photos, and only `live` can send part
 * files for a quote, optionally to just `liveVendor`. Nothing here orders or pays.
 */

const PROCUREMENT_TIMEOUTS_MS = {
  // The desktop CNC can spend over two minutes solving wires before the
  // list is ready. Let that shared job finish so pricing can reuse the result.
  partsList: 5 * 60_000,
  partRender: 120_000,
  /** Grading loads each catalog part's model once. */
  partsInfo: 30_000,
  offlinePlan: 60_000,
  liveCatalog: 60_000,
  live: 180_000,
  probe: 10_000,
} as const;

const PROBE_RETRY_MS = 30_000;
const MAX_CACHE_ENTRIES = 16;
/** Plans clients may still show; a single-vendor quote builds on one, so they outlive the caches. */
const MAX_VIEWED_PLANS = 64;
const MAX_THUMBNAIL_ENTRIES = 128;
/** Bump when the part render arguments or framing change so stale disk entries are ignored. */
const PART_THUMB_VERSION = 3;
/** A failed part render is retried after this long, or as soon as its source changes. */
const THUMBNAIL_FAILURE_RETRY_MS = 60_000;
/**
 * How long one engine revision's source fingerprint is reused. A Parts panel asks for
 * dozens of tiles at once, and each fingerprint stats every imported file on the event loop; an
 * edit bumps the engine's bundle revision, which skips this reuse anyway.
 */
const SOURCE_IDENTITY_REUSE_MS = 2_000;

type UnavailableReason = "ink-cli-missing" | "plugin-missing" | "no-model";
type ProcurementPlugin = "bom" | "buy";

interface Unavailable {
  readonly available: false;
  readonly reason: UnavailableReason;
  readonly plugin?: ProcurementPlugin;
  readonly hint: string;
}

export type { BridgeAnswer, CliRun, RunCli };

/** What the bridge needs to know about the running engine; only the server's path is used for CLI arguments. */
export interface ProcurementContext {
  readonly inkCli: string | null;
  readonly project: string | null;
  readonly fileAbs: string | null;
  readonly modelName: string | null;
  /** Resolved body or assembly for viewer exports. Buy still covers the whole design. */
  readonly target?: string | null;
  readonly bundleRevision: number | null;
  /**
   * The effective Shop Profile for this project (`ink bom --bench`); its path and content key the
   * BOM and plan caches.
   */
  readonly benchPath: string;
  /**
   * The engine process the revision came from: a restarted engine counts revisions from 1 again,
   * so a revision alone can name different geometry.
   */
  readonly engineInstance?: number | null;
  /** The engine's own `instanceId` from `/state`, which clients see too; older engines omit it. */
  readonly instanceId?: string | null;
  readonly buildState?: string | null;
  readonly loading?: boolean;
  readonly sourceFingerprint?: string | null;
  readonly showsFile?: boolean;
  /** Re-read the engine after a queued save or preparation of a live upload. */
  readonly current?: () => Promise<ProcurementContext | null>;
}

const HINTS: Record<UnavailableReason | `plugin-missing:${ProcurementPlugin}`, string> = {
  "ink-cli-missing": "The ink command-line tool was not found next to ink-engine.",
  "plugin-missing": "This needs an Ink plugin that is not installed.",
  "plugin-missing:bom": "Parts lists need the Ink BOM plugin.",
  "plugin-missing:buy": "Install the Ink Buy plugin to get carts, order pads and live quotes.",
  "no-model": "Open a model to see its parts.",
};

function unavailable(reason: UnavailableReason, plugin?: ProcurementPlugin): BridgeAnswer {
  const hint = plugin ? HINTS[`plugin-missing:${plugin}`] : HINTS[reason];
  return {
    status: 200,
    body: { available: false, reason, ...(plugin ? { plugin } : {}), hint } satisfies Unavailable,
  };
}

/** The open model from the engine's `/state` JSON; only an `.ink` file is ever handed to a CLI. */
export function readEngineModel(
  stateJson: string,
): Omit<ProcurementContext, "inkCli" | "benchPath" | "engineInstance"> {
  const state = parseJsonEnvelope(stateJson) ?? {};
  const fileAbs = typeof state.fileAbs === "string" ? state.fileAbs : "";
  const project =
    typeof state.project === "string" && NodePath.isAbsolute(state.project) ? state.project : null;
  return {
    project,
    fileAbs: fileAbs.endsWith(".ink") && NodePath.isAbsolute(fileAbs) ? fileAbs : null,
    modelName: typeof state.modelName === "string" && state.modelName ? state.modelName : null,
    ...(typeof state.target === "string" && state.target.trim()
      ? { target: state.target.trim() }
      : {}),
    ...(typeof state.instanceId === "string" ? { instanceId: state.instanceId } : {}),
    ...(isRecord(state.build) && typeof state.build.state === "string"
      ? { buildState: state.build.state }
      : {}),
    ...(state.loading === true ? { loading: true } : {}),
    ...(state.showsFile === false ? { showsFile: false } : {}),
    ...(typeof state.sourceFingerprint === "string"
      ? { sourceFingerprint: state.sourceFingerprint }
      : {}),
    bundleRevision: typeof state.bundleRevision === "number" ? state.bundleRevision : null,
  };
}

interface BenchSnapshot {
  /** Null pins the command to --no-bench. It cannot read even a transient profile. */
  readonly benchPath: string | null;
  readonly identity: string;
  /** The exact bytes hashed for a selected profile. */
  readonly content?: Buffer;
  /** File/ancestor metadata token to detect ABA edits during CLI runs. */
  readonly statToken: string;
  /** False for symlinks or untrackable paths whose targets can change outside the path's own stat. */
  readonly cacheable: boolean;
}

function statTokenOf(stat: NodeFS.BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

/**
 * Tokenizes every ancestor directory up to root (and any single-hop resolved symlink target's
 * ancestor chain) so renaming/swapping an ancestor or target directory invalidates in-flight runs.
 * Dangling or multi-hop indirect ancestor symlinks return null so callers bypass caching/dedupe.
 */
function ancestorChainTokens(dirPath: string, depth = 0): string | null {
  if (depth > 1) return null;
  const tokens: string[] = [];
  let cursor = NodePath.resolve(dirPath);
  for (;;) {
    let lstat: NodeFS.BigIntStats;
    try {
      lstat = NodeFS.lstatSync(cursor, { bigint: true });
    } catch {
      return null;
    }
    if (lstat.isSymbolicLink()) {
      let target: string;
      let real: string;
      try {
        target = NodePath.resolve(NodePath.dirname(cursor), NodeFS.readlinkSync(cursor));
        real = NodeFS.realpathSync(cursor);
      } catch {
        // Dangling ancestor symlink.
        return null;
      }
      // Reject multi-hop / indirect ancestor symlinks whose target resolves through another link.
      if (real !== target) return null;
      const targetChain = ancestorChainTokens(real, depth + 1);
      if (targetChain === null) return null;
      tokens.push(`${cursor}=${statTokenOf(lstat)}:${target}[${targetChain}]`);
    } else {
      tokens.push(`${cursor}=${statTokenOf(lstat)}`);
    }
    const parent = NodePath.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return tokens.join("|");
}

/** Nearest existing ancestor directory for an absent profile, or null if a dangling symlink is encountered. */
function absentProfileToken(targetPath: string): string | null {
  let cursor = NodePath.dirname(NodePath.resolve(targetPath));
  for (;;) {
    try {
      const lstat = NodeFS.lstatSync(cursor, { bigint: true });
      if (lstat.isSymbolicLink()) {
        // Check whether this ancestor symlink is dangling.
        try {
          NodeFS.statSync(cursor, { bigint: true });
        } catch {
          return null;
        }
      }
      const stat = NodeFS.statSync(cursor, { bigint: true });
      const chain = ancestorChainTokens(cursor);
      if (chain === null) return null;
      return `${cursor}=${statTokenOf(stat)}|${chain}`;
    } catch {
      const parent = NodePath.dirname(cursor);
      if (parent === cursor) return null;
      cursor = parent;
    }
  }
}

/** Captures both content identity (for caching) and stat metadata (for in-flight ABA detection). */
function readBenchSnapshot({ benchPath, project }: ProcurementContext): BenchSnapshot {
  const uncacheable: BenchSnapshot = {
    benchPath,
    identity: `${benchPath}\0uncacheable`,
    statToken: "",
    cacheable: false,
  };
  let lstat: NodeFS.BigIntStats | null = null;
  try {
    lstat = NodeFS.lstatSync(benchPath, { bigint: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") return uncacheable;
  }
  if (lstat) {
    // Bypass caching and deduplication for symlinks (direct, indirect, or dangling) and non-files.
    if (!lstat.isFile()) return uncacheable;
    const chain = ancestorChainTokens(NodePath.dirname(benchPath));
    if (chain === null) return uncacheable;
    try {
      const content = NodeFS.readFileSync(benchPath);
      const hash = NodeCrypto.createHash("sha256").update(content).digest("hex");
      return {
        benchPath,
        content,
        identity: `${benchPath}\0${hash}`,
        statToken: `file:${statTokenOf(lstat)}:${chain}`,
        cacheable: true,
      };
    } catch {
      return uncacheable;
    }
  }
  const absentToken = absentProfileToken(benchPath);
  if (absentToken === null) return uncacheable;
  // A new shop's default path is only a future save location. Pin the empty input
  // instead of letting a CLI read that path during the run. An explicit missing
  // file still needs the whole ancestor chain to catch create/delete races.
  const source = resolveShopProfileSource({ projectRoot: project });
  if (source.kind === "none" && source.path === benchPath) {
    return { benchPath: null, identity: `${benchPath}\0none`, statToken: "", cacheable: true };
  }
  return {
    benchPath,
    identity: `${benchPath}\0absent`,
    statToken: `absent:${absentToken}`,
    cacheable: true,
  };
}

function sameBenchSnapshot(a: BenchSnapshot, b: BenchSnapshot): boolean {
  return a.cacheable && b.cacheable && a.identity === b.identity && a.statToken === b.statToken;
}

export interface ProcurementBridge {
  readonly bom: (
    ctx: ProcurementContext,
    query: BomQuery,
    onBundleRetired?: InkProjectEngineHandle["onBundleRetired"],
  ) => Promise<BridgeAnswer>;
  /** `access` is read only when the request asks for suppliers. Without it, that is refused. */
  readonly plan: (
    ctx: ProcurementContext,
    req: PlanRequest,
    access?: () => SupplierAccess,
  ) => Promise<BridgeAnswer>;
  readonly exportPacket: (
    ctx: ProcurementContext,
    request: Pick<PlanRequest, "live" | "confirmed" | "planId">,
    access?: () => SupplierAccess,
  ) => Promise<BridgeAnswer>;
  /**
   * A custom part's iso render, keyed by its source files so it survives restarts on disk. Requests
   * for the same picture share one render, which stops once every one of them has aborted.
   */
  readonly partThumbnail: (
    ctx: ProcurementContext,
    target: string,
    signal?: AbortSignal,
  ) => Promise<PartThumbnail | null>;
}

interface PartThumbnail {
  readonly png: Uint8Array;
  readonly etag: string;
}

interface ThumbnailJob {
  readonly work: Promise<PartThumbnail | null>;
  readonly controller: AbortController;
  waiting: number;
}

// A target never starts with a dash or whitespace, so it can never read as a CLI option.
export function isThumbnailTarget(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9._:/][A-Za-z0-9._:/ -]{0,159}$/.test(value) &&
    !value.includes("..")
  );
}

export function makeProcurementBridge(
  runCli: RunCli = runInkCli,
  now: () => number = Date.now,
  options: {
    /** Ink Build's state folder; part renders are kept under `cache/part-thumbnails`. */
    readonly baseDir?: string;
    readonly maxConcurrentThumbnails?: number;
  } = {},
): ProcurementBridge {
  const offline = ["1", "true"].includes(process.env.INK_OFFLINE?.trim() ?? "");
  const reachSuppliers = (access?: () => SupplierAccess): SupplierAccess =>
    offline ? SUPPLIERS_OFFLINE : (access?.() ?? SUPPLIERS_SIGNED_OUT);
  const probes = new Map<string, { readonly ok: boolean; readonly at: number }>();
  const probeInFlight = new Map<string, Promise<boolean>>();
  const cache = new Map<string, BridgeAnswer>();
  const bomJsonCache = new Map<string, string>();
  const inFlight = new Map<string, Promise<BridgeAnswer>>();
  const runningBoms = new Map<AbortController, ProcurementContext>();
  const liveProjects = new Set<string>();
  const thumbnailCache = makePngCache(
    options.baseDir ? NodePath.join(options.baseDir, "cache", "part-thumbnails") : null,
    MAX_THUMBNAIL_ENTRIES,
  );
  const thumbnailFailures = new Map<string, number>();
  const sourceIdentities = new Map<
    string,
    { readonly identity: string | null; readonly at: number }
  >();
  const thumbnailInFlight = new Map<string, ThumbnailJob>();
  const limitThumbnails = createConcurrencyLimiter(
    options.maxConcurrentThumbnails ?? BACKGROUND_RENDER_CONCURRENCY,
  );
  const writeOrderPacket = makeOrderPacketWriter(runCli);

  const rememberBomJson = (key: string, json: string) =>
    rememberBounded(bomJsonCache, key, json, MAX_CACHE_ENTRIES);

  const probe = (cli: string, cwd: string, plugin: ProcurementPlugin): Promise<boolean> => {
    const key = `${cli}\0${plugin}`;
    const known = probes.get(key);
    if (known && (known.ok || now() - known.at < PROBE_RETRY_MS)) {
      return Promise.resolve(known.ok);
    }
    const pending = probeInFlight.get(key);
    if (pending) return pending;
    const run = runCli(cli, [plugin, "--version"], {
      cwd,
      timeoutMs: PROCUREMENT_TIMEOUTS_MS.probe,
    })
      .then((result) => result.code === 0)
      .catch(() => false)
      .then((ok) => {
        probes.set(key, { ok, at: now() });
        probeInFlight.delete(key);
        return ok;
      });
    probeInFlight.set(key, run);
    return run;
  };

  /** Reused only within one engine process's revision; without both there is nothing to scope by. */
  const sourceIdentity = (ctx: ProcurementContext, read: () => string | null) => {
    const { fileAbs, bundleRevision, engineInstance, inkCli } = ctx;
    if (bundleRevision === null || engineInstance == null) return read();
    const key = `${engineInstance}\0${inkCli}\0${fileAbs}\0${bundleRevision}`;
    const known = sourceIdentities.get(key);
    if (known && now() - known.at < SOURCE_IDENTITY_REUSE_MS) return known.identity;
    const identity = read();
    rememberBounded(sourceIdentities, key, { identity, at: now() }, MAX_CACHE_ENTRIES);
    return identity;
  };

  /** One live vendor call (a quote or a live packet) runs per project at a time. */
  const withLiveLock = async (cwd: string, work: () => Promise<BridgeAnswer>) => {
    if (liveProjects.has(cwd)) return bridgeFailure(409, "A live check is already running.");
    liveProjects.add(cwd);
    try {
      return await work();
    } finally {
      liveProjects.delete(cwd);
    }
  };

  const remember = (key: string, answer: BridgeAnswer) =>
    rememberBounded(cache, key, answer, MAX_CACHE_ENTRIES);

  /** Shares one subprocess between identical concurrent requests. */
  const dedupe = (key: string, work: () => Promise<BridgeAnswer>): Promise<BridgeAnswer> => {
    const pending = inFlight.get(key);
    if (pending) return pending;
    const promise = work().finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
  };

  type Ready =
    | { readonly ok: true; readonly cli: string; readonly cwd: string; readonly fileAbs: string }
    | { readonly ok: false; readonly answer: BridgeAnswer };

  const ready = async (
    ctx: ProcurementContext,
    plugin: ProcurementPlugin,
    needsModel: boolean,
  ): Promise<Ready> => {
    if (!ctx.inkCli) return { ok: false, answer: unavailable("ink-cli-missing") };
    const cwd = ctx.project ?? process.cwd();
    if (!(await probe(ctx.inkCli, cwd, plugin))) {
      return { ok: false, answer: unavailable("plugin-missing", plugin) };
    }
    if (needsModel && !ctx.fileAbs) return { ok: false, answer: unavailable("no-model") };
    return { ok: true, cli: ctx.inkCli, cwd, fileAbs: ctx.fileAbs ?? "" };
  };

  /** How often each model's files were found to differ from the revision the engine named. */
  const conflicts = new Map<string, number>();
  /** After such a conflict, nothing read for that revision before it may answer for it again. */
  const checkedLiveModel: typeof withLiveModel = async (run, ctx, ...rest) => {
    const answer = await withLiveModel(run, ctx, ...rest);
    if (ctx.fileAbs && isRecord(answer.body) && answer.body.stalePlan === true)
      rememberBounded(
        conflicts,
        ctx.fileAbs,
        (conflicts.get(ctx.fileAbs) ?? 0) + 1,
        MAX_CACHE_ENTRIES,
      );
    return answer;
  };

  const revisionKey = (ctx: ProcurementContext, bench: BenchSnapshot = readBenchSnapshot(ctx)) =>
    `${conflicts.get(ctx.fileAbs ?? "") ?? 0}\0${ctx.engineInstance ?? "?"}\0${ctx.instanceId ?? ""}\0${ctx.fileAbs}\0${ctx.bundleRevision ?? "?"}\0${ctx.sourceFingerprint ?? ""}\0${bench.identity}`;

  // Loading the catalog models must never delay the list or the order plan. The second
  // request can only enrich the very same cached BOM, never a newer revision or shop profile.
  const trustLookups = new WeakMap<
    BridgeAnswer,
    { token: string; load: () => Promise<BridgeAnswer> }
  >();

  const runBom: ProcurementBridge["bom"] = async (ctx, query, onBundleRetired) => {
    const gate = await ready(ctx, "bom", true);
    if (!gate.ok) return gate.answer;
    // Revisions increase across model switches within one engine. An older /state
    // response can arrive last, so compare revisions, not request arrival order.
    const { engineInstance, bundleRevision } = ctx;
    if (engineInstance != null && bundleRevision !== null) {
      for (const [controller, running] of runningBoms) {
        if (running.engineInstance !== engineInstance || running.bundleRevision === null) continue;
        if (running.bundleRevision > bundleRevision)
          return bridgeFailure(409, "Parts have changed.");
        if (running.bundleRevision < bundleRevision) controller.abort();
      }
    }
    const beforeBench = readBenchSnapshot(ctx);
    const revKey = revisionKey(ctx, beforeBench);
    const key = `bom\0${revKey}\0${query.bench}\0${query.volume}`;
    if (query.trust) {
      const cached = cache.get(key);
      const lookup = cached && trustLookups.get(cached);
      if (!lookup || lookup.token !== query.trust) return bridgeFailure(409, "Parts have changed.");
      return dedupe(`trust\0${lookup.token}`, lookup.load);
    }
    if (beforeBench.cacheable) {
      const cached = cache.get(key);
      if (cached) return cached;
    }
    // A profile's parent directories (including home) can change many times
    // while a big assembly loads. Give the CLI the bytes we keyed this list on.
    const pinned = query.bench ? beforeBench.content : undefined;
    const isolated = !query.bench || beforeBench.benchPath === null || pinned !== undefined;
    const execute = async (): Promise<BridgeAnswer> => {
      const env = modelCliEnv(gate.fileAbs, gate.cli, process.env);
      const controller = new AbortController();
      // The shared process owns the wait. Closing a panel or disconnecting one caller
      // must leave the list available to other callers and to a returning viewer.
      const release =
        engineInstance != null && bundleRevision !== null
          ? onBundleRetired?.(engineInstance, bundleRevision, () => controller.abort())
          : undefined;
      if (controller.signal.aborted) return bridgeFailure(409, "Parts have changed.");
      runningBoms.set(controller, ctx);
      let run: CliRun;
      let directory: string | undefined;
      let benchPath = beforeBench.benchPath;
      try {
        if (pinned && benchPath) {
          try {
            directory = NodeFS.mkdtempSync(
              NodePath.join(NodeFS.realpathSync(NodeOS.tmpdir()), "ink-stock-"),
            );
            // The filename determines the profile ID and whether it is legacy JSON.
            benchPath = NodePath.join(directory, NodePath.basename(benchPath));
            NodeFS.writeFileSync(benchPath, pinned, { mode: 0o600 });
          } catch {
            return bridgeFailure(502, "Could not copy the Shop Profile for this parts list.");
          }
        }
        const args = bomArgs({ fileAbs: gate.fileAbs, benchPath }, query);
        run = await runCli(gate.cli, args, {
          cwd: gate.cwd,
          timeoutMs: PROCUREMENT_TIMEOUTS_MS.partsList,
          env,
          signal: controller.signal,
        });
      } finally {
        if (directory) {
          try {
            await NodeFS.promises.rm(directory, { recursive: true, force: true, maxRetries: 2 });
          } catch {
            process.emitWarning("Could not remove a temporary Ink Shop Profile.");
          }
        }
        release?.();
        runningBoms.delete(controller);
      }
      if (controller.signal.aborted) return bridgeFailure(409, "Parts have changed.");
      const envelope = parseJsonEnvelope(run.stdout);
      if (run.code !== 0 || !envelope || !Array.isArray(envelope.buy_by_vendor)) {
        const why = describeRunFailure("ink bom", run, envelope);
        return bridgeFailure(
          502,
          directory && benchPath ? why.replaceAll(benchPath, () => ctx.benchPath) : why,
        );
      }
      const report = stripEnvelope(envelope);
      if (directory && isRecord(report.bench) && report.bench.profile_path === benchPath) {
        report.bench.profile_path = ctx.benchPath;
      }
      const imports = beforeBench.cacheable
        ? modelPartImports(report, gate.fileAbs, env, gate.cli)
        : [];
      const token = imports.length ? NodeCrypto.randomUUID() : null;
      const body = {
        available: true,
        revision: ctx.bundleRevision,
        scope: PROCUREMENT_SCOPE,
        report,
      };
      const answer: BridgeAnswer = {
        status: 200,
        body: token ? { ...body, trustToken: token } : body,
      };
      if (token) {
        trustLookups.set(answer, {
          token,
          load: async () => {
            const graded = await gradeReport(
              report,
              (paths) =>
                runCli(gate.cli, ["parts", "info", ...paths], {
                  cwd: gate.cwd,
                  timeoutMs: PROCUREMENT_TIMEOUTS_MS.partsInfo,
                  env,
                }),
              imports,
            );
            const result = {
              status: 200,
              body: {
                ...body,
                report: graded.report,
                ...(graded.error ? { trustUnavailable: true } : {}),
              },
            };
            if (cache.get(key) === answer) remember(key, result);
            return result;
          },
        });
      }
      // Only a command reading a mutable path needs a second metadata check.
      if (
        beforeBench.cacheable &&
        (isolated || sameBenchSnapshot(beforeBench, readBenchSnapshot(ctx)))
      ) {
        // A `--skip-volume` report lacks the volume, weight and print estimates a plan prices.
        if (query.volume) rememberBomJson(`${revKey}\0${query.bench}`, JSON.stringify(report));
        remember(key, answer);
      }
      return answer;
    };
    return beforeBench.cacheable
      ? dedupe(isolated ? key : `${key}\0${beforeBench.statToken}`, execute)
      : execute();
  };

  const changedShop = () => stalePlan("The Shop Profile changed while pricing. Refresh the order.");
  const runPlanRequest = async (
    ctx: ProcurementContext,
    req: PlanRequest,
    expectedKey: string,
    account: SupplierAccount | null,
  ): Promise<BridgeAnswer> => {
    const gate = await ready(ctx, "buy", true);
    if (!gate.ok) return gate.answer;
    const beforeBench = readBenchSnapshot(ctx);
    const revKey = revisionKey(ctx, beforeBench);
    if (revKey !== expectedKey) return changedShop();
    const job = {
      ...gate,
      benchPath: beforeBench.benchPath,
      revision: ctx.bundleRevision,
      env: modelCliEnv(gate.fileAbs, gate.cli, process.env),
      bomJson:
        !req.live && beforeBench.cacheable
          ? bomJsonCache.get(`${revKey}\0${req.bench}`)
          : undefined,
    };

    if (!account) {
      const key = `plan\0${revKey}\0${req.bench}`;
      if (beforeBench.cacheable && !req.refresh) {
        const cached = cache.get(key);
        if (cached) return cached;
      }
      const execute = async (): Promise<BridgeAnswer> => {
        const answer = await runBuyPlan(runCli, job, req, PROCUREMENT_TIMEOUTS_MS.offlinePlan);
        if (
          answer.status === 200 &&
          beforeBench.cacheable &&
          sameBenchSnapshot(beforeBench, readBenchSnapshot(ctx))
        ) {
          remember(key, answer);
        }
        return answer;
      };
      return beforeBench.cacheable
        ? dedupe(`${key}\0${beforeBench.statToken}`, execute)
        : execute();
    }

    // Supplier answers belong to the account that asked, so they are never cached or shared.
    return withLiveLock(gate.cwd, () =>
      withSupplierAccess(runCli, account, (run) =>
        req.live
          ? // A cached BOM points at editable files. Rebuild it from the same copy as the CAD.
            checkedLiveModel(
              runCli,
              ctx,
              req.confirmed,
              (fileAbs, env) =>
                runBuyPlan(run, { ...job, fileAbs, env }, req, PROCUREMENT_TIMEOUTS_MS.live),
              "pricing",
            )
          : runBuyPlan(run, job, req, PROCUREMENT_TIMEOUTS_MS.liveCatalog),
      ),
    );
  };

  /** A render whose last request left makes way: a later request starts afresh, never joins it. */
  const awaitThumbnail = (key: string, job: ThumbnailJob, signal?: AbortSignal) => {
    job.waiting += 1;
    signal?.addEventListener(
      "abort",
      () => {
        job.waiting -= 1;
        if (job.waiting > 0) return;
        if (thumbnailInFlight.get(key) === job) thumbnailInFlight.delete(key);
        job.controller.abort();
      },
      { once: true },
    );
    return job.work;
  };

  const partThumbnail: ProcurementBridge["partThumbnail"] = async (ctx, target, signal) => {
    if (signal?.aborted) return null;
    const { inkCli, fileAbs } = ctx;
    if (!inkCli || !fileAbs) return null;
    const trimmed = target.trim();
    if (!isThumbnailTarget(trimmed)) return null;
    // Look up the same part as the list, even when a project shadows an installed catalog.
    const env = modelCliEnv(fileAbs, inkCli, process.env);
    const readIdentity = () => inkSourceIdentity(fileAbs, { inkCli, env, includeAssets: true });
    const identity = sourceIdentity(ctx, readIdentity);
    if (!identity) return null;
    const key = NodeCrypto.createHash("sha256")
      .update(`${PART_THUMB_VERSION}\0${identity}\0${trimmed}`)
      .digest("hex");
    const etag = `"${key}"`;
    const cached = thumbnailCache.get(key);
    if (cached) return { png: cached, etag };
    const failedAt = thumbnailFailures.get(key);
    if (failedAt !== undefined && now() - failedAt < THUMBNAIL_FAILURE_RETRY_MS) return null;
    const pending = thumbnailInFlight.get(key);
    if (pending) return awaitThumbnail(key, pending, signal);

    const controller = new AbortController();
    const abandoned = controller.signal;
    const work = limitThumbnails(async (): Promise<PartThumbnail | null> => {
      // The files can change while this waits or draws; `key` must only ever hold its own version.
      if (abandoned.aborted || readIdentity() !== identity) return null;
      const outPath = NodePath.join(
        NodeOS.tmpdir(),
        `ink-thumb-${NodeCrypto.randomBytes(8).toString("hex")}.png`,
      );
      try {
        const run = await runCli(
          inkCli,
          [
            "render",
            fileAbs,
            "--target",
            trimmed,
            "--view",
            "iso",
            "--out",
            outPath,
            "--size",
            "256",
            "--clean",
            "--compact",
          ],
          {
            cwd: ctx.project ?? NodePath.dirname(fileAbs),
            timeoutMs: PROCUREMENT_TIMEOUTS_MS.partRender,
            env: buildInkBackgroundSubprocessEnv(env),
            signal: abandoned,
          },
        );
        if (readIdentity() !== identity) return null;
        const bytes = run.code === 0 ? NodeFS.readFileSync(outPath) : null;
        if (!bytes || bytes.byteLength === 0) {
          if (!abandoned.aborted)
            rememberBounded(thumbnailFailures, key, now(), MAX_THUMBNAIL_ENTRIES);
          return null;
        }
        const png = await framePartRenderPng(new Uint8Array(bytes));
        thumbnailFailures.delete(key);
        thumbnailCache.set(key, png);
        return { png, etag };
      } catch {
        if (!abandoned.aborted)
          rememberBounded(thumbnailFailures, key, now(), MAX_THUMBNAIL_ENTRIES);
        return null;
      } finally {
        NodeFS.rmSync(outPath, { force: true });
      }
    }).finally(() => {
      if (thumbnailInFlight.get(key) === job) thumbnailInFlight.delete(key);
    });

    const job: ThumbnailJob = { work, controller, waiting: 0 };
    thumbnailInFlight.set(key, job);
    return awaitThumbnail(key, job, signal);
  };

  /** `account` names whose supplier answers the packet holds; null when nobody was asked. */
  const viewed = new Map<
    string,
    { key: string; packet: Record<string, unknown>; account: string | null }
  >();
  const plan: ProcurementBridge["plan"] = async (ctx, request, access) => {
    if (request.liveVendorInvalid) return bridgeFailure(400, "That is not a vendor name.");
    // Older clients ask for store prices as Parts opens. Only an explicit check contacts anyone.
    const liveCatalog = request.liveCatalog && request.refresh;
    const reached = request.live || liveCatalog ? reachSuppliers(access) : null;
    if (reached && "refusal" in reached) return reached.refusal;
    const account = reached?.account ?? null;
    if (liveCatalog && !request.live && request.confirmed) {
      const changed = mismatch(ctx, request.confirmed);
      if (changed) return stalePlan(changed);
    }
    const key = revisionKey(ctx);
    const viewedBase = request.live && request.liveVendor && request.basePlanId;
    const seen = viewedBase ? viewed.get(viewedBase) : undefined;
    const base = seen?.account && seen.account !== account?.id ? undefined : seen;
    // Reading a plan keeps it, so a buyer quoting vendor by vendor never loses the first quote.
    if (viewedBase && base) rememberBounded(viewed, viewedBase, base, MAX_VIEWED_PLANS);
    const req: PlanRequest = {
      ...request,
      liveCatalog,
    };
    const answer = await runPlanRequest(ctx, req, key, account);
    if (answer.status !== 200 || !isRecord(answer.body) || !isRecord(answer.body.packet))
      return answer;
    if (key !== revisionKey(ctx)) return changedShop();
    const packet =
      base && base.key === key && req.liveVendor
        ? keepEarlierLiveQuotes(base.packet, answer.body.packet, req.liveVendor)
        : answer.body.packet;
    const planId = NodeCrypto.randomUUID();
    rememberBounded(
      viewed,
      planId,
      { key, packet, account: account?.id ?? null },
      MAX_VIEWED_PLANS,
    );
    return { ...answer, body: { ...answer.body, packet, planId } };
  };

  return {
    bom: runBom,

    plan,

    partThumbnail,

    exportPacket: async (ctx, { live, confirmed, planId }, access) => {
      if (planId !== undefined) {
        const saved = viewed.get(planId);
        if (!saved || saved.key !== revisionKey(ctx) || !ctx.inkCli || !ctx.fileAbs)
          return stalePlan("This order is no longer current. Refresh the order before saving.");
        const cli = ctx.inkCli;
        const source = ctx.fileAbs;
        const cwd = ctx.project ?? NodePath.dirname(source);
        return checkedLiveModel(runCli, ctx, confirmed, (fileAbs, env) =>
          saveViewedPacket(
            runCli,
            {
              cli,
              fileAbs,
              env,
              cwd,
              source,
              partsListTimeout: PROCUREMENT_TIMEOUTS_MS.partsList,
            },
            saved.packet,
          ),
        );
      }
      const reached = live ? reachSuppliers(access) : null;
      if (reached && "refusal" in reached) return reached.refusal;
      const gate = await ready(ctx, "buy", true);
      if (!gate.ok) return gate.answer;
      const job = { ...gate, benchPath: ctx.benchPath, modelName: ctx.modelName };
      if (!reached) return writeOrderPacket(job, PROCUREMENT_TIMEOUTS_MS.offlinePlan);
      return withLiveLock(gate.cwd, () =>
        withSupplierAccess(runCli, reached.account, (run) =>
          writeOrderPacket(
            job,
            PROCUREMENT_TIMEOUTS_MS.live,
            (work) => checkedLiveModel(runCli, ctx, confirmed, work),
            run,
          ),
        ),
      );
    },
  };
}
