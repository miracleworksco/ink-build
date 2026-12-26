import { isRecord } from "./inkUtil";
import type {
  BomReport,
  BuyItem,
  OrderPacket,
  PriceFreshness,
  ProcurementHandoff,
  VendorGroup,
} from "./inkProcurement.types";

const FRESHNESS = new Set<PriceFreshness>([
  "live_quote",
  "live_store_price",
  "observed_catalog",
  "budgetary_estimate",
  "quote_required",
]);

const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const amount = (n: unknown) =>
  n === undefined || (typeof n === "number" && Number.isFinite(n) && n >= 0);
const strings = (list: unknown) =>
  list === undefined || (Array.isArray(list) && list.every((v) => typeof v === "string"));
/** Absent from older engines. Anything unreadable fails the report: it may be a wire not to cut. */
const wiresNotCut = (list: unknown) =>
  list === undefined ||
  (Array.isArray(list) &&
    list.every(
      (held) =>
        isRecord(held) &&
        [held.wire, held.why].every((text) => typeof text === "string" && text.trim() !== ""),
    ));
const url = (value: unknown) =>
  typeof value === "string" && /^https?:\/\//i.test(value) && URL.canParse(value);

function safeguards(raw: Record<string, unknown>) {
  return (
    strings(raw.holds) &&
    (raw.missing_sku_count === undefined || count(raw.missing_sku_count)) &&
    [
      "credentials_required",
      "partial_coverage",
      "sheet_ops_review",
      "in_stock",
      "missing_export",
    ].every((key) => raw[key] === undefined || typeof raw[key] === "boolean") &&
    ["workflow_kind", "workflow", "purchase_hold", "readiness", "line_id"].every(
      (key) => raw[key] === undefined || typeof raw[key] === "string",
    )
  );
}

function validHandoff(raw: unknown): raw is ProcurementHandoff {
  if (
    !isRecord(raw) ||
    typeof raw.vendor !== "string" ||
    !raw.vendor.trim() ||
    !safeguards(raw) ||
    (raw.quote_expires_at != null &&
      (typeof raw.quote_expires_at !== "string" ||
        !Number.isFinite(Date.parse(raw.quote_expires_at)))) ||
    !isRecord(raw.preflight) ||
    !isRecord(raw.pricing) ||
    !isRecord(raw.handoff) ||
    !Array.isArray(raw.items)
  )
    return false;
  const { preflight: p, pricing, handoff: a } = raw;
  if (
    !["pass", "warn", "fail", "not_applicable"].includes(String(p.status)) ||
    typeof p.status !== "string" ||
    !safeguards(p) ||
    !strings(p.errors) ||
    !strings(p.warnings) ||
    (p.cited_rules !== undefined &&
      (!Array.isArray(p.cited_rules) ||
        !p.cited_rules.every(
          (rule) =>
            isRecord(rule) &&
            typeof rule.passed === "boolean" &&
            typeof rule.rule === "string" &&
            (rule.detail === undefined || typeof rule.detail === "string"),
        ))) ||
    !FRESHNESS.has(pricing.freshness as PriceFreshness) ||
    (pricing.lead_times !== undefined &&
      (!Array.isArray(pricing.lead_times) ||
        !pricing.lead_times.every(
          (o) =>
            isRecord(o) &&
            typeof o.label === "string" &&
            typeof o.total === "number" &&
            amount(o.total),
        ))) ||
    !count(pricing.priced_items) ||
    !count(pricing.unpriced_items) ||
    !amount(pricing.order_total) ||
    !amount(pricing.subtotal) ||
    (pricing.expires_at !== undefined &&
      (typeof pricing.expires_at !== "string" ||
        !Number.isFinite(Date.parse(pricing.expires_at)))) ||
    !raw.items.every(
      (i) =>
        isRecord(i) &&
        safeguards(i) &&
        typeof i.id === "string" &&
        typeof i.name === "string" &&
        count(i.quantity) &&
        amount(i.order_cost) &&
        amount(i.unit_price) &&
        strings(i.notes),
    )
  )
    return false;
  switch (a.kind) {
    case "open_checkout_url":
    case "open_cart_url":
      return url(a.url) && strings(a.unresolved_skus) && typeof a.is_private_link === "boolean";
    case "copy_order_pad":
      return (
        typeof a.paste_text === "string" &&
        (!a.upload_url || url(a.upload_url)) &&
        (a.csv_content === undefined || typeof a.csv_content === "string") &&
        (a.filename === undefined || typeof a.filename === "string")
      );
    case "upload_bundle":
      return (
        (!a.upload_url || url(a.upload_url)) &&
        (a.files === undefined ||
          (Array.isArray(a.files) &&
            a.files.every(
              (f) => isRecord(f) && typeof f.path === "string" && typeof f.exists === "boolean",
            )))
      );
    case "open_links":
      return (
        Array.isArray(a.links) &&
        a.links.every((l) => isRecord(l) && url(l.url) && typeof l.name === "string")
      );
    default:
      return false;
  }
}

/** Reject the entire packet if a line or action cannot be trusted. Its summary includes every handoff. */
export function decodeOrderPacket(raw: unknown): OrderPacket | null {
  if (
    !isRecord(raw) ||
    !isRecord(raw.summary) ||
    !Array.isArray(raw.handoffs) ||
    !raw.handoffs.every(validHandoff)
  )
    return null;
  const custom = raw.custom_fabrication === undefined ? [] : raw.custom_fabrication;
  const summary = raw.summary;
  if (
    !strings(summary.in_house_line_ids) ||
    !strings(summary.stock_warnings) ||
    !wiresNotCut(summary.wires_not_cut) ||
    !Array.isArray(custom) ||
    !custom.every(validHandoff) ||
    !amount(summary.live_priced_usd) ||
    !amount(summary.observed_catalog_usd) ||
    !amount(summary.budgetary_estimate_usd) ||
    (summary.vendor_handoffs !== undefined && summary.vendor_handoffs !== raw.handoffs.length) ||
    (summary.custom_fab_handoffs !== undefined && summary.custom_fab_handoffs !== custom.length)
  )
    return null;
  return { ...raw, custom_fabrication: custom } as unknown as OrderPacket;
}

// The copy list can be used before `ink buy` sees the report. Match its hold on
// older lookups that could read a namesake in the calling file, including partial stock.
function uncheckedSource(item: BuyItem | undefined) {
  return (
    typeof item?.source === "string" &&
    item.source_ref_in_definition !== true &&
    item.source.split("+").includes("source_ref")
  );
}

function checkedItem(item: BuyItem): BuyItem {
  if (!uncheckedSource(item) && !uncheckedSource(item?.on_bench?.remaining)) return item;
  const { id, name, category, quantity, source, sku, mpn, instance_paths } = item;
  return {
    id,
    name,
    category,
    quantity,
    source,
    ...(sku && { sku }),
    ...(mpn && { mpn }),
    ...(instance_paths && { instance_paths }),
    vendor: "Unmatched Vendor",
    has_vendor: false,
    purchase_hold:
      item.purchase_hold ??
      "Ink may have taken this part number from a different body with the same name. Make the list again from the design in the latest version of Ink.",
  };
}

/** Accepts a BOM report only when its lists are lists, so rendering never throws, and it says
 * readably which wires not to cut. */
export function decodeBomReport(raw: unknown): BomReport | null {
  if (!isRecord(raw) || !Array.isArray(raw.buy_by_vendor) || !wiresNotCut(raw.wires_not_cut))
    return null;
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  let held = false;
  const groups = raw.buy_by_vendor.filter(isRecord).map((group) => ({
    ...(group as unknown as VendorGroup),
    items: (list(group.items) as VendorGroup["items"]).map((item) => {
      const checked = checkedItem(item);
      if (checked !== item) held = true;
      return checked;
    }),
  }));
  // Omit stale totals so summarizeBom counts and prices the remaining lines.
  let bench = raw.bench;
  if (held && bench) {
    const stocked = groups.flatMap((group) => group.items.filter((item) => item.on_bench));
    bench = {
      matched_lines: stocked.length,
      matched_qty: stocked.reduce(
        (n, i) => n + i.quantity - (i.on_bench?.remaining?.quantity ?? 0),
        0,
      ),
      saved_order_cost_usd: null,
    };
  }
  return {
    ...(raw as unknown as BomReport),
    summary: (!held && isRecord(raw.summary) ? raw.summary : {}) as unknown as BomReport["summary"],
    ...(bench ? { bench: bench as NonNullable<BomReport["bench"]> } : {}),
    buy_by_vendor: groups,
    print_3d: list(raw.print_3d) as BomReport["print_3d"],
    cnc_laser: list(raw.cnc_laser) as BomReport["cnc_laser"],
    pcb_fab: list(raw.pcb_fab) as BomReport["pcb_fab"],
    unclassified: list(raw.unclassified) as BomReport["unclassified"],
  };
}

/** What the Parts surface needs from the Shop Profile: who makes parts, and with what. */
export interface ShopSummary {
  /** Empty for the server's untitled default, which isn't worth repeating beside "Make in-house". */
  readonly name: string;
  /** Undefined until a profile is saved: with no shop set up, the order keeps `ink buy`'s vendors. */
  readonly capabilities: readonly string[] | undefined;
}

/** Decodes a `GET /api/ink/shop-profile` payload; `source: "none"` means nothing is saved yet. */
export function decodeShopSummary(raw: unknown): ShopSummary | null {
  if (!isRecord(raw) || !isRecord(raw.profile)) return null;
  const { name, capabilities } = raw.profile;
  return {
    name: typeof name === "string" && name !== "My Shop" ? name : "",
    capabilities:
      raw.source === "none"
        ? undefined
        : Array.isArray(capabilities)
          ? capabilities.filter((tag): tag is string => typeof tag === "string")
          : [],
  };
}
