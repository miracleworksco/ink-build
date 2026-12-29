import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  BookOpenIcon,
  BoxIcon,
  CableIcon,
  CheckIcon,
  CuboidIcon,
  DownloadIcon,
  DraftingCompassIcon,
  PrinterIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { Button, InlineButton } from "../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Skeleton } from "../components/ui/skeleton";
import { Spinner } from "../components/ui/spinner";
import { toastManager } from "../components/ui/toast";
import { ThreadDetailsControl } from "../components/chat/ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "../components/chat/threadDetailsPanelStyles";
import { resolveInkAssetUrl } from "./inkApi";
import { useCopied } from "./inkBuyHelpers";
import {
  exportCopyPath,
  orderExportOptions,
  primaryExportFile,
  type InkDrawingChoice,
  type InkExportKind,
  type InkExportOption,
  type InkExportOptions,
  type InkExportResult,
  type InkProjectArtifact,
} from "./inkExport.logic";
import {
  exportBlocked,
  exportOptionsOf,
  isCurrentExportScope,
  showsExportedSources,
  subscribeExportScopeChange,
  useInkExportStore,
  type InkExportOutcome,
  type InkExportOptionsState,
  type InkExportRun,
} from "./useInkExport";
import { INK_INSET_FOCUS_RING } from "./inkFocus";
import { InkClampedText } from "./InkClampedText";
import { useInkViewerStore } from "./viewer/viewerStore";

const KIND_ICON: Record<InkExportKind, LucideIcon> = {
  "gcode-3mf": PrinterIcon,
  "3mf": BoxIcon,
  stl: BoxIcon,
  step: CuboidIcon,
  drawing: DraftingCompassIcon,
};

const ROW = `${INK_INSET_FOCUS_RING} flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-start`;
const ROW_HOVER = "cursor-pointer hover:bg-black/[0.035] dark:hover:bg-white/[0.08]";

function GroupLabel({ children }: { readonly children: ReactNode }) {
  return (
    <h3 className="px-2 pt-1.5 pb-1 text-xs font-semibold text-muted-foreground select-none">
      {children}
    </h3>
  );
}

function RowText({ label, detail }: { readonly label: string; readonly detail?: string | null }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="text-sm font-medium wrap-anywhere text-foreground/85">{label}</span>
      {detail ? <span className="wrap-anywhere text-xs text-foreground/75">{detail}</span> : null}
    </span>
  );
}

/** A failure in plain words, or null when it reads like a crash trace rather than a reason. */
function plainExportReason(error: string): string | null {
  const text = error.trim();
  if (!text || /panicked|traceback|command failed|\.\w{1,4}:\d+|\n\s*at\s/i.test(text)) {
    return null;
  }
  const bare = text.replace(/^(error|fatal)\s*:\s*/i, "");
  return bare === text ? text : bare.charAt(0).toUpperCase() + bare.slice(1);
}

/** The first clause of a failure's plain reason, short enough for a toast. */
function shortExportReason(error: string): string | null {
  const clause =
    plainExportReason(error)
      ?.split(/[.;]\s+|\s+[—–]\s+/)[0]
      ?.trim() || null;
  if (!clause) return null;
  // A deep assembly path (e.g. 12 nested parts) would fill the toast before the explanation starts.
  const colonIdx = clause.indexOf(":");
  if (colonIdx > 0 && colonIdx + 1 < clause.length && /\s/.test(clause[colonIdx + 1]!)) {
    const prefix = clause.slice(0, colonIdx);
    const rest = clause.slice(colonIdx + 1).trimStart();
    if (rest && prefix.includes("/") && !/\s/.test(prefix)) {
      const segments = prefix.split("/").filter(Boolean);
      if (segments.length > 3 || prefix.length > 36) {
        return `…/${segments.at(-1)!}: ${rest}`;
      }
    }
  }
  return clause;
}

/** Hands a refused export to the bot with everything it needs to change the model. */
function exportFixPrompt(format: string, modelName: string | null, reason: string): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- prompts sent to an agent stay English
  return `The ${format} export of ${modelName ?? "the open model"} was refused: ${reason}\n\nDiagnose the failure first. Preserve the design intent and keep verification enabled. Fix the cause if possible, then export again to confirm.`;
}

function useExportWarning() {
  const gt = useGT();
  return ({ missingParts, coarseParts, drawing }: InkExportResult) => {
    const coarse = !drawing && missingParts.length === 0;
    const missing = drawing?.uncalledHoles.length
      ? drawing.uncalledHoles
      : coarse
        ? coarseParts.map((path) => path.split("/").at(-1)!)
        : missingParts;
    const [first] = missing;
    if (!first) return null;
    // Keep the instruction visible even for deeply nested parts and large assemblies.
    const characters = [...first];
    const name = characters.length > 40 ? `…${characters.slice(-39).join("")}` : first;
    const parts = missing.length > 1 ? `${name} (+${missing.length - 1})` : name;
    return {
      headline: drawing
        ? gt`Missing hole callouts · ${{ frames: parts }}`
        : coarse
          ? gt`Details finer than this mesh are lost on ${{ parts }}. Check thin walls and small gaps before printing.`
          : gt`The saved file is missing ${{ parts }}. Check the shape and thickness before printing.`,
      // The mesh notes already go through the coarse parts one by one.
      paths: coarse || parts === first ? null : missing.join(", "),
    };
  };
}

function BendTable({ drawing }: { readonly drawing: NonNullable<InkExportResult["drawing"]> }) {
  const gt = useGT();
  return (
    <details className="ps-9 pe-2 pb-1 text-xs text-muted-foreground">
      <summary
        className={cn(INK_INSET_FOCUS_RING, "cursor-pointer rounded-sm hover:text-foreground")}
      >{gt`Bend table`}</summary>
      <p className="py-1.5 leading-snug">{gt`Top view, millimetres from the lower left. Follow each arrow and bend the material on its left. Up is toward you. Rows are not a bend sequence.`}</p>
      <div className="max-h-36 overflow-auto">
        <table className="w-full text-start tabular-nums">
          <thead className="text-start [&_th]:text-start [&_th]:font-medium">
            <tr>
              <th scope="col">{gt`Start → end`}</th>
              <th scope="col">{gt`From flat`}</th>
              <th scope="col">{gt`Inside R`}</th>
            </tr>
          </thead>
          <tbody className="text-foreground/90">
            {drawing.bends.map(({ start_mm, end_mm, angle_deg, inside_radius_mm }) => (
              <tr
                key={`${start_mm.join(",")}:${end_mm.join(",")}:${angle_deg}:${inside_radius_mm}`}
                className="border-t border-border/60 [&_td]:py-1 [&_td]:pe-1"
              >
                <td>
                  <span className="whitespace-nowrap">{start_mm.join(", ")}</span> →{" "}
                  <span className="whitespace-nowrap">{end_mm.join(", ")}</span>
                </td>
                <td>
                  {angle_deg > 0
                    ? gt`${{ angle: angle_deg }}° up`
                    : gt`${{ angle: Math.abs(angle_deg) }}° down`}
                </td>
                <td>{inside_radius_mm}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** What a finished or failed run says under its row: where it went, or why it failed and what next. */
function RunNote({
  run,
  copied,
  onCopy,
  onRetry,
  onFix,
}: {
  readonly run: InkExportRun | undefined;
  readonly copied: boolean;
  readonly onCopy: (result: InkExportResult) => void;
  readonly onRetry: () => void;
  readonly onFix: (error: string) => void;
}) {
  const gt = useGT();
  const exportWarning = useExportWarning();
  const environmentId = useInkExportStore((store) => store.target?.environmentId ?? null);
  if (run?.status === "done") {
    const { files, warnings, drawing } = run.result;
    const angle =
      drawing?.projection === "first"
        ? gt`First angle`
        : drawing?.projection === "third"
          ? gt`Third angle`
          : null;
    const sheet = [drawing?.sheet, drawing?.scale, angle].filter(Boolean).join(" · ");
    const missing = exportWarning(run.result);
    return (
      <>
        <p className="flex min-w-0 flex-wrap items-center gap-1.5 ps-9 pe-2 pb-1 text-xs text-muted-foreground">
          <SharedTooltipTrigger
            render={
              <span
                tabIndex={0}
                className={cn(
                  INK_INSET_FOCUS_RING,
                  "min-w-0 cursor-help rounded-sm font-medium text-foreground/80",
                )}
              />
            }
            label={gt`${{ summary: run.result.summary }} in ${{ folder: run.result.relativeDir }}`}
            side="bottom"
          >
            {gt`Saved`}
          </SharedTooltipTrigger>
          <span aria-hidden>·</span>
          <InlineButton tone="muted" onClick={() => onCopy(run.result)}>
            {copied ? gt`Copied` : gt`Copy path`}
          </InlineButton>
          <span
            className={cn(
              "flex flex-wrap items-center gap-y-1",
              run.result.kind === "drawing" ? "w-full gap-x-3" : "gap-x-1.5",
            )}
          >
            {files.map((file) => {
              const href = resolveInkAssetUrl(environmentId, file.downloadUrl);
              if (!href) return null;
              const ext = file.name.split(".").at(-1)?.toUpperCase();
              let label = file.openInline ? gt`Open` : gt`Download`;
              if (run.result.kind === "drawing") {
                if (ext === "PDF" && file.openInline) label = gt`Open PDF`;
                if (ext === "PNG") label = gt`Download PNG`;
                if (ext === "SVG" && file.openInline) label = gt`Open SVG`;
                if (ext === "DXF") label = gt`Reference DXF`;
              }
              return (
                <span key={file.downloadUrl} className="inline-flex items-center gap-1.5">
                  {run.result.kind !== "drawing" && <span aria-hidden>·</span>}
                  <InlineButton
                    tone="muted"
                    render={
                      <a
                        href={href}
                        {...(file.openInline
                          ? { target: "_blank", rel: "noopener noreferrer" }
                          : { download: file.name })}
                      />
                    }
                  >
                    {label}
                  </InlineButton>
                </span>
              );
            })}
          </span>
        </p>
        {sheet && (
          <p className="ps-9 pe-2 pb-1 text-xs wrap-anywhere text-muted-foreground">{sheet}</p>
        )}
        {(missing || warnings.length > 0) && (
          <div
            role="status"
            className="space-y-1 ps-9 pe-2 pb-1 text-xs wrap-anywhere text-warning-foreground"
          >
            {missing && <p className="font-medium">{missing.headline}</p>}
            {(missing?.paths || warnings.length > 0) && (
              <ul
                aria-label={gt`Export warnings`}
                className="max-h-[var(--export-detail-height,8rem)] space-y-1 overflow-y-auto"
              >
                {missing?.paths && <li>{missing.paths}</li>}
                {warnings.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {run.result.meshNotes.length > 0 && (
          <details className="ps-9 pe-2 pb-1 text-xs text-muted-foreground">
            <summary
              className={cn(
                INK_INSET_FOCUS_RING,
                "cursor-pointer rounded-sm hover:text-foreground",
              )}
            >{gt`Mesh notes`}</summary>
            <ul className="max-h-32 space-y-1 overflow-y-auto pt-1 wrap-anywhere text-foreground/85">
              {run.result.meshNotes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </details>
        )}
        {drawing && drawing.bends.length > 0 && <BendTable drawing={drawing} />}
        {drawing && drawing.callouts.length > 0 && (
          <details className="ps-9 pe-2 pb-1 text-xs text-muted-foreground">
            <summary
              className={cn(
                INK_INSET_FOCUS_RING,
                "cursor-pointer rounded-sm hover:text-foreground",
              )}
            >{gt`Drawing callouts`}</summary>
            <ul className="max-h-32 space-y-1 overflow-y-auto pt-1 wrap-anywhere text-foreground/85">
              {drawing.callouts.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </details>
        )}
      </>
    );
  }
  if (run?.status === "failed") {
    // A refusal is the CLI's own explanation of the geometry; anything else only if it reads plainly.
    // "Class 2" is the STEP writer's word for a surface STEP has no exact form for.
    const inexact = run.refused && /\bClass 2\b/.test(run.error);
    const part = /^([^\s:]+):\s/.exec(run.error.trim())?.[1]?.split("/").at(-1);
    const reason = inexact
      ? part
        ? gt`STEP cannot hold a shape in ${{ part }} exactly. Export a mesh, or ask the bot to simplify it.`
        : gt`STEP cannot hold this shape exactly. Export a mesh, or ask the bot to simplify it.`
      : run.refused
        ? run.error.trim()
        : plainExportReason(run.error);
    return (
      <div className="flex min-w-0 flex-col items-start gap-0.5 ps-9 pe-2 pb-1 text-xs">
        <InkClampedText
          full={inexact ? run.error : (reason ?? "")}
          className="text-destructive-foreground"
        >
          {reason || gt`Export failed`}
        </InkClampedText>
        {run.refused ? (
          <InlineButton tone="muted" onClick={() => onFix(run.error)}>
            {gt`Ask bot to fix`}
          </InlineButton>
        ) : (
          <InlineButton tone="muted" onClick={onRetry}>
            {gt`Retry`}
          </InlineButton>
        )}
      </div>
    );
  }
  return null;
}

function ExportRow({
  option,
  run,
  copied,
  onRun,
  onCopy,
  onFix,
}: {
  readonly option: InkExportOption;
  readonly run: InkExportRun | undefined;
  readonly copied: boolean;
  readonly onRun: (kind: InkExportKind, choice?: InkDrawingChoice) => void;
  readonly onCopy: (result: InkExportResult) => void;
  readonly onFix: (kind: InkExportKind, error: string) => void;
}) {
  const gt = useGT();
  const Icon = KIND_ICON[option.id];
  const running = run?.status === "running";
  const blocked = !option.available;
  const [projection, setProjection] = useState<InkDrawingChoice["projection"]>(
    run?.choice?.projection ?? "third",
  );
  const icon = running ? (
    <Spinner size="md" />
  ) : run?.status === "done" ? (
    run.result.warnings.length ||
    run.result.missingParts.length ||
    run.result.coarseParts.length ||
    run.result.drawing?.uncalledHoles.length ? (
      <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
    ) : (
      <CheckIcon aria-hidden className="size-4 shrink-0 text-success-foreground" />
    )
  ) : (
    <Icon
      aria-hidden
      className={cn(
        "size-4 shrink-0",
        option.recommended && !blocked ? "text-foreground/80" : "text-muted-foreground",
      )}
    />
  );
  const drawingHint = gt`Use folded STEP for bent parts and a 1:1 cut-only DXF for flat parts.`;
  const row = (
    <button
      type="button"
      aria-disabled={blocked || running || undefined}
      aria-busy={running || undefined}
      data-recommended={option.recommended || undefined}
      data-export-kind={option.id}
      className={cn(
        ROW,
        blocked ? "cursor-default [&_svg]:opacity-60" : running ? "cursor-progress" : ROW_HOVER,
        option.recommended && !blocked && "bg-black/[0.03] dark:bg-white/[0.06]",
      )}
      onClick={() => {
        if (!blocked && !running) onRun(option.id);
      }}
    >
      {icon}
      <RowText
        label={option.label}
        detail={blocked && option.unavailableHint ? option.unavailableHint : option.detail}
      />
      <span
        className={cn(
          "text-xs text-foreground/75",
          option.id === "drawing" ? "max-w-1/2 text-end" : "shrink-0 font-mono",
        )}
      >
        {option.format}
      </span>
    </button>
  );
  return (
    // Leave a line of overlap between arrow steps and room for the next warning.
    <li className="min-w-0 has-[~li>[role=status]]:[--export-detail-height:3.5lh]">
      {option.drawingDpi && !blocked ? (
        <div data-export-kind="drawing" className="space-y-1.5 px-2 py-1.5">
          <div className="flex items-center gap-2.5">
            {icon}
            <SharedTooltipTrigger
              render={<span className="min-w-0 flex-1" />}
              label={drawingHint}
              side="left"
            >
              <RowText label={option.label} detail={gt`SVG · Reference DXF`} />
            </SharedTooltipTrigger>
            <select
              aria-label={gt`Projection`}
              className={cn(
                INK_INSET_FOCUS_RING,
                "h-7 max-w-2/3 cursor-pointer rounded-md border border-input bg-popover px-1 text-xs font-medium",
              )}
              disabled={running}
              value={projection}
              onChange={(e) => setProjection(e.currentTarget.value === "first" ? "first" : "third")}
            >
              <option value="first">{gt`First angle`}</option>
              <option value="third">{gt`Third angle`}</option>
            </select>
          </div>
          <div className="flex gap-1.5 ps-6.5">
            {(["pdf", "png"] as const).map((format) => (
              <Button
                key={format}
                size="compact"
                variant="outline"
                className="flex-1"
                aria-disabled={running || undefined}
                onClick={() => {
                  if (!running) onRun("drawing", { projection, format });
                }}
              >
                <DownloadIcon aria-hidden />
                {format === "pdf" ? "PDF" : gt`PNG · ${{ dpi: option.drawingDpi }} dpi`}
              </Button>
            ))}
          </div>
        </div>
      ) : blocked && option.unavailableHint ? (
        <SharedTooltipTrigger render={row} label={option.unavailableHint} side="left" />
      ) : option.id === "drawing" ? (
        <SharedTooltipTrigger render={row} label={drawingHint} side="left" />
      ) : (
        row
      )}
      <RunNote
        run={run}
        copied={copied}
        onCopy={onCopy}
        onRetry={() => onRun(option.id, run?.choice)}
        onFix={(error) => onFix(option.id, error)}
      />
    </li>
  );
}

function ArtifactRow({ artifact }: { readonly artifact: InkProjectArtifact }) {
  const Icon =
    artifact.kind === "wiring-sheet"
      ? CableIcon
      : artifact.kind === "drawing"
        ? DraftingCompassIcon
        : BookOpenIcon;
  const environmentId = useInkExportStore((store) => store.target?.environmentId ?? null);
  const href = resolveInkAssetUrl(environmentId, artifact.url) ?? artifact.url;
  return (
    <li className="min-w-0">
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        data-artifact-kind={artifact.kind}
        className={cn(ROW, ROW_HOVER)}
      >
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <RowText label={artifact.label} />
        <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </a>
    </li>
  );
}

/**
 * The Export popover's contents: fabrication formats (the bench printer's first) and the
 * project's generated sheets. Presentational, so every state renders without a server.
 */
export function InkExportList({
  state,
  runs,
  onRun,
  onFix,
  onReload,
  blocked = false,
}: {
  readonly state: InkExportOptionsState;
  readonly runs: Partial<Record<InkExportKind, InkExportRun>>;
  readonly onRun: (kind: InkExportKind, choice?: InkDrawingChoice) => void;
  /** Asks the bot to change the model so a refused export succeeds. */
  readonly onFix: (kind: InkExportKind, error: string) => void;
  readonly onReload: () => void;
  readonly blocked?: boolean;
}) {
  const gt = useGT();
  const { copied, copy } = useCopied();
  const target = useInkViewerStore((viewer) => viewer.engineState?.target);
  const value: InkExportOptions | null = exportOptionsOf(state);

  if (!value) {
    const settledRuns = (
      Object.entries(runs) as Array<[InkExportKind, InkExportRun | undefined]>
    ).filter(
      (entry): entry is [InkExportKind, Exclude<InkExportRun, { status: "running" }>] =>
        entry[1] !== undefined && entry[1].status !== "running",
    );
    const fallbackRuns =
      settledRuns.length > 0 ? (
        <ul className="flex flex-col gap-1 border-t border-border/65 pt-1.5">
          {settledRuns.map(([kind, entry]) => (
            <li key={kind} className="flex min-w-0 flex-col">
              <span className="truncate px-2 text-xs font-medium text-foreground/85">
                {entry.label ?? kind.toUpperCase()}
              </span>
              <RunNote
                run={entry}
                copied={copied === kind}
                onCopy={(result) => copy(kind, exportCopyPath(result))}
                onRetry={() => onRun(kind, entry.choice)}
                onFix={(error) => onFix(kind, error)}
              />
            </li>
          ))}
        </ul>
      ) : null;

    if (state.status === "error") {
      const reason = plainExportReason(state.error);
      return (
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-col items-start gap-1 p-2 text-xs">
            <div role="alert" className="w-full">
              <p className="font-medium">{gt`Couldn't load exports`}</p>
              {reason && (
                <InkClampedText full={reason} className="mt-1 text-muted-foreground">
                  {reason}
                </InkClampedText>
              )}
            </div>
            <InlineButton onClick={onReload}>{gt`Try again`}</InlineButton>
          </div>
          {fallbackRuns}
        </div>
      );
    }
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <div role="status" aria-label={gt`Loading`} aria-busy className="space-y-2 px-2 py-2">
          <Skeleton className="h-8" />
          <Skeleton className="h-8" />
          <Skeleton className="h-8" />
        </div>
        {fallbackRuns}
      </div>
    );
  }

  const options = orderExportOptions(value.options);
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      {options.length > 0 ? (
        <>
          <GroupLabel>
            {gt`Fabrication`}
            {target && target !== "root" && (
              <span className="wrap-anywhere text-foreground/85"> · {target}</span>
            )}
          </GroupLabel>
          <ul className="flex flex-col gap-0.5">
            {options.map((option) => (
              <ExportRow
                key={option.id}
                option={blocked ? { ...option, available: false } : option}
                run={runs[option.id]}
                copied={copied === option.id}
                onRun={onRun}
                onFix={onFix}
                onCopy={(result) => copy(option.id, exportCopyPath(result))}
              />
            ))}
          </ul>
        </>
      ) : (
        <p className="flex flex-wrap items-center justify-between gap-2 px-2 py-2 text-xs text-muted-foreground">
          <span>{gt`Exports need the ink CLI.`}</span>
          {state.status === "loading" ? (
            <Spinner tone="muted" />
          ) : (
            <InlineButton onClick={onReload}>{gt`Try again`}</InlineButton>
          )}
        </p>
      )}
      {value.artifacts.length > 0 ? (
        <>
          <div aria-hidden className="mx-2 my-1 h-px bg-border/65" />
          <GroupLabel>{gt`Project sheets`}</GroupLabel>
          <ul className="flex flex-col gap-0.5">
            {value.artifacts.map((artifact) => (
              <ArtifactRow key={artifact.id} artifact={artifact} />
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/**
 * The Model section's `Export…` row and its popover, wired to the export store. An export that
 * finishes while the popover is not on screen says so in a toast, so a long slice never ends in
 * silence; a failure's Retry or Ask bot to fix only ever acts on the model it failed for.
 */
export function InkExportControl() {
  const exportWarning = useExportWarning();
  const gt = useGT();
  const state = useInkExportStore((store) => store.options);
  const runs = useInkExportStore((store) => store.runs);
  const loadOptions = useInkExportStore((store) => store.loadOptions);
  const run = useInkExportStore((store) => store.run);
  const blocked = useInkViewerStore((viewer) => exportBlocked(viewer.engineState));
  const busy = Object.values(runs).some((entry) => entry?.status === "running");
  const [open, setOpen] = useState(false);
  const popoverShownRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a popover unmounted with its panel is no longer on screen, so a later export result must toast
  useEffect(
    () => () => {
      popoverShownRef.current = false;
    },
    [],
  );

  const optionOf = (kind: InkExportKind) =>
    exportOptionsOf(useInkExportStore.getState().options)?.options.find(
      (option) => option.id === kind,
    ) ?? null;

  const askToFix = (
    kind: InkExportKind,
    error: string,
    scopedModelName?: string | null,
    fallbackOption?: InkExportOption | null,
  ) => {
    const option = optionOf(kind) ?? fallbackOption ?? null;
    const runEntry = useInkExportStore.getState().runs[kind];
    const runModelName = runEntry?.status === "failed" ? (runEntry.modelName ?? null) : null;
    const modelName =
      scopedModelName ??
      runModelName ??
      exportOptionsOf(useInkExportStore.getState().options)?.modelName ??
      null;
    const format = option
      ? `${option.label} (${option.format})`
      : runEntry?.status === "failed" && runEntry.label && runEntry.format
        ? `${runEntry.label} (${runEntry.format})`
        : kind;
    const viewer = useInkViewerStore.getState();
    const target = viewer.engineState?.target;
    const subject =
      target && target !== "root" ? [modelName, target].filter(Boolean).join(" · ") : modelName;
    viewer.askInChat(exportFixPrompt(format, subject, error.trim()));
  };

  const report = (
    kind: InkExportKind,
    outcome: InkExportOutcome,
    startedOption: InkExportOption | null,
    choice?: InkDrawingChoice,
  ) => {
    if (outcome.status === "skipped") return;
    // Suppress only when the open popover is still showing the same model (either in the options
    // list or in the fallback runs area below a failed/loading refresh).
    const sameScope = isCurrentExportScope(outcome.scope);
    const liveOption = optionOf(kind);
    const hasLoadedList = exportOptionsOf(useInkExportStore.getState().options) !== null;
    if (popoverShownRef.current && sameScope && (liveOption !== null || !hasLoadedList)) return;
    const displayOption = sameScope ? (liveOption ?? startedOption) : startedOption;
    const label = displayOption?.label ?? null;
    if (outcome.status === "done") {
      // A completed export of another model can still be useful. Never announce a
      // superseded revision of the current file as saved.
      if (
        !sameScope &&
        outcome.scope.live.fileAbs &&
        outcome.scope.live.fileAbs === useInkViewerStore.getState().engineState?.fileAbs &&
        !showsExportedSources(outcome.scope)
      )
        return;
      const file = primaryExportFile(outcome.result);
      const missing = exportWarning(outcome.result);
      if (missing || outcome.result.warnings.length) {
        toastManager.add({
          type: "warning",
          title: file
            ? gt`${{ name: file.name }} saved with warnings`
            : gt`Export saved with warnings`,
          description: missing?.headline ?? gt`Check the saved file before printing.`,
        });
        return;
      }
      const summary =
        !sameScope && file ? `${file.name} · ${outcome.result.summary}` : outcome.result.summary;
      toastManager.add({
        type: "success",
        title: label ? gt`${{ format: label }} saved` : gt`Export saved`,
        description: gt`${{ summary }} in ${{ folder: outcome.result.relativeDir }}`,
      });
      return;
    }
    // A failure for a model the user has since left has nothing left to retry.
    const { scope } = outcome;
    if (!sameScope) return;
    let cleaned = false;
    let unsubscribe: () => void = () => undefined;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      unsubscribe();
    };
    const { error, refused } = outcome;
    const description = shortExportReason(error);
    const toastId = toastManager.add({
      type: "error",
      title: label ? gt`${{ format: label }} export failed` : gt`Export failed`,
      ...(description ? { description } : {}),
      onClose: cleanup,
      data: { onClose: cleanup },
      actionProps: {
        children: refused ? gt`Ask bot to fix` : gt`Retry`,
        onClick: () => {
          cleanup();
          toastManager.close(toastId);
          if (!isCurrentExportScope(scope)) return;
          if (refused) askToFix(kind, error, scope.live.modelName, displayOption);
          else runAndReport(kind, choice);
        },
      },
    });
    unsubscribe = subscribeExportScopeChange(() => {
      if (isCurrentExportScope(scope)) return;
      cleanup();
      toastManager.close(toastId);
    });
  };

  const runAndReport = (kind: InkExportKind, choice?: InkDrawingChoice) => {
    const startedOption = optionOf(kind);
    void run(kind, choice).then((outcome) => report(kind, outcome, startedOption, choice));
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        popoverShownRef.current = next;
        if (next) void loadOptions();
      }}
    >
      <PopoverTrigger
        render={<ThreadDetailsControl variant="ghost" size="sm" data-ink-export-trigger />}
      >
        {busy ? (
          <Spinner size="md" tone="muted" className="shrink-0" />
        ) : (
          <DownloadIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
        )}
        <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>{gt`Export…`}</span>
      </PopoverTrigger>
      <PopoverPopup
        data-ink-solid-surface=""
        dynamicHeight
        side="left"
        align="start"
        sideOffset={14}
        padding="compact"
        className="w-80 max-w-[calc(100vw-2rem)]"
        aria-label={gt`Export`}
      >
        <InkExportList
          blocked={blocked}
          state={state}
          runs={runs}
          onRun={runAndReport}
          onFix={(kind, error) => {
            setOpen(false);
            popoverShownRef.current = false;
            askToFix(kind, error);
          }}
          onReload={() => void loadOptions()}
        />
      </PopoverPopup>
    </Popover>
  );
}
