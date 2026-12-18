import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  advanceSpinningJoints,
  computeJointPartOverrides,
  defaultValueProgress,
  driveReadoutMinCh,
  driveSpeedTicks,
  formatJointSpeed,
  formatJointValue,
  hasAnyActiveJointOverride,
  isJointModified,
  jointDetents,
  jointProgress,
  jointReadoutMinCh,
  jointSliderStep,
  jointSpeedStep,
  mergePartOverrides,
  parseJointsResponse,
  rangeFill,
  snapJointDragValue,
  viewportSupportsTransformOverrides,
} from "./inkJoints.logic";
import type { PartOverride } from "../vendor/ink-viewport.js";
import type { InkJointDescriptor } from "./types";
import { selectManualJointsActive, useInkViewerStore } from "./viewerStore";

function joint(overrides: Partial<InkJointDescriptor> & Pick<InkJointDescriptor, "id">) {
  return {
    name: overrides.id,
    label: overrides.id,
    subsystem: null,
    kind: "turn",
    axis: "z",
    worldOrigin: [0, 0, 0],
    worldAxis: [0, 0, 1],
    controlKind: "bounded",
    defaultValue: 0,
    limits: [0, 180],
    speedLimits: null,
    defaultSpeed: 0,
    readsT: false,
    affectedParts: [],
    parentJointId: null,
    ...overrides,
  } satisfies InkJointDescriptor;
}

/** Applies a row-major 3x4 transform to a point. */
function apply(m: ArrayLike<number> | undefined, [x, y, z]: readonly [number, number, number]) {
  if (!m) throw new Error("no transform");
  return [0, 1, 2].map(
    (row) => m[row * 4]! * x + m[row * 4 + 1]! * y + m[row * 4 + 2]! * z + m[row * 4 + 3]!,
  );
}

/** Where the viewport puts a point under `pose`: `transform` first, then `offset` on top (nav.ts). */
function placed(pose: PartOverride | undefined, point: readonly [number, number, number]) {
  const moved = pose?.transform ? apply(pose.transform, point) : [...point];
  const offset = pose?.offset ?? [0, 0, 0];
  return moved.map((value, index) => value + offset[index]!);
}

function expectPoint(actual: readonly number[], expected: readonly number[]) {
  expected.forEach((value, index) => expect(actual[index]).toBeCloseTo(value, 9));
}

const LIFT = joint({
  id: "lift",
  kind: "slide",
  worldAxis: [0, 0, 2],
  limits: [0, 500],
  affectedParts: ["carriage"],
});
const WRIST = joint({
  id: "wrist",
  worldOrigin: [10, 0, 0],
  affectedParts: ["carriage/wrist", "carriage"],
  parentJointId: "lift",
});

describe("computeJointPartOverrides", () => {
  it("is empty while every joint sits at its default", () => {
    expect(computeJointPartOverrides([LIFT, WRIST], {}).size).toBe(0);
    expect(computeJointPartOverrides([LIFT, WRIST], { lift: 0, wrist: 0 }).size).toBe(0);
  });

  it("moves a slide exactly once along its unit axis, by transform alone", () => {
    const pose = computeJointPartOverrides([LIFT], { lift: 125 }).get("carriage");
    // The viewport adds `offset` after `transform`: both together would move the slide twice.
    expect(pose?.offset).toBeUndefined();
    expectPoint(apply(pose?.transform, [1, 2, 3]), [1, 2, 128]);
    expectPoint(placed(pose, [1, 2, 3]), [1, 2, 128]);
  });

  it("falls back to a slide offset for a viewport without transform support", () => {
    const pose = computeJointPartOverrides([LIFT], { lift: 125 }, false).get("carriage");
    expect(pose).toEqual({ offset: [0, 0, 125] });
    expectPoint(placed(pose, [1, 2, 3]), [1, 2, 128]);
  });

  it("turns about the pivot and sends no translation-only offset", () => {
    for (const live of [true, false]) {
      const pose = computeJointPartOverrides([WRIST], { wrist: 90 }, live).get("carriage/wrist");
      expect(pose?.offset).toBeUndefined();
      expectPoint(placed(pose, [10, 0, 0]), [10, 0, 0]);
      expectPoint(placed(pose, [20, 0, 0]), [10, 10, 0]);
    }
  });

  it("composes a child joint inside its parent's motion, parents listed first", () => {
    const poses = computeJointPartOverrides([WRIST, LIFT], { lift: 50, wrist: 90 });
    // `carriage` is listed by both joints, so it follows the deeper one: lift then wrist.
    expect([...poses.keys()]).toEqual(["carriage/wrist", "carriage"]);
    expect(poses.get("carriage/wrist")?.offset).toBeUndefined();
    expectPoint(placed(poses.get("carriage/wrist"), [20, 0, 0]), [10, 10, 50]);
  });

  it("sends a pure-translation chain as one transform, or one offset without support", () => {
    const live = computeJointPartOverrides([WRIST, LIFT], { lift: 50 }).get("carriage/wrist");
    expect(live?.offset).toBeUndefined();
    expectPoint(placed(live, [0, 0, 0]), [0, 0, 50]);
    const legacy = computeJointPartOverrides([WRIST, LIFT], { lift: 50 }, false);
    expect(legacy.get("carriage/wrist")).toEqual({ offset: [0, 0, 50] });
  });

  it("survives a parent cycle", () => {
    const a = joint({ id: "a", parentJointId: "b", affectedParts: ["a"] });
    const b = joint({ id: "b", parentJointId: "a", affectedParts: ["b"] });
    expect(computeJointPartOverrides([a, b], { a: 10 }).size).toBe(2);
  });
});

describe("mergePartOverrides", () => {
  it("applies color only to matching indices and preserves their flow and joint layers", () => {
    const joints = computeJointPartOverrides([LIFT], { lift: 10 });
    const flow = { "*": { ghost: true } };
    const color = [0, 0.5, 1];
    const paths = ["carriage", "carriage/wrist", "other/carriage", "carriage"];
    const base = mergePartOverrides(flow, joints);
    const merged = mergePartOverrides(
      flow,
      joints,
      { partColors: { carriage: color, other: color } },
      paths,
    );
    expect([...(merged?.keys() ?? [])]).toEqual(["*", "carriage", 0, 3]);
    for (const index of [0, 3]) {
      expect(merged?.get(index)).toEqual({ ...base?.get("carriage"), color });
      expectPoint(placed(merged?.get(index), [1, 2, 3]), [1, 2, 13]);
    }
    expect(mergePartOverrides(flow, joints, {}, paths)).toEqual(base);
  });

  it("fades only resolved complements without removing existing colors, flow or transforms", () => {
    const joints = computeJointPartOverrides([LIFT], { lift: 10 });
    const paths = ["carriage", "frame", "frame-spare"];
    const color = [1, 0, 0.5];
    const state = {
      ghosting: true,
      keepParts: ["frame"],
      partColors: { carriage: color, frame: color },
    };
    const merged = mergePartOverrides(null, joints, state, paths);
    expect(merged?.get(0)).toEqual({ ...joints.get("carriage"), ghost: true, color });
    expect(merged?.get(1)).toEqual({ color });
    expect(merged?.get(2)).toEqual({ ghost: true });
    const flow = { "*": { ghost: true } };
    expect(mergePartOverrides(flow, joints, state, paths)?.get(1)).toEqual({ color, ghost: true });
    const base = mergePartOverrides(null, joints, { partColors: state.partColors }, paths);
    for (const keepParts of [[], ["missing"], ["car"]]) {
      expect(mergePartOverrides(null, joints, { ...state, keepParts }, paths)).toEqual(base);
    }
    expect(mergePartOverrides(null, joints, { ...state, ghosting: false }, paths)).toEqual(base);
  });

  it("keeps flow ghosting on joint-posed parts and drops to null when empty", () => {
    const joints = computeJointPartOverrides([LIFT], { lift: 10 });
    const merged = mergePartOverrides({ "*": { ghost: true } }, joints);
    expect([...(merged?.keys() ?? [])]).toEqual(["*", "carriage"]);
    const carriage = merged?.get("carriage");
    expect(carriage).toMatchObject({ ghost: true });
    expect(carriage?.offset).toBeUndefined();
    expectPoint(placed(carriage, [0, 0, 0]), [0, 0, 10]);
    expect(mergePartOverrides(null, new Map())).toBeNull();
  });
});

describe("drives and readouts", () => {
  const flywheel = joint({
    id: "flywheel",
    controlKind: "continuous",
    limits: null,
    speedLimits: [0, 36_000],
    defaultSpeed: 18_000,
  });

  it("spins only running drives, wrapping turns into one revolution", () => {
    const hood = joint({ id: "hood" });
    const values = { flywheel: 350, hood: 30 };
    const next = advanceSpinningJoints([flywheel, hood], values, { flywheel: true }, {}, 0.01);
    expect(next.flywheel).toBeCloseTo(170, 9);
    expect(next.hood).toBe(30);
    expect(advanceSpinningJoints([flywheel], values, {}, {}, 0.01)).toBe(values);
  });

  it("formats positions at the slider's precision and fast drives in RPM", () => {
    expect(formatJointValue(joint({ id: "hood" }), 42.4)).toBe("42°");
    expect(formatJointValue(joint({ id: "flap", limits: [0, 30] }), 12.46)).toBe("12.5°");
    expect(formatJointValue(joint({ id: "flap", limits: [0, 30] }), -0.01)).toBe("0.0°");
    expect(formatJointValue(LIFT, 125)).toBe("125 mm");
    expect(jointSliderStep(joint({ id: "tiny", limits: [0, 5] }))).toBe(0.01);
    expect(formatJointSpeed(flywheel, 18_000)).toBe("3,000 RPM");
    expect(formatJointSpeed(joint({ id: "turret", speedLimits: [0, 270] }), 180)).toBe("180 °/s");
    expect(formatJointSpeed(LIFT, 120)).toBe("120 mm/s");
  });

  it("steps drive speeds in units the readout shows, so every arrow press moves it", () => {
    expect(jointSpeedStep(flywheel)).toBe(6);
    expect(formatJointSpeed(flywheel, 18_000 + jointSpeedStep(flywheel))).toBe("3,001 RPM");
    const slow = joint({ id: "slow", controlKind: "continuous", speedLimits: [0, 20] });
    expect(formatJointSpeed(slow, 15 + jointSpeedStep(slow))).toBe("15.1 °/s");
  });

  it("never prints -0 and writes negatives with a true minus sign", () => {
    const flap = joint({ id: "flap", limits: [-30, 30] });
    expect(formatJointValue(flap, -0.04)).toBe("0.0°");
    expect(formatJointValue(flap, -12.5)).toBe("\u221212.5°");
    const reversible = joint({ id: "roller", controlKind: "continuous", speedLimits: [-90, 90] });
    expect(formatJointSpeed(reversible, -0.04)).toBe("0 °/s");
    expect(formatJointSpeed(reversible, -45)).toBe("\u221245 °/s");
    expect(formatJointSpeed(flywheel, -18_000)).toBe("\u22123,000 RPM");
  });

  it("sizes readouts for the widest value the slider can reach", () => {
    // `−50.0°` (6) outruns `5.0°` (4); a 0..20 °/s drive steps by 0.1, so `19.5 °/s` outruns `20 °/s`.
    expect(jointReadoutMinCh(joint({ id: "flap", limits: [-50, 5] }))).toBe(6);
    expect(driveReadoutMinCh(joint({ id: "slow", speedLimits: [0, 20] }))).toBe(8);
    expect(driveReadoutMinCh(flywheel)).toBe("6,000 RPM".length);
  });

  it("places the fill and the home tick along the track", () => {
    expect(jointProgress(45, 0, 180)).toBe(0.25);
    expect(jointProgress(400, 0, 180)).toBe(1);
    expect(jointProgress(1, 5, 5)).toBe(0);
    expect(defaultValueProgress(joint({ id: "hood", defaultValue: 90 }))).toBe(0.5);
    expect(defaultValueProgress(flywheel)).toBeNull();
  });

  it("sorts reversed limits and hides a home tick that sits at either end", () => {
    expect(defaultValueProgress(joint({ id: "flip", limits: [180, 0], defaultValue: 45 }))).toBe(
      0.25,
    );
    expect(defaultValueProgress(joint({ id: "hood", defaultValue: 0 }))).toBeNull();
    expect(defaultValueProgress(joint({ id: "hood", defaultValue: 180 }))).toBeNull();
    expect(defaultValueProgress(joint({ id: "hood", defaultValue: 179.5 }))).toBeNull();
  });

  it("ticks a drive's zero and default speed, and fills a two-way track outward from zero", () => {
    const roller = joint({
      id: "roller",
      controlKind: "continuous",
      speedLimits: [-100, 100],
      defaultSpeed: 50,
    });
    expect(driveSpeedTicks(roller)).toEqual([0.5, 0.75]);
    expect(driveSpeedTicks(flywheel)).toEqual([0.5]);
    expect(driveSpeedTicks({ ...flywheel, defaultSpeed: 36_000 })).toEqual([]);
    expect(rangeFill(-50, -100, 100)).toEqual({ start: 0.25, end: 0.5 });
    expect(rangeFill(50, -100, 100)).toEqual({ start: 0.5, end: 0.75 });
    expect(rangeFill(50, 0, 100)).toEqual({ start: 0, end: 0.5 });
  });

  it("snaps a drag onto home or zero within 1.5% of the track", () => {
    const detents = jointDetents(20, -100, 100);
    expect(detents).toEqual([20, 0]);
    expect(snapJointDragValue(22.9, -100, 100, detents)).toBe(20);
    expect(snapJointDragValue(-2.5, -100, 100, detents)).toBe(0);
    expect(snapJointDragValue(3.1, -100, 100, detents)).toBe(3.1);
    expect(snapJointDragValue(5, 0, 0, [0])).toBe(5);
    expect(jointDetents(0, 0, 180)).toEqual([0]);
  });

  it("counts a drive dialed off its default speed as modified", () => {
    expect(isJointModified(flywheel, 0, false)).toBe(false);
    expect(isJointModified(flywheel, 0, false, 18_000)).toBe(false);
    expect(isJointModified(flywheel, 0, false, 9_000)).toBe(true);
    expect(isJointModified(joint({ id: "hood" }), 0, false, 9_000)).toBe(false);
  });

  it("knows a joint is overridden while moved or spinning", () => {
    expect(hasAnyActiveJointOverride([flywheel], {}, {})).toBe(false);
    expect(hasAnyActiveJointOverride([flywheel], {}, { flywheel: true })).toBe(true);
    expect(hasAnyActiveJointOverride([LIFT], { lift: 1 }, {})).toBe(true);
    expect(viewportSupportsTransformOverrides({ supportsTransformOverrides: true })).toBe(true);
    expect(viewportSupportsTransformOverrides({})).toBe(false);
    expect(viewportSupportsTransformOverrides({ supportsTransformOverrides: "yes" })).toBe(false);
    expect(viewportSupportsTransformOverrides(null)).toBe(false);
  });
});

describe("parseJointsResponse", () => {
  it("keeps drivable joints and drops malformed ones", () => {
    const parsed = parseJointsResponse({
      ok: true,
      joints: [
        { ...LIFT, label: "" },
        { id: "broken", kind: "turn", worldOrigin: [0, 0], worldAxis: [0, 0, 1] },
        { ...WRIST, limits: null },
      ],
    });
    expect(parsed.map((entry) => entry.id)).toEqual(["lift"]);
    expect(parsed[0]?.label).toBe("lift");
    expect(parseJointsResponse({ ok: false, joints: [LIFT] })).toEqual([]);
    expect(parseJointsResponse(null)).toEqual([]);
  });
});

describe("demo routine handoff", () => {
  const flywheel = joint({
    id: "flywheel",
    controlKind: "continuous",
    limits: null,
    speedLimits: [0, 3600],
    defaultSpeed: 720,
  });

  beforeEach(() => {
    const store = useInkViewerStore.getState();
    store.setJointsForScene(null, []);
    store.setMotionScene("scene", [0, 2], 0);
    store.setJointsForScene("model", [LIFT, flywheel]);
  });

  it("pauses the routine when a joint moves, and takes the pose back when it plays", () => {
    const store = useInkViewerStore.getState();
    store.toggleMotionPlaying();
    store.setJointValue("lift", 900);
    let state = useInkViewerStore.getState();
    expect(state.motion.playing).toBe(false);
    expect(state.jointValues.lift).toBe(500);
    expect(selectManualJointsActive(state)).toBe(true);

    store.toggleJointSpin("flywheel");
    store.setJointSpeed("flywheel", 1800);
    store.toggleMotionPlaying();
    state = useInkViewerStore.getState();
    expect(state.motion.playing).toBe(true);
    expect(selectManualJointsActive(state)).toBe(false);
    expect(state.jointSpeeds.flywheel).toBe(1800);
  });

  it("hands back on a scrub too, and keeps a re-fetched scene's pose", () => {
    const store = useInkViewerStore.getState();
    store.setJointValue("lift", 100);
    store.setJointsForScene("model", [{ ...LIFT, limits: [0, 50] }]);
    expect(useInkViewerStore.getState().jointValues.lift).toBe(50);
    store.beginMotionScrub();
    expect(selectManualJointsActive(useInkViewerStore.getState())).toBe(false);
    store.setJointValue("lift", 20);
    store.setJointsForScene("other-model", [LIFT]);
    expect(useInkViewerStore.getState().jointValues).toEqual({});
  });

  it("forgets a dialed speed on reset, and closes the drawer for a new model", () => {
    const store = useInkViewerStore.getState();
    store.setJointSpeed("flywheel", 1800);
    store.setJointValue("lift", 100);
    store.resetJoint("flywheel");
    expect(useInkViewerStore.getState().jointSpeeds).toEqual({});
    expect(useInkViewerStore.getState().jointValues).toEqual({ lift: 100 });

    store.setJointSpeed("flywheel", 1800);
    store.resetAllJoints();
    expect(useInkViewerStore.getState().jointSpeeds).toEqual({});

    store.setControlsOpen(true);
    store.setJointsForScene("model", [LIFT, flywheel]);
    expect(useInkViewerStore.getState().controlsOpen).toBe(true);
    store.setJointsForScene("other-model", [LIFT]);
    expect(useInkViewerStore.getState().controlsOpen).toBe(false);
  });
});
