// oxlint-disable effecttsgo/node-builtin-import -- Runs checks on the open model's file.
// oxlint-disable effecttsgo/global-timers -- Bounded settle wait for older engines without `sourceFingerprint`.
import * as NodePath from "node:path";

import {
  bridgeFailure,
  canonicalizePath,
  defaultInkCatalogDirs,
  inkSourceIdentity,
  isDir,
  isRecord,
  parseTrailingJsonEnvelope,
  runInkCli,
  type BridgeAnswer,
  type RunCli,
  type CliRun,
} from "./inkUtil.ts";
import {
  PREVIEWING_ANSWER,
  verifyCommand,
  VERIFY_TIMEOUT_MS,
  type EngineRequest,
  type OverlayContext,
} from "./overlays.ts";

/**
 * Checks the open model’s requirements or sweeps its written motion. It never
 * runs on save or load, only when the user asks. Like Checks overlays, an answer is pinned to the
 * scene it was asked about: an edit, rebuild or engine restart while it runs answers 409, so a stale
 * verdict never attaches to a newer model.
 */

const REQUIRE_TIMEOUT_MS = 120_000;
const SOURCE_CHECK_TIMEOUT_MS = 15_000;
/** `ink require --timeout`: searches stop here and answer `stopped`, well before the kill above. */
const REQUIRE_SEARCH_TIMEOUT_S = 100;
/**
 * Older engines omit `sourceFingerprint` and poll watched files every 100 ms. Waiting past two
 * poll ticks when a reached file was touched right before Run lets the engine notice the edit.
 */
const OLDER_ENGINE_WATCH_SETTLE_MS = 300;
const STALE_ANSWER = "The model changed during the check. Run it again.";

export interface InkRequirementItem {
  readonly name: string;
  /** `yes`, `no`, `unsettled`, `unavailable`, `stopped` or `no answer`. */
  readonly verdict: string;
  /** `proven`, `proven to its accuracy`, `estimated` or `checked`; null when there is no answer. */
  readonly strength: string | null;
  /** How much of each ranged value the verdict covers, e.g. `{ t: "one value" }`. */
  readonly covers: Readonly<Record<string, string>>;
  readonly accuracy: number | null;
  readonly paramSpans: Readonly<Record<string, readonly [number, number]>>;
  readonly headline: string | null;
  /** Failure evidence and claim, or why the check couldn't answer. */
  readonly detail: string | null;
  readonly leftOut: readonly string[];
  /** A point (mm) where a failing claim fails. */
  readonly witness: readonly [number, number, number] | null;
  /** A seek on the open model. Null means the failure requires different inputs. */
  readonly witnessT?: number | null;
  /** Part paths at the witness, flattened from `at_witness`. */
  readonly atWitnessParts: readonly string[];
  readonly depth: number | null;
  /** `file:line` of the `(require ...)`. */
  readonly source: string | null;
}

export interface InkRequirementsReport {
  readonly allYes: boolean | null;
  readonly allProven: boolean | null;
  /** The run hit its time limit, so some answers are `stopped`. */
  readonly stopped: boolean;
  readonly counts: Readonly<Record<string, number>>;
  /** Requirements that hold at the one sampled value of a range, not over all of it. */
  readonly yesAtOneValue: readonly string[];
  /** Numeric coverage for these parameters counts distinct declared settings. */
  readonly caseParameters: readonly string[];
  readonly importedNotRun: number;
  readonly notCheckedHere: readonly string[];
  /** Parameter/case combinations excluded because their values are not allowed. */
  readonly casesNotAllowed: number;
  /** Parameter/case combinations not loaded before the time limit. */
  readonly casesNotLoaded: number;
  /** True when the CLI explicitly answered that the file declares no requirements. */
  readonly nothingRequired: boolean;
  readonly paramSpans: Readonly<Record<string, readonly [number, number]>>;
  readonly tSpan: readonly [number, number] | null;
  readonly requirements: readonly InkRequirementItem[];
}

/** The scene an answer belongs to, so the client can drop it once its model moves on. */
export interface InkRequirementsScene {
  readonly fileAbs: string;
  readonly instanceId: string | null;
  readonly bundleRevision: number | null;
  readonly sourceFingerprint: string | null;
  readonly caseRevision?: number;
  readonly target: string | null;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap((entry) => (text(entry) ? [text(entry)!] : [])) : [];

function span(value: unknown): readonly [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [a, b] = [finite(value[0]), finite(value[1])];
  return a === null || b === null ? null : [a, b];
}

function spans(value: unknown): Record<string, readonly [number, number]> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, raw]) => {
      const parsed = span(raw);
      return parsed ? [[key, parsed] as const] : [];
    }),
  );
}

function point(value: unknown): readonly [number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [x, y, z] = value.map(finite);
  return x == null || y == null || z == null ? null : [x, y, z];
}

function covers(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, raw]) =>
      typeof raw === "string" || finite(raw) !== null ? [[key, String(raw)] as const] : [],
    ),
  );
}

function counts(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, raw]) => {
      const count = finite(raw);
      return count !== null && count >= 0 ? [[key, count] as const] : [];
    }),
  );
}

function parseItem(raw: unknown): InkRequirementItem | null {
  if (!isRecord(raw)) return null;
  const atWitness = Array.isArray(raw.at_witness) ? raw.at_witness.flatMap(strings) : [];
  const notes = strings(raw.notes);
  const detail = text(raw.detail);
  const t = finite(raw.t) ?? (isRecord(raw.params) ? finite(raw.params.t) : null);
  const alternate = raw.witness_on_inputs === false;
  return {
    name: text(raw.name) ?? "requirement",
    verdict: text(raw.verdict) ?? "no answer",
    strength: text(raw.strength),
    covers: covers(raw.covers),
    accuracy: finite(raw.accuracy),
    paramSpans: spans(raw.param_spans),
    headline: text(raw.headline),
    detail: detail
      ? [detail, text(raw.claim)].filter(Boolean).join("\n")
      : (text(raw.why) ?? text(raw.reason) ?? text(raw.claim) ?? (notes.join(" · ") || null)),
    leftOut: strings(raw.left_out),
    witness: alternate ? null : point(raw.witness),
    ...(alternate || (raw.witness_on_inputs === true && t !== null)
      ? { witnessT: alternate ? null : t }
      : {}),
    atWitnessParts: alternate ? [] : [...new Set(atWitness)],
    depth: finite(raw.depth),
    source: text(raw.from),
  };
}

/** `ink require`'s JSON as a report, or null when it is not one. */
export function parseRequirementsReport(json: unknown): InkRequirementsReport | null {
  if (!isRecord(json) || !Array.isArray(json.requirements)) return null;
  const paramSpans = spans(json.param_spans);
  const cases = Array.isArray(json.cases) ? json.cases : [];
  const refused = Array.isArray(json.cases_not_allowed) ? json.cases_not_allowed : [];
  const unloaded = Array.isArray(json.cases_not_loaded) ? json.cases_not_loaded : [];
  const settings = [...cases, ...unloaded, ...refused.filter(isRecord).map((entry) => entry.case)];
  return {
    allYes: typeof json.all_yes === "boolean" ? json.all_yes : null,
    allProven: typeof json.all_proven === "boolean" ? json.all_proven : null,
    stopped: json.stopped === true,
    counts: counts(json.counts),
    yesAtOneValue: strings(json.yes_at_one_value),
    caseParameters: [...new Set(settings.filter(isRecord).flatMap(Object.keys))],
    importedNotRun: Math.max(0, finite(json.imported_not_run) ?? 0),
    notCheckedHere: strings(json.not_checked_here),
    casesNotAllowed: refused.length,
    casesNotLoaded: unloaded.length,
    nothingRequired: text(json.nothing_required) !== null,
    paramSpans,
    tSpan: span(json.t_span) ?? paramSpans.t ?? null,
    requirements: json.requirements.flatMap((item) => {
      const parsed = parseItem(item);
      return parsed ? [parsed] : [];
    }),
  };
}

function parseMotionReport(json: Record<string, unknown> | null, code: number | null) {
  if (
    json?.command !== "poses" ||
    (code !== 0 && code !== 1) ||
    !isRecord(json.sweep) ||
    json.sweep.mode !== "assembly_motion"
  )
    return null;
  const range = span(json.sweep.t_span);
  const poses = finite(json.n_poses);
  const clashes = finite(json.n_clashes);
  const uncertain = finite(json.uncertified_intervals);
  if (
    !range ||
    range[0] >= range[1] ||
    poses === null ||
    poses < 2 ||
    !Number.isSafeInteger(poses) ||
    clashes === null ||
    clashes < 0 ||
    !Number.isSafeInteger(clashes)
  )
    return null;
  // A clash between poses need not involve the closest pair at any sampled pose.
  const samples: unknown[] = Array.isArray(json.samples) ? json.samples : [];
  const hit = samples.find(
    (sample): sample is Record<string, unknown> =>
      isRecord(sample) && (finite(sample.n_clashes) ?? 0) > 0,
  );
  const certified =
    samples.length === poses &&
    samples.every(
      (sample, i) =>
        isRecord(sample) &&
        sample.pose_index === i &&
        sample.n_clashes === 0 &&
        (i === 0 || sample.between_pose_certified === true),
    ) &&
    code === 0 &&
    json.passed === true &&
    json.status === "certified" &&
    uncertain === 0 &&
    poses === json.sweep.steps &&
    Array.isArray(json.problems) &&
    json.problems.length === 0;
  const pair = strings(hit?.worst_pair);
  return {
    status:
      hit || clashes > 0 || json.status === "clash"
        ? "clash"
        : certified
          ? "certified"
          : json.status === "sampled" || json.status === "failed" || json.status === "uncertified"
            ? json.status
            : "unverified",
    span: range,
    poses,
    clashes,
    pair: pair.length === 2 ? pair : null,
    time: finite(hit?.param),
  };
}

function envelopeErrorMessage(envelope: Record<string, unknown> | null): string | null {
  if (!envelope) return null;
  const error = envelope.error;
  const primary =
    text(error) ??
    (isRecord(error) ? text(error.message) : null) ??
    text(envelope.reason) ??
    text(envelope.message);
  if (!primary) return null;
  const hint = isRecord(error) ? text(error.hint) : null;
  if (!hint || primary.includes(hint)) return primary;
  return `${/[.!?)]$/.test(primary) ? primary : `${primary}.`} ${hint}`;
}

function cleanCliFailure(stdout: string, stderr: string, code: number | null): string {
  const fromEnvelope =
    envelopeErrorMessage(parseTrailingJsonEnvelope(stdout)) ??
    envelopeErrorMessage(parseTrailingJsonEnvelope(stderr));
  if (fromEnvelope) return fromEnvelope;
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.slice(-2).join(" ").trim() || `Ink exited with code ${code ?? "unknown"}.`;
}

/** Everything that must still hold after the run for its answer to belong to the open scene. */
function sceneIdentity(ctx: OverlayContext): string {
  return JSON.stringify([
    ctx.engineInstance ?? null,
    ctx.instanceId ?? null,
    ctx.fileAbs ?? null,
    ctx.target ?? null,
    ctx.timeSpan ?? null,
    ctx.bundleRevision ?? null,
    ctx.sourceFingerprint ?? null,
    ctx.caseRevision,
    ctx.buildState ?? null,
    ctx.buildError ?? null,
    ctx.previewing ?? null,
  ]);
}

export function isEngineBuildHealthy(ctx: OverlayContext): boolean {
  if (ctx.loading) return false;
  // When `/state` reports `build.state`, only an `ok` build matches a drawable scene; a
  // failed, building, or empty rebuild keeps the previous `bundleRevision` while disk moved on.
  return ctx.buildState == null || ctx.buildState === "ok";
}

// The viewport prepends the nearest catalog root, even for models with no part imports.
// The kernel includes that root in how it names sources when computing their fingerprint.
export function modelCliEnv(file: string, inkCli: string, env: NodeJS.ProcessEnv) {
  let dir = NodePath.dirname(canonicalizePath(file));
  while (!isDir(NodePath.join(dir, "parts"))) {
    const parent = NodePath.dirname(dir);
    if (parent === dir) return env;
    dir = parent;
  }
  const configured = env.INK_PATH?.split(NodePath.delimiter).filter(Boolean);
  if (dir.includes(NodePath.delimiter) || configured?.[0] === dir) return env;
  // Setting INK_PATH disables the kernel's normal fallback, so retain it after the local root.
  const roots = configured?.length ? configured : defaultInkCatalogDirs(env, inkCli);
  return { ...env, INK_PATH: [dir, ...roots].join(NodePath.delimiter) };
}

/** Ask the same kernel that builds the scene to resolve imports and hash their contents. */
export async function checkModelSources(
  runCli: RunCli,
  inkCli: string,
  fileAbs: string,
  cliOptions: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal },
): Promise<
  | { readonly ok: true; readonly sources: string | null; readonly hasCases: boolean }
  | { readonly ok: false; readonly reason: string }
> {
  const check = await runCli(inkCli, ["check", "--load", "--compact", "--", fileAbs], {
    ...cliOptions,
    timeoutMs: SOURCE_CHECK_TIMEOUT_MS,
  });
  if (check.timedOut)
    return { ok: false, reason: "Ink source verification timed out after 15 seconds." };
  const checkEnvelope = parseTrailingJsonEnvelope(check.stdout);
  if (check.code !== 0 || checkEnvelope?.ok !== true)
    return {
      ok: false,
      reason:
        check.code === 0
          ? "Ink returned an invalid source verification result."
          : `Ink could not load the model (exit ${check.code ?? "unknown"}). Check imports and model errors.`,
    };
  return {
    ok: true,
    sources: text(checkEnvelope.sources),
    hasCases: checkEnvelope.has_cases === true,
  };
}

type CheckKind = "require" | "motion";

export interface RequirementsBridge {
  /** `current` re-reads `/state` once the run ends, to prove the scene did not move meanwhile. */
  readonly run: (
    ctx: OverlayContext,
    current: () => Promise<OverlayContext>,
    kind?: CheckKind,
    engineRequest?: EngineRequest,
  ) => Promise<BridgeAnswer>;
}

export interface RequirementsBridgeOptions {
  readonly runCli?: RunCli;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
}

export function makeRequirementsBridge(
  options: RequirementsBridgeOptions = {},
): RequirementsBridge {
  const runCli = options.runCli ?? runInkCli;
  const now = options.now ?? Date.now;
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const inFlight = new Map<string, Promise<BridgeAnswer>>();

  const runNow = async (
    ctx: OverlayContext & { readonly fileAbs: string; readonly inkCli: string },
    current: () => Promise<OverlayContext>,
    kind: CheckKind,
    engineRequest: EngineRequest | undefined,
  ): Promise<BridgeAnswer> => {
    if (!isEngineBuildHealthy(ctx)) return bridgeFailure(409, STALE_ANSWER);
    // A check runs the file's own values: it would describe another shape than the preview.
    if (ctx.previewing) return bridgeFailure(409, PREVIEWING_ANSWER);
    const startedAtMs = now();
    const effectiveEnv = modelCliEnv(ctx.fileAbs, ctx.inkCli, options.env ?? process.env);
    if (ctx.sourceIdentity != null && inkSourceIdentity(ctx.fileAbs) !== ctx.sourceIdentity) {
      return bridgeFailure(409, STALE_ANSWER);
    }
    const sourceOptions = { env: effectiveEnv, includeAssets: true };
    const beforeSource = inkSourceIdentity(ctx.fileAbs, sourceOptions);
    const cwd = ctx.project ?? NodePath.dirname(ctx.fileAbs);
    const cliOptions = {
      cwd,
      env: effectiveEnv,
    };

    const readDiskSources = () => checkModelSources(runCli, ctx.inkCli, ctx.fileAbs, cliOptions);
    const preCheck = await readDiskSources();
    const beforeDiskSources = preCheck.ok ? preCheck.sources : null;
    if (ctx.sourceFingerprint && ctx.sourceFingerprint !== beforeDiskSources) {
      return bridgeFailure(409, STALE_ANSWER);
    }
    const unchanged = async () => {
      if (inkSourceIdentity(ctx.fileAbs, sourceOptions) !== beforeSource) return false;
      if (beforeDiskSources === null) return true;
      const check = await readDiskSources();
      return check.ok && check.sources === beforeDiskSources;
    };

    const motion = kind === "motion";
    const verifier = motion ? verifyCommand(ctx, effectiveEnv) : null;
    // A case can read additional files. Ask the engine to run it on the
    // open scene so those inputs stay watched after the report arrives.
    const { instanceId, bundleRevision, caseRevision } = ctx;
    const watchCases = !motion && preCheck.ok && preCheck.hasCases && caseRevision != null;
    let run: CliRun;
    if (watchCases && engineRequest) {
      const answer = await engineRequest({
        method: "POST",
        subpath: "/checks/require",
        body: JSON.stringify({ instanceId, bundleRevision, caseRevision }),
      });
      const stdout = new TextDecoder().decode(answer.body);
      if (answer.status === 409) return bridgeFailure(409, STALE_ANSWER);
      if (answer.status !== 200)
        return bridgeFailure(answer.status, cleanCliFailure(stdout, "", null));
      run = { stdout, stderr: "", code: null, timedOut: false };
    } else if (verifier && ctx.timeSpan) {
      run = await runCli(
        verifier.cli,
        [
          ...verifier.prefix,
          "poses",
          ctx.fileAbs,
          ...(ctx.target ? ["--target", ctx.target] : []),
          "--t-span",
          ctx.timeSpan.join(":"),
          "--json",
        ],
        { ...cliOptions, timeoutMs: VERIFY_TIMEOUT_MS },
      );
    } else {
      run = await runCli(
        ctx.inkCli,
        ["require", "--timeout", String(REQUIRE_SEARCH_TIMEOUT_S), "--", ctx.fileAbs],
        { ...cliOptions, timeoutMs: REQUIRE_TIMEOUT_MS },
      );
    }
    if (run.timedOut)
      return bridgeFailure(
        504,
        motion ? "Motion check timed out." : "Requirements took too long to answer.",
      );
    if (!(await unchanged())) return bridgeFailure(409, STALE_ANSWER);
    if (!ctx.sourceFingerprint) {
      // Without engine `sourceFingerprint`, ensure at least two 100 ms watcher ticks have elapsed
      // since Run began so any pre-run edit (even via non-standard imports or data files) shows up
      // in `after` as a loading state, failed build, or bumped `bundleRevision`.
      const remainingSettleMs = OLDER_ENGINE_WATCH_SETTLE_MS - Math.max(0, now() - startedAtMs);
      if (remainingSettleMs > 0) {
        await wait(remainingSettleMs);
        if (!(await unchanged())) return bridgeFailure(409, STALE_ANSWER);
      }
    }
    const after = await current();
    if (!isEngineBuildHealthy(after) || sceneIdentity(after) !== sceneIdentity(ctx)) {
      return bridgeFailure(409, STALE_ANSWER);
    }

    const envelope = parseTrailingJsonEnvelope(run.stdout);
    if (
      !motion &&
      !(watchCases && engineRequest) &&
      isRecord(envelope) &&
      envelope.case_sources != null
    ) {
      return bridgeFailure(501, "Update the engine to track files used by other cases.");
    }
    // A mid-run edit and undo can pass both disk checks.
    if (
      beforeDiskSources !== null &&
      isRecord(envelope) &&
      envelope.sources != null &&
      envelope.sources !== beforeDiskSources
    ) {
      return bridgeFailure(409, STALE_ANSWER);
    }
    const report = motion
      ? parseMotionReport(envelope, run.code)
      : parseRequirementsReport(envelope);
    if (!report) {
      return bridgeFailure(422, cleanCliFailure(run.stdout, run.stderr, run.code));
    }
    if (
      "span" in report &&
      (report.span[0] !== ctx.timeSpan?.[0] || report.span[1] !== ctx.timeSpan[1])
    )
      return bridgeFailure(409, STALE_ANSWER);
    const scene: InkRequirementsScene = {
      fileAbs: ctx.fileAbs,
      instanceId: ctx.instanceId ?? null,
      bundleRevision: ctx.bundleRevision ?? null,
      sourceFingerprint: ctx.sourceFingerprint ?? null,
      ...(ctx.caseRevision != null ? { caseRevision: ctx.caseRevision } : {}),
      target: ctx.target ?? null,
    };
    return { status: 200, body: { report, scene } };
  };

  return {
    run: (ctx, current, kind = "require", engineRequest) => {
      const { fileAbs, inkCli } = ctx;
      if (!fileAbs) return Promise.resolve(bridgeFailure(404, "Open a model to run checks."));
      if (!inkCli) return Promise.resolve(bridgeFailure(501, "Install ink to run checks."));
      if (kind === "motion" && !ctx.timeSpan)
        return Promise.resolve(bridgeFailure(409, STALE_ANSWER));
      const key = `${kind}\0${sceneIdentity(ctx)}\0${ctx.sourceIdentity ?? ""}`;
      const pending = inFlight.get(key);
      if (pending) return pending;
      const promise = runNow({ ...ctx, fileAbs, inkCli }, current, kind, engineRequest).finally(
        () => inFlight.delete(key),
      );
      inFlight.set(key, promise);
      return promise;
    },
  };
}
