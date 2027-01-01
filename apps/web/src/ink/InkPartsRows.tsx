import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronDownIcon, WrenchIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { InlineButton } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import {
  linePrice,
  vendorCheckout,
  VendorButton,
  VendorGetQuote,
  vendorLive,
  VendorMenu,
  VendorQuote,
  VendorQuoteFailure,
  type ActionContext,
} from "./InkOrderControls";
import { InkClampedText } from "./InkClampedText";
import { InkPartThumbnail } from "./InkPartThumbnail";
import { ProblemList } from "./InkProblemList";
import type { OrderGroup, OrderLine } from "./inkProcurement.logic";
import { formatMoney, formatUsd } from "./inkProcurement.money";
import { INK_INSET_FOCUS_RING } from "./inkFocus";
import { partLabel, printHeading } from "./inkPartLabels";

/** A new price or supplier can change the order line ID. Keep the button
 * and its picture unless the same part appears on more than one line. */
export function partRowKeyFor(lines: readonly OrderLine[]) {
  const counts = new Map<string, number>();
  for (const { partId } of lines) counts.set(partId, (counts.get(partId) ?? 0) + 1);
  return (line: OrderLine) =>
    counts.get(line.partId) === 1 ? line.partId : `${line.partId}\0${line.key}`;
}

/** A pick in the viewer highlights the row without covering its keyboard focus ring. */
export const ROW_SURFACE = cn(
  INK_INSET_FOCUS_RING,
  "cursor-pointer hover:bg-accent/60",
  "data-part-selected:bg-primary/10 data-part-selected:[&_.text-muted-foreground]:text-foreground/80",
  "data-part-selected:not-focus-visible:ring-1 data-part-selected:not-focus-visible:ring-inset data-part-selected:not-focus-visible:ring-primary/25",
);

/** Matches `ThreadDetailsSection`: 8px gutters, a hairline only between sections. */
const SECTION = "px-2 pt-2 pb-2.5 not-first:border-t not-first:border-border/60";

/** A part's stock or vendor-check warning. */
export function PartFlag({
  line,
  groupedSku = false,
}: {
  readonly line: OrderLine;
  readonly groupedSku?: boolean;
}) {
  const gt = useGT();
  const blocked = line.problems.some((problem) => problem.tone === "error");
  const flag = line.outOfStock
    ? gt`Out of stock`
    : line.missingSku && !groupedSku
      ? gt`Missing SKU`
      : line.notInCart
        ? gt`Not in cart`
        : blocked
          ? gt`Needs a fix`
          : null;
  if (!flag) return null;
  return (
    <span
      data-ink-part-flag={blocked ? "error" : "warning"}
      className={cn(
        "shrink-0",
        blocked ? "text-destructive-foreground" : "text-warning-foreground",
      )}
    >
      {flag}
    </span>
  );
}

function ShopPrep({ shopPrep }: { readonly shopPrep: string | null }) {
  const gt = useGT();
  if (!shopPrep) return null;
  return (
    <SharedTooltipTrigger
      label={shopPrep}
      side="top"
      render={
        <span
          data-ink-shop-prep
          className="inline-flex shrink-0 items-center gap-1 text-xs text-warning-foreground"
        />
      }
    >
      <WrenchIcon aria-hidden className="size-2.5 shrink-0" />
      <span>{gt`Shop prep`}</span>
    </SharedTooltipTrigger>
  );
}

function fabricationHeading(group: OrderGroup, gt: ReturnType<typeof useGT>) {
  const [first] = group.lines;
  if (!first || group.category !== "make" || !group.vendor) return null;
  const sameSpec = group.lines.every(
    (line) => line.source === first.source && line.spec === first.spec,
  );
  if (group.lines.every((line) => line.source === "print")) {
    const title = sameSpec ? printHeading(first, gt) : null;
    return { title: title ?? gt`3D print`, shared: Boolean(title) };
  }
  if (first.source === "machined" && sameSpec && first.spec) {
    return { title: first.spec, shared: true };
  }
  if (group.lines.every((line) => line.process === "cnc_mill" || line.process === "cnc_turn")) {
    return { title: gt`CNC machining`, shared: false };
  }
  return null;
}

/** The same order quantity the detail shows, alongside the units the design needs. */
export function packPurchase(line: OrderLine, gt: ReturnType<typeof useGT>) {
  if (!line.packQty) return null;
  const pack = line.details.find((fact) => fact.label === gt`Order`)?.value;
  return pack ? gt`Buy ${{ pack }}` : null;
}

function PartRow({
  line,
  onOpenPart,
  sharedSpec,
  groupedSku,
}: {
  readonly line: OrderLine;
  readonly onOpenPart: (line: OrderLine) => void;
  readonly sharedSpec: boolean;
  readonly groupedSku: boolean;
}) {
  const gt = useGT();
  const price = linePrice(line);
  const name = partLabel(line);
  const pack = packPurchase(line, gt);
  return (
    <li className="ink-part-row min-w-0">
      <button
        type="button"
        data-part-open
        data-part-key={line.key}
        data-part-id={line.partId}
        aria-label={gt`Details for ${{ name }}`}
        onClick={() => onOpenPart(line)}
        className={cn(
          ROW_SURFACE,
          "group flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors",
        )}
      >
        <span className="relative shrink-0">
          <InkPartThumbnail
            inList
            kind={line.kind}
            src={line.thumbnailUrl}
            className="size-12 rounded-lg [&_svg]:size-8"
          />
          {line.quantity > 1 && !pack ? (
            <span className="absolute -end-1 -bottom-0.5 rounded-md border border-border bg-popover px-1 text-2xs font-medium text-foreground tabular-nums">
              {line.quantity}×
            </span>
          ) : null}
        </span>
        <div className="flex min-w-0 flex-1 flex-col text-start">
          <div className="flex min-w-0 items-baseline gap-2">
            <span
              className={cn(
                "min-w-0 flex-1 text-base leading-5 font-medium wrap-anywhere text-foreground/90",
                line.category === "buy" && "line-clamp-2",
              )}
            >
              {name}
            </span>
            {price ? <span className="shrink-0 text-xs tabular-nums">{price}</span> : null}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground empty:hidden">
            {pack ? (
              <span>
                {gt`${{ count: line.quantity }} needed`} · {pack}
              </span>
            ) : null}
            {!sharedSpec && line.spec ? <span>{line.spec}</span> : null}
            <ShopPrep shopPrep={line.shopPrep} />
            <PartFlag line={line} groupedSku={groupedSku} />
          </div>
        </div>
      </button>
    </li>
  );
}

export function CategoryDivider({
  category,
  count,
  action = null,
}: {
  readonly category: "buy" | "make";
  readonly count: number;
  readonly action?: ReactNode;
}) {
  const gt = useGT();
  const title = category === "buy" ? gt`Buy` : gt`Make`;
  return (
    <div
      data-ink-parts-category={category}
      className="flex items-baseline justify-between gap-2 border-b border-border/60 bg-muted/35 px-4 py-1.5 not-first:border-t"
    >
      <h2 className="text-xs font-semibold text-foreground">{title}</h2>
      <div className="flex shrink-0 items-baseline gap-2 text-2xs text-muted-foreground">
        {action}
        <span className="tabular-nums">{count}</span>
      </div>
    </div>
  );
}

export function VendorGroupSection({
  group,
  actions,
  onOpenPart,
}: {
  readonly group: OrderGroup;
  readonly actions: ActionContext;
  readonly onOpenPart: (line: OrderLine) => void;
}) {
  const gt = useGT();
  const { primary, menu, shown } = vendorCheckout(group, actions.live);
  const fabrication = fabricationHeading(group, gt);
  const partRowKey = partRowKeyFor(group.lines);
  const groupedSku =
    group.key === "unsourced:buy" &&
    group.lines.length > 1 &&
    group.lines.every((line) => line.missingSku);
  const fallbackTitle =
    group.category === "buy"
      ? gt`Unsourced`
      : group.key === "in-house:make"
        ? gt`Make in-house`
        : gt`Needs a source`;
  const problem = group.lines.find((line) => line.problems.some((p) => p.tone === "error"));
  const missing = group.unpricedCount;
  const quoteState = group.quote?.state ?? null;
  const live = vendorLive(group, actions.live);
  return (
    <section aria-label={group.vendor ?? fallbackTitle} className={SECTION}>
      {/* On a narrow panel, a busy header moves its price under the name, still on the right. */}
      <header className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2">
        {fabrication ? (
          <div className="min-w-0 py-1">
            <h3 className="text-sm font-semibold">{fabrication.title}</h3>
            <div className="text-xs text-muted-foreground">{group.vendor}</div>
          </div>
        ) : group.vendor ? (
          <span className="min-w-0 truncate text-sm font-semibold">{group.vendor}</span>
        ) : (
          <h3 className="min-w-0 truncate text-xs font-semibold text-foreground/80">
            {fallbackTitle}
          </h3>
        )}
        <div className="ms-auto flex min-w-0 flex-wrap items-baseline justify-end gap-x-1.5 gap-y-1 tabular-nums">
          {group.subtotal !== null ? (
            <span
              className={cn(
                "shrink-0 text-sm font-semibold tabular-nums",
                // An expired price is still the last one quoted, but no longer one to plan on.
                quoteState === "expired" && "text-muted-foreground",
              )}
            >
              {formatMoney(group.subtotal, group.currency)}
            </span>
          ) : null}
          {missing > 0 ? (
            <span className="text-xs text-muted-foreground">
              {group.subtotal !== null && "+ "}
              <span>{gt`${{ count: missing }} unpriced`}</span>
            </span>
          ) : null}
          <VendorGetQuote group={group} ctx={actions} />
        </div>
      </header>
      {groupedSku ? (
        <p className="px-2 text-xs text-warning-foreground">{gt`${{ count: group.lines.length }} parts missing SKUs`}</p>
      ) : null}
      {/* Right under the Get quote that was clicked, not below a long list of parts. */}
      <VendorQuoteFailure group={group} ctx={actions} />
      <ul className="mt-0.5 flex flex-col">
        {group.lines.map((line) => (
          <PartRow
            key={partRowKey(line)}
            line={line}
            onOpenPart={onOpenPart}
            sharedSpec={fabrication?.shared ?? false}
            groupedSku={groupedSku}
          />
        ))}
      </ul>
      {live === null || live.status === "failed" || quoteState === "expired" ? (
        <VendorQuote group={group} ctx={actions} />
      ) : null}
      {group.priceFreshness === "budgetary_estimate" ? (
        <p className="px-2 text-xs">{gt`Budget estimate`}</p>
      ) : null}
      {group.advisories.map((text) => (
        <InkClampedText key={text} full={text} className="mt-1 px-2 text-xs text-muted-foreground">
          {text}
        </InkClampedText>
      ))}
      {group.hiddenOutOfStock ? (
        <p className="px-2 text-xs text-warning-foreground">{gt`${{ count: group.hiddenOutOfStock }} hidden · Out of stock`}</p>
      ) : null}
      {problem ? (
        <p className="mt-1 px-2 text-xs">
          <InlineButton tone="muted" onClick={() => onOpenPart(problem)}>
            {gt`Show problem`}
          </InlineButton>
        </p>
      ) : null}
      <ProblemList problems={group.problems} className="mt-2 px-2" />
      {shown ? (
        <footer className="mt-1.5 flex min-h-7 min-w-0 items-center justify-end gap-1 px-2">
          <VendorMenu group={group} actions={menu} ctx={actions} />
          {primary ? <VendorButton group={group} action={primary} ctx={actions} /> : null}
        </footer>
      ) : null}
    </section>
  );
}

export function EditShopProfileLink() {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <InlineButton tone="muted" onClick={() => void navigate({ to: "/settings/shop" })}>
      {gt`Edit Shop Profile`}
    </InlineButton>
  );
}

export function BenchSection({
  lines,
  searching,
  open,
  onOpenChange,
  saved,
  onOpenPart,
}: {
  readonly lines: readonly OrderLine[];
  /** A search shows its on-hand matches without a click, and leaves the saving out of the count. */
  readonly searching: boolean;
  /** Held by the panel, so the fold survives opening one of its parts and coming back. */
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly saved: number;
  readonly onOpenPart: (line: OrderLine) => void;
}) {
  const gt = useGT();
  const count = lines.length;
  if (count === 0) return null;
  const expanded = open || searching;
  const partRowKey = partRowKeyFor(lines);
  return (
    <section aria-label={gt`Already on hand`} className={cn(SECTION, "pt-0 pb-1.5")}>
      <button
        type="button"
        aria-expanded={expanded}
        disabled={searching}
        className={cn(
          "flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground tabular-nums",
          ROW_SURFACE,
          "disabled:cursor-default disabled:hover:bg-transparent",
        )}
        onClick={() => onOpenChange(!open)}
      >
        <span className="min-w-0 flex-1 truncate text-start">
          {saved > 0 && !searching
            ? gt`${{ count }} already on hand · ${{ saved: formatUsd(saved) }} saved`
            : gt`${{ count }} already on hand`}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 transition-transform", !expanded && "-rotate-90")}
        />
      </button>
      {expanded ? (
        <>
          <ul className="flex flex-col">
            {lines.map((line) => (
              <li key={partRowKey(line)} className="ink-part-row min-w-0">
                <button
                  type="button"
                  data-part-key={line.key}
                  data-part-id={line.partId}
                  data-part-open
                  className={cn(
                    "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5",
                    ROW_SURFACE,
                  )}
                  onClick={() => onOpenPart(line)}
                >
                  <InkPartThumbnail
                    inList
                    kind={line.kind}
                    src={line.thumbnailUrl}
                    className="size-9 rounded-md [&_svg]:size-6"
                  />
                  <span className="flex min-w-0 flex-1 flex-col text-start">
                    <span className="line-clamp-2 text-sm font-medium wrap-anywhere text-foreground/85">
                      {partLabel(line)}
                    </span>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="truncate">{line.benchName}</span>
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {line.quantity}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className="px-2 pt-1 pb-1 text-xs">
            <EditShopProfileLink />
          </p>
        </>
      ) : null}
    </section>
  );
}
