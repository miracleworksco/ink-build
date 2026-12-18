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

/** Minimum purchase cost, in the currency attached to the line. */
export function lineOrderCost(item: BuyItem): number | null {
  if (!item.price?.currency) return null;
  const cost = item.order_cost ?? item.extended_cost;
  return typeof cost === "number" && Number.isFinite(cost) ? cost : null;
}

/** The engine reprices partial stock at the remaining quantity's tier and pack minimum. */
export function toOrder(item: BuyItem) {
  return item.on_bench ? item.on_bench.remaining : item;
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
  const missingAmount = amount === undefined && bench?.need_to_order_cost_usd !== null;
  const legacy =
    count == null || units == null || missing == null || missingAmount
      ? report.buy_by_vendor.flatMap((group) => group.items.flatMap((item) => toOrder(item) ?? []))
      : [];
  const lines = count ?? legacy.length;
  const qty = units ?? legacy.reduce((n, item) => n + item.quantity, 0);
  const unpriced =
    missing ??
    legacy.filter((item) => item.price?.currency !== "USD" || lineOrderCost(item) === null).length;
  const partial =
    unpriced > 0 ||
    (bench
      ? Boolean(bench.non_usd_lines)
      : Boolean(Object.keys(summary?.known_cots_non_usd ?? {}).length));
  const cost =
    missingAmount && lines > unpriced
      ? roundMoney(
          legacy.reduce(
            (n, item) => n + (item.price?.currency === "USD" ? (lineOrderCost(item) ?? 0) : 0),
            0,
          ),
        )
      : amount;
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
    savedUsd: bench ? bench.saved_order_cost_usd : 0,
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
