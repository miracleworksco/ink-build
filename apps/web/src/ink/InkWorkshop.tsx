import type { CSSProperties } from "react";

import { BotAvatar, workshopLook } from "./botAvatars";
import { WORKSHOP_MARKS } from "./workshopMarks";
import "./inkWorkshop.css";

// The same characters as the picker, arranged around a clear space for the controls.
// Coordinates are centers in percent. The two side columns also frame longer setup pages.
const placement = {
  Pivot: [10, 17, 14, 1.07],
  Pinch: [25, 12, -14, 0.87],
  Vane: [41, 12, 8, 1],
  Hoist: [57, 12, -7, 0.89],
  Scribe: [74, 12, 22, 0.88],
  Patch: [91, 13, -20, 1.04],
  Pulse: [9, 43, -17, 1.1],
  Loupe: [19, 29, -12, 0.74],
  Tap: [86, 37, -46, 0.87],
  Spool: [91, 61, -12, 1.07],
  Snip: [15, 64, -21, 0.87],
  Hug: [9, 85, 16, 1.02],
  Zip: [25, 87, -11, 0.92],
  Rover: [42, 87, 11, 0.95],
  Chip: [58, 87, -5, 0.95],
  Tick: [74, 87, 15, 0.88],
  Bit: [91, 85, -29, 1.04],
} as const;

// Side and height in the spare margins of the setup form.
type MarginSlots = Partial<Record<keyof typeof placement, readonly [side: -1 | 1, height: number]>>;
const margins: MarginSlots = {
  Pivot: [-1, 23],
  Pulse: [-1, 52],
  Hug: [-1, 81],
  Patch: [1, 19],
  Spool: [1, 48],
  Bit: [1, 77],
};

// The welcome ring is the reference position for every actor. Each longer
// step supplies its own margin slots. Missing actors hop out of the way.
const permissions: MarginSlots = {
  Pivot: [-1, 30],
  Pulse: [-1, 66],
  Spool: [1, 34],
  Bit: [1, 70],
};
const steps = { scene: null, agents: margins, permissions };
export type OnboardingStep = keyof typeof steps;

export function InkWorkshop({
  layout = "scene",
  from,
}: {
  layout?: OnboardingStep | "download";
  from?: OnboardingStep | null;
}) {
  const slots = layout === "download" ? margins : steps[layout];
  const previous = from ? steps[from] : null;
  return (
    <div
      data-ink-crew={layout}
      data-framed={slots && layout !== "download" ? "" : undefined}
      aria-hidden="true"
    >
      {WORKSHOP_MARKS.map(({ name }, index) => {
        if (name === "Nib") return null;
        const margin = slots?.[name];
        const origin = previous?.[name];
        const shared = from && (!previous || origin) && (!slots || margin);
        if (layout === "download" && !margin) return null;
        const [x, y, tilt, scale] = placement[name];
        return (
          <div
            key={name}
            data-actor={name}
            data-margin={margin ? "" : undefined}
            data-flying={shared ? "" : undefined}
            style={
              {
                "--x": `${x}%`,
                "--y": `${y}%`,
                "--tilt": `${tilt}deg`,
                "--size": scale,
                ...(margin && {
                  "--dx": `calc(${50 - x}cqw + ${margin[0]} * (25cqw + var(--form) / 4))`,
                  "--dy": `${margin[1] - y}cqh`,
                }),
                "--lean": `${(margin?.[0] ?? origin?.[0] ?? 1) * 13}deg`,
                "--beat": (index * 7) % 17,
              } as CSSProperties
            }
          >
            <BotAvatar
              look={workshopLook(index)}
              activity={name === "Loupe" || name === "Bit" ? "waiting" : "idle"}
            />
          </div>
        );
      })}
    </div>
  );
}
