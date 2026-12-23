import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "../../lib/utils";
import { INK_INSET_FOCUS_RING } from "../inkFocus";
import { InkPrinterArt } from "./InkPrinterArt";
import { busyStates, isKlipper, isPrusa, type Printer } from "./useInkPrinters";

const tones: Record<string, string> = {
  running: "bg-info",
  prepare: "bg-info",
  idle: "bg-success-foreground",
  finish: "bg-success-foreground",
  pause: "bg-warning-foreground",
  attention: "bg-warning-foreground",
  failed: "bg-destructive",
};

/**
 * Why a printer that looks ready must not start a print yet, and what to do about it. The server
 * refuses for the same reasons. `levels` is the leveling command the file to start runs itself.
 */
export function useStartHold(p: Printer | undefined, levels?: string): string | undefined {
  const gt = useGT();
  if (p?.state !== "idle" && p?.state !== "finish") return undefined;
  if (p.stillPaused)
    return gt`Klipper is still paused from an earlier print. Run CLEAR_PAUSE in Mainsail or Fluidd.`;
  if (p.needsLevel && p.needsLevel !== levels)
    return gt`Level the gantry before printing: run G28, then ${{ command: p.needsLevel }}, in Mainsail or Fluidd.`;
  if (p.levelUnknown)
    return gt`Klipper doesn’t report whether the gantry is level. Check ${{ section: `[${p.levelUnknown}]` }} is set up in printer.cfg.`;
  return p.hold;
}

/** A colored dot and the plain word for what the printer is doing. */
export function Status({
  printer: p,
  className,
  percent: withPercent = true,
}: {
  printer: Printer;
  className?: string;
  percent?: boolean;
}) {
  const gt = useGT();
  const label =
    p.state === "offline" && p.problem === "access"
      ? isKlipper(p.model)
        ? gt`API key rejected`
        : isPrusa(p.model)
          ? gt`Password rejected`
          : gt`Access code rejected`
      : ((
          {
            running: gt`Printing`,
            prepare: gt`Starting`,
            idle: gt`Ready`,
            finish: gt`Finished`,
            pause: gt`Paused`,
            attention: gt`Needs attention`,
            failed: gt`Failed`,
            offline: gt`Offline`,
            connecting: gt`Connecting…`,
          } as Record<string, string>
        )[p.state] ?? p.state);
  const percent = p.mc_percent === undefined ? undefined : Math.round(p.mc_percent);
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5 tabular-nums", className)}>
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", tones[p.state] ?? "bg-muted-foreground")}
      />
      <span className="wrap-anywhere">
        {label}
        {withPercent && busyStates.includes(p.state) && percent !== undefined
          ? ` · ${percent}%`
          : ""}
      </span>
    </span>
  );
}

export function Remaining({ minutes }: { minutes: number | undefined }) {
  const gt = useGT();
  if (minutes === undefined) return null;
  return (
    <span className="shrink-0 tabular-nums">
      {minutes >= 60
        ? gt`${{ hours: Math.floor(minutes / 60) }}h ${{ minutes: minutes % 60 }}m`
        : gt`${{ minutes }}m`}
    </span>
  );
}

export function Progress({ printer: p, className }: { printer: Printer; className?: string }) {
  const gt = useGT();
  const percent = Math.max(0, Math.min(p.mc_percent ?? 0, 100));
  return (
    <span
      role="progressbar"
      aria-label={gt`Print progress`}
      aria-valuenow={p.mc_percent === undefined ? undefined : Math.round(percent)}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn("block h-1 overflow-hidden rounded-full bg-foreground/8", className)}
    >
      <span
        className={cn(
          "block h-full rounded-full transition-[width] duration-700",
          p.state === "pause" ? "bg-warning-foreground" : "bg-info",
        )}
        style={{ width: percent + "%" }}
      />
    </span>
  );
}

/** One printer in the list: the machine, its name and state, and progress while a job runs. */
export function InkPrinterCard({ printer: p, open }: { printer: Printer; open: () => void }) {
  const gt = useGT();
  const busy = busyStates.includes(p.state);
  const offline = p.state === "offline";
  return (
    <li>
      <button
        type="button"
        onClick={open}
        className={cn(
          "flex w-full cursor-pointer items-center gap-3 py-2 ps-2 pe-3 text-start transition-colors hover:bg-accent/50",
          INK_INSET_FOCUS_RING,
        )}
      >
        <span
          className={cn(
            "grid size-14 shrink-0 place-items-center rounded-lg bg-linear-to-b from-muted/80 to-muted/25 ring-1 ring-border/40 ring-inset transition-[filter,opacity] dark:from-white/16 dark:to-white/6",
            offline && "opacity-55 grayscale",
          )}
        >
          <InkPrinterArt model={p.model} active={busy} className="size-12" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="line-clamp-2 wrap-anywhere text-sm font-medium text-foreground/90">
            {p.name}
          </span>
          <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <Status printer={p} />
            {busy && <Remaining minutes={p.mc_remaining_time} />}
            {(p.state === "idle" || p.state === "finish") && p.prepared && (
              <span className="font-medium text-info-foreground">{gt`Print ready`}</span>
            )}
          </span>
          {busy && <Progress printer={p} />}
        </span>
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </li>
  );
}
