import { describe, expect, it } from "vite-plus/test";

import type { PrinterView } from "./printersRoutes.ts";
import { printerView } from "./printersRoutes.ts";
import {
  formatShopContextLine,
  roughTokens,
  SHOP_CONTEXT_MAX_TOKENS,
  type ShopFacts,
} from "./shopContext.ts";

const none: ShopFacts = { region: "any", printers: [], checklist: null, vendors: [] };

const x1c = printerView({ id: "a", name: "Left bench", model: "X1C" }, { state: "idle" }, true);
const p1s = printerView(
  { id: "b", name: "Right bench", model: "P1S" },
  { state: "running", mc_percent: 64, mc_remaining_time: 18, job: "bracket" },
  true,
);

describe("formatShopContextLine", () => {
  it("is empty when nothing is configured, so an unset shop costs no tokens", () => {
    expect(formatShopContextLine(none)).toBe("");
    // Nothing marked and no parts listed yet says nothing either.
    expect(
      formatShopContextLine({ ...none, checklist: { ready: 0, ordered: 0, total: null } }),
    ).toBe("");
  });

  it("renders a typical shop in one short line", () => {
    const line = formatShopContextLine({
      region: "us",
      printers: [x1c, p1s],
      checklist: { ready: 4, ordered: 3, total: 12 },
      vendors: ["Fabworks"],
    });
    expect(line).toBe(
      "Shop: US | Printers: X1C idle 256mm, P1S printing 64% 18m left 256mm | Checklist: 4/12 ready, 3 ordered | Vendor keys: Fabworks",
    );
    expect(roughTokens(line)).toBeLessThan(SHOP_CONTEXT_MAX_TOKENS);
  });

  it("omits each empty field cleanly", () => {
    expect(formatShopContextLine({ ...none, region: "eu" })).toBe("Shop: EU");
    expect(formatShopContextLine({ ...none, printers: [x1c] })).toBe("Printers: X1C idle 256mm");
    expect(
      formatShopContextLine({ ...none, checklist: { ready: 2, ordered: 0, total: null } }),
    ).toBe("Checklist: 2 ready");
    // A project with no parts says nothing.
    expect(formatShopContextLine({ ...none, checklist: { ready: 0, ordered: 0, total: 0 } })).toBe(
      "",
    );
    expect(formatShopContextLine({ ...none, checklist: { ready: 0, ordered: 0, total: 9 } })).toBe(
      "Checklist: 0/9 ready",
    );
    // A printer that has not reported yet shows no guessed state.
    const connecting = printerView(
      { id: "c", name: "New", model: "H2D" },
      { state: "offline" },
      false,
    );
    expect(formatShopContextLine({ ...none, printers: [connecting] })).toBe(
      "Printers: H2D 325x320x325mm",
    );
    // No published build volume is shown as none, never a guess.
    const h3c = printerView({ id: "d", name: "New", model: "H3C" }, { state: "idle" }, true);
    expect(h3c.buildVolumeMm).toBeNull();
    expect(formatShopContextLine({ ...none, printers: [h3c] })).toBe("Printers: H3C idle");
  });

  it("stays under the token budget for the largest shop", () => {
    const busy: PrinterView[] = Array.from({ length: 32 }, (_, index) =>
      printerView(
        { id: String(index), name: "Printer " + index, model: index % 2 ? "A1 Mini" : "H2D" },
        { state: "running", mc_percent: 100, mc_remaining_time: 9999 },
        true,
      ),
    );
    const line = formatShopContextLine({
      region: "asia",
      printers: busy,
      checklist: { ready: 2000, ordered: 2000, total: 2000 },
      vendors: ["Fabworks", "DigiKey", "Mouser", "Craftcloud"],
    });
    expect(roughTokens(line)).toBeLessThanOrEqual(SHOP_CONTEXT_MAX_TOKENS);
    expect(line).toContain("more");
  });
});

describe("printerView", () => {
  it("reports only live progress while a job owns the machine", () => {
    expect(
      printerView(
        { id: "a", name: "Bench", model: "A1 Mini" },
        { state: "idle", mc_percent: 100, job: "old", nozzle_temper: 30.4 },
        true,
      ),
    ).toEqual({
      id: "a",
      name: "Bench",
      model: "A1 Mini",
      buildVolumeMm: { x: 180, y: 180, z: 180 },
      status: "idle",
      nozzleC: 30,
    });
    expect(p1s).toMatchObject({ status: "printing", progressPercent: 64, remainingMinutes: 18 });
  });
});
