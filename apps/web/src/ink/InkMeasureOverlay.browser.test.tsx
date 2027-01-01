import { makeBomReport, seedProcurementStore } from "./testHelpers";
import { useInkProcurementStore } from "./useInkProcurement";
import { useRightPanelStore } from "../rightPanelStore";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRef } from "react";
import { it, expect, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import "../index.css";
import { act, stubGlobal, render } from "../../test/render";
import { InkMeasureReadout, InkMeasureOverlay, useInkPicking } from "./InkMeasureOverlay";
import { InkStageTopLane } from "./InkViewerOverlay";
import { InkMarkupControls } from "./InkMarkupOverlay";
import { InkSectionCutBar } from "./InkSectionCutBar";
import { InkExplodeBar } from "./InkExplodeBar";
import { InkViewCube } from "./InkViewCube";
import { useInkSectionCutStore } from "./inkSectionCut";
import { InkModeHud } from "./viewer/InkModeHud";
import { InkStageFrameProbe, useInkStageFraming } from "./viewer/stageFrame";
import { InkTopbarToolsSlot } from "./viewer/inkTopbarSlot";
import { setInkMeasuring } from "./viewer/viewerModes";
import { useInkViewerStore } from "./viewer/viewerStore";
import { useInkMotionController } from "./viewer/useInkMotionController";
import { makeTestStage } from "./viewer/stageTestHelpers";
import type { InkStageRefs } from "./viewer/types";
import type { PickResult } from "./vendor/ink-viewport.js";

const store = useInkViewerStore;

function setup() {
  const initial = store.getState();
  const initialCut = useInkSectionCutStore.getState();
  const hits: PickResult[] = [
    { path: "root/Base", instance: 0, point: [0, -3, 0] },
    { path: "root/Arm", instance: 1, point: [0, 0, 4] },
  ];
  let selected: readonly number[] = [];
  const camera = { eye: [60, 0, 0], yaw: 0, pitch: 0 };
  const viewport = {
    bundleRevision: 1,
    player: {
      getCameraState: () => camera,
      getInstancePaths: () => hits.map((h) => h.path),
      getSelectedInstances: () => selected,
    },
    pick: vi.fn(async (x: number): Promise<PickResult | null> => {
      const hit = x < 60 ? null : hits[x < 200 ? 0 : 1]!;
      selected = hit ? [hit.instance] : [];
      return hit;
    }),
    selectInstances: (ids: readonly number[]) => {
      selected = ids;
    },
    selectPart: () => {
      selected = [];
    },
    setPartOverrides: vi.fn(),
    clearPartOverrides: vi.fn(),
  };
  const { refs, postSelection, actions } = makeTestStage(viewport, "test:1");
  store.setState({ open: true, sceneVisible: true, actions });
  return {
    refs,
    viewport,
    postSelection,
    camera,
    [Symbol.dispose]() {
      store.setState(initial);
      useInkSectionCutStore.setState(initialCut);
    },
  };
}

function Stage({
  refs,
  ready = true,
  revision = 1,
}: {
  refs: InkStageRefs;
  ready?: boolean;
  revision?: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const bounds = useInkStageFraming(refs.viewportRef);
  const measuring = useInkViewerStore((s) => s.measuring);
  const points = useInkViewerStore((s) => s.measurePoints);
  useInkPicking(refs, canvas, ready, revision, false);
  useInkMotionController({
    refs,
    covered: false,
    stageActive: true,
    canvasVisible: ready,
    markupActive: false,
    motionSceneKey: null,
    visibleMotionSpan: null,
  });
  return (
    <div ref={bounds} className="fixed inset-0 bg-background text-foreground">
      <canvas aria-label="Model" ref={canvas} className="size-full" />
      <div className="fixed top-0 right-2 flex h-12 items-center">
        <InkTopbarToolsSlot />
      </div>
      <InkStageTopLane>
        <InkMarkupControls
          visible
          selectedPart={null}
          onAskAboutPart={vi.fn()}
          onClearSelection={vi.fn()}
          onFrameSelection={vi.fn()}
        />
        <InkMeasureReadout points={points} />
        <InkSectionCutBar />
        <InkExplodeBar />
      </InkStageTopLane>
      <InkViewCube
        viewportRef={refs.viewportRef}
        onSetView={vi.fn()}
        onOrbit={vi.fn()}
        onResetView={vi.fn()}
      />
      {measuring ? <InkMeasureOverlay points={points} viewportRef={refs.viewportRef} /> : null}
      <InkModeHud
        environmentId={EnvironmentId.make("test")}
        threadId="test-thread"
        viewportRef={refs.viewportRef}
      />
    </div>
  );
}
const click = (x: number, shift = false) =>
  page
    .getByLabelText("Model", { exact: true })
    .click({ position: { x, y: 220 }, modifiers: shift ? ["Shift"] : [] });
const button = (name: string) => page.getByRole("button", { name, exact: true });
/** Measure has no button or key of its own; an agent turns it on. */
const measure = () => act(() => setInkMeasuring(true));
it("composes Shift picks, isolation, hide, and Escape without mutating overrides on hover", async () => {
  using stage = setup();
  const { refs, viewport } = stage;
  await using view = await render(<Stage refs={refs} ready={false} />);
  await view.rerender(<Stage refs={refs} />);
  await click(100);
  await page.getByLabelText("Model", { exact: true }).hover({ position: { x: 300, y: 250 } });
  expect(viewport.setPartOverrides).not.toHaveBeenCalled();
  expect(viewport.player.getSelectedInstances()).toEqual([0]);
  await button("Isolate").click();
  expect(viewport.setPartOverrides.mock.lastCall?.[0].get(1)).toMatchObject({ ghost: true });
  await click(300, true);
  await expect.element(page.getByText("5 mm")).toBeVisible();
  expect(viewport.player.getSelectedInstances()).toEqual([0, 1]);
  await userEvent.keyboard("{Escape}");
  expect(store.getState().open).toBe(true);
  expect(store.getState().isolated).toBe(false);
  await click(100);
  await button("Hide").click();
  await button("Exit: 1 hidden").click();
  expect(store.getState().hidden).toEqual([]);
  await click(100);
  await click(20);
  expect(store.getState().selectedParts).toHaveLength(0);
});

it("keeps Measure and its shortcut out of the simplified toolbar", async () => {
  using stage = setup();
  await using _view = await render(<Stage refs={stage.refs} />);
  await expect.element(button("Explode")).toBeVisible();
  await expect.element(button("Section cut")).toBeVisible();
  expect(button("Measure").query()).toBeNull();
  await userEvent.keyboard("m");
  expect(store.getState().measuring).toBe(false);
  await userEvent.keyboard("e");
  expect(store.getState().explodeOpen).toBe(true);
});

it("works the tools from single keys, even from a just-clicked button, and Escape steps back one layer at a time", async () => {
  using stage = setup();
  const connectSpaceMouse = vi.fn(async () => true);
  Object.assign(stage.viewport, { connectSpaceMouse });
  await using _view = await render(
    <>
      <Stage refs={stage.refs} />
      <div data-preview-panel-mode="inline">
        <button type="button">Parts row</button>
      </div>
    </>,
  );
  await click(100);
  await button("Isolate").click();
  expect(store.getState().isolated).toBe(true);
  // Focus stays on Isolate; the viewer's keys still work from it.
  await userEvent.keyboard("e");
  expect(store.getState().explodeOpen).toBe(true);
  await userEvent.keyboard("x");
  expect(useInkSectionCutStore.getState().active).toBe(true);
  await userEvent.keyboard("{Shift>}X{/Shift}");
  expect(useInkSectionCutStore.getState().active).toBe(false);
  // Caps Lock turns Shift+X into a lowercase x.
  const capsX = { key: "x", shiftKey: true, bubbles: true };
  document.body.dispatchEvent(new KeyboardEvent("keydown", capsX));
  expect(useInkSectionCutStore.getState().active).toBe(true);
  document.body.dispatchEvent(new KeyboardEvent("keydown", { ...capsX, repeat: true }));
  expect(useInkSectionCutStore.getState().active).toBe(true);
  await measure();
  expect(store.getState().measuring).toBe(true);
  expect(connectSpaceMouse).not.toHaveBeenCalled();
  await userEvent.keyboard("{Shift>}M{/Shift}");
  expect(connectSpaceMouse).toHaveBeenCalledOnce();
  expect(store.getState().measuring).toBe(true);

  // Another surface in the side panel (a browser, a file) keeps its letters: no tool toggles.
  (page.getByRole("button", { name: "Parts row" }).element() as HTMLElement).focus();
  await userEvent.keyboard("e");
  expect(store.getState().explodeOpen).toBe(true);
  expect(store.getState().measuring).toBe(true);
  expect(store.getState().open).toBe(true);
  (document.activeElement as HTMLElement | null)?.blur();

  const escape = async () => userEvent.keyboard("{Escape}");
  await escape();
  expect(store.getState().measuring).toBe(false);
  expect(useInkSectionCutStore.getState().active).toBe(true);
  await escape();
  expect(useInkSectionCutStore.getState().active).toBe(false);
  expect(store.getState().isolated).toBe(true);
  await escape();
  expect(store.getState().isolated).toBe(false);
  expect(store.getState().selectedParts).toHaveLength(1);
  await escape();
  expect(store.getState().selectedParts).toHaveLength(0);
  expect(store.getState().explodeOpen).toBe(true);
  await escape();
  expect(store.getState().explodeOpen).toBe(false);
  expect(store.getState().open).toBe(true);
  // The step that used to close the viewer turned a confused user into a lost one, and one more
  // press stopped the agent. With nothing left to leave, Escape does nothing.
  await escape();
  expect(store.getState().open).toBe(true);
});
it("yields viewer keys to editing, panels, and open popups even before focus moves", async () => {
  using stage = setup();
  await using _view = await render(<Stage refs={stage.refs} />);
  const letters = ["e", "x", "m", "r", "f", "M", "X"];
  const checkKeys = (target: Element, keys = [...letters, "Escape"]) => {
    for (const key of keys) {
      const event = new KeyboardEvent("keydown", {
        key,
        shiftKey: key === "M" || key === "X",
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      expect(event.defaultPrevented, key).toBe(false);
    }
  };
  const host = document.createElement("div");
  document.body.appendChild(host);
  try {
    for (const markup of [
      "<textarea></textarea>",
      "<input type=search>",
      "<div contenteditable=true></div>",
      "<div data-preview-panel-mode=inline><button></button></div>",
      "<div data-preview-panel-mode=sheet><button></button></div>",
    ]) {
      host.innerHTML = markup;
      // A field may still use Escape for itself; one that does not lets it reach the viewer.
      checkKeys(host.querySelector("button") ?? host.firstElementChild!, letters);
    }
    for (const role of ["alertdialog", "menu"]) {
      host.innerHTML = `<div role="${role}"></div>`;
      checkKeys(document.body);
    }
    // A dialog beside the app keeps the letters. It claims Escape itself if it wants it.
    host.innerHTML = `<div role="dialog"></div>`;
    checkKeys(document.body, letters);
    for (const popup of ["select", "combobox", "popover", "autocomplete"]) {
      host.innerHTML = `<div data-slot="${popup}-popup" data-open></div>`;
      checkKeys(document.body);
    }
  } finally {
    host.remove();
  }
});

it("leaves Escape to listboxes and shortcut recorders and ignores held Escape", async () => {
  using stage = setup();
  await using _view = await render(
    <>
      <Stage refs={stage.refs} />
      <div role="listbox" tabIndex={0} aria-label="Results" />
      <button type="button" data-keybinding-capture="">
        Record
      </button>
    </>,
  );
  await measure();
  for (const target of [page.getByRole("listbox"), button("Record")]) {
    (target.element() as HTMLElement).focus();
    await userEvent.keyboard("{Escape}");
    expect(store.getState().measuring).toBe(true);
  }
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", repeat: true }));
  expect(store.getState().measuring).toBe(true);
  expect(store.getState().open).toBe(true);
});

it("guides both picks and copies only the displayed distance before clearing", async () => {
  using stage = setup();
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await using _view = await render(<Stage refs={stage.refs} />);
  await measure();
  await expect.element(page.getByText("Pick first point")).toBeVisible();
  await click(100);
  await expect.element(page.getByText("Pick second point")).toBeVisible();
  await click(300);
  await button("Copy 5 mm").click();
  expect(write).toHaveBeenCalledWith("5 mm");
  await expect.element(button("Copied")).toBeVisible();
  // One × leaves Measure; a new click already starts the next measurement over.
  await button("Stop measuring (Esc)").click();
  expect(store.getState().measuring).toBe(false);
});

it("measures through a section cut, reprojects during orbit and starts over", async () => {
  using stage = setup();
  const { refs, camera, postSelection } = stage;
  await using _view = await render(<Stage refs={refs} />);
  await button("Section cut").click();
  await measure();
  await click(100);
  await click(300);
  await expect.element(page.getByText("5 mm", { exact: true })).toBeVisible();
  const line = document.querySelector("[data-ink-measure-overlay] line[x1]")!;
  const start = line.getAttribute("x1");
  camera.yaw = 20;
  await vi.waitFor(() => expect(line.getAttribute("x1")).not.toBe(start));
  expect(postSelection).not.toHaveBeenCalled();
  expect(useInkSectionCutStore.getState().active).toBe(true);
  await click(300);
  expect(store.getState().measurePoints).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
  expect(store.getState().measuring).toBe(false);
  expect(store.getState().measurePoints).toHaveLength(0);
});

it("lets a Shift drag pan without selecting or picking", async () => {
  using stage = setup();
  await using _view = await render(<Stage refs={stage.refs} />);
  const canvas = page.getByLabelText("Model", { exact: true });
  const down = vi.fn((event: Event) => (event as PointerEvent).shiftKey);
  canvas.element().addEventListener("pointerdown", down);
  await canvas.hover({ position: { x: 100, y: 220 } });
  expect(stage.viewport.pick).not.toHaveBeenCalled();
  await userEvent.keyboard("{Shift>}");
  await commands.pointerDown();
  await canvas.hover({ position: { x: 340, y: 220 } });
  await commands.pointerUp();
  await userEvent.keyboard("{/Shift}");
  expect(down.mock.results[0]?.value).toBe(true);
  expect(stage.viewport.pick).not.toHaveBeenCalled();
  expect(stage.postSelection).not.toHaveBeenCalled();
});

it("drags from a press made before another scene landed", async () => {
  using stage = setup();
  await using view = await render(<Stage refs={stage.refs} />);
  const canvas = page.getByLabelText("Model", { exact: true });
  const down = vi.fn();
  canvas.element().addEventListener("pointerdown", down);
  await canvas.hover({ position: { x: 100, y: 220 } });
  await commands.pointerDown();
  await view.rerender(<Stage refs={stage.refs} revision={2} />);
  // The viewer is given the press once it is a drag.
  expect(down).not.toHaveBeenCalled();
  await canvas.hover({ position: { x: 340, y: 220 } });
  expect(down).toHaveBeenCalledOnce();
  await commands.pointerUp();
  expect(stage.viewport.pick).not.toHaveBeenCalled();
});

it("opens the matching Parts detail and references both paths in chat", async () => {
  using stage = setup();
  using _parts = seedProcurementStore({
    setState: (state) => useInkProcurementStore.setState(state),
    stubGlobal,
    report: makeBomReport({
      print_3d: [
        {
          id: "foot",
          line_id: "base-plate",
          name: "Base plate",
          instance_paths: ["root/Base"],
          quantity: 1,
          material: "PETG",
          material_inferred: false,
          envelope_mm: [10, 20, 30],
          estimation_assumptions: "",
          classification_reason: "",
        },
      ],
    }),
  });
  using open = vi.spyOn(useRightPanelStore.getState(), "open").mockImplementation(() => undefined);
  await using _view = await render(<Stage refs={stage.refs} />);
  await click(100);
  await button("Inspect").click();
  expect(useInkProcurementStore.getState().partKey).toBe("base-plate");
  expect(open).toHaveBeenCalledWith({ environmentId: "test", threadId: "test-thread" }, "parts");
  await click(300, true);
  await button("Ask bot").click();
  expect(store.getState().pendingChatPrompt?.text).toBe("`root/Base` `root/Arm` ");
  // The message box is beside the model already, so the model stays to talk about.
  expect(store.getState().open).toBe(true);
});

it("keeps both readouts in the available lane above a tall composer and beside the model card", async () => {
  using stage = setup();
  await using _view = await render(
    <>
      <Stage refs={stage.refs} />
      <div className="pointer-events-none fixed inset-0 right-48">
        <InkStageFrameProbe bottomOffsetPx={178} />
      </div>
      <div
        data-workspace-area="details"
        className="surface-glass pointer-events-none fixed right-0 top-14 h-72 w-48"
      />
      <div
        data-composer=""
        className="surface-glass pointer-events-none fixed inset-x-0 bottom-0 h-44"
      />
    </>,
  );
  const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
  await click(100);
  await click(300, true);
  const card = box('[data-workspace-area="details"]');
  expect(box("[data-ink-selection]").right).toBeLessThan(card.left);
  expect(box("[data-ink-selection]").bottom).toBeLessThan(box("[data-composer]").top);
  await button("Section cut").click();
  await measure();
  await click(100);
  await click(300);
  const clearOfTheRest = (bar: string) => {
    const open = box(bar);
    const cube = box("[data-ink-view-cube]");
    expect(open.right).toBeLessThan(card.left);
    expect(open.right <= cube.left || open.bottom <= cube.top).toBe(true);
    expect(open.bottom).toBeLessThan(box("[data-ink-mode-hud]").top);
  };
  // The lane is narrow, so the tool in hand has it, and the cut's controls wait in its chip.
  await vi.waitFor(() => clearOfTheRest("[data-ink-measure-readout]"));
  await button("Show controls: Section cut").click();
  await vi.waitFor(() => {
    clearOfTheRest("[data-ink-section-cut-bar]");
    expect(box("[data-ink-section-close]").right).toBeLessThan(card.left);
    expect(box("[data-ink-section-offset]").width).toBeGreaterThan(50);
  });
});

it("keeps the cut controls clear when Details floats over the stage at 700 × 740", async () => {
  const prior = [innerWidth, innerHeight] as const;
  await page.viewport(700, 740);
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(...prior) };
  using stage = setup();
  await using _view = await render(
    <>
      <Stage refs={stage.refs} />
      <div className="pointer-events-none fixed inset-0">
        <InkStageFrameProbe bottomOffsetPx={140} />
      </div>
      <div data-workspace-area="details" hidden className="fixed top-14 right-3 h-96 w-70" />
    </>,
  );
  await button("Section cut").click();
  const card = document.querySelector<HTMLElement>('[data-workspace-area="details"]')!;
  const bar = document.querySelector("[data-ink-section-cut-bar]")!;
  const initial = bar.getBoundingClientRect().right;
  card.hidden = false;
  await vi.waitFor(() => {
    expect(bar.getBoundingClientRect().right).toBeLessThan(card.getBoundingClientRect().left);
    expect(button("Close section cut").element().getBoundingClientRect().right).toBeLessThan(
      card.getBoundingClientRect().left,
    );
  });
  card.hidden = true;
  await vi.waitFor(() => expect(bar.getBoundingClientRect().right).toBe(initial));
});

it("keeps each tool usable in a narrow stage, one at a time, with the others a click away", async () => {
  using stage = setup();
  await using _view = await render(
    <>
      <Stage refs={stage.refs} />
      <div className="pointer-events-none fixed inset-y-0 left-0 w-72">
        <InkStageFrameProbe bottomOffsetPx={100} />
      </div>
    </>,
  );
  await button("Section cut").click();
  await button("Explode").click();
  const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
  const lane = document.querySelector("[data-ink-stage-top-lane]")!;
  const check = (bar: string, slider?: string) => {
    expect(lane.querySelectorAll(":scope > :not([data-ink-markup-controls])")).toHaveLength(1);
    const open = box(bar);
    expect(open.left).toBeGreaterThanOrEqual(0);
    expect(open.right).toBeLessThanOrEqual(288);
    const cube = box("[data-ink-view-cube]");
    expect(open.right <= cube.left || open.bottom <= cube.top).toBe(true);
    if (slider) expect(box(slider).width).toBeGreaterThan(50);
  };
  const spread = () => check("[data-ink-explode-bar]", "[data-ink-explode-amount]");
  await vi.waitFor(spread);
  await button("Show controls: Section cut").click();
  await vi.waitFor(() => check("[data-ink-section-cut-bar]", "[data-ink-section-offset]"));
  await button("Show controls: Exploded view").click();
  await vi.waitFor(spread);
  await measure();
  const canvas = page.getByLabelText("Model", { exact: true });
  await canvas.click({ position: { x: 100, y: 340 } });
  await canvas.click({ position: { x: 250, y: 340 } });
  await expect.element(page.getByText("5 mm", { exact: true })).toBeVisible();
  await vi.waitFor(() => check("[data-ink-measure-readout]"));
});

it("keeps the readouts and sliders inside the lane beside mobile Details, and the cube on screen", async () => {
  const prior = [innerWidth, innerHeight] as const;
  await page.viewport(480, 680);
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(...prior) };
  using stage = setup();
  await using _view = await render(
    <>
      <Stage refs={stage.refs} />
      <div data-workspace-area="details" className="fixed top-16 right-3 h-44 w-70" />
    </>,
  );
  await button("Section cut").click();
  useInkSectionCutStore.getState().place(
    [
      [-230, -150, -180],
      [230, 170, 190],
    ],
    null,
  );
  useInkSectionCutStore.getState().setPosition(-107.625);
  await button("Explode").click();
  await measure();
  store.setState({
    measurePoints: [
      [0, 0, 0],
      [179.428, 138.644, -95.187],
    ],
  });
  await expect.element(page.getByText("-107.6 mm", { exact: true })).toBeVisible();
  await expect
    .element(page.getByLabelText("Section position along Y"))
    .toHaveAttribute("aria-valuetext", "-107.625 mm");
  await vi.waitFor(() => {
    const card = document.querySelector('[data-workspace-area="details"]')!.getBoundingClientRect();
    const cube = document.querySelector("[data-ink-view-cube]")!.getBoundingClientRect();
    // Details is a passing popover: it covers the cube's corner rather than moving it.
    expect(cube.right).toBe(innerWidth - 16);
    for (const bar of document.querySelectorAll("[data-ink-stage-top-lane] > *")) {
      const bounds = bar.getBoundingClientRect();
      expect(bounds.left).toBeGreaterThan(0);
      expect(bounds.right).toBeLessThan(card.left);
      for (const item of bar.querySelectorAll("input, output, button, span")) {
        const box = item.getBoundingClientRect();
        expect(box.left).toBeGreaterThanOrEqual(bounds.left);
        expect(box.right).toBeLessThanOrEqual(bounds.right);
        if (item instanceof HTMLInputElement) expect(box.width).toBeGreaterThan(50);
      }
    }
  });
});

it("keeps the distinguishing ends of paired part names visible", async () => {
  using stage = setup();
  store.setState({
    selectedParts: ["left", "right"].map((side, instance) => ({
      part: `Gantry/Linear actuator mounting bracket ${side}`,
      instance,
      point: null,
    })),
  });
  await using _view = await render(<Stage refs={stage.refs} />);
  for (const side of ["left", "right"]) {
    const name = page.getByText(`Linear actuator mounting bracket ${side}`).element();
    const text = document.createRange();
    text.selectNodeContents(name);
    const bounds = name.getBoundingClientRect();
    for (const line of text.getClientRects()) {
      expect(line.left).toBeGreaterThanOrEqual(bounds.left);
      expect(line.right).toBeLessThanOrEqual(bounds.right);
      expect(line.bottom).toBeLessThanOrEqual(bounds.bottom);
    }
  }
});
