import { describe, expect, it } from "vite-plus/test";

import {
  normalizeBuildProgress,
  resolveStageLoadingPresentation,
  stabilizeStageLoadingPresentation,
  type InkBuildProgress,
  type InkStageLoadingInput,
} from "./inkModelLoading.logic";

const progress = (
  phase: InkBuildProgress["phase"],
  done: number,
  total: number,
): InkBuildProgress => ({ phase, done, total, elapsedMs: 0 });

const input = (overrides: Partial<InkStageLoadingInput> = {}): InkStageLoadingInput => ({
  building: false,
  refining: false,
  buildProgress: null,
  loadingBundle: false,
  hasVisibleScene: false,
  ...overrides,
});

describe("normalizeBuildProgress", () => {
  it("accepts a well-formed event", () => {
    expect(
      normalizeBuildProgress({ phase: "compiling", done: 42, total: 84, elapsedMs: 1200 }),
    ).toEqual({ phase: "compiling", done: 42, total: 84, elapsedMs: 1200 });
  });

  it("defaults a missing or bad elapsed time to zero", () => {
    expect(normalizeBuildProgress({ phase: "parsing", done: 0, total: 3 })?.elapsedMs).toBe(0);
    expect(
      normalizeBuildProgress({ phase: "parsing", done: 0, total: 3, elapsedMs: "soon" })?.elapsedMs,
    ).toBe(0);
  });

  it("rejects malformed payloads", () => {
    for (const bad of [
      null,
      undefined,
      "compiling",
      42,
      [],
      {},
      { phase: "linking", done: 1, total: 2 },
      { phase: "compiling", done: "1", total: 2 },
      { phase: "compiling", done: 1 },
      { phase: "compiling", done: -1, total: 2 },
      { phase: "compiling", done: 1, total: Number.NaN },
      { phase: "compiling", done: 1, total: Number.POSITIVE_INFINITY },
    ]) {
      expect(normalizeBuildProgress(bad)).toBeNull();
    }
  });
});

describe("resolveStageLoadingPresentation", () => {
  it("is idle with nothing happening", () => {
    expect(resolveStageLoadingPresentation(input())).toEqual({
      mode: "idle",
      stage: "compiling",
      determinate: false,
      fraction: null,
      done: null,
      total: null,
    });
  });

  it("blocks with an indeterminate 'preparing' while only the bundle loads", () => {
    expect(resolveStageLoadingPresentation(input({ loadingBundle: true }))).toEqual({
      mode: "blocking",
      stage: "preparing",
      determinate: false,
      fraction: null,
      done: null,
      total: null,
    });
  });

  it("prefers 'preparing' when the bundle loads during a build with no progress yet", () => {
    expect(
      resolveStageLoadingPresentation(input({ building: true, loadingBundle: true })).stage,
    ).toBe("preparing");
  });

  it("shows build counts over the bundle load once progress arrives", () => {
    const presentation = resolveStageLoadingPresentation(
      input({ building: true, loadingBundle: true, buildProgress: progress("compiling", 2, 8) }),
    );
    expect(presentation.stage).toBe("compiling");
    expect(presentation.fraction).toBe(0.25);
  });

  it("blocks with determinate counts while building the first scene", () => {
    expect(
      resolveStageLoadingPresentation(
        input({ building: true, buildProgress: progress("compiling", 42, 84) }),
      ),
    ).toEqual({
      mode: "blocking",
      stage: "compiling",
      determinate: true,
      fraction: 0.5,
      done: 42,
      total: 84,
    });
  });

  it("carries the parsing phase through", () => {
    expect(
      resolveStageLoadingPresentation(
        input({ building: true, buildProgress: progress("parsing", 1, 3) }),
      ).stage,
    ).toBe("parsing");
  });

  it("clamps and floors runaway counts", () => {
    const over = resolveStageLoadingPresentation(
      input({ building: true, buildProgress: progress("compiling", 99.7, 10.9) }),
    );
    expect(over).toMatchObject({ done: 10, total: 10, fraction: 1 });
    const fractional = resolveStageLoadingPresentation(
      input({ building: true, buildProgress: progress("compiling", 2.9, 4) }),
    );
    expect(fractional).toMatchObject({ done: 2, total: 4, fraction: 0.5 });
  });

  it("goes indeterminate when the total is unknown", () => {
    for (const total of [0, 0.5]) {
      expect(
        resolveStageLoadingPresentation(
          input({ building: true, buildProgress: progress("parsing", 0, total) }),
        ),
      ).toMatchObject({ mode: "blocking", stage: "parsing", determinate: false, fraction: null });
    }
  });

  it("falls back to compiling, or refining, with no progress event", () => {
    expect(resolveStageLoadingPresentation(input({ building: true })).stage).toBe("compiling");
    expect(resolveStageLoadingPresentation(input({ refining: true })).stage).toBe("refining");
  });

  it("shows a refining pill over a visible scene", () => {
    expect(
      resolveStageLoadingPresentation(
        input({
          refining: true,
          hasVisibleScene: true,
          buildProgress: progress("refining", 3, 12),
        }),
      ),
    ).toEqual({
      mode: "refining",
      stage: "refining",
      determinate: true,
      fraction: 0.25,
      done: 3,
      total: 12,
    });
    expect(
      resolveStageLoadingPresentation(input({ refining: true, hasVisibleScene: true })),
    ).toMatchObject({ mode: "refining", stage: "refining", determinate: false, fraction: null });
  });

  it("shows no full count while there is still more to do", () => {
    const all = input({
      building: true,
      hasVisibleScene: true,
      buildProgress: progress("compiling", 32, 32),
    });
    const shown = { mode: "refining", determinate: false, done: null, total: null };
    expect(resolveStageLoadingPresentation({ ...all, refining: true })).toMatchObject({
      ...shown,
      stage: "refining",
    });
    expect(resolveStageLoadingPresentation(all)).toMatchObject({ ...shown, stage: "rebuilding" });
  });

  it("counts the wires that have settled, then refines", () => {
    const settling = (done: number, total = 63) =>
      resolveStageLoadingPresentation(
        input({
          refining: true,
          building: true,
          hasVisibleScene: true,
          buildProgress: progress("settling", done, total),
        }),
      );
    expect(stabilizeStageLoadingPresentation(settling(0), settling(0, 0))).toMatchObject({
      stage: "settling",
      determinate: false,
      done: null,
    });
    expect(settling(41)).toMatchObject({
      mode: "refining",
      stage: "settling",
      done: 41,
      total: 63,
    });
    expect(settling(63)).toMatchObject({ mode: "refining", stage: "refining", determinate: false });
    // As many parts as wires, all compiled: the wires start from none all the same.
    const parts = resolveStageLoadingPresentation(
      input({
        refining: true,
        building: true,
        hasVisibleScene: true,
        buildProgress: progress("compiling", 63, 63),
      }),
    );
    expect(stabilizeStageLoadingPresentation(parts, settling(0))).toMatchObject({ done: 0 });
    // A page opened meanwhile waits for the picture there is, not for them.
    expect(
      resolveStageLoadingPresentation(
        input({ refining: true, building: true, buildProgress: progress("settling", 41, 63) }),
      ),
    ).toMatchObject({ mode: "blocking", stage: "preparing", determinate: false });
  });

  it("shows a quiet pill, never the blocking card, while a visible model rebuilds", () => {
    // The last good version stays on screen while the new one builds.
    expect(
      resolveStageLoadingPresentation(
        input({
          building: true,
          hasVisibleScene: true,
          buildProgress: progress("compiling", 1, 4),
        }),
      ),
    ).toEqual({
      mode: "refining",
      stage: "rebuilding",
      determinate: true,
      fraction: 0.25,
      done: 1,
      total: 4,
    });
    // The engine refines only while building: its own coarse preview is on screen.
    expect(
      resolveStageLoadingPresentation(
        input({ refining: true, building: true, hasVisibleScene: true }),
      ),
    ).toMatchObject({ mode: "refining", stage: "refining", determinate: false });
    expect(
      resolveStageLoadingPresentation(input({ hasVisibleScene: true, loadingBundle: true })).mode,
    ).toBe("idle");
  });
});

describe("stabilizeStageLoadingPresentation", () => {
  it("never drops determinate counts backwards within a continuous load", () => {
    const p343 = resolveStageLoadingPresentation(
      input({ building: true, buildProgress: progress("compiling", 343, 343) }),
    );
    const p318 = resolveStageLoadingPresentation(
      input({ building: true, buildProgress: progress("compiling", 318, 343) }),
    );
    expect(stabilizeStageLoadingPresentation(p343, p318)).toEqual(p343);
  });

  it("never flashes back to parsing ('Reading <model>…') once compiling or preparing started", () => {
    const compiling = resolveStageLoadingPresentation(
      input({ building: true, buildProgress: progress("compiling", 318, 343) }),
    );
    const parsing = resolveStageLoadingPresentation(
      input({ building: true, buildProgress: progress("parsing", 0, 0) }),
    );
    expect(stabilizeStageLoadingPresentation(compiling, parsing)).toEqual(compiling);

    const preparing = resolveStageLoadingPresentation(input({ loadingBundle: true }));
    expect(stabilizeStageLoadingPresentation(preparing, parsing)).toEqual(preparing);
  });

  it("allows blocking -> refining transitions when a coarse preview becomes visible and keeps refining counts monotonic", () => {
    const blocking = resolveStageLoadingPresentation(
      input({ building: true, buildProgress: progress("compiling", 343, 343) }),
    );
    const refiningStart = resolveStageLoadingPresentation(
      input({
        refining: true,
        hasVisibleScene: true,
        buildProgress: progress("refining", 200, 343),
      }),
    );
    expect(stabilizeStageLoadingPresentation(blocking, refiningStart)).toEqual(refiningStart);

    const refiningBack = resolveStageLoadingPresentation(
      input({
        refining: true,
        hasVisibleScene: true,
        buildProgress: progress("refining", 180, 343),
      }),
    );
    expect(stabilizeStageLoadingPresentation(refiningStart, refiningBack)).toEqual(refiningStart);
  });
});
