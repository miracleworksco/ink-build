// oxlint-disable effecttsgo/node-builtin-import -- Reads real `ink require` JSON fixtures and edits a temp model mid-run.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "@effect/vitest";

import type { CliRun, RunCli } from "./inkUtil.ts";
import { inkSourceIdentity } from "./inkUtil.ts";
import { PREVIEWING_ANSWER, type OverlayContext } from "./overlays.ts";
import {
  makeRequirementsBridge,
  parseRequirementsReport,
  type InkRequirementsReport,
} from "./requirements.ts";
import { cliRun, createTempDirTracker, writeTestFile } from "./testHelpers.ts";

/**
 * Producer-faithful `ink require --json` output (absolute paths trimmed), captured from the
 * miracleworks kernel examples and the CoreXY catalog assembly with `INK_PATH` set to its catalog.
 */
const fixture = (name: string): string =>
  NodeFS.readFileSync(NodePath.join(import.meta.dirname, "fixtures", "require", name), "utf8");

const parsedFixture = (name: string): InkRequirementsReport => {
  const report = parseRequirementsReport(JSON.parse(fixture(name)));
  if (!report) throw new Error(`${name} did not parse`);
  return report;
};

/** True only for an answer a user may read as "everything proven". */
const blanketPass = (report: InkRequirementsReport) =>
  report.allYes === true &&
  report.allProven === true &&
  !report.stopped &&
  report.yesAtOneValue.length === 0 &&
  report.notCheckedHere.length === 0 &&
  report.importedNotRun === 0 &&
  report.casesNotAllowed === 0 &&
  report.casesNotLoaded === 0 &&
  report.requirements.every((item) => item.leftOut.length === 0);

describe("parseRequirementsReport", () => {
  it("keeps the actual failing time and never locates an alternate case on the open model", () => {
    const row = {
      name: "gap",
      verdict: "no",
      detail: "t = 0.453125",
      claim: "(disjoint a b)",
      witness: [1, 2, 3],
      at_witness: [["root/post"], ["root/tip"]],
      params: { t: 0.453125 },
    };
    const report = parseRequirementsReport({
      requirements: [
        { ...row, witness_on_inputs: true },
        { ...row, witness_on_inputs: false, detail: "case pitch = 2" },
      ],
    });
    expect(report?.requirements[0]).toMatchObject({
      detail: "t = 0.453125\n(disjoint a b)",
      witnessT: 0.453125,
      atWitnessParts: ["root/post", "root/tip"],
    });
    expect(report?.requirements[1]).toMatchObject({
      witnessT: null,
      witness: null,
      atWitnessParts: [],
    });
  });

  it("reads build-order.ink: four yes and one proven no with its witness", () => {
    const report = parsedFixture("build-order.json");
    expect(report.counts).toEqual({ yes: 4, no: 1 });
    expect(report.allYes).toBe(false);
    expect(report.allProven).toBe(false);
    expect(report.paramSpans).toEqual({ out: [0, 1] });
    expect(report.requirements.map((item) => [item.name, item.verdict, item.strength])).toEqual([
      ["block", "yes", "proven"],
      ["short-screw", "yes", "proven to its accuracy"],
      ["short-screw-into-block", "yes", "proven"],
      ["long-screw", "yes", "proven to its accuracy"],
      ["long-screw-into-block", "no", "proven"],
    ]);
    const accurate = report.requirements[1]!;
    expect(accurate.accuracy).toBe(0.05);
    expect(accurate.covers).toEqual({ out: "every value" });
    expect(accurate.paramSpans).toEqual({ out: [0, 1] });

    const failed = report.requirements[4]!;
    expect(failed.witness?.map((value) => Number(value.toFixed(3)))).toEqual([3.295, 0.317, 7.097]);
    expect(failed.atWitnessParts).toEqual(["built/block"]);
    expect(failed.depth).toBeCloseTo(1.175, 3);
    expect(failed.detail).toMatch(/^\(disjoint path-3/);
    expect(failed.source).toBe("examples/build-order.ink:40");
    expect(blanketPass(report)).toBe(false);
  });

  it("keeps a run that hit its time limit as stopped, never a pass", () => {
    const report = parsedFixture("desk-lamp-stopped.json");
    expect(report.stopped).toBe(true);
    expect(report.counts).toEqual({ yes: 1, stopped: 10 });
    const stopped = report.requirements.filter((item) => item.verdict === "stopped");
    expect(stopped).toHaveLength(10);
    expect(stopped[0]?.strength).toBeNull();
    expect(stopped[0]?.accuracy).toBeNull();
    expect(stopped[0]?.detail).toBe("the call's time limit passed");
    expect(report.paramSpans).toEqual({ swing: [0, 360] });
    expect(blanketPass(report)).toBe(false);
  });

  it("reads the CoreXY motor ratings as estimates at one sampled pose", () => {
    const report = parsedFixture("corexy-motors.json");
    expect(report.allYes).toBe(false);
    expect(report.allProven).toBe(false);
    expect(report.importedNotRun).toBe(172);
    expect(report.yesAtOneValue).toEqual(["xy-motorA-within-ratings", "xy-motorB-within-ratings"]);
    expect(report.notCheckedHere).toHaveLength(1);
    expect(report.notCheckedHere[0]).toMatch(/^PLACEMENT NOT CHECKED: /);
    const motors = report.requirements.filter((item) => item.name.startsWith("xy-motor"));
    expect(motors.map((item) => [item.verdict, item.strength, item.covers])).toEqual([
      ["yes", "estimated", { t: "one value" }],
      ["yes", "estimated", { t: "one value" }],
    ]);
    expect(motors[0]?.headline).toMatch(/^INCOMPLETE: /);
    expect(motors[0]?.leftOut[0]).toMatch(/^a mass that did not settle: root\/xy\/beltA/);
    expect(motors[0]?.witness).toBeNull();
    expect(blanketPass(report)).toBe(false);
  });

  it("keeps a sampled pose's numeric cover and reads tSpan from t_span or the t span", () => {
    const sampled = parseRequirementsReport({
      all_yes: true,
      all_proven: false,
      counts: { yes: 1 },
      yes_at_one_value: ["swung-stands"],
      t_span: [0, 2],
      requirements: [
        {
          name: "swung-stands",
          verdict: "yes",
          strength: "estimated",
          covers: { swing: 1 },
          witness: [1, Number.NaN, 2],
          at_witness: [[], ["", "a"], ["a", "b"]],
        },
      ],
    });
    expect(sampled?.tSpan).toEqual([0, 2]);
    expect(sampled?.requirements[0]?.covers).toEqual({ swing: "1" });
    expect(sampled?.requirements[0]?.witness).toBeNull();
    expect(sampled?.requirements[0]?.atWitnessParts).toEqual(["a", "b"]);
    expect(sampled && blanketPass(sampled)).toBe(false);
    expect(
      parseRequirementsReport({ param_spans: { t: [0, 1] }, requirements: [] })?.tSpan,
    ).toEqual([0, 1]);
    expect(parseRequirementsReport({ ok: false, error: "no file" })).toBeNull();
  });

  it("reads cases_not_allowed, cases_not_loaded, and nothing_required so omitted cases never pass", () => {
    const omitted = parseRequirementsReport({
      all_yes: true,
      all_proven: true,
      counts: { yes: 1 },
      cases: [{ mode: 1 }, { mode: 2 }],
      cases_not_allowed: [{ case: { maxlen: 1 }, why: "out of range" }],
      cases_not_loaded: [{ n: { case: 2 } }],
      requirements: [{ name: "r1", verdict: "yes", strength: "proven", left_out: ["belt mass"] }],
    });
    expect(omitted?.casesNotAllowed).toBe(1);
    expect(omitted?.caseParameters).toEqual(["mode", "n", "maxlen"]);
    expect(omitted?.casesNotLoaded).toBe(1);
    expect(omitted && blanketPass(omitted)).toBe(false);

    const empty = parseRequirementsReport({
      all_yes: null,
      all_proven: null,
      counts: {},
      nothing_required: "nothing was asked",
      requirements: [],
    });
    expect(empty?.nothingRequired).toBe(true);
  });
});

const { makeTempDir, cleanup } = createTempDirTracker("ink-require-");
afterEach(cleanup);

/** `ink interfere` over a motion with one clash, as it prints it. */
const MOTION_CLASH = {
  verdict: "failed",
  verification_scope: { instances: 2, target: null, t_span: [0, 1] },
  sources: "fp-4",
  pairs: [
    { status: "holds", pair: ["shuttle", "rail"] },
    { status: "fails", depth: 0.31, t: 0.5, pair: ["shuttle", "obstacle"] },
  ],
};

function setup(
  stdout = fixture("build-order.json"),
  code = 3,
  options: {
    readonly sourceFingerprint?: string | null;
    readonly checkSources?: string;
    readonly hasCases?: boolean;
  } = {},
) {
  const dir = makeTempDir();
  const fileAbs = NodePath.join(dir, "model.ink");
  NodeFS.writeFileSync(fileAbs, "(part p (box 1 1 1))\n");
  const sourceFingerprint =
    options.sourceFingerprint === undefined ? "fp-4" : options.sourceFingerprint;
  const ctx: OverlayContext = {
    inkCli: "/bin/ink",
    project: dir,
    fileAbs,
    bundleRevision: 4,
    engineInstance: 1,
    instanceId: "engine-a",
    sourceFingerprint,
    target: null,
    sourceIdentity: inkSourceIdentity(fileAbs),
  };
  const calls: Array<{ readonly args: readonly string[]; readonly env?: NodeJS.ProcessEnv }> = [];
  let during: (() => void) | null = null;
  let currentCheckSources = options.checkSources ?? sourceFingerprint ?? "";
  const runCli: RunCli = async (_cli, args, runOptions) => {
    calls.push({ args, ...(runOptions.env ? { env: runOptions.env } : {}) });
    if (args[0] === "check") {
      return {
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          sources: currentCheckSources,
          has_cases: options.hasCases,
        }),
        stderr: "",
        timedOut: false,
      } satisfies CliRun;
    }
    during?.();
    return { code, stdout, stderr: "", timedOut: false } satisfies CliRun;
  };
  return {
    dir,
    ctx,
    calls,
    runCli,
    setCheckSources: (next: string) => {
      currentCheckSources = next;
    },
    duringRun: (edit: () => void) => {
      during = edit;
    },
  };
}

describe("makeRequirementsBridge", () => {
  it("lets the engine track alternate files and rejects an edit with the same scene", async () => {
    const stdout = JSON.stringify({
      sources: "fp-4",
      case_sources: { "limit.json": "abc" },
      requirements: [],
    });
    const { ctx, runCli, calls } = setup(stdout, 0, { hasCases: true });
    const scene = { ...ctx, caseRevision: 3 };
    const bridge = makeRequirementsBridge({ runCli });
    const check = (caseRevision: number) =>
      bridge.run(
        scene,
        async () => ({ ...scene, caseRevision }),
        "require",
        async (request) => {
          expect(request.subpath).toBe("/checks/require");
          expect(JSON.parse(String(request.body))).toEqual({
            instanceId: "engine-a",
            bundleRevision: 4,
            caseRevision: 3,
          });
          return {
            status: 200,
            contentType: "application/json",
            body: new TextEncoder().encode(stdout),
          };
        },
      );
    expect(await check(3)).toMatchObject({ status: 200, body: { scene: { caseRevision: 3 } } });
    expect((await check(4)).status).toBe(409);
    expect(calls.every((call) => call.args[0] === "check")).toBe(true);
    expect((await bridge.run(ctx, async () => ctx)).status).toBe(501);
  });

  it("runs no file check on a preview of other values, and drops one a preview began during", async () => {
    const { ctx, calls, runCli } = setup(JSON.stringify(MOTION_CLASH), 3);
    const scene = { ...ctx, target: "root", timeSpan: [0, 1] as const, previewing: null };
    const bridge = makeRequirementsBridge({ runCli });
    // The wall previewed at 6: `ink interfere` would clear the file's wall of 4 instead.
    const previewed = { ...scene, previewing: JSON.stringify([{ wall: 6 }, null, null]) };
    for (const kind of ["motion", "require"] as const) {
      const refused = await bridge.run(previewed, async () => previewed, kind);
      expect(refused).toMatchObject({ status: 409, body: { error: PREVIEWING_ANSWER } });
    }
    expect(calls).toEqual([]);
    // A preview that began while the file's motion was checked: the answer is dropped.
    const raced = await bridge.run(scene, async () => previewed, "motion");
    expect(raced.status).toBe(409);
    expect((await bridge.run(scene, async () => scene, "motion")).status).toBe(200);
  });

  it("checks the displayed target's motion separately from requirements and rejects a superseded sweep", async () => {
    const { ctx, calls, runCli } = setup(JSON.stringify(MOTION_CLASH), 3);
    const scene = { ...ctx, target: "root", timeSpan: [0, 1] as const };
    const bridge = makeRequirementsBridge({ runCli });
    const motion = bridge.run(scene, async () => scene, "motion");
    const requirements = bridge.run(scene, async () => scene);
    expect(await motion).toMatchObject({
      status: 200,
      body: {
        scene: { target: "root" },
        report: {
          verdict: "failed",
          span: [0, 1],
          pair: ["shuttle", "obstacle"],
          time: 0.5,
        },
      },
    });
    expect((await requirements).status).toBe(422);
    expect(calls.map((c) => c.args)).toContainEqual([
      "interfere",
      "--timeout",
      "150",
      "--target",
      "root",
      "--t-span",
      "0:1",
      "--",
      ctx.fileAbs,
    ]);
    const stale = await bridge.run(scene, async () => ({ ...scene, bundleRevision: 5 }), "motion");
    expect(stale.status).toBe(409);
  });

  it("passes on interfere's verdict as it is, and takes nothing else for one", async () => {
    const passed = { ...MOTION_CLASH, verdict: "passed", pairs: [] };
    const cut = { ...MOTION_CLASH, verdict: "incomplete" };
    for (const [answered, expected] of [
      [passed, { status: 200, body: { report: { verdict: "passed", pair: null, time: null } } }],
      [cut, { status: 200, body: { report: { verdict: "incomplete", pair: null } } }],
      [{ ...passed, verdict: "error" }, { status: 422 }],
      [{ ...passed, verification_scope: { at_time: 0 } }, { status: 422 }],
      [{ ...passed, sources: "fp-5" }, { status: 409 }],
      [{ ...passed, verification_scope: { t_span: [0, 2] } }, { status: 409 }],
    ] as const) {
      const { ctx, runCli, calls } = setup(JSON.stringify(answered), 0);
      const scene = { ...ctx, timeSpan: [0, 1] as const };
      const bridge = makeRequirementsBridge({ runCli });
      expect(await bridge.run(scene, async () => scene, "motion")).toMatchObject(expected);
      if (expected.status === 409)
        expect(calls.map((c) => c.args[0])).toEqual(["check", "interfere"]);
    }
  });

  it("rejects a motion check if an imported asset changed and was restored during the run", async () => {
    const { dir, ctx, runCli, duringRun } = setup("{}");
    const asset = NodePath.join(dir, "dimensions.json");
    NodeFS.writeFileSync(asset, "[1]");
    NodeFS.writeFileSync(ctx.fileAbs!, '(read-json "dimensions.json")');
    const scene = {
      ...ctx,
      sourceIdentity: inkSourceIdentity(ctx.fileAbs!),
      timeSpan: [0, 1] as const,
    };
    duringRun(() => {
      NodeFS.writeFileSync(asset, "[2]");
      NodeFS.writeFileSync(asset, "[1]");
      NodeFS.utimesSync(asset, 1, 1);
    });
    expect(
      (await makeRequirementsBridge({ runCli }).run(scene, async () => scene, "motion")).status,
    ).toBe(409);
  });

  it("runs `ink require` on the open file with the catalog INK_PATH and answers its report", async () => {
    const { dir, ctx, calls, runCli } = setup();
    NodeFS.mkdirSync(NodePath.join(dir, "parts"));
    const env = { INK_PATH: NodeFS.realpathSync(dir) };
    const bridge = makeRequirementsBridge({ runCli, env });
    const answer = await bridge.run(ctx, async () => ctx);
    expect(answer.status).toBe(200);
    expect(calls.map((c) => c.args)).toEqual([
      ["check", "--load", "--compact", "--", ctx.fileAbs],
      ["require", "--timeout", "100", "--", ctx.fileAbs],
      ["check", "--load", "--compact", "--", ctx.fileAbs],
    ]);
    expect(calls[1]?.env).toBe(env);
    const body = answer.body as { report: InkRequirementsReport; scene: Record<string, unknown> };
    expect(body.report.counts).toEqual({ yes: 4, no: 1 });
    expect(body.scene).toEqual({
      fileAbs: ctx.fileAbs,
      instanceId: "engine-a",
      bundleRevision: 4,
      sourceFingerprint: "fp-4",
      target: null,
    });
  });

  it("rejects a check that read a transient edit even when the revision was restored", async () => {
    const { ctx, runCli } = setup(JSON.stringify({ sources: "transient", requirements: [] }));
    const scene = { ...ctx, timeSpan: [0, 1] as const };
    const bridge = makeRequirementsBridge({ runCli });
    expect((await bridge.run(scene, async () => scene)).status).toBe(409);
    expect((await bridge.run(scene, async () => scene, "motion")).status).toBe(409);
  });

  it("accepts a report with a fingerprint when only the older engine watcher can confirm it", async () => {
    const { ctx, runCli } = setup(JSON.stringify({ sources: "fp-4", requirements: [] }), 0, {
      sourceFingerprint: null,
    });
    const bridge = makeRequirementsBridge({ runCli, wait: async () => undefined });
    expect((await bridge.run(ctx, async () => ctx)).status).toBe(200);
  });

  it("refuses with 409 before running when disk sources already differ from the engine's sourceFingerprint", async () => {
    const { ctx, calls, runCli } = setup(fixture("build-order.json"), 0, {
      sourceFingerprint: "fp-loaded",
      checkSources: "fp-edited-on-disk",
    });
    const answer = await makeRequirementsBridge({ runCli }).run(ctx, async () => ctx);
    expect(answer.status).toBe(409);
    expect(calls.map((c) => c.args[0])).toEqual(["check"]);
  });

  it("reports a source timeout without starting requirements, even on an older engine", async () => {
    const { ctx, calls, runCli } = setup();
    const bridge = makeRequirementsBridge({
      runCli: async (cli, args, options) =>
        args[0] === "check" ? { ...cliRun(), timedOut: true } : runCli(cli, args, options),
    });
    for (const scene of [ctx, { ...ctx, sourceFingerprint: null }]) {
      expect(await bridge.run(scene, async () => scene)).toEqual({
        status: 504,
        body: { error: "Ink source verification timed out after 15 seconds." },
      });
    }
    expect(calls).toEqual([]);
  });

  it("withholds a report when a successful source command also says it stopped", async () => {
    const { ctx, calls, runCli } = setup();
    const stopped = cliRun(JSON.stringify({ ok: true, stopped: true, sources: "fp-4" }));
    const bridge = makeRequirementsBridge({
      runCli: async (...args) => (args[1][0] === "check" ? stopped : runCli(...args)),
    });
    for (const scene of [ctx, { ...ctx, sourceFingerprint: null }]) {
      expect((await bridge.run(scene, async () => scene)).status).toBe(504);
    }
    expect(calls).toEqual([]);
  });

  it("names an unreadable import without disclosing its private directory", async () => {
    const { ctx } = setup();
    const error = {
      message: "cannot read /private/My Parts/arm-mount.ink: No such file or directory",
      hint: "Look in /private/catalog",
    };
    const bridge = makeRequirementsBridge({
      runCli: async () => cliRun(JSON.stringify({ ok: false, error }), 1),
    });
    expect(await bridge.run(ctx, async () => ctx)).toEqual({
      status: 422,
      body: { error: "Ink could not read arm-mount.ink." },
    });
  });

  it("requires a hash from the CLI when the engine supplied one", async () => {
    const { ctx, calls, runCli } = setup(undefined, 0, { checkSources: "" });
    const answer = await makeRequirementsBridge({ runCli }).run(ctx, async () => ctx);
    expect(answer).toEqual({
      status: 422,
      body: { error: "Ink couldn't verify which model files it loaded." },
    });
    expect(calls.map((c) => c.args[0])).toEqual(["check"]);
  });

  it("withholds motion when the final load fails, giving a concurrent change priority", async () => {
    const { ctx, runCli, duringRun } = setup(JSON.stringify(MOTION_CLASH));
    const scene = { ...ctx, timeSpan: [0, 1] as const };
    let checked = false;
    duringRun(() => {
      checked = true;
    });
    const loadError = cliRun(
      JSON.stringify({ ok: false, error: { message: "Unknown part", hint: "Check the import." } }),
      2,
    );
    const bridge = makeRequirementsBridge({
      runCli: async (...args) => (checked ? loadError : runCli(...args)),
    });
    expect(await bridge.run(scene, async () => scene, "motion")).toEqual({
      status: 422,
      body: { error: "Unknown part. Check the import." },
    });
    checked = false;
    const next = { ...scene, bundleRevision: 5 };
    expect((await bridge.run(scene, async () => next, "motion")).status).toBe(409);
  });

  it("checks the same local catalog as the viewport even when a configured catalog shadows it", async () => {
    const { dir, ctx, runCli, setCheckSources, duringRun } = setup();
    const project = NodePath.join(dir, "models");
    const configured = makeTempDir();
    const part = NodePath.join("parts", "motor.ink");
    for (const root of [dir, configured]) {
      NodeFS.mkdirSync(NodePath.join(root, "parts"));
      NodeFS.writeFileSync(NodePath.join(root, part), "(def rating 10)\n");
    }
    NodeFS.mkdirSync(project);
    const fileAbs = NodePath.join(project, "model.ink");
    NodeFS.writeFileSync(fileAbs, '(import "parts/motor.ink" as m)\n');
    const scene = { ...ctx, project, fileAbs, sourceIdentity: inkSourceIdentity(fileAbs) };
    const env = { INK_PATH: configured };
    const bridge = makeRequirementsBridge({
      env,
      runCli: (cli, args, options) => {
        const roots = options.env?.INK_PATH?.split(NodePath.delimiter) ?? [];
        const local = roots[0] === NodeFS.realpathSync(dir);
        setCheckSources(local ? "fp-4" : "other-catalog");
        if (args[0] === "require") expect(roots).toEqual([NodeFS.realpathSync(dir), configured]);
        return runCli(cli, args, options);
      },
    });
    expect((await bridge.run(scene, async () => scene)).status).toBe(200);
    duringRun(() => NodeFS.appendFileSync(NodePath.join(dir, part), "; edited\n"));
    expect((await bridge.run(scene, async () => scene)).status).toBe(409);
    expect(env.INK_PATH).toBe(configured);
  });

  it("keeps the installed and packaged catalogs behind a partial local catalog without INK_PATH", async () => {
    const { dir, ctx, runCli, setCheckSources } = setup();
    NodeFS.mkdirSync(NodePath.join(dir, "parts"));
    const home = makeTempDir();
    const installed = makeTempDir();
    writeTestFile(home, ".ink/plugins/parts/catalog-dir", installed + "\n");
    const pkg = makeTempDir();
    const inkCli = writeTestFile(pkg, "bin/ink", "");
    const roots = [installed, NodePath.join(pkg, "bin/catalog"), NodePath.join(pkg, "catalog")];
    const imports = roots.map((root, i) => {
      const part = `parts/part${i}.ink`;
      writeTestFile(root, part, "(def rating 10)\n");
      return `(import "${part}" as p${i})`;
    });
    NodeFS.writeFileSync(ctx.fileAbs!, imports.join("\n"));
    const scene = { ...ctx, inkCli, sourceIdentity: inkSourceIdentity(ctx.fileAbs!) };
    const bridge = makeRequirementsBridge({
      env: { HOME: home },
      runCli: (cli, args, options) => {
        const paths = options.env?.INK_PATH?.split(NodePath.delimiter) ?? [];
        const loaded = roots.every((_, i) =>
          paths.some((root) => NodeFS.existsSync(NodePath.join(root, `parts/part${i}.ink`))),
        );
        setCheckSources(loaded ? "fp-4" : "");
        if (args[0] === "require")
          expect(paths).toEqual([dir, ...roots].map((root) => NodeFS.realpathSync(root)));
        return runCli(cli, args, options);
      },
    });
    expect((await bridge.run(scene, async () => scene)).status).toBe(200);
  });

  it("refuses with 409 when an INK_PATH catalog import changes during evaluation", async () => {
    const catalogDir = makeTempDir();
    const catalogPart = NodePath.join(catalogDir, "parts", "motor.ink");
    NodeFS.mkdirSync(NodePath.dirname(catalogPart), { recursive: true });
    NodeFS.writeFileSync(catalogPart, "(def rating 10)\n");

    const { ctx, runCli, duringRun } = setup(fixture("build-order.json"), 0, {
      sourceFingerprint: null,
    });
    NodeFS.writeFileSync(ctx.fileAbs!, '(import "parts/motor.ink" as m)\n(part p (box 1 1 1))\n');
    const env = { INK_PATH: catalogDir };
    const freshCtx: OverlayContext = { ...ctx, sourceIdentity: inkSourceIdentity(ctx.fileAbs!) };
    duringRun(() => NodeFS.writeFileSync(catalogPart, "(def rating 20 ; edited)\n"));

    const answer = await makeRequirementsBridge({
      runCli,
      env,
      wait: async () => undefined,
    }).run(freshCtx, async () => freshCtx);
    expect(answer.status).toBe(409);
  });

  it("waits past the older engine watcher poll when sourceFingerprint is absent and a source was just edited", async () => {
    const { ctx, runCli } = setup(fixture("build-order.json"), 0, { sourceFingerprint: null });
    let waitedMs = 0;
    let reloaded = false;
    const answer = await makeRequirementsBridge({
      runCli,
      wait: async (ms) => {
        waitedMs = ms;
        reloaded = true;
      },
    }).run(ctx, async () => (reloaded ? { ...ctx, bundleRevision: 5 } : ctx));
    expect(waitedMs).toBeGreaterThan(0);
    expect(answer.status).toBe(409);
  });

  it("refuses an answer once the file is edited while it ran", async () => {
    const { ctx, runCli, duringRun } = setup();
    duringRun(() => NodeFS.appendFileSync(ctx.fileAbs!, "; edited\n"));
    const answer = await makeRequirementsBridge({ runCli }).run(ctx, async () => ctx);
    expect(answer.status).toBe(409);
  });

  it("refuses with 409 when a virtual catalog family member or families.json changes during or before evaluation", async () => {
    const catalogDir = makeTempDir();
    const partsDir = NodePath.join(catalogDir, "parts");
    NodeFS.mkdirSync(partsDir, { recursive: true });
    const familyFile = NodePath.join(partsDir, "screw.ink");
    const indexFile = NodePath.join(partsDir, "families.json");
    NodeFS.writeFileSync(familyFile, "(def pitch 0.5)\n");
    NodeFS.writeFileSync(
      indexFile,
      JSON.stringify({ screw: { members: { M3: { dimensions: { d: 3 } } } } }),
    );

    const { ctx, runCli, duringRun } = setup(fixture("build-order.json"), 0, {
      sourceFingerprint: null,
    });
    // Unicode whitespace (NBSP, vertical tab) and a line comment before the import path are valid kernel syntax.
    NodeFS.writeFileSync(
      ctx.fileAbs!,
      '(\u00a0import\u000b; catalog member\n\u00a0"parts/M3.ink" as s)\n(part p (box 1 1 1))\n',
    );
    const env = { INK_PATH: catalogDir };
    const freshCtx: OverlayContext = { ...ctx, sourceIdentity: inkSourceIdentity(ctx.fileAbs!) };
    duringRun(() =>
      NodeFS.writeFileSync(
        indexFile,
        JSON.stringify({ screw: { members: { M3: { dimensions: { d: 4 } } } } }),
      ),
    );
    const answer = await makeRequirementsBridge({
      runCli,
      env,
      wait: async () => undefined,
    }).run(freshCtx, async () => freshCtx);
    expect(answer.status).toBe(409);

    // Without engine `sourceFingerprint`, older engines always wait past the watcher poll window
    // before reading `after`, catching pre-run edits to any imported/family file.
    duringRun(() => undefined);
    const oldTimeSec = 1_700_000_000;
    NodeFS.utimesSync(ctx.fileAbs!, oldTimeSec, oldTimeSec);
    NodeFS.utimesSync(indexFile, oldTimeSec, oldTimeSec);
    NodeFS.writeFileSync(familyFile, "(def pitch 0.7)\n");
    const olderCtx: OverlayContext = {
      ...ctx,
      sourceIdentity: inkSourceIdentity(ctx.fileAbs!),
    };
    let waited = 0;
    const preEdit = await makeRequirementsBridge({
      runCli,
      env,
      now: () => 1_700_000_000_000,
      wait: async (ms) => {
        waited = ms;
      },
    }).run(olderCtx, async () => ({ ...olderCtx, bundleRevision: 5 }));
    expect(waited).toBeGreaterThanOrEqual(300);
    expect(preEdit.status).toBe(409);
  });

  it("refuses with 409 when a rebuild fails even if bundleRevision stayed unchanged", async () => {
    const { ctx, runCli } = setup(fixture("build-order.json"), 0, { sourceFingerprint: null });
    const okCtx: OverlayContext = { ...ctx, buildState: "ok", buildError: null };
    const failedAfter = await makeRequirementsBridge({
      runCli,
      wait: async () => undefined,
    }).run(okCtx, async () => ({
      ...okCtx,
      buildState: "failed",
      buildError: "no drawable bodies",
    }));
    expect(failedAfter.status).toBe(409);

    const alreadyFailed = await makeRequirementsBridge({
      runCli,
      wait: async () => undefined,
    }).run({ ...okCtx, buildState: "failed", buildError: "no drawable bodies" }, async () => okCtx);
    expect(alreadyFailed.status).toBe(409);
  });

  it("refuses an answer once the engine rebuilt, restarted, started loading or switched target meanwhile", async () => {
    for (const moved of [
      { bundleRevision: 5 },
      { sourceFingerprint: "fp-5" },
      { instanceId: "engine-b" },
      { engineInstance: 2 },
      { target: "arm" },
      { fileAbs: "/elsewhere.ink" },
      { loading: true },
    ] satisfies Partial<OverlayContext>[]) {
      const { ctx, runCli } = setup();
      const answer = await makeRequirementsBridge({ runCli }).run(ctx, async () => ({
        ...ctx,
        ...moved,
      }));
      expect(answer.status, JSON.stringify(moved)).toBe(409);
    }
  });

  it("refuses to start once the file changed since /state was read", async () => {
    const { ctx, calls, runCli } = setup();
    NodeFS.appendFileSync(ctx.fileAbs!, "; edited before the run\n");
    const answer = await makeRequirementsBridge({ runCli }).run(ctx, async () => ctx);
    expect(answer.status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  it("shares one run between simultaneous asks for the same scene", async () => {
    const { ctx, calls, runCli } = setup();
    const bridge = makeRequirementsBridge({ runCli });
    const [a, b] = await Promise.all([
      bridge.run(ctx, async () => ctx),
      bridge.run(ctx, async () => ctx),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(calls.filter((c) => c.args[0] === "require")).toHaveLength(1);
  });

  it("extracts nested CLI error.message + hint instead of leaking raw commands", async () => {
    const { ctx, runCli } = setup(
      JSON.stringify({
        ok: false,
        error: {
          message: "cannot load model: unknown body 'foo'",
          hint: "Check the spelling of 'foo'",
        },
      }),
      1,
      { sourceFingerprint: null },
    );
    const bridge = makeRequirementsBridge({ runCli, wait: async () => undefined });
    expect(await bridge.run(ctx, async () => ctx)).toEqual({
      status: 422,
      body: { error: "cannot load model: unknown body 'foo'. Check the spelling of 'foo'" },
    });
  });

  it("answers plainly when there is no model, no ink or no report", async () => {
    const { ctx, runCli } = setup('{"ok": false, "error": "could not read the file"}', 2);
    const bridge = makeRequirementsBridge({ runCli });
    expect((await bridge.run({ ...ctx, fileAbs: null }, async () => ctx)).status).toBe(404);
    expect((await bridge.run({ ...ctx, inkCli: null }, async () => ctx)).status).toBe(501);
    expect(await bridge.run(ctx, async () => ctx)).toEqual({
      status: 422,
      body: { error: "could not read the file" },
    });
  });
});
