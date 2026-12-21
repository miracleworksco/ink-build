import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronRightIcon, PackageIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { ThreadDetailsControl } from "../components/chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../components/chat/ThreadDetailsSection";
import { InlineButton } from "../components/ui/button";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "../components/chat/threadDetailsPanelStyles";
import { formatUsd, summarizeBom } from "./inkProcurement.money";
import { bomReportOf, useInkProcurementStore } from "./useInkProcurement";

const QUIET_LINE = "px-2.5 py-1 text-xs";

/** Opens Settings → Maintenance at the Ink engine, which shows what Ink is missing and how to install it. */
export function InkSetupLink() {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <InlineButton
      tone="muted"
      onClick={() => void navigate({ to: "/settings/maintenance", hash: "ink-engine" })}
    >
      {gt`Open Ink engine settings`}
    </InlineButton>
  );
}

/**
 * The model card's one Parts row: what is left to buy and roughly what it costs. Clicking it opens
 * the Parts tab in the right panel, where the whole order lives.
 */
export function InkBomSection({ onOpen }: { readonly onOpen: () => void }) {
  const gt = useGT();
  const bom = useInkProcurementStore((state) => state.bom);
  const report = bomReportOf(bom);
  const summary = report ? summarizeBom(report) : null;
  const stale = bom.status === "loading" && report !== null;

  let body: ReactNode = null;
  if (summary && !summary.empty) {
    const { toOrder, onBench, toMake } = summary;
    const cost =
      toOrder.costUsd !== null
        ? `${formatUsd(toOrder.costUsd)}${toOrder.partial ? "+" : ""}`
        : null;
    const label =
      toOrder.lines > 0
        ? cost
          ? gt`${{ count: toOrder.lines }} to order · ${{ cost }}`
          : gt`${{ count: toOrder.lines }} to order`
        : onBench.lines > 0
          ? gt`All on hand`
          : gt`${{ count: toMake.lines }} to make`;
    body = (
      <ThreadDetailsControl
        variant="ghost"
        size="sm"
        data-ink-parts-row
        onClick={() => {
          useInkProcurementStore.getState().warm();
          onOpen();
        }}
      >
        <PackageIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
        <span
          className={cn("min-w-0 flex-1 truncate tabular-nums", THREAD_DETAILS_PANEL_LABEL_CLASS)}
        >
          {label}
        </span>
        <ChevronRightIcon className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
      </ThreadDetailsControl>
    );
  } else if (bom.status === "unavailable" && bom.unavailable.reason !== "no-model") {
    body = (
      <p className={cn(QUIET_LINE, "flex flex-wrap gap-x-2 text-muted-foreground")}>
        <span>
          {bom.unavailable.reason === "plugin-missing"
            ? gt`Ink BOM plugin required`
            : gt`Ink CLI missing`}
        </span>
        <InkSetupLink />
      </p>
    );
  } else if (bom.status === "error") {
    body = <p className={cn(QUIET_LINE, "text-muted-foreground")}>{gt`Couldn't count parts`}</p>;
  }

  return (
    <ThreadDetailsSection headingId="ink-model-parts-heading" title={gt`Parts`}>
      {/* An empty last div collapses the section. A kept count dims while an edit is recounted. */}
      <div className={cn(stale && "opacity-60")} data-ink-parts-stale={stale || undefined}>
        {body}
      </div>
    </ThreadDetailsSection>
  );
}
