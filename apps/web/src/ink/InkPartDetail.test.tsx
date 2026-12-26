import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { InkPartDetail, stepInstances, type InkPartDetailPart } from "./InkPartDetail";

vi.mock("gt-react", async (importOriginal) =>
  (await import("./testHelpers")).createGtReactMock(importOriginal),
);

const SCREW: InkPartDetailPart = {
  name: "M3 × 8 socket head screw",
  source: "buy",
  category: "buy",
  kind: "fastener",
  partNumber: "91292A112",
  spec: null,
  shopPrep: null,
  thumbnailUrl: null,
  purchaseUrl: null,
  specUrl: null,
  url: null,
  usedIn: [
    "root/gimbal/yoke/stage/pivot-screw-0",
    "root/gimbal/yoke/stage/pivot-screw-1",
    "root/gimbal/yoke/stage/pivot-screw-2",
    "root/gimbal/yoke/stage/pivot-screw-3",
  ],
  details: [],
};

function render(part: InkPartDetailPart, onFocusPart?: (instancePath: string) => void): string {
  const html = renderToStaticMarkup(
    <InkPartDetail part={part} {...(onFocusPart ? { onFocusPart } : {})} />,
  );
  // An empty render would pass every "does not show" check below.
  expect(html).toContain(part.name);
  return html;
}

describe("InkPartDetail", () => {
  it("uses the thumbnail tile for supplied pictures and a glyph when none is available", () => {
    const drawn = render(SCREW);
    expect(drawn).not.toContain("<img");
    expect(drawn).not.toContain("aspect-square");

    for (const category of ["make", "buy"] as const) {
      const html = render({ ...SCREW, category, thumbnailUrl: "data:image/png;base64,AAAA" });
      expect(html).toContain('src="data:image/png;base64,AAAA"');
      expect(html).not.toContain("aspect-square");
    }
  });

  it("counts where the model uses a part instead of listing its tree paths", () => {
    const four = render(SCREW, () => undefined);
    expect(four).toContain("4 in model");
    expect(four).toContain("Show in 3D");
    expect(four).not.toContain("Show next in 3D");
    expect(four).not.toContain("pivot-screw");
    expect(four).not.toContain("yoke");
    expect(render({ ...SCREW, usedIn: SCREW.usedIn.slice(0, 1) })).toContain("1 in model");
  });

  it("omits the count when the part has no placements", () => {
    expect(render(SCREW)).not.toContain("Show in 3D");
    const unused = render({ ...SCREW, usedIn: [] }, () => undefined);
    expect(unused).not.toContain("Show in 3D");
    expect(unused).not.toContain("in model");
  });

  it("provides distinct product and specification links and omits generic custom storefronts", () => {
    expect(render(SCREW)).not.toContain("href=");

    expect(render({ ...SCREW, vendor: "McMaster-Carr" })).not.toContain("href=");
    const mcmaster = render({
      ...SCREW,
      vendor: "McMaster-Carr",
      purchaseUrl: "https://www.mcmaster.com/91292A112/",
    });
    expect(mcmaster).toContain("View on McMaster-Carr");
    expect(mcmaster.match(/href=/g)).toHaveLength(1);
    expect(mcmaster).toContain('href="https://www.mcmaster.com/91292A112/"');
    expect(mcmaster).not.toContain("Specifications");

    const withDatasheet = render({
      ...SCREW,
      vendor: "McMaster-Carr",
      purchaseUrl: "https://example.com/buy/91292A112",
      specUrl: "https://example.com/datasheets/91292A112.pdf",
      shopPrep: "Cut to 18 mm length",
    });
    expect(withDatasheet).toContain('href="https://example.com/buy/91292A112"');
    expect(withDatasheet).toContain('href="https://example.com/datasheets/91292A112.pdf"');
    expect(withDatasheet).toContain("Specifications");
    expect(withDatasheet).toContain("Open vendor product page");
    expect(withDatasheet).toContain("Open manufacturer specifications");
    expect(withDatasheet).toContain("Shop prep");

    const customFab = render({
      ...SCREW,
      source: "machined",
      category: "make",
      vendor: "SendCutSend",
      purchaseUrl: "https://sendcutsend.com/upload",
    });
    expect(customFab).not.toContain("Get quote");
    expect(customFab).not.toContain("sendcutsend.com");
    expect(customFab).toContain("Make");
  });

  it("does not repeat pack size inside Quantity", () => {
    const html = render({
      ...SCREW,
      quantity: 4,
      packQty: 100,
      thumbnailUrl: "https://cdn.shopify.com/s/files/1/am-0282.jpg?v=123",
    });
    expect(html).not.toContain("sold in packs");
    expect(html).toContain("4 needed");
    expect(html).toContain("cdn.shopify.com/s/files/1/am-0282.jpg?v=123&amp;width=96");
  });
});

describe("stepInstances", () => {
  const [a, b, c, d] = SCREW.usedIn as [string, string, string, string];

  it("starts at the first place and wraps after the last", () => {
    expect(stepInstances([a, b, c], null)).toEqual({ shown: null, next: a });
    expect(stepInstances([a, b, c], a)).toEqual({ shown: 0, next: b });
    expect(stepInstances([a, b, c], c)).toEqual({ shown: 2, next: a });
    expect(stepInstances([], null)).toEqual({ shown: null, next: null });
  });

  it("follows the shown place when a refresh reorders the places", () => {
    // Showing c as 3 of 4; the model reloads with c first: it is 1 of 4 and b comes next.
    expect(stepInstances([a, b, c, d], c)).toEqual({ shown: 2, next: d });
    expect(stepInstances([c, b, a, d], c)).toEqual({ shown: 0, next: b });
  });

  it("starts over when a refresh removes the shown place, never counting past the end", () => {
    // Showing d as 4 of 4; the model shrinks to two places without it.
    expect(stepInstances([a, b], d)).toEqual({ shown: null, next: a });
    expect(stepInstances([a, b], b)).toEqual({ shown: 1, next: a });
  });
});
