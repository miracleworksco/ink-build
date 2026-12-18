// oxlint-disable effecttsgo/node-builtin-import -- Temp model files for loader cache keys.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import type { CliRun, RunCli } from "./inkUtil.ts";
import {
  extractJointsFromCheckJson,
  humanizeJointName,
  makeJointsLoader,
  readJointsModelState,
  type InkJointDescriptor,
} from "./joints.ts";
import { createTempDirTracker } from "./testHelpers.ts";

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

    f.setNext({ code: 2, stdout: "panic", stderr: "thread main panicked\nboom", timedOut: false });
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
