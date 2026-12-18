import { describe, expect, it } from "@effect/vitest";

import { decodePartTrust, partImportPath } from "./inkPartTrust.ts";

/** `ink parts info` for a drawing-cited part whose nested leaf has no mass. */
const graded = {
  score: 6,
  provenance: {
    points: 3,
    best_source: "drawing",
    fields: { geometry: { tier: "drawing", source_index: 0 } },
    estimates: false,
    conflicts: false,
  },
  coverage: {
    points: 3,
    geometry: "has-dimension-citation",
    step_comparison: false,
    supplier: true,
    price: "recorded",
    mass: "missing",
    frames: false,
    rating_rules: false,
    mass_inputs: [],
    missing_mass: ["root/n/p"],
  },
};

/** The record-only grade an export gives a part whose model was not loaded. */
const unchecked = {
  score: null,
  provenance: { points: 0, best_source: "unknown", fields: {}, estimates: false, conflicts: false },
  coverage: {
    points: 0,
    geometry: "unverified",
    step_comparison: false,
    supplier: false,
    price: "unknown",
    mass: "unchecked",
    frames: null,
    rating_rules: null,
  },
};

describe("decodePartTrust", () => {
  it("keeps a graded and an unchecked grade field for field", () => {
    expect(decodePartTrust(graded)).toEqual(graded);
    expect(decodePartTrust(unchecked)).toEqual(unchecked);
  });

  it("drops keys the grade does not define", () => {
    expect(decodePartTrust({ ...graded, extra: 1 })).toEqual(graded);
  });

  it("rejects a grade whose score does not add up or whose mass state contradicts it", () => {
    expect(decodePartTrust({ ...graded, score: 7 })).toBeNull();
    expect(decodePartTrust({ ...graded, score: null })).toBeNull();
    expect(decodePartTrust({ ...unchecked, score: 0 })).toBeNull();
    expect(
      decodePartTrust({ ...graded, provenance: { ...graded.provenance, points: 5 } }),
    ).toBeNull();
    expect(
      decodePartTrust({ ...graded, coverage: { ...graded.coverage, mass: "fine" } }),
    ).toBeNull();
    expect(
      decodePartTrust({
        ...graded,
        provenance: { ...graded.provenance, fields: { geometry: { tier: "rumor" } } },
      }),
    ).toBeNull();
    expect(decodePartTrust({ score: 3 })).toBeNull();
    expect(decodePartTrust(null)).toBeNull();
  });
});

describe("partImportPath", () => {
  it("names catalog imports and maps a record's json to its ink", () => {
    expect(partImportPath("parts/bearing/608.ink")).toBe("parts/bearing/608.ink");
    expect(partImportPath("parts/fastener/ISO4762-M3x8.json")).toBe(
      "parts/fastener/ISO4762-M3x8.ink",
    );
    expect(partImportPath("parts\\bearing\\608.ink")).toBe("parts/bearing/608.ink");
  });

  it("refuses paths that are not catalog imports", () => {
    for (const path of [
      "/home/me/ink/catalog/parts/bearing/608.ink",
      "parts/../secrets.ink",
      "parts/bearing/608.step",
      "bearing/608.ink",
      "parts/--help.ink/../x.ink",
      42,
    ]) {
      expect(partImportPath(path), String(path)).toBeNull();
    }
  });
});
