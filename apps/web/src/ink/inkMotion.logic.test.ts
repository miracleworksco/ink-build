import { describe, expect, it } from "vite-plus/test";

import {
  clampMotionTime,
  formatMotionReadout,
  isEditableKeyTarget,
  motionKeyStep,
  motionProgress,
  motionSpan,
  motionStep,
  sameMotionSpan,
  stepMotion,
  type InkMotionPlayhead,
  type InkMotionSpan,
} from "./inkMotion.logic";

const PROJECT = "/home/me/robot";
const scene = (timeSpan: unknown, extra: Record<string, unknown> = {}) =>
  ({
    project: PROJECT,
    fileAbs: `${PROJECT}/arm.ink`,
    file: "arm.ink",
    bundleRevision: 3,
    timeSpan,
    ...extra,
  }) as Parameters<typeof motionSpan>[0];

describe("motion detection", () => {
  it("treats a zero-length span as a static model", () => {
    expect(motionSpan(scene([0, 0]), PROJECT)).toBeNull();
    expect(motionSpan(scene([1, 1 + 1e-7]), PROJECT)).toBeNull();
  });

  it("finds an active span", () => {
    expect(motionSpan(scene([0, 1.5]), PROJECT)).toEqual([0, 1.5]);
  });

  it("rejects missing, malformed and non-finite spans", () => {
    expect(motionSpan(scene(undefined), PROJECT)).toBeNull();
    expect(motionSpan(scene(null), PROJECT)).toBeNull();
    expect(motionSpan(scene([0]), PROJECT)).toBeNull();
    expect(motionSpan(scene([0, Number.POSITIVE_INFINITY]), PROJECT)).toBeNull();
    expect(motionSpan(scene([Number.NaN, 1]), PROJECT)).toBeNull();
    expect(motionSpan(scene([2, 1]), PROJECT)).toBeNull();
    expect(motionSpan(scene(["0", "1"]), PROJECT)).toBeNull();
  });

  it("needs a built scene from the active project", () => {
    expect(motionSpan(null, PROJECT)).toBeNull();
    expect(motionSpan(scene([0, 1.5], { bundleRevision: 0 }), PROJECT)).toBeNull();
    expect(motionSpan(scene([0, 1.5], { file: null, fileAbs: null }), PROJECT)).toBeNull();
    expect(motionSpan(scene([0, 1.5]), "/home/me/other")).toBeNull();
  });

  it("compares spans by value", () => {
    expect(sameMotionSpan([0, 1.5], [0, 1.5])).toBe(true);
    expect(sameMotionSpan([0, 1.5], [0, 2])).toBe(false);
    expect(sameMotionSpan(null, null)).toBe(true);
    expect(sameMotionSpan(null, [0, 1])).toBe(false);
  });
});

describe("stepMotion", () => {
  const span: InkMotionSpan = [0, 1.5];
  const at = (t: number, direction: 1 | -1 = 1): InkMotionPlayhead => ({ t, direction });

  it("advances and wraps t1 -> t0 in loop mode", () => {
    expect(stepMotion(at(0.5), 0.25, span, "loop").t).toBeCloseTo(0.75);
    expect(stepMotion(at(1.4), 0.2, span, "loop").t).toBeCloseTo(0.1);
    expect(stepMotion(at(1.5), 0, span, "loop").t).toBe(0);
    expect(stepMotion(at(0.5), 3.25, span, "loop").t).toBeCloseTo(0.75);
  });

  it("bounces t0 -> t1 -> t0 in ping-pong mode", () => {
    const turned = stepMotion(at(1.4), 0.2, span, "pingpong");
    expect(turned.t).toBeCloseTo(1.4);
    expect(turned.direction).toBe(-1);
    const back = stepMotion(turned, 0.5, span, "pingpong");
    expect(back.t).toBeCloseTo(0.9);
    expect(back.direction).toBe(-1);
    const forward = stepMotion(at(0.1, -1), 0.3, span, "pingpong");
    expect(forward.t).toBeCloseTo(0.2);
    expect(forward.direction).toBe(1);
    expect(stepMotion(at(1.5, 1), 0.5, span, "pingpong")).toEqual({ t: 1, direction: -1 });
  });

  it("works on spans that do not start at zero", () => {
    expect(stepMotion(at(2.9), 0.2, [2, 3], "loop").t).toBeCloseTo(2.1);
    expect(stepMotion(at(2.9), 0.2, [2, 3], "pingpong").t).toBeCloseTo(2.9);
  });

  it("ignores bad frame deltas and clamps stray playheads", () => {
    expect(stepMotion(at(0.5), Number.NaN, span, "loop").t).toBe(0.5);
    expect(stepMotion(at(0.5), -1, span, "pingpong").t).toBe(0.5);
    expect(stepMotion(at(-4), 0.1, span, "loop").t).toBeCloseTo(0.1);
  });
});

describe("scrubber helpers", () => {
  it("clamps to the span", () => {
    expect(clampMotionTime(-1, [0, 1.5])).toBe(0);
    expect(clampMotionTime(9, [0, 1.5])).toBe(1.5);
    expect(clampMotionTime(0.7, [0, 1.5])).toBe(0.7);
    expect(clampMotionTime(Number.NaN, [0.2, 1.5])).toBe(0.2);
  });

  it("reports progress and a fine step", () => {
    expect(motionProgress(0.75, [0, 1.5])).toBeCloseTo(0.5);
    expect(motionProgress(5, [0, 1.5])).toBe(1);
    expect(motionStep([0, 1.5])).toBeCloseTo(0.0015);
  });

  it("steps 1% per arrow and 10% with Shift or Page keys, leaving Home and End to the range", () => {
    const span: InkMotionSpan = [1, 5];
    expect(motionKeyStep("ArrowRight", false, span)).toBeCloseTo(0.04);
    expect(motionKeyStep("ArrowUp", false, span)).toBeCloseTo(0.04);
    expect(motionKeyStep("ArrowLeft", false, span)).toBeCloseTo(-0.04);
    expect(motionKeyStep("ArrowDown", true, span)).toBeCloseTo(-0.4);
    expect(motionKeyStep("PageUp", false, span)).toBeCloseTo(0.4);
    expect(motionKeyStep("PageDown", false, span)).toBeCloseTo(-0.4);
    expect(motionKeyStep("Home", false, span)).toBeNull();
    expect(motionKeyStep("a", false, span)).toBeNull();
  });
});

describe("formatMotionReadout", () => {
  it("formats elapsed over total with fixed decimals", () => {
    expect(formatMotionReadout(0.42, [0, 1.5])).toBe("0.42 / 1.50 s");
    expect(formatMotionReadout(2.5, [2, 3])).toBe("0.50 / 1.00 s");
  });

  it("keeps a constant width while playing", () => {
    const span: InkMotionSpan = [0, 12];
    const widths = [0, 0.5, 9.99, 10, 12].map((t) => formatMotionReadout(t, span).length);
    expect(new Set(widths).size).toBe(1);
    expect(formatMotionReadout(1, span)).toBe(" 1.00 / 12.00 s");
  });

  it("drops to one decimal for long spans", () => {
    expect(formatMotionReadout(50, [0, 120])).toBe(" 50.0 / 120.0 s");
  });
});

describe("isEditableKeyTarget", () => {
  it("is false for non-elements", () => {
    expect(isEditableKeyTarget(null)).toBe(false);
  });
});
