// oxlint-disable effecttsgo/node-builtin-import -- Runs ink-verify into a temp dir.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { InkProxyRequest, InkProxyResult } from "./InkEngineService.ts";
import {
  bridgeFailure,
  formatInkError,
  inkSourceIdentity,
  isRecord,
  parseJsonEnvelope,
  rememberBounded,
  runInkCli,
  type BridgeAnswer,
  type RunCli,
} from "./inkUtil.ts";
import type { ProcurementContext } from "./procurement.ts";

/**
 * Bridge to the engine's `SimOverlay` registry: the loaded model's studies, a Checks overlay from
 * `ink-verify`, and solved studies. Answers are cached per engine process, file, revision and
 * source fingerprint: a restarted engine (revisions start over) or a same-file edit never reuses one.
 */

export const VERIFY_TIMEOUT_MS = 180_000;
const MAX_CACHE_ENTRIES = 16;
const VALID_STUDY = /^[^\s()";]{1,128}$/;
const STALE_REPORT = "The model changed while checks ran. Run them again.";
/** Why a check waits: it would describe the file's own values, not the preview on screen. */
export const PREVIEWING_ANSWER =
  "Checks describe the file's own values. Reset or apply the previewed values to check them.";

export type OverlayContext = Pick<
  ProcurementContext,
  "inkCli" | "project" | "fileAbs" | "bundleRevision" | "engineInstance"
> & {
  /** Overlays the engine holds now (from `/state`); a cached answer the engine lost is redone. */
  readonly overlayIds?: readonly string[];
  /** The engine's own `instanceId` from `/state`; older engines omit it. */
  readonly instanceId?: string | null;
  /** The shown scene's source hash from `/state`; null while building or on older engines. */
  readonly sourceFingerprint?: string | null;
  readonly caseRevision?: number | null;
  /** The resolved target shown by the engine from `/state`; null for default/whole-file or older engines. */
  readonly target?: string | null;
  readonly timeSpan?: readonly [number, number] | null;
  /** Disk source identity captured when `/state` was read, catching edits before `ink-verify` starts. */
  readonly sourceIdentity?: string | null;
  /** True while the engine is loading or rebuilding a scene. */
  readonly loading?: boolean;
  /** The engine's build status (`ok`, `building`, `failed`, `empty`), when reported by `/state`. */
  readonly buildState?: string | null;
  /** The build error string when `buildState === "failed"`. */
  readonly buildError?: string | null;
  /** The loaded document's studies and flows (own file, then imports) from `/state`. */
  readonly studies?: readonly EngineStudyEntry[];
  /**
   * The values the viewer previews on the scene, asked or drawn, as `/state` reports them (empty:
   * the file's own). A check of the file says nothing of a preview, so none runs or lands meanwhile.
   */
  readonly previewing?: string | null;
};

export type EngineRequest = (request: InkProxyRequest) => Promise<InkProxyResult>;

export type StudyKind = "thermal" | "stress" | "flow" | "sim";

export interface EngineStudyEntry {
  readonly name: string;
  readonly kind: StudyKind;
}

export type FlowField = "velocity" | "pressure";

export type OverlayColormap = "viridis" | "inferno" | "coolwarm" | "turbo";

export interface SolveRequest {
  readonly study?: string;
  readonly flow?: string;
  readonly field?: FlowField;
  readonly colormap?: OverlayColormap;
}

export interface StudyDescriptor {
  readonly name: string;
  readonly kind: StudyKind;
  readonly label: string;
}

const KIND_LABELS: Record<StudyKind, string | null> = {
  thermal: "Thermal",
  stress: "Stress",
  flow: "Flow",
  sim: null,
};

const VALID_FLOW_FIELDS = new Set<FlowField>(["velocity", "pressure"]);
const VALID_COLORMAPS = new Set<OverlayColormap>(["viridis", "inferno", "coolwarm", "turbo"]);

function humanizeName(name: string): string {
  const spaced = name.replace(/[-_]+/g, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : name;
}

const isStudyKind = (value: unknown): value is StudyKind =>
  typeof value === "string" && Object.hasOwn(KIND_LABELS, value);

/**
 * Switcher entries for the engine's studies, in its order: one per `(study|flow, name)`, labelled
 * by kind, with the name added when several share a kind. Colliding humanized names fall back to
 * the raw name so distinct entries never share a label.
 */
export function formatStudyDescriptors(studies: readonly EngineStudyEntry[]): StudyDescriptor[] {
  const seen = new Set<string>();
  const unique = studies.filter(({ name, kind }) => {
    if (!VALID_STUDY.test(name) || !isStudyKind(kind)) return false;
    const key = `${kind === "flow" ? "flow" : "study"}:${name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const kindCounts = new Map<StudyKind, number>();
  for (const study of unique) kindCounts.set(study.kind, (kindCounts.get(study.kind) ?? 0) + 1);
  const draft = unique.map(({ name, kind }) => {
    const kindLabel = KIND_LABELS[kind];
    const multi = (kindCounts.get(kind) ?? 0) > 1;
    const label = !kindLabel
      ? humanizeName(name)
      : multi
        ? `${kindLabel} · ${humanizeName(name)}`
        : kindLabel;
    return { name, kind, kindLabel, multi, label };
  });
  const labelCounts = new Map<string, number>();
  for (const entry of draft) {
    labelCounts.set(entry.label, (labelCounts.get(entry.label) ?? 0) + 1);
  }
  return draft.map(({ name, kind, kindLabel, label }) => {
    if ((labelCounts.get(label) ?? 0) <= 1) return { name, kind, label };
    const disambiguated = !kindLabel ? name : `${kindLabel} · ${name}`;
    return { name, kind, label: disambiguated };
  });
}

/** The overlays and scene identity the engine's `/state` JSON reports. */
export function readOverlayScene(
  stateJson: string,
): Required<
  Pick<
    OverlayContext,
    | "overlayIds"
    | "instanceId"
    | "sourceFingerprint"
    | "caseRevision"
    | "target"
    | "timeSpan"
    | "loading"
    | "buildState"
    | "buildError"
    | "studies"
    | "previewing"
  >
> {
  const state = parseJsonEnvelope(stateJson);
  const range = state?.timeSpan;
  const overlays = state?.overlays;
  const studies = state?.studies;
  const build = isRecord(state?.build) ? state.build : null;
  const params = isRecord(state?.params) ? state.params : {};
  const previews =
    state?.showsFile === false ||
    Object.keys(params).length > 0 ||
    isRecord(state?.sweep) ||
    isRecord(state?.shownSweep);
  return {
    previewing: previews
      ? JSON.stringify([params, state?.sweep ?? null, state?.shownSweep ?? null])
      : null,
    overlayIds: Array.isArray(overlays)
      ? overlays.flatMap((entry: unknown) =>
          isRecord(entry) && typeof entry.id === "string" ? [entry.id] : [],
        )
      : [],
    instanceId: typeof state?.instanceId === "string" ? state.instanceId : null,
    caseRevision: typeof state?.caseRevision === "number" ? state.caseRevision : null,
    sourceFingerprint:
      typeof state?.sourceFingerprint === "string" ? state.sourceFingerprint : null,
    target: typeof state?.target === "string" && state.target.trim() ? state.target.trim() : null,
    timeSpan:
      Array.isArray(range) &&
      range.length === 2 &&
      range.every(Number.isFinite) &&
      range[1] > range[0]
        ? [range[0], range[1]]
        : null,
    loading: build?.state === "building",
    buildState: typeof build?.state === "string" ? build.state : null,
    buildError:
      build?.state === "failed" && typeof build.message === "string" ? build.message : null,
    // Older engines omit `studies`; they list none rather than falling back to scanning source.
    studies: Array.isArray(studies)
      ? studies.flatMap((entry: unknown) =>
          isRecord(entry) &&
          typeof entry.name === "string" &&
          VALID_STUDY.test(entry.name) &&
          isStudyKind(entry.kind)
            ? [{ name: entry.name, kind: entry.kind }]
            : [],
        )
      : [],
  };
}

/** Decoded path segments after `prefix` (e.g. `<id>` or `<id>/focus/<witness>`), or null. */
export function overlayPathSegments(url: string, prefix: string): string[] | null {
  const path = url.split("?", 1)[0] ?? "";
  const at = path.indexOf(prefix);
  if (at === -1) return null;
  const rest = path.slice(at + prefix.length);
  if (!rest) return null;
  try {
    const segments = rest.split("/").map((segment) => decodeURIComponent(segment));
    return segments.every((segment) => segment.length > 0) ? segments : null;
  } catch {
    return null;
  }
}

/** An optional string field: `undefined` when absent or blank, `null` when invalid. */
function optionalField<T extends string>(
  value: unknown,
  accept: (raw: string) => T | null,
): T | null | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return typeof value === "string" ? accept(value) : null;
}

const validName = (raw: string) => (VALID_STUDY.test(raw) ? raw : null);
const normalizedIn =
  <T extends string>(allowed: ReadonlySet<T>) =>
  (raw: string): T | null => {
    const normalized = raw.trim().toLowerCase() as T;
    return allowed.has(normalized) ? normalized : null;
  };

/** Validated solve request (`study`, `flow`, `field`, `colormap`), or null if invalid. */
export function parseSolveRequest(body: unknown): SolveRequest | null {
  if (body === null || body === undefined) return {};
  if (!isRecord(body)) return null;
  const fields = {
    study: optionalField(body.study, validName),
    flow: optionalField(body.flow, validName),
    field: optionalField(body.field, normalizedIn(VALID_FLOW_FIELDS)),
    colormap: optionalField(body.colormap, normalizedIn(VALID_COLORMAPS)),
  };
  const values = Object.entries(fields);
  if (values.some(([, value]) => value === null)) return null;
  return Object.fromEntries(values.filter(([, value]) => value !== undefined)) as SolveRequest;
}

/** The engine keeps the overlay title across reconnects, but drops the CLI's pair decisions. */
function clearanceTitle(check: Record<string, unknown> | null): string | null {
  if (check?.command !== "check" || typeof check.passed !== "boolean") return null;
  const allowed = Array.isArray(check.pairs)
    ? check.pairs.filter(
        (pair) =>
          isRecord(pair) && pair.passed === true && pair.decided_by === "auto_fastener_contact",
      ).length
    : 0;
  const { n_undecided: undecided, n_fasteners_skipped: skipped } = check;
  const parts = [check.passed ? "Clearance check passed" : "Clearance not verified"];
  if (typeof undecided === "number" && undecided > 0) {
    parts.push(`${undecided} undecided ${undecided === 1 ? "pair" : "pairs"}`);
  }
  if (allowed > 0) {
    parts.push(
      `${allowed} fastener ${allowed === 1 ? "contact" : "contacts"} allowed automatically`,
    );
  }
  if (typeof skipped === "number" && skipped > 0) {
    parts.push(`${skipped} ${skipped === 1 ? "fastener" : "fasteners"} skipped`);
  }
  return parts.join(" · ");
}

interface CachedOverlay {
  readonly summary: Record<string, unknown> & { readonly id: string };
  /** The `SimOverlay` JSON a Checks run wrote, so a lost overlay re-registers without re-running. */
  readonly json?: string;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const decodeJson = (bytes: Uint8Array): unknown => parseJson(new TextDecoder().decode(bytes));

function asSummary(value: unknown): CachedOverlay["summary"] | null {
  return isRecord(value) && typeof value.id === "string"
    ? (value as CachedOverlay["summary"])
    : null;
}

/** An engine reply that is not a summary, passed through as `{ error }` with its status. */
function engineFailure(result: InkProxyResult, label: string): BridgeAnswer {
  const parsed = decodeJson(result.body);
  const error =
    isRecord(parsed) && typeof parsed.error === "string"
      ? parsed.error
      : `${label} failed (${result.status}).`;
  return bridgeFailure(result.status >= 400 ? result.status : 502, error);
}

const remember = <V>(map: Map<string, V>, key: string, value: V) =>
  rememberBounded(map, key, value, MAX_CACHE_ENTRIES);

export interface AsyncOverlayJobHooks {
  readonly emitEvent: (event: Record<string, unknown>) => void;
  readonly trackJob?: () => () => void;
}

export interface OverlayBridge {
  readonly available: (ctx: OverlayContext) => Promise<BridgeAnswer>;
  /**
   * Starts verification asynchronously (returning `202 { jobId }` immediately) unless already
   * cached in the engine (returns `200 { overlay }`). Progress and completion are emitted as
   * `overlay_progress` / `overlay_ready` / `overlay_failed` SSE events. Jobs for the same scene
   * share one `ink verify` run, which stops only when every one of them is cancelled.
   */
  readonly startVerify: (
    ctx: OverlayContext,
    engine: EngineRequest,
    hooks: AsyncOverlayJobHooks,
  ) => Promise<BridgeAnswer>;
  readonly runSolve: (
    ctx: OverlayContext,
    engine: EngineRequest,
    request?: string | SolveRequest,
  ) => Promise<BridgeAnswer>;
  /** Cancels either an active server-side verify job or an engine solve job by ID. */
  readonly cancelJob: (jobId: string, engine: EngineRequest) => Promise<BridgeAnswer>;
}

/** One run shared by every request for the same key while it is in flight. */
interface SharedRun {
  readonly answer: Promise<BridgeAnswer>;
  readonly abort: AbortController;
  subscribers: number;
}

export interface OverlayBridgeOptions {
  readonly runCli?: RunCli;
  readonly env?: NodeJS.ProcessEnv;
  readonly tmpDir?: () => string;
}

export function verifyCommand(ctx: OverlayContext, env: NodeJS.ProcessEnv) {
  const direct = env.INK_VERIFY_BIN?.trim();
  if (direct) return { cli: direct, prefix: [] as string[] };
  return ctx.inkCli ? { cli: ctx.inkCli, prefix: ["verify"] } : null;
}

export function makeOverlayBridge(options: OverlayBridgeOptions = {}): OverlayBridge {
  const runCli = options.runCli ?? runInkCli;
  const env = options.env ?? process.env;
  const tmpDir = options.tmpDir ?? (() => NodeOS.tmpdir());
  const overlayCache = new Map<string, CachedOverlay>();
  const inFlight = new Map<string, SharedRun>();
  const activeVerifyJobs = new Map<string, { readonly cancel: () => void }>();

  const revisionKey = (ctx: OverlayContext & { readonly fileAbs: string }) =>
    [
      ctx.engineInstance ?? "",
      ctx.instanceId ?? "",
      ctx.fileAbs,
      ctx.target ?? "",
      ctx.bundleRevision ?? "",
      ctx.sourceFingerprint ?? "",
      ctx.previewing ?? "",
    ].join("\0");

  const engineHolds = (ctx: OverlayContext, id: string) =>
    ctx.overlayIds === undefined || ctx.overlayIds.includes(id);

  /**
   * Joins the run in flight for `key`, or starts one. `leave` withdraws this subscriber; the last
   * one to leave aborts the run, and a later request starts afresh rather than joining it.
   */
  const once = (key: string, run: (signal: AbortSignal) => Promise<BridgeAnswer>) => {
    let shared = inFlight.get(key);
    if (!shared) {
      const abort = new AbortController();
      const entry: SharedRun = {
        answer: run(abort.signal).finally(() => {
          if (inFlight.get(key) === entry) inFlight.delete(key);
        }),
        abort,
        subscribers: 0,
      };
      inFlight.set(key, entry);
      shared = entry;
    }
    const joined = shared;
    joined.subscribers += 1;
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      joined.subscribers -= 1;
      if (joined.subscribers > 0) return;
      joined.abort.abort();
      if (inFlight.get(key) === joined) inFlight.delete(key);
    };
    return { answer: joined.answer, leave };
  };

  /**
   * Registers a Checks report for the scene `ctx` saw. The guards let the engine refuse it (409)
   * once that scene is gone, so a report never lands on a newer model or a restarted engine.
   */
  const register = async (
    ctx: OverlayContext,
    engine: EngineRequest,
    json: string,
    title?: string | null,
  ): Promise<BridgeAnswer & { readonly cached?: CachedOverlay }> => {
    if (
      ctx.sourceIdentity != null &&
      ctx.fileAbs &&
      inkSourceIdentity(ctx.fileAbs, { env }) !== ctx.sourceIdentity
    ) {
      return bridgeFailure(409, STALE_REPORT);
    }
    const report = parseJson(json);
    let reportJson = json;
    if (title && isRecord(report) && report.id === "verify:report") {
      report.title = title;
      reportJson = JSON.stringify(report);
    }
    const guards = {
      ...(ctx.instanceId ? { instanceId: ctx.instanceId } : {}),
      ...(typeof ctx.bundleRevision === "number" ? { bundleRevision: ctx.bundleRevision } : {}),
      ...(ctx.sourceFingerprint ? { sourceFingerprint: ctx.sourceFingerprint } : {}),
      ...(ctx.target ? { target: ctx.target } : {}),
    };
    const body =
      isRecord(report) && Object.keys(guards).length > 0
        ? JSON.stringify({ ...report, ...guards })
        : reportJson;
    const result = await engine({
      method: "POST",
      subpath: "/overlay",
      body,
      contentType: "application/json",
    });
    if (result.status === 409) return bridgeFailure(409, STALE_REPORT);
    const summary = result.status === 200 ? asSummary(decodeJson(result.body)) : null;
    if (!summary) return engineFailure(result, "Registering the Checks overlay");
    return { status: 200, body: { overlay: summary }, cached: { summary, json: reportJson } };
  };

  const verifyNow = async (
    ctx: OverlayContext & { readonly fileAbs: string },
    engine: EngineRequest,
    signal?: AbortSignal,
  ): Promise<BridgeAnswer & { readonly cached?: CachedOverlay }> => {
    const command = verifyCommand(ctx, env);
    if (!command) return bridgeFailure(501, "Install the Ink Verify plugin to see checks in 3D.");
    const dir = await NodeFS.promises.mkdtemp(NodePath.join(tmpDir(), "ink-verify-"));
    const reportPath = NodePath.join(dir, "report.json");
    try {
      signal?.throwIfAborted();
      const beforeSource = inkSourceIdentity(ctx.fileAbs, { env });
      if (ctx.sourceIdentity != null && beforeSource !== ctx.sourceIdentity) {
        return bridgeFailure(409, STALE_REPORT);
      }
      const run = await runCli(
        command.cli,
        [
          ...command.prefix,
          "report",
          "check",
          ctx.fileAbs,
          ...(ctx.target ? ["--target", ctx.target] : []),
          "--report",
          reportPath,
          "--json",
        ],
        {
          cwd: ctx.project ?? NodePath.dirname(ctx.fileAbs),
          timeoutMs: VERIFY_TIMEOUT_MS,
          ...(signal ? { signal } : {}),
        },
      );
      if (run.timedOut) return bridgeFailure(504, "Ink Verify timed out.");
      // If disk sources changed while `ink-verify` ran, refuse to stamp the engine's prior identity.
      if (beforeSource !== null && inkSourceIdentity(ctx.fileAbs, { env }) !== beforeSource) {
        return bridgeFailure(409, STALE_REPORT);
      }
      const stdoutEnvelope = parseJsonEnvelope(run.stdout);
      const cliFingerprint =
        typeof stdoutEnvelope?.source_fingerprint === "string"
          ? stdoutEnvelope.source_fingerprint
          : typeof stdoutEnvelope?.sourceFingerprint === "string"
            ? stdoutEnvelope.sourceFingerprint
            : null;
      if (ctx.sourceFingerprint && cliFingerprint && cliFingerprint !== ctx.sourceFingerprint) {
        return bridgeFailure(409, STALE_REPORT);
      }
      // Both a pass and an unsuccessful clearance check can produce a valid overlay.
      const report =
        run.code === 0 || run.code === 1
          ? await NodeFS.promises.readFile(reportPath, "utf8").catch(() => null)
          : null;
      if (report === null) {
        const message =
          (typeof stdoutEnvelope?.error === "string" ? stdoutEnvelope.error : null) ??
          (run.stderr.trim().split("\n").slice(-2).join(" ").trim() ||
            `ink-verify exited with code ${run.code ?? "unknown"}.`);
        // Older plugins: "--report path '…' must end with .html, .htm, or .svg".
        const accepted = /must end with (.+)$/.exec(message)?.[1];
        if (accepted !== undefined && !accepted.includes(".json")) {
          return bridgeFailure(
            501,
            "This Ink Verify cannot export 3D checks yet. Update the plugin.",
          );
        }
        return bridgeFailure(422, message);
      }
      // The child may already have exited when cancellation arrives during the report read.
      signal?.throwIfAborted();
      return await register(ctx, engine, report, clearanceTitle(stdoutEnvelope));
    } finally {
      await NodeFS.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  /** The scene's cache key and a cached report the engine still holds, if any. */
  const lookup = (ctx: OverlayContext & { readonly fileAbs: string }) => {
    const key = `verify\0${revisionKey(ctx)}`;
    const cached = overlayCache.get(key);
    const hit = cached && engineHolds(ctx, cached.summary.id) ? cached.summary : null;
    return { key, cached, hit };
  };

  /** Re-registers a cached report or runs `ink verify`, then updates the cache from the answer. */
  const produce = async (
    ctx: OverlayContext & { readonly fileAbs: string },
    engine: EngineRequest,
    key: string,
    cached: CachedOverlay | undefined,
    signal?: AbortSignal,
  ): Promise<BridgeAnswer> => {
    const answer = cached?.json
      ? await register(ctx, engine, cached.json)
      : await verifyNow(ctx, engine, signal);
    if (answer.cached && !signal?.aborted) remember(overlayCache, key, answer.cached);
    else if (answer.status === 409) overlayCache.delete(key);
    return { status: answer.status, body: answer.body };
  };

  return {
    available: async (ctx) => ({
      status: 200,
      body: { studies: ctx.fileAbs ? formatStudyDescriptors(ctx.studies ?? []) : [] },
    }),

    startVerify: async (ctx, engine, hooks) => {
      const fileAbs = ctx.fileAbs;
      if (!fileAbs) return bridgeFailure(404, "Open a model to run checks.");
      if (ctx.previewing) return bridgeFailure(409, PREVIEWING_ANSWER);
      const scene = { ...ctx, fileAbs };
      const { key, cached, hit } = lookup(scene);
      if (hit) return { status: 200, body: { overlay: hit } };
      if (!cached?.json && !verifyCommand(ctx, env)) {
        return bridgeFailure(501, "Install the Ink Verify plugin to see checks in 3D.");
      }

      const jobId = `verify-${NodeCrypto.randomUUID().replace(/-/g, "")}`;
      const run = once(key, (signal) => produce(scene, engine, key, cached, signal));
      const releaseJob = hooks.trackJob?.();
      let cancelled = false;
      activeVerifyJobs.set(jobId, {
        cancel: () => {
          if (cancelled) return;
          cancelled = true;
          activeVerifyJobs.delete(jobId);
          // The last job to leave stops `ink verify` now rather than at its timeout.
          run.leave();
          hooks.emitEvent({
            type: "overlay_failed",
            jobId,
            error: "Verification cancelled.",
            cancelled: true,
          });
        },
      });

      hooks.emitEvent({
        type: "overlay_progress",
        jobId,
        stage: "verifying",
        message: "Running Ink Verify…",
      });

      void run.answer
        .then(
          (answer) => {
            if (cancelled) return;
            activeVerifyJobs.delete(jobId);
            const body = isRecord(answer.body) ? answer.body : null;
            const overlay = answer.status === 200 && body ? asSummary(body.overlay) : null;
            if (overlay) {
              hooks.emitEvent({ type: "overlay_ready", jobId, overlay });
            } else if (answer.status === 409) {
              // Superseded by a newer scene, not a failure worth a toast.
              hooks.emitEvent({
                type: "overlay_failed",
                jobId,
                error: STALE_REPORT,
                cancelled: true,
              });
            } else {
              const errMsg =
                typeof body?.error === "string"
                  ? body.error
                  : `Verification failed (${answer.status}).`;
              hooks.emitEvent({ type: "overlay_failed", jobId, error: errMsg, cancelled: false });
            }
          },
          (error: unknown) => {
            if (cancelled) return;
            activeVerifyJobs.delete(jobId);
            hooks.emitEvent({
              type: "overlay_failed",
              jobId,
              error: formatInkError(error),
              cancelled: false,
            });
          },
        )
        .finally(() => releaseJob?.());

      return { status: 202, body: { jobId, status: "accepted" } };
    },

    runSolve: (ctx, engine, requestOrStudy) => {
      const fileAbs = ctx.fileAbs;
      if (!fileAbs) return Promise.resolve(bridgeFailure(404, "Open a model to run a study."));
      if (ctx.previewing) return Promise.resolve(bridgeFailure(409, PREVIEWING_ANSWER));
      const req: SolveRequest =
        typeof requestOrStudy === "string" ? { study: requestOrStudy } : (requestOrStudy ?? {});
      if (req.study !== undefined && !VALID_STUDY.test(req.study)) {
        return Promise.resolve(bridgeFailure(400, "Invalid study name."));
      }
      if (req.flow !== undefined && !VALID_STUDY.test(req.flow)) {
        return Promise.resolve(bridgeFailure(400, "Invalid flow name."));
      }
      if (req.field !== undefined && !VALID_FLOW_FIELDS.has(req.field)) {
        return Promise.resolve(bridgeFailure(400, "Invalid flow field."));
      }
      if (req.colormap !== undefined && !VALID_COLORMAPS.has(req.colormap)) {
        return Promise.resolve(bridgeFailure(400, "Invalid colormap."));
      }
      const key = `solve\0${revisionKey({ ...ctx, fileAbs })}\0${req.study ?? ""}\0${req.flow ?? ""}\0${req.field ?? ""}\0${req.colormap ?? ""}`;
      return once(key, async () => {
        const cached = overlayCache.get(key);
        if (cached && engineHolds(ctx, cached.summary.id)) {
          return { status: 200, body: { overlay: cached.summary } };
        }
        const { study, flow, field, colormap } = req;
        const result = await engine({
          method: "POST",
          subpath: "/overlay/solve",
          // `JSON.stringify` drops the fields left undefined.
          body: JSON.stringify({ study, flow, field, colormap }),
          contentType: "application/json",
        });
        // Async ink-engine returns `202 Accepted { jobId }` immediately; progress & result stream over SSE.
        if (result.status === 202) {
          const accepted = decodeJson(result.body);
          if (isRecord(accepted) && typeof accepted.jobId === "string") {
            return { status: 202, body: { jobId: accepted.jobId, status: "accepted" } };
          }
        }
        const summary = result.status === 200 ? asSummary(decodeJson(result.body)) : null;
        if (!summary)
          return engineFailure(result, req.flow ? "Solving the flow" : "Solving the study");
        remember(overlayCache, key, { summary });
        return { status: 200, body: { overlay: summary } };
      }).answer;
    },

    cancelJob: async (jobId, engine) => {
      const trimmed = jobId.trim();
      if (!trimmed) return bridgeFailure(400, "Job id is required.");
      const local = activeVerifyJobs.get(trimmed);
      if (local) {
        local.cancel();
        return { status: 200, body: { ok: true, cancelled: true } };
      }
      const result = await engine({
        method: "POST",
        subpath: `/overlay/solve/${encodeURIComponent(trimmed)}/cancel`,
      });
      if (result.status === 200) {
        return { status: 200, body: { ok: true, cancelled: true } };
      }
      return engineFailure(result, "Cancelling overlay job");
    },
  };
}
