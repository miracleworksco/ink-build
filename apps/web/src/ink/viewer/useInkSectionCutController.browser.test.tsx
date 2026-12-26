import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../../test/render";
import { InkSectionCutBar } from "../InkSectionCutBar";
import { useInkSectionCutStore } from "../inkSectionCut";
import type { PartOverride, ViewportHandle } from "../vendor/ink-viewport.js";
import { subscribePartLayers, syncPartOverrides } from "./overlayController";
import { runViewportSnapshot } from "./stageFrame";
import { makeTestStage } from "./stageTestHelpers";
import type { InkStageRefs } from "./types";
import { useInkExplodeController } from "./useInkExplodeController";
import { useInkSectionCutController } from "./useInkSectionCutController";
import { hideParts } from "./viewerModes";
import { useInkViewerStore } from "./viewerStore";

type Box = [[number, number, number], [number, number, number]];
const PATHS = ["root/Base", "root/Arm"];
/** The base stands on the floor and the arm on the base: 0 to 40 mm tall together. */
const BODIES: Box[] = [
  [
    [-10, -10, 0],
    [10, 10, 10],
  ],
  [
    [-2, -2, 10],
    [2, 2, 40],
  ],
];
const cut = useInkSectionCutStore.getState;

/** Two parts, and, as in the real viewport, a drawn box that is worked out with the next frame. */
function setup() {
  const viewer = useInkViewerStore.getState();
  let overrides = new Map<number | string, PartOverride>();
  let drawn: Box | null = null;
  const draw = () => {
    const boxes = BODIES.flatMap(([lo, hi], index) => {
      const part = overrides.get(index);
      if (part?.hidden) return [];
      // Every move here is a shift, so a transform's last column is all of it.
      const by = [0, 1, 2].map(
        (axis) => (part?.offset?.[axis] ?? 0) + (part?.transform?.[axis * 4 + 3] ?? 0),
      );
      return [[lo.map((v, axis) => v + by[axis]!), hi.map((v, axis) => v + by[axis]!)] as Box];
    });
    const reach = (side: 0 | 1, pick: (...values: number[]) => number) =>
      [0, 1, 2].map((axis) => pick(...boxes.map((box) => box[side][axis]!))) as Box[0];
    drawn = boxes.length > 0 ? [reach(0, Math.min), reach(1, Math.max)] : null;
  };
  draw();
  const visibleBounds = vi.fn(() => drawn && structuredClone(drawn));
  const setSlicePlane = vi.fn();
  const place = (next: typeof overrides) => {
    overrides = next;
    // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- the fake viewport's own next frame, which no assertion waits on
    requestAnimationFrame(draw);
  };
  const viewport = {
    bundleRevision: 1,
    player: {
      getCameraState: () => ({ eye: [0, -200, 50], center: [0, 0, 20], yaw: 0, pitch: 0 }),
      getInstancePaths: () => PATHS,
      getSelectedInstances: () => [],
      matchParts: (query: string) => PATHS.flatMap((path, i) => (path === query ? [i] : [])),
      state: {
        baseXf: new Float32Array(PATHS.flatMap(() => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])),
        bundle: {
          manifest: {
            lo: [-10, -10, 0],
            hi: [10, 10, 40],
            instances: PATHS.map((path, body) => ({ path, body })),
            bodies: BODIES.map(([bounds_lo, bounds_hi]) => ({
              bounds_lo,
              bounds_hi,
              empty: false,
            })),
          },
        },
        visibleBounds,
      },
    },
    selectInstances: () => undefined,
    selectPart: () => [],
    setPartOverrides: place,
    clearPartOverrides: () => place(new Map()),
    setSlicePlane,
  };
  const { refs, actions } = makeTestStage(viewport, "test:1");
  useInkViewerStore.setState({ open: true, sceneVisible: true, actions });
  useInkSectionCutStore.setState({ axis: 2 });
  return {
    refs,
    viewport: viewport as unknown as ViewportHandle,
    visibleBounds,
    setSlicePlane,
    place,
    hide: (...parts: number[]) =>
      act(() =>
        hideParts(
          viewport.player as unknown as ViewportHandle["player"],
          parts.map((instance) => ({ part: PATHS[instance]!, instance, point: null })),
        ),
      ),
    [Symbol.dispose]() {
      cut().close();
      useInkSectionCutStore.setState({ axis: 1 });
      useInkViewerStore.setState(viewer, true);
    },
  };
}

function Stage({ refs }: { refs: InkStageRefs }) {
  useLayoutEffect(() => subscribePartLayers(refs), [refs]);
  useInkSectionCutController({ refs, sceneKey: "scene", sceneRevision: 1 });
  useInkExplodeController({ refs, sceneKey: "scene", sceneRevision: 1 });
  return <InkSectionCutBar />;
}

const slider = () => page.getByRole("slider", { name: "Section position along Z" });
const reset = () => page.getByRole("button", { name: "Reset section cut" });
const range = () => {
  const input = slider().element() as HTMLInputElement;
  return [Number(input.min), Number(input.max)];
};
const zPlane = (z: number) => expect.objectContaining({ origin: [0, 0, z] });

it("waits for a part to show when a cut opens on a model with every part hidden", async () => {
  using stage = setup();
  await using _view = await render(<Stage refs={stage.refs} />);
  await stage.hide(0, 1);
  await vi.waitFor(() => expect(stage.visibleBounds()).toBeNull());
  await act(() => cut().toggle());
  await expect.element(slider()).toBeDisabled();
  await expect.element(reset()).toBeDisabled();

  // Only the arm comes back, so the cut spans the arm and crosses its middle.
  await act(() => useInkViewerStore.getState().reveal([1]));
  await expect.element(slider()).toBeEnabled();
  await expect.element(reset()).toBeEnabled();
  expect(range()).toEqual([10, 40]);
  expect(stage.setSlicePlane).toHaveBeenLastCalledWith(zPlane(25));
});

it("spans what is shown through hide, explode and pose, and keeps the plane where it was put", async () => {
  using stage = setup();
  await using _view = await render(<Stage refs={stage.refs} />);
  await act(() => cut().toggle());
  expect(range()).toEqual([0, 40]);
  await act(() => cut().setPosition(30));
  await act(() => cut().flip());
  const { flipped } = cut();

  // With the arm hidden the plane is past the base, and with both there is nothing to fit.
  // Showing them again puts it back.
  await stage.hide(1);
  await expect.poll(range).toEqual([0, 10]);
  expect(cut().position).toBe(10);
  await stage.hide(0);
  await vi.waitFor(() => expect(stage.visibleBounds()).toBeNull());
  await act(() => useInkViewerStore.getState().reveal([0, 1]));
  await expect.poll(range).toEqual([0, 40]);
  expect(cut()).toMatchObject({ position: 30, flipped });
  expect(stage.setSlicePlane).toHaveBeenLastCalledWith(zPlane(30));

  // Exploded, the slider reaches the parts where they are drawn, once they get there.
  await act(() => useInkViewerStore.getState().setExplode(1));
  await expect.poll(() => range()[1]).toBeGreaterThan(41);
  await vi.waitFor(() => {
    const [lo, hi] = stage.visibleBounds()!;
    expect(range()).toEqual([lo[2], hi[2]]);
  });
  expect(cut().position).toBe(30);
  await act(() => useInkViewerStore.getState().closeExplode());
  await expect.poll(range).toEqual([0, 40]);

  // A joint lifts the arm by 50 mm.
  await act(() => {
    stage.refs.jointOverridesRef.current = new Map([
      [PATHS[1]!, { transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 50] }],
    ]);
    stage.place(new Map([[1, stage.refs.jointOverridesRef.current.get(PATHS[1]!)!]]));
  });
  await expect.poll(range).toEqual([0, 90]);
  expect(cut().position).toBe(30);
});

it("gives a cut put back by Undo its range and its Reset", async () => {
  using stage = setup();
  await using _view = await render(<Stage refs={stage.refs} />);
  await act(() =>
    useInkSectionCutStore.setState({ active: true, axis: 2, position: 15, flipped: true }),
  );
  await expect.element(slider()).toBeEnabled();
  expect(range()).toEqual([0, 40]);
  expect(cut().position).toBe(15);
  await reset().click();
  expect(cut().position).toBe(20);
});

it("does nothing at rest or once closed, and ignores what a capture hides", async () => {
  using stage = setup();
  await using _view = await render(<Stage refs={stage.refs} />);
  using _timers = fakeTimers();
  await act(() => cut().toggle());
  await act(() => cut().setPosition(30));
  stage.setSlicePlane.mockClear();
  const changed = vi.fn();
  const stop = useInkSectionCutStore.subscribe(changed);
  await act(() => vi.advanceTimersByTime(2000));
  expect(changed).not.toHaveBeenCalled();
  expect(stage.setSlicePlane).not.toHaveBeenCalled();

  const capture = Promise.withResolvers<void>();
  const done = runViewportSnapshot(stage.viewport, () => capture.promise);
  stage.place(new Map([[1, { hidden: true }]]));
  await act(() => vi.advanceTimersByTime(2000));
  expect(stage.visibleBounds()?.[1][2]).toBe(10);
  expect(changed).not.toHaveBeenCalled();
  syncPartOverrides(stage.refs);
  capture.resolve();
  await done;
  await act(() => vi.advanceTimersByTime(2000));
  expect(changed).not.toHaveBeenCalled();
  stop();

  await act(() => cut().close());
  stage.visibleBounds.mockClear();
  await act(() => vi.advanceTimersByTime(2000));
  expect(stage.visibleBounds).not.toHaveBeenCalled();
});
