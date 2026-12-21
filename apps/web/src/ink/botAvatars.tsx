import { useGT } from "gt-react";
import { useId, type CSSProperties } from "react";

import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { INK_INSET_FOCUS_RING } from "./inkFocus";
import type { BotActivity } from "./botRoster.logic";
import { PORCELAIN, WORKSHOP_MARKS, followPointer } from "./workshopMarks";

type Translate = ReturnType<typeof useGT>;

/** Stable character and color IDs, independent of picker order. */
export interface BotLook {
  readonly shape: number;
  readonly color: number;
}

interface BotColor {
  readonly label: (gt: Translate) => string;
  readonly portrait: string;
  /** The 3D pointer uses contrast-adjusted pens. Portraits keep their signature colors in both themes. */
  readonly pen?: string;
}

const BOT_COLORS: readonly BotColor[] = [
  { label: (gt) => gt`Ink`, portrait: "currentColor" },
  { label: (gt) => gt`Brown`, portrait: "#9C6B3C" },
  { label: (gt) => gt`Red`, portrait: "#E5484D" },
  {
    label: (gt) => gt`Orange`,
    portrait: "#ce5826",
    pen: "light-dark(#d94a20, #ff8f64)",
  },
  {
    label: (gt) => gt`Amber`,
    portrait: "#bd7416",
    pen: "light-dark(#aa5711, #ffbe68)",
  },
  { label: (gt) => gt`Yellow`, portrait: "light-dark(#946c00, #f5d547)" },
  { label: (gt) => gt`Green`, portrait: "light-dark(#1e7a3c, #55be76)" },
  {
    label: (gt) => gt`Teal`,
    portrait: "#078973",
    pen: "light-dark(#087a60, #62dcba)",
  },
  {
    label: (gt) => gt`Blue`,
    portrait: "#317ec1",
    pen: "light-dark(#2466ac, #79bfff)",
  },
  {
    label: (gt) => gt`Purple`,
    portrait: "#6461cc",
    pen: "light-dark(#4357db, #a6adff)",
  },
  {
    label: (gt) => gt`Pink`,
    portrait: "#c64d78",
    pen: "light-dark(#9a3c70, #f592bf)",
  },
  { label: (gt) => gt`Gray`, portrait: "#7A7A7A" },
];

// IDs 0–12 belonged to retired geometric avatars. Never renumber saved Workshop looks.
const WORKSHOP_START = 13;
const BOT_COLOR_COUNT = BOT_COLORS.length;

function wrap(index: number, count: number): number {
  return ((Math.trunc(index) % count) + count) % count;
}

export function workshopLook(index: number): BotLook {
  return { shape: WORKSHOP_START + index, color: WORKSHOP_MARKS[index]!.color };
}

const nibIndex = WORKSHOP_MARKS.findIndex((mark) => mark.name === "Nib");
export const PRIMARY_BOT_LOOK = workshopLook(nibIndex);
// Presentation order is independent of the indices in saved looks.
const specialists = WORKSHOP_MARKS.map((_, i) => i).filter((i) => i !== nibIndex);
const pickerOrder = [nibIndex, ...specialists];

/** Reserve Nib for the primary. Explicitly saved looks always take precedence. */
export function resolveBotLook(
  threadId: string,
  isPrimary: boolean,
  saved: BotLook | undefined,
): BotLook {
  if (saved && WORKSHOP_MARKS[saved.shape - WORKSHOP_START]) return saved;
  const fallback = isPrimary ? PRIMARY_BOT_LOOK : specialistLook(threadId);
  return saved ? { shape: fallback.shape, color: saved.color } : fallback;
}

function specialistLook(threadId: string): BotLook {
  let hash = 0;
  for (let index = 0; index < threadId.length; index++) {
    hash = Math.imul(hash, 31) + threadId.charCodeAt(index);
  }
  return workshopLook(specialists[Math.abs(hash) % specialists.length]!);
}

/** The earliest seven presets stored only a single index. Keep their chosen color. */
export function legacyBotLook(avatar: number): BotLook {
  const colors = [3, 11, 1, 7, 9, 8, 4];
  return { shape: 0, color: colors[wrap(avatar, colors.length)]! };
}

export function workshopBotForLook(look: BotLook) {
  const mark = WORKSHOP_MARKS[look.shape - WORKSHOP_START] ?? WORKSHOP_MARKS[nibIndex]!;
  const color = BOT_COLORS[wrap(look.color, BOT_COLOR_COUNT)]!;
  return {
    character: mark.name,
    accent: color.pen ?? color.portrait,
    portrait: color.portrait,
    body: mark.body,
  };
}

/** The character's name and the color's label, as the picker shows them. */
export function describeBotLook(look: BotLook, gt: Translate) {
  return {
    character: workshopBotForLook(look).character,
    color: BOT_COLORS[wrap(look.color, BOT_COLOR_COUNT)]!.label(gt),
  };
}

export function BotAvatar({
  look,
  className,
  activity = "idle",
  active = false,
}: {
  look: BotLook;
  className?: string;
  activity?: BotActivity;
  active?: boolean;
}) {
  const paper = useId();
  const bot = workshopBotForLook(look);
  return (
    <svg
      aria-hidden="true"
      key={bot.character}
      ref={active ? followPointer : undefined}
      data-workshop={bot.character}
      data-active-bot={active || undefined}
      data-activity={activity}
      className={cn(
        "shrink-0 overflow-visible text-foreground forced-color-adjust-none",
        className,
      )}
      style={
        {
          "--bot-accent": bot.portrait,
          "--bot-paper": `url(#${paper})`,
        } as CSSProperties
      }
      viewBox="0 0 160 140"
      fill="none"
      stroke="var(--bot-accent)"
      strokeWidth="6.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <defs>
        <linearGradient id={paper} x1="0.15" y1="0" x2="0.36" y2="1">
          <stop offset="0" stopColor={PORCELAIN.highlight} />
          <stop offset="0.72" stopColor={PORCELAIN.face} />
          <stop offset="1" stopColor={PORCELAIN.shadow} />
        </linearGradient>
      </defs>
      {bot.body(activity)}
    </svg>
  );
}

const pickerOptionClassName = `${INK_INSET_FOCUS_RING} flex cursor-pointer items-center justify-center transition-[background-color,box-shadow,scale] duration-150 motion-safe:active:scale-95 motion-reduce:transition-none`;

/** Shapes on top, colors below; every pick applies at once. */
export function BotLookPicker({
  look,
  onChange,
}: {
  look: BotLook;
  onChange: (look: BotLook) => void;
}) {
  const gt = useGT();
  const shape = look.shape;
  const color = wrap(look.color, BOT_COLOR_COUNT);
  const optionButton = (index: number, label: string) => {
    const selected = index === shape;

    return (
      <SharedTooltipTrigger
        key={index}
        label={label}
        render={
          <button
            type="button"
            aria-pressed={selected}
            aria-label={label}
            className={cn(
              pickerOptionClassName,
              "h-9 w-full rounded-xl hover:bg-accent",
              selected && "bg-accent ring-2 ring-foreground/65 ring-inset",
            )}
            onClick={() => onChange({ shape: index, color })}
          />
        }
      >
        <BotAvatar look={{ shape: index, color }} className="size-8" />
      </SharedTooltipTrigger>
    );
  };
  return (
    <div className="flex w-64 max-w-full flex-col gap-2">
      <div role="group" aria-label={gt`Shape`} className="grid grid-cols-6 gap-0.5">
        {pickerOrder.map((index) =>
          optionButton(WORKSHOP_START + index, WORKSHOP_MARKS[index]!.name),
        )}
      </div>
      <div className="mx-1 h-px bg-border" />
      <div
        role="group"
        aria-label={gt`Color`}
        className="grid grid-cols-6 justify-items-center gap-y-0.5"
      >
        {BOT_COLORS.map((option, index) => {
          const selected = index === color;
          return (
            <button
              key={option.label(gt)}
              type="button"
              aria-pressed={selected}
              aria-label={option.label(gt)}
              className={cn(
                pickerOptionClassName,
                "size-8 rounded-full",
                selected ? "ring-2 ring-foreground/65 ring-inset" : "hover:bg-accent",
              )}
              onClick={() => onChange({ shape, color: index })}
            >
              <span
                className="size-6 rounded-full shadow-xs ring-1 ring-black/10 ring-inset dark:ring-white/10"
                style={{ backgroundColor: option.portrait }}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
