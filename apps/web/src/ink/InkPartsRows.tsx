import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronDownIcon, WrenchIcon } from "lucide-react";
import type { ReactNode } from "react";

import { partDisplayName } from "./inkProcurement.facts";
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
import { needsCredentials } from "./inkProcurement.quote";
import { InkVendorLogo } from "./InkVendorLogo";
import { INK_INSET_FOCUS_RING } from "./inkFocus";

/** A pick in the viewer highlights the row without covering its keyboard focus ring. */
export const ROW_SURFACE = cn(
  INK_INSET_FOCUS_RING,
  "cursor-pointer hover:bg-accent/60",
  "data-part-selected:bg-primary/10 data-part-selected:[&_.text-muted-foreground]:text-foreground/80",
  "data-part-selected:not-focus-visible:ring-1 data-part-selected:not-focus-visible:ring-inset data-part-selected:not-focus-visible:ring-primary/25",
);

/** Matches `ThreadDetailsSection`: 8px gutters, a hairline only between sections. */
const SECTION = "px-2 pt-2 pb-2.5 not-first:border-t not-first:border-border/60";

/** A part's stock or vendor-check warning, after a dot when it follows other details. */
export function PartFlag({
  line,
  lead = true,
}: {
  readonly line: OrderLine;
  readonly lead?: boolean;
}) {
  const gt = useGT();
  const blocked = line.problems.some((problem) => problem.tone === "error");
  const flag = line.outOfStock
    ? gt`Out of stock`
    : line.missingSku
      ? gt`Missing SKU`
      : line.notInCart
        ? gt`Not in cart`
        : blocked
          ? gt`Needs a fix`
          : null;
  if (!flag) return null;
  return (
    <>
      {lead ? <span aria-hidden>·</span> : null}
      <span
        data-ink-part-flag={blocked ? "error" : "warning"}
        className={cn(
          "shrink-0",
          blocked ? "text-destructive-foreground" : "text-warning-foreground",
        )}
      >
        {flag}
      </span>
    </>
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

function PartRow({
  line,
  onOpenPart,
}: {
  readonly line: OrderLine;
  readonly onOpenPart: (line: OrderLine) => void;
}) {
  const gt = useGT();
  const price = linePrice(line);
  const sub = line.partNumber === line.name ? null : (line.partNumber ?? line.spec);
  const onOpen = () => onOpenPart(line);
  // A made part's spec fills the line, so its flag takes the next one instead of trailing a dot.
  const flagBelow = line.partNumber === null && line.spec !== null;
  // With nothing after it, a long spec shortens beside the quantity instead of wrapping under it
  // behind a stray dot.
  const subFills = flagBelow && !line.shopPrep;
  return (
    <li className="ink-part-row min-w-0">
      <button
        type="button"
        data-part-open
        data-part-key={line.key}
        data-part-id={line.partId}
        aria-label={gt`Details for ${{ name: partDisplayName(line) }}`}
        onClick={onOpen}
        className={cn(
          ROW_SURFACE,
          "group flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors",
        )}
      >
        <InkPartThumbnail
          kind={line.kind}
          src={line.thumbnailUrl}
          className="size-9 rounded-md [&_svg]:size-6"
        />
        <div className="flex min-w-0 flex-1 flex-col text-start">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 text-sm font-medium wrap-anywhere text-foreground/90">
              {partDisplayName(line)}
            </span>
            {price ? (
              <span className="shrink-0 text-xs tabular-nums">{price}</span>
            ) : line.category === "buy" ? (
              <span className="text-xs text-muted-foreground">-</span>
            ) : null}
          </div>
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
            <span className="shrink-0">{gt`Qty ${{ quantity: line.quantity }}`}</span>
            {sub ? (
              <span className={cn("min-w-0 truncate", subFills && "flex-1")}>
                <span aria-hidden className="me-1.5">
                  ·
                </span>
                {sub}
              </span>
            ) : null}
            <ShopPrep shopPrep={line.shopPrep} />
            {flagBelow ? null : <PartFlag line={line} />}
          </div>
          {flagBelow ? (
            <div className="mt-0.5 flex min-w-0 text-xs empty:hidden">
              <PartFlag line={line} lead={false} />
            </div>
          ) : null}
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
        {group.vendor ? (
          <InkVendorLogo vendor={group.vendor} className="min-w-0" />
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
      {/* Right under the Get quote that was clicked, not below a long list of parts. */}
      <VendorQuoteFailure group={group} ctx={actions} />
      <ul className="mt-0.5 flex flex-col">
        {group.lines.map((line) => (
          <PartRow key={line.key} line={line} onOpenPart={onOpenPart} />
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
      {group.handoffs.some((handoff) => needsCredentials(handoff)) ? (
        <p className="mt-1 px-2 text-xs">
          <AddVendorKeyLink />
        </p>
      ) : null}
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

/** Opens Settings → Shop at Vendor accounts, where a key-gated vendor's key is added. */
function AddVendorKeyLink() {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <InlineButton
      tone="muted"
      onClick={() => void navigate({ to: "/settings/shop", hash: "vendor-accounts" })}
    >
      {gt`Add key`}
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
              <li key={line.key} className="ink-part-row min-w-0">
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
                    kind={line.kind}
                    src={line.thumbnailUrl}
                    className="size-9 rounded-md [&_svg]:size-6"
                  />
                  <span className="flex min-w-0 flex-1 flex-col text-start">
                    <span className="text-sm font-medium wrap-anywhere text-foreground/85">
                      {partDisplayName(line)}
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
