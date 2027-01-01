import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { searchable } from "./inkUtil";
import { orderPadText, sortHandoffs } from "./inkProcurement.actions";
import {
  cleanVendorText,
  holdText,
  uploadReminder,
  vendorProblems,
  type OrderProblem,
} from "./inkProcurement.checks";
import {
  assumedProcessLabel,
  bomFactsIndex,
  buyFacts,
  fact,
  filterNotes,
  machinedFacts,
  materialLabel,
  partKindOf,
  pcbFacts,
  printFacts,
  resolvePartUrls,
  resolvePictureUrl,
  supplierName,
  supplierFor,
  stockNumber,
  unclassifiedFacts,
  UNKNOWN_FACTS,
  type IndexedFacts,
  type PartCategory,
  type PartFact,
  type PartFacts,
} from "./inkProcurement.facts";
import {
  packSizeProblem,
  formatUnitPrice,
  packOf,
  packsToOrder,
  lineOrderCost,
  roundMoney,
  summarizeBom,
  toOrder,
} from "./inkProcurement.money";
import {
  estimatesOnly,
  groupQuoteOf,
  handoffTotal,
  pricedAsOneCart,
  quotesLive,
  refused,
  type GroupQuote,
} from "./inkProcurement.quote";
import type {
  BomReport,
  BuyItem,
  OrderPacket,
  PriceFreshness,
  ProcurementHandoff,
  ProcurementItem,
} from "./inkProcurement.types";

export interface OrderLine extends PartFacts {
  readonly key: string;
  /** Stable part identity across BOM and catalog handoff refreshes. */
  readonly partId: string;
  readonly name: string;
  /** Null when nobody sells it yet: the line sits under Unsourced. */
  readonly vendor: string | null;
  readonly quantity: number;
  /** Pack size when the vendor only sells packs. */
  readonly packQty: number | null;
  readonly cost: number | null;
  readonly priceTerms?: string | null;
  readonly currency: string | undefined;
  readonly benchName: string | null;
  /** True only for unpriced custom fabrication lines that require a shop quote. */
  readonly quote: boolean;
  /** Priced as part of its vendor's one cart total, with no price of its own. */
  readonly inCartQuote: boolean;
  readonly missingSku?: boolean;
  readonly outOfStock: boolean;
  readonly notInCart: boolean;
  /** What the vendor's checks said about this part by name. */
  readonly problems: readonly OrderProblem[];
}

/**
 * Each part's folded search text, built the first time a search reaches it. Lines are rebuilt
 * only when the order itself changes, so typing never folds the same part twice.
 */
const partSearchText = new WeakMap<OrderLine, string>();

function searchTextOf(line: OrderLine): string {
  let text = partSearchText.get(line);
  if (text === undefined) {
    text = searchable(
      [
        line.name,
        line.partNumber,
        line.spec,
        line.machinedPart?.material,
        line.vendor,
        line.benchName,
      ]
        .filter((value): value is string => Boolean(value))
        .join(" "),
    );
    partSearchText.set(line, text);
  }
  return text;
}

/**
 * What was typed into the Parts search, folded once, as a test for each part: every word must
 * appear in its name, part number, spec, vendor or shop on hand. Null when nothing is typed, so
 * callers can keep their unfiltered lists as they are.
 */
export function partQueryMatcher(query: string): ((line: OrderLine) => boolean) | null {
  const words = searchable(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  return (line) => {
    const text = searchTextOf(line);
    return words.every((word) => text.includes(word));
  };
}

export interface OrderGroup {
  readonly key: string;
  readonly vendor: string | null;
  readonly category: PartCategory;
  readonly lines: readonly OrderLine[];
  readonly subtotal: number | null;
  readonly currency: string | undefined;
  /** True when at least one custom fabrication line in this group needs a quote. */
  readonly needsQuote: boolean;
  /** True when this vendor section represents custom fabrication rather than a catalog store. */
  readonly customFab: boolean;
  readonly priceFreshness: PriceFreshness | "mixed" | null;
  /** Where a live price stands once the vendor has been asked; null for a catalog estimate. */
  readonly quote: GroupQuote | null;
  readonly unpricedCount: number;
  readonly hiddenOutOfStock?: number;
  readonly advisories: readonly string[];
  readonly handoffs: readonly ProcurementHandoff[];
  /** `SKU<TAB>QTY` rows when only the BOM is known (no `ink buy`). */
  readonly listText: string | null;
  readonly problems: readonly OrderProblem[];
}

export interface OrderView {
  readonly groups: readonly OrderGroup[];
  readonly unsourced: OrderGroup | null;
  /** COTS vendor groups (plus any unsourced Buy items) to purchase. */
  readonly buyGroups: readonly OrderGroup[];
  /** Custom fabrication vendors, then Make in-house, then made parts that still need a quote. */
  readonly makeGroups: readonly OrderGroup[];
  readonly bench: readonly OrderLine[];
  readonly total: number | null;
  readonly currency: string;
  readonly partialTotal: boolean;
  /** Automated vendor groups still waiting on a quote. */
  readonly quotes: number;
  /** Plain-English 1-line provenance note explaining whether totals are live or estimated. */
  readonly priceProvenance: string | null;
  /** Concise tooltip explaining how the displayed prices were obtained. */
  readonly priceProvenanceDetail: string | null;
  /** A live check uploads custom part files to outside shops, so it asks first. */
  readonly sendsPartFiles: boolean;
  /** The shop a live check asks for a budget estimate, which takes dimensions but no files. */
  readonly estimateVendor: string | null;
  /** The order has store lines, whose prices and stock a live check can look up. */
  readonly checksStores: boolean;
  readonly empty: boolean;
}

export interface OrderViewOptions {
  /** True once a live check of the whole order has run for this model. */
  readonly live?: boolean;
  /** The current time in epoch milliseconds, for telling a live quote from an expired one. */
  readonly now?: number;
}

function packFacts(packQty: number | null, quantity: number, packs?: number): PartFact[] {
  if (packQty === null) return [];
  const count = Math.max(1, packs ?? Math.ceil(quantity / packQty));
  return fact(
    m(msg("Order")),
    count === 1
      ? m(msg`1 pack of ${{ size: packQty }}`)
      : m(msg`${{ count }} packs of ${{ size: packQty }}`),
  );
}

function lineFromBuyItem(item: BuyItem, vendor: string | null, revision: number | null): OrderLine {
  const disputed = packSizeProblem(item);
  const skipped = disputed !== null || Boolean(item.purchase_hold || item.cuts_mm?.length);
  const facts = buyFacts(item, revision, skipped ? null : vendor);
  const cost = lineOrderCost(item);
  const packQty = skipped ? null : packOf(item);
  return {
    ...facts,
    key: `bom:${item.vendor}:${item.id}`,
    partId: item.id || item.name,
    name: item.name,
    vendor,
    quantity: item.quantity,
    packQty,
    cost,
    currency: item.price?.currency,
    priceTerms:
      cost !== null && typeof item.price?.note === "string" ? item.price.note.trim() || null : null,
    benchName: item.on_bench?.bench_name ?? null,
    quote: false,
    inCartQuote: false,
    outOfStock: false,
    notInCart: skipped,
    problems: disputed
      ? [
          {
            tone: "error",
            parts: [item.name],
            text:
              disputed === "unknown"
                ? m(msg("Confirm the number of pieces per pack before ordering."))
                : disputed === "cuts"
                  ? `${m(msg("Sources disagree"))} · ${m(msg`1 pack of ${{ size: packOf(item) }}`)} / ${item.cuts_mm!.map((mm) => `${mm} mm`).join(" + ")}`
                  : `${m(msg("Sources disagree"))} · ${m(msg`1 pack of ${{ size: item.pack_qty }}`)} / ${m(msg`1 pack of ${{ size: item.price?.pack_qty }}`)}`,
          },
        ]
      : item.purchase_hold
        ? [{ tone: "error", parts: [item.name], text: holdText(item.purchase_hold) }]
        : [],
    details: [
      ...packFacts(packQty, item.quantity, packsToOrder(item)),
      ...fact(m(msg("Catalog date")), cost !== null ? item.price?.observed_at : null),
      ...facts.details,
    ],
  };
}

function lineFromMadePart(
  facts: PartFacts,
  part: {
    readonly line_id?: string;
    readonly id?: string;
    readonly name: string;
    readonly quantity: number;
  },
): OrderLine {
  return {
    ...facts,
    key: part.line_id ?? `${facts.source}:${part.name}`,
    partId: part.line_id || part.id || part.name,
    name: part.name,
    vendor: null,
    quantity: part.quantity,
    packQty: null,
    cost: null,
    currency: undefined,
    benchName: null,
    quote: false,
    inCartQuote: false,
    outOfStock: false,
    notInCart: false,
    problems: [],
  };
}

function matchesUnresolved(item: ProcurementItem, unresolved: readonly string[]): boolean {
  if (unresolved.length === 0) return false;
  const codes = new Set(
    [item.sku, item.mpn, item.name]
      .filter((value): value is string => Boolean(value))
      .map((value) => value.trim().toLowerCase()),
  );
  return unresolved.some((code) => codes.has(code.trim().toLowerCase()));
}

function lineFromHandoffItem(
  item: ProcurementItem,
  handoff: ProcurementHandoff,
  index: number,
  vendor: string | null,
  facts: IndexedFacts | undefined,
  fromCustomFab: boolean,
  revision: number | null,
): OrderLine {
  const { alternateSuppliers, ...known }: PartFacts = facts ?? {
    ...UNKNOWN_FACTS,
    kind: partKindOf(item.name),
  };
  const blocked = refused(handoff);
  const made = fromCustomFab || known.source !== "buy";
  const action = handoff.handoff;
  const link =
    !item.purchase_hold && action.kind === "open_links"
      ? action.links.find((entry) => entry.name === item.name && entry.sku === item.sku)?.url
      : undefined;
  const packQty = packOf(item);
  const unquoted =
    item.price_freshness === "quote_required" ||
    handoff.pricing.freshness === "quote_required" ||
    (handoff.pricing.priced_items === 0 && handoff.pricing.unpriced_items > 0);
  const price = (value: number | undefined) =>
    !blocked && typeof value === "number" && !(unquoted && value === 0) ? value : null;
  const cost = price(item.order_cost);
  const unitPrice = price(item.unit_price);
  const perPack = packQty !== null && item.price_freshness !== "observed_catalog";
  const currency = item.currency ?? handoff.pricing.currency;
  const showEach =
    unitPrice !== null &&
    (perPack ? item.order_quantity : item.quantity) > 1 &&
    (cost === null || Math.abs(unitPrice - cost) >= 0.005);
  const eachValue = showEach
    ? perPack
      ? m(msg`${{ price: formatUnitPrice(unitPrice, currency) }} per pack`)
      : formatUnitPrice(unitPrice, currency)
    : null;
  // Older packets kept only the newest date for the vendor, even on mixed orders.
  const catalog = cost !== null && item.price_freshness === "observed_catalog";
  const observed = catalog
    ? (item.observed_at ?? (handoff.items.length === 1 ? handoff.pricing.observed_at : null))
    : null;
  const each = m(msg("Each"));
  const vendorFacts: PartFact[] = [
    ...packFacts(packQty, item.quantity, item.order_quantity),
    ...fact(m(msg("Catalog date")), observed),
    ...fact(each, eachValue),
    ...fact(m(msg("Stock")), item.in_stock === false ? m(msg("Out of stock")) : null),
  ];
  const seen = new Set([each, ...vendorFacts.map((entry) => entry.label)]);
  const partNumber = made ? null : (stockNumber(item) ?? known.partNumber);
  const assumed = item.assumed_process ? assumedProcessLabel(item.assumed_process) : null;
  const unresolved = action.kind === "open_cart_url" ? (action.unresolved_skus ?? []) : [];
  const inCartQuote = !blocked && made && cost === null && pricedAsOneCart(handoff);
  const material = known.details.find((entry) => entry.label === m(msg("Material")))?.value;
  const materialWords = new Set(material?.toLowerCase().match(/[a-z0-9]+/g));
  const notesLabel = m(msg("Notes"));
  // The handoff can repeat a note from the BOM alongside its own instructions.
  const bomNote = known.details.find((entry) => entry.label === notesLabel)?.value;
  const vendorNotes = (item.notes ?? [])
    .map(cleanVendorText)
    .filter((note) => note.trim() !== bomNote)
    .filter((note) => {
      // Preserve different vendor grades and any additional instructions.
      const match = /^material:\s*(.+)$/i.exec(note);
      if (!match || !material) return true;
      const words = match[1]!.toLowerCase().match(/[a-z0-9]+/g);
      return !words?.every((word) => materialWords.has(word) || word === "sheet");
    })
    // The cart price is already shown on the order.
    .filter((note) => !(inCartQuote && /cart quote/i.test(note)));
  const filteredNotes = filterNotes(vendorNotes, packQty, " · ");
  const shopPrep = item.shop_prep?.trim() || known.shopPrep;
  const shopPrepLabel = m(msg("Shop prep"));
  const urls = resolvePartUrls({
    purchaseUrl: item.url || link || known.purchaseUrl,
    explicitUrl: known.url,
    specUrl: item.spec_url ?? known.specUrl,
    datasheetUrl: item.datasheet_url,
  });
  return {
    ...known,
    ...(!blocked && alternateSuppliers?.length ? { alternateSuppliers } : {}),
    trust: known.trust ?? null,
    category: made ? "make" : "buy",
    shopPrep,
    key: item.line_id ?? `${handoff.adapter}:${handoff.vendor}:${item.id}:${index}`,
    partId: item.line_id || facts?.canonicalPartId || item.id || item.name,
    name: item.name,
    vendor,
    partNumber,
    spec: made ? (known.spec ?? assumed ?? (item.sku ? materialLabel(item.sku) : null)) : null,
    usedIn: known.usedIn.length ? known.usedIn : (item.instance_paths ?? []),
    thumbnailUrl: resolvePictureUrl(item, revision, true, known.thumbnailUrl),
    purchaseUrl: made || blocked || !vendor ? null : urls.purchaseUrl,
    specUrl: urls.specUrl,
    url: made || blocked || !vendor ? null : (urls.purchaseUrl ?? urls.specUrl),
    quantity: item.quantity,
    packQty,
    cost,
    currency,
    priceTerms:
      catalog && typeof item.price_note === "string" ? item.price_note.trim() || null : null,
    benchName: null,
    quote: cost === null && vendor !== null && made && !inCartQuote,
    inCartQuote,
    missingSku:
      !made &&
      Boolean(
        handoff.missing_sku_count &&
        !item.sku?.trim() &&
        !(item.manufacturer?.trim() && item.mpn?.trim()),
      ),
    outOfStock: item.in_stock === false,
    notInCart: Boolean(item.purchase_hold) || matchesUnresolved(item, unresolved),
    // Unsourced lines have no vendor actions, but still need the planner's reason.
    problems:
      vendor === null && item.purchase_hold
        ? [{ tone: "error", parts: [item.name], text: holdText(item.purchase_hold) }]
        : [],
    details: [
      ...(shopPrep && !known.details.some((entry) => entry.label === shopPrepLabel)
        ? fact(shopPrepLabel, shopPrep)
        : []),
      ...vendorFacts,
      ...known.details.filter((entry) => !seen.has(entry.label)),
      ...(item.sheet_ops_review ||
      handoff.sheet_ops_review ||
      handoff.holds?.includes("sheet_ops_review")
        ? [
            {
              label: m(msg("Before ordering")),
              value: m(msg("Check tapping, countersinks and other secondary operations.")),
              advisory: true,
            },
          ]
        : []),
      ...(handoff.pricing.freshness === "budgetary_estimate"
        ? fact(m(msg("Estimate")), handoff.pricing.note || action.instructions)
        : []),
      // The stock the vendor matched is the thing to check before ordering a made part.
      ...(made && !known.details.some((entry) => entry.label === m(msg("Vendor stock")))
        ? fact(m(msg("Vendor stock")), item.sku)
        : []),
      ...fact(notesLabel, filteredNotes),
    ],
  };
}

function lineSubtotal(lines: readonly Pick<OrderLine, "cost" | "currency">[]) {
  const priced = lines.filter((line) => line.cost !== null);
  // Match Ink's currency preference at both levels so vendor order cannot change the subtotal.
  const currencies = new Set(priced.map((line) => line.currency ?? "USD"));
  const currency = currencies.has("USD") ? "USD" : [...currencies].toSorted()[0];
  const costs = priced.filter((line) => (line.currency ?? "USD") === currency);
  return {
    currency,
    subtotal: costs.length
      ? roundMoney(costs.reduce((sum, line) => sum + (line.cost ?? 0), 0))
      : null,
  };
}

interface GroupDraft {
  readonly vendor: string | null;
  readonly lines: OrderLine[];
  readonly handoffs: ProcurementHandoff[];
  customFab: boolean;
  unpricedCount: number;
  listText: string | null;
}

function groupFreshness(
  handoffs: readonly ProcurementHandoff[],
  currency: string | undefined,
  hasCost: boolean,
): OrderGroup["priceFreshness"] {
  if (handoffs.length === 0) return hasCost ? "observed_catalog" : null;
  const kinds = new Set<PriceFreshness>();
  for (const { items, pricing } of handoffs) {
    const priced = items.filter((item) => typeof item.order_cost === "number");
    if (!priced.length && (pricing.currency ?? "USD") === currency) kinds.add(pricing.freshness);
    for (const item of priced) {
      if ((item.currency ?? pricing.currency ?? "USD") === currency)
        kinds.add(item.price_freshness ?? pricing.freshness);
    }
  }
  if (kinds.has("budgetary_estimate")) return "budgetary_estimate";
  if (kinds.has("observed_catalog") && (kinds.has("live_quote") || kinds.has("live_store_price")))
    return "mixed";
  if (kinds.has("observed_catalog")) return "observed_catalog";
  if (kinds.has("live_quote")) return "live_quote";
  if (kinds.has("live_store_price")) return "live_store_price";
  return kinds.has("quote_required") ? "quote_required" : null;
}

function finishGroup(draft: GroupDraft, options: Required<OrderViewOptions>): OrderGroup {
  // Minimum order total (packs, setup fees) when priced, else the subtotal.
  const accepted = draft.handoffs.filter((h) => !refused(h));
  const totals = accepted.map((handoff) => ({
    total: handoffTotal(handoff),
    currency: handoff.pricing.currency,
  }));
  const currencies = new Set(totals.map((t) => t.currency ?? "USD"));
  const vendorTotal =
    totals.length > 0 && totals.every((t) => t.total !== null) && currencies.size === 1
      ? roundMoney(totals.reduce((sum, t) => sum + (t.total ?? 0), 0))
      : null;
  const { subtotal, currency } =
    vendorTotal !== null
      ? { subtotal: vendorTotal, currency: totals[0]?.currency ?? "USD" }
      : lineSubtotal(draft.lines);
  const category: PartCategory =
    draft.customFab ||
    (draft.lines.length > 0 && draft.lines.every((line) => line.category === "make"))
      ? "make"
      : "buy";
  const quote = draft.handoffs.length ? groupQuoteOf(accepted, options) : null;
  const findings = draft.handoffs.length
    ? vendorProblems(draft.handoffs)
    : draft.lines.flatMap((line) => line.problems);
  const advisories = new Set<string>();
  if (
    draft.handoffs.some(
      (h) =>
        h.sheet_ops_review ||
        h.holds?.includes("sheet_ops_review") ||
        h.items.some((item) => item.sheet_ops_review),
    )
  )
    advisories.add(m(msg("Check tapping and countersinks")));
  // Decide scope before filtering for search. Each detail still has its own full findings.
  const problems = findings.filter((problem) => {
    if (
      problem.tone !== "warning" ||
      draft.lines.length < 2 ||
      !draft.lines.every((line) => problem.parts.includes(line.name))
    )
      return true;
    advisories.add(problem.text);
    return false;
  });
  const reminder = quote?.state === "at-vendor" ? uploadReminder(accepted) : null;
  if (reminder) problems.push({ tone: "warning", parts: [], text: reminder });
  return {
    key: draft.vendor ?? "unsourced",
    vendor: draft.vendor,
    category,
    lines: draft.lines.map((line) => {
      // Without a vendor handoff each finding already belongs to its line, even for namesakes.
      if (!draft.handoffs.length) return line;
      const own = findings.filter((problem) => problem.parts.includes(line.name));
      return own.length > 0 ? { ...line, problems: own } : line;
    }),
    subtotal,
    currency,
    needsQuote: draft.lines.some((line) => line.quote),
    customFab: draft.customFab,
    priceFreshness: groupFreshness(accepted, currency, subtotal !== null),
    quote,
    advisories: [...advisories],
    unpricedCount: draft.handoffs.length
      ? draft.unpricedCount
      : draft.lines.filter((line) => line.category === "buy" && line.cost === null).length,
    handoffs: draft.handoffs,
    listText: draft.listText,
    problems,
  };
}
function splitUnsourcedByCategory(
  unsourced: OrderGroup | null,
  inHouse: Set<string>,
): {
  readonly buy: OrderGroup | null;
  readonly make: OrderGroup | null;
  readonly quote: OrderGroup | null;
} {
  if (!unsourced) return { buy: null, make: null, quote: null };
  const buyLines = unsourced.lines.filter((line) => line.category === "buy");
  const makeLines = unsourced.lines.filter(
    (line) => line.category === "make" && inHouse.has(line.partId),
  );
  const unassignedLines = unsourced.lines.filter(
    (line) => line.category === "make" && !inHouse.has(line.partId),
  );
  const makeSlice = (
    key: string,
    category: PartCategory,
    lines: readonly OrderLine[],
  ): OrderGroup | null => {
    if (lines.length === 0) return null;
    const { subtotal, currency } = lineSubtotal(lines);
    return {
      ...unsourced,
      problems: unsourced.problems.filter((problem) =>
        lines.some((line) => problem.parts.includes(line.name)),
      ),
      unpricedCount: category === "buy" ? unsourced.unpricedCount : 0,
      key,
      category,
      lines,
      subtotal,
      currency,
      needsQuote: lines.some((line) => line.quote),
      priceFreshness: subtotal !== null ? "observed_catalog" : null,
    };
  };
  return {
    buy: makeSlice("unsourced:buy", "buy", buyLines),
    make: makeSlice("in-house:make", "make", makeLines),
    quote: makeSlice("unsourced:make", "make", unassignedLines),
  };
}

function summarizePriceProvenance(
  groups: readonly OrderGroup[],
  total: number | null,
  currency: string,
  quotes: number,
  summary?: OrderPacket["summary"],
): { readonly label: string | null; readonly detail: string | null } {
  const pricedGroups = groups.filter(
    (group) => group.subtotal !== null && (group.currency ?? "USD") === currency,
  );
  const hasLive =
    summary?.live_priced_usd != null
      ? summary.live_priced_usd > 0
      : pricedGroups.some(
          (group) =>
            group.priceFreshness === "mixed" ||
            group.priceFreshness === "live_quote" ||
            group.priceFreshness === "live_store_price",
        );
  const hasCatalog =
    summary?.observed_catalog_usd != null
      ? summary.observed_catalog_usd > 0
      : pricedGroups.some(
          (group) =>
            group.priceFreshness === "mixed" || group.priceFreshness === "observed_catalog",
        );
  if (total !== null && total > 0) {
    if (
      summary?.budgetary_estimate_usd ||
      pricedGroups.some((group) => group.priceFreshness === "budgetary_estimate")
    ) {
      return { label: m(msg("Includes a budgetary estimate")), detail: null };
    }
    if (hasLive && hasCatalog) {
      return {
        label: m(msg("Live prices + catalog estimates")),
        detail: m(
          msg(
            "Combines live vendor quotes with published catalog estimates. Shipping and taxes are excluded.",
          ),
        ),
      };
    }
    if (hasLive) {
      return {
        label: m(msg("Live vendor prices")),
        detail: m(
          msg("Fetched live from vendor carts or quote APIs. Shipping and taxes vary at checkout."),
        ),
      };
    }
    return {
      label: m(msg("Catalog estimates")),
      detail: m(
        msg(
          "Estimated from published vendor catalog pricing. Excludes shipping, taxes, and unquoted custom parts.",
        ),
      ),
    };
  }
  if (quotes > 0) {
    return {
      label: m(msg("Custom parts need quotes")),
      detail: m(msg("Custom-fabricated parts have no price until a fabrication shop quotes them.")),
    };
  }
  return { label: null, detail: null };
}

/**
 * One list of what to order, grouped by vendor: from the `ink buy` packet when there is one,
 * else straight from the BOM. Ink Buy owns routing and shop preferences.
 */
export function buildOrderView(
  report: BomReport | null,
  packet: OrderPacket | null,
  revision: number | null = null,
  _shopCapabilities?: readonly string[],
  { live = false, now = Date.now() }: OrderViewOptions = {},
): OrderView {
  let adjustedPlan = false;
  let sendsPartFiles = false;
  let estimateVendor: string | null = null;

  const drafts = new Map<string, GroupDraft>();
  const draftFor = (vendor: string | null): GroupDraft => {
    const key = vendor ?? "";
    let draft = drafts.get(key);
    if (!draft) {
      draft = {
        vendor,
        lines: [],
        handoffs: [],
        customFab: false,
        unpricedCount: 0,
        listText: null,
      };
      drafts.set(key, draft);
    }
    return draft;
  };

  if (packet) {
    const factsFor = bomFactsIndex(report, revision);
    const cots = sortHandoffs(packet.handoffs).map((handoff) => ({ handoff, customFab: false }));
    const custom = sortHandoffs(packet.custom_fabrication ?? []).map((handoff) => ({
      handoff,
      customFab: true,
    }));
    for (const { handoff, customFab } of [...cots, ...custom]) {
      const vendor = supplierName(handoff.vendor);
      const blocked = refused(handoff);
      if (blocked) adjustedPlan = true;
      const draft = draftFor(vendor);

      handoff.items.forEach((item, index) => {
        const known = factsFor(item);
        const line = lineFromHandoffItem(item, handoff, index, vendor, known, customFab, revision);
        draft.lines.push(line);
      });
      if (customFab && quotesLive(handoff)) {
        if (estimatesOnly(handoff)) estimateVendor = vendor;
        else sendsPartFiles = true;
      }
      if (vendor !== null) draft.handoffs.push(handoff);
      if (customFab) draft.customFab = true;
      else if (!blocked) draft.unpricedCount += handoff.pricing.unpriced_items;
    }
  } else if (report) {
    for (const group of report.buy_by_vendor) {
      const supplier = group.matched_vendor === false ? null : supplierName(group.vendor);
      for (const gross of group.items) {
        const item = toOrder(gross);
        if (!item) continue;
        const vendor = supplierFor(group, item);
        draftFor(vendor).lines.push(lineFromBuyItem(item, vendor, revision));
      }
      const draft = supplier ? drafts.get(supplier) : null;
      if (draft) draft.listText = orderPadText(group) || null;
    }
    const madeParts = [
      ...report.print_3d.map((part) => ({ part, facts: printFacts(part, revision) })),
      ...report.cnc_laser.map((part) => ({ part, facts: machinedFacts(part, revision) })),
    ];
    for (const { part, facts: partFacts } of madeParts) {
      const line = lineFromMadePart(partFacts, part);
      draftFor(null).lines.push(line);
    }
    for (const board of report.pcb_fab) {
      const boardFacts = pcbFacts(board, revision);
      draftFor(null).lines.push(lineFromMadePart(boardFacts, board));
    }
  }
  const inHouse = new Set(packet?.summary?.in_house_line_ids);
  if (report && inHouse.size) {
    for (const part of report.print_3d)
      if (inHouse.has(part.line_id ?? part.id))
        draftFor(null).lines.push(lineFromMadePart(printFacts(part, revision), part));
    for (const part of report.cnc_laser)
      if (inHouse.has(part.line_id ?? part.id))
        draftFor(null).lines.push(lineFromMadePart(machinedFacts(part, revision), part));
    for (const board of report.pcb_fab)
      if (board.line_id && inHouse.has(board.line_id))
        draftFor(null).lines.push(lineFromMadePart(pcbFacts(board, revision), board));
  }
  // `ink buy` leaves unclassified parts out of the packet; they still have to come from somewhere.
  for (const part of report?.unclassified ?? []) {
    draftFor(null).lines.push(lineFromMadePart(unclassifiedFacts(part, revision), part));
  }

  const all = [...drafts.values()]
    .filter((draft) => draft.lines.length > 0)
    .map((draft) => finishGroup(draft, { live, now }));
  const groups = all.filter((group) => group.vendor !== null);
  const bench = (report?.buy_by_vendor ?? []).flatMap((group) =>
    group.items
      .filter((item) => item.on_bench)
      .map((item) => {
        // Stock has no vendor order or gross pack price.
        const { price: _price, pack_qty: _pack, packs_to_order: _packs, ...stock } = item;
        const line = lineFromBuyItem(stock, supplierFor(group, item), revision);
        return {
          ...line,
          key: item.on_bench?.remaining ? "bench:" + line.key : line.key,
          quantity: Math.max(0, item.quantity - (item.on_bench?.remaining?.quantity ?? 0)),
          cost: null,
        };
      }),
  );
  const unsourced = all.find((group) => group.vendor === null) ?? null;
  const split = splitUnsourcedByCategory(unsourced, inHouse);
  const buyGroups = [
    ...groups.filter((group) => group.category === "buy"),
    ...(split.buy ? [split.buy] : []),
  ];
  const makeGroups = [
    ...groups.filter((group) => group.category === "make"),
    ...(split.make ? [split.make] : []),
    ...(split.quote ? [split.quote] : []),
  ];
  // Excluded quotes cannot contribute to the displayed order. Use the
  // live-quote merge only when the displayed plan differs from the packet.
  const active = all.filter((group) => group.quote?.state !== "expired");
  const summary = adjustedPlan || active.length !== all.length ? undefined : packet?.summary;
  const bom = !packet && report ? summarizeBom(report).toOrder : null;
  // The packet separates the three USD sources. Whole-cart quotes, minimums
  // and mixed vendor pricing have already been accounted for by the planner.
  const packetUsd =
    summary &&
    Number.isFinite(summary.live_priced_usd) &&
    Number.isFinite(summary.observed_catalog_usd)
      ? roundMoney(
          summary.live_priced_usd +
            summary.observed_catalog_usd +
            (summary.budgetary_estimate_usd ?? 0),
        )
      : null;
  const usd = packetUsd ?? bom?.costUsd;
  const hasForeign = all.some(
    (group) => group.currency && group.currency !== "USD" && group.subtotal !== null,
  );
  const incomplete = Boolean(
    active.length !== all.length ||
    summary?.unpriced_lines ||
    summary?.quote_required_handoffs ||
    (summary?.pricing_complete ?? summary?.order_complete) === false ||
    bom?.partial,
  );
  // Legacy packets and single-currency foreign orders have no USD summary.
  const fallback =
    (usd == null && !bom) || (hasForeign && !usd)
      ? lineSubtotal(active.map((group) => ({ cost: group.subtotal, currency: group.currency })))
      : null;
  const currency = fallback?.currency ?? "USD";
  const total = fallback
    ? fallback.subtotal
    : usd === 0 && (incomplete || !all.some((group) => group.subtotal !== null))
      ? null
      : (usd ?? null);
  const quotes = all.filter((group) => group.needsQuote && group.handoffs.some(quotesLive)).length;
  const provenance = summarizePriceProvenance(active, total, currency, quotes, summary);
  return {
    groups,
    unsourced,
    buyGroups,
    makeGroups,
    bench,
    total,
    currency,
    partialTotal:
      incomplete ||
      all.some(
        (group) =>
          (group.subtotal !== null && (group.currency ?? "USD") !== currency) ||
          group.lines.some(
            (line) =>
              line.quote ||
              line.source === "unclassified" ||
              line.priceTerms ||
              (line.cost !== null && (line.currency ?? "USD") !== currency) ||
              (line.category === "buy" && line.cost === null && !line.inCartQuote),
          ),
      ),
    quotes,
    priceProvenance: provenance.label,
    priceProvenanceDetail: provenance.detail,
    sendsPartFiles,
    estimateVendor,
    checksStores: packet?.handoffs.some((handoff) => handoff.items.length > 0) ?? false,
    empty: all.length === 0,
  };
}
