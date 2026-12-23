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
  parseJointsResponse,
  rangeFill,
  snapJointDragValue,
  viewportSupportsTransformOverrides,
} from "./inkJoints.logic";
import type { PartOverride } from "../vendor/ink-viewport.js";
import { composePartOverrides, type AgentHighlight } from "./partOverrides";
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

  it("moves Limestone intake deploy (arm + nonlinear pin-in-slot hopper + gears) in exact lockstep and composes nested rollers", () => {
    const HOPPER_EXPR =
      "(let ((a (deg->rad (* -1 (- deploy 130))))) (+ 124.838713 (* 146.64208 (- (* 0.240079 (sin a)) (cos a))) (* 90.817561 (+ (* 0.240079 (cos a)) (sin a)))))";
    const deploy = joint({
      id: "intake#deploy",
      label: "Deploy",
      subsystem: "Intake",
      defaultValue: 130,
      limits: [-12, 142],
      affectedParts: ["arm", "hopper", "line140", "line143", "line156", "motor2", "roller"],
      coupledJoints: [
        {
          id: "j-arm",
          kind: "turn",
          worldOrigin: [100, 0, 0],
          worldAxis: [0, 0, 1],
          defaultValue: 0,
          driveExpr: "(* -1 (- deploy 130))",
          paramControlIds: { deploy: "intake#deploy" },
          affectedParts: ["arm", "roller"],
          parentJointId: null,
        },
        {
          id: "j-hopper",
          kind: "slide",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 1, 0],
          defaultValue: 0,
          driveExpr: HOPPER_EXPR,
          paramControlIds: { deploy: "intake#deploy" },
          affectedParts: ["hopper"],
          parentJointId: null,
        },
        {
          id: "j-line-140",
          kind: "turn",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 0, 1],
          defaultValue: 0,
          driveExpr: "(/ (* 5 (* -1 (- deploy 130))) 3)",
          paramControlIds: { deploy: "intake#deploy" },
          affectedParts: ["line140"],
          parentJointId: null,
        },
        {
          id: "j-line-143",
          kind: "turn",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 0, 1],
          defaultValue: 0,
          driveExpr: "(/ (* -170 (* -1 (- deploy 130))) 27)",
          paramControlIds: { deploy: "intake#deploy" },
          affectedParts: ["line143"],
          parentJointId: null,
        },
        {
          id: "j-line-156",
          kind: "turn",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 0, 1],
          defaultValue: 0,
          driveExpr: "(/ (* 2635 (* -1 (- deploy 130))) 54)",
          paramControlIds: { deploy: "intake#deploy" },
          affectedParts: ["line156"],
          parentJointId: null,
        },
        {
          id: "motor-2/rotor",
          kind: "turn",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 0, 1],
          defaultValue: 0,
          driveExpr: "(/ (* 2635 (* -1 (- deploy 130))) 54)",
          paramControlIds: { deploy: "intake#deploy" },
          affectedParts: ["motor2"],
          parentJointId: null,
        },
      ],
    });
    const rollers = joint({
      id: "intake#rollers",
      label: "Rollers",
      subsystem: "Intake",
      controlKind: "continuous",
      defaultValue: 0,
      limits: null,
      speedLimits: [-36000, 36000],
      defaultSpeed: 360,
      affectedParts: ["roller"],
      coupledJoints: [
        {
          id: "j-line-137",
          kind: "turn",
          worldOrigin: [110, 0, 0],
          worldAxis: [0, 0, 1],
          defaultValue: 0,
          driveExpr: "(/ (* 8 rollers) 15)",
          paramControlIds: { rollers: "intake#rollers" },
          affectedParts: ["roller"],
          parentJointId: "j-arm",
        },
      ],
    });

    // Exact default pose yields zero overrides.
    expect(computeJointPartOverrides([deploy, rollers], {}).size).toBe(0);
    expect(
      computeJointPartOverrides([deploy, rollers], { "intake#deploy": 130, "intake#rollers": 0 })
        .size,
    ).toBe(0);

    // Full sweep: verify every coupled part (especially nonlinear hopper) moves in lockstep < 1e-6.
    const hopperAt = (d: number) => {
      const aRad = (-1 * (d - 130) * Math.PI) / 180;
      return (
        124.838713 +
        146.64208 * (0.240079 * Math.sin(aRad) - Math.cos(aRad)) +
        90.817561 * (0.240079 * Math.cos(aRad) + Math.sin(aRad))
      );
    };
    const hopperHome = hopperAt(130);
    for (const d of [-12, 0, 65, 142]) {
      const overrides = computeJointPartOverrides([deploy, rollers], { "intake#deploy": d });
      const aDeg = -1 * (d - 130);
      const aRad = (aDeg * Math.PI) / 180;
      const expectedHopperDelta = hopperAt(d) - hopperHome;
      expectPoint(placed(overrides.get("hopper"), [0, 0, 0]), [0, expectedHopperDelta, 0]);
      expectPoint(placed(overrides.get("arm"), [110, 0, 0]), [
        100 + 10 * Math.cos(aRad),
        10 * Math.sin(aRad),
        0,
      ]);
      const r140 = (((5 * aDeg) / 3) * Math.PI) / 180;
      expectPoint(placed(overrides.get("line140"), [1, 0, 0]), [Math.cos(r140), Math.sin(r140), 0]);
      const r156 = (((2635 * aDeg) / 54) * Math.PI) / 180;
      expectPoint(placed(overrides.get("motor2"), [1, 0, 0]), [Math.cos(r156), Math.sin(r156), 0]);
    }

    // Composing deploy (arm +90° at deploy=40) AND rollers (+168.75° -> j-line-137 +90°):
    // point [111, 0, 0] rotates +90° around roller pivot [110, 0, 0] -> [110, 1, 0],
    // then +90° around arm pivot [100, 0, 0] -> [99, 10, 0].
    const composed = computeJointPartOverrides([deploy, rollers], {
      "intake#deploy": 40,
      "intake#rollers": 168.75,
    });
    expectPoint(placed(composed.get("roller"), [111, 0, 0]), [99, 10, 0]);
  });

  it("evaluates multi-parameter coupled joints (e.g. swerve heading + roll) once with both inputs", () => {
    const sharedX60 = {
      id: "x60/rotor",
      kind: "turn" as const,
      worldOrigin: [0, 0, 0] as const,
      worldAxis: [0, 0, 1] as const,
      defaultValue: 0,
      driveExpr: "(+ (* 2 roll) (* 4.5 (- heading 45)))",
      paramControlIds: { roll: "swerve#roll", heading: "swerve#heading" },
      affectedParts: ["x60-rotor"],
      parentJointId: null,
    };
    const heading = joint({
      id: "swerve#heading",
      controlKind: "continuous",
      defaultValue: 45,
      limits: null,
      speedLimits: [-1000, 1000],
      affectedParts: ["steer", "wheel", "x60-rotor"],
      coupledJoints: [
        {
          id: "j-steer",
          kind: "turn",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 0, 1],
          defaultValue: 0,
          driveExpr: "(- heading 45)",
          paramControlIds: { heading: "swerve#heading" },
          affectedParts: ["steer", "wheel"],
          parentJointId: null,
        },
        sharedX60,
      ],
    });
    const roll = joint({
      id: "swerve#roll",
      controlKind: "continuous",
      defaultValue: 0,
      limits: null,
      speedLimits: [-1000, 1000],
      affectedParts: ["wheel", "x60-rotor"],
      coupledJoints: [
        {
          id: "j-wheel",
          kind: "turn",
          worldOrigin: [0, 0, 0],
          worldAxis: [1, 0, 0],
          defaultValue: 0,
          driveExpr: "roll",
          paramControlIds: { roll: "swerve#roll" },
          affectedParts: ["wheel"],
          parentJointId: "j-steer",
        },
        sharedX60,
      ],
    });

    // Heading +20° (to 65) and roll +30° => x60 turns 2*30 + 4.5*20 = 150°!
    const overrides = computeJointPartOverrides([heading, roll], {
      "swerve#heading": 65,
      "swerve#roll": 30,
    });
    const rad = (150 * Math.PI) / 180;
    expectPoint(placed(overrides.get("x60-rotor"), [1, 0, 0]), [Math.cos(rad), Math.sin(rad), 0]);
    // Wheel spins 30° around +x then steers 20° around +z.
    const hRad = (20 * Math.PI) / 180;
    const rRad = (30 * Math.PI) / 180;
    // Point [0, 1, 0] -> rotX(30) = [0, cos30, sin30] -> rotZ(20) = [-cos30*sin20, cos30*cos20, sin30]
    expectPoint(placed(overrides.get("wheel"), [0, 1, 0]), [
      -Math.cos(rRad) * Math.sin(hRad),
      Math.cos(rRad) * Math.cos(hRad),
      Math.sin(rRad),
    ]);
  });
});

/** The flow, pose and agent layers over a scene of `paths`, which match a text key exactly here. */
function compose(
  overlay: boolean,
  pose: ReadonlyMap<string, PartOverride>,
  agent: AgentHighlight | null = null,
  paths: readonly string[] = [],
) {
  return composePartOverrides(
    { overlay, pose, agent, inspect: null, isolate: null, hidden: [], explode: null },
    {
      getInstancePaths: () => [...paths],
      matchParts: (query) => paths.flatMap((path, i) => (path === query ? [i] : [])),
    },
  );
}

describe("joint poses under the other drawing layers", () => {
  it("applies color only to matching indices and preserves their flow and joint layers", () => {
    const joints = computeJointPartOverrides([LIFT], { lift: 10 });
    const color = [0, 0.5, 1];
    const paths = ["carriage", "carriage/wrist", "other/carriage", "carriage"];
    const base = compose(true, joints);
    const merged = compose(true, joints, { partColors: { carriage: color, other: color } }, paths);
    expect([...(merged?.keys() ?? [])]).toEqual(["*", "carriage", 0, 3]);
    for (const index of [0, 3]) {
      expect(merged?.get(index)).toEqual({ ...base?.get("carriage"), color });
      expectPoint(placed(merged?.get(index), [1, 2, 3]), [1, 2, 13]);
    }
    expect(compose(true, joints, {}, paths)).toEqual(base);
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
    const merged = compose(false, joints, state, paths);
    expect(merged?.get(0)).toEqual({ ...joints.get("carriage"), ghost: true, color });
    expect(merged?.get(1)).toEqual({ color });
    expect(merged?.get(2)).toEqual({ ghost: true });
    expect(compose(true, joints, state, paths)?.get(1)).toEqual({ color, ghost: true });
    const base = compose(false, joints, { partColors: state.partColors }, paths);
    for (const keepParts of [[], ["missing"], ["car"]]) {
      expect(compose(false, joints, { ...state, keepParts }, paths)).toEqual(base);
    }
    expect(compose(false, joints, { ...state, ghosting: false }, paths)).toEqual(base);
  });

  it("keeps flow ghosting on joint-posed parts and drops to null when empty", () => {
    const joints = computeJointPartOverrides([LIFT], { lift: 10 });
    const merged = compose(true, joints);
    expect([...(merged?.keys() ?? [])]).toEqual(["*", "carriage"]);
    const carriage = merged?.get("carriage");
    expect(carriage).toMatchObject({ ghost: true });
    expect(carriage?.offset).toBeUndefined();
    expectPoint(placed(carriage, [0, 0, 0]), [0, 0, 10]);
    expect(compose(false, new Map())).toBeNull();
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

  it("spins only running drives, wrapping uncoupled turns and keeping coupled drives continuous", () => {
    const hood = joint({ id: "hood" });
    const coupledRoller = joint({
      id: "rollers",
      controlKind: "continuous",
      limits: null,
      speedLimits: [-36_000, 36_000],
      defaultSpeed: 18_000,
      coupledJoints: [
        {
          id: "j-roller",
          kind: "turn",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 0, 1],
          defaultValue: 0,
          driveExpr: "(/ (* 8 rollers) 15)",
          paramControlIds: { rollers: "rollers" },
          affectedParts: ["roller"],
          parentJointId: null,
        },
      ],
    });
    const values = { flywheel: 350, rollers: 350, hood: 30 };
    const next = advanceSpinningJoints(
      [flywheel, coupledRoller, hood],
      values,
      { flywheel: true, rollers: true },
      {},
      0.01,
    );
    expect(next.flywheel).toBeCloseTo(170, 9);
    // Coupled drives do NOT wrap mod 360 so fractional gear/belt ratios (8/15) never jump.
    expect(next.rollers).toBeCloseTo(530, 9);
    expect(next.hood).toBe(30);
    expect(advanceSpinningJoints([flywheel], values, {}, {}, 0.01)).toBe(values);
  });

  it("keeps a joint two drives share within its own speed limit", () => {
    // A differential wrist: pitch is (a + b) / 2 and roll is (a - b) / 2, each limited to 90°/s,
    // so either motor alone may run at 180°/s.
    const shared = (id: string, driveExpr: string, speedLimits?: readonly [number, number]) => ({
      id,
      kind: "turn" as const,
      worldOrigin: [0, 0, 0] as const,
      worldAxis: [0, 0, 1] as const,
      defaultValue: 0,
      driveExpr,
      paramControlIds: { a: "a", b: "b" },
      affectedParts: [id],
      parentJointId: null,
      ...(speedLimits ? { speedLimits } : {}),
    });
    const wrist = (limit?: readonly [number, number]) =>
      ["a", "b"].map((id) =>
        joint({
          id,
          controlKind: "continuous",
          limits: null,
          speedLimits: [-180, 180],
          defaultSpeed: 180,
          coupledJoints: [
            shared("pitch", "(/ (+ a b) 2)", limit),
            shared("roll", "(/ (- a b) 2)", limit),
          ],
        }),
      );
    const motors = wrist([-90, 90]);
    const both = { a: true, b: true };
    // Together at full speed, pitch would turn 18° in 0.1 s; both slow so it turns 9°.
    expect(advanceSpinningJoints(motors, {}, both, { a: 180, b: 180 }, 0.1)).toEqual({
      a: 9,
      b: 9,
    });
    // Opposite spins drive roll the same way.
    expect(advanceSpinningJoints(motors, {}, both, { a: 180, b: -180 }, 0.1)).toEqual({
      a: 9,
      b: -9,
    });
    // One motor alone keeps its full rate: pitch and roll each turn their allowed 9°.
    expect(advanceSpinningJoints(motors, {}, { a: true }, { a: 180 }, 0.1)).toEqual({ a: 18 });
    // Slower than the limit together: untouched.
    expect(advanceSpinningJoints(motors, {}, both, { a: 60, b: 60 }, 0.1)).toEqual({ a: 6, b: 6 });
    // Without the joint's own limit there is nothing to hold it to.
    expect(advanceSpinningJoints(wrist(), {}, both, { a: 180, b: 180 }, 0.1)).toEqual({
      a: 18,
      b: 18,
    });
    expect(parseJointsResponse({ ok: true, joints: motors })[0]?.coupledJoints?.[0]).toEqual(
      motors[0]!.coupledJoints![0],
    );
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

  it("reads a parameter control in the parameter's unit, not its primary joint's", () => {
    // A normalized 0..1 stroke posing a hinge linkage was printed as `0.35°`.
    const stroke = joint({ id: "root#pose", unit: null, limits: [0, 1] });
    expect(formatJointValue(stroke, 0.35)).toBe("0.35");
    expect(formatJointValue(stroke, -0.5)).toBe("\u22120.50");
    // A crank angle driving a piston slide reads in degrees, a length on a hinge in mm.
    const crank = joint({ id: "root#crank", kind: "slide", unit: "deg", limits: [0, 360] });
    expect(formatJointValue(crank, 90)).toBe("90°");
    const reach = joint({ id: "root#reach", kind: "turn", unit: "mm", limits: [0, 50] });
    expect(formatJointValue(reach, 12.5)).toBe("12.5 mm");
    expect(formatJointValue(joint({ id: "root#dwell", unit: "s", limits: [0, 2] }), 0.5)).toBe(
      "0.50 s",
    );
    // Speeds follow: RPM only for degrees, a stroke per second for a dimensionless drive.
    const fast = { controlKind: "continuous", limits: null, speedLimits: [0, 3600] } as const;
    expect(formatJointSpeed(joint({ id: "a", kind: "slide", unit: "deg", ...fast }), 720)).toBe(
      "120 RPM",
    );
    expect(formatJointSpeed(joint({ id: "b", unit: "mm", ...fast }), 720)).toBe("720 mm/s");
    const cycle = joint({ id: "c", unit: null, ...fast, speedLimits: [-2, 2] });
    expect(formatJointSpeed(cycle, 0.5)).toBe("0.5/s");
    expect(jointReadoutMinCh(stroke)).toBe("0.00".length);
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
    // A parameter's unit survives, a dimensionless stroke stays null, junk falls back to the joint's.
    const units = parseJointsResponse({
      ok: true,
      joints: [
        { ...LIFT, id: "a", unit: "deg" },
        { ...LIFT, id: "b", unit: null },
        { ...LIFT, id: "c", unit: 7 },
      ],
    });
    expect(units.map((entry) => entry.unit)).toEqual(["deg", null, undefined]);
    expect(units.map((entry) => formatJointValue(entry, 5))).toEqual(["5°", "5", "5 mm"]);
    expect(parseJointsResponse(null)).toEqual([]);
  });

  it("validates coupledJoints strictly and drops the entire control if any coupled entry is malformed", () => {
    const validCoupled = joint({
      id: "intake#deploy",
      label: "Deploy",
      coupledJoints: [
        {
          id: "j-arm",
          kind: "turn",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 0, 1],
          defaultValue: 0,
          driveExpr: "(* -1 (- deploy 130))",
          paramControlIds: { deploy: "intake#deploy" },
          affectedParts: ["arm"],
          parentJointId: null,
        },
      ],
    });
    const brokenExpr = {
      ...validCoupled,
      id: "broken-expr",
      coupledJoints: [{ ...validCoupled.coupledJoints![0]!, driveExpr: "(+ 1 2" }],
    };
    const emptyCoupled = {
      ...validCoupled,
      id: "empty-coupled",
      coupledJoints: [],
    };
    const parsed = parseJointsResponse({
      ok: true,
      joints: [validCoupled, brokenExpr, emptyCoupled],
    });
    expect(parsed.map((j) => j.id)).toEqual(["intake#deploy"]);
    expect(parsed[0]?.coupledJoints).toHaveLength(1);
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

  it("leaves the store alone while a drag stays pinned at a stop, so the viewport is not re-posed", () => {
    const store = useInkViewerStore.getState();
    store.setJointValue("lift", 900);
    store.setJointSpeed("flywheel", 9_000);
    const pinned = useInkViewerStore.getState();
    store.setJointValue("lift", 700);
    store.setJointValue("lift", 500);
    store.setJointSpeed("flywheel", 4_000);
    expect(useInkViewerStore.getState()).toBe(pinned);
    // A repeated value still pauses a playing routine.
    store.toggleMotionPlaying();
    store.setJointValue("lift", 500);
    const paused = useInkViewerStore.getState();
    expect(paused.motion.playing).toBe(false);
    expect(paused.jointValues.lift).toBe(500);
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
