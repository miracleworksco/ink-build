import { useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useState } from "react";

import { partDisplayName } from "./inkProcurement.facts";
import { cn } from "../lib/utils";
import { linePrice, vendorCheckout, VendorButton, type ActionContext } from "./InkOrderControls";
import { InkPartThumbnail } from "./InkPartThumbnail";
import { PartFlag, ROW_SURFACE } from "./InkPartsRows";

import type { OrderLine, OrderView } from "./inkProcurement.logic";
import { InkVendorLogo } from "./InkVendorLogo";
import { INK_INSET_FOCUS_RING } from "./inkFocus";

/** Thumbnail, part, qty and price; the vendor column joins once the panel is wide enough. */
const sheetColumns = (priced: boolean) =>
  priced
    ? "grid grid-cols-[2.25rem_minmax(0,1fr)_2.5rem_4.5rem] items-center gap-x-3 @lg/parts:grid-cols-[2.25rem_minmax(0,1fr)_8rem_2.5rem_4.5rem]"
    : "grid grid-cols-[2.25rem_minmax(0,1fr)_2.5rem] items-center gap-x-3 @lg/parts:grid-cols-[2.25rem_minmax(0,1fr)_8rem_2.5rem]";
const SHEET_VENDOR_CELL = "hidden min-w-0 @lg/parts:flex";

type SortKey = "part" | "vendor" | "qty" | "price";
interface Sort {
  readonly key: SortKey;
  readonly descending: boolean;
}

function compareLines(a: OrderLine, b: OrderLine, key: SortKey): number {
  switch (key) {
    case "part":
      return a.name.localeCompare(b.name);
    case "vendor":
      // Unsourced parts sort last either way round.
      if (a.vendor === b.vendor) return 0;
      if (a.vendor === null) return 1;
      if (b.vendor === null) return -1;
      return a.vendor.localeCompare(b.vendor);
    case "qty":
      return a.quantity - b.quantity;
    case "price":
      if (a.cost === b.cost) return 0;
      if (a.cost === null) return 1;
      if (b.cost === null) return -1;
      return a.cost - b.cost;
  }
}

function sortOrderLines(lines: readonly OrderLine[], sort: Sort | null): readonly OrderLine[] {
  if (!sort) return lines;
  return lines.toSorted((a, b) => {
    const order = compareLines(a, b, sort.key);
    // Missing vendors and prices stay at the bottom even when the column is reversed.
    const missing =
      (sort.key === "vendor" && (a.vendor === null || b.vendor === null)) ||
      (sort.key === "price" && (a.cost === null || b.cost === null));
    return sort.descending && !missing ? -order : order;
  });
}

function SheetHeaderCell({
  label,
  sortKey,
  sort,
  onSort,
  align = "start",
  className,
}: {
  readonly label: string;
  readonly sortKey: SortKey;
  readonly sort: Sort | null;
  readonly onSort: (key: SortKey) => void;
  readonly align?: "start" | "end";
  readonly className?: string;
}) {
  const active = sort?.key === sortKey;
  const Arrow = active && sort.descending ? ArrowDownIcon : ArrowUpIcon;
  return (
    <span className={cn("flex min-w-0 items-center", align === "end" && "justify-end", className)}>
      <button
        type="button"
        data-sort={active ? (sort.descending ? "descending" : "ascending") : undefined}
        onClick={() => onSort(sortKey)}
        className={cn(
          INK_INSET_FOCUS_RING,
          "inline-flex max-w-full cursor-pointer items-center gap-0.5 rounded-sm hover:text-foreground",
          align === "end" && "flex-row-reverse",
          active && "text-foreground",
        )}
      >
        <span className="truncate">{label}</span>
        <Arrow aria-hidden className={cn("size-3 shrink-0", !active && "invisible")} />
      </button>
    </span>
  );
}

function SheetRow({
  priced,
  line,
  onOpenPart,
}: {
  readonly priced: boolean;
  readonly line: OrderLine;
  readonly onOpenPart: (line: OrderLine) => void;
}) {
  const gt = useGT();
  const price = linePrice(line);
  const sub = [
    line.category === "make" ? gt`Make` : gt`Buy`,
    line.shopPrep ? gt`Shop prep` : null,
    line.partNumber === line.name ? null : (line.partNumber ?? line.spec),
    line.packQty ? gt`pack of ${{ size: line.packQty }}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      data-part-key={line.key}
      data-part-id={line.partId}
      data-part-open
      className={cn(
        sheetColumns(priced),
        "ink-part-row h-12 w-full rounded-lg px-2 text-start",
        "not-last:border-b not-last:border-border/40",
        ROW_SURFACE,
      )}
      onClick={() => onOpenPart(line)}
    >
      <span>
        <InkPartThumbnail
          kind={line.kind}
          src={line.thumbnailUrl}
          className="size-8 rounded-md [&_svg]:size-5"
        />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium text-foreground/85">
          {partDisplayName(line)}
        </span>
        {sub ||
        line.missingSku ||
        line.outOfStock ||
        line.notInCart ||
        line.problems.some((problem) => problem.tone === "error") ? (
          <span className="flex min-w-0 items-center gap-1 truncate text-xs text-muted-foreground tabular-nums">
            {sub ? <span className="truncate">{sub}</span> : null}
            <PartFlag line={line} lead={sub.length > 0} />
          </span>
        ) : null}
      </span>
      <span className={SHEET_VENDOR_CELL}>
        {line.vendor ? (
          <InkVendorLogo vendor={line.vendor} className="min-w-0 font-normal text-foreground/80" />
        ) : (
          <span className="text-sm text-muted-foreground/70">–</span>
        )}
      </span>
      <span className="text-end text-sm tabular-nums">{line.quantity}</span>
      {price ? <span className="text-end text-sm tabular-nums">{price}</span> : null}
    </button>
  );
}

/** Every part to order as one sortable table, with each vendor's cart below it. */
export function OrderSheet({
  view,
  lines,
  actions,
  onOpenPart,
}: {
  readonly view: OrderView;
  readonly lines: readonly OrderLine[];
  readonly actions: ActionContext;
  readonly onOpenPart: (line: OrderLine) => void;
}) {
  const gt = useGT();
  const [sort, setSort] = useState<Sort | null>(null);
  const onSort = (key: SortKey) =>
    setSort((current) =>
      current?.key !== key
        ? { key, descending: false }
        : current.descending
          ? null
          : { key, descending: true },
    );
  const sorted = sortOrderLines(lines, sort);
  const priced = lines.some((l) => l.cost !== null);
  const carts = view.groups.flatMap((group) => {
    const { primary } = vendorCheckout(group, actions.live);
    return primary ? [{ group, primary }] : [];
  });
  return (
    <div data-ink-parts-sheet className="px-2 pt-1 pb-2">
      <div
        className={cn(
          sheetColumns(priced),
          "h-7 border-b border-border/60 px-2 text-2xs font-medium text-muted-foreground",
        )}
      >
        <span />
        <SheetHeaderCell label={gt`Part`} sortKey="part" sort={sort} onSort={onSort} />
        <SheetHeaderCell
          label={gt`Vendor`}
          sortKey="vendor"
          sort={sort}
          onSort={onSort}
          className={SHEET_VENDOR_CELL}
        />
        <SheetHeaderCell label={gt`Qty`} sortKey="qty" sort={sort} onSort={onSort} align="end" />
        {priced ? (
          <SheetHeaderCell
            label={gt`Price`}
            sortKey="price"
            sort={sort}
            onSort={onSort}
            align="end"
          />
        ) : null}
      </div>
      {sorted.map((line) => (
        <SheetRow priced={priced} key={line.key} line={line} onOpenPart={onOpenPart} />
      ))}
      {carts.length > 0 ? (
        <div
          aria-label={gt`Vendor actions`}
          className="mt-2 flex flex-wrap justify-end gap-1.5 border-t border-border/60 px-2 pt-2.5"
        >
          {carts.map(({ group, primary }) => (
            <VendorButton key={group.key} group={group} action={primary} ctx={actions} asLogo />
          ))}
        </div>
      ) : null}
    </div>
  );
}
