import { useGT } from "gt-react";
import { FlipHorizontal2Icon, XIcon } from "lucide-react";
import type { CSSProperties, SVGProps } from "react";

import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import {
  clampToBox,
  formatSectionOffset,
  sectionSliderStep,
  useInkSectionCutStore,
  type SectionAxis,
} from "./inkSectionCut";

const AXES = [
  [0, "X"],
  [1, "Y"],
  [2, "Z"],
] as const satisfies readonly (readonly [SectionAxis, string])[];

/**
 * The live section cut's controls, floating under the top bar while the cut is on: which axis it
 * cuts across, where along the model's box, which half it keeps, and close.
 */
export function InkSectionCutBar() {
  const gt = useGT();
  const active = useInkSectionCutStore((state) => state.active);
  const axis = useInkSectionCutStore((state) => state.axis);
  const position = useInkSectionCutStore((state) => state.position);
  const bounds = useInkSectionCutStore((state) => state.bounds);
  const store = useInkSectionCutStore.getState;
  if (!active) return null;
  const lo = bounds?.[0][axis];
  const hi = bounds?.[1][axis];
  const ready = bounds !== null && position !== null && lo !== undefined && hi !== undefined;
  const value = ready ? clampToBox(position, bounds, axis) : 0;
  const progress = ready && hi! > lo! ? (value - lo!) / (hi! - lo!) : 0.5;
  const readout = ready ? formatSectionOffset(value, bounds, axis) : "";
  const axisName = AXES[axis][1];

  return (
    <div
      data-ink-section-cut-bar=""
      role="toolbar"
      aria-label={gt`Section cut`}
      className="surface-glass pointer-events-auto flex max-w-full min-w-0 flex-wrap items-center justify-center gap-1.5 rounded-xl border border-border/60 py-1 pr-1 pl-1 shadow-sm [-webkit-app-region:no-drag]"
    >
      <ToggleGroup
        aria-label={gt`Section cut axis`}
        variant="segmented"
        className="shrink-0"
        value={[String(axis)]}
        onValueChange={(next) => {
          const picked = Number(next[0]);
          if (picked === 0 || picked === 1 || picked === 2) store().setAxis(picked);
        }}
      >
        {AXES.map(([value, name]) => (
          <Toggle
            key={value}
            value={String(value)}
            aria-label={gt`Cut across ${{ axis: name }}`}
            data-ink-section-axis={name}
          >
            {name}
          </Toggle>
        ))}
      </ToggleGroup>
      <input
        type="range"
        data-ink-section-offset=""
        aria-label={gt`Section position along ${{ axis: axisName }}`}
        aria-valuetext={readout}
        disabled={!ready}
        className="ink-motion-range w-28 min-w-0 shrink sm:w-40"
        min={lo ?? 0}
        max={hi ?? 1}
        step={ready ? sectionSliderStep(bounds, axis) : "any"}
        value={value}
        style={{ "--ink-motion-progress": `${(progress * 100).toFixed(3)}%` } as CSSProperties}
        onChange={(event) => store().setPosition(event.currentTarget.valueAsNumber)}
      />
      <output
        data-ink-section-readout=""
        className="w-[4.75rem] shrink-0 text-right text-xs text-muted-foreground tabular-nums"
      >
        {readout}
      </output>
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Flip section`}
            data-ink-section-flip=""
            disabled={!ready}
            onClick={() => store().flip()}
          />
        }
        label={gt`Flip to see the other half`}
        side="bottom"
      >
        <FlipHorizontal2Icon />
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Close section cut`}
            data-ink-section-close=""
            onClick={() => store().close()}
          />
        }
        label={gt`Close section cut`}
        side="bottom"
      >
        <XIcon />
      </SharedTooltipTrigger>
    </div>
  );
}

/** A cube with a plane through it, drawn on Lucide's grid and stroke so it sits with the others. */
export function SectionCutIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" />
      <path d="M4 7.5 12 12l8-4.5" />
      <path d="M12 12v9" />
      <path d="M8 5.25 16 9.75v9L8 14.25Z" fill="currentColor" fillOpacity=".3" strokeWidth="1.6" />
    </svg>
  );
}
