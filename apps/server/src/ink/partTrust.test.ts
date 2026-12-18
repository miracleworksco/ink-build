import { describe, expect, it, vi } from "vite-plus/test";

import * as InkUtil from "./inkUtil.ts";
import {
  attachPartTrust,
  gradeReport,
  modelPartImports,
  readPartsInfo,
  ungradedImports,
} from "./partTrust.ts";

const ok = (stdout: string, code: number | null = 0): InkUtil.CliRun => ({
  code,
  stdout,
  stderr: "",
  timedOut: false,
});

/** `ink parts info` for a drawing-cited part whose nested leaf has no mass. */
const grade = (score: number, mass: "missing" | "covered") => ({
  score,
  provenance: {
    points: 3,
    best_source: "drawing",
    fields: { geometry: { tier: "drawing", source_index: 0 } },
    estimates: false,
    conflicts: false,
  },
  coverage: {
    points: score - 3,
    geometry: "has-dimension-citation",
    step_comparison: false,
    supplier: true,
    price: "recorded",
    mass,
    frames: false,
    rating_rules: false,
  },
});

const report = (items: readonly Record<string, unknown>[]) => ({
  buy_by_vendor: [{ vendor: "McMaster-Carr", items }],
  build_parts: [],
});

describe("part trust on a Parts list", () => {
  it("uses direct BOM evidence without scanning or guessing grades for custom rows", async () => {
    const r = report([
      { catalog_path: "parts/bearing/608.ink", trust: grade(6, "missing") },
      { vendor: "Custom", sku: "608" },
    ]);
    const scan = vi.spyOn(InkUtil, "inkSourceIdentity").mockReturnValue(null);
    try {
      const imports = modelPartImports(r, "model.ink", {}, "ink");
      expect(scan).not.toHaveBeenCalled();
      const graded = await gradeReport(
        r,
        () => {
          throw new Error("unexpected parts info");
        },
        imports,
      );
      expect(graded).toEqual({ report: r });
    } finally {
      scan.mockRestore();
    }
  });

  it.each([0, 1])(
    "keeps successful paths and never retries a structured partial result (exit %i)",
    async (code) => {
      const good = "parts/bearing/608.ink";
      const bad = "parts/bearing/missing.ink";
      const trust = grade(6, "missing");
      const custom = { manufacturer: "Acme", mpn: "608" };
      const r = report([{ catalog_path: good }, { catalog_path: bad }, custom]);
      const info = vi.fn(async () =>
        ok(
          JSON.stringify({
            parts: [
              { import: good, trust, ...custom },
              { import: bad, trust },
            ],
            errors: [{ path: bad, code: "part_not_found", message: "unavailable" }],
            error: { message: `the catalog has no part ${good}` },
          }),
          code,
        ),
      );
      const result = await gradeReport(r, info);
      expect(info).toHaveBeenCalledTimes(1);
      expect(result.report).toEqual(
        report([{ catalog_path: good, trust }, { catalog_path: bad }, custom]),
      );
      expect(result.error).toContain(bad);
    },
  );

  it("asks once per catalog import and only for rows without a grade", () => {
    const r = report([
      { id: "a", catalog_path: "parts/bearing/608.ink" },
      { id: "b", catalog_path: "parts/bearing/608.json" },
      { id: "c", catalog_path: "parts/screw/M3.ink", trust: grade(7, "covered") },
      { id: "d", catalog_path: "/abs/parts/x.ink" },
      { id: "e", mpn: "608-2RS" },
    ]);
    expect(ungradedImports(r)).toEqual(["parts/bearing/608.ink"]);
  });

  it("reads grades by import and skips parts with no valid grade", () => {
    const grades = readPartsInfo(
      JSON.stringify({
        parts: [
          { import: "parts/bearing/608.ink", trust: grade(6, "missing") },
          { import: "parts/bad/x.ink", trust: { score: 11 } },
          null,
        ],
      }),
    );
    expect([...(grades?.keys() ?? [])]).toEqual(["parts/bearing/608.ink"]);
    expect(readPartsInfo("not json")).toBeNull();
  });

  it("attaches grades to the rows that name them, never by name or number", async () => {
    const calls: string[][] = [];
    const r = report([
      { id: "a", name: "608 bearing", mpn: "608", catalog_path: "parts/bearing/608.ink" },
      { id: "b", name: "608 bearing", mpn: "608" },
      { id: "c", catalog_path: "parts/screw/M3.ink", trust: grade(7, "covered") },
      { id: "d", catalog_path: "parts/screw/M4.ink", trust: { score: "high" } },
    ]);
    const graded = await gradeReport(r, async (imports) => {
      calls.push([...imports]);
      return ok(
        JSON.stringify({
          parts: [{ import: "parts/bearing/608.ink", trust: grade(6, "missing") }],
        }),
      );
    });
    expect(calls).toEqual([["parts/bearing/608.ink"]]);
    const items = (graded.report.buy_by_vendor as { items: Record<string, unknown>[] }[])[0]!.items;
    expect(items.map((item) => (item.trust as { score?: number } | undefined)?.score)).toEqual([
      6,
      undefined,
      7,
      undefined,
    ]);
    expect(items[3]).not.toHaveProperty("trust");
    expect(graded.error).toBeUndefined();
    expect(r.buy_by_vendor[0]!.items[0]).not.toHaveProperty("trust");
  });

  it("leaves rows ungraded and says why when ink parts info fails", async () => {
    const r = report([{ id: "a", catalog_path: "parts/bearing/608.ink" }]);
    const graded = await gradeReport(r, async () => ({
      code: 2,
      stdout: "",
      stderr: "error: unknown command parts",
      timedOut: false,
    }));
    expect(graded.error).toBe("error: unknown command parts");
    expect(graded.report).toEqual(r);
  });

  it("runs nothing for an older BOM with no catalog paths", async () => {
    const r = report([{ id: "a", mpn: "608" }]);
    const graded = await gradeReport(r, () => {
      throw new Error("should not run");
    });
    expect(graded).toEqual({ report: r });
    expect(attachPartTrust({ build_parts: [] }, new Map())).toEqual({ build_parts: [] });
  });
});

it("only joins unique manufacturer and supplier pairs across the imported catalog", async () => {
  const first = "parts/probe/a.ink";
  const second = "parts/probe/b.ink";
  const rows = [
    { manufacturer: "Acme", mpn: "A1" },
    { manufacturer: "Other", mpn: "A1" },
    { vendor: "Store", sku: "shared" },
    { manufacturer: "Acme", mpn: "A1", vendor: "Store", sku: "shared" },
  ];
  const trust = grade(7, "covered");
  const result = await gradeReport(
    report(rows),
    async () =>
      ok(
        JSON.stringify({
          parts: [first, second].map((path, index) => ({
            import: path,
            manufacturer: "Acme",
            mpn: index ? "A2" : "A1",
            suppliers: [{ supplier: "Store", number: "shared" }],
            trust,
          })),
        }),
      ),
    [first, second],
  );
  expect(result.report).toEqual(report([{ ...rows[0], trust }, ...rows.slice(1)]));
});

it("retains the drive pulley grade when Ink rejects its shared geometry helper", async () => {
  const part = "parts/pulley/GPA24GT2060-A-P5.ink";
  const helper = "parts/pulley/misumi-gpa.ink";
  const row = { manufacturer: "MISUMI", mpn: "GPA24GT2060-A-P5", source: "catalog_scope" };
  const trust = grade(7, "covered");
  const result = await gradeReport(
    report([row]),
    async (paths) =>
      paths.includes(helper)
        ? ok(
            JSON.stringify({ ok: false, error: { message: `the catalog has no part ${helper}` } }),
            1,
          )
        : ok(JSON.stringify({ parts: [{ import: part, ...row, trust }] })),
    [part, helper],
  );
  expect(result.report).toEqual(report([{ ...row, trust }]));
});

it("matches catalog-only nuts and requires an explicit spec to agree with the imported record", async () => {
  const part = "parts/fastener/ISO7040-M4.ink";
  const identity = { name: "ISO 7040 M4 nylon-insert lock nut, style 1", family: "ISO7040" };
  const nut = { ...identity, source: "catalog_scope" };
  const spec = { ...identity, source: "attr_spec", vendor: "Store", sku: "M4" };
  const other = { ...spec, name: "Different nut" };
  const unrelated = { ...spec, source: "pcb_tsx" };
  const trust = grade(7, "covered");
  const result = await gradeReport(
    report([nut, spec, other, unrelated]),
    async () =>
      ok(
        JSON.stringify({
          parts: [
            { import: part, ...identity, suppliers: [{ supplier: "Store", number: "M4" }], trust },
          ],
        }),
      ),
    [part],
  );
  expect(result.report).toEqual(report([{ ...nut, trust }, { ...spec, trust }, other, unrelated]));
});
