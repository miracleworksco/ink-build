import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { StrictMode, useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { toastManager } from "../../components/ui/toast";
import { shouldTypeToFocusComposer } from "../../components/chat/composerFocusRedirect";
import { InkExplodeBar } from "../InkExplodeBar";
import { useInkMarkupStore } from "../inkMarkupStore";
import type { InkOverlaySummary } from "../inkOverlays.logic";
import { InkMeasureReadout, useInkPicking } from "../InkMeasureOverlay";
import { InkPartsSurface } from "../InkPartsSurface";
import { useInkSectionCutStore } from "../inkSectionCut";
import { InkSectionCutBar } from "../InkSectionCutBar";
import { InkStageTopLane, usePartInspection } from "../InkViewerOverlay";
import { makeBomReport, seedProcurementStore } from "../testHelpers";
import { useInkProcurementStore } from "../useInkProcurement";
import type { PartOverride, PickResult, SlicePlane } from "../vendor/ink-viewport.js";
import { useRightPanelStore } from "../../rightPanelStore";
import { InkViewCube } from "../InkViewCube";
import { InkCanvasMenu } from "./InkCanvasMenu";
import { InkModeHud } from "./InkModeHud";
import { mergeOverlaySummary, useInkOverlayPush } from "./overlayController";
import type { OverrideLayers } from "./partOverrides";
import { InkStageFrameProbe, useInkStageFraming } from "./stageFrame";
import { makeTestStage } from "./stageTestHelpers";
import type { InkEngineStateSummary, InkStageRefs } from "./types";
import { useInkExplodeController } from "./useInkExplodeController";
import { useInkJointsController } from "./useInkJointsController";
import { useInkMotionController } from "./useInkMotionController";
import { useInkSectionCutController } from "./useInkSectionCutController";
import { VIEWER_MODES, activeViewerModes, setInkMeasuring, type ViewerModeId } from "./viewerModes";
import { useInkViewerStore } from "./viewerStore";

const PATHS = ["root/frame", "root/motor", "root/screw"];
const FLOW = {
  id: "flow:duct:velocity",
  title: "Air velocity",
  visible: true,
  vectorCount: 0,
  polylineCount: 1,
};
const CHECKS = {
  id: "verify:report",
  title: "Checks",
  visible: true,
  vectorCount: 0,
  polylineCount: 0,
  witnesses: [
    {
      id: "thin",
      label: "Thin wall",
      severity: "warning",
      parts: [PATHS[2]!],
      radius_mm: 2,
      geometry: { kind: "point", at_mm: [40, 0, 0] },
    },
  ],
} satisfies InkOverlaySummary;
const BUILT: InkEngineStateSummary = {
  instanceId: "rig",
  fileAbs: "/work/rig/rig.ink",
  bundleRevision: 1,
  build: { state: "ok" },
  overlays: [FLOW],
};

/** A viewport that remembers what it was last told to draw, and where it was sent. */
function fakeViewport() {
  const drawn = {
    overrides: new Map<string | number, PartOverride>(),
    slice: null as SlicePlane | null,
    pick: null as PickResult | null,
    /** How many more looks find the picture still moving. */
    busy: 0,
    looks: 0,
    lit: [] as readonly number[],
    moves: [] as string[],
    poses: [] as (readonly number[])[],
  };
  const matchParts = (query: string) =>
    PATHS.flatMap((path, i) => (path === query || path.startsWith(`${query}/`) ? [i] : []));
  const viewport = {
    bundleRevision: 1,
    player: {
      getCameraState: () => ({ eye: [100, -100, 80], center: [0, 0, 0], yaw: 0, pitch: 0 }),
      getInstancePaths: () => PATHS,
      getSelectedInstances: () => [...drawn.lit],
      matchParts,
      focusInstances: () => true,
      state: {
        baseXf: new Float32Array(
          PATHS.flatMap((_, i) => [1, 0, 0, i * 20, 0, 1, 0, 0, 0, 0, 1, 0]),
        ),
        bundle: {
          manifest: {
            lo: [0, 0, 0],
            hi: [50, 10, 10],
            instances: PATHS.map((path) => ({ path, body: 0 })),
            bodies: [{ bounds_lo: [0, 0, 0], bounds_hi: [10, 10, 10], empty: false }],
          },
        },
      },
    },
    pick: async () => {
      drawn.looks += 1;
      if (drawn.busy === 0) return drawn.pick;
      drawn.busy -= 1;
      return "busy" as const;
    },
    setPartOverrides: (next: Map<string | number, PartOverride>) => (drawn.overrides = next),
    clearPartOverrides: () => (drawn.overrides = new Map()),
    setSlicePlane: (plane: SlicePlane | null) => (drawn.slice = plane),
    setSimOverlays: () => undefined,
    clearSimOverlays: () => undefined,
    selectInstances: (instances: readonly number[]) => void (drawn.lit = instances),
    selectPart: (query: string | null) => (query ? matchParts(query) : []),
    focusPart: (query: string) => {
      drawn.moves.push(query);
      return query === "" || matchParts(query).length > 0;
    },
    focusWitness: (_overlay: string, id: string) => {
      drawn.moves.push(`witness ${id}`);
      return true;
    },
    resetHome: () => drawn.moves.push("home"),
    setCameraPose: (eye: readonly number[]) => void drawn.poses.push(eye),
  };
  return { drawn, viewport };
}

/** The stage's own controllers, HUD and Parts panel over that viewport. */
function Stage({ refs, cube }: { readonly refs: InkStageRefs; readonly cube: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const bounds = useInkStageFraming(refs.viewportRef);
  const drawing = useInkMarkupStore((state) => state.active);
  const measuring = useInkViewerStore((state) => state.measuring);
  const points = useInkViewerStore((state) => state.measurePoints);
  usePartInspection(refs, "rig:1", 1);
  useInkOverlayPush(refs, 1);
  useInkPicking(refs, canvas, true, 1, drawing);
  useInkMotionController({
    refs,
    covered: false,
    stageActive: true,
    canvasVisible: true,
    markupActive: drawing,
    motionSceneKey: null,
    visibleMotionSpan: null,
  });
  useInkJointsController({
    refs,
    target: null,
    sceneKey: null,
    engineBundleRevision: null,
    sceneRevision: 1,
  });
  useInkSectionCutController({ refs, sceneKey: "rig", sceneRevision: 1 });
  useInkExplodeController({ refs, sceneKey: "rig", sceneRevision: 1 });
  return (
    <div ref={bounds} className="bg-background text-foreground">
      <canvas
        ref={canvas}
        tabIndex={-1}
        data-ink-model-canvas=""
        className="fixed inset-0 size-full"
      />
      <InkStageTopLane>
        {measuring ? <InkMeasureReadout points={points} /> : null}
        <InkSectionCutBar />
        <InkExplodeBar />
      </InkStageTopLane>
      <InkModeHud
        viewportRef={refs.viewportRef}
        environmentId={EnvironmentId.make("local")}
        threadId="thread"
      />
      {drawing ? null : (
        <InkCanvasMenu
          viewportRef={refs.viewportRef}
          canvasRef={canvas}
          environmentId={EnvironmentId.make("local")}
          threadId="thread"
        />
      )}
      {cube ? (
        <InkViewCube
          viewportRef={refs.viewportRef}
          onSetView={() => undefined}
          onOrbit={() => undefined}
          onResetView={() => undefined}
        />
      ) : null}
      {/* A MacBook Air's chat column beside the sidebar and Parts at its default width. */}
      <div className="pointer-events-none fixed top-12 right-[540px] bottom-0 left-64">
        <InkStageFrameProbe bottomOffsetPx={148} />
      </div>
      <div
        data-preview-panel-mode="inline"
        className="fixed inset-y-12 right-0 z-40 flex w-[540px] flex-col bg-background"
      >
        <InkPartsSurface />
      </div>
    </div>
  );
}

const part = (name: string, path: string) => ({
  id: name,
  name,
  instance_paths: [path],
  quantity: 1,
  material: "PETG",
  material_inferred: false,
  envelope_mm: [10, 20, 30] as const,
  estimation_assumptions: "",
  classification_reason: "",
});

const store = useInkViewerStore.getState;
const select = (index: number) =>
  store().actions.selectParts([{ part: PATHS[index]!, instance: index, point: null }]);

/** How each mode is entered. A new mode does not compile until it is listed, and so tested, here. */
const ENTER: Record<ViewerModeId, () => void> = {
  draw: () => useInkMarkupStore.getState().setActive(true),
  measure: () => setInkMeasuring(true),
  cut: () => useInkSectionCutStore.getState().toggle(),
  isolate: () => {
    select(0);
    useInkViewerStore.setState({ isolated: true });
  },
  inspect: () => useInkProcurementStore.getState().setPartKey("Motor"),
  selection: () => select(2),
  agent: () =>
    store().setEngineState({
      ...BUILT,
      ghosting: true,
      keepParts: ["root/frame"],
      partColors: { "root/screw": [1, 0, 0] },
    }),
  explode: () => store().setExplode(0.05),
  overlay: () => store().actions.selectOverlay({ kind: "overlay", id: FLOW.id }),
  hidden: () => useInkViewerStore.setState({ hidden: [1] }),
  pose: () =>
    useInkViewerStore.setState({
      joints: [
        {
          id: "lift",
          name: "lift",
          label: "Lift",
          subsystem: null,
          kind: "slide",
          axis: "z",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 0, 1],
          controlKind: "bounded",
          defaultValue: 0,
          limits: [0, 10],
          speedLimits: null,
          defaultSpeed: 0,
          readsT: false,
          affectedParts: ["root/screw"],
          parentJointId: null,
        },
      ],
      jointValues: { lift: 5 },
    }),
};
const IDS = Object.keys(VIEWER_MODES) as ViewerModeId[];
/** The promise to the person, written out here so that reordering the registry is a decision. */
const ESCAPE_ORDER: readonly ViewerModeId[] = [
  "draw",
  "measure",
  "cut",
  "isolate",
  "inspect",
  "selection",
  "agent",
  "explode",
];
/** Modes that draw the parts differently; the rest are tools over them. */
const LAYERS = Object.keys({
  overlay: 0,
  pose: 0,
  agent: 0,
  inspect: 0,
  isolate: 0,
  hidden: 0,
  explode: 0,
} satisfies Record<keyof OverrideLayers, 0>);

const chip = (id: ViewerModeId) => document.querySelector<HTMLElement>(`[data-ink-mode="${id}"]`);
/** Parts and Controls carry their own way out, so these two have no chip. */
const OWN_EXIT: readonly ViewerModeId[] = ["inspect", "pose"];
/** A tool whose bar is open leaves by the bar's own ×; its chip shows only once the bar gives way. */
const BAR_EXIT: Partial<Record<ViewerModeId, string>> = {
  cut: "[data-ink-section-close]",
  explode: "[data-ink-explode-close]",
};
/** Where a mode says it is on and offers its exit: its chip, or the open bar of its tool. */
const wayOut = (id: ViewerModeId) => {
  const bar = BAR_EXIT[id];
  return (
    chip(id)?.querySelector<HTMLElement>("[data-ink-mode-exit]") ??
    (bar ? document.querySelector<HTMLElement>(bar) : null)
  );
};
const isOn = (id: ViewerModeId) => activeViewerModes().some(([active]) => active === id);
const canvas = () => document.querySelector<HTMLCanvasElement>("[data-ink-model-canvas]")!;
const settle = (check: () => void) => vi.waitFor(check, { timeout: 2000, interval: 5 });

async function exitByButton(id: ViewerModeId) {
  if (OWN_EXIT.includes(id)) {
    expect(chip(id)).toBeNull();
    // Parts' Back and Controls' Reset all, which have tests of their own, take this same exit.
    await act(() => VIEWER_MODES[id].exit());
    await settle(() => expect(isOn(id)).toBe(false));
    return;
  }
  const button = wayOut(id);
  if (!button) throw new Error(`${id} has no visible exit`);
  await act(() => button.click());
  await settle(() => expect(isOn(id), `${id} after ×`).toBe(false));
}

async function escapeFromCanvas() {
  canvas().focus();
  await userEvent.keyboard("{Escape}");
}

async function openStage({ cube = false, strict = false } = {}) {
  await page.viewport(1280, 800);
  const { drawn, viewport } = fakeViewport();
  const { refs, actions } = makeTestStage(viewport, "rig:1");
  const initial = store();
  useInkViewerStore.setState({ open: true, sceneVisible: true, actions, engineState: BUILT });
  const offline = seedProcurementStore({
    setState: (state) => useInkProcurementStore.setState(state),
    report: makeBomReport({
      print_3d: [part("Frame", PATHS[0]!), part("Motor", PATHS[1]!), part("Screw", PATHS[2]!)],
    }),
    stubGlobal,
  });
  const cleared: unknown[] = [];
  /** How the engine answers a cleared highlight; by default it drops it and says so. */
  const engine = {
    clear: async () => {
      store().setEngineState(BUILT);
      return true;
    },
    /** Verify's answer, and how long any overlay takes to download. */
    verify: Promise.resolve() as Promise<void>,
    download: Promise.resolve() as Promise<void>,
  };
  const server = stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/api/ink/inspect")) {
      cleared.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: (await engine.clear()) ? 200 : 503 });
    }
    if (url.includes("/api/ink/overlays/verify")) {
      await engine.verify;
      return Response.json({ overlay: CHECKS });
    }
    if (!url.includes("/api/ink/overlay/")) return new Response("{}", { status: 404 });
    await engine.download;
    if (url.includes("verify")) return Response.json(CHECKS);
    return Response.json({
      ...FLOW,
      scalar: { units: "m/s", min: 0, max: 2, colormap: "viridis", fluid: true },
      polylines: [],
    });
  });
  const ui = <Stage refs={refs} cube={cube} />;
  const screen = await render(strict ? <StrictMode>{ui}</StrictMode> : ui);
  // The chat's "stop the agent" acts on the window, on an Escape nothing has claimed.
  const stopAgent = vi.fn();
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) stopAgent();
  };
  window.addEventListener("keydown", onKey);
  return {
    screen,
    stopAgent,
    viewport,
    drawn,
    cleared,
    engine,
    plain: () => drawn.overrides.size === 0 && drawn.slice === null,
    ghosted: () =>
      PATHS.filter((_, i) => (drawn.overrides.get(i) ?? drawn.overrides.get("*"))?.ghost).length,
    async [Symbol.asyncDispose]() {
      window.removeEventListener("keydown", onKey);
      await screen[Symbol.asyncDispose]();
      useInkMarkupStore.getState().reset();
      useInkSectionCutStore.getState().close();
      useInkViewerStore.setState(initial, true);
      server[Symbol.dispose]();
      offline[Symbol.dispose]();
    },
  };
}

it("leaves letters and Escape to chat when the model has no claim on them", async () => {
  await using stage = await openStage();
  await using chat = await render(
    <div data-ink-workspace="side">
      <div data-ink-dock="" tabIndex={-1}>
        Chat message
      </div>
    </div>,
  );
  chat.container.querySelector<HTMLElement>("[data-ink-dock]")!.focus();
  await userEvent.keyboard("x");
  expect(isOn("cut")).toBe(false);
  await userEvent.keyboard("{Escape}");
  expect(stage.stopAgent).toHaveBeenCalledOnce();

  // The body can have focus on first load, before any click in an empty project.
  chat.container.querySelector("[data-ink-workspace]")!.setAttribute("data-ink-workspace", "empty");
  (document.activeElement as HTMLElement).blur();
  await userEvent.keyboard("x");
  expect(isOn("cut")).toBe(false);
  await userEvent.keyboard("{Escape}");
  expect(stage.stopAgent).toHaveBeenCalledTimes(2);
});

it("gives Escape to the focused chat or viewer even when Find is open", async () => {
  await using stage = await openStage();
  await using dock = await render(
    <div data-ink-dock="">
      <input />
    </div>,
  );
  await act(ENTER.cut);
  const input = dock.container.querySelector("input")!;
  input.focus();
  await userEvent.keyboard("{Escape}");
  expect(stage.stopAgent).toHaveBeenCalledOnce();
  expect(isOn("cut")).toBe(true);

  input.setAttribute("data-thread-find-bar", "");
  await escapeFromCanvas();
  expect(isOn("cut")).toBe(false);
  expect(stage.stopAgent).toHaveBeenCalledOnce();
});

it("shows every mode, and leaves each by its × and by Escape for the plain model", async () => {
  await using stage = await openStage();
  for (const id of IDS) {
    const mode = VIEWER_MODES[id];
    for (const exit of ["×", "Escape"]) {
      const step = `${id} by ${exit}`;
      expect(stage.plain(), `plain before ${step}`).toBe(true);
      await act(ENTER[id]);
      await settle(() => {
        expect(isOn(id), step).toBe(true);
        const box = wayOut(id)?.getBoundingClientRect();
        if (!OWN_EXIT.includes(id))
          expect(box && box.width > 0 && box.bottom <= innerHeight, `${step}: exit shows`).toBe(
            true,
          );
        if (LAYERS.includes(id)) expect(stage.plain(), `${step}: changes the model`).toBe(false);
      });
      if (exit === "×") await exitByButton(id);
      else {
        await escapeFromCanvas();
        await settle(() => expect(isOn(id), step).toBe(!mode.escape));
        if (!mode.escape) await exitByButton(id);
        // Isolate gives way to the selection it was of.
        if (isOn("selection")) await escapeFromCanvas();
      }
      if (isOn("selection")) await exitByButton("selection");
      await settle(() => {
        expect(stage.plain(), `plain after ${step}`).toBe(true);
        expect(document.querySelector("[data-ink-mode]"), step).toBeNull();
      });
      await escapeFromCanvas();
      expect(store().open, `${step}: the viewer stays open`).toBe(true);
    }
  }
  expect(stage.stopAgent).not.toHaveBeenCalled();
  // The engine holds the agent's highlight, so it is told to drop it, once each way.
  const clear = { ghost: false, keep: [], clear_colors: true };
  expect(stage.cleared).toEqual([clear, clear]);
});

it("says of a selected wire that was refused that it is a guess, and why", async () => {
  await using _stage = await openStage();
  const why = "it is pulled straight and needs 100 mm, 40 mm more than it has";
  const parts = PATHS.map((path) => ({ id: path, path }));
  const said = () => document.querySelector("[data-ink-guess]")?.textContent;
  await act(() => {
    store().setEngineState({
      ...BUILT,
      parts: parts.map((part, i) => (i === 2 ? { ...part, guess: why } : part)),
    });
    select(2);
  });
  await settle(() => expect(said()).toBe("Only a guess: this wire does not fit" + why));
  await act(() => select(0));
  await settle(() => expect(said()).toBeUndefined());
  // Mended: the engine says nothing of it any more.
  await act(() => {
    store().setEngineState({ ...BUILT, parts });
    select(2);
  });
  await settle(() => expect(chip("selection")).not.toBeNull());
  expect(said()).toBeUndefined();
});

it("keeps every mode pair legible, yields the selection pill to tools, and unwinds in Escape order", async () => {
  await using stage = await openStage();
  const escape = () =>
    act(() => {
      canvas().focus();
      canvas().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
  const expectPill = (step: string) =>
    expect(document.querySelector("[data-ink-selection]") !== null, `${step}: selection pill`).toBe(
      isOn("selection") && !isOn("draw") && !isOn("measure"),
    );
  for (const first of IDS) {
    for (const second of IDS) {
      if (first === second) continue;
      const pair = `${first} + ${second}`;
      await act(ENTER[first]);
      await act(ENTER[second]);
      await settle(() => {
        expect(isOn(second), pair).toBe(true);
        for (const [id] of activeViewerModes())
          if (!OWN_EXIT.includes(id)) expect(wayOut(id), `${pair}: ${id}`).not.toBeNull();
        expectPill(pair);
        // A flow is meant to see through everything. Nothing else may fade the whole model.
        if (!isOn("overlay") || isOn("inspect") || isOn("isolate"))
          expect(stage.ghosted(), `${pair}: something stays solid`).toBeLessThan(PATHS.length);
      });
      // Each press leaves exactly the next mode in the order, and one more leaves nothing.
      let left = activeViewerModes().map(([id]) => id);
      for (const id of ESCAPE_ORDER.filter((mode) => left.includes(mode))) {
        await escape();
        left = left.filter((mode) => mode !== id);
        await settle(() => {
          expect(
            activeViewerModes().map(([mode]) => mode),
            `${pair}: Escape leaves ${id}`,
          ).toEqual(left);
          expectPill(`${pair}: after ${id}`);
        });
      }
      await escape();
      expect(activeViewerModes().map(([id]) => id)).toEqual(left);
      expect(left.filter((id) => VIEWER_MODES[id].escape)).toEqual([]);
      for (const [id] of activeViewerModes()) await exitByButton(id);
      await settle(() => expect(stage.plain(), `plain after ${pair}`).toBe(true));
      expect(store().open, pair).toBe(true);
    }
  }
  expect(stage.stopAgent).not.toHaveBeenCalled();
});

it("fits every mode at once beside Parts at 1280 × 800, and Show all brings the model back", async () => {
  await using _stage = await openStage();
  for (const id of IDS) {
    // Inspect the isolated frame so both modes stay on.
    if (id === "inspect") await act(() => useInkProcurementStore.getState().setPartKey("Frame"));
    else if (id !== "draw") await act(ENTER[id]);
  }
  await settle(() => expect(document.querySelectorAll("[data-ink-mode]")).toHaveLength(7));
  // Explode is the tool in hand, so its bar has the lane and its ×.
  expect(chip("explode")).toBeNull();
  expect(wayOut("explode")).not.toBeNull();
  const lane = document.querySelector("[data-ink-stage-top-lane]")!.getBoundingClientRect();
  const boxes = [...document.querySelectorAll("[data-ink-mode]")].map((element) =>
    element.getBoundingClientRect(),
  );
  for (const [i, box] of boxes.entries()) {
    expect(box.top).toBeGreaterThan(lane.bottom);
    expect(box.left).toBeGreaterThanOrEqual(256);
    expect(box.right).toBeLessThanOrEqual(innerWidth - 540);
    expect(box.bottom).toBeLessThanOrEqual(innerHeight - 148);
    for (const other of boxes.slice(i + 1))
      expect(box.right <= other.left || other.right <= box.left || box.bottom <= other.top).toBe(
        true,
      );
  }
  await act(() => document.querySelector<HTMLElement>("[data-ink-show-all]")!.click());
  // What only moves parts, or is a tool, is not hiding any.
  await settle(() =>
    expect(activeViewerModes().map(([id]) => id)).toEqual([
      "measure",
      "selection",
      "explode",
      "pose",
    ]),
  );
});

it("says what of the picture is not as the model has it, for as long as the engine does", async () => {
  await using _stage = await openStage();
  const said = () => document.querySelector("[data-ink-picture-notes]")?.textContent ?? null;
  expect(said()).toBeNull();
  const note = "Wires between moving parts are drawn where they hang in the model as loaded.";
  await act(() => store().setEngineState({ ...BUILT, pictureNotes: [note] }));
  await settle(() => expect(said()).toBe(note));
  await act(() => store().setEngineState(BUILT));
  await settle(() => expect(said()).toBeNull());
  const carried = "Drawn by a guess, between parts moved by hand:";
  await act(() => store().setCarriedWires(["root/a/lead", "root/b/lead", "root/a/fan"]));
  await settle(() => expect(said()).toBe(`${carried} root/a/lead, root/b/lead, fan.`));
  await act(() => store().setCarriedWires(["a/1", "a/2", "a/3", "a/4", "a/5", "a/6"]));
  await settle(() => expect(said()).toBe(`${carried} 1, 2, 3, 4 +2 more.`));
});

it("opens another part outside isolation without moving the camera or losing the pick", async () => {
  await using stage = await openStage();
  const { drawn, screen } = stage;
  const press = (name: string) => screen.getByRole("button", { name, exact: true }).click();
  drawn.pick = hit(0);
  await userEvent.click(canvas(), { position: AT });
  await settle(() => expect(store().selectedPart?.instance).toBe(0));
  await userEvent.keyboard("i");
  await settle(() => expect(store().isolated).toBe(true));
  const picked = store().selectedParts;
  expect(drawn.overrides.get(1)?.ghost).toBe(true);

  await press("Details for Motor");
  expect(drawn.overrides.get(1)?.ghost).toBe(false);
  expect(drawn.overrides.get(0)?.ghost).toBe(true);
  expect(store().isolated).toBe(false);
  await press("Parts");
  expect(stage.plain()).toBe(true);
  expect(store().selectedParts).toBe(picked);
  expect(drawn.lit).toEqual([0]);

  await press("Details for Motor");
  expect(drawn.overrides.get(1)?.ghost).toBe(false);
  expect(drawn.moves).toEqual([]);
  expect(drawn.poses).toEqual([]);
  await press("Show in 3D");
  expect(drawn.moves).toEqual([PATHS[1]]);
  expect(store().selectedPart?.part).toBe(PATHS[1]);
});

it("moves the open part with 3D picks, and empty space puts the model back", async () => {
  await using stage = await openStage();
  const { screen } = stage;
  const clickModel = () => userEvent.click(canvas(), { position: { x: 500, y: 400 } });
  // Browsing Parts leaves what the person hid, with its chip there to show it again.
  await act(ENTER.hidden);
  await screen.getByRole("button", { name: "Details for Motor" }).click();
  await settle(() => expect(store().inspected?.name).toBe("Motor"));
  expect(stage.drawn.overrides.get(1)).toEqual({ hidden: true });
  await exitByButton("hidden");
  expect(stage.drawn.overrides.get(1)).toEqual({ ghost: false });

  stage.drawn.pick = { path: PATHS[2]!, instance: 2, point: [0, 0, 0] };
  await clickModel();
  await expect.element(screen.getByRole("heading", { name: "Screw" })).toBeVisible();
  expect(stage.ghosted()).toBe(2);
  expect(stage.drawn.overrides.get(2)).toEqual({ ghost: false });

  stage.drawn.pick = null;
  await clickModel();
  await expect.element(screen.getByRole("button", { name: "Details for Screw" })).toBeVisible();
  await settle(() => expect(stage.plain() && activeViewerModes().length === 0).toBe(true));

  // The panel's own Back button keeps the viewer's keys, and Escape still leaves the part.
  await screen.getByRole("button", { name: "Details for Screw" }).click();
  await settle(() => expect(isOn("inspect")).toBe(true));
  await userEvent.keyboard("x");
  expect(isOn("cut")).toBe(true);
  await userEvent.keyboard("{Escape}{Escape}{Escape}{Escape}");
  await settle(() => expect(activeViewerModes()).toEqual([]));
  expect(store().open).toBe(true);
  expect(stage.stopAgent).not.toHaveBeenCalled();
});

it("frames a double-clicked part, and fits the model at the angle it is turned to", async () => {
  await using stage = await openStage();
  stage.drawn.pick = { path: PATHS[2]!, instance: 2, point: [0, 0, 0] };
  await userEvent.dblClick(canvas(), { position: { x: 500, y: 400 } });
  await settle(() => expect(stage.drawn.moves).toEqual([PATHS[2]]));
  await escapeFromCanvas();
  await userEvent.keyboard("f");
  expect(stage.drawn.moves).toEqual([PATHS[2], ""]);
  await userEvent.keyboard("h");
  expect(stage.drawn.moves).toEqual([PATHS[2], "", "home"]);
});

it("never drops marks to a stray key while drawing", async () => {
  await using stage = await openStage();
  await act(ENTER.draw);
  const markup = useInkMarkupStore.getState;
  markup().addStroke(
    {
      tool: "draw",
      points: [
        [0.2, 0.2],
        [0.4, 0.4],
      ],
    },
    null,
  );
  await userEvent.keyboard("hfrexp");
  expect(stage.drawn.moves).toEqual([]);
  expect(markup().strokes).toHaveLength(1);
  expect(activeViewerModes().map(([id]) => id)).toEqual(["draw"]);
});

it("keeps a stray letter on the model out of the chat box, and lets a real message start there", async () => {
  await using _stage = await openStage();
  const starts = (key: string) => {
    let typed: boolean | undefined;
    const listener = (event: KeyboardEvent) => (typed = shouldTypeToFocusComposer(event));
    document.addEventListener("keydown", listener, { once: true });
    canvas().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    return typed;
  };
  expect(starts("z")).toBe(false);
  expect(starts("/")).toBe(true);
});

it("leaves modes in the same order from Parts as from the model", async () => {
  await using stage = await openStage();
  await act(ENTER.explode);
  await stage.screen.getByRole("button", { name: "Details for Motor" }).click();
  await settle(() => expect(isOn("inspect")).toBe(true));
  await act(ENTER.cut);
  for (const left of [["inspect", "explode"], ["explode"], []]) {
    const panel = document.querySelector("[data-ink-viewer-panel]");
    expect(panel?.contains(document.activeElement), "focus is in Parts").toBe(true);
    await userEvent.keyboard("{Escape}");
    await settle(() => expect(activeViewerModes().map(([id]) => id)).toEqual(left));
  }
  expect(store().open).toBe(true);
  expect(stage.stopAgent).not.toHaveBeenCalled();
});

it("takes a picked part back out with Shift while its detail is open", async () => {
  await using stage = await openStage();
  await stage.screen.getByRole("button", { name: "Details for Motor" }).click();
  await settle(() => expect(store().inspected?.name).toBe("Motor"));
  const click = (modifiers: "Shift"[] = []) =>
    userEvent.click(canvas(), { position: { x: 500, y: 400 }, modifiers });
  stage.drawn.pick = { path: PATHS[2]!, instance: 2, point: [0, 0, 0] };
  await click();
  await settle(() => expect(store().inspected?.name).toBe("Screw"));
  expect(store().selectedParts).toMatchObject([{ part: PATHS[2], instance: 2 }]);
  await click(["Shift"]);
  await settle(() => expect(store().selectedParts).toEqual([]));

  // A part selected by name gives up just the body clicked.
  await act(ENTER.inspect);
  await settle(() => expect(store().inspected?.name).toBe("Motor"));
  await act(() => store().actions.selectParts([{ part: PATHS[1]!, instance: null }]));
  stage.drawn.pick = { path: PATHS[1]!, instance: 1, point: [0, 0, 0] };
  await click(["Shift"]);
  await settle(() => expect(store().selectedParts).toEqual([]));
});

it("keeps marks and their undo when a part or a check is asked for, and shows the part once they go", async () => {
  await using stage = await openStage();
  await act(ENTER.draw);
  const markup = useInkMarkupStore.getState;
  const stroke = (x: number): Parameters<ReturnType<typeof markup>["addStroke"]>[0] => ({
    tool: "draw",
    points: [
      [x, 0.2],
      [x, 0.4],
    ],
  });
  const pose = { eye: [100, -100, 80] as const, target: [0, 0, 0] as const };
  await act(() => markup().addStroke(stroke(0.2), pose));
  await act(() => markup().addStroke(stroke(0.4), pose));
  using note = vi.spyOn(toastManager, "add");

  await stage.screen.getByRole("button", { name: "Details for Motor" }).click();
  await expect.element(stage.screen.getByRole("heading", { name: "Motor" })).toBeVisible();
  store().actions.focusCheck({ name: "Thin wall", status: "warn", part: PATHS[2] } as never);
  store().actions.focusPart(PATHS[0]!);
  expect(note).toHaveBeenCalledOnce();
  expect(stage.drawn.moves).toEqual([]);
  expect(stage.plain()).toBe(true);
  expect(markup().strokes).toHaveLength(2);
  expect(markup().history).toHaveLength(2);

  // Leaving drawing keeps the marks to attach, so the view still waits for them.
  await exitByButton("draw");
  expect(stage.drawn.moves).toEqual([]);
  expect(markup().strokes).toHaveLength(2);

  // Attached or sent, the marks go and the part that was asked for shows.
  await act(() => markup().reset());
  await settle(() => expect(store().inspected?.name).toBe("Motor"));
  // It is lit where it stands; browsing Parts never moves the camera.
  expect(stage.drawn.lit).toEqual([1]);
  expect(stage.drawn.moves).toEqual([]);

  // Marks drawn on a part already showing outlive its detail too.
  await act(ENTER.draw);
  await act(() => markup().addStroke(stroke(0.2), pose));
  expect(store().inspected?.name).toBe("Motor");
  using _timers = fakeTimers();
  await exitByButton("inspect");
  await act(() => vi.advanceTimersByTime(1000));
  expect(stage.drawn.poses).toEqual([]);
  expect(markup().strokes).toHaveLength(1);
});

it("puts a highlight back when the engine refuses to drop it, whatever else it reported meanwhile", async () => {
  await using stage = await openStage();
  const answer = Promise.withResolvers<boolean>();
  stage.engine.clear = () => answer.promise;
  await act(ENTER.agent);
  await settle(() => expect(stage.ghosted()).toBe(2));
  await exitByButton("agent");
  expect(stage.plain()).toBe(true);
  // An unrelated overlay lands while the engine is still being asked. It confirms nothing.
  await act(() => mergeOverlaySummary({ ...FLOW, id: "sim:heat", title: "Heat" }));
  expect(isOn("agent")).toBe(false);
  answer.resolve(false);
  await settle(() => expect(isOn("agent")).toBe(true));
  expect(stage.ghosted()).toBe(2);

  // Refused after the engine itself reported it gone: nothing to put back.
  const late = Promise.withResolvers<boolean>();
  stage.engine.clear = () => late.promise;
  await exitByButton("agent");
  await act(() => store().setEngineState(BUILT));
  using read = vi.spyOn(Response.prototype, "json");
  late.resolve(false);
  await settle(() => expect(read.mock.settledResults.at(-1)?.type).toBe("fulfilled"));
  await act(async () => undefined);
  expect(isOn("agent")).toBe(false);
  expect(stage.plain()).toBe(true);
});

it("keeps marks drawn while a check is still on its way to its spot", async () => {
  await using stage = await openStage();
  const markup = useInkMarkupStore.getState;
  const check = { name: "Thin wall", status: "warn", part: PATHS[2]!, detail: "" } as const;
  const draw = () =>
    act(() => {
      markup().setActive(true);
      markup().addStroke(
        {
          tool: "draw",
          points: [
            [0.2, 0.2],
            [0.4, 0.4],
          ],
        },
        null,
      );
    });
  using note = vi.spyOn(toastManager, "add");

  // Verify answers after the first mark.
  const verify = Promise.withResolvers<void>();
  stage.engine.verify = verify.promise;
  await act(() => store().actions.focusCheck(check));
  expect(stage.drawn.moves).toEqual([PATHS[2]]);
  await draw();
  await act(() => verify.resolve());
  await settle(() => expect(note).toHaveBeenCalledOnce());
  expect(stage.drawn.moves).toEqual([PATHS[2]]);
  expect(markup()).toMatchObject({ strokes: [{ tool: "draw" }], history: [[]] });

  // The report is here, but its overlay finishes downloading after the first mark.
  await act(() => markup().reset());
  const download = Promise.withResolvers<void>();
  stage.engine.download = download.promise;
  await act(() => store().actions.focusCheck(check));
  await draw();
  await act(() => download.resolve());
  await settle(() => expect(note).toHaveBeenCalledTimes(2));
  expect(stage.drawn.moves).toEqual([PATHS[2]]);
  expect(markup()).toMatchObject({ strokes: [{ tool: "draw" }], history: [[]] });

  // With the marks gone, asking again flies there.
  await act(() => markup().reset());
  await act(() => store().actions.focusCheck(check));
  await settle(() => expect(stage.drawn.moves).toEqual([PATHS[2], "witness thin"]));
});

it.each(["in order", "in reverse"])(
  "puts back only the newest highlight when two clears are refused %s",
  async (order) => {
    await using stage = await openStage();
    const answers = [Promise.withResolvers<boolean>(), Promise.withResolvers<boolean>()];
    let asked = 0;
    stage.engine.clear = () => answers[asked++]!.promise;
    const highlight = (path: string) =>
      act(() => store().setEngineState({ ...BUILT, ghosting: true, keepParts: [path] }));
    const solid = () => PATHS.filter((_, i) => !stage.drawn.overrides.get(i)?.ghost);
    using read = vi.spyOn(Response.prototype, "json");
    await highlight(PATHS[0]!);
    await exitByButton("agent");
    await highlight(PATHS[1]!);
    await settle(() => expect(solid()).toEqual([PATHS[1]]));
    await exitByButton("agent");
    expect(asked).toBe(2);
    for (const answer of order === "in order" ? answers : answers.toReversed()) {
      const heard = read.mock.calls.length;
      answer.resolve(false);
      await settle(() => {
        expect(read.mock.calls.length).toBeGreaterThan(heard);
        expect(read.mock.settledResults.at(-1)?.type).toBe("fulfilled");
      });
      await act(async () => undefined);
      // The part highlighted first never comes back: the engine holds the second.
      if (isOn("agent")) expect(solid()).toEqual([PATHS[1]]);
    }
    expect(isOn("agent")).toBe(true);
  },
);

const AT = { x: 500, y: 400 };
const hit = (index: number, point: PickResult["point"] = [0, 0, 0]): PickResult => ({
  path: PATHS[index]!,
  instance: index,
  point,
});
const menuItems = () =>
  [...document.querySelectorAll("[data-ink-canvas-menu] [role=menuitem]")].map(
    // Without its key.
    (item) => [...item.childNodes].find((node) => node.nodeType === Node.TEXT_NODE)?.textContent,
  );
async function rightClick(items: readonly string[]) {
  await userEvent.click(canvas(), { button: "right", position: AT });
  await settle(() => expect(menuItems()).toEqual(items));
}
const choose = (name: string) => page.getByRole("menuitem", { name }).click();
const menuGone = () => settle(() => expect(menuItems()).toEqual([]));
const PART_MENU = ["Hide", "Isolate", "Frame", "Open in Parts"];

it("right-clicks a part for what it can do, and closing the menu changes nothing", async () => {
  await using stage = await openStage();
  await act(() => select(0));
  await act(() => useInkViewerStore.setState({ isolated: true }));
  stage.drawn.pick = hit(1);
  await rightClick([...PART_MENU, "Show all"]);
  expect(document.querySelector("[data-ink-canvas-menu]")!.textContent).toContain("motor");
  // The part it is about is lit. What was selected and isolated waits.
  expect(stage.drawn.lit).toEqual([1]);
  const untouched = () => {
    expect(stage.drawn.lit).toEqual([0]);
    expect(store()).toMatchObject({ isolated: true, hidden: [], open: true });
    expect(store().selectedParts).toMatchObject([{ instance: 0 }]);
  };
  await userEvent.keyboard("{Escape}");
  await menuGone();
  untouched();
  await rightClick([...PART_MENU, "Show all"]);
  const { looks } = stage.drawn;
  await userEvent.click(canvas(), { position: { x: 300, y: 500 }, force: true });
  await menuGone();
  untouched();
  expect(stage.drawn.looks).toBe(looks);
  expect(stage.stopAgent).not.toHaveBeenCalled();
  // The keys are the model's again.
  await userEvent.keyboard("i");
  expect(store().isolated).toBe(false);
});

it("returns the outline to the open part after a right-click without selecting it", async () => {
  await using stage = await openStage();
  await act(ENTER.inspect);
  await settle(() => expect(stage.drawn.lit).toEqual([1]));
  stage.drawn.pick = hit(2);
  await rightClick([...PART_MENU, "Show all"]);
  expect(stage.drawn.lit).toEqual([2]);
  await userEvent.keyboard("{Escape}");
  await menuGone();
  expect(stage.drawn.lit).toEqual([1]);
  expect(store().selectedParts).toEqual([]);
  await exitByButton("inspect");
  expect(stage.drawn.lit).toEqual([]);
});

it("hides, isolates, frames and opens the part right-clicked, and shows all again", async () => {
  await using stage = await openStage();
  using open = vi.spyOn(useRightPanelStore.getState(), "open").mockImplementation(() => undefined);
  stage.drawn.pick = hit(1);
  await rightClick(PART_MENU);
  await choose("Hide");
  expect(store().hidden).toEqual([1]);
  stage.drawn.pick = hit(2);
  await rightClick([...PART_MENU, "Show all"]);
  await choose("Show all");
  await settle(() => expect(stage.plain()).toBe(true));
  await rightClick(PART_MENU);
  await choose("Isolate");
  await settle(() => expect(stage.ghosted()).toBe(2));
  expect(activeViewerModes()).toEqual([
    ["isolate", "screw"],
    ["selection", "screw"],
  ]);
  await rightClick([...PART_MENU, "Show all"]);
  await choose("Frame");
  expect(stage.drawn.moves).toEqual([PATHS[2]]);
  await menuGone();
  stage.drawn.pick = hit(1);
  await rightClick([...PART_MENU, "Show all"]);
  await choose("Open in Parts");
  await settle(() => expect(store().inspected?.name).toBe("Motor"));
  expect(open).toHaveBeenCalledWith({ environmentId: "local", threadId: "thread" }, "parts");

  // A part of a wider selection speaks for all of it.
  await act(() =>
    store().actions.selectParts([0, 1].map((instance) => ({ part: PATHS[instance]!, instance }))),
  );
  await rightClick(["Hide", "Isolate", "Frame", "Show all"]);
  expect(stage.drawn.lit).toEqual([0, 1]);
  await choose("Hide");
  expect(store()).toMatchObject({ hidden: [0, 1], selectedParts: [] });
});

it("right-clicks empty space for the view, and a right-drag still pans", async () => {
  await using stage = await openStage();
  await rightClick(["Frame all", "Reset view"]);
  await choose("Frame all");
  await rightClick(["Frame all", "Reset view"]);
  await choose("Reset view");
  expect(stage.drawn.moves).toEqual(["", "home"]);
  await act(ENTER.cut);
  await rightClick(["Frame all", "Reset view", "Show all"]);
  await choose("Show all");
  expect(isOn("cut")).toBe(false);
  await menuGone();

  // The viewer behind the canvas hears a right-drag from its start, and never a right-click.
  const heard: string[] = [];
  for (const type of ["pointerdown", "pointermove"] as const)
    canvas().addEventListener(type, (event) => {
      if (event.buttons === 2) heard.push(`${type} ${event.clientX}`);
    });
  await rightClick(["Frame all", "Reset view"]);
  await userEvent.keyboard("{Escape}");
  await menuGone();
  expect(heard).toEqual([]);
  const { looks } = stage.drawn;
  await userEvent.hover(canvas(), { position: AT });
  await commands.pointerDown("right");
  await userEvent.hover(canvas(), { position: { x: 600, y: 420 } });
  await commands.pointerUp("right");
  expect(heard[0]).toBe("pointerdown 500");
  expect(heard.at(-1)).toBe("pointermove 600");
  await act(async () => undefined);
  expect([menuItems(), stage.drawn.looks]).toEqual([[], looks]);
});

it("isolates with I, hides with Shift+H and shows all with Shift+A, but never while drawing", async () => {
  await using stage = await openStage();
  await act(() => select(1));
  canvas().focus();
  await userEvent.keyboard("i");
  await settle(() => expect(stage.ghosted()).toBe(2));
  await userEvent.keyboard("i");
  await settle(() => expect(stage.plain()).toBe(true));
  await userEvent.keyboard("{Shift>}H{/Shift}");
  expect(store()).toMatchObject({ hidden: [1], selectedParts: [] });
  expect(stage.drawn.moves).toEqual([]);
  await act(ENTER.cut);
  await userEvent.keyboard("{Shift>}A{/Shift}");
  await settle(() => expect(stage.plain()).toBe(true));
  await act(() => select(0));
  // Drawing and Measure have no keys of their own.
  await userEvent.keyboard("am");
  expect(isOn("draw")).toBe(false);
  expect(isOn("measure")).toBe(false);
  await act(ENTER.draw);
  const cut = useInkSectionCutStore.getState().active;
  await userEvent.keyboard("ix{Shift>}HAX{/Shift}");
  expect(store()).toMatchObject({ hidden: [], isolated: false });
  expect(useInkSectionCutStore.getState().active).toBe(cut);
  expect(isOn("draw")).toBe(true);
});

it("keeps the selection and isolation when a click finds the picture still moving", async () => {
  await using stage = await openStage();
  await act(ENTER.isolate);
  const before = store().selectedParts;
  stage.drawn.busy = Number.POSITIVE_INFINITY;
  await userEvent.click(canvas(), { position: AT });
  await settle(() => expect(stage.drawn.looks).toBeGreaterThan(8));
  await userEvent.click(canvas(), { button: "right", position: AT });
  await settle(() => expect(stage.drawn.looks).toBe(26));
  await act(async () => undefined);
  expect(store()).toMatchObject({ isolated: true, canvasMenu: null });
  expect(store().selectedParts).toBe(before);
  // Once a frame can be read, the click lands on what it shows.
  stage.drawn.busy = 3;
  stage.drawn.pick = hit(2);
  await userEvent.click(canvas(), { position: AT });
  await settle(() => expect(store().selectedParts).toMatchObject([{ instance: 2 }]));
});

it("keeps the last measurement once Measure is left, until it is dismissed or replaced", async () => {
  await using stage = await openStage();
  const measured = () => document.querySelector("[data-ink-measured]")?.textContent ?? null;
  const measure = async (to: PickResult["point"]) => {
    for (const [i, point] of ([[0, 0, 0], to] as const).entries()) {
      stage.drawn.pick = hit(0, [...point]);
      await userEvent.click(canvas(), { position: AT });
      await settle(() => expect(store().measurePoints).toHaveLength(i + 1));
    }
  };
  await act(ENTER.measure);
  await measure([0, 3, 4]);
  expect(measured()).toBeNull();
  await stage.screen.getByRole("button", { name: "Stop measuring (Esc)" }).click();
  expect(isOn("measure")).toBe(false);
  expect(measured()).toContain("5 mmΔX 0 mmΔY 3 mmΔZ 4 mm");
  // It is a note, not a mode: Escape has nothing to leave, and the model is plain.
  await escapeFromCanvas();
  expect(activeViewerModes()).toEqual([]);
  expect(measured()).toContain("5 mm");
  // Another look at Measure that measures nothing leaves it as it was.
  await act(ENTER.measure);
  expect(measured()).toBeNull();
  await escapeFromCanvas();
  expect(measured()).toContain("5 mm");
  await act(ENTER.measure);
  await measure([0, 6, 8]);
  await escapeFromCanvas();
  expect(measured()).toContain("10 mm");
  await stage.screen.getByRole("button", { name: "Dismiss measurement" }).click();
  expect(measured()).toBeNull();
});

it("shows a failed check where its parts belong, and Undo puts back what that put away", async () => {
  await using stage = await openStage();
  using note = vi.spyOn(toastManager, "add");
  using close = vi.spyOn(toastManager, "close");
  const check = { name: "Thin wall", status: "fail", part: PATHS[2]!, detail: "" } as const;
  const show = () => act(() => store().actions.focusCheck(check));
  await act(() => store().setEngineState({ ...BUILT, overlays: [CHECKS] }));
  await act(() => {
    store().setExplode(0.6);
    useInkViewerStore.setState({ hidden: [1, 2] });
    // Keeps the half with y over 5. The spot is at y = 0.
    useInkSectionCutStore.getState().toggle();
  });
  await settle(() => expect(stage.drawn.slice?.normal).toEqual([0, 1, 0]));
  await settle(() => expect(stage.drawn.overrides.get(0)?.offset).toBeDefined());
  await show();
  await settle(() => expect(stage.drawn.moves).toEqual(["witness thin"]));
  // Only what stood in the way: the other hidden part stays hidden.
  expect(store()).toMatchObject({ explodeOpen: false, hidden: [1] });
  expect(stage.drawn.slice).toBeNull();
  expect(stage.drawn.overrides.get(2)).toBeUndefined();
  expect(note).toHaveBeenCalledOnce();
  const said = note.mock.lastCall![0];
  expect(said.description).toBe(
    "Explode is off · Hidden parts are shown · The section cut is closed",
  );
  await act(() => said.actionProps!.onClick!({} as never));
  await settle(() => expect(stage.drawn.overrides.get(0)?.offset).toBeDefined());
  expect(store().explode).toBe(0.6);
  expect(store().hidden.toSorted()).toEqual([1, 2]);
  expect(useInkSectionCutStore.getState()).toMatchObject({ active: true, axis: 1, position: 5 });
  expect(close).toHaveBeenCalledOnce();

  // A cut that leaves the spot in view stays, and with nothing to put away nothing is said.
  await act(() => {
    store().closeExplode();
    useInkViewerStore.setState({ hidden: [] });
    useInkSectionCutStore.getState().flip();
  });
  await show();
  await settle(() => expect(stage.drawn.moves).toHaveLength(2));
  expect(isOn("cut")).toBe(true);
  expect(note).toHaveBeenCalledOnce();
});

it("opens one tool's controls at a time beside Parts on a 1280 × 800 screen", async () => {
  await using stage = await openStage({ cube: true });
  const bars = () =>
    [...document.querySelectorAll("[data-ink-stage-top-lane] > *")].map((bar) =>
      bar.getAttributeNames().find((name) => name.startsWith("data-ink-"))!,
    );
  const [MEASURE, CUT, EXPLODE] = [
    "data-ink-measure-readout",
    "data-ink-section-cut-bar",
    "data-ink-explode-bar",
  ];
  await act(ENTER.measure);
  await act(ENTER.cut);
  await act(ENTER.explode);
  await settle(() => expect(bars()).toEqual([EXPLODE]));
  const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
  // The controls took y = 64 to 218 here, and pushed the view cube down to 230.
  await settle(() => {
    expect(box("[data-ink-stage-top-lane]").bottom).toBeLessThan(110);
    expect(box("[data-ink-view-cube]").top).toBeLessThan(120);
  });
  const expand = (mode: ViewerModeId) =>
    act(() => chip(mode)!.querySelector<HTMLElement>("[data-ink-tool-expand]")!.click());
  await expand("cut");
  expect(bars()).toEqual([CUT]);
  // Its bar is open, so its chip steps aside and Explode's comes back.
  expect(chip("cut")).toBeNull();
  expect(chip("explode")).not.toBeNull();
  await settle(() => expect(box("[data-ink-stage-top-lane]").bottom).toBeLessThan(110));
  // Every tool is still on, and picking a point is measuring again.
  expect(activeViewerModes().map(([id]) => id)).toEqual(["measure", "cut", "explode"]);
  stage.drawn.pick = hit(0);
  await userEvent.click(canvas(), { position: AT });
  await settle(() => expect(bars()).toEqual([MEASURE]));
  await exitByButton("measure");
  expect(bars()).toEqual([CUT]);
  await act(() => select(1));
  // The words fit beside the selected part's icons.
  await expect.element(stage.screen.getByText("Isolate")).toBeVisible();
  await expect.element(stage.screen.getByText("Hide")).toBeVisible();

  // A wider screen has room for them all.
  await page.viewport(1600, 900);
  await act(ENTER.measure);
  await settle(() => expect(bars()).toEqual([MEASURE, CUT, EXPLODE]));
});

it("offers Hide with two parts selected", async () => {
  await using stage = await openStage();
  await act(() =>
    store().actions.selectParts([0, 1].map((instance) => ({ part: PATHS[instance]!, instance }))),
  );
  await stage.screen.getByRole("button", { name: "Hide" }).click();
  expect(store()).toMatchObject({ hidden: [0, 1], selectedParts: [] });
});

it("works the right-click menu under React's Strict Mode", async () => {
  await using stage = await openStage({ strict: true });
  stage.drawn.pick = hit(1);
  await rightClick(PART_MENU);
  expect(stage.drawn.lit).toEqual([1]);
  await choose("Hide");
  expect(store().hidden).toEqual([1]);
  await menuGone();
});

it("does nothing from a menu whose scene was just replaced under it", async () => {
  await using stage = await openStage();
  stage.drawn.pick = hit(1);
  for (const item of ["Hide", "Isolate", "Frame"]) {
    stage.viewport.bundleRevision = 1;
    await rightClick(PART_MENU);
    stage.viewport.bundleRevision = 2;
    await choose(item);
    await menuGone();
    expect(store()).toMatchObject({ hidden: [], isolated: false, selectedParts: [] });
    expect(stage.drawn.moves).toEqual([]);
  }
});

it("holds the view for unsent marks, whichever control would move it", async () => {
  await using stage = await openStage();
  using note = vi.spyOn(toastManager, "add");
  const markup = useInkMarkupStore.getState;
  await act(ENTER.draw);
  await act(() =>
    markup().addStroke(
      {
        tool: "draw",
        points: [
          [0.2, 0.2],
          [0.4, 0.4],
        ],
      },
      { eye: [100, -100, 80], target: [0, 0, 0] },
    ),
  );
  await escapeFromCanvas();
  expect(isOn("draw")).toBe(false);
  stage.drawn.pick = hit(1);
  await rightClick(PART_MENU);
  await choose("Frame");
  await menuGone();
  stage.drawn.pick = null;
  for (const item of ["Frame all", "Reset view"]) {
    await rightClick(["Frame all", "Reset view"]);
    await choose(item);
    await menuGone();
  }
  await userEvent.keyboard("fh");
  await act(() => store().actions.setView("top"));
  expect(stage.drawn.moves).toEqual([]);
  expect(markup()).toMatchObject({ strokes: [{ tool: "draw" }], history: [[]] });
  expect(note).toHaveBeenCalledOnce();

  // With the marks gone, the same menu moves it again.
  await act(() => markup().reset());
  await rightClick(["Frame all", "Reset view"]);
  await choose("Frame all");
  expect(stage.drawn.moves).toEqual([""]);
});

it("brings back every isolated part, and the one open in Parts, when a check is undone", async () => {
  await using stage = await openStage();
  using note = vi.spyOn(toastManager, "add");
  await act(() => store().setEngineState({ ...BUILT, overlays: [CHECKS] }));
  await act(ENTER.inspect);
  await settle(() => expect(store().inspected?.name).toBe("Motor"));
  const both = [0, 1].map((instance) => ({ part: PATHS[instance]!, instance }));
  await act(() => {
    store().actions.selectParts(both);
    useInkViewerStore.setState({ isolated: true });
  });
  const isolatedBoth = () => {
    expect(store()).toMatchObject({ isolated: true, selectedParts: both });
    expect(store().inspected?.name).toBe("Motor");
    expect([0, 1, 2].map((i) => stage.drawn.overrides.get(i)?.ghost)).toEqual([false, false, true]);
  };
  await settle(isolatedBoth);
  await act(() =>
    store().actions.focusCheck({
      name: "Thin wall",
      status: "fail",
      part: PATHS[2]!,
      detail: "",
    }),
  );
  await settle(() => expect(store()).toMatchObject({ isolated: false, inspected: null }));
  const said = note.mock.lastCall![0];
  await act(() => said.actionProps!.onClick!({} as never));
  await settle(isolatedBoth);

  // A spot on one of the isolated parts is already in plain view.
  await act(() =>
    store().actions.focusRequirement({
      name: "frame clears",
      witness: [0, 0, 0],
      atWitnessParts: [PATHS[0]!],
    } as never),
  );
  expect(store()).toMatchObject({ isolated: true, selectedParts: both });
});

it("keeps a finished measurement when the next one is left half picked", async () => {
  await using stage = await openStage();
  await act(ENTER.measure);
  for (const x of [0, 5, 8]) {
    const { measurePoints } = store();
    stage.drawn.pick = hit(0, [x, 0, 0]);
    await userEvent.click(canvas(), { position: AT });
    await settle(() => expect(store().measurePoints).not.toBe(measurePoints));
  }
  expect(store().measurePoints).toEqual([[8, 0, 0]]);
  await escapeFromCanvas();
  await settle(() =>
    expect(document.querySelector("[data-ink-measured]")?.textContent).toContain("5 mm"),
  );
});

it("flies to a check whose overlay is still on its way, not back to before the open part", async () => {
  await using stage = await openStage();
  await act(() => store().setEngineState({ ...BUILT, overlays: [CHECKS] }));
  await act(ENTER.inspect);
  await settle(() => expect(store().inspected?.name).toBe("Motor"));
  const download = Promise.withResolvers<void>();
  stage.engine.download = download.promise;
  {
    using _timers = fakeTimers();
    await act(() =>
      store().actions.focusCheck({
        name: "Thin wall",
        status: "fail",
        part: PATHS[2]!,
        detail: "",
      }),
    );
    expect(store().inspected).toBeNull();
    // Long enough for the closed detail to have gone home.
    await act(() => vi.advanceTimersByTime(1000));
  }
  await act(() => download.resolve());
  await settle(() => expect(stage.drawn.moves).toEqual(["witness thin"]));
  expect(stage.drawn.poses).toEqual([]);
});
