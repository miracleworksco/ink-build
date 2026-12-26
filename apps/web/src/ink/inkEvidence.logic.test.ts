import { describe, expect, it } from "vite-plus/test";

import {
  asRequirementsReport,
  asRequirementsScene,
  canFocusRequirement,
  findWitnessForRequirement,
  formatSpans,
  quickChecksCoverEverything,
  quickChecksScope,
  readInkCoverage,
  reportAccuracy,
  requirementReadout,
  requirementsSceneMatchesState,
  summarizeRequirements,
  witnessCameraPose,
  type InkRequirementItem,
  type InkRequirementsReport,
} from "./inkEvidence.logic";
import type { InkOverlaySummary } from "./inkOverlays.logic";

const item = (overrides: Partial<InkRequirementItem> & { name: string }): InkRequirementItem => ({
  verdict: "yes",
  strength: "proven",
  covers: {},
  accuracy: 0.05,
  paramSpans: {},
  headline: null,
  detail: null,
  leftOut: [],
  witness: null,
  atWitnessParts: [],
  depth: null,
  source: null,
  ...overrides,
});

const report = (overrides: Partial<InkRequirementsReport>): InkRequirementsReport => ({
  allYes: true,
  allProven: true,
  stopped: false,
  counts: {},
  yesAtOneValue: [],
  importedNotRun: 0,
  notCheckedHere: [],
  paramSpans: {},
  tSpan: null,
  requirements: [],
  ...overrides,
});

const OUT = { out: [0, 1] } as const;

/** `ink require` on kernel/examples/build-order.ink. */
const BUILD_ORDER = report({
  allYes: false,
  allProven: false,
  counts: { yes: 4, no: 1 },
  paramSpans: OUT,
  requirements: [
    item({ name: "block" }),
    item({
      name: "short-screw",
      strength: "proven to its accuracy",
      covers: { out: "every value" },
      paramSpans: OUT,
    }),
    item({ name: "short-screw-into-block", covers: { out: "every value" }, paramSpans: OUT }),
    item({
      name: "long-screw",
      strength: "proven to its accuracy",
      covers: { out: "every value" },
      paramSpans: OUT,
    }),
    item({
      name: "long-screw-into-block",
      verdict: "no",
      covers: { out: "every value" },
      paramSpans: OUT,
      witness: [3.295, 0.317, 7.097],
      atWitnessParts: ["built/block"],
      depth: 1.175,
    }),
  ],
});

/** desk-lamp.ink with `--timeout 0.3`: one answer, ten stopped. */
const STOPPED = report({
  allYes: false,
  allProven: false,
  stopped: true,
  counts: { yes: 1, stopped: 10 },
  paramSpans: { swing: [0, 360] },
  requirements: [
    item({ name: "mass-under-3kg" }),
    ...Array.from({ length: 10 }, (_, index) =>
      item({
        name: `stopped-${index}`,
        verdict: "stopped",
        strength: null,
        accuracy: null,
        detail: "the call's time limit passed",
      }),
    ),
  ],
});

const PLACEMENT =
  "PLACEMENT NOT CHECKED: a requirement answers for the parts as they are joined in the file, not for where they sit.";

/** corexy.ink: two motor ratings estimated at t = 0 only. */
const COREXY = report({
  allYes: false,
  allProven: false,
  counts: { yes: 126 },
  yesAtOneValue: ["xy-motorA-within-ratings", "xy-motorB-within-ratings"],
  importedNotRun: 172,
  notCheckedHere: [PLACEMENT],
  requirements: [
    item({ name: "load-path-motorA" }),
    ...["A", "B"].map((motor) =>
      item({
        name: `xy-motor${motor}-within-ratings`,
        strength: "estimated",
        covers: { t: "one value" },
        accuracy: null,
        headline: "INCOMPLETE: the 1 rating checked holds, but 1 thing is not covered (below)",
        leftOut: ["a mass that did not settle: root/xy/beltA"],
      }),
    ),
  ],
});

/** A swung pose checked only at its one sampled value (`covers: { swing: 1 }`). */
const SAMPLED = report({
  allYes: true,
  allProven: true,
  counts: { yes: 2 },
  requirements: [item({ name: "stands" }), item({ name: "swung-stands", covers: { swing: "1" } })],
});

describe("summarizeRequirements", () => {
  it("fails build-order on its one proven no, keeping its witness", () => {
    const summary = summarizeRequirements(BUILD_ORDER);
    expect(summary.tone).toBe("fail");
    expect(summary.failed.map((failed) => failed.name)).toEqual(["long-screw-into-block"]);
    expect([summary.yes, summary.total]).toEqual([4, 5]);
    expect(requirementReadout(summary.failed[0]!)).toBe("out 0–1");
    expect(requirementReadout(BUILD_ORDER.requirements[1]!)).toBe("out 0–1 · ±0.05");
    expect(reportAccuracy(BUILD_ORDER)).toBe("±0.05");
    expect(
      requirementReadout(
        item({ name: "numeric", strength: "proven to its accuracy", accuracy: 0.001 }),
      ),
    ).toBe("±0.001");
  });

  it("reads a stopped run as stopped, never a pass", () => {
    const summary = summarizeRequirements(STOPPED);
    expect(summary.tone).toBe("scoped");
    expect(summary.gaps).toEqual([{ kind: "stopped" }]);
    expect(summary.unanswered).toHaveLength(10);
  });

  it("reads the CoreXY motor ratings as estimates at one pose with placement unchecked", () => {
    const summary = summarizeRequirements(COREXY);
    expect(summary.tone).toBe("scoped");
    expect(summary.gaps).toEqual([
      { kind: "estimated", count: 2, atOneValue: true },
      { kind: "placementNotChecked" },
      { kind: "leftOut", count: 1 },
      { kind: "importedNotRun", count: 172 },
    ]);
    expect(summary.leftOut).toEqual(["a mass that did not settle: root/xy/beltA"]);
  });

  it("never passes omitted cases (cases_not_allowed, cases_not_loaded) or left_out even when allYes and allProven are true", () => {
    const base = report({
      allYes: true,
      allProven: true,
      counts: { yes: 1 },
      requirements: [item({ name: "only" })],
    });
    expect(summarizeRequirements({ ...base, casesNotAllowed: 1 }).tone).toBe("scoped");
    expect(summarizeRequirements({ ...base, casesNotAllowed: 1 }).gaps).toEqual([
      { kind: "casesNotAllowed", count: 1 },
    ]);
    expect(summarizeRequirements({ ...base, casesNotLoaded: 2 }).tone).toBe("scoped");
    expect(summarizeRequirements({ ...base, casesNotLoaded: 2 }).gaps).toEqual([
      { kind: "casesNotLoaded", count: 2 },
    ]);
    expect(
      summarizeRequirements({
        ...base,
        requirements: [item({ name: "only", leftOut: ["unsettled belt"] })],
      }),
    ).toMatchObject({
      tone: "scoped",
      gaps: [{ kind: "leftOut", count: 1 }],
    });
    expect(
      summarizeRequirements(
        report({ allYes: null, allProven: null, nothingRequired: true, requirements: [] }),
      ).tone,
    ).toBe("none");
  });

  it("never passes a pose sampled at one value, even when the producer says all proven", () => {
    const summary = summarizeRequirements(SAMPLED);
    expect(summary.tone).toBe("scoped");
    expect(summary.gaps).toEqual([{ kind: "atOneValue", count: 1 }]);
    const conditional = asRequirementsReport({ ...SAMPLED, caseParameters: ["swing"] })!;
    expect(summarizeRequirements(conditional).tone).toBe("pass");
    expect(summarizeRequirements({ ...SAMPLED, caseParameters: ["mode"] }).tone).toBe("scoped");
    expect(
      summarizeRequirements(report({ yesAtOneValue: ["x"], requirements: [item({ name: "x" })] }))
        .gaps,
    ).toEqual([{ kind: "atOneValue", count: 1 }]);
  });

  it("passes only an answer that proved every requirement, and calls an unexplained one not proven", () => {
    const proven = report({
      paramSpans: OUT,
      requirements: [item({ name: "a" }), item({ name: "b", strength: "proven to its accuracy" })],
    });
    expect(summarizeRequirements(proven).tone).toBe("pass");
    expect(summarizeRequirements({ ...proven, allProven: false }).gaps).toEqual([
      { kind: "notProven" },
    ]);
    expect(summarizeRequirements({ ...proven, allYes: null }).tone).toBe("scoped");
    expect(summarizeRequirements({ ...proven, importedNotRun: 3 }).tone).toBe("scoped");
    expect(
      summarizeRequirements({
        ...proven,
        requirements: [item({ name: "a", verdict: "unsettled", strength: null })],
      }).gaps,
    ).toEqual([{ kind: "unanswered", count: 1 }]);
  });
});

describe("quickChecksScope", () => {
  it("keeps quick checks neutral while requirements are unrun, imported-only, scoped, or failed", () => {
    const declared = [
      { name: "a", claim: "(disjoint a b)", own: true },
      { name: "b", claim: "(subset b c)", own: true },
      { name: "lib", claim: "(subset x y)", own: false },
    ];
    const unrun = quickChecksScope({
      checksMeta: null,
      declaredRequirements: declared,
      requirementsTone: null,
    });
    expect(unrun.ownRequirementsNotRun).toBe(2);
    expect(unrun.importedRequirementsNotRun).toBe(1);
    expect(quickChecksCoverEverything(unrun)).toBe(false);

    const estimated = quickChecksScope({
      checksMeta: null,
      declaredRequirements: declared,
      requirementsTone: "scoped",
    });
    expect(quickChecksCoverEverything(estimated)).toBe(false);

    const failed = quickChecksScope({
      checksMeta: null,
      declaredRequirements: declared,
      requirementsTone: "fail",
    });
    expect(quickChecksCoverEverything(failed)).toBe(false);

    // Every stated requirement holds, yet nobody asked whether the parts collide.
    const proven = { declaredRequirements: declared, requirementsTone: "pass" } as const;
    expect(quickChecksCoverEverything(quickChecksScope({ checksMeta: null, ...proven }))).toBe(
      false,
    );
    const coverageLine =
      "passed: clearance, contacts, attachments, manufacturing | not applicable: sourcing";
    const covered = { stopped: false, notChecked: [], coverageLine };
    expect(quickChecksCoverEverything(quickChecksScope({ checksMeta: covered, ...proven }))).toBe(
      true,
    );

    const importedOnly = quickChecksScope({
      checksMeta: null,
      declaredRequirements: [{ name: "lib", claim: "(subset x y)", own: false }],
      requirementsTone: null,
    });
    expect(importedOnly.ownRequirementsNotRun).toBe(0);
    expect(importedOnly.importedRequirementsNotRun).toBe(1);
    expect(quickChecksCoverEverything(importedOnly)).toBe(false);
  });

  it("never treats a stopped or partial check, or one with no coverage report, as complete", () => {
    const stopped = quickChecksScope({
      checksMeta: { stopped: true, notChecked: [] },
      declaredRequirements: undefined,
      requirementsTone: null,
    });
    expect(quickChecksCoverEverything(stopped)).toBe(false);
    const partial = quickChecksScope({
      checksMeta: { stopped: false, notChecked: ["interference"], notCheckedNote: " slow " },
      declaredRequirements: [],
      requirementsTone: null,
    });
    expect(partial.notCheckedNote).toBe("slow");
    expect(quickChecksCoverEverything(partial)).toBe(false);
    expect(
      quickChecksCoverEverything(
        quickChecksScope({
          checksMeta: undefined,
          declaredRequirements: undefined,
          requirementsTone: null,
        }),
      ),
    ).toBe(false);
    expect(
      quickChecksCoverEverything(
        quickChecksScope({
          checksMeta: undefined,
          declaredRequirements: undefined,
          requirementsTone: "scoped",
        }),
      ),
    ).toBe(false);
  });

  it("surfaces engine readiness coverage when present, and stays null when absent", () => {
    const absent = quickChecksScope({
      checksMeta: { stopped: false, notChecked: [] },
      declaredRequirements: [],
      requirementsTone: null,
    });
    expect(absent.coverage).toBeNull();

    const withCoverage = quickChecksScope({
      // The engine emits `coverage_line` in snake_case on the wire; the parser accepts both.
      checksMeta: {
        stopped: false,
        notChecked: [],
        coverage: {
          clearance: { state: "passed", reason: "" },
          contacts: { state: "passed", reason: "" },
          attachments: { state: "incomplete", reason: "2 unmapped" },
          manufacturing: { state: "failed", reason: "no routing" },
          sourcing: { state: "incomplete", reason: "" },
        },
        coverageLine: "passed: clearance, contacts | failed: manufacturing",
      },
      declaredRequirements: [],
      requirementsTone: null,
    });
    expect(quickChecksCoverEverything(withCoverage)).toBe(false);
    expect(withCoverage.coverage?.clearance.state).toBe("passed");
    expect(withCoverage.coverage?.manufacturing.state).toBe("failed");
    expect(withCoverage.coverage?.manufacturing.reason).toBe("no routing");

    // Simulate a raw wire payload whose key uses snake_case. TypeScript can't type that, but the
    // parser must still find the line without the camel alias.
    const rawSnake = { stopped: false, notChecked: [], coverage_line: "  passed: clearance  " };
    const snakeOnly = quickChecksScope({
      checksMeta: rawSnake as unknown as Parameters<typeof quickChecksScope>[0]["checksMeta"],
      declaredRequirements: [],
      requirementsTone: null,
    });
    expect(snakeOnly.coverage?.clearance.state).toBe("passed");
    expect(snakeOnly.coverage?.sourcing.state).toBe("not_run");
    expect(quickChecksCoverEverything(snakeOnly)).toBe(false);
  });
});

describe("readInkCoverage", () => {
  it("fills missing pillars with not_run and returns null on an empty payload", () => {
    const parsed = readInkCoverage({
      clearance: { state: "passed", reason: "" },
      manufacturing: { state: "failed", reason: "" },
    });
    expect(parsed?.clearance.state).toBe("passed");
    expect(parsed?.manufacturing.state).toBe("failed");
    expect(parsed?.sourcing.state).toBe("not_run");
    expect(readInkCoverage(null)).toBeNull();
    expect(readInkCoverage({})).toBeNull();
    expect(readInkCoverage({ clearance: { state: "bogus", reason: "" } })).toBeNull();
  });
});

describe("requirementsSceneMatchesState and canFocusRequirement", () => {
  it("matches only the exact active file, instance, revision, fingerprint, and target", () => {
    const state = {
      fileAbs: "/work/a.ink",
      instanceId: "eng-1",
      bundleRevision: 3,
      sourceFingerprint: "abc",
      target: "arm",
    };
    const scene = asRequirementsScene({ ...state });
    expect(requirementsSceneMatchesState(scene, state, null)).toBe(true);
    expect(requirementsSceneMatchesState(scene, state, "/work/b.ink")).toBe(false);
    expect(requirementsSceneMatchesState(scene, { ...state, fileAbs: "/work/b.ink" }, null)).toBe(
      false,
    );
    expect(requirementsSceneMatchesState(scene, { ...state, bundleRevision: 4 }, null)).toBe(false);
    expect(requirementsSceneMatchesState(scene, { ...state, caseRevision: 1 }, null)).toBe(false);
    expect(
      requirementsSceneMatchesState(scene, { ...state, build: { state: "building" } }, null),
    ).toBe(false);
    expect(
      requirementsSceneMatchesState(
        scene,
        { ...state, build: { state: "failed", message: "no drawable bodies" } },
        null,
      ),
    ).toBe(false);
    expect(requirementsSceneMatchesState(null, state, null)).toBe(false);
  });

  it("identifies whether a failed requirement actually has a 3D focus target", () => {
    expect(canFocusRequirement(item({ name: "plain" }), [])).toBe(false);
    expect(canFocusRequirement(item({ name: "pt", witness: [1, 2, 3] }), [])).toBe(true);
    expect(canFocusRequirement(item({ name: "part", atWitnessParts: ["root/a"] }), [])).toBe(true);
  });
});

describe("requirement witnesses", () => {
  it("finds a loaded Verify witness that names the requirement, and nothing else", () => {
    const verify: InkOverlaySummary = {
      id: "verify:report",
      title: "Checks",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
      witnesses: [
        {
          id: "w1",
          label: "long-screw-into-block fails",
          severity: "error",
          geometry: { kind: "point", at_mm: [0, 0, 0] },
          radius_mm: 1,
        },
      ],
    };
    expect(findWitnessForRequirement({ name: "long-screw-into-block" }, [verify])).toEqual({
      overlayId: "verify:report",
      witness: verify.witnesses?.[0],
    });
    expect(findWitnessForRequirement({ name: "long-screw" }, [verify])).toBeNull();
  });

  it("looks at the witness from the current direction, closer but never farther out", () => {
    const pose = witnessCameraPose([10, 0, 0], { eye: [0, 0, 100], target: [0, 0, 0] });
    expect(pose.target).toEqual([10, 0, 0]);
    expect(pose.eye).toEqual([10, 0, 40]);
    const tight = witnessCameraPose([0, 0, 0], { eye: [0, 0, 5], target: [0, 0, 0] });
    expect(tight.eye[2]).toBe(15);
    const fallback = witnessCameraPose([0, 0, 0], null, 1.175);
    const distance = Math.hypot(...fallback.eye);
    expect(distance).toBeCloseTo(80, 5);
  });
});

it("formats spans and accepts only report-shaped answers", () => {
  expect(formatSpans({ swing: [0, 360], out: [0.125, 1] })).toBe("swing 0–360, out 0.125–1");
  expect(formatSpans({})).toBeNull();
  expect(asRequirementsReport(BUILD_ORDER)).toMatchObject(BUILD_ORDER);
  expect(asRequirementsReport({ error: "nope" })).toBeNull();
});
