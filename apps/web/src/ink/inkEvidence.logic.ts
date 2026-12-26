import type { CameraPosePayload, InkEngineStateSummary } from "./viewer/types";
import type { InkOverlaySummary, InkWitnessMatch } from "./inkOverlays.logic";
import { type InkMotionSpan, withinMotionSpan } from "./inkMotion.logic";

/**
 * The model card's three kinds of evidence, kept apart so none reads as more than it is:
 * the engine's quick checks (including bounded requirements), a full requirements run
 * (`ink require`), and a 3D Verify report. Only an answer that covers everything reads as a pass.
 */

/** A `(require ...)` the open model declares, as `/state` lists it (newer engines only). */
export interface InkDeclaredRequirement {
  readonly name: string;
  readonly claim: string;
  readonly source?: string | null;
  /** Declared in the open file itself, so a run answers it (imported ones are not run). */
  readonly own: boolean;
}

/** A readiness pillar's verdict, as the engine groups them in its five-pillar summary. */
export type InkCoverageState =
  | "passed"
  | "failed"
  | "incomplete"
  | "warning"
  | "not_run"
  | "not_applicable";

/** The five readiness pillars `ink check` reports, in a fixed display order. */
const INK_COVERAGE_PILLARS = [
  "clearance",
  "contacts",
  "attachments",
  "manufacturing",
  "sourcing",
] as const;
export type InkCoveragePillar = (typeof INK_COVERAGE_PILLARS)[number];

export interface InkCoverageEntry {
  readonly state: InkCoverageState;
  readonly reason: string;
}

export type InkReadinessCoverage = Readonly<Record<InkCoveragePillar, InkCoverageEntry>>;

/** How much the engine's quick checks covered (newer engines only). */
export interface InkChecksMeta {
  readonly unfinishedRequirements?: number;
  readonly hasCases?: boolean;
  readonly stopped: boolean;
  readonly notChecked: readonly string[];
  readonly notCheckedNote?: string | null;
  readonly tSpan?: readonly [number, number] | null;
  /** Five-pillar readiness breakdown; present on engines that emit `ink check` coverage. */
  readonly coverage?: InkReadinessCoverage | null;
  /** Human one-liner summarising readiness coverage; present on the same engines. */
  readonly coverageLine?: string | null;
}

const COVERAGE_STATES: ReadonlySet<InkCoverageState> = new Set([
  "passed",
  "failed",
  "incomplete",
  "warning",
  "not_run",
  "not_applicable",
]);

function readCoverageEntry(value: unknown): InkCoverageEntry | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { state?: unknown; reason?: unknown };
  if (typeof raw.state !== "string" || !COVERAGE_STATES.has(raw.state as InkCoverageState)) {
    return null;
  }
  return {
    state: raw.state as InkCoverageState,
    reason: typeof raw.reason === "string" ? raw.reason : "",
  };
}

/**
 * The five-pillar readiness breakdown from `ink check`, when the engine emits one. Any missing
 * pillar reads as `not_run`, so a partial payload still renders without gaps.
 */
export function readInkCoverage(value: unknown): InkReadinessCoverage | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  let anyKnown = false;
  const result = {} as Record<InkCoveragePillar, InkCoverageEntry>;
  for (const pillar of INK_COVERAGE_PILLARS) {
    const entry = readCoverageEntry(source[pillar]);
    if (entry) anyKnown = true;
    result[pillar] = entry ?? { state: "not_run", reason: "" };
  }
  return anyKnown ? result : null;
}

/** Some engines send only the CLI summary. Decode its known groups at the boundary so
 * the card never has to print it. Missing pillars stay unverified, as in structured coverage. */
export function checksCoverage(
  meta: InkChecksMeta | null | undefined,
): InkReadinessCoverage | null {
  const structured = readInkCoverage(meta?.coverage) ?? readInkCoverage(meta);
  if (structured || !meta) return structured;
  const line = meta.coverageLine ?? ("coverage_line" in meta ? meta.coverage_line : null);
  if (typeof line !== "string") return null;
  const entries = new Map<string, InkCoverageEntry>();
  for (const group of line.toLowerCase().split("|")) {
    const [label, names] = group.split(":");
    if (!label || !names) continue;
    const state = label.trim().replaceAll(" ", "_");
    const entry = readCoverageEntry({ state: state === "warnings" ? "warning" : state });
    if (!entry) continue;
    for (const name of names.split(",")) {
      entries.set(name.trim(), entry);
    }
  }
  return readInkCoverage(Object.fromEntries(entries));
}

/** One answered requirement, as `POST /api/ink/checks/require` reports it. */
export interface InkRequirementItem {
  readonly name: string;
  readonly verdict: string;
  readonly strength: string | null;
  readonly covers: Readonly<Record<string, string>>;
  readonly accuracy: number | null;
  readonly paramSpans: Readonly<Record<string, readonly [number, number]>>;
  readonly headline: string | null;
  readonly detail: string | null;
  readonly leftOut: readonly string[];
  readonly witness: readonly [number, number, number] | null;
  /** Null when reproducing the failure requires different model inputs. */
  readonly witnessT?: number | null;
  readonly atWitnessParts: readonly string[];
  readonly depth: number | null;
  readonly source: string | null;
}

export interface InkRequirementsReport {
  readonly allYes: boolean | null;
  readonly allProven: boolean | null;
  readonly stopped: boolean;
  readonly counts: Readonly<Record<string, number>>;
  readonly yesAtOneValue: readonly string[];
  readonly caseParameters?: readonly string[];
  readonly importedNotRun: number;
  readonly notCheckedHere: readonly string[];
  readonly casesNotAllowed?: number;
  readonly casesNotLoaded?: number;
  readonly nothingRequired?: boolean;
  readonly paramSpans: Readonly<Record<string, readonly [number, number]>>;
  readonly tSpan: readonly [number, number] | null;
  readonly requirements: readonly InkRequirementItem[];
}

/** The scene identity returned alongside a `/checks/require` report. */
export interface InkRequirementsScene {
  readonly fileAbs: string;
  readonly instanceId: string | null;
  readonly bundleRevision: number | null;
  readonly sourceFingerprint: string | null;
  readonly caseRevision?: number;
  readonly target: string | null;
}

export type InkRequirementsStatus = "idle" | "running" | "ready" | "error";

/** An on-demand requirements run, pinned to the scene (`modelCheckKey`) it answers. */
export interface InkRequirementsState {
  readonly modelKey: string | null;
  readonly status: InkRequirementsStatus;
  readonly report: InkRequirementsReport | null;
  readonly error: string | null;
}

export const IDLE_REQUIREMENTS: InkRequirementsState = {
  modelKey: null,
  status: "idle",
  report: null,
  error: null,
};

/** The report in a `/checks/require` answer, or null when it is not one. */
export function asRequirementsReport(value: unknown): InkRequirementsReport | null {
  if (typeof value !== "object" || value === null) return null;
  const report = value as Partial<InkRequirementsReport>;
  if (!Array.isArray(report.requirements) || typeof report.counts !== "object" || !report.counts) {
    return null;
  }
  return {
    allYes: typeof report.allYes === "boolean" ? report.allYes : null,
    allProven: typeof report.allProven === "boolean" ? report.allProven : null,
    stopped: report.stopped === true,
    counts: report.counts,
    yesAtOneValue: Array.isArray(report.yesAtOneValue) ? report.yesAtOneValue : [],
    caseParameters: Array.isArray(report.caseParameters) ? report.caseParameters : [],
    importedNotRun: typeof report.importedNotRun === "number" ? report.importedNotRun : 0,
    notCheckedHere: Array.isArray(report.notCheckedHere) ? report.notCheckedHere : [],
    casesNotAllowed: typeof report.casesNotAllowed === "number" ? report.casesNotAllowed : 0,
    casesNotLoaded: typeof report.casesNotLoaded === "number" ? report.casesNotLoaded : 0,
    nothingRequired: report.nothingRequired === true,
    paramSpans: report.paramSpans ?? {},
    tSpan: report.tSpan ?? null,
    requirements: report.requirements,
  };
}

/** The scene tag in a `/checks/require` answer, or null when malformed. */
export function asRequirementsScene(value: unknown): InkRequirementsScene | null {
  if (typeof value !== "object" || value === null) return null;
  const scene = value as Record<string, unknown>;
  if (typeof scene.fileAbs !== "string" || !scene.fileAbs.trim()) return null;
  const optionalString = (raw: unknown): string | null | undefined =>
    raw === null || raw === undefined ? null : typeof raw === "string" ? raw : undefined;
  const instanceId = optionalString(scene.instanceId);
  const sourceFingerprint = optionalString(scene.sourceFingerprint);
  const caseRevision = scene.caseRevision;
  if (
    caseRevision !== undefined &&
    (typeof caseRevision !== "number" || !Number.isSafeInteger(caseRevision))
  )
    return null;
  const target = optionalString(scene.target);
  const bundleRevision =
    scene.bundleRevision === null || scene.bundleRevision === undefined
      ? null
      : typeof scene.bundleRevision === "number" && Number.isFinite(scene.bundleRevision)
        ? scene.bundleRevision
        : undefined;
  if (
    instanceId === undefined ||
    sourceFingerprint === undefined ||
    target === undefined ||
    bundleRevision === undefined
  ) {
    return null;
  }
  return {
    fileAbs: scene.fileAbs,
    instanceId,
    bundleRevision,
    ...(caseRevision !== undefined ? { caseRevision } : {}),
    sourceFingerprint,
    target,
  };
}

/** A loading or failed rebuild can retain the last good bundle revision. */
export function isInkBuildReady(state: InkEngineStateSummary | null): boolean {
  if (!state) return false;
  const buildState = state.build?.state;
  return buildState == null || buildState === "ok";
}

/** Whether a requirements answer's `scene` still matches the viewport's current scene. */
export function requirementsSceneMatchesState(
  scene: InkRequirementsScene | null,
  state: InkEngineStateSummary | null,
  openingModelPath: string | null,
): boolean {
  if (!scene || !state || openingModelPath || !isInkBuildReady(state)) {
    return false;
  }
  const currentFile = state.fileAbs ?? state.file ?? null;
  if (!currentFile || scene.fileAbs !== currentFile) return false;
  if ((scene.instanceId ?? null) !== (state.instanceId ?? null)) return false;
  if ((scene.bundleRevision ?? null) !== (state.bundleRevision ?? null)) return false;
  if ((scene.caseRevision ?? 0) !== (state.caseRevision ?? 0)) return false;
  if ((scene.sourceFingerprint ?? null) !== (state.sourceFingerprint ?? null)) return false;
  if ((scene.target ?? null) !== (state.target ?? null)) return false;
  return true;
}

/** What the quick checks left out; any of it keeps a clean run from reading as a full pass. */
export interface InkQuickChecksScope {
  readonly stopped: boolean;
  readonly notChecked: readonly string[];
  readonly notCheckedNote: string | null;
  /** Whether `/state` reported declared requirements (newer engine) vs omitted them (older). */
  readonly declaredKnown: boolean;
  /** Own-file requirements that can be run on demand and have not been run yet. */
  readonly ownRequirementsNotRun: number;
  /** Imported requirements declared by imports (skipped by plain `ink require`). */
  readonly importedRequirementsNotRun: number;
  /** Total declared requirements not yet run (own + imported). */
  readonly requirementsNotRun: number;
  /** True when a requirements run finished with failures or gaps (estimated/sampled/omitted). */
  readonly requirementsIncomplete: boolean;
  /** Newer engines' five-pillar readiness; null on engines that don't emit it. */
  readonly coverage: InkReadinessCoverage | null;
}

export function quickChecksScope(input: {
  readonly checksMeta: InkChecksMeta | null | undefined;
  readonly declaredRequirements: readonly InkDeclaredRequirement[] | undefined;
  readonly requirementsTone: InkRequirementsSummary["tone"] | null;
  readonly unfinished?: boolean;
}): InkQuickChecksScope {
  const declaredKnown = input.declaredRequirements !== undefined;
  const declared = input.declaredRequirements ?? [];
  const own = declared.filter((requirement) => requirement.own).length;
  const imported = declared.length - own;
  const requirementsRan = input.requirementsTone !== null;
  const ownRequirementsNotRun = requirementsRan ? 0 : own;
  const importedRequirementsNotRun = input.requirementsTone === "pass" ? 0 : imported;
  const requirementsIncomplete =
    (input.checksMeta?.hasCases === true && !requirementsRan) ||
    input.unfinished === true ||
    input.requirementsTone === "scoped" ||
    input.requirementsTone === "fail";
  return {
    stopped: input.checksMeta?.stopped === true,
    notChecked: input.checksMeta?.notChecked ?? [],
    notCheckedNote: input.checksMeta?.notCheckedNote?.trim() || null,
    declaredKnown,
    ownRequirementsNotRun,
    importedRequirementsNotRun,
    requirementsNotRun: ownRequirementsNotRun + importedRequirementsNotRun,
    requirementsIncomplete,
    coverage: checksCoverage(input.checksMeta),
  };
}

/** A clean quick-checks run reads as a pass only when the engine reports that every kind of check
 * was asked. With no coverage report, collisions and the rest were never asked. */
export function quickChecksCoverEverything(scope: InkQuickChecksScope): boolean {
  return (
    !scope.stopped &&
    scope.notChecked.length === 0 &&
    scope.requirementsNotRun === 0 &&
    !scope.requirementsIncomplete &&
    scope.coverage !== null &&
    Object.values(scope.coverage).every(
      ({ state }) => state === "passed" || state === "not_applicable",
    )
  );
}

const ANSWERED_VERDICTS = new Set(["yes", "no"]);

/** Why an all-yes answer still is not a proof, most telling first. */
export type InkRequirementsGap =
  | { readonly kind: "stopped" }
  | { readonly kind: "unanswered"; readonly count: number }
  | { readonly kind: "casesNotLoaded"; readonly count: number }
  | { readonly kind: "casesNotAllowed"; readonly count: number }
  | { readonly kind: "estimated"; readonly count: number; readonly atOneValue: boolean }
  | { readonly kind: "atOneValue"; readonly count: number }
  | { readonly kind: "leftOut"; readonly count: number }
  | { readonly kind: "placementNotChecked" }
  | { readonly kind: "notCheckedHere"; readonly count: number }
  | { readonly kind: "importedNotRun"; readonly count: number }
  | { readonly kind: "notProven" };

export interface InkRequirementsSummary {
  /** `fail`: a claim is false. `scoped`: no claim failed but the answer has gaps. `pass`: proven. `none`: file declares no requirements. */
  readonly tone: "fail" | "scoped" | "pass" | "none";
  readonly total: number;
  readonly yes: number;
  readonly failed: readonly InkRequirementItem[];
  readonly unanswered: readonly InkRequirementItem[];
  readonly estimated: readonly InkRequirementItem[];
  /** Names that hold only at the one value of a range that was sampled. */
  readonly atOneValue: readonly string[];
  readonly gaps: readonly InkRequirementsGap[];
  /** Everything the producer says was left out, once each. */
  readonly leftOut: readonly string[];
}

export function summarizeRequirements(report: InkRequirementsReport): InkRequirementsSummary {
  const items = report.requirements;
  const failed = items.filter((item) => item.verdict === "no");
  const unanswered = items.filter((item) => !ANSWERED_VERDICTS.has(item.verdict));
  const estimated = items.filter(
    (item) => ANSWERED_VERDICTS.has(item.verdict) && item.strength === "estimated",
  );
  // A conditional requirement can be fully proven in its sole applicable case.
  const isAtOneValue = (item: InkRequirementItem) =>
    Object.entries(item.covers).some(
      ([key, cover]) =>
        cover === "one value" || (cover === "1" && !report.caseParameters?.includes(key)),
    );
  const atOneValue = [
    ...new Set([
      ...report.yesAtOneValue,
      ...items.filter((item) => item.verdict === "yes" && isAtOneValue(item)).map((i) => i.name),
    ]),
  ];
  const leftOut = [...new Set(items.flatMap((item) => item.leftOut))];
  const casesNotLoaded = Math.max(0, report.casesNotLoaded ?? 0);
  const casesNotAllowed = Math.max(0, report.casesNotAllowed ?? 0);
  const placement = report.notCheckedHere.filter(isPlacementNote);
  const otherNotChecked = report.notCheckedHere.length - placement.length;
  const stopped = report.stopped || unanswered.some((item) => item.verdict === "stopped");
  const unansweredCount = unanswered.length;

  const gaps: InkRequirementsGap[] = [];
  if (stopped) gaps.push({ kind: "stopped" });
  if (unansweredCount > 0 && !stopped) gaps.push({ kind: "unanswered", count: unansweredCount });
  if (casesNotLoaded > 0) gaps.push({ kind: "casesNotLoaded", count: casesNotLoaded });
  if (casesNotAllowed > 0) gaps.push({ kind: "casesNotAllowed", count: casesNotAllowed });
  const estimatedAtOneValue =
    estimated.length > 0 && estimated.every((item) => atOneValue.includes(item.name));
  if (estimated.length > 0) {
    gaps.push({ kind: "estimated", count: estimated.length, atOneValue: estimatedAtOneValue });
  }
  // Estimates already read "at one value"; the rest of the sampled names still need saying.
  const sampled = estimatedAtOneValue
    ? atOneValue.filter((name) => !estimated.some((item) => item.name === name))
    : atOneValue;
  if (sampled.length > 0) gaps.push({ kind: "atOneValue", count: sampled.length });
  if (placement.length > 0) gaps.push({ kind: "placementNotChecked" });
  if (otherNotChecked > 0) gaps.push({ kind: "notCheckedHere", count: otherNotChecked });
  if (leftOut.length > 0) gaps.push({ kind: "leftOut", count: leftOut.length });
  if (report.importedNotRun > 0) {
    gaps.push({ kind: "importedNotRun", count: report.importedNotRun });
  }

  const nothingRequired =
    items.length === 0 &&
    (report.nothingRequired === true || report.allYes === null) &&
    gaps.length === 0;
  const proven =
    items.length > 0 &&
    report.allYes === true &&
    report.allProven === true &&
    gaps.length === 0 &&
    failed.length === 0 &&
    leftOut.length === 0 &&
    casesNotAllowed === 0 &&
    casesNotLoaded === 0;
  if (!nothingRequired && !proven && failed.length === 0 && gaps.length === 0) {
    gaps.push({ kind: "notProven" });
  }

  return {
    tone: failed.length > 0 ? "fail" : nothingRequired ? "none" : proven ? "pass" : "scoped",
    total: items.length,
    yes: items.filter((item) => item.verdict === "yes").length,
    failed,
    unanswered,
    estimated,
    atOneValue,
    gaps,
    leftOut,
  };
}

/** `ink require`'s placement disclaimer (`PLACEMENT NOT CHECKED: ...`). */
function isPlacementNote(note: string): boolean {
  return /^placement not checked\b/i.test(note.trim());
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(3)));
}

/** `{ out: [0, 1] }` reads `out 0–1`. */
export function formatSpans(
  spans: Readonly<Record<string, readonly [number, number]>>,
): string | null {
  const parts = Object.entries(spans).map(
    ([name, [lo, hi]]) => `${name} ${formatNumber(lo)}–${formatNumber(hi)}`,
  );
  return parts.length > 0 ? parts.join(", ") : null;
}

/** `±0.05` for a claim proven to an accuracy (unitless, since claims may be numeric or spatial). */
function formatAccuracy(item: Pick<InkRequirementItem, "accuracy" | "strength">) {
  return item.accuracy !== null && item.accuracy > 0 && item.strength !== "proven"
    ? `±${formatNumber(item.accuracy)}`
    : null;
}

/** The loosest accuracy any claim in the report was proven to. */
export function reportAccuracy(report: InkRequirementsReport): string | null {
  let loosest: InkRequirementItem | null = null;
  for (const item of report.requirements) {
    if (formatAccuracy(item) && (loosest === null || item.accuracy! > loosest.accuracy!)) {
      loosest = item;
    }
  }
  return loosest ? formatAccuracy(loosest) : null;
}

/** `out 0–1 · ±0.05`: what a verdict ranged over and how finely. */
export function requirementReadout(item: InkRequirementItem): string | null {
  const parts = [formatSpans(item.paramSpans), formatAccuracy(item)].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function formatWitness(witness: readonly [number, number, number]): string {
  return witness.map((value) => value.toFixed(1)).join(", ");
}

/** Whether clicking a requirement actually has a 3D witness, part, or Verify witness to fly to. */
export function canFocusRequirement(
  item: Pick<InkRequirementItem, "name" | "witness" | "atWitnessParts" | "witnessT">,
  overlays: readonly InkOverlaySummary[],
  motionRange: InkMotionSpan | null = null,
): boolean {
  if (item.witnessT !== undefined)
    return item.witnessT !== null && withinMotionSpan(item.witnessT, motionRange);
  return (
    item.witness !== null ||
    item.atWitnessParts.length > 0 ||
    findWitnessForRequirement(item, overlays) !== null
  );
}

/** A loaded Verify witness that names this requirement, so it flies like a Verify witness. */
export function findWitnessForRequirement(
  item: Pick<InkRequirementItem, "name">,
  overlays: readonly InkOverlaySummary[],
): InkWitnessMatch | null {
  const name = item.name.trim().toLowerCase();
  if (!name) return null;
  for (const overlay of overlays) {
    for (const witness of overlay.witnesses ?? []) {
      const said = `${witness.label} ${witness.detail ?? ""}`.toLowerCase();
      if (said.split(/[^a-z0-9_:./-]+/).includes(name)) return { overlayId: overlay.id, witness };
    }
  }
  return null;
}

type Vec3 = readonly [number, number, number];

const FALLBACK_DIRECTION: Vec3 = [1, -1, 1];
const FALLBACK_REACH_MM = 200;
const MIN_REACH_MM = 15;

function unit(v: Vec3): Vec3 | null {
  const length = Math.hypot(v[0], v[1], v[2]);
  return length > 1e-9 && Number.isFinite(length)
    ? [v[0] / length, v[1] / length, v[2] / length]
    : null;
}

/**
 * A close look at a requirement's witness from the direction the camera already faces (or an
 * iso view), near enough to see the spot but never farther out than the camera already is.
 */
export function witnessCameraPose(
  witness: Vec3,
  current: CameraPosePayload | null,
  depth: number | null = null,
): CameraPosePayload {
  const toEye: Vec3 = current
    ? [
        current.eye[0] - current.target[0],
        current.eye[1] - current.target[1],
        current.eye[2] - current.target[2],
      ]
    : FALLBACK_DIRECTION;
  const direction = unit(toEye) ?? unit(FALLBACK_DIRECTION)!;
  const reach = current ? Math.hypot(toEye[0], toEye[1], toEye[2]) : FALLBACK_REACH_MM;
  const ceiling = Math.max(reach, MIN_REACH_MM);
  const distance = Math.min(Math.max(reach * 0.4, MIN_REACH_MM, (depth ?? 0) * 20), ceiling);
  return {
    eye: [
      witness[0] + direction[0] * distance,
      witness[1] + direction[1] * distance,
      witness[2] + direction[2] * distance,
    ],
    target: [witness[0], witness[1], witness[2]],
  };
}
