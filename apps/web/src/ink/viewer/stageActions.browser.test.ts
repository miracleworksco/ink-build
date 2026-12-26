import { describe, expect, it, vi } from "vite-plus/test";

import { stubGlobal } from "../../../test/render";
import { toastManager } from "../../components/ui/toast";
import type { InkRequirementItem } from "../inkEvidence.logic";
import type { InkCheckSummary } from "../InkModelCard";
import type { InkOverlaySummary } from "../inkOverlays.logic";
import { useInkSectionCutStore } from "../inkSectionCut";
import type { WitnessOverlay } from "../vendor/ink-viewport.js";
import { createInkStageActions, type PendingOverlayJob } from "./stageActions";
import type { InkSseEventPayload } from "./types";
import { makeStageRefs } from "./stageTestHelpers";
import { useInkViewerStore } from "./viewerStore";

const witness = (id: string, part: string): WitnessOverlay => ({
  id,
  label: id,
  severity: "error",
  parts: [part],
  radius_mm: 2,
  geometry: { kind: "point", at_mm: [0, 0, 0] },
  camera_focus: { target_mm: [0, 0, 0], radius_mm: 4 },
});

const BOLT: InkCheckSummary = {
  name: "Interference",
  status: "fail",
  detail: "bolt hits the bracket",
  part: "root/bolt",
};
const ARM: InkCheckSummary = {
  name: "Thin wall",
  status: "warn",
  detail: "0.6 mm wall",
  part: "root/arm",
};

const VERIFY: InkOverlaySummary = {
  id: "verify:report",
  title: "Checks",
  visible: true,
  vectorCount: 0,
  polylineCount: 0,
  witnesses: [witness("clash-bolt", "root/bolt"), witness("wall-arm", "root/arm")],
};

/** A stage whose viewport has geometry for `knows` (every part when omitted). */
function stage({ knows, loaded = false }: { knows?: readonly string[]; loaded?: boolean } = {}) {
  const viewport = {
    focusPart: vi.fn((query: string) => knows?.includes(query) ?? true),
    selectPart: vi.fn((query: string | null) => (query && knows?.includes(query) ? [0] : [])),
    focusWitness: vi.fn(() => true),
    resetHome: vi.fn(),
    setCameraPose: vi.fn(),
    player: {
      getCameraState: () => ({ eye: [0, 0, 100], center: [0, 0, 0] }),
      getInstancePaths: () => ["root/post", "other/tip", "root/tip"],
      matchParts: (query: string) => (knows?.includes(query) ? [0] : []),
      focusInstances: vi.fn(() => true),
    },
  };
  const refs = makeStageRefs(viewport, loaded ? "inst-1:1" : null);
  const pendingOverlayJobs = new Map<string, PendingOverlayJob>();
  const pointAt = vi.fn();
  const syncCamera = vi.fn();
  let disposed = false;
  const errorMessages: (string | null)[] = [];
  const actions = createInkStageActions({
    refs,
    isDisposed: () => disposed,
    setStageError: (error) => errorMessages.push(error?.title ?? null),
    clearOverlayError: vi.fn(),
    registerOverlayJob: (id, job) => {
      pendingOverlayJobs.set(id, job);
    },
    verifyUnsupportedRef: { current: false },
    postSelection: vi.fn(),
    pointAt,
    syncCamera,
  });
  return {
    actions,
    viewport,
    pendingOverlayJobs,
    pointAt,
    syncCamera,
    errorMessages,
    dispose: () => {
      disposed = true;
    },
  };
}

describe("stage actions: focusing a check", () => {
  it("pauses on the current failure, frames both exact paths and ignores retired targets", () => {
    const check = {
      ...BOLT,
      id: "require:gap",
      witnessT: 0.453125,
      witnessPair: ["root/post", "root/tip"],
    } as const;
    const state = {
      instanceId: "inst-1",
      bundleRevision: 1,
      fileAbs: "/stage.ink",
      checks: [check],
      timeSpan: [0, 1] as const,
      overlays: [VERIFY],
    };
    const store = useInkViewerStore.getState();
    useInkViewerStore.setState({ engineState: state, openingModelPath: null });
    store.setMotionScene("stage", [0, 1], 0);
    store.setMotionPlaying(true);
    const before = useInkViewerStore.getState().motion.timeCommitSeq;
    const { actions, viewport } = stage({ loaded: true });
    actions.focusCheck(check);
    expect(useInkViewerStore.getState().motion).toMatchObject({
      time: check.witnessT,
      playing: false,
      timeCommitSeq: before + 1,
    });
    expect(viewport.player.focusInstances).toHaveBeenCalledWith([0, 2], true);
    expect(viewport.focusWitness).not.toHaveBeenCalled();
    store.setMotionTime(0.9);
    useInkViewerStore.setState({ engineState: { ...state, checks: [] } });
    actions.focusCheck(check);
    useInkViewerStore.setState({ engineState: { ...state, bundleRevision: 2 } });
    actions.focusCheck(check);
    expect(useInkViewerStore.getState().motion.time).toBe(0.9);
    expect(viewport.player.focusInstances).toHaveBeenCalledTimes(1);
    store.setMotionScene(null, null, 0);
    const stationary = { ...BOLT, id: check.id, witnessPair: check.witnessPair };
    useInkViewerStore.setState({ engineState: { ...state, checks: [stationary], timeSpan: null } });
    const after = useInkViewerStore.getState().motion;
    actions.focusCheck(stationary);
    expect(viewport.player.focusInstances).toHaveBeenCalledTimes(2);
    expect(useInkViewerStore.getState().motion).toBe(after);
  });

  it("flies to the latest check once Verify lands, not the one that started it", async () => {
    useInkViewerStore.setState({
      engineState: null,
      busyOverlayKey: null,
      overlaySelection: null,
    });
    using _server = stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve(
          url === "/api/ink/overlays/verify"
            ? new Response(JSON.stringify({ jobId: "verify-1" }), { status: 202 })
            : new Response("{}"),
        ),
      ),
    );
    const { actions, viewport, pendingOverlayJobs } = stage();

    actions.focusCheck(BOLT);
    await vi.waitFor(() => expect(pendingOverlayJobs.has("verify-1")).toBe(true));
    actions.focusCheck(ARM);
    expect(viewport.focusPart).toHaveBeenLastCalledWith("root/arm", true);

    pendingOverlayJobs.get("verify-1")?.onReady?.(VERIFY);
    await vi.waitFor(() => expect(viewport.focusWitness).toHaveBeenCalled());
    expect(viewport.focusWitness).toHaveBeenCalledOnce();
    expect(viewport.focusWitness).toHaveBeenCalledWith("verify:report", "wall-arm", true);
  });

  it.each(["another part", "manual navigation", "a view cube drag"])(
    "leaves the camera alone when Verify lands after %s",
    async (move) => {
      useInkViewerStore.setState({
        engineState: null,
        busyOverlayKey: null,
        overlaySelection: null,
      });
      using _server = stubGlobal(
        "fetch",
        vi.fn((url: string) =>
          Promise.resolve(
            url === "/api/ink/overlays/verify"
              ? new Response(JSON.stringify({ jobId: "verify-2" }), { status: 202 })
              : new Response("{}"),
          ),
        ),
      );
      const { actions, viewport, pendingOverlayJobs, syncCamera } = stage();

      actions.focusCheck(BOLT);
      await vi.waitFor(() => expect(pendingOverlayJobs.has("verify-2")).toBe(true));
      if (move === "manual navigation") actions.cancelPendingFocus();
      else if (move === "a view cube drag") {
        syncCamera.mockClear();
        actions.noteOrbit();
        // The engine hears of the new view, as it does of a drag on the canvas.
        expect(syncCamera.mock.calls).toEqual([[true]]);
      } else actions.focusPart("root/arm");

      pendingOverlayJobs.get("verify-2")?.onReady?.(VERIFY);
      await Promise.resolve();
      await Promise.resolve();
      expect(viewport.focusWitness).not.toHaveBeenCalled();
    },
  );

  it("does not let Verify override a newer check that already focused an existing witness", async () => {
    const EXISTING: InkOverlaySummary = {
      id: "sim:load:stress",
      title: "Stress",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
      witnesses: [witness("stress-arm", "root/arm")],
    };
    useInkViewerStore.setState({
      engineState: {
        instanceId: "inst-1",
        fileAbs: "/proj/model.ink",
        bundleRevision: 1,
        overlays: [EXISTING],
      } as unknown as ReturnType<typeof useInkViewerStore.getState>["engineState"],
      busyOverlayKey: null,
      overlaySelection: null,
    });
    using _server = stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve(
          url === "/api/ink/overlays/verify"
            ? new Response(JSON.stringify({ jobId: "verify-3" }), { status: 202 })
            : new Response("{}"),
        ),
      ),
    );
    const { actions, viewport, pendingOverlayJobs } = stage();

    actions.focusCheck(BOLT);
    await vi.waitFor(() => expect(pendingOverlayJobs.has("verify-3")).toBe(true));
    actions.focusCheck(ARM);
    await vi.waitFor(() =>
      expect(viewport.focusWitness).toHaveBeenCalledWith("sim:load:stress", "stress-arm", true),
    );
    viewport.focusWitness.mockClear();

    pendingOverlayJobs.get("verify-3")?.onReady?.(VERIFY);
    await Promise.resolve();
    await Promise.resolve();
    expect(viewport.focusWitness).not.toHaveBeenCalled();
  });
});

describe("stage actions: Show in 3D and framing", () => {
  it("points at the accepted BOM fallback, replacing it on a miss or clear", () => {
    using _server = stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}"))),
    );
    using _note = vi.spyOn(toastManager, "add").mockImplementation(() => "note");
    const { actions, pointAt } = stage({ knows: ["root/motor"], loaded: true });
    actions.focusPart("root/motor/(rotor stator)");
    actions.focusPart("gone");
    actions.focusPart("root/motor");
    actions.clearSelection();
    expect(pointAt.mock.calls).toEqual([["root/motor"], [null], ["root/motor"], [null]]);
  });

  it("says calmly when the scene on screen has no shape for a part, one note at a time", () => {
    useInkViewerStore.setState({ selectedPart: { part: "root/arm", instance: null } });
    using _server = stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}"))),
    );
    using add = vi.spyOn(toastManager, "add").mockImplementation(() => "note");
    using close = vi.spyOn(toastManager, "close").mockImplementation(() => undefined);
    const { actions, viewport, syncCamera } = stage({ knows: ["root/arm"], loaded: true });

    actions.focusPart("root/cables/usb-c-lead");
    expect(syncCamera).not.toHaveBeenCalled();
    expect(add).toHaveBeenCalledOnce();
    expect(add.mock.calls[0]![0]).toMatchObject({
      type: "info",
      title: "usb-c-lead isn't in the viewer",
    });
    expect(viewport.selectPart).not.toHaveBeenCalled();
    expect(useInkViewerStore.getState().selectedPart?.part).toBe("root/arm");

    actions.focusPart("root/cables/usb-c-lead");
    expect(close).toHaveBeenCalledWith("note");
    expect(add).toHaveBeenCalledTimes(2);

    // Finding a part clears the note instead of leaving it over the framed part.
    close.mockClear();
    actions.focusPart("root/arm");
    expect(close).toHaveBeenCalledWith("note");
    expect(add).toHaveBeenCalledTimes(2);
    expect(viewport.selectPart).toHaveBeenCalledWith("root/arm");
    // A local flight: the settled pose goes to the engine and stale marks drop.
    expect(syncCamera).toHaveBeenCalledWith(true);
  });

  it("closes the note when another model opens or the scene it was about goes", () => {
    using _server = stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}"))),
    );
    let next = 0;
    using _add = vi.spyOn(toastManager, "add").mockImplementation(() => `note-${++next}`);
    using close = vi.spyOn(toastManager, "close").mockImplementation(() => undefined);
    const { actions } = stage({ knows: [], loaded: true });

    actions.focusPart("root/gone");
    actions.openModel("/proj/other.ink");
    expect(close).toHaveBeenCalledWith("note-1");

    actions.focusPart("root/gone");
    close.mockClear();
    actions.dismissSceneNotes();
    expect(close).toHaveBeenCalledWith("note-2");
    // Nothing left to close a second time.
    actions.dismissSceneNotes();
    expect(close).toHaveBeenCalledOnce();
  });

  it("names the parts a view could not be drawn whole for, until a view is whole", () => {
    using add = vi.spyOn(toastManager, "add").mockImplementation(() => "note");
    using close = vi.spyOn(toastManager, "close").mockImplementation(() => undefined);
    const { actions } = stage({ knows: [], loaded: true });
    actions.noteUndrawn(["root/cover/hinge"]);
    actions.noteUndrawn(["root/cover/hinge", "root/lid", "root/foot"]);
    expect(add.mock.calls.map(([{ title }]) => title)).toEqual([
      "hinge isn't fully drawn",
      "hinge and 2 more parts aren't fully drawn",
    ]);
    close.mockClear();
    actions.noteUndrawn([]);
    expect(close).toHaveBeenCalledExactlyOnceWith("note");
    expect(add).toHaveBeenCalledTimes(2);
  });

  it("stays quiet while the scene is still on its way", () => {
    using add = vi.spyOn(toastManager, "add").mockImplementation(() => "note");
    const { actions, viewport } = stage({ knows: [], loaded: false });
    actions.focusPart("root/arm");
    expect(add).not.toHaveBeenCalled();
    expect(viewport.focusPart).not.toHaveBeenCalled();
    expect(useInkViewerStore.getState().open).toBe(true);
  });

  it("frames the selected part, and the whole model when nothing selected is on screen", () => {
    const { actions, viewport, syncCamera } = stage({ knows: ["root/arm"], loaded: true });
    useInkViewerStore.setState({ selectedPart: { part: "root/arm", instance: 2 } });
    actions.frameSelection();
    expect(viewport.focusPart).toHaveBeenLastCalledWith("root/arm", true);
    expect(viewport.resetHome).not.toHaveBeenCalled();

    useInkViewerStore.setState({ selectedPart: { part: "root/gone", instance: null } });
    actions.frameSelection();
    // Fitting the model keeps the angle the person turned it to; only Home gives that up.
    expect(viewport.focusPart).toHaveBeenLastCalledWith("", true);
    expect(viewport.resetHome).not.toHaveBeenCalled();

    useInkViewerStore.setState({ selectedPart: null });
    actions.resetView();
    expect(viewport.resetHome).toHaveBeenCalledOnce();
    expect(syncCamera.mock.calls).toEqual([[true], [true], [true]]);
  });

  it("respects reduced motion when framing, resetting or visiting a witness", async () => {
    using _media = vi
      .spyOn(window, "matchMedia")
      .mockReturnValue({ matches: true } as MediaQueryList);
    using _server = stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}"))),
    );
    const { actions, viewport } = stage({ knows: ["root/arm"] });
    useInkViewerStore.setState({ selectedPart: { part: "root/arm", instance: 2 } });
    actions.frameSelection();
    expect(viewport.focusPart).toHaveBeenCalledWith("root/arm", false);
    actions.resetView();
    expect(viewport.resetHome).toHaveBeenCalledWith(false);
    actions.focusWitness("verify:report", "wall-arm");
    await vi.waitFor(() =>
      expect(viewport.focusWitness).toHaveBeenCalledWith("verify:report", "wall-arm", false),
    );
  });

  it("checks the camera after a local witness flight without posting it twice", async () => {
    useInkViewerStore.setState({
      engineState: { overlays: [VERIFY] } as unknown as ReturnType<
        typeof useInkViewerStore.getState
      >["engineState"],
      overlaySelection: "verify:report",
    });
    using _server = stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}"))),
    );
    const { actions, viewport, syncCamera } = stage();
    const destination = { eye: [10, 20, 30], center: [1, 2, 3] };
    Object.assign(viewport.player, { fly: { to: destination } });
    actions.focusWitness("verify:report", "wall-arm");
    await vi.waitFor(() => expect(viewport.focusWitness).toHaveBeenCalled());
    // The witness focus POST already tells the engine; the check only clears stale marks.
    expect(syncCamera).toHaveBeenCalledWith(false);
    // A wheel interrupts the glide before the engine replies.
    actions.cancelPendingFocus();
    Object.assign(viewport.player, { fly: null });
    const echo: InkSseEventPayload = {
      type: "camera_command",
      pose: { eye: [10, 20, 30], target: [1, 2, 3] },
    };
    expect(actions.consumeWitnessEcho({ ...echo, origin: "another-thread" })).toBe(false);
    expect(
      actions.consumeWitnessEcho({ ...echo, pose: { eye: [10, 20, 30], target: [4, 5, 6] } }),
    ).toBe(false);
    expect(actions.consumeWitnessEcho(echo)).toBe(true);
    expect(actions.consumeWitnessEcho(echo)).toBe(false);
  });
});

describe("stage actions: showing a check", () => {
  it("assembles, reveals and uncuts the model around the spot it flies to", async () => {
    using _server = stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}"))),
    );
    const { actions, viewport } = stage({ knows: ["root/arm", "root/bolt"] });
    const initial = useInkViewerStore.getState();
    const cut = useInkSectionCutStore.getState();
    const box = [
      [-10, -10, -10],
      [10, 10, 10],
    ] as const;
    const overlays = [VERIFY];
    try {
      useInkViewerStore.setState({
        engineState: { overlays },
        overlaySelection: VERIFY.id,
        hidden: [0, 2],
        selectedParts: [{ part: "other/tip", instance: 1 }],
        isolated: true,
      });
      initial.setExplode(0.5);
      // Keeps z above 5, so the witness at the origin is cut away.
      cut.toggle();
      cut.place(box, null);
      useInkSectionCutStore.setState({ axis: 2, position: 5, flipped: false });
      actions.focusWitness(VERIFY.id, "wall-arm");
      await vi.waitFor(() => expect(viewport.focusWitness).toHaveBeenCalledOnce());
      expect(useInkViewerStore.getState()).toMatchObject({
        explodeOpen: false,
        hidden: [2],
        isolated: false,
      });
      expect(useInkSectionCutStore.getState().active).toBe(false);

      // Undo brings the cut back knowing where it was put, though a hidden part had pulled it in.
      cut.toggle();
      cut.setAxis(2);
      cut.place(box, null);
      cut.setPosition(8);
      cut.refit([box[0], [10, 10, 2]]);
      expect(useInkSectionCutStore.getState().position).toBe(2);
      using note = vi.spyOn(toastManager, "add");
      actions.focusWitness(VERIFY.id, "wall-arm");
      await vi.waitFor(() => expect(viewport.focusWitness).toHaveBeenCalledTimes(2));
      expect(useInkSectionCutStore.getState().active).toBe(false);
      const undo = note.mock.lastCall?.[0]?.actionProps?.onClick as (() => void) | undefined;
      undo!();
      expect(useInkSectionCutStore.getState()).toMatchObject({ active: true, position: 2 });
      cut.refit(box);
      expect(useInkSectionCutStore.getState().position).toBe(8);
      cut.close();

      // A cut that shows the spot stays.
      cut.toggle();
      useInkSectionCutStore.setState({ axis: 2, position: -5, flipped: false });
      actions.focusWitness(VERIFY.id, "wall-arm");
      await vi.waitFor(() => expect(viewport.focusWitness).toHaveBeenCalledTimes(3));
      expect(useInkSectionCutStore.getState().active).toBe(true);
    } finally {
      cut.close();
      cut.setAxis(1);
      useInkViewerStore.setState(initial, true);
    }
  });
});

describe("stage actions: opening a model", () => {
  /**
   * `/api/ink/open` answers each file only when the test says so. Answers settle in the order
   * given, so a later sentinel's failure landing proves every earlier answer was handled.
   */
  function serveOpens() {
    const answers = new Map<string, (status: number) => void>();
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((resolve) => {
          const { file } = JSON.parse(String(init.body)) as { file: string };
          answers.set(file, (status) => resolve(new Response("{}", { status })));
        }),
    );
    return { fetchMock, answer: (file: string, status: number) => answers.get(file)?.(status) };
  }
  const failed = (name: string) => `Couldn't open ${name}. Try opening it again.`;

  it("keeps a slow failure of the previous pick from covering the model opened after it", async () => {
    const { fetchMock, answer } = serveOpens();
    using _server = stubGlobal("fetch", fetchMock);
    const { actions, errorMessages } = stage();

    actions.openModel("/proj/arm/frame.ink");
    actions.openModel("/proj/base/frame.ink");
    expect(useInkViewerStore.getState().openingModelPath).toBe("/proj/base/frame.ink");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    answer("/proj/base/frame.ink", 200);
    answer("/proj/arm/frame.ink", 500);
    actions.openModel("/proj/sentinel.ink");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    answer("/proj/sentinel.ink", 500);
    await vi.waitFor(() => expect(errorMessages.at(-1)).toBe(failed("sentinel")));
    expect(errorMessages).toEqual([null, null, null, failed("sentinel")]);
    useInkViewerStore.setState({ openingModelPath: null });
  });

  it("says calmly which model failed, and a newer pick clears it", async () => {
    const { fetchMock, answer } = serveOpens();
    using _server = stubGlobal("fetch", fetchMock);
    const { actions, errorMessages } = stage();

    actions.openModel("/proj/arm/frame.ink");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    answer("/proj/arm/frame.ink", 500);
    await vi.waitFor(() => expect(errorMessages.at(-1)).toBe(failed("frame")));
    expect(useInkViewerStore.getState().openingModelPath).toBeNull();

    actions.openModel("/proj/gimbal.ink");
    expect(errorMessages.at(-1)).toBeNull();
    expect(useInkViewerStore.getState().openingModelPath).toBe("/proj/gimbal.ink");
    useInkViewerStore.setState({ openingModelPath: null });
  });

  it("stays silent when the stage closed before the open failed", async () => {
    const { fetchMock, answer } = serveOpens();
    using _server = stubGlobal("fetch", fetchMock);
    const closed = stage();
    const sentinel = stage();

    closed.actions.openModel("/proj/arm/frame.ink");
    sentinel.actions.openModel("/proj/sentinel.ink");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    closed.dispose();
    answer("/proj/arm/frame.ink", 500);
    answer("/proj/sentinel.ink", 500);
    await vi.waitFor(() => expect(sentinel.errorMessages.at(-1)).toBe(failed("sentinel")));
    expect(closed.errorMessages).toEqual([null]);
    useInkViewerStore.setState({ openingModelPath: null });
  });
});

const LONG_SCREW: InkRequirementItem = {
  name: "long-screw-into-block",
  verdict: "no",
  strength: "proven",
  covers: { out: "every value" },
  accuracy: 0.05,
  paramSpans: { out: [0, 1] },
  headline: null,
  detail: null,
  leftOut: [],
  witness: [10, 0, 0],
  atWitnessParts: ["built/missing", "built/block"],
  depth: 1.175,
  source: null,
};

const SCENE = { instanceId: "e1", fileAbs: "/work/build-order.ink", bundleRevision: 3 } as const;

describe("stage actions: requirements", () => {
  it("flies close to a failed requirement's witness and selects the part there", () => {
    useInkViewerStore.setState({ engineState: SCENE, open: false, selectedPart: null });
    using _server = stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}"))),
    );
    const { actions, viewport, syncCamera } = stage({ knows: ["built/block"] });

    actions.focusRequirement(LONG_SCREW);
    expect(useInkViewerStore.getState().open).toBe(true);
    expect(viewport.setCameraPose).toHaveBeenCalledWith([10, 0, 40], [10, 0, 0], true);
    expect(viewport.selectPart).toHaveBeenLastCalledWith("built/block");
    expect(useInkViewerStore.getState().selectedPart?.part).toBe("built/block");
    expect(syncCamera).toHaveBeenCalledWith(true);
  });

  it("prefers a loaded Verify witness naming the requirement, else frames its part", async () => {
    const verify: InkOverlaySummary = {
      ...VERIFY,
      witnesses: [{ ...witness("w-screw", "built/block"), label: "long-screw-into-block" }],
    };
    useInkViewerStore.setState({
      engineState: { ...SCENE, overlays: [verify] },
      overlaySelection: null,
    });
    using _server = stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}"))),
    );
    const { actions, viewport, pointAt } = stage({ knows: ["built/block"] });
    actions.focusRequirement(LONG_SCREW);
    await vi.waitFor(() =>
      expect(viewport.focusWitness).toHaveBeenCalledWith("verify:report", "w-screw", true),
    );
    expect(viewport.setCameraPose).not.toHaveBeenCalled();

    useInkViewerStore.setState({ engineState: SCENE });
    actions.focusRequirement({ ...LONG_SCREW, witness: null });
    expect(viewport.focusPart).toHaveBeenLastCalledWith("built/block", true);
    expect(pointAt.mock.calls).toEqual([[null], ["built/block"]]);
  });

  it("runs requirements only when asked, and drops an answer for a scene that moved on", async () => {
    useInkViewerStore.setState({ engineState: SCENE, openingModelPath: null });
    let answer: (response: Response) => void = () => undefined;
    const fetch = vi.fn(
      (_url: string) =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    using _server = stubGlobal("fetch", fetch);
    const { actions } = stage();
    expect(fetch).not.toHaveBeenCalled();

    actions.runRequirements();
    actions.runRequirements();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/ink/checks/require");
    expect(useInkViewerStore.getState().requirements.status).toBe("running");

    // A rebuild lands while the run is out: its answer must not attach to the new revision.
    useInkViewerStore.getState().setEngineState({ ...SCENE, bundleRevision: 4 });
    expect(useInkViewerStore.getState().requirements.status).toBe("idle");
    answer(
      new Response(
        JSON.stringify({
          report: { counts: {}, requirements: [] },
          scene: {
            fileAbs: SCENE.fileAbs,
            instanceId: SCENE.instanceId,
            bundleRevision: 3,
            sourceFingerprint: null,
            target: null,
          },
        }),
      ),
    );
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(useInkViewerStore.getState().requirements.status).toBe("idle");

    // A 200 response whose `scene` names a different file or revision is rejected even if the viewport stayed put.
    actions.runRequirements();
    answer(
      new Response(
        JSON.stringify({
          report: { counts: { yes: 9 }, requirements: [] },
          scene: {
            fileAbs: "/work/other-model.ink",
            instanceId: SCENE.instanceId,
            bundleRevision: 4,
            sourceFingerprint: null,
            target: null,
          },
        }),
      ),
    );
    await vi.waitFor(() => expect(useInkViewerStore.getState().requirements.status).toBe("idle"));
    expect(useInkViewerStore.getState().requirements.report).toBeNull();

    // A failed pick returns to the same scene. Retrying must retire the first run.
    actions.runRequirements();
    const first = answer;
    const ticket = useInkViewerStore.getState().beginModelOpen("/work/missing.ink");
    useInkViewerStore.getState().failModelOpen(ticket);
    actions.runRequirements();
    first(Response.json({ error: "Old run expired" }, { status: 409 }));
    answer(
      new Response(
        JSON.stringify({
          report: { counts: { yes: 1 }, requirements: [] },
          scene: {
            fileAbs: SCENE.fileAbs,
            instanceId: SCENE.instanceId,
            bundleRevision: 4,
            sourceFingerprint: null,
            target: null,
          },
        }),
      ),
    );
    await vi.waitFor(() => expect(useInkViewerStore.getState().requirements.status).toBe("ready"));
    expect(useInkViewerStore.getState().requirements.report?.counts).toEqual({ yes: 1 });
  });
});
