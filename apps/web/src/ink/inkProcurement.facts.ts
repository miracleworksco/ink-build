import { decodePartTrust, type PartTrust } from "@t3tools/contracts/inkPartTrust";
import { fabricationTarget, placementsAgree } from "@t3tools/shared/inkFabrication";
import { msg } from "gt-react";

import { getActiveLocale, m } from "../i18n/messages";
import { formatGrams } from "./inkMass";
import type { PartKind } from "./inkPartThumbnailArt";
import {
  formatMoney,
  formatUnitPrice,
  lineOrderCost,
  packOf,
  packSizeProblem,
} from "./inkProcurement.money";
import type {
  BomReport,
  BuyItem,
  FabProcess,
  MachinedPart,
  PartMass,
  PcbFabItem,
  PrintPart,
  ProcurementItem,
  UnclassifiedPart,
  VendorGroup,
} from "./inkProcurement.types";

/** Later patterns never beat earlier ones on a tie; the match nearest the end of the name wins. */
const KIND_PATTERNS: readonly (readonly [PartKind, RegExp])[] = [
  ["bearing", /\bbearings?\b/gi],
  ["bushing", /\b(bushings?|sleeves?|spacers?)\b/gi],
  ["spring", /\bsprings?\b/gi],
  ["grommet", /\b(grommets?|o-?rings?|gaskets?|seals?|bumpers?)\b/gi],
  ["motor", /\b(motors?|servos?|steppers?|actuators?|gearmotors?)\b/gi],
  ["fastener", /\b(screws?|bolts?|nuts?|washers?|rivets?|standoffs?|studs?|dowels?|pins?)\b/gi],
  ["extrusion", /\b(extrusions?|t-?slot|rails?|tubes?|tubing|channels?|beams?|shafts?|rods?)\b/gi],
  [
    "electronics",
    /\b(pcbs?|boards?|controllers?|drivers?|sensors?|encoders?|batter(y|ies)|cables?|wires?|connectors?|switch(es)?|leds?|displays?|modules?|cameras?)\b/gi,
  ],
  ["sheet", /\b(plates?|sheets?|panels?|brackets?|gussets?)\b/gi],
];

/** The picture a part gets when it has no thumbnail of its own, read from its name. */
export function partKindOf(name: string, fallback: PartKind = "part"): PartKind {
  // "Motor mount plate, 3 mm" is a plate: only the phrase before the sizes names the part.
  const head = name.split(/[,(]/, 1)[0] ?? name;
  let best: PartKind = fallback;
  let bestAt = -1;
  for (const [kind, pattern] of KIND_PATTERNS) {
    for (const match of head.matchAll(pattern)) {
      if (match.index > bestAt) {
        best = kind;
        bestAt = match.index;
      }
    }
  }
  return best;
}

export interface PartFact {
  readonly label: string;
  readonly value: string;
  readonly advisory?: boolean;
}

type OrderLineSource = "buy" | "print" | "machined" | "pcb" | "unclassified";
export type PartCategory = "buy" | "make";

/** What Ink knows about one part, whoever sells it. `InkPartDetail` renders exactly this. */
export interface PartFacts {
  readonly trust?: PartTrust | null;
  readonly source: OrderLineSource;
  /** Exact body from the BOM. Display names lose namespaces and can name an assembly. */
  readonly printTarget?: string;
  readonly alternateSuppliers?: readonly { vendor: string; url: string }[];
  /** How a machined part is made; decides which shop capability covers it. */
  readonly process?: FabProcess;
  readonly machinedPart?: MachinedPart;
  readonly category: PartCategory;
  readonly kind: PartKind;
  /** The vendor's SKU or the maker's part number. Made parts have none. */
  readonly partNumber: string | null;
  /** One plain line for a made part, such as "3D-printed PETG". */
  readonly spec: string | null;
  /** In-house shop prep required on a bought COTS item (e.g. cut to length, tap holes). */
  readonly shopPrep: string | null;
  readonly thumbnailUrl: string | null;
  /** Best direct purchase or vendor cart/product URL when available. */
  readonly purchaseUrl: string | null;
  /** Secondary datasheet or specification URL when distinct from `purchaseUrl`. */
  readonly specUrl: string | null;
  /** Backwards-compatible primary URL (`purchaseUrl ?? specUrl`). */
  readonly url: string | null;
  /** Instance paths in the model, for "show in model". */
  readonly usedIn: readonly string[];
  readonly details: readonly PartFact[];
}

function formatNumber(value: number, maximumFractionDigits = 1, minimumFractionDigits = 0): string {
  return new Intl.NumberFormat(getActiveLocale(), {
    maximumFractionDigits,
    minimumFractionDigits,
  }).format(value);
}

function formatMm(dims: readonly number[]): string {
  return `${dims.map((dim) => formatNumber(dim, dim < 0.1 ? 3 : 1)).join(" × ")} mm`;
}

function massFacts(part: PartMass): PartFact[] {
  const estimate = part.mass_estimate;
  // Cut stock can have several different lengths on one line, with no common unit mass.
  const total = estimate ? !estimate.unit_range_g : part.unit_mass_g == null;
  const range = estimate?.unit_range_g ?? estimate?.total_range_g;
  if (!estimate || !Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite)) {
    return fact(
      total ? m(msg("Total mass")) : m(msg("Mass")),
      formatGrams(total ? part.total_mass_g : part.unit_mass_g),
    );
  }
  const label = total ? m(msg("Est. total mass")) : m(msg("Est. mass"));
  const status = estimate.unsettled
    ? m(msg("Not converged"))
    : estimate.sampled
      ? m(msg("Sampled"))
      : null;
  const [low, high] = range.map((grams) =>
    grams < 10 ? formatNumber(grams, 1, 1) : formatNumber(grams, 0),
  );
  const grams = low === high ? `${low} g` : `${low}–${high} g`;
  return fact(label, status ? `${grams} · ${status}` : grams);
}

function formatMinutes(minutes: number): string {
  const whole = Math.round(minutes);
  if (whole < 60) return m(msg`${{ minutes: whole }} min`);
  return m(msg`${{ hours: Math.floor(whole / 60) }} h ${{ minutes: whole % 60 }} min`);
}

/** Only `data:image/…`, http(s) and same-origin paths may become an `<img src>`. */
export function safeThumbnailUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  return /^(data:image\/|https?:\/\/|\/(?!\/))/i.test(url) ? url : null;
}

export function fact(label: string, value: string | null | undefined): PartFact[] {
  return value ? [{ label, value }] : [];
}

function processLabel(process: FabProcess): string {
  switch (process) {
    case "laser_cut":
      return m(msg("Laser-cut"));
    case "sheet_metal":
      return m(msg("Sheet metal"));
    case "cnc_turn":
      return m(msg("CNC-turned"));
    default:
      return m(msg("CNC-milled"));
  }
}

export function assumedProcessLabel(process: FabProcess): string {
  return m(msg`${{ process: processLabel(process) }} (assumed)`);
}

export function resolvePictureUrl(
  part: {
    readonly thumbnail_url?: string;
    readonly image_url?: string;
    readonly id?: string;
    readonly instance_paths?: readonly string[];
  },
  _revision: number | null,
  _allowRender: boolean,
  knownPicture?: string | null,
): string | null {
  const direct =
    safeThumbnailUrl(part.thumbnail_url) ?? safeThumbnailUrl(part.image_url) ?? knownPicture;
  if (direct) return direct;
  return null;
}

const PACK_NOTE_PATTERN = /\bpack(s|\(s\))?\b/i;

export function filterNotes(
  notes: readonly string[],
  packQty: number | null,
  separator = " ",
): string | null {
  const kept = notes
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && (packQty === null || !PACK_NOTE_PATTERN.test(entry)));
  return kept.length > 0 ? kept.join(separator) : null;
}

const DATASHEET_URL_PATTERN =
  /\.pdf(?:[?#]|$)|\/(?:datasheets?|spec[-_]?sheets?|specs|documents?|pdf)(?:\/|[?#]|$)/i;

function normalizeHttpUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function sameUrl(left: string | null, right: string | null): boolean {
  if (!left || !right) return false;
  return left.replace(/\/+$/, "").toLowerCase() === right.replace(/\/+$/, "").toLowerCase();
}

/**
 * Separates a part's direct purchase/cart URL from any distinct datasheet or specification URL so
 * clicking a product title takes buyers straight to ordering rather than dumping them on a PDF.
 */
export function resolvePartUrls(input: {
  readonly purchaseUrl?: string | null | undefined;
  readonly explicitUrl?: string | null | undefined;
  readonly lookupUrl?: string | null | undefined;
  readonly specUrl?: string | null | undefined;
  readonly datasheetUrl?: string | null | undefined;
}): { readonly purchaseUrl: string | null; readonly specUrl: string | null } {
  const directPurchase = normalizeHttpUrl(input.purchaseUrl);
  const explicit = normalizeHttpUrl(input.explicitUrl);
  const lookup = normalizeHttpUrl(input.lookupUrl);
  const explicitSpec = normalizeHttpUrl(input.datasheetUrl) ?? normalizeHttpUrl(input.specUrl);

  const isDatasheetUrl = (candidate: string | null): boolean =>
    candidate !== null && DATASHEET_URL_PATTERN.test(candidate);

  const buyCandidates = [directPurchase, explicit, lookup];
  const purchaseUrl =
    buyCandidates.find((candidate) => candidate !== null && !isDatasheetUrl(candidate)) ?? null;

  const specCandidates = [
    explicitSpec,
    isDatasheetUrl(directPurchase) ? directPurchase : null,
    isDatasheetUrl(explicit) ? explicit : null,
    isDatasheetUrl(lookup) ? lookup : null,
    lookup,
  ];
  const specUrl =
    specCandidates.find((candidate) => candidate !== null && !sameUrl(candidate, purchaseUrl)) ??
    null;

  return { purchaseUrl, specUrl };
}

export const UNKNOWN_FACTS: Omit<PartFacts, "kind"> = {
  source: "buy",
  category: "buy",
  partNumber: null,
  spec: null,
  shopPrep: null,
  thumbnailUrl: null,
  purchaseUrl: null,
  specUrl: null,
  url: null,
  usedIn: [],
  details: [],
};

/** Old order packets also used a blank name or "Unknown" for an unmatched vendor. */
export function supplierName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const key = raw.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return !key || key === "unknown" || key === "unmatchedvendor" ? null : raw.trim();
}

export function supplierFor(group: VendorGroup, item: BuyItem): string | null {
  return group.matched_vendor === false || item.has_vendor === false
    ? null
    : supplierName(group.vendor);
}

export function stockNumber(item: Pick<BuyItem, "sku" | "mpn">): string | null {
  return item.sku?.trim() || item.mpn?.trim() || null;
}

export function buyFacts(item: BuyItem, revision: number | null, vendor: string | null): PartFacts {
  const fallback: PartKind =
    item.category === "fastener"
      ? "fastener"
      : item.category === "electronics" || item.category === "sensor"
        ? "electronics"
        : "part";
  const partNumber = stockNumber(item);
  const packQty = packOf(item);
  const shopPrep = item.shop_prep?.trim() || null;
  const price = packSizeProblem(item) ? null : item.price;
  const totalCost = lineOrderCost(item);
  const packPrice =
    price?.basis === "pack" && typeof price.pack_price === "number" ? price.pack_price : null;
  const unitPrice = typeof price?.unit_price === "number" ? price.unit_price : null;
  const each =
    packPrice !== null
      ? totalCost !== null && Math.abs(packPrice - totalCost) < 0.005
        ? null
        : m(msg`${{ price: formatMoney(packPrice, price?.currency) }} per pack`)
      : unitPrice !== null
        ? item.quantity <= 1 || (totalCost !== null && Math.abs(unitPrice - totalCost) < 0.005)
          ? null
          : formatUnitPrice(unitPrice, price?.currency)
        : null;
  const urls = resolvePartUrls({
    purchaseUrl: item.purchase_url,
    lookupUrl: item.lookup_url,
    specUrl: item.spec_url,
    datasheetUrl: item.datasheet_url,
  });
  return {
    ...UNKNOWN_FACTS,
    trust: decodePartTrust(item.trust),
    // Another seller is no answer to why a line is held.
    alternateSuppliers: (item.purchase_hold || packSizeProblem(item)
      ? []
      : (item.alternate_suppliers ?? [])
    ).flatMap((supplier) => {
      const url = resolvePartUrls({ purchaseUrl: supplier.url }).purchaseUrl;
      return url && supplier.vendor && supplier.vendor !== vendor && !sameUrl(url, urls.purchaseUrl)
        ? [{ vendor: supplier.vendor, url }]
        : [];
    }),
    kind: partKindOf(item.name, fallback),
    partNumber,
    shopPrep,
    thumbnailUrl: resolvePictureUrl(item, revision, true),
    purchaseUrl: vendor ? urls.purchaseUrl : null,
    specUrl: urls.specUrl,
    url: vendor ? (urls.purchaseUrl ?? urls.specUrl) : null,
    usedIn: item.instance_paths ?? [],
    details: [
      ...fact(m(msg("Shop prep")), shopPrep),
      ...fact(m(msg("Each")), each),
      ...fact(m(msg("Maker")), item.manufacturer),
      ...fact(m(msg("Maker part no.")), item.mpn && item.mpn !== partNumber ? item.mpn : null),
      ...fact(m(msg("Footprint")), item.footprint),
      ...massFacts(item),
      ...fact(m(msg("Notes")), item.notes ? filterNotes([item.notes], packQty) : null),
    ],
  };
}

export function printTargetOf(part: PrintPart): string | undefined {
  // Keep the exact Ink symbol (including qualified names and generated instance paths).
  const body = fabricationTarget(part);
  if (!body) return undefined;
  const printable =
    body.length <= 512 && body.split("/").every((name) => /^[^\s\p{Cc}():;"]+$/u.test(name));
  return printable ? body : undefined;
}

export function printFacts(part: PrintPart, revision: number | null): PartFacts {
  const printTarget = printTargetOf(part);
  return {
    ...UNKNOWN_FACTS,
    source: "print",
    ...(printTarget ? { printTarget } : {}),
    category: "make",
    kind: "print",
    spec: m(msg`3D-printed ${{ material: part.material }}`),
    thumbnailUrl: resolvePictureUrl(part, revision, true),
    usedIn: part.instance_paths ?? [],
    details: [
      ...fact(m(msg("Material")), part.material),
      ...fact(m(msg("Size")), formatMm(part.envelope_mm)),
      ...fact(m(msg("Filament")), formatGrams(part.est_filament_mass_g)),
      ...fact(
        m(msg("Print time")),
        typeof part.est_print_time_min === "number" ? formatMinutes(part.est_print_time_min) : null,
      ),
    ],
  };
}

/** Keep exact catalog numbers and model identifiers intact for copying and matching. */
export function partDisplayName(part: {
  readonly name: string;
  readonly partNumber: string | null;
}): string {
  const { name } = part;
  if (name === part.partNumber || !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(name)) return name;
  return name.charAt(0).toUpperCase() + name.slice(1).replaceAll("_", " ");
}

/** The grade and temper identify the stock. The process already describes its form. */
export function materialLabel(material: string): string {
  if (!/^[a-z]+(?:-[a-z0-9]+)+$/.test(material)) return material;
  const stock = material.replace(/-sheet$/, "");
  const alloy = /^(aluminum|steel|stainless-steel|brass|copper|titanium)-([0-9][a-z0-9-]*)$/.exec(
    stock,
  );
  const title = (slug: string) =>
    slug
      .split("-")
      .map((word) => word[0]!.toUpperCase() + word.slice(1))
      .join(" ");
  return alloy ? `${alloy[2]!.toUpperCase()} ${title(alloy[1]!)}` : title(stock);
}

function materialSpec(part: MachinedPart | UnclassifiedPart): string | null {
  const { material, material_note: note } = part;
  if (!material) return note || null;
  const base = materialLabel(material);
  if (!note) return base;
  return note.startsWith(material) ? note.replace(material, base) : `${base} (${note})`;
}

/** The supplier description can be embedded in the material or supplied separately. */
function sheetMaterial(part: MachinedPart) {
  const raw = part.material.trim();
  const embedded = /^(.+?)\s+\((OSH Cut .+)\)$/i.exec(raw);
  const base = materialLabel(embedded?.[1] ?? raw);
  const note = part.material_note ?? embedded?.[2];
  const stock = /^OSH Cut\s+([^,]+),\s*([\d.]+)\s*in(?:,\s*R[\d.]+\s*in)?$/i.exec(note ?? "");
  const grade = stock?.[1]?.trim();
  const [specified = "", ...familyWords] = base.split(" ");
  // Only take a temper or gauge from stock that matches the specified grade.
  const matches = grade && (specified === grade || specified === grade.split("-")[0]);
  const supplierMm = stock ? Number(stock[2]) * 25.4 : null;
  const family = familyWords.join(" ");
  const material = matches
    ? family && grade.toLowerCase().includes(family.toLowerCase())
      ? grade
      : base.replace(/^\S+/, grade)
    : stock
      ? base
      : materialSpec(part);
  const vendor =
    !matches && stock && supplierMm ? `OSH Cut ${grade} · ${formatNumber(supplierMm, 2)} mm` : null;
  // The folded envelope measures overall height, not the gauge of the blank.
  const gauge =
    part.sheet_thickness_mm ??
    (matches ? supplierMm : null) ??
    (part.process === "laser_cut" ? Math.min(...part.envelope_mm) : null);
  const thickness =
    gauge && gauge > 0 && Number.isFinite(gauge) ? formatNumber(gauge, gauge < 1 ? 3 : 2) : null;
  return { material, thickness, vendor };
}

function stockLabel(part: MachinedPart): string {
  // The enclosing stock includes cutting margins. Only the flat pattern gives the blank size.
  const blank = "flat_blank_mm" in part ? part.flat_blank_mm : null;
  const legacy = /flat blank\s*\(([\d.]+)\s*[×x]\s*([\d.]+)\s*mm/i.exec(part.stock_form);
  const dims = Array.isArray(blank) ? blank : legacy ? [Number(legacy[1]), Number(legacy[2])] : [];
  const bends = part.bend_count ?? Number(/(\d+)\s+bend/i.exec(part.stock_form)?.[1]);
  const count = bends === 1 ? "1 bend" : bends > 1 ? `${formatNumber(bends)} bends` : null;
  if (dims.length === 2 && dims.every((dim) => Number.isFinite(dim) && dim > 0)) {
    const size = formatMm(dims.map((dim) => (dim < 10 ? dim : Math.round(dim))));
    const label = `${size} flat blank`;
    return count ? `${label} · ${count}` : label;
  }
  if (/^formed sheet/i.test(part.stock_form)) {
    const unknown = "Flat pattern unavailable";
    return count ? `${unknown} · ${count}` : unknown;
  }
  return `${formatMm(part.raw_stock_mm)} ${part.stock_form}`.trim();
}

export function machinedFacts(part: MachinedPart, revision: number | null): PartFacts {
  const sheet = part.process === "laser_cut" || part.process === "sheet_metal";
  const process = part.process_inferred
    ? assumedProcessLabel(part.process)
    : processLabel(part.process);
  const { material, thickness, vendor } = sheet
    ? sheetMaterial(part)
    : { material: materialSpec(part), thickness: null, vendor: null };
  return {
    ...UNKNOWN_FACTS,
    source: "machined",
    machinedPart: part,
    process: part.process,
    category: "make",
    kind: sheet ? "sheet" : partKindOf(part.name),
    spec:
      thickness && material
        ? m(msg`${{ process }} · ${{ material }} · ${{ thickness }} mm`)
        : `${process} · ${material ?? part.material}`,
    thumbnailUrl: resolvePictureUrl(part, revision, true),
    usedIn: part.instance_paths ?? [],
    details: [
      ...fact(m(msg("Process")), process),
      ...fact(m(msg("Material")), thickness ? `${material} · ${thickness} mm` : material),
      ...fact(m(msg("Size")), formatMm(part.envelope_mm)),
      ...fact(m(msg("Stock")), stockLabel(part)),
      ...massFacts(part),
      ...fact(m(msg("Vendor stock")), vendor),
    ],
  };
}

export function pcbFacts(board: PcbFabItem, revision: number | null): PartFacts {
  const fabUrl = normalizeHttpUrl(board.fab_url);
  return {
    ...UNKNOWN_FACTS,
    source: "pcb",
    category: "make",
    kind: "electronics",
    spec: m(
      msg`${{ layers: board.layers }}-layer PCB, ${{ size: formatMm([board.width_mm, board.height_mm]) }}`,
    ),
    thumbnailUrl: resolvePictureUrl(board, revision, false),
    purchaseUrl: fabUrl,
    url: fabUrl,
    details: [
      ...fact(m(msg("Layers")), String(board.layers)),
      ...fact(m(msg("Size")), formatMm([board.width_mm, board.height_mm])),
      ...fact(m(msg("Thickness")), `${formatNumber(board.thickness_mm)} mm`),
      ...fact(m(msg("Components")), String(board.component_count)),
    ],
  };
}

export function unclassifiedFacts(part: UnclassifiedPart, revision: number | null): PartFacts {
  // The BOM uses three zeros without a volume when it can't bound the part.
  // Empty parts have a known zero volume, and a flat part can have a zero axis.
  const dims = part.envelope_mm;
  const hasSize =
    Array.isArray(dims) &&
    dims.length === 3 &&
    dims.every((mm) => Number.isFinite(mm) && mm >= 0) &&
    (dims.some((mm) => mm > 0) || Number.isFinite(part.solid_volume_cm3));
  const reason = typeof part.reason === "string" ? part.reason.trim() : "";
  return {
    ...UNKNOWN_FACTS,
    source: "unclassified",
    category: "make",
    kind: partKindOf(part.name),
    spec: materialSpec(part),
    thumbnailUrl: resolvePictureUrl(part, revision, true),
    usedIn: part.instance_paths ?? [],
    details: [
      ...fact(m(msg("Material")), materialSpec(part)),
      ...fact(
        m(msg("Cut length")),
        typeof part.cut_length_mm === "number" ? `${formatNumber(part.cut_length_mm, 3)} mm` : null,
      ),
      ...fact(m(msg("Size")), hasSize ? formatMm(dims) : null),
      ...massFacts(part),
      ...(!hasSize && reason
        ? [
            {
              label: m(msg("Notes")),
              value: reason.replace(" (shown as zeros)", ""),
              advisory: true,
            },
          ]
        : fact(m(msg("Notes")), reason)),
    ],
  };
}

export type IndexedFacts = PartFacts & { readonly canonicalPartId?: string };

/** Every BOM part by id and by name, so an `ink buy` line can find its geometry and specs. */
export function bomFactsIndex(report: BomReport | null, revision: number | null) {
  const ids = new Map<string, IndexedFacts | null>();
  const names = new Map<string, IndexedFacts | null>();
  const boards = new Map<string, IndexedFacts | null>();
  const add = (part: { line_id?: string; id?: string; name: string }, facts: PartFacts | null) => {
    const entry = facts && { ...facts, canonicalPartId: part.id || part.line_id || part.name };
    for (const id of [part.line_id, part.id]) {
      if (typeof id !== "string" || !id.trim() || ids.get(id) === entry) continue;
      ids.set(id, ids.has(id) ? null : entry);
    }
    names.set(part.name, names.has(part.name) ? null : entry);
    if (facts?.source === "pcb") boards.set(part.name, boards.has(part.name) ? null : entry);
  };
  for (const group of report?.buy_by_vendor ?? []) {
    for (const item of group.items) {
      const vendor = supplierFor(group, item);
      add(item, buyFacts(item, revision, vendor));
    }
  }
  for (const part of report?.print_3d ?? []) add(part, printFacts(part, revision));
  for (const part of report?.cnc_laser ?? []) add(part, machinedFacts(part, revision));
  for (const board of report?.pcb_fab ?? []) add(board, pcbFacts(board, revision));
  // These never enter a vendor order. Reserve their names and IDs against false matches.
  for (const part of report?.unclassified ?? []) add(part, null);

  return (item: ProcurementItem): IndexedFacts | undefined => {
    // Vendor IDs may differ, but two known IDs must agree. A body or mirror ID
    // always names specific geometry, even when it isn't in this BOM.
    const byLine = item.line_id ? ids.get(item.line_id) : undefined;
    const byId = ids.get(item.id);
    if (byLine === null || byId === null || (byLine && byId && byLine !== byId)) return;
    const match = byLine ?? byId;
    for (const id of [item.id, item.line_id]) {
      if (id && /^(custom|mirror):/.test(id) && id !== match?.canonicalPartId) return;
    }
    if (match) {
      if (
        (match.source === "print" || match.source === "machined") &&
        !placementsAgree(item.instance_paths, match.usedIn)
      )
        return;
      return match;
    }
    // The plan adds a machine-specific source path to PCB IDs. The BOM and
    // checklist use the board name, which must be unique among boards.
    if (item.id.startsWith("pcb:")) return boards.get(item.name) ?? undefined;
    // Older packets can still display a unique name's description. Never
    // borrow its identity, sourcing, evidence or model placements.
    const named = names.get(item.name);
    if (!named) return;
    return {
      ...UNKNOWN_FACTS,
      kind: named.kind,
      source: named.source,
      category: named.category,
      thumbnailUrl: named.thumbnailUrl,
      spec: named.spec,
      details: named.category === "make" ? named.details : [],
    };
  };
}
