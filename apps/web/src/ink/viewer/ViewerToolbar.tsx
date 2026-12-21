import type { ComponentProps, CSSProperties } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";

export function ViewerToolButton({
  children,
  tooltip,
  side = "bottom",
  ...props
}: ComponentProps<typeof Button> & {
  readonly "aria-label": string;
  readonly tooltip?: string;
  readonly side?: "top" | "bottom";
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button variant="ghost" size="icon-sm" className="@max-[14rem]/hud:size-6" {...props} />
      }
      label={tooltip ?? props["aria-label"]}
      side={side}
    >
      {children}
    </SharedTooltipTrigger>
  );
}

export function rangeProgress(fraction: number): CSSProperties {
  return { "--ink-motion-progress": `${(fraction * 100).toFixed(3)}%` } as CSSProperties;
}
