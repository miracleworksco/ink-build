import { getActiveLocale } from "../i18n/messages";
import type { BomReport, BuyItem } from "./inkProcurement.types";

export function formatUsd(value: number): string {
  return formatMoney(value, "USD");
}

/** Retain fractional cents on supplier rates. Only the extended cost rounds to cents. */
export function formatUnitPrice(value: number, currency: string | undefined): string {
  return formatMoney(value, currency, 6);
}

export function formatMoney(
  value: number,
  currency: string | undefined,
  maximumFractionDigits?: number,
): string {
  try {
    return new Intl.NumberFormat(getActiveLocale(), {
      style: "currency",
      currency: currency || "USD",
      ...(maximumFractionDigits !== undefined ? { maximumFractionDigits } : {}),
    }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

/** Match Ink BOM's effective pack size, including catalog-only package sizes. */
export function packOf(item: Pick<BuyItem, "pack_qty" | "price">): number | null {
  const qty = item.pack_qty;
  if (qty && qty > 1) return qty;
  const catalog = item.price?.pack_qty;
  return catalog && catalog > 1 ? catalog : null;
}

/** A pack price needs a known, undisputed number of pieces per pack before copying. */
export function packSizeProblem(item: BuyItem): "conflict" | "cuts" | "unknown" | null {
  const price = item.price;
  if (item.pack_qty != null && price?.pack_qty != null && item.pack_qty !== price.pack_qty)
    return "conflict";
  if (item.cuts_mm?.length && packOf(item) !== null) return "cuts";
  return price?.basis === "pack" && !(item.pack_qty ?? price.pack_qty) ? "unknown" : null;
}

/** Extra packs can be a vendor minimum. Preserve them, but never copy fewer than the pieces need. */
export function packsToOrder(item: BuyItem): number | undefined {
  const size = packOf(item);
  if (size === null) return item.packs_to_order ?? undefined;
  const pieces = Math.max(item.quantity, item.min_order_qty ?? 1);
  return Math.max(item.packs_to_order ?? 1, Math.ceil(pieces / size));
}

/** A pack price and the actual number of packs take precedence over a saved line total. */
export function lineOrderCost(item: BuyItem): number | null {
  const price = item.price;
  // A held line is no part of what an order comes to, before the buying plan arrives as after.
  if (!price?.currency || packSizeProblem(item) || item.purchase_hold) return null;
  const packs = packsToOrder(item);
  if (packs !== undefined) {
    if (price.basis === "pack" && price.pack_price != null && packOf(item) !== null) {
      const cost = roundMoney(price.pack_price * packs);
      return price.pack_price >= 0 && Number.isFinite(cost) ? cost : null;
    }
    if (packs !== item.packs_to_order || item.order_cost == null) return null;
  }
  const cost = item.order_cost ?? item.extended_cost;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : null;
}

/** The engine reprices partial stock at the remaining quantity's tier and pack minimum. A hold or
 * pack dispute on the whole line still applies to what is left of it. */
export function toOrder(item: BuyItem): BuyItem | undefined {
  if (!item.on_bench) return item;
  const left = item.on_bench.remaining;
  const { purchase_hold, pack_qty, price, cuts_mm } = item;
  if (!left) return left;
  const holds = [...new Set([purchase_hold, left.purchase_hold].filter(Boolean))];
  const disputed = packSizeProblem(item) !== null && packSizeProblem(left) === null;
  if (!holds.length && !disputed) return left;
  return {
    ...left,
    ...(holds.length > 0 && { purchase_hold: holds.join("; ") }),
    ...(disputed && { pack_qty, price, cuts_mm }),
  } as BuyItem;
}

/** Bench amounts are net. Never fall back to a gross cost for a stocked order. */
export function summarizeBom(report: BomReport) {
  const { bench, summary } = report;
  // Older binaries omit individual fields. Use only net rows for those
  // fallbacks. An explicitly unknown net cost must stay unknown.
  const count = bench ? bench.need_to_order_lines : summary?.cots_line_items;
  const units = bench ? bench.need_to_order_qty : summary?.cots_total_qty;
  const missing = bench ? bench.unpriced_lines : summary?.cots_missing_price;
  const amount = bench
    ? (bench.need_to_order_cost_usd ?? bench.known_order_subtotal_usd)
    : summary?.known_cots_order_cost_usd;
  const orders = report.buy_by_vendor.flatMap((group) =>
    group.items.flatMap((item) => toOrder(item) ?? []),
  );
  const corrected = orders.some(
    (item) =>
      packSizeProblem(item) ||
      item.purchase_hold ||
      (packsToOrder(item) !== undefined &&
        (packsToOrder(item) !== item.packs_to_order ||
          lineOrderCost(item) !== (item.order_cost ?? item.extended_cost ?? null))),
  );
  const lines = count ?? orders.length;
  const qty = units ?? orders.reduce((n, item) => n + item.quantity, 0);
  // A saved total can still be for one pack when every individual row already says two.
  const checkPacks =
    corrected ||
    (amount != null && orders.length === lines && orders.some((item) => packOf(item) !== null));
  const unpriced =
    (checkPacks ? undefined : missing) ??
    orders.filter((item) => item.price?.currency !== "USD" || lineOrderCost(item) === null).length;
  const partial =
    unpriced > 0 ||
    (bench
      ? Boolean(bench.non_usd_lines)
      : Boolean(Object.keys(summary?.known_cots_non_usd ?? {}).length));
  const recalculate =
    checkPacks || (amount === undefined && bench?.need_to_order_cost_usd !== null);
  const cost = !recalculate
    ? amount
    : orders.length === unpriced
      ? null
      : roundMoney(
          orders.reduce(
            (n, item) => n + (item.price?.currency === "USD" ? (lineOrderCost(item) ?? 0) : 0),
            0,
          ),
        );
  const made = report.pcb_fab;
  const toMake = {
    lines:
      (summary?.print_3d_line_items ?? report.print_3d.length) +
      (summary?.cnc_laser_line_items ?? report.cnc_laser.length) +
      (summary?.unclassified_line_items ?? report.unclassified.length) +
      (summary?.pcb_fab_count ?? made.length),
    qty:
      (summary?.print_3d_total_qty ?? report.print_3d.reduce((n, p) => n + p.quantity, 0)) +
      (summary?.cnc_laser_total_qty ?? report.cnc_laser.reduce((n, p) => n + p.quantity, 0)) +
      (summary?.unclassified_total_qty ?? report.unclassified.reduce((n, p) => n + p.quantity, 0)) +
      made.reduce((n, p) => n + p.quantity, 0),
  };
  const onBench = {
    lines: bench?.matched_lines ?? 0,
    qty: bench?.matched_qty ?? 0,
    savedUsd: bench
      ? corrected || (checkPacks && cost !== amount)
        ? null
        : bench.saved_order_cost_usd
      : 0,
  };
  return {
    toOrder: {
      lines,
      qty,
      unpriced,
      costUsd:
        typeof cost === "number" && Number.isFinite(cost) && !(partial && cost === 0) ? cost : null,
      partial,
    },
    onBench,
    toMake,
    empty: lines === 0 && onBench.lines === 0 && toMake.lines === 0,
  };
}

export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}
