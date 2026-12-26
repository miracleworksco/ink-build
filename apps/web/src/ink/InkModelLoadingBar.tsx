import { part as gtPart, plural, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { cn } from "../lib/utils";
import {
  resolveStageLoadingPresentation,
  stabilizeStageLoadingPresentation,
  type InkBuildProgress,
  type InkStageLoadingMode,
  type InkStageLoadingPresentation,
} from "./inkModelLoading.logic";
import { INK_STAGE_X } from "./viewer/stageFrame";

/** Builds that finish inside this window never show the bar, so fast rebuilds don't flash. */
const DEFAULT_LOADING_GRACE_MS = 180;

export interface InkModelLoadingBarProps {
  /** True while the 3D viewer is shown (the chat minimized). */
  readonly visible: boolean;
  readonly modelName: string | null;
  readonly building: boolean;
  readonly refining: boolean;
  /** The model on screen is as another version of the app last drew it. */
  readonly older?: boolean;
  readonly buildProgress: InkBuildProgress | null;
  readonly loadingBundle: boolean;
  readonly hasVisibleScene: boolean;
  readonly graceDelayMs?: number;
}

/**
 * Model loading feedback on the 3D viewer: a centered glass card while there is nothing to look at
 * yet, and a quiet pill below the tools while a visible model rebuilds or refines. Never takes pointer
 * input, so orbit and pan on the canvas keep working underneath it.
 */
export function InkModelLoadingBar({
  visible,
  modelName,
  building,
  refining,
  older = false,
  buildProgress,
  loadingBundle,
  hasVisibleScene,
  graceDelayMs = DEFAULT_LOADING_GRACE_MS,
}: InkModelLoadingBarProps) {
  const rawPresentation = resolveStageLoadingPresentation({
    building,
    refining,
    buildProgress,
    loadingBundle,
    hasVisibleScene,
  });
  const [highWater, setHighWater] = useState<{
    readonly modelName: string | null;
    readonly presentation: InkStageLoadingPresentation;
  } | null>(null);
  const prevForModel =
    highWater !== null && highWater.modelName === modelName ? highWater.presentation : null;
  const presentation = stabilizeStageLoadingPresentation(prevForModel, rawPresentation);
  if (presentation.mode === "idle") {
    if (highWater !== null) setHighWater(null);
  } else if (
    highWater === null ||
    highWater.modelName !== modelName ||
    highWater.presentation.mode !== presentation.mode ||
    highWater.presentation.stage !== presentation.stage ||
    highWater.presentation.determinate !== presentation.determinate ||
    highWater.presentation.done !== presentation.done ||
    highWater.presentation.total !== presentation.total
  ) {
    setHighWater({ modelName, presentation });
  }
  const mode: InkStageLoadingMode = visible ? presentation.mode : "idle";
  const immediate = graceDelayMs <= 0;

  // The mode whose grace period has elapsed; null until something has been on screen.
  const [revealed, setRevealed] = useState<InkStageLoadingMode | null>(null);
  if (mode === "idle" && revealed !== null) setRevealed(null);
  // Already showing feedback: swap blocking <-> refining in place rather than waiting again.
  if (mode !== "idle" && revealed !== null && revealed !== mode) setRevealed(mode);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Grace timer: reveal the bar only once loading outlasts graceDelayMs; cleared when loading ends or on unmount.
  useEffect(() => {
    if (mode === "idle" || revealed !== null || graceDelayMs <= 0) return;
    const timeout = window.setTimeout(() => setRevealed(mode), graceDelayMs);
    return () => window.clearTimeout(timeout);
  }, [graceDelayMs, mode, revealed]);

  if (mode === "idle" || (!immediate && revealed === null)) return null;
  if (mode === "blocking") {
    return <BlockingCard presentation={presentation} modelName={modelName} />;
  }
  return <RefiningPill presentation={presentation} older={older} />;
}

function BlockingCard({
  presentation,
  modelName,
}: {
  readonly presentation: InkStageLoadingPresentation;
  readonly modelName: string | null;
}) {
  const gt = useGT();
  const name = modelName?.trim() || null;
  const label =
    presentation.stage === "preparing"
      ? gt`Preparing 3D viewer…`
      : presentation.stage === "parsing"
        ? name
          ? gt`Reading ${{ model: name }}…`
          : gt`Reading model…`
        : presentation.stage === "refining"
          ? name
            ? gt`Refining ${{ model: name }}…`
            : gt`Refining model…`
          : name
            ? gt`Building ${{ model: name }}…`
            : gt`Building model…`;
  const { done, total } = presentation;
  const counter =
    presentation.determinate && done !== null && total !== null
      ? gt`${plural(
          { count: total },
          {
            one: gtPart`${{ done }} / ${{ count: total }} part`,
            other: gtPart`${{ done }} / ${{ count: total }} parts`,
          },
        )}`
      : null;

  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-y-0 z-20 flex items-center justify-center px-6",
        INK_STAGE_X,
      )}
    >
      <div
        data-ink-loading-bar="blocking"
        data-ink-loading-determinate={presentation.determinate ? "true" : "false"}
        className="ink-loading-card surface-glass pointer-events-none flex w-full max-w-md flex-col gap-2.5 rounded-2xl border border-foreground/20 px-4 py-3 shadow-sm"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="min-w-0 text-sm text-balance wrap-anywhere font-medium text-foreground">
            {label}
          </span>
          {counter ? (
            <span className="min-w-0 text-xs wrap-anywhere text-foreground/80 tabular-nums">
              {counter}
            </span>
          ) : null}
        </div>
        <ProgressTrack
          presentation={presentation}
          label={label}
          counter={counter}
          className="h-1.5 w-full bg-foreground/[0.10] dark:bg-foreground/[0.14]"
        />
      </div>
    </div>
  );
}

function RefiningPill({
  presentation,
  older,
}: {
  readonly presentation: InkStageLoadingPresentation;
  readonly older: boolean;
}) {
  const gt = useGT();
  // Each save restarts the count. Keep the label steady over the previous model
  // until a preview of this build is visible, while retaining accessible progress.
  const rebuilding = older || presentation.stage === "rebuilding";
  const label = older
    ? gt`An earlier picture. Rebuilding…`
    : rebuilding
      ? gt`Rebuilding…`
      : presentation.stage === "settling"
        ? gt`Settling wires…`
        : gt`Loading full model…`;
  const { done, total } = presentation;
  const counter =
    presentation.determinate && done !== null && total !== null
      ? gt`${{ done }} / ${{ total }}`
      : null;

  return (
    <div
      data-ink-loading-bar="refining"
      data-ink-loading-determinate={presentation.determinate ? "true" : "false"}
      className="ink-loading-pill surface-glass pointer-events-none flex items-center gap-2.5 rounded-full border border-foreground/20 px-3 py-1.5 text-xs shadow-sm"
    >
      <ProgressTrack
        presentation={presentation}
        label={label}
        counter={counter}
        className={
          rebuilding
            ? "sr-only absolute"
            : "h-1 w-12 bg-foreground/[0.14] dark:bg-foreground/[0.22]"
        }
      />
      <span className="text-foreground/85">{label}</span>
      {!rebuilding && counter ? (
        <span className="text-xs text-foreground/80 tabular-nums">{counter}</span>
      ) : null}
    </div>
  );
}

function ProgressTrack({
  presentation,
  label,
  counter,
  className,
}: {
  readonly presentation: InkStageLoadingPresentation;
  readonly label: string;
  readonly counter: string | null;
  readonly className: string;
}) {
  const percent =
    presentation.determinate && presentation.fraction !== null
      ? presentation.fraction === 1
        ? 100
        : Math.min(99, Math.round(presentation.fraction * 100))
      : null;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuetext={counter ?? undefined}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      className={cn("relative shrink-0 overflow-hidden rounded-full", className)}
    >
      {percent !== null ? (
        <div
          className="ink-loading-fill h-full rounded-full transition-[width] duration-150 ease-out motion-reduce:transition-none"
          style={{ width: `${(presentation.fraction ?? 0) * 100}%` }}
        />
      ) : (
        <div className="ink-loading-sweep absolute inset-y-0 left-0 w-2/5 rounded-full" />
      )}
    </div>
  );
}
