import { useGT } from "gt-react";
import { FlipHorizontal2Icon, RotateCcwIcon, XIcon } from "lucide-react";

import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { ViewerToolButton, rangeProgress } from "./viewer/ViewerToolbar";
import { useToolCollapsed } from "./viewer/viewerTools";
import { mm } from "./inkMeasure.logic";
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

export function InkSectionCutBar() {
  const gt = useGT();
  const active = useInkSectionCutStore((state) => state.active);
  const axis = useInkSectionCutStore((state) => state.axis);
  const position = useInkSectionCutStore((state) => state.position);
  const bounds = useInkSectionCutStore((state) => state.bounds);
  const flipped = useInkSectionCutStore((state) => state.flipped);
  const store = useInkSectionCutStore.getState;
  const collapsed = useToolCollapsed();
  if (!active || collapsed("cut")) return null;
  const lo = bounds?.[0][axis];
  const hi = bounds?.[1][axis];
  const ready = bounds !== null && position !== null && lo !== undefined && hi !== undefined;
  const value = ready ? clampToBox(position, bounds, axis) : 0;
  const progress = ready && hi > lo ? (value - lo) / (hi - lo) : 0.5;
  const readout = ready ? mm(value) : "";
  const precision = ready && hi - lo < 10 ? 2 : 1;
  const rounded = Math.abs(value) < 0.5 * 10 ** -precision ? 0 : value;
  const axisName = AXES[axis][1];

  return (
    <div
      data-ink-section-cut-bar=""
      role="toolbar"
      aria-label={gt`Section cut`}
      className="surface-glass pointer-events-auto flex w-[29rem] max-w-full min-w-0 flex-wrap items-center justify-center gap-1.5 rounded-xl border border-border/60 py-1 pr-1 pl-1 shadow-sm [-webkit-app-region:no-drag]"
    >
      <div className="flex min-w-0 grow basis-44 flex-wrap items-center justify-center gap-1.5">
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
          className="ink-motion-range w-14 min-w-14 grow"
          min={lo ?? 0}
          max={hi ?? 1}
          step="any"
          onKeyDown={(event) => {
            if (!ready) return;
            const { key } = event;
            if (
              key !== "ArrowLeft" &&
              key !== "ArrowRight" &&
              key !== "ArrowUp" &&
              key !== "ArrowDown"
            )
              return;
            event.preventDefault();
            const direction = key === "ArrowLeft" || key === "ArrowDown" ? -1 : 1;
            store().setPosition(value + direction * sectionSliderStep(bounds, axis));
          }}
          value={value}
          style={rangeProgress(progress)}
          onChange={(event) => store().setPosition(event.currentTarget.valueAsNumber)}
        />
      </div>
      <div className="flex max-w-full flex-wrap items-center justify-center gap-1 @max-[14rem]/hud:gap-0.5">
        <SharedTooltipTrigger
          render={
            <output
              data-ink-section-readout=""
              className="w-20 shrink-0 text-right text-xs font-medium text-foreground tabular-nums"
            />
          }
          label={ready ? formatSectionOffset(value, bounds, axis) : ""}
          side="bottom"
        >
          {ready ? `${rounded.toFixed(precision)} mm` : ""}
        </SharedTooltipTrigger>
        <div className="flex items-center gap-1 @max-[14rem]/hud:gap-0">
          <ViewerToolButton
            aria-label={gt`Flip`}
            aria-pressed={flipped}
            data-ink-section-flip=""
            disabled={!ready}
            onClick={() => store().flip()}
          >
            <FlipHorizontal2Icon />
          </ViewerToolButton>
          <ViewerToolButton
            aria-label={gt`Reset section cut`}
            disabled={!ready}
            onClick={() => store().reset()}
          >
            <RotateCcwIcon />
          </ViewerToolButton>
          <ViewerToolButton
            aria-label={gt`Close section cut`}
            data-ink-section-close=""
            onClick={() => store().close()}
          >
            <XIcon />
          </ViewerToolButton>
        </div>
      </div>
    </div>
  );
}
