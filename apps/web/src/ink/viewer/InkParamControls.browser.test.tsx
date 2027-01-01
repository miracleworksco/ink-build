import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { fakeTimers, render, stubGlobal } from "../../../test/render";
import "../../index.css";
import { InkMotionDock } from "../InkMotionDock";
import { InkJointControlsPanel } from "./InkJointControlsPanel";
import type { InkParamDescriptor } from "./inkParams.logic";
import type { InkEngineStateSummary, InkJointDescriptor, InkStageRefs } from "./types";
import { useInkParamsController } from "./useInkParamsController";
import { useInkViewerStore } from "./viewerStore";

/** The controller's rebuild debounce. */
const PARAM_REBUILD_DEBOUNCE_MS = 120;

type Answer = readonly [status: number, body: Record<string, unknown>];

/**
 * Every request the controls send, and how the engine answers each URL: a status and body, or a
 * function that answers when it likes (or throws, as a dropped connection does).
 */
const api = {
  requests: [] as Array<{
    readonly url: string;
    readonly body: Record<string, unknown> | undefined;
    readonly method: string;
  }>,
  answers: {} as Record<string, Answer | (() => Promise<Answer>)>,
};

/** Answers the controls' requests until the test ends, recording each. */
function engineFetch(): Disposable {
  api.requests.length = 0;
  api.answers = {};
  return stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    api.requests.push({
      url,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      method: init.method ?? "GET",
    });
    const answer = api.answers[url] ?? [200, {}];
    const [status, body] = typeof answer === "function" ? await answer() : answer;
    return new Response(JSON.stringify(body), { status });
  });
}

const sent = (url: string, method = "POST") =>
  api.requests.filter((request) => request.url === url && request.method === method);
/** A write's own fields, without who wrote it and against what. */
const bare = (body: Record<string, unknown> | undefined) => {
  const { writer: _writer, expect: _expect, ...rest } = body ?? {};
  return rest;
};
const values = () => sent("/api/ink/params").map((request) => bare(request.body));
const arms = () => sent("/api/ink/params/sweep").map((request) => bare(request.body));
/** Each write's place in this tab's order, in the order sent. */
const seqs = () =>
  api.requests
    .filter((request) => request.url.startsWith("/api/ink/params"))
    .map((request) => (request.body?.writer as { seq: number } | undefined)?.seq);

const WALL: InkParamDescriptor = {
  name: "wall",
  label: "Wall",
  unit: "mm",
  defaultValue: 2,
  limits: [1.2, 4],
  limitsDeclared: true,
  step: 0.005,
  live: "sweep",
};
const COUNT: InkParamDescriptor = {
  name: "n",
  label: "N",
  unit: null,
  defaultValue: 2,
  limits: [0, 6],
  limitsDeclared: false,
  step: 1,
  live: "rebuild",
  why: "live.ink:9: (range n)",
};
const MODE: InkParamDescriptor = {
  name: "mode",
  label: "Mode",
  unit: null,
  defaultValue: 0,
  limits: [-1, 2],
  limitsDeclared: false,
  step: 1,
  live: "rebuild",
  cases: [0, 1, 2],
};
/** Moves the arm slide and the bracket it carries, so it also poses that joint. */
const LIFT: InkParamDescriptor = {
  name: "lift",
  label: "Lift",
  unit: "mm",
  defaultValue: 40,
  limits: [0, 80],
  limitsDeclared: false,
  step: 0.2,
  live: "sweep",
  joints: ["root/arm"],
};
const ARM: InkJointDescriptor = {
  id: "root/arm",
  name: "arm",
  label: "Arm",
  subsystem: null,
  kind: "slide",
  axis: "z",
  worldOrigin: [0, 0, 0],
  worldAxis: [0, 0, 1],
  controlKind: "bounded",
  defaultValue: 40,
  limits: [0, 80],
  speedLimits: null,
  defaultSpeed: 0,
  readsT: false,
  affectedParts: ["root/arm"],
  parentJointId: null,
};

const REFS = {
  viewportRef: { current: null },
  loadedBundleKeyRef: { current: null },
} as unknown as InkStageRefs;

function Controls() {
  useInkParamsController({ refs: REFS, target: null });
  return <InkJointControlsPanel />;
}

/** Puts a model with `joints` and `params` on the stage until the test ends. */
function loadScene(
  joints: readonly InkJointDescriptor[],
  params: readonly InkParamDescriptor[],
): Disposable {
  const store = useInkViewerStore.getState();
  store.setJointsForScene(null, []);
  store.setJointsForScene("model", joints, params);
  return {
    [Symbol.dispose]: () => {
      const latest = useInkViewerStore.getState();
      latest.setControlsOpen(false);
      useInkViewerStore.setState({ motionDockOpen: false });
      latest.setSceneVisible(false);
      latest.setMotionScene(null, null, 0);
      latest.setJointsForScene(null, []);
      latest.setEngineState(null);
    },
  };
}

async function openControls(screen: Awaited<ReturnType<typeof render>>) {
  await screen.getByRole("button", { name: "Controls" }).click();
  await expect.element(page.getByRole("group", { name: "Dimensions" })).toBeVisible();
}

/** Presses `slider` like a pointer: moves set its value as the browser does, then it lets go. */
function grab(slider: HTMLInputElement, pointerId = 1) {
  slider.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId }));
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  return {
    to: (value: number) => {
      setValue.call(slider, String(value));
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    },
    release: () =>
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId })),
    cancel: () =>
      window.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId })),
  };
}

/** The engine's state for model `/m/a.ink` in engine `instanceId`, at `revision`. */
const engineState = (
  revision: number,
  extra: Record<string, unknown> = {},
  instanceId = "e",
): InkEngineStateSummary =>
  ({
    instanceId,
    fileAbs: "/m/a.ink",
    target: "root",
    bundleRevision: revision,
    revision,
    showsFile: true,
    ...extra,
  }) as InkEngineStateSummary;

/** An answer the test lets through when it likes. */
function held(answer: () => Answer) {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { answer: async () => (await gate, answer()), release: () => release() };
}

const slider = (name: string) => page.getByRole("slider", { name }).element() as HTMLInputElement;
const preview = () => page.getByText("Preview", { exact: true });
const unchecked = () => page.getByRole("button", { name: "Controls · unchecked preview" });

describe("geometry parameter controls", () => {
  it("flags an engine preview before the sliders adopt it, without offering a local reset", async () => {
    using _scene = loadScene([], [WALL]);
    const store = useInkViewerStore.getState;
    store().setSceneVisible(true);
    store().setEngineState(engineState(1, { showsFile: false }));
    await using screen = await render(
      <div className="relative">
        <InkMotionDock />
      </div>,
    );
    await screen.getByRole("button", { name: "Preview" }).click();
    await expect.element(unchecked()).toBeVisible();
    await expect.element(preview()).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Reset all" })).not.toBeInTheDocument();
    store().setEngineState(engineState(2));
    await expect.element(preview()).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Controls", exact: true })).toBeVisible();
  });

  it("keeps the engine preview visible without dimension controls, even during playback", async () => {
    using _scene = loadScene([], []);
    const store = useInkViewerStore.getState;
    store().setSceneVisible(true);
    store().setEngineState(engineState(1, { params: { wall: 3 } }));
    await using screen = await render(
      <div className="relative">
        <InkMotionDock />
      </div>,
    );
    await expect.element(page.getByRole("status")).toHaveTextContent("Preview");
    await expect.element(page.getByRole("button")).not.toBeInTheDocument();
    store().setMotionScene("routine", [0, 4], 0);
    await screen.getByRole("button", { name: "Preview" }).click();
    await expect.element(page.getByRole("slider", { name: "Motion time" })).toBeVisible();
    await expect.element(preview()).toBeVisible();
    store().setEngineState(engineState(2));
    await expect.element(preview()).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Motion", exact: true })).toBeVisible();
  });

  it("rebuilds a dragged count once it holds, the newest value only, and builds it exactly on release", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [COUNT, WALL]);
    await using screen = await render(<Controls />);
    await expect
      .element(page.getByRole("button", { name: "Controls", exact: true }))
      .toHaveAttribute("data-ink-controls-toggle", "idle");
    await openControls(screen);
    expect(screen.container.querySelectorAll("[data-ink-param]")).toHaveLength(2);
    expect(screen.container.querySelector('[data-ink-param="n"]')).toHaveAttribute(
      "data-ink-param-live",
      "rebuild",
    );
    {
      using _timers = fakeTimers();
      const drag = grab(slider("N"));
      drag.to(3);
      drag.to(4);
      vi.advanceTimersByTime(PARAM_REBUILD_DEBOUNCE_MS - 1);
      // A drag that keeps moving asks for nothing: each build would be stale before it drew.
      expect(values()).toEqual([]);
      drag.to(5);
      vi.advanceTimersByTime(PARAM_REBUILD_DEBOUNCE_MS);
      expect(values()).toEqual([{ values: { n: 5 }, settle: false }]);
      drag.release();
      expect(values()).toEqual([
        { values: { n: 5 }, settle: false },
        { values: { n: 5 }, settle: true },
      ]);
      vi.advanceTimersByTime(10 * PARAM_REBUILD_DEBOUNCE_MS);
      expect(values()).toHaveLength(2);
      // A count is read at load: it never arms a sweep.
      expect(arms()).toEqual([]);
    }
    await expect
      .element(page.getByRole("slider", { name: "N" }))
      .toHaveAttribute("aria-valuetext", "5");
    await expect.element(unchecked()).toHaveAttribute("data-ink-controls-toggle", "active");
    await expect.element(preview()).toBeVisible();

    // Reset goes back to the file's value, built at once.
    await page.getByRole("button", { name: "Reset N" }).click();
    await vi.waitFor(() => expect(values().at(-1)).toEqual({ values: {}, settle: true }));
    await expect
      .element(page.getByRole("slider", { name: "N" }))
      .toHaveAttribute("aria-valuetext", "2");
    await expect.element(preview()).not.toBeInTheDocument();
  });

  it("never moves a slider as a drag starts, returns home or poses the only joint", async () => {
    using _fetch = engineFetch();
    // Lift poses the only joint, a turn, whose heading and note stand above the sliders.
    using _scene = loadScene([{ ...ARM, kind: "turn" }], [WALL, LIFT]);
    await using screen = await render(<Controls />);
    await openControls(screen);
    const note = () => screen.container.querySelector("[data-ink-motion-preview]");
    const tops = () => ["Wall", "Lift"].map((name) => slider(name).getBoundingClientRect().top);
    const before = tops();
    for (const [name, away, home] of [
      ["Wall", 3, 2],
      ["Lift", 60, 40],
    ] as const) {
      const drag = grab(slider(name));
      drag.to(away);
      await expect.poll(note).not.toBeNull();
      expect(tops()).toEqual(before);
      const first = slider("Wall").getBoundingClientRect();
      expect(note()!.getBoundingClientRect().bottom).toBeLessThanOrEqual(first.top);
      drag.to(home);
      await expect.poll(note).toBeNull();
      expect(tops()).toEqual(before);
      drag.release();
    }
  });

  it("keeps the preview note in sight and the sliders still in a list scrolled to its end", async () => {
    using _fetch = engineFetch();
    const many = Array.from({ length: 16 }, (_, i) => ({
      ...WALL,
      name: `wall${i}`,
      label: `Wall ${i}`,
    }));
    using _scene = loadScene([], many);
    await using screen = await render(<Controls />);
    await openControls(screen);
    const last = slider("Wall 15");
    last.scrollIntoView({ block: "end" });
    const before = last.getBoundingClientRect().top;
    const drag = grab(last);
    drag.to(3);
    const note = preview();
    await expect.element(note).toBeInViewport({ ratio: 1 });
    expect(last.getBoundingClientRect().top).toBe(before);
    drag.to(2);
    await expect.element(note).not.toBeInTheDocument();
    expect(last.value).toBe("2");
    expect(last.getBoundingClientRect().top).toBe(before);
    drag.release();
    await expect
      .element(page.getByRole("button", { name: "Controls", exact: true }))
      .toBeInViewport({ ratio: 1 });
  });

  it.each([1, 2])(
    "holds a dimension still at the end of a scrolled list while it takes over the first of %i joints",
    async (count) => {
      using _fetch = engineFetch();
      const many = Array.from({ length: 16 }, (_, i) => ({
        ...WALL,
        name: `wall${i}`,
        label: `Wall ${i}`,
      }));
      const wrist = { ...ARM, id: "root/wrist", name: "wrist", label: "Wrist" };
      using _scene = loadScene([ARM, wrist].slice(0, count), [...many, LIFT]);
      // The details card around the drawer scrolls too, and could also shrink under the slider.
      await using screen = await render(
        <div data-testid="card" style={{ height: 240, overflow: "auto" }}>
          <Controls />
        </div>,
      );
      await openControls(screen);
      const labels = count === 2 ? ["Lift", "Wrist"] : ["Lift"];
      slider(count === 2 ? "Wrist" : "Arm").scrollIntoView({ block: "end" });
      const card = screen.getByTestId("card").element();
      card.scrollTop = card.scrollHeight;
      const tops = () => labels.map((name) => slider(name).getBoundingClientRect().top);
      const before = tops();
      const arm = slider("Arm");
      const armTop = arm.getBoundingClientRect().top;
      const drag = grab(slider("Lift"));
      await expect.poll(() => arm.closest("[inert]")).not.toBeNull();
      expect(arm.getBoundingClientRect().top).toBe(armTop);
      expect(tops()).toEqual(before);
      for (const value of [60, 40, 50]) {
        drag.to(value);
        await expect.poll(() => slider("Lift").value).toBe(String(value));
        expect(tops()).toEqual(before);
      }
      drag.release();
      await expect.poll(() => arm.closest("[inert]")).not.toBeNull();
      expect(arm.getBoundingClientRect().top).toBe(armTop);
      expect(tops()).toEqual(before);
    },
  );

  it.each([175, 312])(
    "holds a dimension still in a %i px drawer as it returns home with another preview active",
    async (width) => {
      using _fetch = engineFetch();
      using _scene = loadScene([], [WALL, LIFT]);
      await using screen = await render(
        <div data-testid="card" style={{ height: 120, overflow: "auto" }}>
          <div style={{ width }}>
            <Controls />
          </div>
        </div>,
      );
      await openControls(screen);
      const store = useInkViewerStore.getState;
      store().commitParamValue("wall", 3);
      store().commitParamValue("lift", 60);
      const changed = () =>
        screen.container.querySelectorAll('[data-ink-param][data-modified="true"]').length;
      await expect.poll(changed).toBe(2);
      await expect.element(preview()).toBeVisible();
      const card = screen.getByTestId("card").element();
      card.scrollTop = card.scrollHeight;
      const top = () => slider("Lift").getBoundingClientRect().top;
      const before = top();
      const drag = grab(slider("Lift"));
      for (const [value, count] of [
        [40, 1],
        [50, 2],
        [40, 1],
      ] as const) {
        drag.to(value);
        await expect.poll(changed).toBe(count);
        expect(slider("Lift").value).toBe(String(value));
        await expect.element(unchecked()).toBeVisible();
        expect(top()).toBe(before);
      }
      drag.release();
    },
  );

  // The disclosure must keep the same height on both sides of the narrow layout breakpoint.
  it.each([
    [200, 0],
    [212, 1],
    [242, 1],
  ] as const)(
    "keeps every slider still in a %i px drawer with %i joints as the preview label changes",
    async (width, joints) => {
      using _fetch = engineFetch();
      const many = Array.from({ length: 11 }, (_, i) => ({
        ...COUNT,
        name: `n${i}`,
        label: `N ${i}`,
      }));
      using _scene = loadScene([ARM].slice(0, joints), [WALL, ...many]);
      await using screen = await render(
        <div style={{ width }}>
          <Controls />
        </div>,
      );
      await openControls(screen);
      const tops = () =>
        Array.from(
          screen.container.querySelectorAll('input[type="range"]'),
          (input) => input.getBoundingClientRect().top,
        );
      const before = tops();
      expect(before).toHaveLength(12 + joints);
      const drag = grab(slider("Wall"));
      drag.to(3);
      await expect.element(preview()).toBeVisible();
      expect(tops()).toEqual(before);
      drag.release();
      await page.getByRole("button", { name: "Reset all" }).click();
      await expect
        .element(page.getByRole("button", { name: "Controls", exact: true }))
        .toBeVisible();
      await expect.element(preview()).not.toBeInTheDocument();
      expect(tops()).toEqual(before);
    },
  );

  it("keeps a refusal under another slider until the drag ends, so the one in hand stays put", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [WALL, LIFT]);
    await using screen = await render(<Controls />);
    await openControls(screen);
    const refusal = page.getByText("Not applied: too thin");
    useInkViewerStore.getState().adoptEngineParams({}, [{ name: "wall", reason: "too thin" }]);
    await expect.element(refusal).toBeVisible();
    const before = slider("Lift").getBoundingClientRect().top;
    const drag = grab(slider("Lift"));
    drag.to(60);
    await expect.element(preview()).toBeVisible();
    expect(slider("Lift").getBoundingClientRect().top).toBe(before);
    drag.release();
    await expect.element(refusal).not.toBeInTheDocument();
  });

  it("sweeps what the engine says it can, whatever the check says of it", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [COUNT]);
    await using screen = await render(<Controls />);
    await openControls(screen);
    useInkViewerStore.getState().setEngineState(engineState(101, { liveParams: ["n"] }));
    await expect
      .poll(() => screen.container.querySelector('[data-ink-param="n"]'))
      .toHaveAttribute("data-ink-param-live", "sweep");
    grab(slider("N")).release();
    expect(arms()).toEqual([{ name: "n", lo: 0, hi: 6, value: 2, values: {} }]);
  });

  it("arms a grabbed sweep, asks nothing while it is held, and builds once on release", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [WALL]);
    await using screen = await render(<Controls />);
    await openControls(screen);
    expect(screen.container.querySelector('[data-ink-param="wall"]')).toHaveAttribute(
      "data-ink-param-live",
      "sweep",
    );
    const drag = grab(slider("Wall"));
    expect(arms()).toEqual([{ name: "wall", lo: 1.2, hi: 4, value: 2, values: {} }]);
    {
      using _timers = fakeTimers();
      for (const value of [2.5, 3, 3.25, 3.5]) drag.to(value);
      vi.advanceTimersByTime(3 * PARAM_REBUILD_DEBOUNCE_MS);
      expect(values()).toEqual([]);
      drag.release();
      expect(values()).toEqual([{ values: { wall: 3.5 }, units: { wall: "mm" }, settle: true }]);
    }

    // Let go where it was grabbed: the timeline goes back and nothing rebuilds.
    const again = grab(slider("Wall"));
    expect(arms()).toHaveLength(2);
    again.release();
    await vi.waitFor(() => expect(sent("/api/ink/params/sweep", "DELETE")).toHaveLength(1));
    expect(values()).toHaveLength(1);

    // Reset all clears every previewed value.
    await page.getByRole("button", { name: "Reset all" }).click();
    await vi.waitFor(() => expect(values().at(-1)).toEqual({ values: {}, settle: true }));
  });

  it("rebuilds a sweep the kernel refuses, from that grab on", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [WALL]);
    api.answers["/api/ink/params/sweep"] = [
      409,
      { error: "read at load", fallback: "rebuild", why: "read at load" },
    ];
    await using screen = await render(<Controls />);
    await openControls(screen);
    const drag = grab(slider("Wall"));
    drag.to(3);
    await vi.waitFor(() =>
      expect(values()).toEqual([{ values: { wall: 3 }, units: { wall: "mm" }, settle: false }]),
    );
    expect(screen.container.querySelector('[data-ink-param="wall"]')).toHaveAttribute(
      "data-ink-param-live",
      "rebuild",
    );
    drag.release();
    expect(values().at(-1)).toEqual({ values: { wall: 3 }, units: { wall: "mm" }, settle: true });
    grab(slider("Wall")).release();
    expect(arms()).toHaveLength(1);
  });

  it("homes and locks a joint while a dimension that poses it is held or previewed", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([ARM], [LIFT]);
    await using screen = await render(<Controls />);
    await openControls(screen);
    await expect.element(page.getByRole("heading", { name: "Dimensions" })).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "Joints" })).toBeVisible();
    const store = useInkViewerStore.getState;
    store().setJointValue("root/arm", 60);
    expect(store().jointValues).toEqual({ "root/arm": 60 });

    // The engine's sweep carries the arm's pose; an override on top would move it twice.
    const arm = slider("Arm");
    const drag = grab(slider("Lift"));
    expect(store().jointValues).toEqual({});
    await expect.poll(() => arm.closest("[inert]")).not.toBeNull();
    arm.focus();
    expect(document.activeElement).not.toBe(arm);
    store().setJointValue("root/arm", 10);
    expect(store().jointValues).toEqual({});
    drag.to(50);
    drag.release();
    await expect.poll(() => arm.closest("[inert]")).not.toBeNull();
    arm.focus();
    expect(document.activeElement).not.toBe(arm);

    await page.getByRole("button", { name: "Reset Lift" }).click();
    await expect.poll(() => arm.closest("[inert]")).toBeNull();
    arm.focus();
    expect(document.activeElement).toBe(arm);
    store().setJointValue("root/arm", 10);
    expect(store().jointValues).toEqual({ "root/arm": 10 });
  });

  it("picks a case at once and follows what the engine previews when nothing is on its way", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [MODE, WALL]);
    await using screen = await render(<Controls />);
    await openControls(screen);
    await page.getByRole("button", { name: "1", exact: true }).click();
    await vi.waitFor(() => expect(values()).toEqual([{ values: { mode: 1 }, settle: true }]));

    const store = useInkViewerStore.getState;
    const state = (extra: Record<string, unknown>): InkEngineStateSummary =>
      ({ instanceId: "e", bundleRevision: 9, revision: 9, ...extra }) as InkEngineStateSummary;
    // Another tab, or this page before a reload, previews a wall the sliders do not show yet.
    // Each report waits until this tab's own pick has been answered.
    await vi.waitFor(() => {
      store().setEngineState(state({ params: { wall: 3.5, mode: 1 } }));
      expect(store().paramValues).toEqual({ wall: 3.5, mode: 1 });
    });
    await expect
      .element(page.getByRole("slider", { name: "Wall" }))
      .toHaveAttribute("aria-valuetext", "3.500 mm");
    // The engine dropped the wall (renamed by an edit): its slider goes home.
    store().setEngineState(state({ params: { mode: 1 }, revision: 10 }));
    expect(store().paramValues).toEqual({ mode: 1 });
    expect(values()).toHaveLength(1);
  });

  it("orders every write in this tab and names the model it was made against", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [COUNT, WALL]);
    useInkViewerStore.getState().setEngineState(engineState(3));
    await using screen = await render(<Controls />);
    await openControls(screen);
    const store = useInkViewerStore.getState;
    using _timers = fakeTimers();
    // A key step still waiting rides with the grab that follows: one write, ordered after it.
    store().setParamValue("n", 3);
    const drag = grab(slider("Wall"));
    expect(arms()).toEqual([{ name: "wall", lo: 1.2, hi: 4, value: 2, values: { n: 3 } }]);
    expect(api.requests.at(-1)?.body?.expect).toEqual({
      instanceId: "e",
      file: "/m/a.ink",
      target: "root",
    });
    // Let go where it was grabbed: the cancel follows the grab in this tab's order.
    drag.release();
    vi.advanceTimersByTime(3 * PARAM_REBUILD_DEBOUNCE_MS);
    await vi.waitFor(() => expect(sent("/api/ink/params/sweep", "DELETE")).toHaveLength(1));
    expect(values()).toEqual([]);
    const [arm, cancel] = seqs();
    expect(cancel).toBeGreaterThan(arm!);
    // The next drag's writes come later still.
    grab(slider("Wall")).release();
    await vi.waitFor(() => expect(seqs()).toHaveLength(4));
    expect([...seqs()].sort((a, b) => a! - b!)).toEqual(seqs());
  });

  it("keeps pending steps on a rebuild and drops them when the requested target changes", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [COUNT]);
    const store = useInkViewerStore.getState;
    store().setEngineState(engineState(1, { sceneForFile: true }));
    await using screen = await render(<Controls />);
    await openControls(screen);
    using _timers = fakeTimers();

    // A save rebuilds the default target. The displayed controls still belong to this file.
    store().setParamValue("n", 3);
    store().setEngineState(
      engineState(2, { build: { state: "building" }, target: null, sceneForFile: true }),
    );
    vi.advanceTimersByTime(PARAM_REBUILD_DEBOUNCE_MS);
    expect(values()).toEqual([{ values: { n: 3 }, settle: true }]);

    // A switch can stall or fail before the next scene (and its controls) arrives.
    store().setEngineState(engineState(3, { sceneForFile: true }));
    store().setParamValue("n", 4);
    store().setEngineState(
      engineState(4, { build: { state: "building" }, target: "plate", sceneForFile: false }),
    );
    vi.advanceTimersByTime(PARAM_REBUILD_DEBOUNCE_MS);
    expect(values()).toHaveLength(1);
    expect(store().params).toEqual([]);
  });

  it("never sends a new scene's values, nor a write left waiting from the last one", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [WALL, COUNT]);
    await using screen = await render(<Controls />);
    await openControls(screen);
    const store = useInkViewerStore.getState;
    using _timers = fakeTimers();
    store().setParamValue("n", 4);
    vi.advanceTimersByTime(PARAM_REBUILD_DEBOUNCE_MS);
    expect(values()).toEqual([{ values: { n: 4 }, settle: true }]);
    // A key step waits, then another model opens: its sliders start at home, and nothing of
    // either reaches the engine, where it would change the new model's own `n`.
    store().setParamValue("n", 5);
    store().setJointsForScene("another model", [], [COUNT]);
    expect(store().paramValues).toEqual({});
    vi.advanceTimersByTime(10 * PARAM_REBUILD_DEBOUNCE_MS);
    expect(values()).toHaveLength(1);
  });

  it("shows a refusal reported before its answer, and the engine's values after a failed write", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [WALL]);
    const store = useInkViewerStore.getState;
    store().setEngineState(engineState(3));
    await using screen = await render(<Controls />);
    await openControls(screen);
    const answer = held(() => [200, engineState(100, { params: { wall: 3.5 }, showsFile: false })]);
    api.answers["/api/ink/params"] = answer.answer;
    store().commitParamValue("wall", 3.5);
    await vi.waitFor(() => expect(values()).toHaveLength(1));
    // The refusal and the file again arrive first; the write's own answer, older, comes after.
    const reason = "'wall' is (limits 1.2 3): a value of it lies in [1.2, 3], not 3.5";
    store().setEngineState(engineState(101, { droppedParams: [{ name: "wall", reason }] }));
    expect(store().paramValues).toEqual({ wall: 3.5 });
    answer.release();
    await vi.waitFor(() => expect(store().paramValues).toEqual({}));
    await expect.element(page.getByText(`Not applied: ${reason}`)).toBeVisible();
    await expect
      .element(page.getByRole("slider", { name: "Wall" }))
      .toHaveAttribute("aria-valuetext", "2.000 mm");

    // A write that never reaches the engine: the sliders go back to the engine's own values.
    api.answers["/api/ink/params"] = async () => {
      throw new TypeError("Failed to fetch");
    };
    store().commitParamValue("wall", 3);
    await vi.waitFor(() => expect(values()).toHaveLength(2));
    await vi.waitFor(() => expect(store().paramValues).toEqual({}));
    await expect
      .element(
        page.getByText("Could not reach the model engine. The sliders show the values it has."),
      )
      .toBeVisible();

    // A restarted engine counts from 1 again: its report is taken, not held below revision 101.
    store().setEngineState(engineState(1, { params: { wall: 2.5 } }, "restarted"));
    expect(store().paramValues).toEqual({ wall: 2.5 });
  });

  it("holds the routine where a grab paused it, sends that time with the arm, and keeps it paused", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [WALL]);
    const store = useInkViewerStore.getState;
    store().setMotionScene("routine", [0, 8], 4);
    store().setMotionPlaying(true);
    await using screen = await render(<Controls />);
    await openControls(screen);
    const drag = grab(slider("Wall"));
    expect(arms()).toEqual([{ name: "wall", lo: 1.2, hi: 4, value: 2, values: {}, heldT: 4 }]);
    expect(store().motion.playing).toBe(false);
    // Play waits while the slider owns the timeline.
    store().setMotionPlaying(true);
    expect(store().motion).toMatchObject({ playing: false, time: 4 });
    drag.release();
    store().setMotionPlaying(true);
    expect(store().motion.playing).toBe(true);
    store().setMotionPlaying(false);
    store().setMotionScene(null, null, undefined);
  });

  it("rebuilds a held slider once the engine drops its sweep, as a save does", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [WALL]);
    const store = useInkViewerStore.getState;
    store().setEngineState(engineState(5));
    const sweep = { name: "wall", lo: 1.2, hi: 4, t: 0 };
    api.answers["/api/ink/params/sweep"] = [200, { ...engineState(6, { sweep }), arm: "accepted" }];
    await using screen = await render(<Controls />);
    await openControls(screen);
    using _timers = fakeTimers();
    const drag = grab(slider("Wall"));
    drag.to(3);
    vi.advanceTimersByTime(3 * PARAM_REBUILD_DEBOUNCE_MS);
    // Asked for, then armed: the slider moves the sweep's clock alone.
    expect(values()).toEqual([]);
    // A save reloads the file and drops the sweep. Once the grab's answer is in, the next report
    // without it rebuilds the held value as any rebuild does.
    let revision = 7;
    await vi.waitFor(() => {
      store().setEngineState(engineState((revision += 1)));
      vi.advanceTimersByTime(PARAM_REBUILD_DEBOUNCE_MS);
      expect(values()).toEqual([{ values: { wall: 3 }, units: { wall: "mm" }, settle: false }]);
    });
    drag.to(3.5);
    vi.advanceTimersByTime(PARAM_REBUILD_DEBOUNCE_MS);
    expect(values()).toHaveLength(2);
    drag.release();
    expect(values().at(-1)).toEqual({ values: { wall: 3.5 }, units: { wall: "mm" }, settle: true });
  });

  it("keeps a drag with the pointer that began it, and drops it with its slider", async () => {
    using _fetch = engineFetch();
    using _scene = loadScene([], [WALL]);
    const store = useInkViewerStore.getState;
    await using screen = await render(<Controls />);
    await openControls(screen);
    const first = grab(slider("Wall"), 1);
    const gesture = store().paramDrag?.gesture;
    first.to(3);
    // A second finger lands on the slider and lifts: the first finger's drag goes on.
    const second = grab(slider("Wall"), 2);
    second.release();
    second.cancel();
    expect(store().paramDrag).toMatchObject({ name: "wall", gesture });
    expect(store().paramValues).toEqual({ wall: 3 });
    first.release();
    expect(store().paramDrag).toBeNull();
    expect(store().paramValues).toEqual({ wall: 3 });

    // The drawer closes mid-drag: the drag is cut short, and a late lift does nothing.
    const again = grab(slider("Wall"), 3);
    again.to(3.5);
    store().setControlsOpen(false);
    await expect.element(page.getByRole("slider", { name: "Wall" })).not.toBeInTheDocument();
    expect(store().paramDrag).toBeNull();
    expect(store().paramValues).toEqual({ wall: 3 });
    const commits = store().paramsCommitSeq;
    again.release();
    expect(store().paramsCommitSeq).toBe(commits);
  });
});
