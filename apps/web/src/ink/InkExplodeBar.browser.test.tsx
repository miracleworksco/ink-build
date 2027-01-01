import type {
  InkViewerControlCommand,
  InkViewerControlEvent,
  InkViewerControlReply,
} from "@t3tools/contracts/inkViewerControl";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../index.css";
import { render, stubGlobal } from "../../test/render";
import { InkExplodeBar } from "./InkExplodeBar";
import { InkMarkupControls } from "./InkMarkupOverlay";
import { InkMeasureReadout, useInkPicking } from "./InkMeasureOverlay";
import { InkSectionCutBar } from "./InkSectionCutBar";
import { useInkSectionCutStore } from "./inkSectionCut";
import { InkStageTopLane } from "./InkViewerOverlay";
import type { PartOverride, ViewportHandle } from "./vendor/ink-viewport.js";
import { InkTopbarToolsSlot } from "./viewer/inkTopbarSlot";
import { makeTestStage } from "./viewer/stageTestHelpers";
import type { InkStageRefs } from "./viewer/types";
import { shownExplodeFactor } from "./viewer/explodeState";
import { useViewerEscape } from "./viewer/useViewerEscape";
import { useInkExplodeController } from "./viewer/useInkExplodeController";
import { useInkSectionCutController } from "./viewer/useInkSectionCutController";
import { answerViewerControl } from "./viewer/viewerControls";
import { useInkViewerStore } from "./viewer/viewerStore";

const store = useInkViewerStore;
const PATHS = ["root/Base", "root/Arm"];
// Row-major 3x4 placements: the base at the origin, the arm lifted 10 mm.
const BASE_XF = new Float32Array([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 10,
]);

/** A viewport whose scene is a 20×20×10 mm base and a 4×4×20 mm arm standing on a 5 mm gap. */
function setup() {
  const initial = store.getState();
  const initialCut = useInkSectionCutStore.getState();
  let selected: readonly number[] = [];
  const viewport = {
    bundleRevision: 1,
    player: {
      getCameraState: () => ({ eye: [0, -200, 50], center: [0, 0, 10], yaw: 0, pitch: 0 }),
      getInstancePaths: () => PATHS,
      getSelectedInstances: () => selected,
      matchParts: (query: string) =>
        PATHS.flatMap((path, i) =>
          path === query || path.toLowerCase().endsWith(`/${query.toLowerCase()}`) ? [i] : [],
        ),
      focusInstances: vi.fn(() => true),
      state: {
        baseXf: BASE_XF,
        bundle: {
          manifest: {
            lo: [-10, -10, -5],
            hi: [10, 10, 30],
            instances: PATHS.map((path, body) => ({ path, body })),
            bodies: [
              { bounds_lo: [-10, -10, -5], bounds_hi: [10, 10, 5], empty: false },
              { bounds_lo: [-2, -2, 0], bounds_hi: [2, 2, 20], empty: false },
            ],
          },
        },
        sweptBounds: () => [
          [-10, -10, -5],
          [10, 10, 30],
        ],
      },
    },
    selectInstances: (ids: readonly number[]) => {
      selected = ids;
    },
    selectPart: () => {
      selected = [];
      return [];
    },
    setPartOverrides: vi.fn<(overrides: Map<number | string, PartOverride>) => void>(),
    clearPartOverrides: vi.fn(),
    setSlicePlane: vi.fn(),
    setView: vi.fn(),
    resetHome: vi.fn(),
    focusPart: vi.fn(() => true),
  };
  const { refs, postSelection, actions } = makeTestStage(viewport, "test:1");
  store.setState({
    open: true,
    sceneVisible: true,
    actions,
    engineState: { instanceId: "test", bundleRevision: 1, build: { state: "ok" } },
  });
  const lastOverrides = () => viewport.setPartOverrides.mock.lastCall?.[0];
  return {
    refs,
    viewport,
    postSelection,
    lastOverrides,
    [Symbol.dispose]() {
      store.setState(initial);
      useInkSectionCutStore.setState(initialCut);
    },
  };
}

function Stage({ refs }: { refs: InkStageRefs }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const points = useInkViewerStore((s) => s.measurePoints);
  useInkPicking(refs, canvas, true, 1, false);
  useViewerEscape(true);
  useInkSectionCutController({ refs, sceneKey: "scene", sceneRevision: 1 });
  useInkExplodeController({ refs, sceneKey: "scene", sceneRevision: 1 });
  return (
    <div className="fixed inset-0 bg-background text-foreground">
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
    </div>
  );
}

const button = (name: string) => page.getByRole("button", { name, exact: true });

/** Answers one command as the tab showing thread A at revision 1, and returns its HTTP reply. */
function agent(refs: InkStageRefs) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ok: true }));
  const stub = stubGlobal("fetch", fetch);
  const ctx = {
    refs,
    shown: () => ({ key: "test:1", threadId: "thread-a", covered: false }),
    isDisposed: () => false,
    catchUpMs: 50,
  };
  const send = async (
    command: InkViewerControlCommand,
    overrides: Partial<InkViewerControlEvent> = {},
  ): Promise<InkViewerControlReply> => {
    const event: InkViewerControlEvent = {
      type: "viewer_control",
      request_id: "req",
      origin: "thread-a",
      bundle_revision: 1,
      instance_id: "test",
      command,
      ...overrides,
    };
    await answerViewerControl(event, ctx, null);
    expect(fetch.mock.lastCall?.[0]).toBe("/api/ink/viewer-control-reply");
    return JSON.parse(String(fetch.mock.lastCall?.[1]?.body)) as InkViewerControlReply;
  };
  const run = async (command: InkViewerControlCommand) => {
    const reply = await send(command);
    if (!reply.ok) throw new Error(reply.detail);
    return reply.result;
  };
  return { send, run, [Symbol.dispose]: () => stub[Symbol.dispose]() };
}

/** Moves a range input the way a drag does: React hears its input event. */
function slide(input: HTMLInputElement, value: number) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("slices continuously and handles Escape without collapsing Explode", async () => {
  using stage = setup();
  await using _view = await render(<Stage refs={stage.refs} />);
  await button("Explode").click();
  await button("Section cut").click();
  await button("Cut across Z").click();
  const slider = page.getByLabelText("Section position along Z").element() as HTMLInputElement;
  slider.focus();
  slide(slider, 3.125);
  await expect.element(page.getByText("3.1 mm", { exact: true })).toBeVisible();
  expect(slider.getAttribute("aria-valuetext")).toBe("3.125 mm");
  expect(stage.viewport.setSlicePlane).toHaveBeenLastCalledWith({
    origin: [0, 0, 3.125],
    normal: [0, 0, -1],
  });
  await userEvent.keyboard("{Escape}");
  expect(stage.viewport.setSlicePlane).toHaveBeenLastCalledWith(null);
  await expect.element(button("Explode")).toHaveAttribute("aria-pressed", "true");
});

it("collapses Explode on Escape after the user drags its slider", async () => {
  using stage = setup();
  await using _view = await render(<Stage refs={stage.refs} />);
  await button("Explode").click();
  const amount = page.getByLabelText("Explode amount").element() as HTMLInputElement;
  // A mouse drag leaves the slider focused.
  amount.focus();
  slide(amount, 0.4);
  await expect.element(page.getByText("40%", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Explode")).toHaveAttribute("aria-pressed", "false");
});

it("takes directions from the current pose once per expansion, even while the timeline moves", async () => {
  using stage = setup();
  await using _view = await render(<Stage refs={stage.refs} />);
  await button("Explode").click();
  const amount = page.getByLabelText("Explode amount").element() as HTMLInputElement;
  const arm = () => stage.lastOverrides()?.get(1)?.offset;
  await vi.waitFor(() => expect(arm()?.[2]).toBeGreaterThan(0));
  slide(amount, 0);
  await vi.waitFor(() =>
    expect(shownExplodeFactor(stage.viewport as unknown as ViewportHandle)).toBe(0),
  );

  // The timeline now places the arm below the base, without rebuilding the scene.
  const state = stage.viewport.player.state;
  state.baseXf = BASE_XF.slice();
  state.baseXf[23] = -30;
  slide(amount, 0.1);
  await vi.waitFor(() => expect(arm()?.[2]).toBeLessThan(0));
  const down = arm()![2];
  state.baseXf = BASE_XF;
  slide(amount, 0.2);
  await vi.waitFor(() => expect(arm()?.[2]).toBeCloseTo(down * 2));
});

it.each(["{Enter}", " "])("returns focus to the Explode slider after Reset via %s", async (key) => {
  using stage = setup();
  await using _view = await render(<Stage refs={stage.refs} />);
  await button("Explode").click();
  const amount = page.getByLabelText("Explode amount");
  const reset = button("Reset Exploded view");
  (amount.element() as HTMLInputElement).focus();
  await userEvent.tab();
  await expect.element(reset).toHaveFocus();
  await userEvent.keyboard(key);
  await expect.element(reset).toBeDisabled();
  await expect.element(amount).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(amount).toHaveValue("0.01");
});

it("toggles Explode with a live slider, keeps hidden parts hidden, and collapses on close", async () => {
  using stage = setup();
  const { refs, viewport, lastOverrides } = stage;
  const shown = () => shownExplodeFactor(viewport as unknown as ViewportHandle);
  await using _view = await render(<Stage refs={refs} />);

  await button("Explode").click();
  await expect.element(button("Explode")).toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByText("60%", { exact: true })).toBeVisible();
  // The arm sits above the model's center, so it rises; the base drops.
  await vi.waitFor(() => {
    expect(lastOverrides()?.get(1)?.offset?.[2]).toBeGreaterThan(2);
    expect(lastOverrides()?.get(0)?.offset?.[2]).toBeLessThan(0);
  });

  const amount = page.getByLabelText("Explode amount").element() as HTMLInputElement;
  slide(amount, 0.25);
  await expect.element(page.getByText("25%", { exact: true })).toBeVisible();
  expect(store.getState().explode).toBe(0.25);
  await vi.waitFor(() => expect(shown()).toBe(0.25));
  const quarter = lastOverrides()!.get(1)!.offset![2];

  // Hiding a part keeps it hidden, only further out.
  store.setState({ hidden: [0] });
  await vi.waitFor(() =>
    expect(lastOverrides()?.get(0)).toMatchObject({ hidden: true, offset: expect.any(Array) }),
  );
  slide(amount, 1);
  await vi.waitFor(() => expect(lastOverrides()!.get(1)!.offset![2]).toBeCloseTo(quarter * 4, 3));

  await button("Reset Exploded view").click();
  await expect.element(page.getByText("0%", { exact: true })).toBeVisible();
  await vi.waitFor(() => expect(shown()).toBe(0));
  expect(store.getState().explodeOpen).toBe(true);
  slide(amount, 1);
  await vi.waitFor(() => expect(shown()).toBe(1));

  await button("Collapse exploded view").click();
  await expect.element(page.getByLabelText("Explode amount")).not.toBeInTheDocument();
  await expect.element(button("Explode")).toHaveAttribute("aria-pressed", "false");
  await vi.waitFor(() => expect(lastOverrides()?.get(1)?.offset).toBeUndefined());
  expect(lastOverrides()?.get(0)).toMatchObject({ hidden: true });
});

it("lets an agent drive every control through the same state, lighting the user's buttons", async () => {
  using stage = setup();
  const { refs, viewport, lastOverrides } = stage;
  await using _view = await render(<Stage refs={refs} />);
  using bot = agent(refs);
  const { run } = bot;

  expect((await run({ kind: "explode", factor: 0.4 })).state.explode).toEqual({
    open: true,
    factor: 0.4,
  });
  await expect.element(button("Explode")).toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByText("40%", { exact: true })).toBeVisible();

  const cut = (await run({ kind: "section_cut", axis: "x", normalized: 0.25 })).state.sectionCut;
  expect(cut).toMatchObject({ active: true, axis: "x", positionMm: -5, offsetMm: -5 });
  await expect.element(button("Section cut")).toHaveAttribute("aria-pressed", "true");
  expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(
    expect.objectContaining({ origin: [-5, 0, 0] }),
  );
  // The user can take the cut over at once: the slider is the one the agent moved.
  const position = page.getByLabelText("Section position along X").element() as HTMLInputElement;
  expect(position.value).toBe("-5");

  // Distances are as assembled even while exploded, and the readout shows it.
  const centers = await run({ kind: "measure", from: { part: "Base" }, to: { part: "Arm" } });
  expect(centers.measurement).toMatchObject({ distanceMm: 20, dzMm: 20, basis: "center" });
  expect(centers.measurement?.from.part).toBe("root/Base");
  await expect.element(page.getByText("20 mm", { exact: true })).toBeVisible();
  await expect.element(button("Stop measuring (Esc)")).toBeVisible();
  expect(store.getState().measureAnchors).toEqual([0, 1]);
  const gap = await run({
    kind: "measure",
    from: { part: "Base" },
    to: { part: "Arm" },
    basis: "gap",
  });
  expect(gap.measurement).toMatchObject({ distanceMm: 5, basis: "gap" });
  expect(gap.measurement?.note).toMatch(/lower bound/);

  const isolated = (await run({ kind: "parts", action: "isolate", parts: ["Arm"] })).state;
  expect(isolated).toMatchObject({ selected: ["root/Arm"], isolated: true });
  await vi.waitFor(() => expect(lastOverrides()?.get(0)).toMatchObject({ ghost: true }));
  expect(stage.postSelection).toHaveBeenLastCalledWith(
    "root/Arm",
    expect.objectContaining({ instance: 1 }),
    expect.any(Function),
  );
  expect((await run({ kind: "parts", action: "hide", parts: ["Base"] })).state.hidden).toEqual([
    "root/Base",
  ]);
  const missing = await bot.send({ kind: "parts", action: "select", parts: ["Nope"] });
  expect(missing).toMatchObject({ ok: false, reason: "invalid" });
  expect((await run({ kind: "parts", action: "show_all" })).state).toMatchObject({
    hidden: [],
    isolated: false,
  });

  await run({ kind: "view", view: "top" });
  expect(viewport.setView).toHaveBeenLastCalledWith("top", expect.any(Boolean));
  await run({ kind: "view", view: "home" });
  expect(viewport.resetHome).toHaveBeenCalled();

  await run({ kind: "section_cut", clear: true });
  await run({ kind: "measure", clear: true });
  expect((await run({ kind: "explode", factor: 0 })).state).toMatchObject({
    explode: { open: false, factor: 0 },
    sectionCut: { active: false },
    measuring: false,
  });
  await expect.element(page.getByLabelText("Explode amount")).not.toBeInTheDocument();
});

it("keeps an agent's hide, select and isolate in step with the selection pill", async () => {
  using stage = setup();
  using bot = agent(stage.refs);
  const { run } = bot;

  // Hiding the isolated part deselects it, as the pill's Hide does, so the view never goes blank.
  await run({ kind: "parts", action: "isolate", parts: ["Arm"] });
  expect((await run({ kind: "parts", action: "hide", parts: ["Arm"] })).state).toMatchObject({
    hidden: ["root/Arm"],
    selected: [],
    isolated: false,
  });
  expect(stage.postSelection).toHaveBeenLastCalledWith(null);

  // Selecting or isolating a hidden part brings it back.
  expect((await run({ kind: "parts", action: "select", parts: ["Arm"] })).state).toMatchObject({
    hidden: [],
    selected: ["root/Arm"],
  });
  await run({ kind: "parts", action: "hide", parts: ["Arm"] });
  expect((await run({ kind: "parts", action: "isolate", parts: ["Arm"] })).state).toMatchObject({
    hidden: [],
    selected: ["root/Arm"],
    isolated: true,
  });

  // Hiding one of two selected parts keeps the other selected and isolated.
  await run({ kind: "parts", action: "isolate", parts: ["Base", "Arm"] });
  expect((await run({ kind: "parts", action: "hide", parts: ["Base"] })).state).toMatchObject({
    hidden: ["root/Base"],
    selected: ["root/Arm"],
    isolated: true,
  });
  expect((await run({ kind: "parts", action: "show", parts: ["Base"] })).state.hidden).toEqual([]);
});

it("answers over HTTP, applying only for the chat and revision on screen", async () => {
  using stage = setup();
  using bot = agent(stage.refs);

  expect(await bot.send({ kind: "explode", factor: 0.5 }, { origin: "thread-b" })).toMatchObject({
    request_id: "req",
    ok: false,
    reason: "other_chat",
  });
  expect(await bot.send({ kind: "explode", factor: 0.5 }, { bundle_revision: 2 })).toMatchObject({
    ok: false,
    reason: "stale_model",
  });
  expect(store.getState().explode).toBe(0);

  store.setState({ open: false });
  expect(await bot.send({ kind: "explode", factor: 0.5 })).toMatchObject({
    ok: true,
    result: { state: { explode: { open: true, factor: 0.5 } } },
  });
  // The asking chat's own stage opens to show it, as a bot's camera move does.
  expect(store.getState().open).toBe(true);
});
