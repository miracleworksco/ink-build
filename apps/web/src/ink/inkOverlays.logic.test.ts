import * as NodeZlib from "node:zlib";

import { describe, expect, it } from "vite-plus/test";

import { parseInkvAsync } from "./vendor/ink-viewport.js";

import {
  activeOverlayIds,
  computeAutoSlicePlane,
  defaultFlowPresentation,
  findWitnessForCheck,
  isFlowOverlay,
  overlayDisplayLabel,
  overlayForFlowField,
  overlayForStudy,
  overlayReadout,
  overlaySignature,
  overlaySwitcherOptions,
  prepareFluidOverlayForMode,
  verifyOverlay,
  type InkOverlaySummary,
  type InkStudyDescriptor,
} from "./inkOverlays.logic";
import type { WitnessOverlay } from "./vendor/ink-viewport.js";

const witness = (
  id: string,
  severity: WitnessOverlay["severity"],
  parts: string[],
  label = id,
): WitnessOverlay => ({
  id,
  label,
  severity,
  parts,
  radius_mm: 2,
  geometry: { kind: "point", at_mm: [0, 0, 0] },
  camera_focus: { target_mm: [0, 0, 0], radius_mm: 4 },
});

const checks: InkOverlaySummary = {
  id: "verify:report",
  title: "Clearance",
  visible: true,
  vectorCount: 0,
  polylineCount: 0,
  witnesses: [
    witness("clash-1", "info", ["root/bracket"], "bracket probe"),
    witness("clash-2", "error", ["root/bracket", "root/bolt"], "bracket ↔ bolt (−0.42 mm)"),
    witness("wall-1", "warning", ["root/arm"], "thin wall on arm"),
  ],
};

const thermal: InkOverlaySummary = {
  id: "sim:cooling:temperature",
  title: "Temperature",
  visible: true,
  scalar: { units: "°C", min: 20.2, max: 84.4, colormap: "inferno", opacity: 1 },
  vectorCount: 2,
  polylineCount: 0,
  witnesses: [witness("cooling:peak-temp", "info", [], "Peak 84.4 °C")],
};

const studies: InkStudyDescriptor[] = [
  { name: "cooling", kind: "thermal", label: "Thermal" },
  { name: "press", kind: "stress", label: "Stress" },
];

describe("findWitnessForCheck", () => {
  it("prefers the exact part, then the most severe witness", () => {
    const match = findWitnessForCheck({ name: "Clearance", status: "fail", part: "root/bracket" }, [
      checks,
    ]);
    expect(match).toEqual({ overlayId: "verify:report", witness: checks.witnesses![1] });
  });

  it("matches a related part path when nothing matches exactly", () => {
    const match = findWitnessForCheck({ name: "Wall", status: "warn", part: "arm" }, [checks]);
    expect(match?.witness.id).toBe("wall-1");
  });

  it("falls back to the subsystem, then to a label naming the part", () => {
    expect(
      findWitnessForCheck({ name: "Clash", status: "fail", subsystem: "root/bolt" }, [checks])
        ?.witness.id,
    ).toBe("clash-2");
    expect(
      findWitnessForCheck({ name: "Heat", status: "warn", part: "peak" }, [thermal])?.witness.id,
    ).toBe("cooling:peak-temp");
  });

  it("answers null without a part, or when nothing relates", () => {
    expect(findWitnessForCheck({ name: "Mass", status: "warn" }, [checks])).toBeNull();
    expect(findWitnessForCheck({ name: "x", status: "fail", part: "lid" }, [checks])).toBeNull();
    expect(findWitnessForCheck({ name: "x", status: "fail", part: "arm" }, [])).toBeNull();
  });
});

describe("switcher", () => {
  it("offers Verify once and follows its result with the same row identity", () => {
    const options = overlaySwitcherOptions([], [], undefined, true);
    expect(options.map((option) => option.choice)).toEqual([{ kind: "verify" }]);
    const loaded = overlaySwitcherOptions([checks], [], undefined, true);
    expect(loaded.map((option) => option.rowId)).toEqual(["verify"]);
  });

  it("labels overlays and studies concisely", () => {
    expect(overlayDisplayLabel(checks)).toBe("Verify");
    expect(overlayDisplayLabel(thermal)).toBe("Thermal");
    expect(overlayDisplayLabel({ ...thermal, id: "sim:press:von-mises", title: "von Mises" })).toBe(
      "Stress",
    );
    expect(overlayDisplayLabel({ ...thermal, id: "flow:duct", title: "Air speed" })).toBe("Flow");
    expect(overlayDisplayLabel({ ...thermal, id: "x", title: "Residual stock height map" })).toBe(
      "Residual stock height m…",
    );
    expect(overlayDisplayLabel(studies[1]!)).toBe("Stress");
    expect(
      overlayDisplayLabel(thermal, [{ name: "cooling", kind: "thermal", label: "Thermal · Fan" }]),
    ).toBe("Thermal · Fan");
  });

  it("lists loaded overlays, then studies not yet solved", () => {
    const options = overlaySwitcherOptions([checks, thermal], studies);
    expect(options.map((o) => [o.key, o.label])).toEqual([
      ["overlay:verify:report", "Verify"],
      ["overlay:sim:cooling:temperature", "Thermal"],
      ["study:press", "Stress"],
    ]);
    expect(options[2]?.choice).toEqual({ kind: "study", name: "press" });
    // A study's row keeps its identity once solved, so keyboard focus can follow it.
    expect(options.map((o) => o.rowId)).toEqual(["verify", "study:cooling", "study:press"]);
    expect(overlayForStudy("cooling", [checks, thermal])?.id).toBe(thermal.id);
    expect(overlayForStudy("press", [checks, thermal])).toBeNull();
    expect(verifyOverlay([thermal, checks])?.id).toBe("verify:report");
  });

  it("reads out a range or a witness count", () => {
    expect(overlayReadout(thermal)).toBe("20–84 °C");
    expect(
      overlayReadout({
        ...thermal,
        scalar: { units: "MPa", min: -0.5, max: 0.25, colormap: "coolwarm", opacity: 1 },
      }),
    ).toBe("−0.50–0.25 MPa");
    expect(overlayReadout(checks)).toBe("3 witnesses");
    expect(overlayReadout({ ...checks, witnesses: [] })).toBe("0 witnesses");
    expect(overlayReadout({ ...checks, id: "x", witnesses: [] })).toBeNull();
  });

  it("expands unsolved flow studies into Velocity and Pressure options and labels loaded flow fields", () => {
    const flowStudies: InkStudyDescriptor[] = [{ name: "feed", kind: "flow", label: "Flow" }];
    const unsolved = overlaySwitcherOptions([], flowStudies);
    expect(unsolved.map((o) => [o.key, o.label, o.choice])).toEqual([
      ["flow:feed:velocity", "Flow (Velocity)", { kind: "flow", name: "feed", field: "velocity" }],
      ["flow:feed:pressure", "Flow (Pressure)", { kind: "flow", name: "feed", field: "pressure" }],
    ]);

    const flowVel: InkOverlaySummary = {
      id: "flow:feed:velocity",
      title: "Velocity",
      visible: true,
      scalar: { units: "m/s", min: 0, max: 0.32, colormap: "viridis", opacity: 1 },
      vectorCount: 0,
      polylineCount: 24,
    };
    const flowPress: InkOverlaySummary = {
      id: "flow:feed:pressure",
      title: "Pressure",
      visible: false,
      scalar: { units: "Pa", min: 0, max: 612, colormap: "inferno", opacity: 1 },
      vectorCount: 0,
      polylineCount: 18,
    };
    const loaded = overlaySwitcherOptions([flowVel, flowPress], flowStudies);
    expect(loaded.map((o) => [o.key, o.label])).toEqual([
      ["overlay:flow:feed:velocity", "Flow (Velocity)"],
      ["overlay:flow:feed:pressure", "Flow (Pressure)"],
    ]);
    expect(loaded.map((o) => o.rowId)).toEqual(unsolved.map((o) => o.rowId));
    expect(overlayForFlowField("feed", "velocity", [flowVel, flowPress])?.id).toBe(flowVel.id);
    expect(overlayForFlowField("feed", "pressure", [flowVel, flowPress])?.id).toBe(flowPress.id);
    expect(isFlowOverlay(flowVel)).toBe(true);
    expect(isFlowOverlay(thermal)).toBe(false);
    expect(defaultFlowPresentation(flowVel)).toBe("streamlines");
    expect(defaultFlowPresentation(flowPress)).toBe("slice");
    expect(overlayReadout(flowVel)).toBe("0.00–0.32 m/s");
    expect(overlayReadout(flowPress)).toBe("0–612 Pa");

    const multiFlowStudies: InkStudyDescriptor[] = [
      { name: "straight", kind: "flow", label: "Flow · Straight" },
      { name: "ubend", kind: "flow", label: "Flow · Ubend" },
    ];
    expect(
      overlayDisplayLabel({ ...flowVel, id: "flow:straight:velocity" }, multiFlowStudies),
    ).toBe("Straight · Velocity");
    expect(overlayDisplayLabel({ ...flowPress, id: "flow:ubend:pressure" }, multiFlowStudies)).toBe(
      "Ubend · Pressure",
    );
    const longFlowStudies: InkStudyDescriptor[] = [
      {
        name: "imported.manifold.coolant-loop",
        kind: "flow",
        label: "Flow · Imported.manifold.coolant loop",
      },
      {
        name: "imported.manifold.return-loop",
        kind: "flow",
        label: "Flow · Imported.manifold.return loop",
      },
    ];
    const longVel = overlayDisplayLabel(
      { ...flowVel, id: "flow:imported.manifold.coolant-loop:velocity" },
      longFlowStudies,
    );
    const longPress = overlayDisplayLabel(
      { ...flowPress, id: "flow:imported.manifold.coolant-loop:pressure" },
      longFlowStudies,
    );
    const returnVel = overlayDisplayLabel(
      { ...flowVel, id: "flow:imported.manifold.return-loop:velocity" },
      longFlowStudies,
    );
    const returnPress = overlayDisplayLabel(
      { ...flowPress, id: "flow:imported.manifold.return-loop:pressure" },
      longFlowStudies,
    );
    expect(longVel).toMatch(/coolant loop · Velocity$/);
    expect(longPress).toMatch(/coolant loop · Pressure$/);
    expect(returnVel).toMatch(/return loop · Velocity$/);
    expect(returnPress).toMatch(/return loop · Pressure$/);
    expect(new Set([longVel, longPress, returnVel, returnPress]).size).toBe(4);
    for (const label of [longVel, longPress, returnVel, returnPress]) {
      expect(label.length).toBeLessThanOrEqual(24);
    }

    const twoManifolds: InkStudyDescriptor[] = [
      {
        name: "left.manifold.coolant-loop",
        kind: "flow",
        label: "Flow · Left.manifold.coolant loop",
      },
      {
        name: "left.manifold.return-loop",
        kind: "flow",
        label: "Flow · Left.manifold.return loop",
      },
      {
        name: "right.manifold.coolant-loop",
        kind: "flow",
        label: "Flow · Right.manifold.coolant loop",
      },
      {
        name: "right.manifold.return-loop",
        kind: "flow",
        label: "Flow · Right.manifold.return loop",
      },
    ];
    const unsolvedLabels = overlaySwitcherOptions([], twoManifolds).map((option) => option.label);
    expect(unsolvedLabels).toHaveLength(8);
    expect(new Set(unsolvedLabels).size).toBe(8);
    for (const label of unsolvedLabels) {
      expect(label.length).toBeLessThanOrEqual(24);
    }
    const solvedLabels = twoManifolds.flatMap((study) => [
      overlayDisplayLabel({ ...flowVel, id: `flow:${study.name}:velocity` }, twoManifolds),
      overlayDisplayLabel({ ...flowPress, id: `flow:${study.name}:pressure` }, twoManifolds),
    ]);
    expect(new Set(solvedLabels).size).toBe(8);
    expect(solvedLabels).toEqual(unsolvedLabels);

    const orderSensitive: InkStudyDescriptor[] = [
      { name: "unit.primary.cw1-return", kind: "flow", label: "Flow · Unit.primary.cw1 return" },
      { name: "unit.primary.cw2-return", kind: "flow", label: "Flow · Unit.primary.cw2 return" },
      { name: "unit.cw1-return", kind: "flow", label: "Flow · Unit.cw1 return" },
    ];
    for (const ordered of [orderSensitive, [...orderSensitive].reverse()]) {
      const labels = overlaySwitcherOptions([], ordered).map((option) => option.label);
      expect(labels).toHaveLength(6);
      expect(new Set(labels).size).toBe(6);
      for (const label of labels) expect(label.length).toBeLessThanOrEqual(24);
    }
  });

  it("computes clean midplane slices through the fluid volume's thinnest axis", () => {
    // Horizontal manifold (thin in Z): Z midplane facing +Z camera
    expect(
      computeAutoSlicePlane({
        origin_mm: [-2, 0, -2.5],
        step_mm: [0.4, 0.4, 0.4],
        dims: [110, 50, 12.5],
        values: [],
      }),
    ).toEqual({ origin: [20, 10, 0], normal: [0, 0, -1] });
    // Vertical pipe (tall in Z, thin in Y): Y midplane facing -Y camera
    expect(
      computeAutoSlicePlane({
        origin_mm: [-10, -2, -20],
        step_mm: [1, 1, 1],
        dims: [20, 4, 40],
        values: [],
      }),
    ).toEqual({ origin: [0, 0, 0], normal: [0, 1, 0] });
    expect(computeAutoSlicePlane(null)).toBeNull();
  });
});

describe("selection", () => {
  it("shows only the chosen overlay regardless of engine visibility", () => {
    const hidden = { ...thermal, visible: false };
    expect(activeOverlayIds([checks, hidden], null)).toEqual([]);
    expect(activeOverlayIds([checks, hidden], hidden.id)).toEqual([hidden.id]);
    expect(activeOverlayIds([checks], null)).toEqual([]);
    expect(activeOverlayIds([checks], "gone")).toEqual([]);
  });
});

describe("overlaySignature", () => {
  it("is stable for the same summary and changes with its payload", () => {
    expect(overlaySignature(thermal)).toBe(overlaySignature({ ...thermal }));
    expect(overlaySignature(thermal)).not.toBe(
      overlaySignature({ ...thermal, scalar: { ...thermal.scalar!, max: 90 } }),
    );
    expect(overlaySignature(checks)).not.toBe(
      overlaySignature({ ...checks, witnesses: checks.witnesses!.slice(1) }),
    );
    expect(overlaySignature(checks)).not.toBe(overlaySignature({ ...checks, vectorCount: 1 }));
  });
});

describe("parseInkvAsync", () => {
  it("preserves scalar.fluid on .inkv v1 binary overlays", async () => {
    const header = {
      id: "flow:feed:velocity",
      title: "Velocity",
      visible: true,
      scalar: {
        units: "m/s",
        min: 0,
        max: 0.32,
        center: null,
        colormap: "viridis",
        opacity: 1,
        volume: {
          origin_mm: [-10, -2, -2],
          step_mm: [0.5, 0.5, 0.5],
          dims: [1, 1, 1],
          float_offset: 0,
          float_len: 1,
        },
        part_values: {},
        part_filter: [],
        fluid: true,
      },
      vectors: [],
      polylines: [],
      witnesses: [],
    };
    const jsonGz = NodeZlib.gzipSync(Buffer.from(JSON.stringify(header)));
    const binGz = NodeZlib.gzipSync(Buffer.from(new Float32Array([0.25]).buffer));
    const binStart = (16 + jsonGz.byteLength + 15) & ~15;
    const out = new Uint8Array(binStart + binGz.byteLength);
    out.set([0x49, 0x4e, 0x4b, 0x56], 0);
    const dv = new DataView(out.buffer);
    dv.setUint32(4, 1, true);
    dv.setUint32(8, jsonGz.byteLength, true);
    dv.setUint32(12, binGz.byteLength, true);
    out.set(jsonGz, 16);
    out.set(binGz, binStart);

    const decoded = await parseInkvAsync(out.buffer);
    expect(decoded.id).toBe("flow:feed:velocity");
    expect(decoded.scalar?.fluid).toBe(true);
    expect(decoded.scalar?.units).toBe("m/s");
    expect(decoded.scalar?.volume?.values[0]).toBeCloseTo(0.25);
  });
});

describe("prepareFluidOverlayForMode", () => {
  const pressureOverlay = {
    id: "flow:feed:pressure",
    title: "Pressure",
    visible: true,
    scalar: {
      units: "Pa",
      min: 0,
      max: 600,
      colormap: "inferno" as const,
      opacity: 1,
      fluid: true,
      volume: {
        origin_mm: [0, 0, 0] as [number, number, number],
        step_mm: [10, 10, 10] as [number, number, number],
        dims: [2, 1, 1] as [number, number, number],
        values: new Float32Array([600, 0]),
      },
    },
    polylines: [
      {
        points_mm: [[5, 5, 5] as [number, number, number], [15, 5, 5] as [number, number, number]],
        values: [],
        color: [0.16, 0.19, 0.24] as [number, number, number],
        radius_mm: 0.08,
        directed: true,
      },
    ],
    witnesses: [],
  };

  it("strips 3D polylines in slice mode so cut planes stay artifact-free", () => {
    const sliced = prepareFluidOverlayForMode(pressureOverlay, "slice");
    expect(sliced.polylines).toEqual([]);
  });

  it("samples scalar volume onto monochrome pressure streamlines in streamlines mode", () => {
    const streamlined = prepareFluidOverlayForMode(pressureOverlay, "streamlines");
    expect(streamlined.polylines?.[0]?.colormap).toBe("inferno");
    expect(streamlined.polylines?.[0]?.values?.[0]).toBeCloseTo(600);
    expect(streamlined.polylines?.[0]?.values?.[1]).toBeCloseTo(0);
  });
});
