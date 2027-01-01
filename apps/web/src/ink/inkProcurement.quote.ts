import type { HandoffAction, ProcurementHandoff } from "./inkProcurement.types";

/**
 * Where a vendor's price stands once asked. `pending`: a draft cart exists but is not priced yet.
 * `blocked`: the vendor will not quote until its errors are fixed. `at-vendor`: it only shows a
 * price once the files are uploaded to it.
 */
type QuoteState = "live" | "expired" | "pending" | "blocked" | "at-vendor";

export interface LeadTime {
  readonly label: string;
  readonly businessDays: number | null;
  /** The day it ships, as the vendor gave it (`YYYY-MM-DD`). */
  readonly shipDate: string | null;
  readonly total: number;
  readonly currency: string;
  /** The option the order's total is worked out with. */
  readonly inTotal: boolean;
}

export interface GroupQuote {
  readonly state: QuoteState;
  readonly leadTimes: readonly LeadTime[];
  /** When the vendor stops honoring these prices, in epoch milliseconds. */
  readonly validUntil: number | null;
  /** One price covers every part in the cart; the parts carry none of their own. */
  readonly cartPartCount: number;
}

/** Legacy Ink names the adapter but does not publish a workflow. */
export function quotesLive(h: ProcurementHandoff): boolean {
  if (needsCredentials(h)) return true;
  const workflow = h.workflow_kind ?? h.workflow;
  if (workflow && workflow !== "cart_link")
    return [
      "live_quote",
      "automated_quote",
      "draft_cart",
      "automatic_quote",
      "budget_estimate",
    ].includes(workflow);
  return ["oshcut_mcp", "slant3d_mcp", "fabworks_mcp", "ssgmfg_mcp"].includes(h.adapter);
}

/** Answers from dimensions and material with a budget estimate: no part file is sent, and it makes
 * no draft cart. */
export function estimatesOnly(h: ProcurementHandoff): boolean {
  return h.adapter === "ssgmfg_mcp" || (h.workflow_kind ?? h.workflow) === "budget_estimate";
}

/** Planned without an Ink account, which this vendor needs before it answers live. Its catalog prices
 * and links still hold. */
export function needsCredentials(h: ProcurementHandoff) {
  return (
    h.credentials_required ||
    h.preflight.credentials_required ||
    h.readiness === "credentials_required" ||
    (h.workflow_kind ?? h.workflow) === "credentials_required" ||
    h.holds?.includes("credentials_required")
  );
}

/** The shop itself priced this, built a cart or refused the design. */
export function answeredLive(h: ProcurementHandoff): boolean {
  return (
    ["live_quote", "live_store_price", "budgetary_estimate"].includes(h.pricing.freshness) ||
    h.items.some((item) =>
      ["live_quote", "live_store_price", "budgetary_estimate"].includes(item.price_freshness ?? ""),
    ) ||
    (h.pricing.freshness === "quote_required" && cartLinkOf(h) !== null) ||
    h.preflight.status === "fail"
  );
}

export function refused(h: ProcurementHandoff): boolean {
  return (
    h.preflight.status === "fail" ||
    Boolean(
      h.preflight.errors?.length ||
      h.holds?.some(
        (hold) =>
          ![
            "sheet_ops_review",
            "quote_required",
            "partial_coverage",
            "out_of_stock",
            "budget_estimate",
            "missing_sku",
            "credentials_required",
          ].includes(hold),
      ) ||
      h.preflight.missing_export ||
      h.preflight.cited_rules?.some((rule) => !rule.passed) ||
      h.items.some((i) => i.holds?.length || i.purchase_hold),
    ) ||
    (h.readiness !== undefined &&
      ![
        "ready",
        "on_hold",
        "pending",
        "draft",
        "awaiting_configuration",
        "awaiting_pricing",
        "credentials_required",
      ].includes(h.readiness)) ||
    (h.readiness === "on_hold" && !h.holds?.length)
  );
}

/** A cart or checkout already waiting at the vendor. */
export function cartLinkOf(
  handoff: ProcurementHandoff,
): Extract<HandoffAction, { kind: "open_cart_url" | "open_checkout_url" }> | null {
  const action = handoff.handoff;
  return action.kind === "open_cart_url" || action.kind === "open_checkout_url" ? action : null;
}

export function handoffTotal(handoff: ProcurementHandoff): number | null {
  const total = handoff.pricing.order_total ?? handoff.pricing.subtotal;
  // Some planners sum an empty set of prices to zero while a quote is outstanding.
  if (
    total === 0 &&
    (handoff.pricing.unpriced_items > 0 || handoff.pricing.freshness === "quote_required")
  )
    return null;
  return typeof total === "number" && Number.isFinite(total) ? total : null;
}

/** True when a live quote prices the cart as a whole and leaves its parts unpriced. */
export function pricedAsOneCart(handoff: ProcurementHandoff): boolean {
  return (
    handoff.pricing.freshness === "live_quote" &&
    handoffTotal(handoff) !== null &&
    handoff.pricing.unpriced_items === 0 &&
    handoff.items.length > 0 &&
    handoff.items.every((item) => typeof item.order_cost !== "number")
  );
}

function leadTimesOf(handoff: ProcurementHandoff): LeadTime[] {
  const options = Array.isArray(handoff.pricing.lead_times) ? handoff.pricing.lead_times : [];
  const valid = options.filter(
    (option) => typeof option?.label === "string" && Number.isFinite(option.total),
  );
  const total = handoffTotal(handoff);
  const matching = valid.filter((option) => option.total === total);
  // Two options can cost the same; `ink buy` leads with Standard.
  const inTotal =
    matching.find((option) => option.label.toLowerCase() === "standard") ?? matching[0];
  return valid.map((option) => ({
    label: option.label,
    businessDays: typeof option.business_days === "number" ? option.business_days : null,
    shipDate: typeof option.ship_date === "string" ? option.ship_date : null,
    total: option.total,
    currency: option.currency || "USD",
    inTotal: option === inTotal,
  }));
}

/**
 * What one vendor's handoffs say about its price. Null while nobody has asked, so a catalog
 * estimate never reads as a quote. `live` is true once a live check of the whole order has run.
 */
export function groupQuoteOf(
  handoffs: readonly ProcurementHandoff[],
  { now }: { readonly live: boolean; readonly now: number },
): GroupQuote | null {
  const unpriced = (handoff: ProcurementHandoff) => handoff.pricing.freshness === "quote_required";
  const quoted = handoffs.filter((handoff) => handoff.pricing.freshness === "live_quote");
  const expiries = quoted
    .map((handoff) => Date.parse(handoff.pricing.expires_at ?? handoff.quote_expires_at ?? ""))
    .filter((time) => Number.isFinite(time));
  const validUntil = expiries.length > 0 ? Math.min(...expiries) : null;
  const single = handoffs.length === 1 ? quoted[0] : undefined;
  const quote = (state: QuoteState): GroupQuote => ({
    state,
    // Lead times of several separate quotes cannot be added up option by option.
    leadTimes: single ? leadTimesOf(single) : [],
    validUntil,
    cartPartCount: single && pricedAsOneCart(single) ? single.items.length : 0,
  });
  if (!handoffs.length) return quote("blocked");
  if (validUntil !== null && validUntil <= now) return quote("expired");
  if (handoffs.some((h) => unpriced(h) && cartLinkOf(h))) return quote("pending");
  if (quoted.length > 0) return quote("live");
  const uploadsByHand = (h: ProcurementHandoff) => h.handoff.kind === "upload_bundle";
  if (handoffs.some((h) => unpriced(h) && !quotesLive(h) && uploadsByHand(h))) {
    return quote("at-vendor");
  }
  return null;
}

/** A short calendar day such as "Dec 17", from an ISO time or a plain `YYYY-MM-DD`. */
export function formatQuoteDay(value: string, locale: string | undefined): string | null {
  const dayOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  // A plain day is the vendor's calendar day; reading it as UTC would show the day before here.
  const date = dayOnly
    ? new Date(Number(dayOnly[1]), Number(dayOnly[2]) - 1, Number(dayOnly[3]))
    : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(date);
}
