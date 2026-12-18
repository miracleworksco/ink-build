import { useGT } from "gt-react";
import { useState } from "react";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { INK_INSET_FOCUS_RING } from "../inkFocus";
import type { Printer, Spool } from "./useInkPrinters";

type Translate = ReturnType<typeof useGT>;

const spoolKey = (s: Pick<Spool, "ams" | "tray">) => s.ams + "-" + s.tray;
/**
 * Whether this spool is feeding now. 255 means none; dual-nozzle machines also use it for the
 * right holder, which this cannot tell apart.
 */
const feeding = (s: Spool, p: Printer) =>
  p.tray_now !== 255 && (s.ams < 128 ? s.ams * 4 + s.tray : s.ams) === p.tray_now;

/** Loaded spools, only on printers with an AMS: an external holder alone offers no choice. */
export function amsSpools(p: Printer | undefined): Spool[] {
  return p?.spools?.some((s) => s.ams < 254) ? p.spools : [];
}
/** The spools a print may name. None on machines where the server does not offer the choice. */
function pickableSpools(p: Printer | undefined): Spool[] {
  return p?.spoolPick ? amsSpools(p) : [];
}

/** `A1 · PLA Matte · 80%`, the way the printer's own screen names the slot. */
function spoolLabel(s: Spool, gt: Translate) {
  const slot =
    s.slot === "Ext L"
      ? gt`External left`
      : s.slot === "Ext R"
        ? gt`External right`
        : s.slot === "Ext"
          ? gt`External`
          : s.slot;
  const kind =
    s.name && s.name.toUpperCase().includes(s.material.toUpperCase())
      ? s.name
      : [s.material, s.name].filter(Boolean).join(" ");
  return [slot, kind, s.remain === undefined ? null : `${s.remain}%`].filter(Boolean).join(" · ");
}

/** Whether a spool holds something other than what the print was sliced for. */
const mismatched = (s: Spool | undefined, material: string | undefined) =>
  s !== undefined && material !== undefined && s.material.toLowerCase() !== material.toLowerCase();

/**
 * The spool to offer first, only one that holds the sliced material: the one feeding now, else
 * any. Where the material is unknown, the one feeding now. Otherwise the person picks.
 */
function defaultSpool(p: Printer | undefined, material: string | undefined) {
  const spools = pickableSpools(p);
  const now = p && spools.find((s) => feeding(s, p));
  if (material === undefined) return now;
  return [now, ...spools].find((s) => s && !mismatched(s, material));
}

/**
 * The spool a print will use: the person's pick, else {@link defaultSpool}. `missing` when the
 * printer offers a choice and nothing suitable is picked yet.
 */
export function useSpoolChoice(p: Printer | undefined, material: string | undefined) {
  const [picked, setPicked] = useState("");
  const spools = pickableSpools(p);
  const spool = spools.find((s) => spoolKey(s) === picked) ?? defaultSpool(p, material);
  return {
    spool,
    missing: spools.length > 0 && !spool,
    pick: (s: Spool | null) => setPicked(s ? spoolKey(s) : ""),
    /** What the server checks the pick against, so a spool swapped meanwhile sends nothing. */
    request: spool
      ? {
          spool: {
            ams: spool.ams,
            tray: spool.tray,
            material: spool.material,
            color: spool.colors[0],
          },
        }
      : {},
  };
}

/** The confirm dialog's second line: the spool, and the material when it differs from the slice. */
export function spoolCheck(s: Spool | undefined, material: string | undefined, gt: Translate) {
  if (!s) return gt`Check the plate, nozzle and filament first.`;
  const line = gt`Prints with ${{ spool: spoolLabel(s, gt) }}. Check the plate and nozzle first.`;
  return material !== undefined && mismatched(s, material)
    ? line + "\n" + gt`Sliced for ${{ material: material.toUpperCase() }}.`
    : line;
}

function SpoolDot({ spool, className }: { spool: Spool; className?: string }) {
  const { colors } = spool;
  const step = 360 / colors.length;
  const background =
    colors.length > 1
      ? `conic-gradient(${colors.map((c, i) => `${c} ${i * step}deg ${(i + 1) * step}deg`).join(", ")})`
      : colors[0];
  return (
    <span
      aria-hidden
      className={cn(
        "block size-3 rounded-full ring-1 ring-foreground/20 ring-inset dark:ring-foreground/35",
        className,
      )}
      style={{ background }}
    />
  );
}

/** A quiet row of the loaded spools' colors, each named on hover or focus. */
export function Spools({ printer: p, className }: { printer: Printer; className?: string }) {
  const gt = useGT();
  const spools = amsSpools(p);
  if (!spools.length) return null;
  return (
    <ul
      aria-label={gt`Loaded spools`}
      className={cn("flex max-w-full flex-wrap items-center", className)}
    >
      {spools.map((s) => {
        const now = feeding(s, p);
        const label = now ? gt`${{ spool: spoolLabel(s, gt) }} · In use` : spoolLabel(s, gt);
        return (
          <li key={spoolKey(s)} className="flex">
            <SharedTooltipTrigger
              label={label}
              render={
                <span
                  role="img"
                  tabIndex={0}
                  aria-label={label}
                  className={cn(
                    "grid size-5 place-items-center rounded-full",
                    now && "ring-1 ring-foreground/45 ring-inset",
                    INK_INSET_FOCUS_RING,
                  )}
                />
              }
            >
              <SpoolDot spool={s} />
            </SharedTooltipTrigger>
          </li>
        );
      })}
    </ul>
  );
}

/** Which loaded spool feeds a print. Shown only for printers whose AMS slot a print may name. */
export function SpoolPicker({
  printer,
  value,
  onChange,
}: {
  printer: Printer | undefined;
  value: Spool | undefined;
  onChange: (spool: Spool) => void;
}) {
  const gt = useGT();
  const spools = pickableSpools(printer);
  if (!spools.length) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-0.5">
      <div
        role="radiogroup"
        aria-label={gt`Spool`}
        className="flex max-w-full flex-wrap items-center"
      >
        {spools.map((s) => {
          const label = spoolLabel(s, gt);
          const checked = value !== undefined && spoolKey(value) === spoolKey(s);
          return (
            <SharedTooltipTrigger
              key={spoolKey(s)}
              label={label}
              render={
                <button
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  aria-label={label}
                  onClick={() => onChange(s)}
                  className={cn(
                    "grid size-6 cursor-pointer place-items-center rounded-full transition-[background-color,box-shadow] hover:bg-accent/60 disabled:cursor-default",
                    checked &&
                      "ring-2 ring-primary ring-inset forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-solid",
                    INK_INSET_FOCUS_RING,
                  )}
                />
              }
            >
              <SpoolDot spool={s} />
            </SharedTooltipTrigger>
          );
        })}
      </div>
      <span className="truncate text-2xs text-muted-foreground tabular-nums">
        {value ? spoolLabel(value, gt) : gt`Pick a spool`}
      </span>
    </div>
  );
}
