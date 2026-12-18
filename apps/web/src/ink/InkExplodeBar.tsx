import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import type { CSSProperties, SVGProps } from "react";

import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { clampExplode, formatExplode } from "./inkExplode.logic";
import { useInkViewerStore } from "./viewer/viewerStore";

/**
 * The exploded view's controls, floating under the top bar while Explode is on: how far apart the
 * parts sit, from assembled to fully apart, and close (which puts them back together).
 */
export function InkExplodeBar() {
  const gt = useGT();
  const open = useInkViewerStore((state) => state.explodeOpen);
  const factor = useInkViewerStore((state) => state.explode);
  if (!open) return null;
  const value = clampExplode(factor);
  const readout = formatExplode(value);
  const store = useInkViewerStore.getState;

  return (
    <div
      data-ink-explode-bar=""
      role="toolbar"
      aria-label={gt`Exploded view`}
      className="surface-glass pointer-events-auto flex max-w-full min-w-0 items-center gap-1.5 rounded-xl border border-border/60 py-1 pr-1 pl-2.5 shadow-sm [-webkit-app-region:no-drag]"
    >
      <ExplodeIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <input
        type="range"
        data-ink-explode-amount=""
        aria-label={gt`Explode amount`}
        aria-valuetext={readout}
        className="ink-motion-range w-28 min-w-0 shrink sm:w-40"
        min={0}
        max={1}
        step={0.01}
        value={value}
        style={{ "--ink-motion-progress": `${(value * 100).toFixed(3)}%` } as CSSProperties}
        onChange={(event) => store().setExplode(event.currentTarget.valueAsNumber)}
      />
      <output
        data-ink-explode-readout=""
        className="w-9 shrink-0 text-right text-xs text-muted-foreground tabular-nums"
      >
        {readout}
      </output>
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Collapse exploded view`}
            data-ink-explode-close=""
            onClick={() => store().closeExplode()}
          />
        }
        label={gt`Put the parts back together`}
        side="bottom"
      >
        <XIcon />
      </SharedTooltipTrigger>
    </div>
  );
}

/** A cube coming apart into its three faces, on Lucide's grid and stroke so it sits with the others. */
export function ExplodeIcon(props: SVGProps<SVGSVGElement>) {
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
      <path d="M12 2.5 18 6l-6 3.5L6 6Z" fill="currentColor" fillOpacity=".3" />
      <path d="M4.5 9.5 10.5 13v7.5l-6-3.5Z" />
      <path d="M13.5 13l6-3.5V17l-6 3.5Z" />
    </svg>
  );
}
