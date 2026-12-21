import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";

/**
 * A plain-English problem with the host's own wording kept available on hover or focus, so Ink settings never
 * put raw server or CLI errors in the main copy.
 */
export function InkErrorDetail({
  detail,
  className,
  children,
}: {
  readonly detail: string | null | undefined;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  if (!detail) return <span className={className}>{children}</span>;
  return (
    <SharedTooltipTrigger
      label={detail}
      className="max-w-xs wrap-anywhere"
      render={
        <span
          data-ink-error-detail
          tabIndex={0}
          className={cn(
            "cursor-help underline decoration-dotted underline-offset-4 focus-visible:outline-ring",
            className,
          )}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}
