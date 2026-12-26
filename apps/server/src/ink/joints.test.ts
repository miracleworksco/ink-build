// oxlint-disable effecttsgo/node-builtin-import -- Temp model files for loader cache keys.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  advanceSpinningJoints,
  evaluateJointDriveExpr,
  type InkJointDescriptor,
} from "@t3tools/shared/inkJoints";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { CliRun, RunCli } from "./inkUtil.ts";
import {
  extractJointsFromCheckJson,
  extractParamsFromCheckJson,
  humanizeJointName,
  makeJointsLoader,
  readJointsModelState,
} from "./joints.ts";
import { cliRun, createTempDirTracker } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-joints-");
afterEach(cleanup);

const I3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
/** rot-z 90 as `ink check` prints it (row-major). */
const ROT_Z_90 = [
  [0, -1, 0],
  [1, 0, 0],
  [0, 0, 1],
];
const ANCHOR_AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

const body = (name: string, child: string, extra: Record<string, unknown> = {}) => ({
  name,
  child,
  kind: "body",
  rotation: I3,
  translation: [0, 0, 0],
  ...extra,
});
const asm = (name: string, child: string, extra: Record<string, unknown> = {}) => ({
  ...body(name, child, extra),
  kind: "assembly",
});
const joint = (fields: Record<string, unknown>) => ({
  kind: "turn",
  axis: "z",
  anchor: { origin: [0, 0, 0], ...ANCHOR_AXES },
  drive: "a",
  value: 0,
  params: [],
  reads_t: false,
  ...fields,
});

/**
 * Mirrors real `ink check` output: `root` holds `sh` (a `shooter`, moved 0 0 100 and turned
 * rot-z 90, driven by `(* 90deg/s t)` with speed-limits 0..6000rpm) and `fly` (turn x by t);
 * `shooter` holds slide `c` (limits 25..245) and turn-y `hood` (limits 0..60).
 */
const SHOOTER_CHECK = {
  ok: true,
  assemblies: [
    {
      name: "shooter",
      instances: [
        body("r", "rail"),
        body("c", "car", {
          translation: [100, 0, 8],
          joint: joint({
            kind: "slide",
            axis: "x",
            anchor: { origin: [0, 0, 8], ...ANCHOR_AXES },
            drive: "s",
            value: 100,
            params: ["s"],
            limits: [25, 245],
          }),
        }),
        body("hood", "rotor", {
          translation: [10, 0, 0],
          joint: joint({
            axis: "y",
            anchor: { origin: [10, 0, 0], ...ANCHOR_AXES },
            drive: "hood-angle",
            value: 20,
            params: ["hood-angle"],
            limits: [0, 60],
          }),
        }),
      ],
    },
    {
      name: "root",
      instances: [
        body("base", "rail"),
        asm("sh", "shooter", {
          rotation: ROT_Z_90,
          translation: [0, 0, 100],
          joint: joint({
            anchor: { origin: [0, 0, 100], x: [0, 1, 0], y: [-1, 0, 0], z: [0, 0, 1] },
            drive: "(* 90deg/s t)",
            reads_t: true,
            speed_limits: [0, 36000],
          }),
        }),
        body("fly", "rotor", {
          translation: [50, 0, 0],
          joint: joint({
            axis: "x",
            anchor: { origin: [50, 0, 0], ...ANCHOR_AXES },
            drive: "(* 360deg/s t)",
            reads_t: true,
          }),
        }),
      ],
    },
  ],
};

const byId = (joints: readonly InkJointDescriptor[]) => new Map(joints.map((j) => [j.id, j]));

describe("extractJointsFromCheckJson", () => {
  it.each([
    {
      drive: "(* a (cos tilt))",
      tilt: { value: 30, unit: "deg" },
      at: (a: number) => a * Math.cos(Math.PI / 6),
    },
    {
      drive: "(sin (+ a tilt))",
      tilt: { value: 30, unit: "deg" },
      at: (a: number) => Math.sin(((a + 30) * Math.PI) / 180),
    },
    { drive: "(* a (rad->deg tilt))", tilt: { value: 30, unit: "deg" }, at: (a: number) => a * 30 },
    {
      drive: "(* a (cos tilt))",
      tilt: { value: 180 / Math.PI, unit: "deg" },
      at: (a: number) => a * Math.cos(1),
    },
    { drive: "(* a (cos tilt))", tilt: { value: 30 }, at: (a: number) => a * Math.cos(30) },
  ])(
    "preserves the units of $tilt in $drive after dragging away from zero",
    ({ drive, tilt, at }) => {
      const [control] = extractJointsFromCheckJson({
        params: [{ name: "a", value: 0 }],
        defs: [{ name: "tilt", ...tilt }],
        assemblies: [
          {
            name: "root",
            instances: [
              body("arm", "arm", { joint: joint({ drive: "a", params: ["a"] }) }),
              body("pin", "pin", { joint: joint({ drive, value: at(0), params: ["a"] }) }),
            ],
          },
        ],
      });
      const pin = control!.coupledJoints![1]!;
      const [name] = Object.keys(pin.paramControlIds);
      for (const a of [-2, 0, 20]) {
        expect(evaluateJointDriveExpr(pin.driveExpr, { [name!]: a })).toBeCloseTo(at(a), 8);
      }
    },
  );

  it.each([
    { unit: "deg", value: 0, radians: 0 },
    { unit: "deg", value: 30, radians: Math.PI / 6 },
    // ink check normalizes even 1rad to degrees in both value and default.
    { unit: "rad", value: 180 / Math.PI, radians: 1 },
    { unit: undefined, value: 1, radians: 1 },
  ])(
    "keeps $unit at $value consistent from check JSON to viewer offsets",
    ({ unit, value, radians }) => {
      const drive = (expr: string, initial: number) =>
        joint({ drive: expr, value: initial, params: ["a"] });
      const [control] = extractJointsFromCheckJson({
        params: [{ name: "a", default: value, ...(unit ? { unit } : {}) }],
        assemblies: [
          {
            name: "root",
            instances: [
              body("arm", "arm", {
                joint: { ...drive("(+ a 10deg)", value + 10), limits: [-90, 100] },
              }),
              body("rod", "rod", {
                joint: {
                  ...drive("(* 50 (sin a))", 50 * Math.sin(radians)),
                  kind: "slide",
                },
              }),
              body("cam", "cam", { joint: drive("(cos a)", Math.cos(radians)) }),
              // An angle is already in degrees, so the kernel's rad->deg leaves it unchanged.
              body("hub", "hub", {
                joint: drive("(rad->deg a)", unit ? value : (value * 180) / Math.PI),
              }),
            ],
          },
        ],
      });
      expect(control?.defaultValue).toBeCloseTo(value, 8);
      const angle = unit ? (20 * Math.PI) / 180 : 20;
      const offsets = control!.coupledJoints!.map((j) => {
        const [name] = Object.keys(j.paramControlIds);
        const at = (x: number) => evaluateJointDriveExpr(j.driveExpr, { [name!]: x })!;
        return at(20) - at(value);
      });
      expect(offsets[0]).toBeCloseTo(20 - value, 8);
      expect(offsets[1]).toBeCloseTo(50 * (Math.sin(angle) - Math.sin(radians)), 8);
      expect(offsets[2]).toBeCloseTo(Math.cos(angle) - Math.cos(radians), 8);
      expect(offsets[3]).toBeCloseTo(unit ? 20 - value : ((20 - value) * 180) / Math.PI, 8);
    },
  );

  it("composes parent transforms into world-space anchors and axes", () => {
    const joints = byId(extractJointsFromCheckJson(SHOOTER_CHECK));
    expect([...joints.keys()]).toEqual(["root/sh", "root/sh/c", "root/sh/hood", "root/fly"]);

    expect(joints.get("root/sh")).toMatchObject({ worldOrigin: [0, 0, 100], worldAxis: [0, 0, 1] });
    // The shooter is turned 90 degrees about z and lifted 100 mm: its local +x slide points along world +y.
    expect(joints.get("root/sh/c")).toMatchObject({
      worldOrigin: [0, 0, 108],
      worldAxis: [0, 1, 0],
    });
    expect(joints.get("root/sh/hood")).toMatchObject({
      worldOrigin: [0, 10, 100],
      worldAxis: [-1, 0, 0],
    });
    expect(joints.get("root/fly")).toMatchObject({ worldOrigin: [50, 0, 0], worldAxis: [1, 0, 0] });
  });

  it("normalizes non-unit anchor axes and falls back to the unit axis when missing", () => {
    const joints = extractJointsFromCheckJson({
      assemblies: [
        {
          name: "root",
          instances: [
            body("a", "p", {
              joint: joint({ anchor: { origin: [1, 2, 3], z: [0, 0, 5] }, limits: [0, 1] }),
            }),
            body("b", "p", { joint: joint({ axis: "y", anchor: {}, limits: [0, 1] }) }),
          ],
        },
      ],
    });
    expect(joints.map((j) => j.worldAxis)).toEqual([
      [0, 0, 1],
      [0, 1, 0],
    ]);
    expect(joints.map((j) => j.worldOrigin)).toEqual([
      [1, 2, 3],
      [0, 0, 0],
    ]);
  });

  it("classifies bounded, continuous, parameter-driven and fixed joints", () => {
    const joints = byId(
      extractJointsFromCheckJson({
        assemblies: [
          {
            name: "root",
            instances: [
              body("limited", "p", {
                joint: joint({ value: 5, limits: [-10, 30], speed_limits: [-90, 90] }),
              }),
              body("rated", "p", { joint: joint({ speed_limits: [0, 36000], params: ["a"] }) }),
              body("slow", "p", { joint: joint({ speed_limits: [0, 120] }) }),
              body("reverse", "p", { joint: joint({ speed_limits: [-200, -50] }) }),
              body("narrow", "p", {
                joint: joint({ kind: "slide", axis: "x", speed_limits: [100, 140] }),
              }),
              body("narrow-back", "p", { joint: joint({ speed_limits: [-140, -100] }) }),
              body("fast-only", "p", { joint: joint({ speed_limits: [400, 500] }) }),
              body("spin", "p", { joint: joint({ reads_t: true }) }),
              body("feed", "p", { joint: joint({ kind: "slide", axis: "x", reads_t: true }) }),
              body("tilt", "p", { joint: joint({ params: ["tilt"], value: 200 }) }),
              body("lift", "p", { joint: joint({ kind: "slide", params: ["h"], value: 40 }) }),
              body("bolted", "p", { joint: joint({ value: 15 }) }),
              body("bad-range", "p", { joint: joint({ limits: [10, 10], params: [] }) }),
            ],
          },
        ],
      }),
    );
    expect(joints.get("root/limited")).toMatchObject({
      controlKind: "bounded",
      defaultValue: 5,
      limits: [-10, 30],
      speedLimits: [-90, 90],
      defaultSpeed: 0,
    });
    // A 6000 rpm rating stays the control's range, but the default pace is one turn per second.
    expect(joints.get("root/rated")).toMatchObject({
      controlKind: "continuous",
      limits: null,
      speedLimits: [0, 36000],
      defaultSpeed: 360,
    });
    expect(joints.get("root/slow")).toMatchObject({ controlKind: "continuous", defaultSpeed: 60 });
    expect(joints.get("root/reverse")).toMatchObject({
      controlKind: "continuous",
      defaultSpeed: -100,
    });
    // The default preview speed always stays inside the declared range, even past the pace cap.
    expect(joints.get("root/narrow")).toMatchObject({ speedLimits: [100, 140], defaultSpeed: 100 });
    expect(joints.get("root/narrow-back")).toMatchObject({ defaultSpeed: -100 });
    expect(joints.get("root/fast-only")).toMatchObject({ defaultSpeed: 400 });
    expect(joints.get("root/spin")).toMatchObject({
      controlKind: "continuous",
      readsT: true,
      speedLimits: [-360, 360],
      defaultSpeed: 180,
    });
    expect(joints.get("root/feed")).toMatchObject({ speedLimits: [-100, 100], defaultSpeed: 50 });
    // Parameter-driven joints without limits get a default range widened to include their value.
    expect(joints.get("root/tilt")).toMatchObject({ controlKind: "bounded", limits: [-180, 200] });
    expect(joints.get("root/lift")).toMatchObject({ controlKind: "bounded", limits: [-100, 100] });
    expect(joints.has("root/bolted")).toBe(false);
    expect(joints.has("root/bad-range")).toBe(false);
  });

  it("lists every descendant body as affected and links parent joints through fixed ones", () => {
    const joints = byId(
      extractJointsFromCheckJson({
        assemblies: [
          { name: "wrist", instances: [body("claw", "claw-body"), asm("finger", "finger-asm")] },
          {
            name: "finger-asm",
            instances: [
              body("tip", "p"),
              body("knuckle", "p", { joint: joint({ limits: [0, 90] }) }),
            ],
          },
          { name: "empty", instances: [] },
          { name: "arm", instances: [asm("mount", "wrist", { joint: joint({ value: 0 }) })] },
          {
            name: "root",
            instances: [
              asm("arm", "arm", { joint: joint({ limits: [-45, 45] }) }),
              asm("cover", "empty", { joint: joint({ limits: [0, 1] }) }),
            ],
          },
        ],
      }),
    );
    expect([...joints.keys()]).toEqual(["root/arm", "root/arm/mount/finger/knuckle", "root/cover"]);
    expect(joints.get("root/arm")?.affectedParts).toEqual([
      "root/arm/mount/claw",
      "root/arm/mount/finger/tip",
      "root/arm/mount/finger/knuckle",
    ]);
    // The fixed `mount` joint is not interactive, so the knuckle's parent is the arm.
    expect(joints.get("root/arm/mount/finger/knuckle")).toMatchObject({
      parentJointId: "root/arm",
      affectedParts: ["root/arm/mount/finger/knuckle"],
      subsystem: "Finger",
    });
    expect(joints.get("root/cover")?.affectedParts).toEqual(["root/cover"]);
    expect(joints.get("root/arm")?.parentJointId).toBeNull();
  });

  it("carries a frame-mounted sibling and its joints independently for each occurrence", () => {
    const turn = joint({ limits: [-90, 90] });
    const joints = byId(
      extractJointsFromCheckJson({
        assemblies: [
          {
            name: "root",
            instances: [asm("left", "head"), asm("right", "head", { translation: [50, 0, 0] })],
          },
          {
            name: "head",
            instances: [
              asm("yoke", "yoke", { parent_joint: "drive/shaft", translation: [0, 0, 20] }),
              body("base", "block"),
              asm("drive", "motor", { rotation: ROT_Z_90 }),
            ],
          },
          {
            name: "motor",
            instances: [
              body("shaft", "shaft", { joint: joint({}), parent_joint: "rotor" }),
              body("rotor", "bell", { joint: turn }),
              body("stator", "ring"),
            ],
          },
          {
            name: "yoke",
            instances: [
              body("arm", "arm"),
              body("stage", "camera", { joint: joint({ axis: "x", limits: [-45, 45] }) }),
            ],
          },
        ],
      }),
    );
    for (const side of ["left", "right"]) {
      const path = `root/${side}`;
      const rotor = `${path}/drive/rotor`;
      expect(joints.get(rotor)?.affectedParts).toEqual([
        `${path}/yoke/arm`,
        `${path}/yoke/stage`,
        `${path}/drive/shaft`,
        rotor,
      ]);
      expect(joints.get(`${path}/yoke/stage`)).toMatchObject({
        parentJointId: rotor,
        worldOrigin: [side === "left" ? 0 : 50, 0, 20],
        worldAxis: [1, 0, 0],
      });
    }
  });

  it("takes what a wiring brings along with the part it rides, and not what hangs between two", () => {
    const joints = byId(
      extractJointsFromCheckJson({
        assemblies: [
          {
            name: "root",
            instances: [
              body("base", "block"),
              asm("arm", "arm", { joint: joint({ limits: [-90, 90] }) }),
              asm("loom", "root/loom"),
            ],
            rides: {
              "loom/plug": ["arm/servo"],
              "loom/plug.1-crimp": ["loom/plug"],
              "loom/along": ["arm/servo", "arm/block"],
              "loom/hanging": ["base", "arm/block"],
              "loom/still": ["base"],
              "loom/odd": "arm",
            },
          },
          { name: "arm", instances: [asm("servo", "servo"), body("block", "block")] },
          { name: "servo", instances: [body("case", "case")] },
          {
            name: "root/loom",
            instances: ["plug", "plug.1-crimp", "along", "hanging", "still", "odd"].map((name) =>
              body(name, name),
            ),
          },
        ],
      }),
    );
    expect(joints.get("root/arm")?.affectedParts).toEqual([
      "root/arm/servo/case",
      "root/arm/block",
      "root/loom/plug",
      "root/loom/plug.1-crimp",
      "root/loom/along",
    ]);
  });

  it("does not guess carriers for unresolved, malformed or cyclic frame links", () => {
    const turn = joint({ limits: [-90, 90] });
    const joints = byId(
      extractJointsFromCheckJson({
        assemblies: [
          { name: "root", instances: [asm("head", "head", { joint: turn })] },
          {
            name: "head",
            instances: [
              body("inherited", "p"),
              body("ambiguous", "p", { parent_joint: null }),
              body("malformed", "p", { parent_joint: 1 }),
              body("missing", "p", { parent_joint: "missing/rotor" }),
              body("a", "p", { joint: turn, parent_joint: "b" }),
              body("b", "p", { joint: turn, parent_joint: "a" }),
            ],
          },
        ],
      }),
    );
    expect(joints.get("root/head")?.affectedParts).toEqual(["root/head/inherited"]);
    for (const id of ["root/head/a", "root/head/b"]) {
      expect(joints.get(id)).toMatchObject({ parentJointId: null, affectedParts: [id] });
    }
  });

  it("humanizes names and disambiguates colliding labels by subsystem, then by counter", () => {
    expect(humanizeJointName("intake-deploy")).toBe("Intake Deploy");
    expect(humanizeJointName("intake_deploy")).toBe("Intake Deploy");
    expect(humanizeJointName("intakeDeploy")).toBe("Intake Deploy");
    expect(humanizeJointName("hood")).toBe("Hood");
    expect(humanizeJointName("FRCArm2")).toBe("FRC Arm2");

    const hood = { joint: joint({ limits: [0, 60] }) };
    const joints = extractJointsFromCheckJson({
      assemblies: [
        { name: "shooter", instances: [body("hood", "p", hood)] },
        { name: "twin", instances: [body("hood", "p", hood), body("hood_", "p", hood)] },
        {
          name: "root",
          instances: [
            asm("left-shooter", "shooter"),
            asm("right_shooter", "shooter"),
            asm("twin", "twin"),
            body("intakeDeploy", "p", hood),
          ],
        },
      ],
    });
    expect(joints.map((j) => [j.id, j.label, j.subsystem])).toEqual([
      ["root/left-shooter/hood", "Left Shooter Hood", "Left Shooter"],
      ["root/right_shooter/hood", "Right Shooter Hood", "Right Shooter"],
      ["root/twin/hood", "Twin Hood 1", "Twin"],
      ["root/twin/hood_", "Twin Hood 2", "Twin"],
      ["root/intakeDeploy", "Intake Deploy", null],
    ]);
  });

  it("picks the target assembly, else root, else the last assembly, and survives cycles", () => {
    const a = { name: "a", instances: [body("x", "p", { joint: joint({ limits: [0, 1] }) })] };
    const b = { name: "b", instances: [body("y", "p", { joint: joint({ limits: [0, 1] }) })] };
    expect(extractJointsFromCheckJson({ assemblies: [a, b] }, "a").map((j) => j.id)).toEqual([
      "a/x",
    ]);
    expect(extractJointsFromCheckJson({ assemblies: [a, b] }, "missing").map((j) => j.id)).toEqual([
      "b/y",
    ]);
    expect(extractJointsFromCheckJson(SHOOTER_CHECK, null)[0]?.id).toBe("root/sh");

    const cyclic = extractJointsFromCheckJson({
      assemblies: [
        {
          name: "loop-a",
          instances: [asm("to-b", "loop-b", { joint: joint({ limits: [0, 1] }) })],
        },
        { name: "loop-b", instances: [asm("to-a", "loop-a"), body("leaf", "p")] },
        { name: "root", instances: [asm("start", "loop-a")] },
      ],
    });
    expect(cyclic.map((j) => [j.id, j.affectedParts])).toEqual([
      ["root/start/to-b", ["root/start/to-b/leaf"]],
    ]);
  });

  it("ignores malformed input", () => {
    expect(extractJointsFromCheckJson(null)).toEqual([]);
    expect(extractJointsFromCheckJson({ assemblies: "nope" })).toEqual([]);
    expect(
      extractJointsFromCheckJson({
        assemblies: [
          {
            name: "root",
            instances: [null, { name: 3 }, body("ok", "p", { joint: { kind: "twist" } })],
          },
        ],
      }),
    ).toEqual([]);
  });
});

/** Mirrors the real FRC Limestone intake subassembly (`intake.ink`), including its nonlinear pin-in-slot hopper. */
function makeLimestoneIntakeCheck(
  options: {
    readonly demoMode?: boolean;
    readonly deployDefault?: number;
    readonly rollersDefault?: number;
  } = {},
) {
  const demoMode = options.demoMode ?? false;
  const deploy0 = options.deployDefault ?? 130;
  const rollers0 = options.rollersDefault ?? 0;
  const aDeg = -1 * (deploy0 - 130);
  const aRad = (aDeg * Math.PI) / 180;
  const hopper0 =
    124.838713 +
    146.64208 * (0.240079 * Math.sin(aRad) - Math.cos(aRad)) +
    90.817561 * (0.240079 * Math.cos(aRad) + Math.sin(aRad));
  const readsT = demoMode;
  const rel = (kind: string, a: string, b: string) => ({
    kind,
    pair: [a, b],
    clauses: [{ head: "couple" }],
  });

  return {
    ok: true,
    params: [],
    defs: demoMode
      ? [
          { name: "deploy", value: deploy0 },
          { name: "rollers", value: rollers0 },
        ]
      : [],
    assemblies: [
      {
        name: "motor-deploy",
        of: "c-wcp-0940.drive",
        params: [{ name: "angle", value: "(/ (* 2635 (* -1 (- deploy 130))) 54)" }],
        instances: [
          body("stator", "stator"),
          body("rotor", "rotor", {
            joint: joint({
              drive: "angle",
              value: (2635 * aDeg) / 54,
              reads_t: readsT,
              speed_limits: [-36000, 36000],
            }),
          }),
        ],
      },
      {
        name: "motor-roller-a",
        of: "c-wcp-0940.drive",
        params: [{ name: "angle", value: "rollers" }],
        instances: [
          body("stator", "stator"),
          body("rotor", "rotor", {
            joint: joint({
              drive: "angle",
              value: rollers0,
              reads_t: readsT,
              speed_limits: [-36000, 36000],
            }),
          }),
        ],
      },
      {
        name: "motor-roller-b",
        of: "c-wcp-0940.drive",
        params: [{ name: "angle", value: "(neg rollers)" }],
        instances: [
          body("stator", "stator"),
          body("rotor", "rotor", {
            joint: joint({
              drive: "angle",
              value: -rollers0,
              reads_t: readsT,
              speed_limits: [-36000, 36000],
            }),
          }),
        ],
      },
      {
        name: "intake-arm-spec",
        of: "intake-arm",
        params: [
          { name: "rollers", value: "rollers" },
          { name: "deploy", value: "deploy" },
        ],
        instances: [
          body("arm-frame", "p"),
          asm("motor-roller-a", "motor-roller-a"),
          asm("motor-roller-b", "motor-roller-b"),
          body("j-line-137", "roller-tube", {
            joint: joint({
              drive: "(/ (* 8 rollers) 15)",
              value: (8 * rollers0) / 15,
              reads_t: readsT,
            }),
          }),
          body("j-line-138-motor-461", "pulley-a", {
            joint: joint({ drive: "rollers", value: rollers0, reads_t: readsT }),
          }),
          body("j-line-138-motor-533", "pulley-b", {
            joint: joint({ drive: "(neg rollers)", value: -rollers0, reads_t: readsT }),
          }),
        ],
        relations: [
          rel("belt-drive", "j-line-138-motor-461", "j-line-137"),
          rel("belt-drive", "j-line-138-motor-533", "j-line-137"),
        ],
      },
      {
        name: "intake-spec",
        of: "intake",
        params: [
          { name: "rollers", value: "rollers" },
          { name: "deploy", value: "deploy" },
        ],
        instances: [
          asm("kraken-x60-brushless-motor-2", "motor-deploy"),
          asm("j-arm", "intake-arm-spec", {
            joint: joint({
              drive: "(* -1 (- deploy 130))",
              value: aDeg,
              reads_t: readsT,
              limits: [-12, 142],
            }),
          }),
          body("j-hopper", "hopper-wall", {
            joint: joint({
              kind: "slide",
              axis: "z",
              drive:
                "(let ((a (deg->rad (* -1 (- deploy 130))))) (+ 124.838713 (* 146.64208 (- (* 0.240079 (sin a)) (cos a))) (* 90.817561 (+ (* 0.240079 (cos a)) (sin a)))))",
              value: hopper0,
              reads_t: readsT,
            }),
          }),
          body("j-line-140", "sprocket-shaft", {
            joint: joint({
              drive: "(/ (* 5 (* -1 (- deploy 130))) 3)",
              value: (5 * aDeg) / 3,
              reads_t: readsT,
            }),
          }),
          body("j-line-143", "idler-gear", {
            joint: joint({
              drive: "(/ (* -170 (* -1 (- deploy 130))) 27)",
              value: (-170 * aDeg) / 27,
              reads_t: readsT,
            }),
          }),
          body("j-line-156", "pinion-gear", {
            joint: joint({
              drive: "(/ (* 2635 (* -1 (- deploy 130))) 54)",
              value: (2635 * aDeg) / 54,
              reads_t: readsT,
            }),
          }),
        ],
        relations: [
          rel("gear-mesh", "j-line-156", "j-line-143"),
          rel("gear-mesh", "j-line-143", "j-line-140"),
          rel("chain-drive", "j-line-140", "j-arm"),
          rel("pin-in-slot", "j-arm", "j-hopper"),
          rel("shaft-coupling", "j-arm/motor-roller-a/rotor", "j-arm/j-line-138-motor-461"),
          rel("shaft-coupling", "j-arm/motor-roller-b/rotor", "j-arm/j-line-138-motor-533"),
          rel("shaft-coupling", "kraken-x60-brushless-motor-2/rotor", "j-line-156"),
        ],
      },
      {
        name: "limestone-spec",
        of: "limestone",
        params: [
          { name: "deploy", value: demoMode ? "(/ deploy 1deg)" : String(deploy0) },
          { name: "rollers", value: demoMode ? "(/ rollers 1deg)" : String(rollers0) },
        ],
        instances: [asm("intake", "intake-spec")],
      },
      {
        name: "root",
        instances: [asm("robot", "limestone-spec")],
      },
    ],
  };
}

describe("coupled mechanism controls", () => {
  it("groups Limestone intake deploy (including nonlinear pin-in-slot hopper) and rollers into 2 physics-respecting controls", () => {
    const controls = extractJointsFromCheckJson(makeLimestoneIntakeCheck());
    expect(controls.map((c) => [c.subsystem, c.label, c.controlKind])).toEqual([
      ["Intake", "Deploy", "bounded"],
      ["Intake", "Rollers", "continuous"],
    ]);

    const deploy = controls[0]!;
    expect(deploy).toMatchObject({
      kind: "turn",
      defaultValue: 130,
      limits: [-12, 142],
    });
    expect(deploy.speedLimits?.[0]).toBeCloseTo((-36000 * 54) / 2635, 6);
    expect(deploy.speedLimits?.[1]).toBeCloseTo((36000 * 54) / 2635, 6);
    expect(deploy.coupledJoints?.map((j) => j.id).toSorted()).toEqual(
      [
        "root/robot/intake/kraken-x60-brushless-motor-2/rotor",
        "root/robot/intake/j-arm",
        "root/robot/intake/j-hopper",
        "root/robot/intake/j-line-140",
        "root/robot/intake/j-line-143",
        "root/robot/intake/j-line-156",
      ].toSorted(),
    );

    // Verify exact kinematic lockstep across the full deploy sweep to < 1e-6.
    const coupledById = new Map(deploy.coupledJoints!.map((j) => [j.id, j]));
    for (const d of [-12, 0, 65, 130, 142]) {
      const aDeg = -1 * (d - 130);
      const aRad = (aDeg * Math.PI) / 180;
      const expectedHopper =
        124.838713 +
        146.64208 * (0.240079 * Math.sin(aRad) - Math.cos(aRad)) +
        90.817561 * (0.240079 * Math.cos(aRad) + Math.sin(aRad));
      expect(
        evaluateJointDriveExpr(coupledById.get("root/robot/intake/j-arm")!.driveExpr, {
          deploy: d,
        }),
      ).toBeCloseTo(aDeg, 6);
      expect(
        evaluateJointDriveExpr(coupledById.get("root/robot/intake/j-hopper")!.driveExpr, {
          deploy: d,
        }),
      ).toBeCloseTo(expectedHopper, 6);
      expect(
        evaluateJointDriveExpr(coupledById.get("root/robot/intake/j-line-140")!.driveExpr, {
          deploy: d,
        }),
      ).toBeCloseTo((5 * aDeg) / 3, 6);
      expect(
        evaluateJointDriveExpr(coupledById.get("root/robot/intake/j-line-143")!.driveExpr, {
          deploy: d,
        }),
      ).toBeCloseTo((-170 * aDeg) / 27, 6);
      expect(
        evaluateJointDriveExpr(coupledById.get("root/robot/intake/j-line-156")!.driveExpr, {
          deploy: d,
        }),
      ).toBeCloseTo((2635 * aDeg) / 54, 6);
      expect(
        evaluateJointDriveExpr(
          coupledById.get("root/robot/intake/kraken-x60-brushless-motor-2/rotor")!.driveExpr,
          { deploy: d },
        ),
      ).toBeCloseTo((2635 * aDeg) / 54, 6);
    }

    const rollers = controls[1]!;
    expect(rollers).toMatchObject({
      kind: "turn",
      defaultValue: 0,
      limits: null,
      speedLimits: [-36000, 36000],
    });
    expect(
      rollers.coupledJoints
        ?.map((j) => [j.id, j.parentJointId] as const)
        .toSorted((a, b) => a[0].localeCompare(b[0])),
    ).toEqual([
      ["root/robot/intake/j-arm/j-line-137", "root/robot/intake/j-arm"],
      ["root/robot/intake/j-arm/j-line-138-motor-461", "root/robot/intake/j-arm"],
      ["root/robot/intake/j-arm/j-line-138-motor-533", "root/robot/intake/j-arm"],
      ["root/robot/intake/j-arm/motor-roller-a/rotor", "root/robot/intake/j-arm"],
      ["root/robot/intake/j-arm/motor-roller-b/rotor", "root/robot/intake/j-arm"],
    ]);
  });

  it("keeps demo.ink time-driven mechanisms coupled with exact t=0 defaults and no uncoupled slaves", () => {
    const controls = extractJointsFromCheckJson(
      makeLimestoneIntakeCheck({
        demoMode: true,
        deployDefault: 129.70847589067353,
        rollersDefault: 2914.6838941851856,
      }),
    );
    expect(controls.map((c) => [c.subsystem, c.label, c.controlKind])).toEqual([
      ["Intake", "Deploy", "bounded"],
      ["Intake", "Rollers", "continuous"],
    ]);
    expect(controls[0]).toMatchObject({
      defaultValue: 129.708475891,
      limits: [-12, 142],
      readsT: true,
    });
    expect(controls[1]).toMatchObject({
      defaultValue: 2914.683894185,
      speedLimits: [-36000, 36000],
      readsT: true,
    });
  });

  it("handles multi-parameter swerve coupling and recovers kernel-deduplicated motor specializations", () => {
    const rel = (kind: string, a: string, b: string) => ({
      kind,
      pair: [a, b],
      clauses: [{ head: "couple" }],
    });
    const steerRatio = 26.090909090909093;
    const driveRatio = 7.03125;
    const coupleRatio = 4.5;

    const controls = extractJointsFromCheckJson({
      ok: true,
      defs: [
        { name: "ls.drivetrain.steer-ratio", value: steerRatio },
        { name: "ls.drivetrain.drive-ratio", value: driveRatio },
        { name: "ls.drivetrain.couple-ratio", value: coupleRatio },
      ],
      assemblies: [
        // Both FR and FL reuse the exact same deduplicated specialization when angle=0!
        {
          name: "x44-zero",
          of: "c-wcp-x44.drive",
          params: [{ name: "angle", value: "(* steer-ratio (- heading-fr -45))" }],
          instances: [
            body("rotor", "rotor", {
              joint: joint({ drive: "angle", value: 0, speed_limits: [-46548, 46548] }),
            }),
          ],
        },
        {
          name: "x60-zero",
          of: "c-wcp-x60.drive",
          params: [
            {
              name: "angle",
              value:
                "(+ (* drive-ratio (/ (* 180 roll-fr) (* pi 50.8))) (* couple-ratio (- heading-fr -45)))",
            },
          ],
          instances: [
            body("rotor", "rotor", {
              joint: joint({ drive: "angle", value: 0, speed_limits: [-36000, 36000] }),
            }),
          ],
        },
        {
          name: "steer-fr",
          of: "ls.drivetrain.swerve-steer",
          params: [{ name: "roll", value: "roll-fr" }],
          instances: [
            body("j-wheel", "wheel", {
              joint: joint({ drive: "(/ (* 180 roll) (* pi 50.8))", value: 0 }),
            }),
          ],
        },
        {
          name: "steer-fl",
          of: "ls.drivetrain.swerve-steer",
          params: [{ name: "roll", value: "roll-fl" }],
          instances: [
            body("j-wheel", "wheel", {
              joint: joint({ drive: "(/ (* 180 roll) (* pi 50.8))", value: 0 }),
            }),
          ],
        },
        {
          name: "drivetrain-spec",
          of: "ls.drivetrain.drivetrain",
          params: [
            { name: "heading-fr", value: "heading-fr" },
            { name: "roll-fr", value: "roll-fr" },
            { name: "heading-fl", value: "heading-fl" },
            { name: "roll-fl", value: "roll-fl" },
          ],
          instances: [
            asm("x44-fr", "x44-zero"),
            asm("x60-fr", "x60-zero"),
            asm("j-steer-fr", "steer-fr", {
              joint: joint({ drive: "(- heading-fr -45)", value: 0 }),
            }),
            asm("x44-fl", "x44-zero"),
            asm("x60-fl", "x60-zero"),
            asm("j-steer-fl", "steer-fl", {
              joint: joint({ drive: "(- heading-fl 45)", value: 0 }),
            }),
          ],
          relations: [
            rel("lumped-reduction", "x44-fr/rotor", "j-steer-fr"),
            rel("swerve-drive", "x60-fr/rotor", "j-steer-fr/j-wheel"),
            rel("lumped-reduction", "x44-fl/rotor", "j-steer-fl"),
            rel("swerve-drive", "x60-fl/rotor", "j-steer-fl/j-wheel"),
          ],
        },
        {
          name: "root",
          of: "limestone",
          params: [
            { name: "heading-fr", value: "-45" },
            { name: "roll-fr", value: "0" },
            { name: "heading-fl", value: "45" },
            { name: "roll-fl", value: "0" },
          ],
          instances: [asm("drivetrain", "drivetrain-spec")],
        },
      ],
    });

    const byName = new Map(controls.map((c) => [c.name, c]));
    expect([...byName.keys()].sort()).toEqual(["heading-fl", "heading-fr", "roll-fl", "roll-fr"]);

    // Verify FL's deduplicated x60 drive motor recovered BOTH `heading-fl` and `roll-fl`!
    const hFl = byName.get("heading-fl")!;
    const rFl = byName.get("roll-fl")!;
    expect(hFl.defaultValue).toBe(45);
    expect(hFl.coupledJoints?.map((j) => j.id).toSorted()).toEqual(
      [
        "root/drivetrain/x44-fl/rotor",
        "root/drivetrain/x60-fl/rotor",
        "root/drivetrain/j-steer-fl",
      ].toSorted(),
    );
    expect(rFl.coupledJoints?.map((j) => j.id).toSorted()).toEqual(
      ["root/drivetrain/x60-fl/rotor", "root/drivetrain/j-steer-fl/j-wheel"].toSorted(),
    );

    const x60Fl = hFl.coupledJoints!.find((j) => j.id === "root/drivetrain/x60-fl/rotor")!;
    expect(Object.values(x60Fl.paramControlIds).sort()).toEqual([hFl.id, rFl.id].sort());
    const env: Record<string, number> = {};
    for (const [varName, controlId] of Object.entries(x60Fl.paramControlIds)) {
      env[varName] = controlId === hFl.id ? 65 : 100;
    }
    const expectedX60 = driveRatio * ((180 * 100) / (Math.PI * 50.8)) + coupleRatio * (65 - 45);
    expect(evaluateJointDriveExpr(x60Fl.driveExpr, env)).toBeCloseTo(expectedX60, 6);
  });

  it("fails safe by suppressing coupled mechanisms whose drive formulas cannot be evaluated", () => {
    // Mirrors a planetary / cable-driven mechanism where one coupled joint calls an opaque custom `(fn ...)`.
    const opaqueCoupled = extractJointsFromCheckJson({
      ok: true,
      params: [{ name: "input", value: 0 }],
      assemblies: [
        {
          name: "root",
          instances: [
            body("sun", "sun", {
              joint: joint({ drive: "input", value: 0, params: ["input"], limits: [-180, 180] }),
            }),
            body("carrier", "carrier", {
              joint: joint({ drive: "(carrier-angle input)", value: 0, params: ["input"] }),
            }),
          ],
          relations: [
            { kind: "gear-mesh", pair: ["sun", "carrier"], clauses: [{ head: "couple" }] },
          ],
        },
      ],
    });
    expect(opaqueCoupled).toEqual([]);
  });

  it.each([
    { param: { name: "theta", value: 0 }, drive: "(* 100 (sin (deg->rad theta)))" },
    { param: { name: "theta", value: 0, unit: "deg" }, drive: "(* 100 (sin theta))" },
  ])("intersects coupled slider limits for $drive", ({ param, drive }) => {
    const controls = extractJointsFromCheckJson({
      ok: true,
      params: [param],
      assemblies: [
        {
          name: "root",
          instances: [
            body("crank", "crank", {
              joint: joint({
                drive: "theta",
                value: 0,
                params: ["theta"],
                limits: [-90, 90],
              }),
            }),
            body("slider", "slider", {
              joint: joint({
                kind: "slide",
                axis: "x",
                drive,
                value: 0,
                params: ["theta"],
                // Restricts sin(theta) to [-0.5, 0.5] => theta in [-30, 30] deg.
                limits: [-50, 50],
              }),
            }),
          ],
          relations: [
            { kind: "pin-in-slot", pair: ["crank", "slider"], clauses: [{ head: "couple" }] },
          ],
        },
      ],
    });
    expect(controls).toHaveLength(1);
    expect(controls[0]?.limits?.[0]).toBeCloseTo(-30, 4);
    expect(controls[0]?.limits?.[1]).toBeCloseTo(30, 4);
    // Either way the crank turns one degree per degree of theta, so the slider reads in degrees.
    expect(controls[0]?.unit).toBe("deg");
  });

  it.each([
    // A normalized stroke posing a linkage has no unit of its own; `0.5` must not print `0.5°`.
    { param: { name: "pose", value: 0 }, crank: "(* 90 pose)", unit: null },
    // A declared unit wins, even over the primary joint's: a length that swings a hinge reads mm.
    { param: { name: "pose", value: 0, unit: "mm" }, crank: "(* 90 pose)", unit: "mm" },
    { param: { name: "pose", value: 0, unit: "s" }, crank: "(* 90 pose)", unit: "s" },
    // `?` is the kernel's word for a quantity with no unit name.
    { param: { name: "pose", value: 0, unit: "?" }, crank: "(* 90 pose)", unit: null },
    // A nonlinear drive whose slope is one at the default is not one to one.
    { param: { name: "pose", value: 0 }, crank: "(+ pose (* pose pose))", unit: null },
  ])("reads a parameter control driving $crank in $unit", ({ param, crank, unit }) => {
    const controls = extractJointsFromCheckJson({
      ok: true,
      params: [param],
      assemblies: [
        {
          name: "root",
          instances: [
            body("crank", "crank", {
              joint: joint({ drive: crank, value: 0, params: ["pose"], limits: [-90, 90] }),
            }),
            body("slider", "slider", {
              joint: joint({
                kind: "slide",
                axis: "x",
                drive: "(* 40 pose)",
                value: 0,
                params: ["pose"],
              }),
            }),
          ],
          relations: [
            { kind: "pin-in-slot", pair: ["crank", "slider"], clauses: [{ head: "couple" }] },
          ],
        },
      ],
    });
    expect(controls).toHaveLength(1);
    expect(controls[0]?.id).toBe("root#pose");
    expect(controls[0]?.unit).toBe(unit);
  });
});

describe("coupled mechanism limits under adversarial drives", () => {
  const coupledPair = (
    master: Record<string, unknown>,
    slave: Record<string, unknown>,
    params: ReadonlyArray<{ name: string; value: number }>,
  ) =>
    extractJointsFromCheckJson({
      ok: true,
      params,
      assemblies: [
        {
          name: "root",
          instances: [
            body("crank", "crank", { joint: joint(master) }),
            body("rocker", "rocker", { joint: joint(slave) }),
          ],
          relations: [
            { kind: "pin-in-slot", pair: ["crank", "rocker"], clauses: [{ head: "couple" }] },
          ],
        },
      ],
    });

  /** Every slave of every control evaluates inside `[lo, hi]` across a dense sweep of the slider. */
  const sweep = (control: InkJointDescriptor, slaveId: string): Array<number | null> => {
    const slave = control.coupledJoints!.find((j) => j.id === slaveId)!;
    const [varName] = Object.keys(slave.paramControlIds);
    const [lo, hi] = control.limits!;
    const out: Array<number | null> = [];
    for (let i = 0; i <= 4000; i += 1) {
      out.push(
        evaluateJointDriveExpr(slave.driveExpr, { [varName!]: lo + ((hi - lo) * i) / 4000 }),
      );
    }
    return out;
  };

  it("never lets a limit excursion hide between the solver's coarse probes", () => {
    // A crank-rocker: rocker = 30 sin(theta), stop at +28 deg. The rocker crosses +28 only for
    // theta in (69, 111), which sits between doubling probes at 64 and 128.
    const [control] = coupledPair(
      { drive: "theta", value: 0, params: ["theta"], limits: [-180, 180] },
      { drive: "(* 30 (sin (deg->rad theta)))", value: 0, params: ["theta"], limits: [-25, 28] },
      [{ name: "theta", value: 0 }],
    );
    expect(control?.limits?.[0]).toBeCloseTo((Math.asin(-25 / 30) * 180) / Math.PI, 4);
    expect(control?.limits?.[1]).toBeCloseTo((Math.asin(28 / 30) * 180) / Math.PI, 4);
    for (const v of sweep(control!, "root/rocker")) {
      expect(v).not.toBeNull();
      expect(v!).toBeLessThanOrEqual(28 + 1e-6);
      expect(v!).toBeGreaterThanOrEqual(-25 - 1e-6);
    }
  });

  it("does not trust an affine fit near the default past a kink in the drive", () => {
    // Slope 1 near 0, slope 3 beyond theta = 30: the stop at 50 is reached at theta = 110/3.
    const [control] = coupledPair(
      { drive: "theta", value: 0, params: ["theta"], limits: [-180, 180] },
      { drive: "(max theta (* 3 (- theta 20)))", value: 0, params: ["theta"], limits: [-50, 50] },
      [{ name: "theta", value: 0 }],
    );
    expect(control?.limits?.[0]).toBeCloseTo(-50, 4);
    expect(control?.limits?.[1]).toBeCloseTo(110 / 3, 4);
  });

  it("keeps the slider inside the domain where every coupled slave is defined", () => {
    // Without declared limits the control offers +-180, but the rocker only exists for |theta| <= 60;
    // outside it the viewer could not pose the rocker and would leave it at home while the crank moves.
    const [control] = coupledPair(
      { drive: "theta", value: 0, params: ["theta"] },
      { drive: "(rad->deg (asin (/ theta 60)))", value: 0, params: ["theta"] },
      [{ name: "theta", value: 0 }],
    );
    expect(control?.controlKind).toBe("bounded");
    expect(control?.limits?.[0]).toBeCloseTo(-60, 4);
    expect(control?.limits?.[1]).toBeCloseTo(60, 4);
    expect(sweep(control!, "root/rocker").every((v) => v !== null)).toBe(true);
  });

  it("keeps multi-parameter joints inside their stops for every combination of controls", () => {
    // A differential wrist: pitch = (a + b) / 2 and roll = (a - b) / 2, each stopped at +-90.
    const controls = extractJointsFromCheckJson({
      ok: true,
      params: [
        { name: "a", value: 0 },
        { name: "b", value: 0 },
      ],
      assemblies: [
        {
          name: "root",
          instances: [
            body("motor-a", "motor", { joint: joint({ drive: "a", params: ["a"] }) }),
            body("motor-b", "motor", { joint: joint({ drive: "b", params: ["b"] }) }),
            body("pitch", "wrist", {
              joint: joint({ drive: "(/ (+ a b) 2)", params: ["a", "b"], limits: [-90, 90] }),
            }),
            body("roll", "hand", {
              joint: joint({
                axis: "x",
                drive: "(/ (- a b) 2)",
                params: ["a", "b"],
                limits: [-90, 90],
              }),
            }),
          ],
          relations: [
            { kind: "gear-mesh", pair: ["motor-a", "pitch"], clauses: [{ head: "couple" }] },
            { kind: "gear-mesh", pair: ["motor-b", "roll"], clauses: [{ head: "couple" }] },
          ],
        },
      ],
    });
    const a = controls.find((c) => c.name === "a")!;
    const b = controls.find((c) => c.name === "b")!;
    expect(a.limits && b.limits).toBeTruthy();
    for (const pa of a.limits!) {
      for (const pb of b.limits!) {
        expect(Math.abs((pa + pb) / 2)).toBeLessThanOrEqual(90 + 1e-6);
        expect(Math.abs((pa - pb) / 2)).toBeLessThanOrEqual(90 + 1e-6);
      }
    }
    // Not collapsed to a sliver: each motor still sweeps the full +-90.
    expect(a.limits![1] - a.limits![0]).toBeGreaterThanOrEqual(180 - 1e-6);
  });

  it("hands a differential wrist's own speed limits to the viewer, which holds both motors to them", () => {
    // pitch = (a + b) / 2 and roll = (a - b) / 2 may each turn 90°/s; each motor is rated 180°/s.
    const spinning = (fields: Record<string, unknown>) =>
      joint({ reads_t: true, speed_limits: [-180, 180], ...fields });
    const controls = JSON.parse(
      JSON.stringify(
        extractJointsFromCheckJson({
          ok: true,
          params: [
            { name: "a", value: 0 },
            { name: "b", value: 0 },
          ],
          assemblies: [
            {
              name: "root",
              instances: [
                body("motor-a", "motor", { joint: spinning({ drive: "a", params: ["a"] }) }),
                body("motor-b", "motor", { joint: spinning({ drive: "b", params: ["b"] }) }),
                body("pitch", "wrist", {
                  joint: spinning({
                    drive: "(/ (+ a b) 2)",
                    params: ["a", "b"],
                    speed_limits: [-90, 90],
                  }),
                }),
                body("roll", "hand", {
                  joint: spinning({
                    axis: "x",
                    drive: "(/ (- a b) 2)",
                    params: ["a", "b"],
                    speed_limits: [-90, 90],
                  }),
                }),
              ],
              relations: [
                { kind: "gear-mesh", pair: ["motor-a", "pitch"], clauses: [{ head: "couple" }] },
                { kind: "gear-mesh", pair: ["motor-b", "roll"], clauses: [{ head: "couple" }] },
              ],
            },
          ],
        }),
      ),
    ) as InkJointDescriptor[];
    const a = controls.find((c) => c.name === "a")!;
    const b = controls.find((c) => c.name === "b")!;
    // Alone, each motor may run at 180°/s: pitch and roll then turn their allowed 90°/s.
    for (const motor of [a, b]) {
      expect(motor).toMatchObject({ controlKind: "continuous", speedLimits: [-180, 180] });
      const coupled = new Map(motor.coupledJoints!.map((cj) => [cj.id, cj]));
      expect(coupled.get("root/pitch")?.speedLimits).toEqual([-90, 90]);
      expect(coupled.get("root/roll")?.speedLimits).toEqual([-90, 90]);
    }
    const pitch = a.coupledJoints!.find((cj) => cj.id === "root/pitch")!;
    const pitchOf = (values: Readonly<Record<string, number>>) =>
      evaluateJointDriveExpr(
        pitch.driveExpr,
        Object.fromEntries(
          Object.entries(pitch.paramControlIds).map(([name, id]) => [name, values[id] ?? 0]),
        ),
      )!;

    const dt = 0.1;
    const alone = advanceSpinningJoints(controls, {}, { [a.id]: true }, { [a.id]: 180 }, dt);
    expect(alone[a.id]).toBeCloseTo(18, 9);
    expect(pitchOf(alone)).toBeCloseTo(9, 9);
    // Together at full speed pitch would turn 18° in 0.1 s; both motors slow so it turns 9°.
    const both = advanceSpinningJoints(
      controls,
      {},
      { [a.id]: true, [b.id]: true },
      { [a.id]: 180, [b.id]: 180 },
      dt,
    );
    expect(both[a.id]).toBeCloseTo(9, 9);
    expect(both[b.id]).toBeCloseTo(9, 9);
    expect(pitchOf(both)).toBeCloseTo(90 * dt, 9);
  });

  it("fails safe, fast, when nested parameters double a drive's size at every level", () => {
    // Each level binds x = (+ x x) from its parent: 26 levels is a 67M-node drive by substitution.
    const depth = 26;
    const assemblies = Array.from({ length: depth }, (_, i) => ({
      name: `level-${i}`,
      params: i === 0 ? [] : [{ name: "x", value: "(+ x x)" }],
      instances:
        i + 1 < depth
          ? [asm("inner", `level-${i + 1}`)]
          : [
              body("crank", "crank", {
                joint: joint({ drive: "x", value: 2 ** (depth - 1), limits: [-1e9, 1e9] }),
              }),
              body("rocker", "rocker", { joint: joint({ drive: "(* 2 x)", value: 2 ** depth }) }),
            ],
      relations:
        i + 1 < depth
          ? []
          : [{ kind: "gear-mesh", pair: ["crank", "rocker"], clauses: [{ head: "couple" }] }],
    }));
    // Before the size guard this walked the whole tree on every slider probe and never finished.
    const controls = extractJointsFromCheckJson(
      { ok: true, params: [{ name: "x", value: 1 }], assemblies },
      "level-0",
    );
    expect(controls.filter((c) => c.coupledJoints)).toEqual([]);
  });

  it("honors a slave's speed limits even where its slope vanishes at the default pose", () => {
    // A crank at top dead centre (theta = 90): the piston's slope is zero there, yet it moves at
    // up to 100 * pi / 180 mm per degree elsewhere, so the crank may spin at most ~28.6 deg/s.
    const [control] = coupledPair(
      { drive: "theta", value: 90, params: ["theta"], speed_limits: [-360, 360] },
      {
        kind: "slide",
        axis: "x",
        drive: "(* 100 (sin (deg->rad theta)))",
        value: 100,
        params: ["theta"],
        speed_limits: [-50, 50],
      },
      [{ name: "theta", value: 90 }],
    );
    expect(control?.controlKind).toBe("continuous");
    const maxSlope = (100 * Math.PI) / 180;
    expect(control?.speedLimits?.[0]).toBeGreaterThanOrEqual(-50 / maxSlope - 1e-3);
    expect(control?.speedLimits?.[1]).toBeLessThanOrEqual(50 / maxSlope + 1e-3);
    expect(control?.speedLimits?.[1]).toBeGreaterThan(50 / maxSlope - 0.5);
  });
});

describe("pose controls inside their parameter's declared limits", () => {
  /** A `spin` param with limits -10..10, as `ink check` reports a pose-only driver. */
  const spin = { name: "spin", default: 0, value: 0, unit: "deg", limits: [-10, 10], live: "pose" };
  const lone = (fields: Record<string, unknown>, params: readonly unknown[] = [spin]) =>
    extractJointsFromCheckJson({
      ok: true,
      params,
      assemblies: [{ name: "root", instances: [body("dial", "p", { joint: joint(fields) })] }],
    })[0];

  it("holds an otherwise unrestricted turn to the values its driver may take", () => {
    // Before: the guessed default range let it pose at 45 where the kernel refuses spin = 45.
    expect(lone({ drive: "spin", value: 0, params: ["spin"] })).toMatchObject({
      controlKind: "bounded",
      limits: [-10, 10],
    });
    // In the joint's own values: a drive of twice the param reaches twice as far.
    expect(lone({ drive: "(* 2 spin)", value: 0, params: ["spin"] })).toMatchObject({
      limits: [-20, 20],
    });
    // Its own stops still narrow it further.
    expect(lone({ drive: "spin", value: 0, params: ["spin"], limits: [-5, 30] })).toMatchObject({
      limits: [-5, 10],
    });
    // Without declared limits it keeps the default range, as before.
    expect(
      lone({ drive: "spin", value: 0, params: ["spin"] }, [{ ...spin, limits: undefined }]),
    ).toMatchObject({ limits: [-180, 180] });
  });

  it("turns a continuous drive with finite parameter limits into a bounded slider", () => {
    // Spinning would carry `spin` past its limits within a turn.
    expect(
      lone({ drive: "spin", value: 0, params: ["spin"], speed_limits: [-90, 90] }),
    ).toMatchObject({ controlKind: "bounded", limits: [-10, 10], defaultSpeed: 0 });
    const [crank] = extractJointsFromCheckJson({
      ok: true,
      params: [spin],
      assemblies: [
        {
          name: "root",
          instances: [
            body("crank", "crank", {
              joint: joint({ drive: "spin", value: 0, params: ["spin"], speed_limits: [-90, 90] }),
            }),
            body("idler", "idler", {
              joint: joint({ drive: "(* -1 spin)", value: 0, params: ["spin"] }),
            }),
          ],
          relations: [
            { kind: "gear-mesh", pair: ["crank", "idler"], clauses: [{ head: "couple" }] },
          ],
        },
      ],
    });
    expect(crank).toMatchObject({ controlKind: "bounded", limits: [-10, 10] });
  });

  it("intersects a geared pair's travel with its driver's limits in parameter coordinates", () => {
    // The idler turns at -2x and could go to +-90 on its own stops: spin must stay in -10..10.
    const [pair] = extractJointsFromCheckJson({
      ok: true,
      params: [spin],
      assemblies: [
        {
          name: "root",
          instances: [
            body("pinion", "pinion", {
              joint: joint({ drive: "spin", value: 0, params: ["spin"] }),
            }),
            body("idler", "idler", {
              joint: joint({ drive: "(* -2 spin)", value: 0, params: ["spin"], limits: [-90, 90] }),
            }),
          ],
          relations: [
            { kind: "gear-mesh", pair: ["pinion", "idler"], clauses: [{ head: "couple" }] },
          ],
        },
      ],
    });
    expect(pair).toMatchObject({ controlKind: "bounded", limits: [-10, 10] });
    // The idler's own stops narrow tighter than the param's when they bind first.
    const [tight] = extractJointsFromCheckJson({
      ok: true,
      params: [spin],
      assemblies: [
        {
          name: "root",
          instances: [
            body("pinion", "pinion", {
              joint: joint({ drive: "spin", value: 0, params: ["spin"] }),
            }),
            body("idler", "idler", {
              joint: joint({ drive: "(* -2 spin)", value: 0, params: ["spin"], limits: [-8, 8] }),
            }),
          ],
          relations: [
            { kind: "gear-mesh", pair: ["pinion", "idler"], clauses: [{ head: "couple" }] },
          ],
        },
      ],
    });
    expect(tight?.limits).toEqual([-4, 4]);
  });
});

describe("geometry parameters on the wire", () => {
  it("carries canonical bounds, defaults and cases unrounded: only labels round", () => {
    const third = 1 / 3;
    const [fraction, narrow, picked] = extractParamsFromCheckJson({
      params: [
        { name: "gap", value: 0.5, limits: [third, 2 / 3], unit: "mm", live: "sweep" },
        { name: "trim", value: 1 + 1e-12, limits: [1, 1 + 3e-12], unit: "mm", live: "sweep" },
        { name: "ratio", value: third, cases: [third, 2 / 3, 1], live: "rebuild" },
      ],
    });
    // Rounded to 0.333333333, the lower stop lay below the kernel's 1/3 and refused every sweep.
    expect(fraction?.limits).toEqual([third, 2 / 3]);
    expect(fraction!.limits[0]).toBeGreaterThanOrEqual(third);
    // A very narrow range keeps both ends and its default apart.
    expect([narrow?.defaultValue, narrow?.limits]).toEqual([1 + 1e-12, [1, 1 + 3e-12]]);
    expect(narrow!.limits[1]).toBeGreaterThan(narrow!.limits[0]);
    expect([picked?.defaultValue, picked?.cases]).toEqual([third, [third, 2 / 3, 1]]);
  });
});

describe("readJointsModelState", () => {
  it("accepts only an absolute .ink file and reads target and bundle revision", () => {
    expect(
      readJointsModelState(
        JSON.stringify({ fileAbs: "/robots/bot.ink", target: "root", bundleRevision: 7 }),
      ),
    ).toEqual({ fileAbs: "/robots/bot.ink", target: "root", bundleRevision: 7 });
    expect(readJointsModelState({ fileAbs: "bot.ink" }).fileAbs).toBeNull();
    expect(readJointsModelState({ fileAbs: "/robots/bot.step" }).fileAbs).toBeNull();
    expect(readJointsModelState("not json")).toEqual({
      fileAbs: null,
      target: null,
      bundleRevision: null,
    });
  });
});

describe("makeJointsLoader", () => {
  const okRun = (stdout: unknown): CliRun => ({
    code: 0,
    stdout: JSON.stringify(stdout),
    stderr: "",
    timedOut: false,
  });

  const fixture = () => {
    const dir = makeTempDir();
    const fileAbs = NodePath.join(dir, "robot.ink");
    NodeFS.writeFileSync(fileAbs, "(assembly root)\n", "utf8");
    const calls: Array<{ cli: string; args: readonly string[]; cwd: string; timeoutMs: number }> =
      [];
    let next: CliRun = okRun(SHOOTER_CHECK);
    const runCheck: RunCli = async (cli, args, options) => {
      calls.push({ cli, args, cwd: options.cwd, timeoutMs: options.timeoutMs });
      return next;
    };
    return {
      dir,
      fileAbs,
      calls,
      runCheck,
      setNext: (run: CliRun) => {
        next = run;
      },
    };
  };

  it("runs `ink check --load --imports` once per model revision and serves repeats from cache", async () => {
    const f = fixture();
    const loader = makeJointsLoader({ runCheck: f.runCheck });
    const state = { fileAbs: f.fileAbs, target: "root", bundleRevision: 3 };

    const first = await loader.load({ state, inkBin: "/bin/ink" });
    expect(first).toMatchObject({ ok: true, file: f.fileAbs, bundleRevision: 3 });
    expect(first.joints.map((j) => j.id)).toEqual([
      "root/sh",
      "root/sh/c",
      "root/sh/hood",
      "root/fly",
    ]);
    expect(f.calls).toEqual([
      {
        cli: "/bin/ink",
        args: ["check", f.fileAbs, "--load", "--imports"],
        cwd: f.dir,
        timeoutMs: 10_000,
      },
    ]);

    const [again, concurrent] = await Promise.all([
      loader.load({ state, inkBin: "/bin/ink" }),
      loader.load({ state, inkBin: "/bin/ink" }),
    ]);
    expect(again).toBe(first);
    expect(concurrent).toBe(first);
    expect(f.calls).toHaveLength(1);

    await loader.load({ state: { ...state, bundleRevision: 4 }, inkBin: "/bin/ink" });
    expect(f.calls).toHaveLength(2);
    expect(loader.cacheSize()).toBe(2);
  });

  it("keys on the engine's source fingerprint, so a rebuild of unchanged sources reuses the check", async () => {
    const f = fixture();
    const loader = makeJointsLoader({ runCheck: f.runCheck });
    const state = { fileAbs: f.fileAbs, target: null, bundleRevision: 3, sourceFingerprint: "aa" };
    const first = await loader.load({ state, inkBin: "/bin/ink" });
    expect(await loader.load({ state: { ...state, bundleRevision: 9 }, inkBin: "/bin/ink" })).toBe(
      first,
    );
    expect(f.calls).toHaveLength(1);
    await loader.load({ state: { ...state, sourceFingerprint: "bb" }, inkBin: "/bin/ink" });
    expect(f.calls).toHaveLength(2);
    expect(readJointsModelState({ fileAbs: f.fileAbs, sourceFingerprint: "cc" })).toMatchObject({
      sourceFingerprint: "cc",
    });
  });

  it("never caches a check that read a save newer than its fingerprint", async () => {
    const f = fixture();
    // The save lands after the engine reported fingerprint "aa" but before the check read the file.
    let saves = 1;
    const runCheck: RunCli = async (cli, args, options) => {
      if (saves-- > 0) NodeFS.utimesSync(f.fileAbs, 1_000, 2_000_000);
      return f.runCheck(cli, args, options);
    };
    const loader = makeJointsLoader({ runCheck });
    const state = { fileAbs: f.fileAbs, target: null, bundleRevision: 3, sourceFingerprint: "aa" };
    await loader.load({ state, inkBin: "/bin/ink" });
    await vi.waitFor(() => expect(loader.cacheSize()).toBe(0));
    // Asked again for "aa", it checks afresh; with nothing saved meanwhile, that answer stays.
    await loader.load({ state, inkBin: "/bin/ink" });
    expect(f.calls).toHaveLength(2);
    await loader.load({ state, inkBin: "/bin/ink" });
    expect(f.calls).toHaveLength(2);
  });

  it("stops a check once every request waiting on it has gone, and runs it afresh next time", async () => {
    const f = fixture();
    const signals: AbortSignal[] = [];
    let finish: (() => void) | null = null;
    const runCheck: RunCli = (_cli, _args, options) =>
      new Promise((resolve) => {
        signals.push(options.signal!);
        finish = () => resolve(okRun(SHOOTER_CHECK));
        options.signal!.addEventListener("abort", () =>
          resolve({ code: null, stdout: "", stderr: "", timedOut: false }),
        );
      });
    const loader = makeJointsLoader({ runCheck });
    const state = { fileAbs: f.fileAbs, target: null, bundleRevision: 1, sourceFingerprint: "aa" };
    const a = new AbortController();
    const b = new AbortController();
    const first = loader.load({ state, inkBin: "/bin/ink", signal: a.signal });
    const second = loader.load({ state, inkBin: "/bin/ink", signal: b.signal });
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    a.abort();
    expect(signals[0]!.aborted).toBe(false);
    b.abort();
    expect(signals[0]!.aborted).toBe(true);
    expect((await first).ok).toBe(false);
    expect((await second).ok).toBe(false);
    expect(loader.cacheSize()).toBe(0);

    const again = loader.load({ state, inkBin: "/bin/ink", signal: new AbortController().signal });
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    finish!();
    expect((await again).ok).toBe(true);
    expect(loader.cacheSize()).toBe(1);
  });

  it("answers an empty success when no model is open", async () => {
    const f = fixture();
    const loader = makeJointsLoader({ runCheck: f.runCheck });
    expect(await loader.load({ state: null, inkBin: "/bin/ink" })).toEqual({
      ok: true,
      file: null,
      bundleRevision: null,
      joints: [],
    });
    expect(f.calls).toHaveLength(0);
  });

  it("degrades gracefully without the ink CLI, on check errors, timeouts and garbage output", async () => {
    const f = fixture();
    const loader = makeJointsLoader({ runCheck: f.runCheck, timeoutMs: 250 });
    const state = { fileAbs: f.fileAbs, target: null, bundleRevision: 1 };

    const noCli = await loader.load({ state, inkBin: null });
    expect(noCli).toMatchObject({ ok: false, file: f.fileAbs, bundleRevision: 1, joints: [] });
    expect(noCli.error).toContain("ink CLI");

    f.setNext({
      code: 1,
      stdout: JSON.stringify({ ok: false, error: { message: "unknown top-level form 'gravity'" } }),
      stderr: "",
      timedOut: false,
    });
    expect(await loader.load({ state, inkBin: "/bin/ink" })).toMatchObject({
      ok: false,
      error: "unknown top-level form 'gravity'",
    });

    f.setNext({ code: null, stdout: "", stderr: "", timedOut: true });
    expect((await loader.load({ state, inkBin: "/bin/ink" })).error).toContain(
      "timed out after 250 ms",
    );

    f.setNext(cliRun("panic", 2, "thread main panicked\nboom"));
    expect(await loader.load({ state, inkBin: "/bin/ink" })).toMatchObject({
      ok: false,
      error: "thread main panicked boom",
    });

    const throwing = makeJointsLoader({
      runCheck: async () => {
        throw new Error("spawn EACCES");
      },
    });
    expect(await throwing.load({ state, inkBin: "/bin/ink" })).toMatchObject({
      ok: false,
      error: "spawn EACCES",
    });

    // Failures are never cached: the next request re-runs the check and recovers.
    expect(loader.cacheSize()).toBe(0);
    f.setNext(okRun(SHOOTER_CHECK));
    expect((await loader.load({ state, inkBin: "/bin/ink" })).ok).toBe(true);
    expect(f.calls).toHaveLength(4);
  });
});

/**
 * Top-level params as `ink check` classes them for the viewer (`live`), with `lift` driving the
 * `arm` slide as well as shapes, so it reaches both a joint and geometry.
 */
const LIVE_PARAMS_CHECK = {
  ok: true,
  params: [
    {
      name: "wall",
      default: 2,
      value: 2,
      unit: "mm",
      limits: [1.2, 4],
      live: "sweep",
      source: { file: "/m/live.ink", line: 2, col: 13, text: "2mm" },
    },
    { name: "spin", default: 30, value: 30, unit: "deg", live: "pose" },
    { name: "n", default: 2, value: 2, live: "rebuild", live_why: "/m/live.ink:9:3: (range n)" },
    { name: "gap", default: 1, value: 1, unit: "mm", live: "claims" },
    { name: "tag", default: "Ada", value: "Ada", live: "rebuild", live_why: "a text param" },
    { name: "lift", default: 40, value: 40, unit: "mm", tol: [39, 41], live: "sweep" },
    { name: "tilt", default: 15, value: 15, unit: "deg", live: "sweep" },
    // Kestrel's "follow the cycle" stroke: unitless, whole default, yet a continuous sweep.
    { name: "extend", default: -1, value: -1, live: "sweep" },
    {
      name: "zero",
      default: 0,
      value: 0,
      unit: "mm",
      live: "rebuild",
      live_why: "a solve reads it",
    },
    { name: "mode", default: 0, value: 0, cases: [0, 1, 2], live: "rebuild", live_why: "x" },
    {
      name: "given",
      default: 3,
      value: 5,
      unit: "mm",
      written: 3,
      set_at: "/m/outer.ink:4:3",
      live: "rebuild",
    },
    { name: "density", default: null, value: null, derived: "measured where a mass is read" },
    // A kernel from before live classes: no slider, as before.
    { name: "legacy", default: 3, value: 3, unit: "mm" },
  ],
  assemblies: [
    {
      name: "root",
      instances: [
        body("arm", "p", {
          joint: joint({ kind: "slide", drive: "lift", value: 40, params: ["lift"] }),
        }),
        body("wrist", "p", { joint: joint({ drive: "spin", value: 30, params: ["spin"] }) }),
      ],
    },
  ],
};

describe("extractParamsFromCheckJson", () => {
  it("gives sweep and rebuild params sliders and leaves pose, claims, text, given and measured ones out", () => {
    const params = extractParamsFromCheckJson(LIVE_PARAMS_CHECK);
    expect(params.map((p) => [p.name, p.live])).toEqual([
      ["wall", "sweep"],
      ["n", "rebuild"],
      ["lift", "sweep"],
      ["tilt", "sweep"],
      ["extend", "sweep"],
      ["zero", "rebuild"],
      ["mode", "rebuild"],
    ]);
    const byName = new Map(params.map((p) => [p.name, p]));
    expect(byName.get("wall")).toEqual({
      name: "wall",
      label: "Wall",
      unit: "mm",
      defaultValue: 2,
      limits: [1.2, 4],
      limitsDeclared: true,
      step: 0.005,
      live: "sweep",
      source: { file: "/m/live.ink", line: 2, col: 13, text: "2mm" },
    });
    // A count moves in whole steps and says where it was read at load.
    expect(byName.get("n")).toMatchObject({
      unit: null,
      limits: [0, 4],
      limitsDeclared: false,
      step: 1,
      why: "/m/live.ink:9:3: (range n)",
    });
    expect(byName.get("n")).not.toHaveProperty("source");
  });

  it("derives a range around the file's value when none is declared", () => {
    const byName = new Map(extractParamsFromCheckJson(LIVE_PARAMS_CHECK).map((p) => [p.name, p]));
    // Zero to twice a length, stretched over its tolerance band.
    expect(byName.get("lift")).toMatchObject({ limits: [0, 80], step: 0.2 });
    // An angle turns a whole revolution.
    expect(byName.get("tilt")).toMatchObject({ limits: [-180, 180], step: 0.5 });
    // A negative stroke reaches twice as far the other way, in fine steps: it sweeps smoothly.
    expect(byName.get("extend")).toMatchObject({ limits: [-2, 0], step: 0.005, unit: null });
    expect(byName.get("zero")).toMatchObject({ limits: [-1, 1], step: 0.005 });
    // Cases widen the range and become the control.
    expect(byName.get("mode")).toMatchObject({ limits: [-1, 2], step: 1, cases: [0, 1, 2] });
    // A declared range always holds the file's value.
    const [outside] = extractParamsFromCheckJson({
      params: [{ name: "w", value: 5, unit: "mm", limits: [1, 4], live: "sweep" }],
    });
    expect(outside).toMatchObject({ limits: [1, 5], limitsDeclared: true });
    // Only a rebuild says why; a sweep's site is not a reason.
    expect(
      extractParamsFromCheckJson({
        params: [{ name: "w", value: 2, live: "sweep", live_why: "ignored" }],
      })[0],
    ).not.toHaveProperty("why");
  });

  it("ignores malformed input", () => {
    expect(extractParamsFromCheckJson(null)).toEqual([]);
    expect(extractParamsFromCheckJson({ params: "nope" })).toEqual([]);
    expect(
      extractParamsFromCheckJson({
        params: [
          null,
          { value: 1, live: "sweep" },
          { name: "", value: 1, live: "sweep" },
          { name: "nan", value: Number.NaN, live: "sweep" },
          { name: "odd", value: 1, live: "teleport" },
          { name: "twice", value: 1, live: "sweep", limits: [3, 2], source: { file: "/x" } },
          { name: "twice", value: 9, live: "rebuild" },
        ],
      }),
    ).toEqual([
      {
        name: "twice",
        label: "Twice",
        unit: null,
        defaultValue: 1,
        limits: [0, 2],
        limitsDeclared: false,
        step: 0.005,
        live: "sweep",
      },
    ]);
  });
});

describe("extractParamsFromCheckJson targets", () => {
  // As `ink check --load` names them: each sweep or pose param, the targets whose drawing it moves.
  const TARGETED_CHECK = {
    params: [
      { name: "a-wall", value: 2, limits: [1, 4], live: "sweep", targets: ["plate", "a"] },
      { name: "b-wall", value: 2, limits: [1, 4], live: "sweep", targets: ["block", "b"] },
      { name: "b-lift", value: 0, live: "sweep", targets: ["b"] },
      { name: "idle", value: 1, live: "sweep", targets: [] },
      // A rebuild, or a kernel from before `targets`, names none: it keeps its slider everywhere.
      { name: "n", value: 3, live: "rebuild" },
      { name: "legacy", value: 5, unit: "mm", live: "sweep" },
    ],
  };
  const names = (target: string | null) =>
    extractParamsFromCheckJson(TARGETED_CHECK, new Map(), target).map((p) => p.name);

  it("offers a slider only for what moves the viewed target", () => {
    expect(names("a")).toEqual(["a-wall", "n", "legacy"]);
    expect(names("b")).toEqual(["b-wall", "b-lift", "n", "legacy"]);
    expect(names("block")).toEqual(["b-wall", "n", "legacy"]);
  });

  it("leaves out the insides of a bought part, unless that part is the model", () => {
    const at = (file: string) => ({ file, line: 1, col: 1, text: "40" });
    const bought = "/app/ink/catalog/parts/nema/LDO-42STH40.ink";
    const offered = (params: readonly object[]) =>
      extractParamsFromCheckJson({ params }).map((p) => p.name);
    const dimension = { value: 40, live: "rebuild" };
    expect(
      offered([
        { ...dimension, name: "idler-y", source: at("/home/me/drive/drive.ink") },
        { ...dimension, name: "frame.width", source: at("/home/me/drive/frame.ink") },
        { ...dimension, name: "own.width", source: at("/home/me/drive/parts/own.ink") },
        { ...dimension, name: "motor.body-length", source: at(bought) },
        { ...dimension, name: "pin.length", source: at("C:\\Ink\\catalog\\parts\\pin\\p.ink") },
      ]),
    ).toEqual(["idler-y", "frame.width", "own.width"]);
    expect(offered([{ ...dimension, name: "body-length", source: at(bought) }])).toEqual([
      "body-length",
    ]);
  });

  it("filters nothing when no target is in view", () => {
    const all = ["a-wall", "b-wall", "b-lift", "idle", "n", "legacy"];
    expect(names(null)).toEqual(all);
    expect(extractParamsFromCheckJson(TARGETED_CHECK).map((p) => p.name)).toEqual(all);
  });

  it("filters by the target the engine is showing", async () => {
    const dir = makeTempDir();
    const fileAbs = NodePath.join(dir, "two.ink");
    NodeFS.writeFileSync(fileAbs, "(assembly a)\n(assembly b)\n", "utf8");
    const loader = makeJointsLoader({
      runCheck: async () => ({
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          assemblies: [{ name: "a" }, { name: "b" }],
          ...TARGETED_CHECK,
        }),
        stderr: "",
        timedOut: false,
      }),
    });
    const load = async (target: string | null) =>
      (
        await loader.load({ state: { fileAbs, target, bundleRevision: 1 }, inkBin: "/bin/ink" })
      ).params?.map((p) => p.name);
    expect(await load("b")).toEqual(["b-wall", "b-lift", "n", "legacy"]);
    expect(await load("a")).toEqual(["a-wall", "n", "legacy"]);
    expect(await load(null)).toEqual(["a-wall", "b-wall", "b-lift", "idle", "n", "legacy"]);
  });
});

describe("makeJointsLoader params", () => {
  it("answers geometry params beside the joints, linking each to the joints it also poses", async () => {
    const dir = makeTempDir();
    const fileAbs = NodePath.join(dir, "live.ink");
    NodeFS.writeFileSync(fileAbs, "(assembly root)\n", "utf8");
    const runs: Array<readonly string[]> = [];
    const loader = makeJointsLoader({
      runCheck: async (_cli, args) => {
        runs.push(args);
        return { code: 0, stdout: JSON.stringify(LIVE_PARAMS_CHECK), stderr: "", timedOut: false };
      },
    });
    const answer = await loader.load({
      state: { fileAbs, target: null, bundleRevision: 2 },
      inkBin: "/bin/ink",
    });
    expect(runs).toEqual([["check", fileAbs, "--load", "--imports"]]);
    // A pose-only param stays a joint control; `lift` keeps its joint row and its slider.
    expect(answer.joints.map((j) => j.id)).toEqual(["root/arm", "root/wrist"]);
    const params = new Map(answer.params!.map((p) => [p.name, p]));
    expect(params.get("lift")?.joints).toEqual(["root/arm"]);
    expect(params.get("wall")).not.toHaveProperty("joints");
    expect(params.has("spin")).toBe(false);

    // A kernel that classes no params answers exactly as before.
    const legacy = makeJointsLoader({
      runCheck: async () => ({
        code: 0,
        stdout: JSON.stringify(SHOOTER_CHECK),
        stderr: "",
        timedOut: false,
      }),
    });
    const before = await legacy.load({
      state: { fileAbs, target: "root", bundleRevision: 3 },
      inkBin: "/bin/ink",
    });
    expect(before).not.toHaveProperty("params");
  });
});
