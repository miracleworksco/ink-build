import { describe, expect, it } from "vite-plus/test";

import { modelStudies } from "../inkOverlays.logic";
import type { InkEngineStateSummary } from "./types";
import { modelCheckKey, useInkViewerStore } from "./viewerStore";

const LIMESTONE_ROOT = "/work/limestone";
const ARBOR_ROOT = "/work/arbor-press";

const LIMESTONE_BUILT: InkEngineStateSummary = {
  instanceId: "limestone-engine",
  project: LIMESTONE_ROOT,
  modelName: "Limestone",
  studies: [{ name: "hang", kind: "stress" }],
  file: "limestone.ink",
  fileAbs: `${LIMESTONE_ROOT}/limestone.ink`,
  bundleRevision: 4,
  build: { state: "ok" },
  catalog: [{ name: "Limestone", path: `${LIMESTONE_ROOT}/limestone.ink` }],
};

it("keeps a measured weight as current while the same build is moving", () => {
  const viewer = useInkViewerStore.getState();
  const mass = { total_g: 1250 };
  const pending = { ...LIMESTONE_BUILT, massState: "pending" as const, mass };
  viewer.setEngineState({ ...LIMESTONE_BUILT, mass });
  viewer.setEngineState({ ...pending, t: 2, mass: null });
  expect(useInkViewerStore.getState()).toMatchObject({
    displayMass: { grams: 1250, unweighed: 0 },
    displayMassStale: false,
  });
  viewer.setEngineState({ ...pending, massState: "failed" });
  expect(useInkViewerStore.getState().displayMass).toBeNull();
  viewer.clearScene();
});

describe("the model card's mass across edits", () => {
  const mass = { total_g: 1250 };
  const weighed = { grams: 1250, unweighed: 0 };
  const shown = () => {
    const { displayMass, displayMassStale } = useInkViewerStore.getState();
    return { displayMass, displayMassStale };
  };

  it("keeps the last weight, marked stale, while an edit rebuilds and re-weighs", () => {
    const viewer = useInkViewerStore.getState();
    viewer.setEngineState({ ...LIMESTONE_BUILT, target: "root", mass });
    expect(shown()).toEqual({ displayMass: weighed, displayMassStale: false });

    // The save: a building frame (which can omit the target), then a pending weigh of revision 5.
    viewer.setEngineState({
      ...LIMESTONE_BUILT,
      bundleRevision: 5,
      build: { state: "building" },
      mass: null,
    });
    expect(shown()).toEqual({ displayMass: weighed, displayMassStale: true });
    viewer.setEngineState({
      ...LIMESTONE_BUILT,
      target: "root",
      bundleRevision: 5,
      sourceFingerprint: "edited",
      massState: "pending",
      mass: null,
    });
    expect(shown()).toEqual({ displayMass: weighed, displayMassStale: true });

    // The new weight lands.
    viewer.setEngineState({
      ...LIMESTONE_BUILT,
      target: "root",
      bundleRevision: 5,
      sourceFingerprint: "edited",
      mass: { total_g: 900 },
    });
    expect(shown()).toEqual({
      displayMass: { grams: 900, unweighed: 0 },
      displayMassStale: false,
    });
    viewer.clearScene();
  });

  it("drops the weight for a failed rebuild, another model, target, engine or project", () => {
    for (const next of [
      { bundleRevision: 5, build: { state: "failed" as const, message: "x" } },
      {
        bundleRevision: 5,
        build: { state: "building" as const },
        fileAbs: "/work/limestone/arm.ink",
      },
      { bundleRevision: 5, build: { state: "building" as const }, target: "root/arm" },
      { bundleRevision: 5, build: { state: "building" as const }, instanceId: "other-engine" },
      { bundleRevision: 5, massState: "pending" as const, project: ARBOR_ROOT },
    ]) {
      const viewer = useInkViewerStore.getState();
      viewer.setEngineState({ ...LIMESTONE_BUILT, target: "root", mass });
      viewer.setEngineState({ ...LIMESTONE_BUILT, target: "root", mass: null, ...next });
      expect(shown()).toEqual({ displayMass: null, displayMassStale: false });
      viewer.clearScene();
    }
  });
});

describe("viewer store scene clearing", () => {
  const stale = () => {
    const store = useInkViewerStore.getState();
    store.setEngineState(LIMESTONE_BUILT);
    expect(modelStudies(useInkViewerStore.getState().engineState)).toEqual([
      { name: "hang", kind: "stress", label: "Stress" },
    ]);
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
    expect(modelStudies(state.engineState)).toEqual([]);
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

it("puts posed joints back for the next bot, as it does the rest of an inspection", () => {
  useInkViewerStore.setState({
    jointValues: { lift: 5 },
    jointSpins: { wheel: true },
    measured: {
      points: [
        [0, 0, 0],
        [1, 0, 0],
      ],
      anchors: [null, null],
    },
  });
  useInkViewerStore.getState().clearInspection();
  expect(useInkViewerStore.getState()).toMatchObject({
    jointValues: {},
    jointSpins: {},
    measured: null,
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

describe("viewer store geometry drags", () => {
  const wall = (limits: readonly [number, number]) => ({
    name: "wall",
    label: "Wall",
    unit: "mm",
    defaultValue: 2,
    limits,
    limitsDeclared: true,
    step: 0.005,
    live: "sweep" as const,
  });

  it("cancels back inside limits a save tightened mid-drag, and only for the drag's own gesture", () => {
    const store = useInkViewerStore.getState;
    store().setJointsForScene("model", [], [wall([1.2, 4])]);
    store().commitParamValue("wall", 3.5);
    const gesture = store().beginParamDrag("wall")!;
    // A second grab while one is held takes nothing over.
    expect(store().beginParamDrag("wall")).toBeNull();
    store().setParamValue("wall", 3.8);
    // A save tightens the wall to 3 at most while the slider is held.
    store().setJointsForScene("model", [], [wall([1.2, 3])]);
    expect(store().paramDrag?.gesture).toBe(gesture);
    store().cancelParamDrag(gesture + 1);
    expect(store().paramDrag?.gesture).toBe(gesture);
    store().cancelParamDrag(gesture);
    expect(store().paramValues).toEqual({ wall: 3 });
    store().clearScene();
  });

  it("shows no file mass on a scene that previews other values", () => {
    const store = useInkViewerStore.getState;
    const mass = { total_g: 1250 };
    store().setEngineState({ ...LIMESTONE_BUILT, mass });
    expect(store().displayMass).not.toBeNull();
    // A stale reading would be the file's wall on the preview's shape.
    store().setEngineState({ ...LIMESTONE_BUILT, mass, params: { wall: 6 }, showsFile: false });
    expect(store().displayMass).toBeNull();
    store().setEngineState({
      ...LIMESTONE_BUILT,
      mass,
      shownSweep: { name: "wall", lo: 2, hi: 8, t: 0 },
    });
    expect(store().displayMass).toBeNull();
    store().clearScene();
  });
});
