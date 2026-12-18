import { describe, expect, it } from "vite-plus/test";

import type { InkEngineStateSummary } from "./types";
import { modelCheckKey, useInkViewerStore } from "./viewerStore";

const LIMESTONE_ROOT = "/work/limestone";
const ARBOR_ROOT = "/work/arbor-press";

const LIMESTONE_BUILT: InkEngineStateSummary = {
  instanceId: "limestone-engine",
  project: LIMESTONE_ROOT,
  modelName: "Limestone",
  file: "limestone.ink",
  fileAbs: `${LIMESTONE_ROOT}/limestone.ink`,
  bundleRevision: 4,
  build: { state: "ok" },
  catalog: [{ name: "Limestone", path: `${LIMESTONE_ROOT}/limestone.ink` }],
};

it("keeps a measured weight only while the same build is moving", () => {
  const viewer = useInkViewerStore.getState();
  const mass = { total_g: 1250 };
  const pending = { ...LIMESTONE_BUILT, massState: "pending" as const, mass };
  viewer.setEngineState({ ...LIMESTONE_BUILT, mass });
  viewer.setEngineState({ ...pending, t: 2, mass: null });
  expect(useInkViewerStore.getState().displayMass).toEqual({ grams: 1250, unweighed: 0 });
  viewer.setEngineState({ ...pending, sourceFingerprint: "edited" });
  expect(useInkViewerStore.getState().displayMass).toBeNull();
  viewer.setEngineState({ ...pending, massState: "failed" });
  expect(useInkViewerStore.getState().displayMass).toBeNull();
  viewer.clearScene();
});

describe("viewer store scene clearing", () => {
  const stale = () => {
    const store = useInkViewerStore.getState();
    store.setEngineState(LIMESTONE_BUILT);
    store.setSelectedPart({ part: "frame/base" });
    store.setCheckTone("warn");
    store.setOverlaySelection("none");
    store.setBusyOverlayKey("verify");
    store.setFlowPresentation("flow-1", "slice");
    store.beginModelOpen(`${ARBOR_ROOT}/arbor_press.ink`);
    store.setMotionScene("limestone", [0, 4], 1);
    store.setControlsOpen(true);
    store.setSceneVisible(true);
  };

  const expectCleared = () => {
    const state = useInkViewerStore.getState();
    expect(state).toMatchObject({
      engineState: null,
      selectedPart: null,
      checkTone: "idle",
      overlaySelection: null,
      busyOverlayKey: null,
      flowPresentationByOverlay: {},
      openingModelPath: null,
      controlsOpen: false,
      sceneVisible: false,
      jointsSceneKey: null,
    });
    expect(state.motion.sceneKey).toBeNull();
    expect(state.availableStudies.fileAbs).toBeNull();
  };

  it("clearScene drops everything, whichever project it was", () => {
    stale();
    useInkViewerStore.getState().clearScene();
    expectCleared();
  });

  it("clearSceneForProject(null) clears instead of keeping the last project", () => {
    stale();
    useInkViewerStore.getState().clearSceneForProject(null);
    expectCleared();
  });

  it("clearSceneForProject keeps a scene that belongs to the project", () => {
    stale();
    useInkViewerStore.getState().clearSceneForProject(LIMESTONE_ROOT);
    expect(useInkViewerStore.getState().engineState).toBe(LIMESTONE_BUILT);
    useInkViewerStore.getState().clearSceneForProject(ARBOR_ROOT);
    expectCleared();
  });
});

describe("viewer store requirements", () => {
  it("forgets an answer once the model, revision, source or instance changes", () => {
    const store = useInkViewerStore.getState();
    store.clearScene();
    store.setEngineState({ ...LIMESTONE_BUILT, sourceFingerprint: "fp-4" });
    for (const next of [
      { bundleRevision: 5 },
      { sourceFingerprint: "fp-5" },
      { caseRevision: 1 },
      { instanceId: "restarted" },
      { fileAbs: `${LIMESTONE_ROOT}/other.ink` },
      { target: "arm" },
      { build: { state: "building" } },
      { build: { state: "failed", message: "no drawable bodies" } },
      { build: { state: "building" } },
    ] satisfies Partial<InkEngineStateSummary>[]) {
      const base = { ...LIMESTONE_BUILT, sourceFingerprint: "fp-4" };
      useInkViewerStore.getState().setEngineState(base);
      const key = modelCheckKey(base, null);
      const settle = useInkViewerStore.getState().beginRequirements(key);
      settle({
        report: {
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
        },
      });
      expect(useInkViewerStore.getState().requirements.status).toBe("ready");
      useInkViewerStore.getState().setEngineState({ ...base, t: 1 });
      expect(useInkViewerStore.getState().requirements.status, "same scene").toBe("ready");
      useInkViewerStore.getState().setEngineState({ ...base, ...next });
      expect(useInkViewerStore.getState().requirements, JSON.stringify(next)).toMatchObject({
        status: "idle",
        report: null,
      });
    }
    useInkViewerStore.getState().setEngineState(LIMESTONE_BUILT);
    useInkViewerStore.getState().beginRequirements(modelCheckKey(LIMESTONE_BUILT, null));
    expect(useInkViewerStore.getState().requirements.status).toBe("running");
    useInkViewerStore.getState().beginModelOpen(`${ARBOR_ROOT}/arbor_press.ink`);
    expect(useInkViewerStore.getState().requirements.status).toBe("idle");
    useInkViewerStore.getState().clearScene();
  });
});

describe("viewer store overlay runs", () => {
  it("scopes a selected layer to the scene, even when the next model reuses its id", () => {
    const store = useInkViewerStore.getState;
    store().clearScene();
    const checks = {
      id: "verify:report",
      title: "Checks",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
    };
    const scene = { ...LIMESTONE_BUILT, overlays: [checks] };
    store().setEngineState(scene);
    expect(store().overlaySelection).toBeNull();
    store().setOverlaySelection(checks.id);
    store().setEngineState({ ...scene, t: 1, overlays: [checks, { ...checks, id: "other" }] });
    expect(store().overlaySelection).toBe(checks.id);
    store().setEngineState({ ...scene, fileAbs: `${LIMESTONE_ROOT}/other.ink` });
    expect(store().overlaySelection).toBeNull();
    store().clearScene();
  });

  it("retires a run when its model changes or starts rebuilding", () => {
    const store = useInkViewerStore.getState;
    store().clearScene();
    for (const next of [
      { instanceId: "restarted" },
      { fileAbs: `${LIMESTONE_ROOT}/other.ink` },
      { build: { state: "building" } },
      { build: { state: "failed" } },
      { target: "arm" },
      { sourceFingerprint: "edited" },
    ] satisfies Partial<InkEngineStateSummary>[]) {
      store().setEngineState(LIMESTONE_BUILT);
      store().setBusyOverlayKey("verify");
      store().setEngineState({ ...LIMESTONE_BUILT, t: 1, checks: [] });
      expect(store().busyOverlayKey, "same scene").toBe("verify");
      store().setEngineState({ ...LIMESTONE_BUILT, ...next });
      expect(store().busyOverlayKey, JSON.stringify(next)).toBeNull();
    }
    store().setEngineState(LIMESTONE_BUILT);
    store().setBusyOverlayKey("verify");
    const ticket = store().beginModelOpen(`${LIMESTONE_ROOT}/other.ink`);
    expect(store().busyOverlayKey).toBeNull();
    store().setBusyOverlayKey("study:thermal");
    expect(store().failModelOpen(ticket)).toBe(true);
    expect(store().busyOverlayKey).toBeNull();
    store().clearScene();
  });
});

describe("viewer store playhead", () => {
  it("returns a drag cut short by hiding to where it began, with nothing to report", () => {
    const store = useInkViewerStore.getState;
    store().clearScene();
    store().setMotionScene("limestone", [0, 10], 2);
    const stops = store().motion.timeCommitSeq;
    store().beginMotionScrub();
    store().setMotionTime(7);
    store().setMotionScene("limestone", null, 2);
    expect(store().motion).toMatchObject({ time: 2, scrubbing: false, timeCommitSeq: stops });
    store().clearScene();
  });
});
