import { Link } from "@tanstack/react-router";
import { part as gtPart, plural, useGT } from "gt-react";
import { ChevronRightIcon, CircleAlertIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../lib/utils";
import { INK_INSET_FOCUS_RING } from "./inkFocus";
import type { OrderProblem } from "./inkProcurement.checks";

/**
 * What a vendor's checks said, in full: errors first, each naming the parts it is about. When a
 * group has no errors, several verbose warning sentences collapse behind a short count toggle so
 * the vendor card stays calm; the first click expands them.
 */
export function ProblemList({
  problems,
  showParts = true,
  className,
}: {
  readonly problems: readonly OrderProblem[];
  /** Off where the list already sits under the one part it is about. */
  readonly showParts?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  if (problems.length === 0) return null;
  const warningCount = problems.filter((problem) => problem.tone === "warning").length;
  // Only an all-warnings block with more than one row collapses: errors and single warnings stay
  // fully visible so the user never has to click to see that something is wrong.
  const collapsible = warningCount === problems.length && warningCount > 1;
  const showList = !collapsible || expanded;
  return (
    <div data-ink-vendor-problems className={cn("flex min-w-0 flex-col gap-1", className)}>
      {collapsible ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={gt`${plural(
            { count: warningCount },
            {
              one: gtPart`Show ${{ count: warningCount }} vendor warning`,
              other: gtPart`Show ${{ count: warningCount }} vendor warnings`,
            },
          )}`}
          onClick={() => setExpanded((prev) => !prev)}
          className={cn(
            "flex min-h-7 w-full cursor-pointer items-center gap-1.5 rounded-md text-left text-xs text-warning-foreground hover:text-foreground",
            INK_INSET_FOCUS_RING,
          )}
        >
          <TriangleAlertIcon aria-hidden className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 wrap-anywhere tabular-nums">
            {gt`${plural(
              { count: warningCount },
              {
                one: gtPart`${{ count: warningCount }} warning`,
                other: gtPart`${{ count: warningCount }} warnings`,
              },
            )}`}
          </span>
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform",
              expanded && "rotate-90",
            )}
          />
        </button>
      ) : null}
      {showList ? (
        <ul aria-label={gt`Vendor checks`} className="flex flex-col gap-2 text-xs leading-relaxed">
          {problems.map((problem) => {
            const Icon = problem.tone === "error" ? CircleAlertIcon : TriangleAlertIcon;
            return (
              <li
                key={`${problem.tone}:${problem.parts.join(",")}:${problem.text}`}
                data-tone={problem.tone}
                className="flex min-w-0 items-start gap-1.5"
              >
                <Icon
                  aria-label={problem.tone === "error" ? gt`Error` : gt`Warning`}
                  className={cn(
                    "mt-px size-3.5 shrink-0",
                    problem.tone === "error"
                      ? "text-destructive-foreground"
                      : "text-warning-foreground",
                  )}
                />
                <span className="min-w-0 wrap-anywhere text-foreground">
                  {showParts && problem.parts.length > 0 ? (
                    <span className="font-medium text-foreground">
                      {problem.parts.length > 3
                        ? gt`${{ count: problem.parts.length }} parts`
                        : problem.parts.join(", ")}
                      :{" "}
                    </span>
                  ) : null}
                  {problem.tone === "credentials" ? (
                    <Link
                      to="/settings/shop"
                      hash="vendor-accounts"
                      className="underline underline-offset-2"
                    >
                      {problem.text}
                    </Link>
                  ) : (
                    problem.text
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
