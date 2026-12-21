import { AlertTriangleIcon, CircleDotIcon, XCircleIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";
import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";

import { cn } from "../lib/utils";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Spinner } from "../components/ui/spinner";
import { ThreadDetailsSection } from "../components/chat/ThreadDetailsSection";
import {
  defaultFlowPresentation,
  isFlowOverlay,
  overlayReadout,
  overlaySwitcherOptions,
  type InkFlowPresentation,
  type InkOverlayChoice,
  type InkOverlaySummary,
  type InkStudyDescriptor,
} from "./inkOverlays.logic";
import { InkClampedText } from "./InkClampedText";
import { checkText } from "./inkChecks.logic";
import { INK_INSET_FOCUS_RING } from "./inkFocus";

const MAX_WITNESS_ROWS = 5;

type OverlayWitness = NonNullable<InkOverlaySummary["witnesses"]>[number];
type WitnessTone = readonly [className: string, icon: typeof CircleDotIcon];

const WITNESS_TONES: Partial<Record<OverlayWitness["severity"], WitnessTone>> = {
  error: ["text-destructive-foreground", XCircleIcon],
  warning: ["text-warning-foreground", AlertTriangleIcon],
};
const NEUTRAL_WITNESS: WitnessTone = ["text-muted-foreground", CircleDotIcon];

/** Clickable witness rows under an overlay; `flow` rows (probes, not findings) stay neutral. */
function OverlayWitnessList({
  overlayId,
  witnesses,
  onFocusWitness,
  flow = false,
  rowNav,
}: {
  readonly overlayId: string;
  readonly witnesses: readonly OverlayWitness[];
  readonly onFocusWitness: (overlayId: string, witnessId: string) => void;
  readonly flow?: boolean;
  /** Joins each row to the Overlays toolbar's arrow-key navigation. */
  readonly rowNav?: (rowId: string) => OverlayRowNavProps;
}) {
  return (
    <ul className={cn("flex flex-col", flow && "mt-1 text-xs")}>
      {witnesses.map((witness) => {
        const [tone, Icon] = (!flow && WITNESS_TONES[witness.severity]) || NEUTRAL_WITNESS;
        const row = (
          <button
            type="button"
            {...rowNav?.(`witness:${overlayId}:${witness.id}`)}
            onClick={() => onFocusWitness(overlayId, witness.id)}
            className={cn(
              "flex w-full min-w-0 items-start gap-2 rounded-lg py-1 text-left hover:bg-accent/60",
              INK_INSET_FOCUS_RING,
              flow ? "px-2.5" : "pr-2.5 pl-5",
            )}
          >
            <span
              aria-hidden
              className={cn("flex h-4 shrink-0 items-center [&>svg]:size-3.5", tone)}
            >
              <Icon />
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 wrap-anywhere text-pretty",
                flow ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {witness.label}
            </span>
          </button>
        );
        return (
          <li key={witness.id} className="min-w-0">
            {witness.detail && witness.detail !== witness.label ? (
              <SharedTooltipTrigger render={row} label={witness.detail} side="left" />
            ) : (
              row
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface OverlayRowNavProps {
  readonly "data-overlay-row": string;
  readonly "data-overlay-follow"?: string;
  readonly tabIndex: 0 | -1;
  readonly onFocus: (event: FocusEvent<HTMLButtonElement>) => void;
  readonly onBlur: (event: FocusEvent<HTMLButtonElement>) => void;
}

/**
 * Arrows, Home and End move between the Overlays rows, the toolbar's one tab stop. They only move
 * focus (Space or Enter chooses) because choosing an unsolved study starts a solve.
 */
function moveOverlayRowFocus(event: KeyboardEvent<HTMLDivElement>) {
  const delta =
    event.key === "ArrowDown" || event.key === "ArrowRight"
      ? 1
      : event.key === "ArrowUp" || event.key === "ArrowLeft"
        ? -1
        : 0;
  if (delta === 0 && event.key !== "Home" && event.key !== "End") return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-overlay-row]")];
  const at = rows.findIndex((row) => row === document.activeElement);
  if (at < 0) return;
  event.preventDefault();
  const to =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? rows.length - 1
        : (at + delta + rows.length) % rows.length;
  rows[to]?.focus();
}

/**
 * None, each loaded overlay, then each unsolved study; one row is shown in 3D at a time, and
 * choosing the shown row again turns it off.
 */
export function InkModelOverlaysSection({
  modelOpen,
  overlays,
  studies,
  activeOverlayIds,
  busyOverlayKey,
  flowPresentationByOverlay,
  onSelectOverlay,
  onSetFlowPresentation,
  onFocusWitness,
}: {
  readonly modelOpen: boolean;
  readonly overlays: readonly InkOverlaySummary[];
  readonly studies: readonly InkStudyDescriptor[];
  readonly activeOverlayIds: readonly string[];
  readonly busyOverlayKey: string | null;
  readonly flowPresentationByOverlay: Readonly<Record<string, InkFlowPresentation>>;
  readonly onSelectOverlay: (choice: InkOverlayChoice) => void;
  readonly onSetFlowPresentation?: (overlayId: string, mode: InkFlowPresentation) => void;
  readonly onFocusWitness?: (overlayId: string, witnessId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const options = overlaySwitcherOptions(overlays, studies, m, modelOpen);
  const rowClass = (active: boolean) =>
    cn(
      "flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2.5 py-1.5 text-left",
      INK_INSET_FOCUS_RING,
      active
        ? "font-medium text-foreground"
        : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
    );

  const activeFlowOverlay =
    options.find(
      (option) =>
        option.overlay !== null &&
        activeOverlayIds.includes(option.overlay.id) &&
        isFlowOverlay(option.overlay),
    )?.overlay ?? null;
  const activeFlowMode = activeFlowOverlay
    ? (flowPresentationByOverlay[activeFlowOverlay.id] ??
      defaultFlowPresentation(activeFlowOverlay))
    : null;

  const showNone = busyOverlayKey !== null || overlays.length > 0 || studies.length > 0;
  const noneChecked = activeOverlayIds.length === 0 && busyOverlayKey === null;
  const shownWitnesses = (option: (typeof options)[number]) =>
    option.overlay &&
    activeOverlayIds.includes(option.overlay.id) &&
    onFocusWitness &&
    !isFlowOverlay(option.overlay)
      ? (option.overlay.witnesses ?? [])
          .filter((w) => w.severity === "error" || w.severity === "warning")
          .toSorted((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1))
          .slice(0, MAX_WITNESS_ROWS)
      : [];

  // One tab stop: keyed by each rendered row's unique key so two overlays from one study never
  // share tabIndex=0. Focus still follows an unsolved study onto its replacement overlay via
  // `data-overlay-follow` (option.rowId).
  const [rovingRowKey, setRovingRowKey] = useState<string | null>(null);
  const rowKeys = [
    ...(showNone ? ["none"] : []),
    ...options.flatMap((option) => [
      option.key,
      ...shownWitnesses(option).map((w) => `witness:${option.overlay?.id}:${w.id}`),
    ]),
  ];
  const tabStopRowKey =
    rovingRowKey !== null && rowKeys.includes(rovingRowKey)
      ? rovingRowKey
      : !showNone
        ? "verify"
        : noneChecked
          ? "none"
          : (options.find(
              (option) => option.overlay !== null && activeOverlayIds.includes(option.overlay.id),
            )?.key ?? "none");

  // The focused row, so focus can follow a study whose row the solved overlay's row replaces.
  const toolbarRef = useRef<HTMLDivElement>(null);
  const focusedRowRef = useRef<{
    readonly key: string;
    readonly followId: string | undefined;
    readonly element: HTMLElement;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus onto the row that replaced the focused one (a study solving into its overlay) so it never drops to the page body
  useLayoutEffect(() => {
    const focused = focusedRowRef.current;
    if (!focused || focused.element.isConnected) return;
    focusedRowRef.current = null;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const replacement =
      toolbarRef.current?.querySelector<HTMLElement>(
        `[data-overlay-row="${CSS.escape(focused.key)}"]`,
      ) ??
      (focused.followId
        ? toolbarRef.current?.querySelector<HTMLElement>(
            `[data-overlay-follow="${CSS.escape(focused.followId)}"]`,
          )
        : null);
    replacement?.focus();
  });

  const rowNav = (rowKey: string, followId?: string): OverlayRowNavProps => ({
    "data-overlay-row": rowKey,
    ...(followId ? { "data-overlay-follow": followId } : {}),
    tabIndex: rowKey === tabStopRowKey ? 0 : -1,
    onFocus: (event) => {
      focusedRowRef.current = { key: rowKey, followId, element: event.currentTarget };
      setRovingRowKey(rowKey);
    },
    onBlur: (event) => {
      const element = event.currentTarget;
      // A row that leaves the page keeps its claim; focus moved elsewhere by the user drops it.
      queueMicrotask(() => {
        if (element.isConnected && focusedRowRef.current?.element === element) {
          focusedRowRef.current = null;
        }
      });
    },
  });

  return (
    <ThreadDetailsSection
      headingId="ink-model-overlays-heading"
      title={gt`Overlays`}
      // Grows with studies and witnesses, so the card scrolls it rather than dropping density.
      data-ink-overlays-panel
    >
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-orientation="vertical"
        aria-labelledby="ink-model-overlays-heading"
        onKeyDown={moveOverlayRowFocus}
      >
        <ul className="flex flex-col text-xs">
          {showNone ? (
            <li className="min-w-0">
              <button
                type="button"
                aria-pressed={noneChecked}
                {...rowNav("none")}
                onClick={() => onSelectOverlay({ kind: "none" })}
                className={rowClass(noneChecked)}
              >
                <span className="min-w-0 flex-1 wrap-anywhere">{gt`None`}</span>
              </button>
            </li>
          ) : null}
          {options.map((option) => {
            const active = option.overlay !== null && activeOverlayIds.includes(option.overlay.id);
            const busy = option.rowId === busyOverlayKey;
            const verify = option.rowId === "verify";
            const readout =
              (active || verify) && option.overlay ? overlayReadout(option.overlay, m) : null;
            const detail = verify && option.overlay?.title ? checkText(option.overlay.title) : null;
            const witnesses = shownWitnesses(option);
            const overlayId = option.overlay?.id ?? null;
            return (
              <li key={option.key} className="min-w-0">
                <button
                  type="button"
                  aria-pressed={option.choice.kind === "verify" ? undefined : active}
                  aria-label={option.choice.kind === "verify" ? gt`Run Verify` : undefined}
                  aria-busy={busy || undefined}
                  {...rowNav(option.key, option.rowId)}
                  // A pressed row is a toggle: choosing it again puts the plain model back.
                  onClick={() => onSelectOverlay(active ? { kind: "none" } : option.choice)}
                  className={rowClass(active)}
                >
                  <span className="min-w-0 flex-auto wrap-anywhere">{option.label}</span>
                  {busy ? (
                    <span className="flex min-w-0 items-center gap-1 wrap-anywhere font-normal text-foreground">
                      <Spinner size="xs" />
                      {verify ? gt`Running Verify…` : gt`Solving…`}
                    </span>
                  ) : readout ? (
                    <span className="min-w-0 wrap-anywhere font-normal text-foreground/75 tabular-nums">
                      {readout}
                    </span>
                  ) : null}
                </button>
                {detail && detail !== option.label ? (
                  <InkClampedText
                    full={detail}
                    className="mx-2.5 mb-1 text-xs text-muted-foreground"
                  >
                    {detail}
                  </InkClampedText>
                ) : null}
                {witnesses.length > 0 && overlayId && onFocusWitness ? (
                  <OverlayWitnessList
                    overlayId={overlayId}
                    witnesses={witnesses}
                    onFocusWitness={onFocusWitness}
                    rowNav={rowNav}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
      {activeFlowOverlay && activeFlowMode && onSetFlowPresentation ? (
        <div className="mt-1 border-t border-border/50 pt-2 pb-1">
          <div className="px-2.5">
            <div
              role="group"
              aria-label={gt`Flow view`}
              className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,5.5rem),1fr))] rounded-md bg-muted p-0.5 text-2xs ring-1 ring-border/60"
            >
              {(
                [
                  ["streamlines", gt`Streamlines`],
                  ["slice", gt`Cut plane`],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={activeFlowMode === mode}
                  onClick={() => onSetFlowPresentation(activeFlowOverlay.id, mode)}
                  className={cn(
                    INK_INSET_FOCUS_RING,
                    "rounded-sm px-2 py-1 text-center wrap-anywhere transition-colors",
                    activeFlowMode === mode
                      ? "bg-background font-medium text-foreground shadow-2xs ring-1 ring-border/80"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {onFocusWitness && (activeFlowOverlay.witnesses?.length ?? 0) > 0 ? (
            <OverlayWitnessList
              flow
              overlayId={activeFlowOverlay.id}
              witnesses={activeFlowOverlay.witnesses!.slice(0, MAX_WITNESS_ROWS)}
              onFocusWitness={onFocusWitness}
            />
          ) : null}
        </div>
      ) : null}
    </ThreadDetailsSection>
  );
}
