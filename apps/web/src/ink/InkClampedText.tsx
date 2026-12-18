import { useState, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { observeResize } from "../lib/observeResize";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { INK_INSET_FOCUS_RING } from "./inkFocus";

interface InkClampedTextProps {
  readonly full: string;
  readonly children: ReactNode;
  readonly className?: string;
}

/**
 * Text clamped to two lines that, only once it is actually cut short, becomes a focusable
 * tooltip trigger showing `full`, so the rest is reachable by hover and keyboard alike.
 */
export function InkClampedText(props: InkClampedTextProps) {
  // New text can clip differently inside the same box, which no resize would report.
  return <ClampedText key={props.full} {...props} />;
}

function ClampedText({ full, children, className }: InkClampedTextProps) {
  const [clipped, setClipped] = useState(false);
  const measure = (node: HTMLParagraphElement | null) => {
    if (!node) return;
    const check = () => setClipped(node.scrollHeight > node.clientHeight + 1);
    check();
    return observeResize(node, check);
  };
  return (
    <SharedTooltipTrigger
      render={
        <p
          ref={measure}
          tabIndex={clipped ? 0 : undefined}
          className={cn(
            "line-clamp-2 wrap-anywhere",
            clipped && cn(INK_INSET_FOCUS_RING, "cursor-default rounded-sm"),
            className,
          )}
        />
      }
      label={full}
      side="bottom"
      disabled={!clipped}
    >
      {children}
    </SharedTooltipTrigger>
  );
}
