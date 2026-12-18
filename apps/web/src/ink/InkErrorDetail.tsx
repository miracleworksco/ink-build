import type { ReactNode } from "react";

import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";

/**
 * A plain-English problem with the host's own wording kept one hover away, so Ink settings never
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
      render={
        <span
          data-ink-error-detail
          className={className ? `cursor-help ${className}` : "cursor-help"}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}
