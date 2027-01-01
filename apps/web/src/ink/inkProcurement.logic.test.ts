import { describe, expect, it, vi } from "vite-plus/test";

import { ornamentState } from "./fixtures/nameOrnament";
import { enclosureCutParts, oshCutPackets } from "./fixtures/oshcutOrderPackets";
import { canGetQuote, orderPadText, sortHandoffs, vendorActions } from "./inkProcurement.actions";
import { vendorProblems } from "./inkProcurement.checks";
import { decodeOrderPacket, decodeShopSummary } from "./inkProcurement.decode";
import { partKindOf, resolvePartUrls, safeThumbnailUrl } from "./inkProcurement.facts";
import { buildOrderView, partQueryMatcher, type OrderView } from "./inkProcurement.logic";
import { summarizeBom } from "./inkProcurement.money";
import { makeBomReport as report, makeBuyItem } from "./testHelpers";
import type {
  BomReport,
  BuyItem,
  HandoffAction,
  OrderPacket,
  PrintPart,
  ProcurementHandoff,
  VendorGroup,
} from "./inkProcurement.types";

const item = (overrides: Partial<BuyItem> & Pick<BuyItem, "id">): BuyItem =>
  makeBuyItem({ name: overrides.id, ...overrides });

const usd = (unit_price: number) => ({ currency: "USD", basis: "each" as const, unit_price });

function group(items: readonly BuyItem[], vendor = "McMaster-Carr"): VendorGroup {
  return {
    vendor,
    matched_vendor: true,
    line_count: items.length,
    total_quantity: items.reduce((sum, i) => sum + i.quantity, 0),
    priced_subtotal_usd: null,
    order_subtotal_usd: null,
    priced_lines: 0,
    unpriced_lines: 0,
    items,
  };
}

function handoff(
  action: HandoffAction,
  overrides: Partial<ProcurementHandoff> = {},
): ProcurementHandoff {
  return {
    rung: 2,
    vendor: "McMaster-Carr",
    adapter: "order_pad_mcmaster",
    preflight: { status: "pass" },
    pricing: { freshness: "observed_catalog", priced_items: 1, unpriced_items: 0 },
    handoff: action,
    items: [],
    safety: { order_placed: false, payment_submitted: false, human_approval_required: true },
    ...overrides,
  };
}

describe("summarizeBom", () => {
  it("uses the separately priced remainder for both the order and the copy list", () => {
    const remaining = item({
      id: "slide",
      sku: "S350",
      quantity: 4,
      price: usd(42),
      order_cost: 168,
    });
    const slides = group([
      {
        ...remaining,
        quantity: 5,
        price: usd(38),
        order_cost: 190,
        on_bench: { bench_id: "a", bench_name: "Shop", match_kind: "sku", remaining },
      },
    ]);
    const bom = report({
      buy_by_vendor: [slides],
      summary: {
        cots_line_items: 1,
        cots_total_qty: 5,
        known_cots_order_cost_usd: 190,
      } as BomReport["summary"],
      bench: {
        profile_path: "shop.md",
        profile_item_count: 1,
        matched_qty: 1,
        matched_lines: 1,
        need_to_order_lines: 1,
        need_to_order_qty: 4,
        need_to_order_cost_usd: 168,
        saved_order_cost_usd: 22,
        unpriced_lines: 0,
      },
    });
    expect(summarizeBom(bom).toOrder).toMatchObject({ costUsd: 168, qty: 4 });
    const legacy = { ...bom, bench: { matched_lines: 1 } as NonNullable<BomReport["bench"]> };
    expect(summarizeBom(legacy).toOrder).toMatchObject({ costUsd: 168, qty: 4 });
    expect(
      summarizeBom({ ...legacy, bench: { ...legacy.bench, need_to_order_cost_usd: null } }).toOrder
        .costUsd,
    ).toBeNull();
    expect(orderPadText(slides)).toBe("S350\t4");
    expect(buildOrderView(bom, null)).toMatchObject({
      total: 168,
      bench: [{ quantity: 1 }],
      groups: [{ lines: [{ quantity: 4, cost: 168 }] }],
    });
  });
  it("splits lines into to order, on your bench and to make, with only USD order costs summed", () => {
    const summary = summarizeBom(
      report({
        buy_by_vendor: [
          group([
            item({ id: "screw", quantity: 25, price: usd(0.3), order_cost: 8.42 }),
            item({ id: "bolt", quantity: 4 }),
            item({
              id: "nut",
              quantity: 6,
              price: usd(0.1),
              order_cost: 2.5,
              on_bench: { bench_id: "kit", bench_name: "M3 kit", match_kind: "fastener_kit" },
            }),
          ]),
          group(
            [
              item({
                id: "rupee",
                price: { currency: "INR", basis: "each", unit_price: 9 },
                order_cost: 9,
              }),
            ],
            "Robu",
          ),
        ],
        print_3d: [{ quantity: 2 } as BomReport["print_3d"][number]],
        unclassified: [{ quantity: 1 } as BomReport["unclassified"][number]],
        bench: {
          profile_path: "/b.json",
          profile_item_count: 1,
          matched_lines: 1,
          matched_qty: 6,
          need_to_order_lines: 3,
          need_to_order_qty: 30,
          saved_order_cost_usd: 2.5,
          need_to_order_cost_usd: 8.42,
        },
      }),
    );
    expect(summary).toEqual({
      toOrder: { lines: 3, qty: 30, costUsd: 8.42, unpriced: 2, partial: true },
      onBench: { lines: 1, qty: 6, savedUsd: 2.5 },
      toMake: { lines: 2, qty: 3 },
      empty: false,
    });
  });

  it("handles no bench and nothing priced, and reports an empty design as empty", () => {
    const noBench = summarizeBom(
      report({ buy_by_vendor: [group([item({ id: "a", quantity: 2 })])] }),
    );
    expect(noBench.onBench).toEqual({ lines: 0, qty: 0, savedUsd: 0 });
    expect(noBench.toOrder).toEqual({
      lines: 1,
      qty: 2,
      costUsd: null,
      unpriced: 1,
      partial: true,
    });
    expect(summarizeBom(report()).empty).toBe(true);
  });
});

const pad: HandoffAction = {
  kind: "copy_order_pad",
  format: "tsv",
  paste_text: "90128A231\t1",
  csv_content: "Part Number,Quantity\n90128A231,1\n",
  filename: "mcmaster.csv",
  upload_url: "https://www.mcmaster.com/order-pad",
  instructions: "",
};
const quoteRequired = { freshness: "quote_required" as const, priced_items: 0, unpriced_items: 1 };
const upload: HandoffAction = {
  kind: "upload_bundle",
  upload_url: "https://oshcut.com/upload",
  instructions: "",
};
const packetOf = (
  handoffs: readonly ProcurementHandoff[],
  custom_fabrication: readonly ProcurementHandoff[] = [],
) => ({ handoffs, custom_fabrication }) as unknown as OrderPacket;
const line = (id: string, extra: Partial<ProcurementHandoff["items"][number]> = {}) => ({
  id,
  name: id,
  quantity: 1,
  order_quantity: 1,
  price_freshness: "observed_catalog" as const,
  ...extra,
});

describe("buildOrderView", () => {
  it.each([
    { pricing_complete: false, order_complete: true, partial: true },
    { pricing_complete: true, order_complete: false, partial: false },
    { pricing_complete: undefined, order_complete: false, partial: true },
  ])("labels the price independently of order destinations %o", ({ partial, ...flags }) => {
    const packet = decodeOrderPacket({
      summary: { ...flags, observed_catalog_usd: 4, live_priced_usd: 0 },
      handoffs: [handoff(pad, { items: [line("bolt", { order_cost: 4 })] })],
    });
    expect(buildOrderView(null, packet)).toMatchObject({ total: 4, partialTotal: partial });
  });

  it("explains unknown sizes, keeps measured zeros and labels the known cost as a subtotal", () => {
    const blank = { quantity: 1, envelope_mm: [0, 0, 0] as const };
    const bom = report({
      buy_by_vendor: [group([item({ id: "bolt", price: usd(4), order_cost: 4 })])],
      unclassified: [
        {
          ...blank,
          id: "lead",
          name: "Lead",
          reason: "Extent search stopped. Size unknown (shown as zeros).",
          cut_length_mm: 50,
        },
        {
          ...blank,
          id: "empty",
          name: "Empty",
          reason: "Empty shape",
          solid_volume_cm3: 0,
          unit_mass_g: 0,
        },
        { ...blank, id: "foil", name: "Foil", reason: "No process", envelope_mm: [20, 0.04, 0] },
      ],
    });
    const view = buildOrderView(bom, null);
    expect(view).toMatchObject({ total: 4, partialTotal: true });
    const [lead, empty, foil] = view.unsourced!.lines;
    expect(lead!.details).toEqual([
      { label: "Cut length", value: "50 mm" },
      { label: "Notes", value: "Extent search stopped. Size unknown.", advisory: true },
    ]);
    expect(empty!.details.map((entry) => entry.value)).toEqual([
      "0 × 0 × 0 mm",
      "0 g",
      "Empty shape",
    ]);
    expect(foil!.details.map((entry) => entry.value)).toEqual(["20 × 0.04 × 0 mm", "No process"]);

    // A vendor line in an older order must not inherit the lead's warning or cut length.
    const packet = packetOf([handoff(pad, { items: [line("vendor-id", { name: "Lead" })] })]);
    expect(buildOrderView(bom, packet).groups[0]!.lines[0]).toMatchObject({
      source: "buy",
      details: [],
    });
  });

  it("keeps a budgetary estimate separate from catalog and live prices", () => {
    const packet = decodeOrderPacket({
      summary: {
        observed_catalog_usd: 4,
        live_priced_usd: 12,
        budgetary_estimate_usd: 27,
        unpriced_lines: 1,
      },
      handoffs: [
        handoff(pad, {
          items: [line("panel", { price_freshness: "budgetary_estimate", order_cost: 27 })],
          pricing: { freshness: "budgetary_estimate", priced_items: 1, unpriced_items: 0 },
        }),
      ],
    });
    expect(packet?.handoffs[0]?.pricing.freshness).toBe("budgetary_estimate");
    expect(buildOrderView(null, packet)).toMatchObject({
      total: 43,
      partialTotal: true,
      priceProvenance: "Includes a budgetary estimate",
    });
  });
  it("does not claim a zero cost when a packet has only missing quotes", () => {
    const packet = decodeOrderPacket({
      summary: { observed_catalog_usd: 0, live_priced_usd: 0 },
      handoffs: [handoff(upload, { pricing: quoteRequired, items: [line("panel")] })],
    });
    expect(buildOrderView(null, packet).total).toBeNull();
  });
  it("does not turn an unquoted vendor's zero subtotal into a price", () => {
    const missing = handoff(upload, {
      pricing: { ...quoteRequired, subtotal: 0 },
      items: [line("panel", { price_freshness: "quote_required", order_cost: 0, unit_price: 0 })],
    });
    const view = buildOrderView(report({}), packetOf([], [missing]));
    expect(view.groups[0]).toMatchObject({ subtotal: null, lines: [{ cost: null, quote: true }] });
    expect(view.partialTotal).toBe(true);
  });

  it("keeps placeholder sellers out of orders and leaves a searchable maker number", () => {
    const part = {
      id: "spring",
      sku: "  ",
      mpn: "LC063G08M",
      lookup_url: "https://example.com/search",
    };
    expect(orderPadText(group([item(part)]))).toBe("LC063G08M\t1");
    const bom = report({ buy_by_vendor: [group([item(part)], "Unknown")] });
    const packet = packetOf([
      handoff(pad, {
        vendor: "Unmatched-Vendor",
        items: [line(part.id, { ...part, url: part.lookup_url })],
      }),
    ]);
    for (const plan of [null, packet]) {
      const view = buildOrderView(bom, plan);
      expect(view.groups).toHaveLength(0);
      const unsourced = view.buyGroups[0]!;
      expect(vendorActions(unsourced)).toEqual({ primary: null, menu: [] });
      expect(unsourced.lines[0]).toMatchObject({ partNumber: part.mpn, purchaseUrl: null });
      expect(partQueryMatcher(part.mpn)!(unsourced.lines[0]!)).toBe(true);
    }
  });

  it("keeps catalog dates on their own priced lines, including older single-item packets", () => {
    const date = "2026-09-04";
    const older = "2025-08-01";
    const bom = report({
      buy_by_vendor: [
        group([item({ id: "live", price: { ...usd(12), observed_at: older }, order_cost: 12 })]),
      ],
    });
    const pricing = {
      freshness: "observed_catalog" as const,
      priced_items: 3,
      unpriced_items: 1,
      observed_at: date,
    };
    const lines = [
      line("dated", { order_cost: 12, observed_at: older }),
      line("legacy", { order_cost: 13 }),
      line("live", { order_cost: 15, price_freshness: "live_store_price" }),
      line("missing", { price_freshness: "quote_required", observed_at: older }),
    ];
    const details = (items: typeof lines) =>
      buildOrderView(bom, packetOf([handoff(pad, { pricing, items })])).groups[0]!.lines.map(
        (l) => l.details.find((d) => d.label === "Catalog date")?.value,
      );
    expect(details(lines)).toEqual([older, undefined, undefined, undefined]);
    expect(details([lines[1]!])).toEqual([date]);
    expect(details([lines[2]!])).toEqual([undefined]);
  });

  it("rejects unsigned fallback URLs for bought instances from the BOM or packet, preferring vendor photos", () => {
    const instance_paths = ["", "root/yoke/screw-1"];
    const bom = report({ buy_by_vendor: [group([item({ id: "nut", instance_paths })])] });
    const packet = packetOf([handoff(pad, { items: [line("nut", { instance_paths })] })]);
    for (const view of [buildOrderView(bom, null, 8), buildOrderView(null, packet, 8)]) {
      expect(view.groups[0]?.lines[0]?.thumbnailUrl).toBeNull();
    }
    const image_url = "https://example.org/photo.png";
    const photo = report({
      buy_by_vendor: [group([item({ id: "nut", image_url, instance_paths })])],
    });
    expect(buildOrderView(photo, packet).groups[0]?.lines[0]?.thumbnailUrl).toBe(image_url);
  });

  it("does not derive state from English pricing warnings", () => {
    const plan = handoff(pad, {
      items: [line("nut")],
      preflight: {
        status: "warn",
        warnings: [
          "1 of 1 line(s) have no observed catalog price; check live pricing on MISUMI.",
          "Confirm stock before ordering.",
        ],
      },
    });
    const view = buildOrderView(null, packetOf([plan]));
    expect(view.groups[0]).toMatchObject({
      unpricedCount: 0,
      problems: [{ text: "Confirm stock before ordering." }],
    });
  });

  it("keeps supplier terms with the observed offer and drops them on a live replacement", () => {
    const price_note = "Small orders incur a fee.";
    const bom = report({
      buy_by_vendor: [
        group([item({ id: "nut", price: { ...usd(2.29), note: price_note }, order_cost: 2.29 })]),
      ],
    });
    const offer = line("nut", { price_note, order_cost: 2.29 });
    const plan = (entry: typeof offer) => packetOf([handoff(pad, { items: [entry] })]);
    for (const packet of [null, plan(offer)]) {
      const view = buildOrderView(bom, packet);
      expect(view.groups[0]!.lines[0]!.priceTerms).toBe(price_note);
      expect(view.partialTotal).toBe(true);
    }
    for (const price_freshness of ["live_store_price", "quote_required"] as const) {
      const view = buildOrderView(bom, plan({ ...offer, price_freshness }));
      expect(view.groups[0]!.lines[0]!.priceTerms).toBeNull();
      expect(view.partialTotal).toBe(false);
    }
  });

  it("separates per-piece catalog rates from live prices at the same seller", () => {
    const stock = handoff(pad, {
      pricing: { freshness: "live_store_price", priced_items: 2, unpriced_items: 0 },
      items: [
        line("screw", {
          quantity: 60,
          pack_qty: 50,
          order_quantity: 2,
          unit_price: 1.09,
          order_cost: 109,
        }),
        line("bit", { price_freshness: "live_store_price", order_cost: 10 }),
      ],
    });
    const view = buildOrderView(null, packetOf([stock]));
    expect(view.priceProvenance).toBe("Live prices + catalog estimates");
    expect(view.groups[0]!.lines[0]!.details).toContainEqual({ label: "Each", value: "$1.09" });
  });

  it("includes every matching price in a non-dollar subtotal regardless of vendor order", () => {
    const a = handoff(pad, {
      vendor: "First",
      items: [line("A", { currency: "EUR", order_cost: 10 })],
    });
    const b = handoff(pad, {
      vendor: "Second",
      items: [
        line("B", { currency: "GBP", order_cost: 5 }),
        line("C", { currency: "EUR", order_cost: 20 }),
      ],
    });
    for (const vendors of [
      [a, b],
      [b, a],
    ]) {
      expect(buildOrderView(null, packetOf(vendors))).toMatchObject({
        total: 30,
        currency: "EUR",
        partialTotal: true,
      });
    }
  });

  it("counts only dollars in a mixed-currency subtotal with or without a vendor total", () => {
    for (const total of [{ order_total: 10 }, {}]) {
      const stock = handoff(pad, {
        pricing: {
          freshness: "live_store_price",
          currency: "USD",
          priced_items: 2,
          unpriced_items: 0,
          ...total,
        },
        items: [
          line("euro", { currency: "EUR", order_cost: 15 }),
          line("dollar", { currency: "USD", order_cost: 10, price_freshness: "live_store_price" }),
        ],
      });
      expect(buildOrderView(null, packetOf([stock]))).toMatchObject({
        total: 10,
        currency: "USD",
        partialTotal: true,
        priceProvenance: "Live vendor prices",
      });
    }
  });

  it("groups the packet by vendor, joins BOM facts, and keeps bench and unsourced parts apart", () => {
    const bom = report({
      buy_by_vendor: [
        group([
          item({
            id: "screw",
            name: "Socket head screw, M4 × 16",
            notes: "Estimated from volume",
            alternate_suppliers: [
              { vendor: "Alternative", url: "https://example.org/screw" },
              { vendor: "Unknown" },
            ],
            sku: "91292A120",
            instance_paths: ["root/gimbal/deck-screw-0"],
            thumbnail_url: "data:image/png;base64,AAAA",
          }),
          item({
            id: "kit-screw",
            name: "M3 screw",
            on_bench: { bench_id: "kit", bench_name: "M3 kit", match_kind: "fastener_kit" },
          }),
        ]),
      ],
      print_3d: [
        {
          id: "shroud",
          name: "Gimbal shroud",
          quantity: 1,
          material: "PETG",
          material_inferred: false,
          envelope_mm: [42, 42, 18],
          estimation_assumptions: "",
          classification_reason: "",
        },
      ],
      unclassified: [
        {
          id: "blob",
          name: "Mystery blob",
          quantity: 2,
          envelope_mm: [1, 2, 3],
          material: "Copper",
          material_note: "annealed",
          cut_length_mm: 5.125,
          reason: "No process",
        },
      ],
    });
    const view = buildOrderView(
      bom,
      packetOf(
        [
          handoff(pad, {
            pricing: {
              freshness: "observed_catalog",
              order_total: 9.42,
              priced_items: 1,
              unpriced_items: 0,
            },
            items: [
              line("screw", {
                name: "Socket head screw, M4 × 16",
                notes: ["Estimated from volume", "Black oxide"],
                sku: "91292A120",
                quantity: 12,
                pack_qty: 25,
                order_cost: 9.42,
              }),
            ],
          }),
          handoff(
            { kind: "open_links", links: [], instructions: "" },
            { vendor: "Unmatched Vendor", items: [line("odd", { name: "Odd spring" })] },
          ),
        ],
        [
          handoff(upload, {
            vendor: "Slant 3D",
            adapter: "slant3d_mcp",
            rung: 4,
            pricing: quoteRequired,
            items: [line("Gimbal shroud", { sku: "PETG-black" })],
          }),
        ],
      ),
    );

    expect(view.groups.map((g) => [g.vendor, g.subtotal, g.needsQuote])).toEqual([
      ["McMaster-Carr", 9.42, false],
      ["Slant 3D", null, true],
    ]);
    expect(view.groups[0]?.lines[0]).toMatchObject({
      partNumber: "91292A120",
      kind: "fastener",
      quantity: 12,
      packQty: 25,
      cost: 9.42,
      thumbnailUrl: "data:image/png;base64,AAAA",
      url: null,
      quote: false,
      usedIn: ["root/gimbal/deck-screw-0"],
      alternateSuppliers: [{ vendor: "Alternative", url: "https://example.org/screw" }],
    });
    expect(
      view.groups[0]?.lines[0]?.details
        .filter((fact) => fact.label === "Notes")
        .map((fact) => fact.value),
    ).toEqual(["Estimated from volume", "Black oxide"]);
    // A made part shows its material, never the vendor's internal SKU, and asks for a Quote.
    expect(view.groups[1]?.lines[0]).toMatchObject({
      partNumber: null,
      spec: "3D-printed PETG",
      kind: "print",
      quote: true,
    });
    expect(view.buyGroups.find((g) => !g.vendor)?.unpricedCount).toBe(1);
    expect(view.makeGroups.find((g) => !g.vendor)?.unpricedCount).toBe(0);
    expect(view.unsourced?.lines.map((l) => [l.name, l.vendor, l.kind, l.quote])).toEqual([
      ["Odd spring", null, "spring", false],
      ["Mystery blob", null, "part", false],
    ]);
    expect(view.unsourced?.lines[1]?.details).toContainEqual({
      label: "Material",
      value: "Copper (annealed)",
    });
    expect(view.unsourced?.lines[1]?.details).toContainEqual({
      label: "Cut length",
      value: "5.125 mm",
    });
    expect(view.bench.map((l) => [l.name, l.benchName])).toEqual([["M3 screw", "M3 kit"]]);
    expect([view.total, view.quotes, view.empty]).toEqual([9.42, 1, false]);
  });

  it("shows the same precision as the model card for the ornament", () => {
    const ornament = item({ id: "ornament", unit_mass_g: ornamentState.mass.total_g });
    const view = buildOrderView(report({ buy_by_vendor: [group([ornament])] }), null);
    expect(view.groups[0]?.lines[0]?.details).toContainEqual({ label: "Mass", value: "19.058 g" });
  });

  it("keeps a stock line’s total estimate separate from per-piece masses", () => {
    const stock = item({
      id: "rail",
      quantity: 3,
      total_mass_g: 1260,
      mass_estimate: {
        total_range_g: [1259.95, 1260.04],
        sampled: true,
        unsettled: false,
        volume_accuracy_target: 0.01,
      },
    });
    const screw = item({ id: "screw", unit_mass_g: 0.0002 });
    const view = buildOrderView(report({ buy_by_vendor: [group([stock, screw])] }), null);
    const details = view.groups.flatMap((group) => group.lines.flatMap((line) => line.details));
    expect(details).toContainEqual({
      label: "Est. total mass",
      value: "1,260 g · Sampled",
    });
    expect(details).toContainEqual({ label: "Mass", value: "0.0002 g" });
  });

  it("labels an order's assumed process even before the BOM arrives", () => {
    const items = [line("hub", { assumed_process: "cnc_turn", sku: "6061" })];
    const view = buildOrderView(null, packetOf([], [handoff(upload, { vendor: "Shop", items })]));
    const hub = view.makeGroups[0]?.lines[0];
    expect(hub?.spec).toBe("CNC-turned (assumed)");
    expect(hub?.details).toContainEqual({ label: "Vendor stock", value: "6061" });
  });

  it("falls back to the BOM alone when there is no packet", () => {
    const view = buildOrderView(
      report({
        buy_by_vendor: [
          group([
            item({ id: "a", sku: "A-1", quantity: 2, price: usd(3), order_cost: 6 }),
            item({ id: "b", has_vendor: false }),
          ]),
        ],
      }),
      null,
    );
    expect(view.groups.map((g) => [g.vendor, g.subtotal, g.listText])).toEqual([
      ["McMaster-Carr", 6, "A-1\t2"],
    ]);
    expect(view.unsourced?.lines.map((l) => l.name)).toEqual(["b"]);
    expect(vendorActions(view.groups[0]!)).toMatchObject({
      primary: { id: "copy-list", copyText: "A-1\t2" },
      menu: [],
    });
    expect(buildOrderView(null, null).empty).toBe(true);
  });

  it("never labels unpriced catalog stores as Quote, reads image_url, and never invents unsigned custom thumbnails", () => {
    const bom = report({
      cnc_laser: [
        {
          id: "custom:intake.plate",
          name: "Intake plate",
          process: "laser_cut",
          quantity: 2,
          material: "6061-T6",
          material_inferred: false,
          envelope_mm: [120, 80, 3.175],
          raw_stock_mm: [125, 85, 3.175],
          stock_form: "sheet",
          classification_reason: "",
        },
      ],
    });
    const view = buildOrderView(
      bom,
      packetOf(
        [
          handoff(
            {
              kind: "open_cart_url",
              url: "https://andymark.com/cart/1:1",
              is_private_link: false,
              unresolved_skus: ["am-0282"],
              instructions: "",
            },
            {
              vendor: "AndyMark",
              rung: 3,
              pricing: quoteRequired,
              items: [
                line("breaker", {
                  name: "120 A breaker",
                  sku: "am-0282",
                  in_stock: false,
                  image_url: "https://cdn.shopify.com/s/files/1/am-0282.jpg",
                  pack_qty: 100,
                  order_quantity: 1,
                  unit_price: 8.42,
                  order_cost: 8.42,
                  notes: ["Sold in packs of 100; ordering 1 pack(s) for 4 pcs", "Surface mount"],
                }),
                line("light", {
                  name: "RSL light",
                  sku: "am-3583",
                }),
              ],
            },
          ),
        ],
        [
          handoff(upload, {
            vendor: "SendCutSend",
            adapter: "sendcutsend_preflight",
            rung: 2,
            pricing: quoteRequired,
            items: [line("Intake plate")],
          }),
        ],
      ),
      9,
    );

    const andymark = view.groups[0]!;
    const scs = view.groups[1]!;
    expect(andymark.needsQuote).toBe(false);
    expect(andymark.customFab).toBe(false);
    expect(andymark.lines[0]).toMatchObject({
      quote: false,
      outOfStock: true,
      notInCart: true,
      thumbnailUrl: "https://cdn.shopify.com/s/files/1/am-0282.jpg",
    });
    expect(andymark.lines[1]?.quote).toBe(false);
    // Pack note is stripped and redundant Each (equals Price) is omitted.
    expect(andymark.lines[0]?.details.map((d) => [d.label, d.value])).toEqual([
      ["Order", "1 pack of 100"],
      ["Stock", "Out of stock"],
      ["Notes", "Surface mount"],
    ]);

    expect(scs.needsQuote).toBe(true);
    expect(scs.customFab).toBe(true);
    expect(scs.lines[0]).toMatchObject({
      quote: true,
      thumbnailUrl: null,
    });
    expect(view.quotes).toBe(0);
  });
});

describe("Shop Profile capabilities", () => {
  const shroud = {
    id: "shroud",
    name: "Gimbal shroud",
    quantity: 1,
    material: "PETG",
    material_inferred: false,
    envelope_mm: [42, 42, 18] as [number, number, number],
    estimation_assumptions: "",
    classification_reason: "",
  };
  const plate = {
    id: "custom:plate",
    name: "Intake plate",
    process: "laser_cut" as const,
    quantity: 2,
    material: "6061-T6",
    material_inferred: false,
    envelope_mm: [120, 80, 3] as [number, number, number],
    raw_stock_mm: [125, 85, 3] as [number, number, number],
    stock_form: "sheet",
    classification_reason: "",
  };

  it("tells a shop that estimates from dimensions apart from one that takes files", () => {
    const ssg = handoff(upload, {
      vendor: "SSG MFG",
      adapter: "ssgmfg_mcp",
      workflow: "budget_estimate",
      pricing: quoteRequired,
      items: [line("Milled hub")],
    });
    const cnc = buildOrderView(null, packetOf([], [ssg]));
    expect(cnc).toMatchObject({
      sendsPartFiles: false,
      estimateVendor: "SSG MFG",
      checksStores: false,
    });
    expect(cnc.priceProvenanceDetail).not.toContain("CAD");
    const [shop] = cnc.makeGroups;
    expect(canGetQuote(shop!)).toBe(true);
    // Uploading by hand needs no account, so its files stay available.
    expect(vendorActions(shop!).primary?.id).toBe("download-files");

    const slant = handoff(upload, {
      vendor: "Slant 3D",
      adapter: "slant3d_mcp",
      pricing: quoteRequired,
      items: [line("shroud")],
    });
    expect(buildOrderView(null, packetOf([], [ssg, slant]))).toMatchObject({
      sendsPartFiles: true,
      estimateVendor: "SSG MFG",
    });
    const manual = handoff(upload, {
      vendor: "SendCutSend",
      adapter: "sendcutsend_preflight",
      pricing: quoteRequired,
      items: [line("Intake plate")],
    });
    expect(buildOrderView(null, packetOf([], [manual]))).toMatchObject({
      sendsPartFiles: false,
      estimateVendor: null,
      checksStores: false,
    });
  });

  it("leaves vendor routing to Ink Buy even with local equipment", () => {
    const packet = packetOf(
      [],
      [
        handoff(upload, {
          vendor: "Slant 3D",
          adapter: "slant3d_mcp",
          pricing: quoteRequired,
          items: [line("shroud", { name: "Gimbal shroud" })],
        }),
        handoff(upload, {
          vendor: "SendCutSend",
          adapter: "sendcutsend_preflight",
          pricing: quoteRequired,
          items: [line("Intake plate")],
        }),
      ],
    );
    const bom = report({ print_3d: [shroud], cnc_laser: [plate] });

    const shop = buildOrderView(bom, packet, null, ["3d-printer", "laser"]);
    expect(shop.makeGroups.map((g) => g.vendor)).toEqual(["Slant 3D", "SendCutSend"]);
    expect(shop.sendsPartFiles).toBe(true);
    const noProfileYet = decodeShopSummary({
      source: "none",
      profile: { name: "My Shop", capabilities: [] },
    });
    expect(noProfileYet).toEqual({ name: "", capabilities: undefined });
    expect(
      buildOrderView(bom, null, null, noProfileYet?.capabilities).makeGroups.map((g) => g.key),
    ).toEqual(["unsourced:make"]);
    expect(
      decodeShopSummary({
        source: "active",
        profile: { name: "Garage", capabilities: ["laser", 3] },
      }),
    ).toEqual({ name: "Garage", capabilities: ["laser"] });
  });
});

describe("vendorActions", () => {
  const actionsOf = (h: ProcurementHandoff, more: readonly ProcurementHandoff[] = []) => {
    const view = buildOrderView(null, packetOf([{ ...h, items: [line("x")] }, ...more]));
    const { primary, menu } = vendorActions(view.groups[0]!);
    return [primary?.id ?? null, menu.map((a) => a.id)];
  };

  it("gives every vendor one button and puts the rest in the overflow", () => {
    expect(actionsOf(handoff(pad))).toEqual(["open-pad", ["copy-pad", "download-csv"]]);
    const cart: HandoffAction = {
      kind: "open_cart_url",
      url: "https://x/cart",
      is_private_link: false,
      instructions: "",
    };
    expect(actionsOf(handoff(cart, { rung: 3 }))).toEqual(["open-cart", []]);
    const links: HandoffAction = {
      kind: "open_links",
      links: [{ name: "a", quantity: 1, url: "https://x", is_direct_product_url: true }],
      instructions: "",
    };
    expect(actionsOf(handoff(links))).toEqual(["copy-list", []]);
    expect(actionsOf(handoff({ kind: "unknown", instructions: "" }))).toEqual([null, []]);
  });

  it("never offers to copy an empty order pad", () => {
    const empty = { ...pad, paste_text: "  \n", csv_content: "" };
    expect(actionsOf(handoff(empty))).toEqual([null, []]);
    const view = buildOrderView(null, packetOf([{ ...handoff(empty), items: [line("x")] }]));
    expect(vendorActions(view.groups[0]!).primary?.copyText).toBeUndefined();
    expect(actionsOf(handoff({ ...empty, upload_url: "" }))).toEqual([null, []]);
  });

  it("opens the order pad with the pad already on the clipboard", () => {
    const view = buildOrderView(null, packetOf([{ ...handoff(pad), items: [line("x")] }]));
    expect(vendorActions(view.groups[0]!).primary).toMatchObject({
      label: "Bulk order",
      url: "https://www.mcmaster.com/order-pad",
      copyText: "90128A231\t1",
    });
  });

  it("only exposes confirmed workflows, never a rung-based quote action", () => {
    const view = buildOrderView(
      null,
      packetOf(
        [],
        [
          handoff(upload, {
            vendor: "OSH Cut",
            adapter: "oshcut_mcp",
            rung: 4,
            pricing: quoteRequired,
            items: [line("x")],
          }),
          handoff(upload, {
            vendor: "Manual",
            adapter: "sendcutsend_preflight",
            rung: 4,
            pricing: quoteRequired,
            items: [line("y")],
          }),
        ],
      ),
    );
    expect(view.groups.map((g) => vendorActions(g).primary?.label)).toEqual([
      undefined,
      "Download files",
    ]);
    expect(view.quotes).toBe(1);
  });
});

describe("part pictures", () => {
  it("reads the part type from the noun, not from its modifiers", () => {
    expect(
      [
        "GL60 gimbal motor",
        "Motor mount plate, 3 mm",
        "Shoulder screw, 6 × 20 mm",
        "6805-2RS Thin-Section Bearing (25×37×7mm)",
        "Flanged Bronze Bushing (8mm ID)",
        "Wave Disc Spring, 25mm ID",
        "Silicone Rubber Grommet",
        "2020 T-slot extrusion",
        "Gimbal Controller PCB",
        "Idler hub",
      ].map((name) => partKindOf(name)),
    ).toEqual([
      "motor",
      "sheet",
      "fastener",
      "bearing",
      "bushing",
      "spring",
      "grommet",
      "extrusion",
      "electronics",
      "part",
    ]);
  });

  it("lets only image data, http(s) and same-origin paths become a thumbnail", () => {
    expect(safeThumbnailUrl("data:image/png;base64,AA")).toBe("data:image/png;base64,AA");
    expect(safeThumbnailUrl("https://cdn.example/p.jpg")).toBe("https://cdn.example/p.jpg");
    expect(safeThumbnailUrl("/api/ink/render/part.png")).toBe("/api/ink/render/part.png");
    expect(safeThumbnailUrl("javascript:alert(1)")).toBeNull();
    expect(safeThumbnailUrl("data:text/html,<script>")).toBeNull();
    expect(safeThumbnailUrl("//evil.example/p.png")).toBeNull();
    expect(safeThumbnailUrl(undefined)).toBeNull();
  });
});

it("slices the exact printed body even if the short name also names an assembly", () => {
  const body = {
    id: "custom:fixture.arm.part",
    name: "arm",
    quantity: 1,
    material: "PETG",
    material_inferred: false,
    envelope_mm: [60, 20, 10] as const,
    estimation_assumptions: "",
    classification_reason: "print material",
  };
  const target = (id: string, extra: Partial<PrintPart> = {}) =>
    buildOrderView(report({ print_3d: [{ ...body, id, ...extra }] }), null, null).unsourced
      ?.lines[0]?.printTarget;
  expect(target(body.id)).toBe("fixture.arm.part");
  expect(target("mirror:fixture.arm.part")).toBeUndefined();
  expect(target("arm")).toBeUndefined();
  for (const invalid of ["", " ", " arm", "arm ", "a rm", "arm\0", "mirror:arm", "a".repeat(513)])
    expect(target("custom:" + invalid)).toBeUndefined();

  const generated = "custom:root/reflected";
  const placed = { quantity: 2, instance_paths: ["root/normal", "root/normal-2"] };
  expect(target(generated, { ...placed, cad: { target: "root/normal" } })).toBe("root/normal");
  expect(target(generated, { ...placed, cad: { target: "root/reflected" } })).toBeUndefined();
  expect(target(generated, placed)).toBe("root/normal");
  expect(target(generated, { ...placed, cad: null })).toBeUndefined();
  expect(target(generated)).toBeUndefined();
  expect(target(generated, { instance_paths: ["root/not printable"] })).toBeUndefined();
  expect(target("mirror:root/reflected", { instance_paths: ["root/reflected"] })).toBeUndefined();

  const current = report({ print_3d: [{ ...body, id: generated, ...placed }] });
  const prior = line(generated, { name: body.name, instance_paths: ["root/reflected"] });
  const stale = buildOrderView(current, packetOf([], [handoff(upload, { items: [prior] })]));
  expect(stale.groups[0]!.lines[0]!.printTarget).toBeUndefined();

  const part = { ...body, line_id: "print-1" };
  const other = { ...body, line_id: "print-2", id: "custom:other.arm" };
  const fromPacket = (id: string, line_id?: string, parts = [part, other]) =>
    buildOrderView(
      report({ print_3d: parts }),
      packetOf(
        [],
        [handoff(upload, { items: [line(id, { name: body.name, ...(line_id && { line_id }) })] })],
      ),
    ).groups[0]!.lines[0]!;
  expect(fromPacket("vendor-id", part.line_id).printTarget).toBe("fixture.arm.part");
  expect(fromPacket(other.id, "packet-only").printTarget).toBe("other.arm");
  expect(fromPacket(body.name).printTarget).toBeUndefined();
  expect(fromPacket(other.id, part.line_id).printTarget).toBeUndefined();
  for (const id of ["custom:wrong", "mirror:fixture.arm.part"]) {
    const unknown = fromPacket(id, undefined, [part]);
    expect(unknown.printTarget).toBeUndefined();
    expect(unknown.spec).toBeNull();
  }
});

it("retains a board's checklist identity when the plan adds its source path", () => {
  const board = {
    name: "Controller",
    source_file: "boards/ctl.tsx",
    quantity: 1,
    width_mm: 42,
    height_mm: 32,
    thickness_mm: 1.6,
    layers: 2,
    component_count: 3,
    unique_components: 2,
    suggested_fab: "JLCPCB",
    fab_url: "",
  };
  const bom = report({ pcb_fab: [board] });
  const item = line("pcb:m/boards/ctl.tsx:Controller", { name: board.name });
  const plan = packetOf([], [handoff(upload, { items: [item] })]);
  const before = buildOrderView(bom, null).unsourced!.lines[0]!;
  expect(before.partId).toBe(board.name);
  expect(buildOrderView(bom, plan).groups[0]!.lines[0]!.partId).toBe(before.partId);
});

it("only carries supplier links and evidence across an unambiguous BOM identity", () => {
  const supplier = { vendor: "Alternative", url: "https://example.org/screw" };
  const screw = item({
    id: "catalog-1",
    line_id: "order-1",
    name: "Screw",
    purchase_url: "https://example.com/screw",
    alternate_suppliers: [supplier],
    trust: {
      score: 5,
      provenance: {
        points: 3,
        best_source: "drawing",
        estimates: false,
        conflicts: false,
        fields: {},
      },
      coverage: {
        points: 2,
        geometry: "has-dimension-citation",
        supplier: true,
        price: "unknown",
        mass: "missing",
        frames: false,
        rating_rules: false,
        step_comparison: false,
      },
    },
  });
  const ordered = (line_id: string, items = [screw]) =>
    buildOrderView(
      report({ buy_by_vendor: [group(items)] }),
      packetOf([handoff(pad, { items: [line("vendor-1", { line_id, name: screw.name })] })]),
    ).groups[0]!.lines[0]!;
  expect(ordered("order-1")).toMatchObject({
    alternateSuppliers: [supplier],
    purchaseUrl: screw.purchase_url,
    trust: { score: 5 },
  });
  for (const unmatched of [
    ordered("Screw"),
    ordered("order-1", [screw, { ...screw, id: "different" }]),
  ]) {
    expect(unmatched.alternateSuppliers).toBeUndefined();
    expect(unmatched.trust).toBeNull();
    expect(unmatched.purchaseUrl).toBeNull();
  }
});

describe("partQueryMatcher", () => {
  const view = buildOrderView(
    report({
      buy_by_vendor: [
        group([
          item({ id: "screw", name: "M3 × 8 socket head screw", sku: "91292A112" }),
          item({ id: "bearing", name: "Ball bearing 608", sku: "5972K91" }),
        ]),
      ],
      print_3d: [
        {
          id: "custom:arm",
          name: "Arm mount",
          quantity: 1,
          material: "PETG",
          material_inferred: false,
          envelope_mm: [60, 20, 10],
          estimation_assumptions: "",
          classification_reason: "print material",
        },
      ],
    }),
    null,
    null,
  );
  const lines = [...view.groups, ...(view.unsourced ? [view.unsourced] : [])].flatMap(
    (entry) => entry.lines,
  );
  const find = (query: string) => {
    const matches = partQueryMatcher(query);
    return (matches ? lines.filter(matches) : lines).map((line) => line.name);
  };

  it("matches every word across name, part number, spec and vendor, ignoring case", () => {
    expect(find("")).toHaveLength(3);
    expect(find("  ")).toHaveLength(3);
    expect(find("BEARING")).toEqual(["Ball bearing 608"]);
    expect(find("91292a")).toEqual(["M3 × 8 socket head screw"]);
    expect(find("petg")).toEqual(["Arm mount"]);
    expect(find("mcmaster screw")).toEqual(["M3 × 8 socket head screw"]);
    expect(find("mcmaster petg")).toEqual([]);
  });

  it("reads a typed x as the × in a size", () => {
    expect(find("m3 x 8")).toEqual(["M3 × 8 socket head screw"]);
  });

  it("is null for an empty query, so an unsearched list stays as it is", () => {
    expect(partQueryMatcher("")).toBeNull();
    expect(partQueryMatcher(" \t ")).toBeNull();
  });

  describe("across a 150-part assembly", () => {
    const vendors = ["McMaster-Carr", "Digi-Key", "Misumi"];
    const bigView = buildOrderView(
      report({
        buy_by_vendor: vendors.map((vendor, v) =>
          group(
            Array.from({ length: 50 }, (_, i) => {
              const n = v * 50 + i;
              return item({
                id: `p${n}`,
                vendor,
                name: n % 10 === 0 ? `Rotor plaque ${n} M${n % 6} × ${n % 20}` : `Part ${n}`,
                sku: `SKU-${String(n).padStart(4, "0")}`,
                ...(n % 25 === 0
                  ? {
                      on_bench: {
                        bench_id: "kit",
                        bench_name: "Café kit",
                        match_kind: "fastener_kit" as const,
                      },
                    }
                  : {}),
              });
            }),
            vendor,
          ),
        ),
      }),
      null,
      null,
    );
    const bigLines = [
      ...bigView.groups.flatMap((entry) => entry.lines),
      ...(bigView.unsourced?.lines ?? []),
      ...bigView.bench,
    ];
    /** Folds every part afresh for every query: the slow, obviously-right reading of a search. */
    const reference = (query: string) => {
      const fold = (text: string) =>
        text.normalize("NFKD").replace(/\p{M}/gu, "").replaceAll("×", "x").toLowerCase();
      const words = fold(query).split(/\s+/).filter(Boolean);
      return bigLines.filter((line) => {
        const text = fold(
          [line.name, line.partNumber, line.spec, line.vendor, line.benchName]
            .filter(Boolean)
            .join(" "),
        );
        return words.every((word) => text.includes(word));
      });
    };

    it("finds exactly what a fresh fold of every part finds", () => {
      expect(bigLines).toHaveLength(150);
      for (const query of [
        "part 1",
        "ROTOR",
        "rotor m4 x",
        "sku-01",
        "digi-key part",
        "misumi rotor 140",
        "cafe kit",
        "CAFÉ",
        "plaque   12",
        "nothing like this",
      ]) {
        const matches = partQueryMatcher(query)!;
        expect(bigLines.filter(matches), query).toEqual(reference(query));
        // A second pass reads the folded text it kept and agrees with the first.
        expect(bigLines.filter(matches), query).toEqual(reference(query));
      }
      expect(bigLines.filter(partQueryMatcher("cafe")!)).toHaveLength(6);
    });

    it("folds the query once and each part at most once, however many times it is searched", () => {
      const fresh = buildOrderView(
        report({
          buy_by_vendor: bigView.groups.map((entry) =>
            group(
              entry.lines.map((line) =>
                item({ id: line.key, name: line.name, vendor: entry.vendor ?? "" }),
              ),
              entry.vendor ?? "",
            ),
          ),
        }),
        null,
        null,
      ).groups.flatMap((entry) => entry.lines);
      using normalize = vi.spyOn(String.prototype, "normalize");
      const first = partQueryMatcher("part")!;
      expect(normalize).toHaveBeenCalledTimes(1);
      fresh.filter(first);
      const afterFirstPass = normalize.mock.calls.length;
      expect(afterFirstPass).toBeLessThanOrEqual(1 + fresh.length);
      for (const query of ["p", "pa", "par", "part 1", "part 12"]) {
        fresh.filter(partQueryMatcher(query)!);
      }
      expect(normalize.mock.calls.length).toBe(afterFirstPass + 5);
    });
  });
});

describe("orderPadText", () => {
  const screw = item({
    id: "screw",
    sku: "91290A111",
    quantity: 101,
    price: { currency: "USD", basis: "pack", pack_qty: 100, pack_price: 4.2 },
    order_cost: 4.2,
  });

  it("recounts an old bill from the remaining pieces, through to the copied order and total", () => {
    for (const remaining of [
      screw,
      { ...screw, packs_to_order: 1 },
      { ...screw, packs_to_order: 2, order_cost: 8.4 },
    ]) {
      const screws = group([
        {
          ...screw,
          quantity: 301,
          packs_to_order: 4,
          order_cost: 16.8,
          on_bench: { bench_id: "a", bench_name: "Shop", match_kind: "sku", remaining },
        },
      ]);
      const bom = report({
        buy_by_vendor: [screws],
        bench: {
          matched_qty: 200,
          matched_lines: 1,
          need_to_order_lines: 1,
          need_to_order_qty: 101,
          need_to_order_cost_usd: 4.2,
          saved_order_cost_usd: 12.6,
          unpriced_lines: 0,
        } as NonNullable<BomReport["bench"]>,
      });
      expect(summarizeBom(bom).onBench.savedUsd).toBeNull();
      const view = buildOrderView(bom, null);
      expect(view).toMatchObject({
        total: 8.4,
        groups: [
          { listText: "91290A111\t2", subtotal: 8.4, lines: [{ cost: 8.4, quantity: 101 }] },
        ],
      });
      expect(view.groups[0]?.lines[0]?.details).toContainEqual({
        label: "Order",
        value: "2 packs of 100",
      });
    }
  });

  it("checks a saved total even when the pack count and line amount already agree", () => {
    const bom = report({
      buy_by_vendor: [group([{ ...screw, packs_to_order: 2, order_cost: 8.4 }])],
      summary: { known_cots_order_cost_usd: 4.2, cots_missing_price: 0 } as BomReport["summary"],
    });
    expect(buildOrderView(bom, null)).toMatchObject({
      total: 8.4,
      groups: [{ subtotal: 8.4, listText: "91290A111\t2" }],
    });
  });

  it("keeps a disputed pack size out of the cart and the old amount out of totals", () => {
    for (const pack_qty of [200, 50]) {
      const bom = report({
        buy_by_vendor: [group([{ ...screw, pack_qty }])],
        summary: { known_cots_order_cost_usd: 4.2, cots_missing_price: 0 } as BomReport["summary"],
      });
      const view = buildOrderView(bom, null);
      expect(view).toMatchObject({
        total: null,
        partialTotal: true,
        groups: [
          {
            listText: null,
            subtotal: null,
            lines: [{ notInCart: true, cost: null, packQty: null }],
          },
        ],
      });
      expect(view.groups[0]?.lines[0]?.problems[0]?.text).toContain("100");
    }
  });

  it("holds a pack price with no size even when an old count or cost survives", () => {
    for (const packs_to_order of [undefined, 1]) {
      const price = {
        basis: "pack" as const,
        currency: "USD",
        ...(packs_to_order ? { unit_price: 0.042 } : { pack_price: 4.2 }),
      };
      const view = buildOrderView(
        report({
          buy_by_vendor: [
            group([{ ...screw, price, ...(packs_to_order ? { packs_to_order } : {}) }]),
          ],
          summary: {
            known_cots_order_cost_usd: 4.2,
            cots_missing_price: 0,
          } as BomReport["summary"],
        }),
        null,
      );
      expect(view).toMatchObject({
        total: null,
        partialTotal: true,
        groups: [{ listText: null, subtotal: null, lines: [{ notInCart: true, cost: null }] }],
      });
      expect(view.groups[0]?.lines[0]?.problems[0]?.text).toContain("pieces per pack");
      expect(view.groups[0]?.lines[0]?.details.some((fact) => fact.label === "Each")).toBe(false);
    }
  });

  it("keeps the reason on the unsourced line when the buying plan arrives", () => {
    const purchase_hold = "priced per pack without a pack size: confirm the pieces per pack";
    const plan = packetOf([
      handoff(pad, {
        vendor: "Unmatched Vendor",
        items: [line("screw", { quantity: 101, order_quantity: 0, purchase_hold })],
      }),
    ]);
    const view = buildOrderView(report({ buy_by_vendor: [group([screw])] }), plan);
    expect(view.buyGroups[0]).toMatchObject({
      vendor: null,
      listText: null,
      problems: [{ text: purchase_hold }],
      lines: [{ notInCart: true, problems: [{ text: purchase_hold }] }],
    });
  });

  it("offers no other seller and no total for a held line", () => {
    const alternate_suppliers = [{ vendor: "Alternative", url: "https://example.org/screw" }];
    const lineOf = (over: Partial<typeof screw>) =>
      buildOrderView(
        report({ buy_by_vendor: [group([{ ...screw, alternate_suppliers, ...over }])] }),
        null,
      ).groups[0]!.lines[0]!;
    expect(lineOf({}).alternateSuppliers).toHaveLength(1);
    expect(lineOf({ purchase_hold: "Check size" })).toMatchObject({
      alternateSuppliers: [],
      cost: null,
    });
    expect(lineOf({ pack_qty: 200 }).alternateSuppliers).toEqual([]);
    const cuts = lineOf({ cuts_mm: [2100, 400] });
    expect(cuts).toMatchObject({ alternateSuppliers: [], cost: null, notInCart: true });
    expect(cuts.problems[0]?.text).toContain("2100 mm + 400 mm");
  });

  it("holds what stock leaves to buy when only the whole line says why", () => {
    const remaining = { ...screw, quantity: 101 };
    const on_bench = { bench_id: "k", bench_name: "Kit", match_kind: "sku", remaining };
    const whole = { ...screw, quantity: 150, on_bench };
    expect(orderPadText(group([whole]))).not.toBe("");
    for (const why of [{ pack_qty: 200 }, { purchase_hold: "Check size" }]) {
      const parts = group([{ ...whole, ...why }]);
      expect(orderPadText(parts)).toBe("");
      const line = buildOrderView(report({ buy_by_vendor: [parts] }), null).groups[0]!.lines[0]!;
      expect(line).toMatchObject({ quantity: 101, notInCart: true });
      expect(line.problems).toHaveLength(1);
    }
    const both = { ...on_bench, remaining: { ...remaining, purchase_hold: "Check finish" } };
    const parts = group([{ ...whole, purchase_hold: "Check size", on_bench: both }]);
    const line = buildOrderView(report({ buy_by_vendor: [parts] }), null).groups[0]!.lines[0]!;
    expect(line.problems[0]?.text).toMatch(/Check size.*Check finish/);
  });

  it("copies supplier minima and piece-count uploads without copying held lines or cuts", () => {
    const parts = group([
      { ...screw, vendor: "LCSC", packs_to_order: 3 },
      item({ id: "wire", sku: "WIRE", cuts_mm: [10, 20] }),
      item({ id: "hold", sku: "HOLD", purchase_hold: "Check size" }),
      item({ id: "bolt", sku: "BOLT", quantity: 12, min_order_qty: 5 }),
    ]);
    expect(orderPadText(parts)).toBe("91290A111\t300\nBOLT\t12");
    const view = buildOrderView(report({ buy_by_vendor: [parts] }), null);
    expect(view.total).toBe(12.6);
    expect(view.groups[0]?.lines.filter((line) => line.notInCart)).toHaveLength(2);
    const old = JSON.parse('{"packs_to_order":null}');
    const each = item({ id: "part", sku: "PART", quantity: 4, ...old });
    expect(orderPadText(group([each, { ...each, vendor: "LCSC" }]))).toBe("PART\t4\nPART\t4");
  });

  it("uses packs, then the vendor minimum, then the design quantity, skipping bench and SKU-less lines", () => {
    expect(
      orderPadText(
        group([
          item({ id: "a", sku: "PACK", quantity: 30, packs_to_order: 2, min_order_qty: 50 }),
          item({ id: "b", sku: "MOQ", quantity: 3, min_order_qty: 10 }),
          item({ id: "c", mpn: "MPN-ONLY", quantity: 4 }),
          item({ id: "d", quantity: 9 }),
          item({
            id: "e",
            sku: "BENCH",
            on_bench: { bench_id: "k", bench_name: "Kit", match_kind: "sku" },
          }),
          item({ id: "f", sku: "NOVENDOR", has_vendor: false }),
        ]),
      ),
    ).toBe("PACK\t2\nMOQ\t10\nMPN-ONLY\t4");
  });
});

describe("packets", () => {
  it("rejects malformed handoffs and unfamiliar preflights with the entire total", () => {
    const valid = handoff({
      kind: "open_cart_url",
      url: "https://example.com/cart/123",
      instructions: "",
      is_private_link: true,
    });
    for (const bad of [
      null,
      "garbage",
      { ...valid, preflight: { status: "blocked" } },
      { ...valid, preflight: { status: "pass", missing_export: 0 } },
      { ...valid, pricing: { ...valid.pricing, lead_times: [null] } },
      { ...valid, handoff: { kind: "teleport" } },
      { ...valid, items: [null] },
    ]) {
      expect(
        decodeOrderPacket({ handoffs: [valid, bad], summary: { live_priced_usd: 99 } }),
      ).toBeNull();
    }
  });

  it("uses structured safeguards without hiding a reviewable partial cart", () => {
    const h = handoff(
      {
        kind: "open_cart_url",
        url: "https://example.com/cart/1",
        is_private_link: true,
        instructions: "",
      },
      {
        workflow_kind: "cart_link",
        readiness: "on_hold",
        holds: ["partial_coverage", "sheet_ops_review"],
        partial_coverage: true,
        sheet_ops_review: true,
        missing_sku_count: 2,
        items: [line("plate", { line_id: "custom:plate", in_stock: false })],
      },
    );
    const packet = decodeOrderPacket({ handoffs: [h], summary: {} });
    const group = buildOrderView(null, packet).groups[0]!;
    expect(group.lines[0]?.key).toBe("custom:plate");
    expect(group.lines[0]?.outOfStock).toBe(true);
    expect(group.advisories).toEqual(["Check tapping and countersinks"]);
    expect(group.problems.map((p) => p.text).join(" ")).toMatch(
      /Missing part numbers: 2.*Partial cart/,
    );
    expect(vendorActions(group).primary?.label).toBe("Open cart");
    // Only the live answer needs an account; the cart planned from the catalog works without one.
    for (const flags of [
      { credentials_required: true },
      { holds: ["credentials_required"], readiness: "credentials_required" },
    ]) {
      const planned = buildOrderView(null, packetOf([{ ...h, ...flags }])).groups[0]!;
      expect(vendorActions(planned).primary?.label).toBe("Open cart");
    }
    for (const flags of [{ holds: ["unknown_hold"] }, { readiness: "blocked" }]) {
      const blocked = buildOrderView(null, packetOf([{ ...h, ...flags }])).groups[0]!;
      expect(vendorActions(blocked).primary).toBeNull();
    }
  });
  it("says holds and readiness in words, and a missing account is not a problem with the order", () => {
    const action = { kind: "unknown", instructions: "" } as const;
    const texts = (overrides: Partial<ProcurementHandoff>) =>
      vendorProblems([handoff(action, overrides)]).map((problem) => problem.text);
    expect(
      texts({
        items: [
          line("rod", {
            purchase_hold: "short_stock: required 500 mm > stock 270 mm. Source a longer piece.",
          }),
          line("bolt", { holds: ["quote_required", "vendor_paused"] }),
        ],
      }),
    ).toEqual([
      "Stock too short: required 500 mm > stock 270 mm. Source a longer piece.",
      "Needs a quote",
      "Vendor paused",
    ]);
    expect(
      texts({ items: [line("rod", { purchase_hold: "preflight_failed: Check lot_42." })] }),
    ).toEqual(["A vendor check failed: Check lot_42."]);
    expect(texts({ readiness: "conditional" })).toEqual(["Ready with conditions"]);
    // Prose is the vendor's own words and keeps its underscores.
    expect(texts({ items: [line("nut", { purchase_hold: "Check lot_42 before use." })] })).toEqual([
      "Check lot_42 before use.",
    ]);
    expect(
      texts({
        vendor: "Fabworks",
        credentials_required: true,
        readiness: "credentials_required",
        preflight: { status: "warn", warnings: ["Fabworks needs credentials: Set FABWORKS_KEY."] },
      }),
    ).toEqual([]);
  });

  it("sorts failed preflights first", () => {
    const a = handoff({ kind: "unknown", instructions: "" }, { vendor: "A" });
    const b = handoff(
      { kind: "unknown", instructions: "" },
      { vendor: "B", preflight: { status: "fail" } },
    );
    expect(sortHandoffs([a, b]).map((h) => h.vendor)).toEqual(["B", "A"]);
  });

  it("separates purchase URLs from datasheet/spec URLs and partitions Buy vs Make with provenance", () => {
    expect(
      resolvePartUrls({
        purchaseUrl: "https://www.pololu.com/product/3061",
        datasheetUrl: "https://www.pololu.com/file/0J1487/motor-datasheet.pdf",
      }),
    ).toEqual({
      purchaseUrl: "https://www.pololu.com/product/3061",
      specUrl: "https://www.pololu.com/file/0J1487/motor-datasheet.pdf",
    });

    // A specification alone is not a purchase link.
    expect(
      resolvePartUrls({
        explicitUrl: "https://cdn.example.com/specs/91292A112.pdf",
      }),
    ).toEqual({
      purchaseUrl: null,
      specUrl: "https://cdn.example.com/specs/91292A112.pdf",
    });

    const bom = report({
      buy_by_vendor: [
        group(
          [
            item({
              id: "tube",
              name: "1×1 aluminum tube",
              vendor: "WestCoast Products",
              sku: "WCP-0895",
              price: usd(14),
              order_cost: 14,
              shop_prep: "Cut to length 380 mm from 1193.8 mm bar",
            }),
          ],
          "WestCoast Products",
        ),
      ],
      print_3d: [
        {
          id: "custom:bracket",
          name: "Motor bracket",
          quantity: 1,
          material: "PETG",
          material_inferred: false,
          envelope_mm: [40, 30, 20],
          estimation_assumptions: "",
          classification_reason: "",
        },
      ],
    });
    const view = buildOrderView(bom, null);
    expect(view.buyGroups.map((g) => g.vendor)).toEqual(["WestCoast Products"]);
    expect(view.makeGroups.map((g) => [g.vendor, g.category])).toEqual([[null, "make"]]);
    expect(view.buyGroups[0]?.lines[0]?.shopPrep).toBe("Cut to length 380 mm from 1193.8 mm bar");
    expect(view.priceProvenance).toBe("Catalog estimates");
    expect(view.priceProvenanceDetail).toContain("published vendor catalog pricing");
  });

  it("never falls back to a datasheet PDF as a purchase URL when no vendor buy URL exists", () => {
    expect(
      resolvePartUrls({
        purchaseUrl: "https://example.com/files/stepper-datasheet.pdf",
      }),
    ).toEqual({
      purchaseUrl: null,
      specUrl: "https://example.com/files/stepper-datasheet.pdf",
    });

    expect(
      resolvePartUrls({
        lookupUrl: "https://media.example.com/pdf/sensor-spec",
      }),
    ).toEqual({
      purchaseUrl: null,
      specUrl: "https://media.example.com/pdf/sensor-spec",
    });
  });
});

/** What `ink buy plan` really prints for one enclosure, read the way the app reads it. */
describe("OSH Cut order packets from ink buy", () => {
  const packet = (name: keyof typeof oshCutPackets) => decodeOrderPacket(oshCutPackets[name])!;
  const enclosure = report({ cnc_laser: enclosureCutParts });
  const VALID_UNTIL = Date.parse("2026-12-17T17:30:00.000Z");
  const DAY_MS = 86_400_000;
  const viewOf = (
    name: Parameters<typeof packet>[0],
    options: { live?: boolean; now?: number; shop?: readonly string[] } = {},
  ) =>
    buildOrderView(enclosure, packet(name), null, options.shop, {
      live: options.live ?? name !== "catalog",
      now: options.now ?? VALID_UNTIL - DAY_MS,
    });
  const vendor = (view: OrderView, name: string) =>
    view.makeGroups.find((entry) => entry.vendor === name)!;
  const narrow = "Narrow features: Your drawing contains 1 narrow or sharp area.";

  it("only puts explicitly routed BOM line IDs in the shop", () => {
    const plan = packet("catalog");
    const part = {
      ...enclosureCutParts[0]!,
      id: "custom:local",
      line_id: "fab:local",
      name: "local",
    };
    const view = buildOrderView(report({ cnc_laser: [part] }), {
      ...plan,
      summary: { ...plan.summary, in_house_line_ids: ["fab:local"] },
    });
    expect(
      view.makeGroups.find((g) => g.key === "in-house:make")?.lines.map((l) => l.partId),
    ).toEqual(["fab:local"]);
  });

  it("shows the formed part and its flat blank separately, without repeating the material", () => {
    const tray = {
      ...enclosureCutParts[0]!,
      material: "aluminum-5052",
      material_note: "OSH Cut 5052-H32, 0.063 in, R0.039 in",
      process: "sheet_metal" as const,
      envelope_mm: [300, 200, 32] as const,
      raw_stock_mm: [365, 263.7, 1.6] as const,
      sheet_thickness_mm: 1.6002,
      stock_form: "formed sheet (4 bend(s)): 1.6 mm flat blank (360.0 × 258.7 mm + 5 mm margin)",
      mass_estimate: {
        unit_range_g: [328.07, 359.91] as const,
        total_range_g: [328.07, 359.91] as const,
        sampled: false,
        unsettled: false,
        volume_accuracy_target: 0.01,
      },
    };
    const items = [line(tray.id, { name: tray.name, notes: ["Material: aluminum-5052 H32"] })];
    const plan = packetOf([], [handoff(upload, { vendor: "OSH Cut", items })]);
    const details = buildOrderView(report({ cnc_laser: [tray] }), plan).makeGroups[0]?.lines[0]
      ?.details;
    expect(details).toEqual([
      { label: "Process", value: "Sheet metal" },
      { label: "Material", value: "5052-H32 Aluminum · 1.6 mm" },
      { label: "Size", value: "300 × 200 × 32 mm" },
      { label: "Stock", value: "360 × 259 mm flat blank · 4 bends" },
      { label: "Est. mass", value: "328–360 g" },
    ]);
    const one = { ...tray, bend_count: 1, flat_blank_mm: [301.4, 219.8] };
    expect(
      buildOrderView(report({ cnc_laser: [one] }), null).unsourced?.lines[0]?.details,
    ).toContainEqual({ label: "Stock", value: "301 × 220 mm flat blank · 1 bend" });
  });

  it("reads embedded supplier stock and keeps a mismatched vendor grade distinct", () => {
    const part = { ...enclosureCutParts[0]!, process: "sheet_metal" as const };
    const stock = "OSH Cut 5052-H32, 0.063 in, R0.039 in";
    const embedded = { ...part, material: `aluminum-5052 (${stock})` };
    const named = {
      ...part,
      material: "aluminum-5052",
      material_note: "OSH Cut 5052-H32 aluminum, 0.063 in, R0.039 in",
    };
    expect(buildOrderView(report({ cnc_laser: [named] }), null).unsourced?.lines[0]?.spec).toBe(
      "Sheet metal · 5052-H32 aluminum · 1.6 mm",
    );
    const mismatch = { ...part, material: "aluminum-6061", material_note: stock };
    expect(buildOrderView(report({ cnc_laser: [embedded] }), null).unsourced?.lines[0]?.spec).toBe(
      "Sheet metal · 5052-H32 Aluminum · 1.6 mm",
    );
    const other = buildOrderView(report({ cnc_laser: [mismatch] }), null).unsourced?.lines[0];
    expect(other?.spec).toBe("Sheet metal · 6061 Aluminum");
    expect(other?.details).toContainEqual({
      label: "Vendor stock",
      value: "OSH Cut 5052-H32 · 1.6 mm",
    });
    const mill = { ...part, process: "cnc_mill" as const, material: "aluminum-6061" };
    expect(buildOrderView(report({ cnc_laser: [mill] }), null).unsourced?.lines[0]?.spec).toBe(
      "CNC-milled · 6061 Aluminum",
    );
  });

  it("shows the sheet gauge, never the height of the folded tray", () => {
    const tray = {
      ...enclosureCutParts[0]!,
      id: "custom:tray",
      name: "tray",
      material: "aluminum-5052",
      process: "sheet_metal" as const,
      envelope_mm: [120, 115.2, 20] as const,
      raw_stock_mm: [154.96, 125, 2] as const,
    };
    const spec = (sheet_thickness_mm?: number) =>
      buildOrderView(
        report({ cnc_laser: [{ ...tray, ...(sheet_thickness_mm ? { sheet_thickness_mm } : {}) }] }),
        null,
      ).unsourced?.lines[0]?.spec;
    expect(spec(1.6002)).toBe("Sheet metal · 5052 Aluminum · 1.6 mm");
    expect(spec()).toBe("Sheet metal · 5052 Aluminum");
  });

  it("never invents pre-draft links or overrides the planner", () => {
    const view = viewOf("catalog");
    const scs = vendor(view, "SendCutSend");
    expect(scs.lines).toHaveLength(5);
    expect(scs.lines.every((l) => !l.purchaseUrl && !l.url)).toBe(true);
    expect(view.sendsPartFiles).toBe(false);
    expect(vendorActions(scs).primary?.label).toBe("Download files");
  });

  it("keeps formed stock, nonmetals and explicit fallbacks at SendCutSend", () => {
    const front = packet("catalog").custom_fabrication![0]!;
    const preview = (material: string, bend_count = 0, warnings: string[] = []) =>
      buildOrderView(
        report({
          cnc_laser: [{ ...enclosureCutParts[0]!, process: "sheet_metal", material, bend_count }],
        }),
        packetOf([], [{ ...front, preflight: { status: "warn", warnings } }]),
      ).makeGroups[0]!;
    for (const stock of ["MDF", "Delrin", "POM", "polycarbonate", "carbon fiber", "ABS"]) {
      expect(preview(stock).vendor).toBe("SendCutSend");
    }
    expect(preview("carbon steel").vendor).toBe("SendCutSend");
    expect(preview("brass", 1).vendor).toBe("SendCutSend");
    expect(
      preview("copper", 0, ["OSH Cut unavailable; quoted separately with SendCutSend instead."])
        .vendor,
    ).toBe("SendCutSend");
  });

  it("shows the combined draft cart as one live price, with lead times and whose warning is whose", () => {
    const view = viewOf("liveQuote");
    const osh = vendor(view, "OSH Cut");
    // Four panels moved out of SendCutSend into one cart priced as a whole: none still needs a quote.
    expect(osh.lines.map((l) => [l.name, l.cost, l.quote, l.inCartQuote])).toEqual(
      ["front", "back", "lid", "base"].map((name) => [name, null, false, true]),
    );
    expect([osh.subtotal, osh.needsQuote, view.total, view.quotes]).toEqual([
      92.14,
      false,
      94.7,
      0,
    ]);
    expect(osh.quote).toEqual({
      state: "live",
      validUntil: VALID_UNTIL,
      cartPartCount: 4,

      leadTimes: [
        { label: "Expedited", businessDays: 3, shipDate: "2026-12-17", total: 131.4 },
        { label: "Standard", businessDays: 6, shipDate: "2026-12-22", total: 92.14 },
        { label: "Standby", businessDays: 12, shipDate: "2026-12-30", total: 42.61 },
      ].map((option) => ({ ...option, currency: "USD", inTotal: option.label === "Standard" })),
    });
    expect(osh.problems).toEqual([
      { tone: "warning", parts: ["lid"], text: narrow },
      {
        tone: "warning",
        parts: ["front"],
        text: "Narrow features: Your drawing contains 2 narrow or sharp areas.",
      },
    ]);
    expect(osh.lines.map((l) => l.problems.length)).toEqual([1, 0, 1, 0]);
    expect(osh.lines[0]?.details.map((d) => [d.label, d.value])).toEqual(
      expect.arrayContaining([
        ["Vendor stock", 'AL-5052 (0.080")'],
        ["Notes", "Detected size: 200.00 mm x 120.00 mm"],
      ]),
    );
    expect(vendorActions(osh)).toMatchObject({
      primary: {
        id: "open-cart",
        label: "Open cart",
        url: "https://app.oshcut.com/cart/O-7f3a9c21",
        privateLink: true,
      },
      menu: [],
    });

    // The window was asked about too; SendCutSend only prices it on its own site.
    const scs = vendor(view, "SendCutSend");
    expect([scs.lines.map((l) => l.name), scs.quote?.state]).toEqual([["window"], "at-vendor"]);
    expect(scs.problems).toEqual([
      {
        tone: "warning",
        parts: [],
        text: "Export before uploading: window.dxf. Use folded STEP for bent parts and a 1:1 cut-only DXF for flat parts.",
      },
    ]);
    expect(vendorActions(scs)).toMatchObject({
      primary: { id: "download-files" },
      menu: [],
    });
    expect(view.priceProvenance).toBe("Live prices + catalog estimates");
  });

  it("keeps the entire priced cart together even if the shop could make its parts", () => {
    const group = vendor(viewOf("liveQuote", { shop: ["laser"] }), "OSH Cut");
    expect(group.lines).toHaveLength(4);
    expect(group.quote).toMatchObject({ cartPartCount: 4 });
  });

  it("does not count or open a priced draft that failed its vendor checks", () => {
    const cart = packet("liveQuote").custom_fabrication!.find((h) => h.vendor === "OSH Cut")!;
    const failed = { ...cart, preflight: { status: "fail" as const, errors: ["Missing a part"] } };
    const view = buildOrderView(enclosure, {
      ...packetOf([], [failed]),
      summary: packet("liveQuote").summary,
    });
    const group = vendor(view, "OSH Cut");
    expect(group.quote).toMatchObject({ state: "blocked", leadTimes: [], validUntil: null });
    expect([group.subtotal, view.total, vendorActions(group).primary]).toEqual([null, null, null]);
    for (const item of group.lines) {
      expect(item).toMatchObject({
        inCartQuote: false,
        purchaseUrl: null,
        cost: null,
      });
    }
  });

  it("blocks a combined upload if a sibling fails an individual check", () => {
    const [front, back] = packet("catalog").custom_fabrication!;
    const failed = { ...front!, preflight: { status: "fail" as const, errors: ["Too large"] } };
    const view = buildOrderView(enclosure, packetOf([], [failed, back!]), null, undefined, {
      live: true,
    });
    const group = vendor(view, "SendCutSend");
    expect(group.quote?.state).toBe("at-vendor");
    expect(vendorActions(group).primary).toBeNull();
    expect(group.lines[0]).toMatchObject({ purchaseUrl: null, problems: [{ text: "Too large" }] });
    expect(group.problems.at(-1)?.text).toBe(
      "Export before uploading: back.dxf. Use folded STEP for bent parts and a 1:1 cut-only DXF for flat parts.",
    );
  });

  it("counts the cart price even for one part with no individual price", () => {
    const cart = packet("liveQuote").custom_fabrication!.find((h) => h.vendor === "OSH Cut")!;
    const only = { ...cart, items: cart.items.slice(0, 1) };
    const view = buildOrderView(enclosure, packetOf([], [only]), null, undefined, {
      now: VALID_UNTIL - DAY_MS,
    });
    expect([view.quotes, view.total]).toEqual([0, 92.14]);
  });

  it("stops calling a quote live once its valid-until time has passed", () => {
    const view = viewOf("liveQuote", { now: VALID_UNTIL + DAY_MS });
    expect(vendor(view, "OSH Cut").quote?.state).toBe("expired");
    expect(view.total).toBe(2.56);
    expect(vendorActions(vendor(view, "OSH Cut")).primary).toBeNull();
    expect(viewOf("liveQuote", { now: VALID_UNTIL - 1 }).priceProvenance).not.toBe(
      "Includes an expired quote",
    );
  });

  it("opens the draft cart while OSH Cut is still pricing it", () => {
    const osh = vendor(viewOf("livePending"), "OSH Cut");
    expect([osh.quote?.state, osh.subtotal, osh.needsQuote]).toEqual(["pending", null, true]);
    expect(vendorActions(osh)).toMatchObject({
      primary: { id: "open-cart", label: "Open cart" },
      menu: [],
    });
    expect(osh.problems.some((p) => p.text.includes("complete=false"))).toBe(false);
  });

  it("says which part OSH Cut refused, once, and offers nothing to upload", () => {
    const osh = vendor(viewOf("liveDfmFail"), "OSH Cut");
    expect([osh.quote?.state, osh.subtotal]).toEqual(["blocked", null]);
    expect(osh.problems).toEqual([
      {
        tone: "error",
        parts: ["base"],
        text: "Small holes: Your drawing has 4 holes that are too small to cut in this material. The minimum hole size for the selected material is 0.483 mm.",
      },
      { tone: "warning", parts: ["lid", "base"], text: narrow },
    ]);
    expect(osh.lines.map((l) => l.problems.map((problem) => problem.tone))).toEqual([
      [],
      [],
      ["warning"],
      ["error", "warning"],
    ]);
    expect(vendorActions(osh)).toMatchObject({ primary: null, menu: [] });
  });

  it("explains a fallback to SendCutSend when OSH Cut cannot be reached", () => {
    const scs = vendor(viewOf("liveDown"), "SendCutSend");
    expect(scs.lines).toHaveLength(5);
    expect(scs.problems).toEqual([
      {
        tone: "warning",
        parts: ["front", "back", "lid", "base"],
        text: "OSH Cut unavailable. Quoted with SendCutSend.",
      },
      {
        tone: "warning",
        parts: [],
        text: "Export 5 files before uploading. Use folded STEP for bent parts and a 1:1 cut-only DXF for flat parts.",
      },
    ]);
  });
});
