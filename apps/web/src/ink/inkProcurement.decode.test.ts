import { expect, it } from "vite-plus/test";

import { orderPadText } from "./inkProcurement.actions";
import { decodeBomReport, decodeOrderPacket } from "./inkProcurement.decode";
import { buildOrderView } from "./inkProcurement.logic";
import { summarizeBom } from "./inkProcurement.money";
import { makeBuyItem } from "./testHelpers";

it("holds older source references before the first plan without losing unrelated orders", () => {
  const belt = makeBuyItem({
    id: "belt",
    name: "Belt",
    sku: "WCP-0613",
    source: "catalog_scope+source_ref",
    quantity: 3,
    purchase_url: "https://example.com/belt",
    price: { currency: "USD", basis: "each", unit_price: 5 },
    order_cost: 15,
  });
  const remaining = { ...belt, source_ref_in_definition: true, quantity: 1, order_cost: 5 };
  const stock = { bench_id: "b", bench_name: "Shop", match_kind: "sku", remaining };
  const bolt = makeBuyItem({ id: "bolt", name: "Bolt", sku: "BOLT", min_order_qty: 4 });
  const decode = (checked: boolean) =>
    decodeBomReport({
      buy_by_vendor: [
        {
          vendor: belt.vendor,
          matched_vendor: true,
          items: [{ ...belt, source_ref_in_definition: checked, on_bench: stock }, bolt],
        },
      ],
      bench: { matched_lines: 1, matched_qty: 2, need_to_order_cost_usd: 5, need_to_order_qty: 2 },
    })!;
  const old = decode(false);
  expect(orderPadText(old.buy_by_vendor[0]!)).toBe("BOLT\t4");
  expect(summarizeBom(old)).toMatchObject({
    toOrder: { qty: 4, costUsd: null, partial: true },
    onBench: { qty: 0 },
  });
  const held = buildOrderView(old, null).unsourced!.lines[0]!;
  expect(held).toMatchObject({ quantity: 3, notInCart: true });
  expect(held.purchaseUrl).toBeFalsy();
  expect(held.problems[0]?.text).toContain("Make the list again");
  const fresh = decode(true);
  expect(orderPadText(fresh.buy_by_vendor[0]!)).toBe("WCP-0613\t1\nBOLT\t4");
  expect(summarizeBom(fresh)).toMatchObject({
    toOrder: { qty: 2, costUsd: 5 },
    onBench: { qty: 2 },
  });
});

it("keeps an unsourced namesake's link separate from a held line after planning", () => {
  const belt = { name: "Belt", sku: "WCP-0613", quantity: 1 };
  const url = "https://example.org/other.pdf";
  const packet = decodeOrderPacket({
    summary: {},
    handoffs: [
      {
        vendor: "Unmatched Vendor",
        preflight: { status: "warn" },
        pricing: { freshness: "quote_required", priced_items: 0, unpriced_items: 2 },
        handoff: { kind: "open_links", links: [{ ...belt, url }] },
        items: [
          { ...belt, id: "other" },
          { ...belt, id: "held", purchase_hold: "Make the list again" },
        ],
      },
    ],
  });
  const [other, held] = buildOrderView(null, packet).unsourced!.lines;
  expect(other).toMatchObject({ specUrl: url, problems: [] });
  expect(held).toMatchObject({ specUrl: null, purchaseUrl: null, notInCart: true });
  expect(held!.problems[0]?.text).toContain("Make the list again");
});
