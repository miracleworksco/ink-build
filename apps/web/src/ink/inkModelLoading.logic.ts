/**
 * Pure state for the 3D viewer model-loading bar: validates build-progress events off the wire and
 * decides whether the stage shows a centered blocking card, a quiet "Rebuilding…" pill over the
 * model still on screen, or nothing.
 */

export type InkBuildProgressPhase = "parsing" | "compiling" | "refining" | "settling";

export interface InkBuildProgress {
  readonly phase: InkBuildProgressPhase;
  readonly done: number;
  readonly total: number;
  readonly elapsedMs: number;
}

const PHASES: ReadonlySet<string> = new Set<InkBuildProgressPhase>([
  "parsing",
  "compiling",
  "refining",
  "settling",
]);

function isPhase(value: unknown): value is InkBuildProgressPhase {
  return typeof value === "string" && PHASES.has(value);
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Accepts one build-progress payload from the event stream; anything malformed is `null`. */
export function normalizeBuildProgress(value: unknown): InkBuildProgress | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!isPhase(record.phase)) return null;
  const done = finiteNonNegative(record.done);
  const total = finiteNonNegative(record.total);
  if (done === null || total === null) return null;
  const elapsedMs = finiteNonNegative(record.elapsedMs) ?? 0;
  return { phase: record.phase, done, total, elapsedMs };
}

/** `refining` is the quiet pill over a visible model, whether it refines or rebuilds. */
export type InkStageLoadingMode = "idle" | "blocking" | "refining";

export interface InkStageLoadingInput {
  readonly building: boolean;
  /** Until the picture on screen is the whole model, not only till the engine has one. */
  readonly refining: boolean;
  readonly buildProgress: InkBuildProgress | null;
  readonly loadingBundle: boolean;
  readonly hasVisibleScene: boolean;
}

export interface InkStageLoadingPresentation {
  readonly mode: InkStageLoadingMode;
  /**
   * `rebuilding` is the quiet pill over a model whose new version is still building, `settling` over
   * one whose wires are a guess till they come to rest.
   */
  readonly stage: InkBuildProgressPhase | "preparing" | "rebuilding";
  readonly determinate: boolean;
  readonly fraction: number | null;
  readonly done: number | null;
  readonly total: number | null;
}

const IDLE: InkStageLoadingPresentation = {
  mode: "idle",
  stage: "compiling",
  determinate: false,
  fraction: null,
  done: null,
  total: null,
};

function counts(progress: InkBuildProgress): {
  readonly done: number;
  readonly total: number;
  readonly fraction: number;
} {
  const total = Math.floor(progress.total);
  const done = Math.min(Math.max(0, Math.floor(progress.done)), total);
  const fraction = total > 0 ? Math.max(0, Math.min(1, done / total)) : 0;
  return { done, total, fraction };
}

function hasCounts(progress: InkBuildProgress | null): boolean {
  return progress !== null && Math.floor(progress.total) > 0;
}

/** What the stage shows while a model builds, its bundle loads, or its detail refines. */
export function resolveStageLoadingPresentation(
  input: InkStageLoadingInput,
): InkStageLoadingPresentation {
  const { building, refining, buildProgress, loadingBundle, hasVisibleScene } = input;

  if (!hasVisibleScene && (building || loadingBundle || refining)) {
    // (Wires settle behind a picture there is: it is on its way to this page.)
    if (buildProgress?.phase === "settling" || (loadingBundle && (!building || !buildProgress))) {
      return { ...IDLE, mode: "blocking", stage: "preparing" };
    }
    if (buildProgress && hasCounts(buildProgress)) {
      return {
        mode: "blocking",
        stage: buildProgress.phase,
        determinate: true,
        ...counts(buildProgress),
      };
    }
    return {
      ...IDLE,
      mode: "blocking",
      stage: buildProgress?.phase ?? (refining ? "refining" : "compiling"),
    };
  }

  // A visible model under a build is either the last good version (rebuilding) or the engine's
  // own coarse preview of the new one (refining).
  if (hasVisibleScene && (building || refining)) {
    const settling = refining && buildProgress?.phase === "settling";
    // (All counted, there is more to do: a full count would say the picture is done.)
    const counted =
      buildProgress !== null &&
      hasCounts(buildProgress) &&
      buildProgress.done >= buildProgress.total;
    const stage = settling && !counted ? "settling" : refining ? "refining" : "rebuilding";
    if (buildProgress && hasCounts(buildProgress) && !counted) {
      return { mode: "refining", stage, determinate: true, ...counts(buildProgress) };
    }
    return { ...IDLE, mode: "refining", stage };
  }

  return IDLE;
}

const BLOCKING_STAGE_RANK: Readonly<Record<InkStageLoadingPresentation["stage"], number>> = {
  parsing: 0,
  compiling: 1,
  refining: 2,
  settling: 3,
  preparing: 4,
  rebuilding: 5,
};

/**
 * Keeps progress monotonic within one continuous loading or refining session so part counts
 * never jump backwards (e.g. `343 -> 318`) and `"Reading <model>…"` never flashes back after
 * compilation or preparation has started.
 */
export function stabilizeStageLoadingPresentation(
  prev: InkStageLoadingPresentation | null,
  next: InkStageLoadingPresentation,
): InkStageLoadingPresentation {
  if (next.mode === "idle") return next;
  if (!prev || prev.mode !== next.mode) return next;
  if (
    next.mode === "blocking" &&
    BLOCKING_STAGE_RANK[next.stage] < BLOCKING_STAGE_RANK[prev.stage]
  ) {
    return prev;
  }
  if (
    prev.stage === next.stage &&
    prev.determinate &&
    next.determinate &&
    prev.total !== null &&
    next.total === prev.total &&
    prev.done !== null &&
    next.done !== null &&
    next.done < prev.done
  ) {
    return {
      ...next,
      done: prev.done,
      fraction: prev.fraction,
    };
  }
  return next;
}
