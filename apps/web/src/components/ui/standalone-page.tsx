import type { ReactNode } from "react";

import { INK_UI_FEATURES } from "../../ink/features";
import { InkBuildWordmark } from "../../ink/InkLogo";
import { T3Wordmark } from "../T3Wordmark";

export function StandalonePage({
  children,
  compact = false,
}: {
  readonly children: ReactNode;
  readonly compact?: boolean;
}) {
  return (
    // The page owns scrolling because root cannot scroll; safe centering keeps oversized cards top-aligned.
    <div className="flex h-full items-center-safe justify-center overflow-y-auto scrollbar-gutter-both bg-background px-4 py-10 text-foreground sm:px-6">
      <section
        className={`dialog-glass w-full rounded-2xl border ${compact ? "max-w-sm p-5 [&>h1]:mt-4" : "max-w-xl p-6"}`}
      >
        {children}
      </section>
    </div>
  );
}

export function StandalonePageHeader({
  context,
  title,
  description,
}: {
  readonly context?: ReactNode;
  readonly title: ReactNode;
  readonly description: ReactNode;
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-3 text-muted-foreground">
        {INK_UI_FEATURES.inkBranding ? (
          <InkBuildWordmark />
        ) : (
          <span className="flex items-baseline gap-1.5" role="img" aria-label="Ink Build">
            <T3Wordmark className="h-3 w-auto shrink-0 text-foreground" aria-hidden />
            {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product wordmark */}
            <span className="text-lg font-medium tracking-tight">Code</span>
          </span>
        )}
        {context ? <span className="text-sm">{context}</span> : null}
      </div>
      <h1 className="mt-6 text-xl leading-tight font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{description}</p>
    </>
  );
}
