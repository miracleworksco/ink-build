import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleDotIcon,
  MessageSquareIcon,
  PlayIcon,
  RotateCcwIcon,
  ScanSearchIcon,
  XCircleIcon,
} from "lucide-react";
import { part as gtPart, plural, useGT } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Spinner } from "../components/ui/spinner";
import { ThreadDetailsControl } from "../components/chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../components/chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "../components/chat/threadDetailsPanelStyles";
import { formatGrams, type InkModelMass } from "./inkMass";
import { readablePartName } from "./inkPartLabels";
import { InkMotionCheck } from "./InkMotionCheck";
import { type InkMotionSpan, withinMotionSpan } from "./inkMotion.logic";
import { InkExportControl } from "./InkExportMenu";
import { isSamePath } from "./inkProjectsHome.logic";
import { InkModelOverlaysSection } from "./InkModelOverlaysSection";
import {
  IDLE_REQUIREMENTS,
  canFocusRequirement,
  formatSpans,
  formatWitness,
  quickChecksCoverEverything,
  quickChecksScope,
  reportAccuracy,
  requirementReadout,
  summarizeRequirements,
  type InkChecksMeta,
  type InkCoveragePillar,
  type InkCoverageState,
  type InkDeclaredRequirement,
  type InkQuickChecksScope,
  type InkRequirementItem,
  type InkRequirementsGap,
  type InkRequirementsReport,
  type InkRequirementsState,
} from "./inkEvidence.logic";
import {
  inkCheckKey,
  type InkFlowPresentation,
  type InkOverlayChoice,
  type InkOverlaySummary,
  type InkStudyDescriptor,
} from "./inkOverlays.logic";
import { INK_INSET_FOCUS_RING } from "./inkFocus";
import { InkClampedText } from "./InkClampedText";
import { selectSteadyModelKey, useInkViewerStore } from "./viewer/viewerStore";

import {
  summarizeChecks,
  type InkEvidenceState,
  checkCopy,
  checkPart,
  checkText,
  isCheckDiagnostic,
  type InkCheckSummary,
} from "./inkChecks.logic";
export type { InkCheckSummary } from "./inkChecks.logic";

export interface InkCatalogEntry {
  readonly name: string;
  readonly path: string;
}

/** Keep the last problems visible during an edit, but never carry a pass into a new build. */
function useSteadyChecks(
  checks: readonly InkCheckSummary[],
  checksState: InkEvidenceState | undefined,
  modelKey: string | null,
  modelBuilding: boolean,
  hasQuickReport: boolean,
) {
  const key = `${useInkViewerStore(selectSteadyModelKey)}\0${modelKey ?? ""}`;
  const [kept, setKept] = useState<{
    key: string;
    checks: readonly InkCheckSummary[];
    requirementsOnly: boolean;
  } | null>(null);
  const pending = modelBuilding || checksState === "pending";
  const newProblem = pending && problemChecks(checks).length > 0;
  if (pending && !newProblem) {
    if (kept?.key === key) {
      // The quick report answers ordinary checks first. Only requirements are still
      // outstanding. Don't carry those older results across another save.
      const requirementsOnly = !modelBuilding && hasQuickReport;
      if (requirementsOnly !== kept.requirementsOnly) {
        const previous = requirementsOnly
          ? kept.checks.filter((check) => check.id?.startsWith("require:"))
          : [];
        setKept({ key, checks: previous, requirementsOnly });
      }
      const previous = problemChecks(kept.checks);
      return {
        checks: previous.length ? previous : checks,
        checksState: "pending" as const,
        rechecking: previous.length > 0,
      };
    }
  } else if (!modelBuilding) {
    if (checksState === undefined || checksState === "unavailable") {
      if (kept !== null) setKept(null);
    } else if (kept?.key !== key || kept.checks !== checks || kept.requirementsOnly) {
      setKept({ key, checks, requirementsOnly: false });
    }
  }
  return { checks, checksState, rechecking: false };
}

/** Every problem, worst first: failures, then warnings, each in the engine's order. */
function problemChecks(checks: readonly InkCheckSummary[]): readonly InkCheckSummary[] {
  const design = checks.filter((check) => !isCheckDiagnostic(check));
  return [
    ...checks.filter((check) => check.status === "fail"),
    ...design.filter((check) => check.status === "warn"),
  ];
}

interface InkModelCardProps {
  /** The open model's name; null when the project has none open. */
  readonly modelName: string | null;
  /** The open model's file, to tick it in the Model menu. */
  readonly activeModelPath?: string | null;
  /** This project's models only. */
  readonly catalog?: readonly InkCatalogEntry[];
  readonly onOpenModel?: (file: string) => void;
  readonly checks: readonly InkCheckSummary[];
  readonly checksState?: InkEvidenceState;
  /**
   * True while the engine is still building or refining geometry. It starts the checks only once
   * exact geometry is done, so pending checks then read as building, not checking.
   */
  readonly modelBuilding?: boolean;
  /** What the quick checks left out (stopped early, kinds not checked); older engines omit it. */
  readonly checksMeta?: InkChecksMeta | null;
  /** The model's `(require ...)` forms; older engines omit it. */
  readonly declaredRequirements?: readonly InkDeclaredRequirement[];
  /** The on-demand requirements run for the shown scene. */
  readonly requirements?: InkRequirementsState;
  /** Runs the requirements; they never run on their own. */
  readonly onRunRequirements?: () => void;
  /** Flies to where a failed requirement fails. */
  readonly onFocusRequirement?: (requirement: InkRequirementItem) => void;
  /** True while joint sliders or drives pose the 3D viewer away from the written motion. */
  readonly manualJointPoseActive?: boolean;
  /**
   * True while the scene previews geometry values the file does not say. Checks, mass and any
   * check run now describe the file's own values, so none is offered or shown for the preview.
   */
  readonly previewingValues?: boolean;
  readonly motionRange?: InkMotionSpan | null;
  readonly mass: InkModelMass | null;
  /** Flies to the check's witness in 3D (running Ink Verify on demand), else to its part. */
  readonly onFocusCheck?: (check: InkCheckSummary) => void;
  /** Puts a prompt in the chat composer, ready to send. */
  readonly onAskBot?: (prompt: string) => void;
  readonly overlays?: readonly InkOverlaySummary[];
  readonly studies?: readonly InkStudyDescriptor[];
  readonly activeOverlayIds?: readonly string[];
  readonly busyOverlayKey?: string | null;
  readonly flowPresentationByOverlay?: Readonly<Record<string, InkFlowPresentation>>;
  readonly onSelectOverlay?: (choice: InkOverlayChoice) => void;
  readonly onSetFlowPresentation?: (overlayId: string, mode: InkFlowPresentation) => void;
  readonly onFocusWitness?: (overlayId: string, witnessId: string) => void;
  /** The tightest card omits the speculative requirements row on older engines. */
  readonly density?: "full" | "compact" | "essential";
}

/** The fewest trailing characters of a folder hint that still read as distinct, kept on screen. */
const MIN_HINT_TAIL = 6;

interface FolderHint {
  readonly text: string;
  /** Clipped with an ellipsis when the row runs out of room. */
  readonly head: string;
  /** Always shown, so two long hints that differ near their end never clip to the same text. */
  readonly tail: string;
}

/**
 * For models that share a name, the shortest trailing folder path that tells them apart
 * (`arm/frame.ink` and `base/frame.ink` read as `arm` and `base`). A unique name gets none.
 */
function modelFolderHints(catalog: readonly InkCatalogEntry[]): ReadonlyMap<string, FolderHint> {
  const folders = catalog.map((entry) => entry.path.split(/[\\/]/).filter(Boolean).slice(0, -1));
  const tail = (index: number, depth: number) => folders[index]?.slice(-depth).join("/") ?? "";
  const hints = new Map<number, string>();
  const namesakesOf = (index: number) =>
    catalog.flatMap((other, otherIndex) =>
      otherIndex !== index && other.name === catalog[index]?.name ? [otherIndex] : [],
    );
  catalog.forEach((_, index) => {
    const namesakes = namesakesOf(index);
    if (namesakes.length === 0) return;
    const deepest = folders[index]?.length ?? 0;
    let depth = 1;
    while (
      depth < deepest &&
      namesakes.some((other) => tail(other, depth) === tail(index, depth))
    ) {
      depth += 1;
    }
    hints.set(index, tail(index, depth));
  });
  const split = new Map<string, FolderHint>();
  const MAX_HINT_TAIL = 14;
  for (const [index, hint] of hints) {
    const others = namesakesOf(index).map((other) => hints.get(other) ?? "");
    let keep = Math.min(MIN_HINT_TAIL, hint.length);
    while (keep < hint.length && others.some((other) => other.endsWith(hint.slice(-keep)))) {
      keep += 1;
    }
    const path = catalog[index]?.path;
    if (!path) continue;
    if (keep <= MAX_HINT_TAIL) {
      split.set(path, { text: hint, head: hint.slice(0, -keep), tail: hint.slice(-keep) });
    } else {
      // Distinguishing segment sits before a long shared suffix: keep it at the visible start.
      let sharedPrefix = 0;
      const parts = hint.split("/");
      const otherParts = others.map((other) => other.split("/"));
      while (
        sharedPrefix < parts.length - 1 &&
        otherParts.some((other) => other[sharedPrefix] === parts[sharedPrefix])
      ) {
        sharedPrefix += 1;
      }
      const focused = sharedPrefix > 0 ? `…/${parts.slice(sharedPrefix).join("/")}` : hint;
      split.set(path, { text: hint, head: focused, tail: "" });
    }
  }
  return split;
}

/**
 * The open model's name, and a menu of this project's models whenever it has any, so the user
 * always sees what `.ink` files live in the project. With none, a calm next step instead.
 */
function InkModelPicker({
  modelName,
  activeModelPath,
  catalog,
  onOpenModel,
}: {
  readonly modelName: string | null;
  readonly activeModelPath: string | null;
  readonly catalog: readonly InkCatalogEntry[];
  readonly onOpenModel: ((file: string) => void) | undefined;
}) {
  const gt = useGT();
  if (catalog.length === 0 || !onOpenModel) {
    if (modelName) {
      return (
        <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground/85">
          {readablePartName(modelName)}
        </span>
      );
    }
    return <span className="text-sm font-medium text-foreground/85">{gt`No models yet`}</span>;
  }
  const activeEntry = catalog.find((entry) => isSamePath(entry.path, activeModelPath));
  const displayLabel = activeEntry?.name ?? modelName;
  const folderHints = modelFolderHints(catalog);
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            className={cn(
              INK_INSET_FOCUS_RING,
              "-mx-1.5 -my-0.5 flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-left text-sm font-medium text-foreground/85 transition-colors hover:text-foreground data-popup-open:text-foreground",
            )}
          />
        }
      >
        <span className={cn("min-w-0 wrap-anywhere", !displayLabel && "text-muted-foreground")}>
          {displayLabel ? readablePartName(displayLabel) : gt`Choose a model`}
        </span>
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup data-ink-solid-surface="" align="start" className="max-h-80 w-60">
        {catalog.map((entry) => {
          const active = isSamePath(entry.path, activeModelPath);
          const folder = folderHints.get(entry.path);
          return (
            <MenuItem key={entry.path} onClick={() => onOpenModel(entry.path)}>
              <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                <MenuItemLabel>{readablePartName(entry.name)}</MenuItemLabel>
                {folder ? (
                  <SharedTooltipTrigger
                    label={folder.text}
                    render={<span className="flex min-w-0 text-xs text-muted-foreground" />}
                  >
                    <span className="sr-only">{folder.text}</span>
                    <span aria-hidden className="min-w-0 truncate">
                      {folder.head}
                    </span>
                    {folder.tail ? (
                      <span
                        aria-hidden
                        data-ink-model-folder-tail=""
                        className="max-w-[55%] shrink-0 truncate"
                      >
                        {folder.tail}
                      </span>
                    ) : null}
                  </SharedTooltipTrigger>
                ) : null}
              </span>
              {active ? <CheckIcon className="size-3.5 shrink-0 text-foreground" /> : null}
            </MenuItem>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}

/** On-demand model details, checks, overlays and export. */
export function InkModelDetailsSections({
  modelName,
  activeModelPath = null,
  catalog = [],
  onOpenModel,
  checks: liveChecks,
  checksState: liveChecksState,
  modelBuilding = false,
  checksMeta = null,
  declaredRequirements,
  requirements = IDLE_REQUIREMENTS,
  onRunRequirements,
  onFocusRequirement,
  manualJointPoseActive = false,
  previewingValues = false,
  motionRange = null,
  mass,
  onFocusCheck,
  onAskBot,
  overlays = [],
  studies = [],
  activeOverlayIds = [],
  busyOverlayKey = null,
  flowPresentationByOverlay = {},
  onSelectOverlay,
  onSetFlowPresentation,
  onFocusWitness,
  density = "full",
}: InkModelCardProps) {
  const gt = useGT();
  const showSavedChecks = !previewingValues && !manualJointPoseActive;
  const { checks, checksState, rechecking } = useSteadyChecks(
    liveChecks,
    liveChecksState,
    activeModelPath ?? modelName,
    modelBuilding,
    checksMeta !== null,
  );
  const massStale = useInkViewerStore((state) => state.displayMassStale);
  const unweighed = mass?.unweighed ?? 0;
  const weight = previewingValues ? null : formatGrams(mass?.grams);
  const requirementsSummary =
    requirements.status === "ready" && requirements.report
      ? summarizeRequirements(requirements.report)
      : null;
  // An explicit run can finish a quick check. Never hide a failure behind a
  // stopped run or a weaker answer, or count the same failure twice.
  const answered = new Map(
    requirements.report?.requirements.map((row) => [`require:${row.name}`, row.verdict]),
  );
  const quickChecks = checks.filter((check) => {
    const verdict = check.id && answered.get(check.id);
    return verdict !== "no" && !(verdict === "yes" && check.status !== "fail");
  });
  const attempted = new Set(
    checks.filter((check) => check.status !== "running").map((check) => check.id),
  );
  const scope = quickChecksScope({
    checksMeta,
    declaredRequirements: declaredRequirements?.filter(
      (r) => !r.own || !attempted.has(`require:${r.name}`),
    ),
    requirementsTone: requirementsSummary?.tone ?? null,
    unfinished:
      Boolean(checksMeta?.unfinishedRequirements) ||
      quickChecks.some((c) => c.id?.startsWith("require:") && c.status === "warn"),
  });
  const showQuickChecks =
    quickChecks.some((check) => check.status === "fail" || !isCheckDiagnostic(check)) ||
    (checksState === "ready" && (quickChecks.length > 0 || checks.length === 0)) ||
    checksState === "pending" ||
    checksState === "failed" ||
    scope.stopped ||
    scope.notChecked.length > 0 ||
    scope.coverage !== null;
  // Older engines omit `declaredRequirements`, so offer on-demand Run whenever a model is open.
  const canRunOlderEngineRequirements =
    !scope.declaredKnown &&
    Boolean(modelName) &&
    Boolean(onRunRequirements) &&
    density !== "essential";
  const showRequirements =
    requirements.status !== "idle" ||
    (!rechecking &&
      checksState !== "pending" &&
      (scope.requirementsNotRun > 0 ||
        scope.requirementsIncomplete ||
        canRunOlderEngineRequirements));
  const showChecks =
    showQuickChecks || showRequirements || motionRange !== null || !showSavedChecks;

  return (
    <div>
      <ThreadDetailsSection headingId="ink-model-overview-heading" title={gt`Model`}>
        <div className="flex flex-col gap-0.5 px-2.5 py-1">
          <InkModelPicker
            modelName={modelName}
            activeModelPath={activeModelPath}
            catalog={catalog}
            onOpenModel={onOpenModel}
          />
          {weight ? (
            <span
              className={cn("flex", massStale && "opacity-60")}
              data-ink-mass-stale={massStale || undefined}
            >
              {unweighed > 0 ? (
                <SharedTooltipTrigger
                  render={
                    <span className="w-fit text-xs text-muted-foreground tabular-nums">
                      {gt`${{ mass: weight }} · ${{ unweighed }} unweighed`}
                    </span>
                  }
                  label={gt`Partial mass: some parts are not weighed yet`}
                  side="bottom"
                />
              ) : (
                <span className="text-xs text-muted-foreground tabular-nums">{weight}</span>
              )}
            </span>
          ) : null}
        </div>
      </ThreadDetailsSection>

      {showChecks ? (
        <ThreadDetailsSection headingId="ink-model-checks-heading" title={gt`Checks`}>
          {!showSavedChecks ? (
            <p className="px-2.5 py-1 text-xs text-muted-foreground">{gt`Reset the preview to check the saved model.`}</p>
          ) : null}
          {showSavedChecks && showQuickChecks ? (
            <InkChecksSummary
              modelKey={activeModelPath ?? modelName}
              checks={quickChecks}
              motionRange={motionRange}
              checksState={checksState}
              modelBuilding={modelBuilding}
              rechecking={rechecking}
              scope={scope}
              busyOverlayKey={busyOverlayKey}
              onFocusCheck={rechecking ? undefined : onFocusCheck}
              onAskBot={rechecking ? undefined : onAskBot}
            />
          ) : null}
          {showSavedChecks && showRequirements ? (
            <InkRequirementsSummary
              unfinished={checksMeta?.unfinishedRequirements ?? 0}
              modelKey={activeModelPath ?? modelName}
              motionRange={motionRange}
              requirements={requirements}
              scope={scope}
              alone={!showQuickChecks}
              overlays={overlays}
              onRun={onRunRequirements}
              onFocus={onFocusRequirement}
            />
          ) : null}
          {showSavedChecks && motionRange ? <InkMotionCheck range={motionRange} /> : null}
        </ThreadDetailsSection>
      ) : null}

      {showSavedChecks &&
      onSelectOverlay &&
      (modelName || overlays.length > 0 || studies.length > 0) ? (
        <details className="group/overlays border-t border-border/65 p-2">
          <summary
            className={cn(
              INK_INSET_FOCUS_RING,
              "flex cursor-pointer list-none items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-accent/60",
            )}
          >
            {gt`Verification and simulation`}
            <ChevronDownIcon
              aria-hidden
              className="size-3.5 text-muted-foreground group-open/overlays:rotate-180"
            />
          </summary>
          <InkModelOverlaysSection
            modelOpen={Boolean(modelName)}
            overlays={overlays}
            studies={studies}
            activeOverlayIds={activeOverlayIds}
            busyOverlayKey={busyOverlayKey}
            flowPresentationByOverlay={flowPresentationByOverlay}
            onSelectOverlay={onSelectOverlay}
            {...(onSetFlowPresentation ? { onSetFlowPresentation } : {})}
            {...(onFocusWitness ? { onFocusWitness } : {})}
          />
        </details>
      ) : null}
      {modelName ? (
        <div className="border-t border-border/65 p-2">
          <InkExportControl />
        </div>
      ) : null}
    </div>
  );
}

function checksFixPrompt(problems: readonly InkCheckSummary[]): string {
  const lines = problems.map((check) => {
    const where = check.part ? ` (${check.part})` : "";
    const detail = check.detail ? `: ${check.detail}` : "";
    return `- ${check.status === "fail" ? "Fail" : "Warn"}: ${check.name || "Check"}${where}${detail}`;
  });
  return [
    "Fix these model check problems, worst first, then rebuild and confirm they pass:",
    ...lines,
  ].join("\n");
}

function InkChecksSummary({
  motionRange,
  modelKey,
  checks,
  checksState,
  modelBuilding,
  rechecking,
  scope,
  busyOverlayKey,
  onFocusCheck,
  onAskBot,
}: {
  readonly modelKey: string | null;
  readonly checks: readonly InkCheckSummary[];
  readonly motionRange: InkMotionSpan | null;
  readonly checksState: InkEvidenceState | undefined;
  readonly modelBuilding: boolean;
  /** These are the last build's checks, kept dimmed while the edit is rebuilt and checked. */
  readonly rechecking: boolean;
  /** What the quick checks left out; a clean run reads as a pass only when it is nothing. */
  readonly scope: InkQuickChecksScope;
  readonly busyOverlayKey: string | null;
  readonly onFocusCheck: ((check: InkCheckSummary) => void) | undefined;
  readonly onAskBot: ((prompt: string) => void) | undefined;
}) {
  const gt = useGT();
  const summarized = summarizeChecks(checks, checksState, scope.coverage);
  const { pass, warn, fail, pending, failedToRun, total } = summarized;
  const timedOut = failedToRun && checks.some((check) => check.id === "check-timeout");
  // A clean run that stopped early, skipped a kind of check or left requirements unrun is scoped,
  // never a green pass.
  const coversEverything = quickChecksCoverEverything(scope);
  const partial =
    scope.stopped ||
    scope.notChecked.length > 0 ||
    summarized.skipped.length > 0 ||
    summarized.incomplete;
  const tone =
    (summarized.tone === "pass" && !coversEverything) ||
    (summarized.tone === "idle" && partial && !pending && !failedToRun)
      ? "scoped"
      : summarized.tone;
  const problems = problemChecks(checks);
  const listId = useId();
  const problemsKey = JSON.stringify([modelKey, problems, scope, summarized.skipped]);
  const occurrences = new Map<string, number>();
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const expanded = expandedKey === problemsKey;
  if (expandedKey !== null && !expanded) setExpandedKey(null);
  const focusing =
    busyOverlayKey !== null &&
    problems.some((check) => busyOverlayKey === `check:${inkCheckKey(check)}`);

  const showSummary = tone === "pass" || tone === "scoped";
  const expandable = problems.length > 0 || partial || scope.coverage !== null;
  const warnings = warn === 1 ? gt`1 warning` : gt`${{ count: warn }} warnings`;
  let label: string;
  if (timedOut) label = gt`Model checks timed out`;
  else if (failedToRun) label = gt`Model checks didn't finish`;
  else if (fail > 0 && warn > 0) label = gt`${{ count: fail }} failed · ${{ warnings }}`;
  else if (fail > 0) label = fail === 1 ? gt`1 check failed` : gt`${{ count: fail }} checks failed`;
  else if (tone === "fail") label = gt`Checks failed`;
  else if (warn > 0) label = warnings;
  else if (tone === "warn") label = gt`Check warnings`;
  else if (pending) label = modelBuilding ? gt`Building model…` : gt`Checking model…`;
  else if (partial) label = gt`Quick checks`;
  else if (total === 0 && checksState === "ready") label = gt`No checks reported`;
  else if (tone === "pass") label = gt`Model checks pass`;
  else if (tone === "scoped") label = gt`Quick checks pass`;
  else label = gt`Model checks didn't finish`;
  const breakdown = <ChecksBreakdown scope={scope} skipped={summarized.skipped} />;
  const scopeTooltip = (
    <span className="flex flex-col gap-1">
      <span>{label}</span>
      {breakdown}
      {scope.coverage === null ? (
        <span className="opacity-75">{gt`These do not settle collisions, fit, strength or how it is made. Ask for a full proof before you build it.`}</span>
      ) : null}
    </span>
  );

  const icon =
    tone === "fail" ? (
      <XCircleIcon className="text-destructive-foreground" />
    ) : tone === "warn" ? (
      <AlertTriangleIcon className="text-warning-foreground" />
    ) : tone === "pass" ? (
      <CheckIcon className="text-success-foreground" />
    ) : tone === "scoped" && !partial ? (
      <CheckIcon className="text-muted-foreground" />
    ) : pending ? (
      <Spinner tone="muted" />
    ) : (
      <CircleDotIcon className="text-muted-foreground/60" />
    );

  const showCoverage = showSummary && pass === total && total > 0 && summarized.notRunGroups > 0;
  // Problems show as soon as they are found, so say that more may still come.
  const meta =
    rechecking || focusing || (pending && problems.length > 0) ? (
      <span className="flex items-center gap-1 text-xs font-normal whitespace-normal text-foreground/70">
        <Spinner size="xs" />
        {gt`Checking…`}
      </span>
    ) : showCoverage ? (
      <span className="text-2xs font-normal whitespace-normal text-foreground/70 tabular-nums">
        {gt`Passed`} {pass} · {gt`Not run`} {summarized.notRunGroups}
      </span>
    ) : showSummary && total > 0 && problems.length === 0 ? (
      <span className="text-xs font-normal whitespace-normal text-foreground/70 tabular-nums">
        <span>
          {pass}/{total}
        </span>
        {tone === "scoped" && !partial ? <> · {gt`Not a full proof`}</> : null}
      </span>
    ) : null;

  const summary = (
    <>
      {icon}
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-1">
        {rechecking ? <span className="text-xs text-muted-foreground">{gt`Last run`}</span> : null}
        <span
          className={cn(
            "whitespace-normal tabular-nums wrap-anywhere",
            THREAD_DETAILS_PANEL_LABEL_CLASS,
          )}
        >
          {label}
        </span>
        {partial && !showCoverage ? (
          <span className="text-2xs font-normal whitespace-normal text-foreground/70">{gt`Partial`}</span>
        ) : null}
        {meta}
      </span>
    </>
  );

  const lockedRowClass = cn(
    "flex items-center [&>svg]:size-4 [&>svg]:shrink-0",
    THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
    "h-auto min-h-8 py-1.5 sm:h-auto",
  );
  return (
    <>
      <div
        className={cn("flex min-w-0 flex-wrap items-center gap-x-1", rechecking && "opacity-60")}
        data-ink-checks-summary={tone}
        data-ink-checks-state={checksState}
        data-ink-checks-rechecking={rechecking || undefined}
        aria-busy={rechecking || undefined}
      >
        {expandable ? (
          <SharedTooltipTrigger
            render={
              <ThreadDetailsControl
                variant="ghost"
                size="sm"
                aria-expanded={expanded}
                aria-controls={expanded ? listId : undefined}
                aria-busy={focusing || undefined}
                onClick={() => setExpandedKey(expanded ? null : problemsKey)}
                part={showCoverage ? "coverage" : "row"}
                multiline
                className="w-auto min-w-0 flex-auto"
              />
            }
            label={scopeTooltip}
            side="left"
            disabled={expanded}
          >
            {summary}
            <ChevronDownIcon
              className={cn("size-3.5 text-muted-foreground", !expanded && "-rotate-90")}
            />
          </SharedTooltipTrigger>
        ) : showSummary ? (
          <SharedTooltipTrigger
            render={<div tabIndex={0} className={cn(lockedRowClass, INK_INSET_FOCUS_RING)} />}
            label={scopeTooltip}
            side="left"
          >
            {summary}
          </SharedTooltipTrigger>
        ) : (
          <div className={lockedRowClass}>{summary}</div>
        )}
        {problems.length > 0 && !failedToRun && onAskBot ? (
          <ThreadDetailsControl
            part="meta"
            variant="ghost"
            className="ms-auto shrink-0"
            onClick={() => onAskBot(checksFixPrompt(problems))}
          >
            {!partial ? <MessageSquareIcon className="size-3.5" /> : null}
            {gt`Ask bot`}
          </ThreadDetailsControl>
        ) : null}
      </div>
      {failedToRun && (timedOut || onAskBot) ? (
        <div className="mx-2.5 mb-1 text-xs text-muted-foreground">
          {timedOut
            ? total === 0
              ? gt`No results came back in two minutes. Run ink check on this file to finish.`
              : gt`Ink returned ${{ count: total }} results. Run ink check on this file to finish.`
            : null}
          {onAskBot ? (
            <ThreadDetailsControl
              part="meta"
              variant="ghost"
              onClick={() =>
                useInkViewerStore
                  .getState()
                  .askInChat(
                    `Run ink check on ${modelKey ?? "the open model"} and report the results. Do not edit the design.`,
                  )
              }
            >
              {gt`Ask bot to run check`}
            </ThreadDetailsControl>
          ) : null}
        </div>
      ) : null}
      {expanded ? (
        <div id={listId} className="mx-2.5 my-1 flex flex-col gap-2 text-xs">
          {breakdown}
          {problems.length > 0 ? (
            <ul data-ink-checks-list="" className="flex flex-col gap-2">
              {problems.map((check) => {
                const key = check.id ?? inkCheckKey(check);
                const occurrence = occurrences.get(key) ?? 0;
                occurrences.set(key, occurrence + 1);
                const { name, detail } = checkCopy(check, gt);
                const label =
                  name || (check.status === "fail" ? gt`Check failed` : gt`Model warning`);
                const focusLabel = gt`${{ check: label }} · Show in 3D`;
                const canShow = check.id?.startsWith("require:")
                  ? check.witnessT == null
                    ? !!check.witnessPair
                    : withinMotionSpan(check.witnessT, motionRange)
                  : Boolean(check.part?.trim() || check.subsystem?.trim());
                return (
                  <li key={`${key}:${occurrence}`} className="flex items-start gap-1.5">
                    {check.status === "fail" ? (
                      <XCircleIcon className="mt-0.5 size-3.5 shrink-0 text-destructive-foreground" />
                    ) : (
                      <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" />
                    )}
                    <p className="min-w-0 flex-1 wrap-anywhere text-muted-foreground">
                      {name || !detail ? (
                        <span className="font-medium text-foreground/90">{label}</span>
                      ) : null}
                      {name && detail ? " · " : null}
                      {detail}
                    </p>
                    {onFocusCheck && canShow ? (
                      <SharedTooltipTrigger
                        render={
                          <ThreadDetailsControl
                            part="icon"
                            variant="ghost"
                            aria-label={focusLabel}
                            onClick={() => onFocusCheck(check)}
                          />
                        }
                        label={gt`Show in 3D`}
                        side="left"
                      >
                        <ScanSearchIcon className="size-3.5" />
                      </SharedTooltipTrigger>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function notRunLabel(count: number, gt: ReturnType<typeof useGT>) {
  return gt`${plural(
    { count },
    {
      one: gtPart`${{ count }} requirement not run`,
      other: gtPart`${{ count }} requirements not run`,
    },
  )}`;
}

function importedRequirementsLabel(count: number, gt: ReturnType<typeof useGT>) {
  return gt`${plural(
    { count },
    {
      one: gtPart`${{ count }} imported requirement not run`,
      other: gtPart`${{ count }} imported requirements not run`,
    },
  )}`;
}

function ChecksBreakdown({
  scope,
  skipped,
}: {
  readonly scope: InkQuickChecksScope;
  readonly skipped: readonly string[];
}) {
  const gt = useGT();
  const names: Record<InkCoveragePillar, string> = {
    clearance: gt`Clearance`,
    contacts: gt`Contacts`,
    attachments: gt`Attachments`,
    manufacturing: gt`Manufacturing`,
    sourcing: gt`Sourcing`,
  };
  const labels: Record<InkCoverageState, string> = {
    failed: gt`Failed`,
    warning: gt`Warnings`,
    incomplete: gt`Incomplete`,
    not_run: gt`Not run`,
    passed: gt`Passed`,
    not_applicable: gt`Not applicable`,
  };
  const groups = new Map<InkCoverageState, Set<string>>();
  const add = (state: InkCoverageState, name: string) => {
    if (!name) return;
    const group = groups.get(state) ?? new Set<string>();
    group.add(name);
    groups.set(state, group);
  };
  if (scope.coverage) {
    for (const key of Object.keys(names) as InkCoveragePillar[]) {
      add(scope.coverage[key].state, names[key]);
    }
  }
  for (const name of [...scope.notChecked, ...skipped]) {
    const key = name.trim().toLowerCase();
    add(
      "not_run",
      Object.hasOwn(names, key) ? names[key as InkCoveragePillar] : capitalize(checkText(name)),
    );
  }
  // The Run row counts local requirements. Only mixed files need a separate imported count.
  const showImported = scope.ownRequirementsNotRun > 0 && scope.importedRequirementsNotRun > 0;
  if (!groups.size && !scope.stopped && !showImported && !scope.notCheckedNote) return null;
  return (
    <span className="flex flex-col gap-1 wrap-anywhere">
      {scope.stopped ? <span>{gt`Stopped early`}</span> : null}
      {Array.from(groups, ([state, items]) => (
        <span key={state} className="flex gap-2">
          <span
            className={cn(
              "shrink-0 font-medium",
              state === "failed" && "text-destructive-foreground",
              state === "warning" && "text-warning-foreground",
            )}
          >
            {labels[state]}
          </span>
          <span className="opacity-80">{[...items].join(", ")}</span>
        </span>
      ))}
      {showImported ? (
        <span>{importedRequirementsLabel(scope.importedRequirementsNotRun, gt)}</span>
      ) : null}
      {scope.notCheckedNote ? (
        <span className="opacity-80">{checkText(scope.notCheckedNote)}</span>
      ) : null}
    </span>
  );
}

/** A tooltip of a few short lines: the first reads as the title, the rest quieter. */
function TooltipLines({ lines }: { readonly lines: readonly string[] }) {
  return (
    <span className="flex flex-col gap-0.5">
      {lines.map((line, index) => (
        <span key={line} className={index > 0 ? "opacity-75" : undefined}>
          {line}
        </span>
      ))}
    </span>
  );
}

const lockedEvidenceRowClass = cn(
  "flex items-center [&>svg]:size-4 [&>svg]:shrink-0",
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
);

/** A row's icon, label and meta, laid out like the quick checks row. */
function EvidenceRowContent({
  icon,
  label,
  meta,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly meta?: ReactNode;
}) {
  return (
    <>
      {icon}
      <span
        className={cn("min-w-0 flex-1 truncate tabular-nums", THREAD_DETAILS_PANEL_LABEL_CLASS)}
      >
        {label}
      </span>
      {meta}
    </>
  );
}

function RowMeta({ children }: { readonly children: ReactNode }) {
  return (
    <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
      {children}
    </span>
  );
}

/**
 * Offer a full run for open questions. A failed claim flies to its witness, an answer with gaps
 * says what it did not cover, and only a run that proved everything reads green.
 */
function InkRequirementsSummary({
  unfinished,
  modelKey,
  motionRange,
  requirements,
  scope,
  alone,
  overlays,
  onRun,
  onFocus,
}: {
  readonly unfinished: number;
  readonly modelKey: string | null;
  readonly motionRange: InkMotionSpan | null;
  readonly requirements: InkRequirementsState;
  readonly scope: InkQuickChecksScope;
  /** No quick-checks row is shown beside this one, so it must carry the caveat. */
  readonly alone: boolean;
  readonly overlays: readonly InkOverlaySummary[];
  readonly onRun: (() => void) | undefined;
  readonly onFocus: ((requirement: InkRequirementItem) => void) | undefined;
}) {
  const gt = useGT();
  const runControl = (label: string, icon: ReactNode) =>
    onRun ? (
      <SharedTooltipTrigger
        render={
          <ThreadDetailsControl
            part="meta"
            variant="ghost"
            className="shrink-0"
            data-ink-requirements-run=""
            onClick={onRun}
          />
        }
        label={gt`Check all requirements in the open file with a longer time limit.`}
        side="left"
      >
        {icon}
        {label}
      </SharedTooltipTrigger>
    ) : null;

  if (requirements.status === "ready" && requirements.report) {
    return (
      <InkRequirementsAnswer
        caveat={alone && scope.coverage === null}
        modelKey={modelKey}
        motionRange={motionRange}
        report={requirements.report}
        overlays={overlays}
        onFocus={onFocus}
      />
    );
  }

  let row: ReactNode;
  let action: ReactNode = null;
  /** The message is a sentence or two, so it takes the width and pushes its button below. */
  let wraps = false;
  if (requirements.status === "running") {
    row = <EvidenceRowContent icon={<Spinner tone="muted" />} label={gt`Running requirements…`} />;
  } else if (requirements.status === "error") {
    row = (
      <EvidenceRowContent
        icon={<AlertTriangleIcon className="text-warning-foreground" />}
        label={gt`Requirements didn't finish`}
      />
    );
    action = runControl(gt`Retry`, <RotateCcwIcon className="size-3.5" />);
  } else if (unfinished > 0) {
    wraps = true;
    row = (
      <span className="whitespace-normal text-xs text-muted-foreground">
        {scope.stopped ? gt`Time ran out.` : gt`Automatic check stopped.`}{" "}
        {unfinished === 1
          ? gt`1 requirement unfinished.`
          : gt`${{ count: unfinished }} requirements unfinished.`}
        {scope.ownRequirementsNotRun > unfinished
          ? ` ${notRunLabel(scope.ownRequirementsNotRun - unfinished, gt)}`
          : null}
      </span>
    );
    action = runControl(gt`Run all in this file`, <PlayIcon className="size-3 fill-current" />);
  } else if (scope.requirementsIncomplete || !scope.declaredKnown) {
    row = (
      <EvidenceRowContent
        icon={<CircleDotIcon className="text-muted-foreground/60" />}
        label={
          scope.requirementsIncomplete ? gt`Requirements incomplete` : gt`Requirements not run`
        }
      />
    );
    action = runControl(
      gt({ context: "verb, runs the requirements" })`Run`,
      <PlayIcon className="size-3 fill-current" />,
    );
  } else if (scope.ownRequirementsNotRun === 0 && scope.importedRequirementsNotRun > 0) {
    // Plain `ink require` only evaluates the open file's own requirements, so do not offer a dead Run.
    row = (
      <EvidenceRowContent
        icon={<CircleDotIcon className="text-muted-foreground/60" />}
        label={importedRequirementsLabel(scope.importedRequirementsNotRun, gt)}
      />
    );
  } else {
    row = (
      <EvidenceRowContent
        icon={<CircleDotIcon className="text-muted-foreground/60" />}
        label={notRunLabel(scope.ownRequirementsNotRun, gt)}
      />
    );
    action = runControl(
      gt({ context: "verb, runs the requirements" })`Run`,
      <PlayIcon className="size-3 fill-current" />,
    );
  }
  return (
    <div
      className={cn("flex min-w-0 items-center gap-1", wraps && "flex-wrap justify-end")}
      data-ink-requirements={requirements.status === "idle" ? "not-run" : requirements.status}
    >
      {requirements.status === "error" && requirements.error ? (
        <SharedTooltipTrigger
          render={<div tabIndex={0} className={cn(lockedEvidenceRowClass, INK_INSET_FOCUS_RING)} />}
          label={checkText(requirements.error)}
          side="left"
        >
          {row}
        </SharedTooltipTrigger>
      ) : (
        <div className={cn(lockedEvidenceRowClass, wraps && "h-auto min-h-8 py-1 sm:h-auto")}>
          {row}
        </div>
      )}
      {action}
    </div>
  );
}

/** A gap in an answer, as a short lowercase phrase. */
function gapPhrase(gap: InkRequirementsGap, gt: ReturnType<typeof useGT>): string {
  switch (gap.kind) {
    case "stopped":
      return gt`stopped early`;
    case "unanswered":
      return gt`${{ count: gap.count }} unanswered`;
    case "casesNotLoaded":
      return gt`${plural(
        { count: gap.count },
        {
          one: gtPart`${{ count: gap.count }} case not loaded`,
          other: gtPart`${{ count: gap.count }} cases not loaded`,
        },
      )}`;
    case "casesNotAllowed":
      return gt`${plural(
        { count: gap.count },
        {
          one: gtPart`${{ count: gap.count }} case not allowed`,
          other: gtPart`${{ count: gap.count }} cases not allowed`,
        },
      )}`;
    case "estimated":
      return gap.atOneValue
        ? gt`${plural(
            { count: gap.count },
            {
              "=1": "estimated at 1 pose",
              other: gtPart`${{ count: gap.count }} estimates at 1 pose`,
            },
          )}`
        : gt`${plural(
            { count: gap.count },
            {
              one: gtPart`${{ count: gap.count }} estimate`,
              other: gtPart`${{ count: gap.count }} estimates`,
            },
          )}`;
    case "atOneValue":
      return gt`${{ count: gap.count }} checked at 1 pose only`;
    case "leftOut":
      return gt`${plural(
        { count: gap.count },
        {
          one: gtPart`${{ count: gap.count }} item left out`,
          other: gtPart`${{ count: gap.count }} items left out`,
        },
      )}`;
    case "placementNotChecked":
      return gt`placement not checked`;
    case "notCheckedHere":
      return gt`${plural(
        { count: gap.count },
        {
          one: gtPart`${{ count: gap.count }} thing not checked`,
          other: gtPart`${{ count: gap.count }} things not checked`,
        },
      )}`;
    case "importedNotRun":
      return gt`${{ count: gap.count }} imported not run`;
    case "notProven":
      return gt`not proven`;
  }
}

const capitalize = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

function InkRequirementsAnswer({
  caveat,
  modelKey,
  motionRange,
  report,
  overlays,
  onFocus,
}: {
  /** Say beside a pass that this is not a full proof; nothing else on the card does. */
  readonly caveat: boolean;
  readonly modelKey: string | null;
  readonly motionRange: InkMotionSpan | null;
  readonly report: InkRequirementsReport;
  readonly overlays: readonly InkOverlaySummary[];
  readonly onFocus: ((requirement: InkRequirementItem) => void) | undefined;
}) {
  const gt = useGT();
  const summary = summarizeRequirements(report);
  const { failed, tone } = summary;
  const focusableFailed = failed.filter((item) => canFocusRequirement(item, overlays, motionRange));
  const failedKey = JSON.stringify([modelKey ?? "", ...focusableFailed.map((item) => item.name)]);
  // The failed claim last shown in 3D; another model or other failures start from the first.
  const [shown, setShown] = useState<{ readonly key: string; readonly index: number } | null>(null);
  if (shown !== null && shown.key !== failedKey) setShown(null);
  const shownIndex = shown !== null && shown.key === failedKey ? shown.index : -1;
  const nextIndex = focusableFailed.length > 0 ? (shownIndex + 1) % focusableFailed.length : -1;
  const next = focusableFailed[nextIndex] ?? null;
  const current =
    next && onFocus
      ? shownIndex >= 0
        ? (focusableFailed[shownIndex] ?? focusableFailed[0] ?? null)
        : (focusableFailed[0] ?? null)
      : (failed[0] ?? null);
  const answered = gt`${{ yes: summary.yes }}/${{ total: summary.total }} yes`;
  const phrases = summary.gaps.map((gap) => gapPhrase(gap, gt));

  const describe = (item: InkRequirementItem) =>
    [
      checkText(requirementReadout(item) ?? ""),
      item.witness ? gt`at ${{ point: formatWitness(item.witness) }} mm` : null,
      item.atWitnessParts.length > 0 ? item.atWitnessParts.map(checkPart).join(", ") : null,
    ].filter((part): part is string => Boolean(part));

  if (tone === "fail") {
    const failedLabel = gt`${plural(
      { count: failed.length },
      {
        one: gtPart`${{ count: failed.length }} requirement failed`,
        other: gtPart`${{ count: failed.length }} requirements failed`,
      },
    )}`;
    const label = phrases.length > 0 ? `${failedLabel} · ${phrases[0]}` : failedLabel;
    const content = (
      <EvidenceRowContent
        icon={<XCircleIcon className="text-destructive-foreground" />}
        label={label}
        meta={
          shownIndex >= 0 && focusableFailed.length > 1 ? (
            <RowMeta>
              {shownIndex + 1}/{focusableFailed.length}
            </RowMeta>
          ) : (
            <RowMeta>{answered}</RowMeta>
          )
        }
      />
    );
    const focusLabel = next
      ? focusableFailed.length > 1
        ? gt`${{ requirement: checkText(next.name) }} · Show in 3D (${{ index: nextIndex + 1 }} of ${{ count: focusableFailed.length }})`
        : gt`${{ requirement: checkText(next.name) }} · Show in 3D`
      : "";
    const gapTail = [
      ...phrases.map(capitalize),
      summary.unanswered.length > 0
        ? gt`Unanswered: ${{ names: summary.unanswered.map((item) => checkText(item.name)).join(", ") }}`
        : null,
    ].filter((part): part is string => Boolean(part));
    // Every failed requirement without a 3D witness stays visible alongside the focused one so
    // mixed spatial + numeric failures never hide non-spatial failures or their explanations.
    const secondaryFailed = (
      next && onFocus ? failed.filter((item) => !focusableFailed.includes(item)) : failed
    ).filter((item) => item !== current);
    const describeItem = (item: InkRequirementItem) => {
      if (item.witnessT !== undefined && item.detail) return [item.detail];
      const parts = describe(item);
      if (item.detail) parts.push(checkText(item.detail));
      return parts;
    };
    const secondarySummaryLine = (item: InkRequirementItem) =>
      [checkText(item.name), ...describeItem(item)].join(" · ");
    const currentDetails = current ? describeItem(current) : [];
    const currentFull = [current && checkText(current.name), ...currentDetails]
      .filter(Boolean)
      .join(" · ");
    const tooltipExtras = [...secondaryFailed.map(secondarySummaryLine), ...gapTail];
    const nonFocusableTooltip = [
      current ? checkText(current.name) : failedLabel,
      ...(current ? describeItem(current) : []),
      ...tooltipExtras,
    ];
    return (
      <>
        <div className="flex min-w-0 items-center gap-1" data-ink-requirements="fail">
          {next && onFocus ? (
            <SharedTooltipTrigger
              render={
                <ThreadDetailsControl
                  variant="ghost"
                  size="sm"
                  className="min-w-0 flex-1"
                  onClick={() => {
                    onFocus(next);
                    setShown({ key: failedKey, index: nextIndex });
                  }}
                />
              }
              label={<TooltipLines lines={[focusLabel, ...describeItem(next), ...tooltipExtras]} />}
              side="left"
            >
              {content}
            </SharedTooltipTrigger>
          ) : (
            <SharedTooltipTrigger
              render={
                <div tabIndex={0} className={cn(lockedEvidenceRowClass, INK_INSET_FOCUS_RING)} />
              }
              label={<TooltipLines lines={nonFocusableTooltip} />}
              side="left"
            >
              {content}
            </SharedTooltipTrigger>
          )}
        </div>
        {current ? (
          <InkClampedText
            full={currentFull}
            className="ms-9 me-2.5 mb-1 text-xs text-muted-foreground"
          >
            <span data-ink-requirements-detail="">
              <span className="font-medium text-foreground/80">{checkText(current.name)}</span>
              {currentDetails.length > 0 ? ` · ${currentDetails.join(" · ")}` : null}
            </span>
          </InkClampedText>
        ) : null}
        {secondaryFailed.map((item) => {
          const itemDetails = describeItem(item);
          return (
            <InkClampedText
              key={`${item.name}:${item.source ?? ""}:${item.detail ?? ""}`}
              full={secondarySummaryLine(item)}
              className="ms-9 me-2.5 mb-1 text-xs text-muted-foreground"
            >
              <span data-ink-requirements-detail="">
                <span className="font-medium text-foreground/80">{checkText(item.name)}</span>
                {itemDetails.length > 0 ? ` · ${itemDetails.join(" · ")}` : null}
              </span>
            </InkClampedText>
          );
        })}
      </>
    );
  }

  if (tone === "none") {
    return (
      <div className="flex min-w-0 items-center gap-1" data-ink-requirements="none">
        <div className={lockedEvidenceRowClass}>
          <EvidenceRowContent
            icon={<CircleDotIcon className="text-muted-foreground/60" />}
            label={gt`No requirements declared`}
          />
        </div>
      </div>
    );
  }

  const readout = [
    checkText(formatSpans(report.paramSpans) ?? ""),
    report.tSpan && !report.paramSpans.t ? formatSpans({ t: report.tSpan }) : null,
    reportAccuracy(report),
  ].filter((part): part is string => Boolean(part));

  if (tone === "pass") {
    const notes = caveat ? [gt`Not a full proof`, ...readout] : readout;
    return (
      <>
        <div className="flex min-w-0 items-center gap-1" data-ink-requirements="pass">
          <SharedTooltipTrigger
            render={
              <div tabIndex={0} className={cn(lockedEvidenceRowClass, INK_INSET_FOCUS_RING)} />
            }
            label={<TooltipLines lines={[gt`Every requirement proven`, ...notes]} />}
            side="left"
          >
            <EvidenceRowContent
              icon={<CheckIcon className="text-success-foreground" />}
              label={gt`All requirements proven`}
              meta={<RowMeta>{answered}</RowMeta>}
            />
          </SharedTooltipTrigger>
        </div>
        {notes.length > 0 ? (
          <p
            data-ink-requirements-detail=""
            className="ms-9 me-2.5 mb-1 text-xs text-muted-foreground tabular-nums"
          >
            {notes.join(" · ")}
          </p>
        ) : null}
      </>
    );
  }

  const label = capitalize(phrases.slice(0, 2).join(" · "));
  const details = [
    ...readout,
    summary.estimated.length > 0
      ? gt`Estimated: ${{ names: summary.estimated.map((item) => checkText(item.name)).join(", ") }}`
      : null,
    summary.unanswered.length > 0
      ? gt`Unanswered: ${{ names: summary.unanswered.map((item) => checkText(item.name)).join(", ") }}`
      : null,
    summary.leftOut.length > 0
      ? gt`Left out: ${{ items: summary.leftOut.map(checkText).join("; ") }}`
      : null,
    ...report.notCheckedHere.map(checkText),
  ].filter((part): part is string => Boolean(part));
  const tooltip = [
    gt`Not a proof: some requirements are estimated, sampled or unanswered`,
    ...phrases.map(capitalize),
    ...details,
  ];
  return (
    <>
      <div className="flex min-w-0 items-center gap-1" data-ink-requirements="scoped">
        <SharedTooltipTrigger
          render={<div tabIndex={0} className={cn(lockedEvidenceRowClass, INK_INSET_FOCUS_RING)} />}
          label={<TooltipLines lines={tooltip} />}
          side="left"
        >
          <EvidenceRowContent
            icon={<CircleDotIcon className="text-muted-foreground" />}
            label={label}
            meta={<RowMeta>{answered}</RowMeta>}
          />
        </SharedTooltipTrigger>
      </div>
    </>
  );
}
