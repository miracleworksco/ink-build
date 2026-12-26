import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import "../index.css";

import { toastManager } from "../components/ui/toast";
import { render } from "../../test/render";
import { InkSectionCutBar } from "./InkSectionCutBar";
import { useInkSectionCutStore } from "./inkSectionCut";
import { InkViewCube } from "./InkViewCube";
import type { ViewportHandle } from "./vendor/ink-viewport.js";
import type { InkStageRefs } from "./viewer/types";
import { useInkSectionCutController } from "./viewer/useInkSectionCutController";

/** Just enough viewport for the cube and the cut: a camera to read, a box and a slice plane. */
function fakeViewport(camera: { yaw: number; pitch: number; eye: number[] }) {
  const setSlicePlane = vi.fn();
  const viewport = {
    setSlicePlane,
    player: {
      getCameraState: () => ({ ...camera, center: [0, 0, 0], radius: 300, time: 0 }),
      // The real player marks itself dirty for every camera move.
      markDirty: () => {},
      state: {
        bundle: { manifest: { lo: [-20, 0, 10], hi: [340, 162, 62] } },
        sweptBounds: () => [
          [-30, -5, 0],
          [400, 200, 80],
        ],
      },
    },
  } as unknown as ViewportHandle;
  return { viewport, setSlicePlane };
}

function Stage({ refs, sceneKey }: { refs: InkStageRefs; sceneKey: string }) {
  useInkSectionCutController({ refs, sceneKey, sceneRevision: 1 });
  return <InkSectionCutBar />;
}

function stageRefs(viewport: ViewportHandle) {
  return {
    viewportRef: { current: viewport },
    flowLayerRef: { current: null },
    pushedOverlayKeyRef: { current: null },
  } as unknown as InkStageRefs;
}

describe("view cube", () => {
  it("copies the viewport PNG on click and downloads the same image from the menu", async () => {
    const { viewport } = fakeViewport({ yaw: 0, pitch: 0, eye: [1, 0, 0] });
    const image = new Blob(["pixels"], { type: "image/png" });
    const capture = vi.fn(async () => image);
    Object.assign(viewport.player, { captureCanvasPng: capture });
    using write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue(undefined);
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("snapshot");
    using download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    using url = vi.spyOn(URL, "createObjectURL");
    await using view = await render(
      <InkViewCube
        viewportRef={{ current: viewport }}
        onSetView={vi.fn()}
        onOrbit={vi.fn()}
        onResetView={vi.fn()}
      />,
    );
    await view.getByRole("button", { name: "Snapshot options" }).click();
    await page.getByRole("menuitem", { name: "Copy image" }).click();
    const png = await write.mock.calls[0]![0][0]!.getType("image/png");
    expect(await png.text()).toBe("pixels");
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Viewport image copied" }));
    await view.getByRole("button", { name: "Snapshot options" }).click();
    await page.getByRole("menuitem", { name: "Save PNG…" }).click();
    expect(url).toHaveBeenCalledWith(image);
    expect(download.mock.instances[0]).toMatchObject({ download: "viewport.png" });
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it("turns with the camera and flies to faces, corners and Home", async () => {
    await page.viewport(1000, 700);
    const camera = { yaw: -55, pitch: 30, eye: [170, -245, 150] };
    const { viewport } = fakeViewport(camera);
    const onSetView = vi.fn();
    const onResetView = vi.fn();
    await using view = await render(
      <InkViewCube
        viewportRef={{ current: viewport }}
        onSetView={onSetView}
        onOrbit={vi.fn()}
        onResetView={onResetView}
      />,
    );
    const body = document.querySelector<HTMLElement>("[data-ink-view-cube-body]")!;
    const faceBox = (name: string) =>
      document.querySelector(`[data-ink-view-cube-face="${name}"]`)!.getBoundingClientRect();
    await expect.poll(() => body.dataset.yaw).toBe("-55.000");
    // From the home view: Top above, Front left of Right, as in the model behind it.
    expect(faceBox("top").top).toBeLessThan(faceBox("front").top);
    expect(faceBox("front").left).toBeLessThan(faceBox("right").left);

    await view.getByRole("button", { name: "Top view" }).click();
    expect(onSetView).toHaveBeenLastCalledWith("top");
    await view.getByRole("button", { name: "Front view" }).click();
    expect(onSetView).toHaveBeenLastCalledWith("front");
    const corner = document.querySelector<HTMLElement>(
      '[data-ink-view-cube-face="front"] [data-view-key="1,-1,1"]',
    )!;
    await userEvent.hover(corner);
    // Its three facets light together.
    expect(document.querySelectorAll('[data-view-key="1,-1,1"][data-hovered]')).toHaveLength(3);
    corner.click();
    expect(onSetView).toHaveBeenLastCalledWith({ yaw: -45, pitch: 35.2644 });

    // An orbit to look straight down the front follows on the next frame, Front square on.
    camera.yaw = -90;
    camera.pitch = 0;
    viewport.player.markDirty("drag");
    await expect.poll(() => body.dataset.yaw).toBe("-90.000");
    const front = faceBox("front");
    expect(front.width).toBeGreaterThan(40);
    expect(Math.abs(front.width - front.height)).toBeLessThan(1);
    expect(
      getComputedStyle(document.querySelector('[data-ink-view-cube-face="top"]')!)
        .backfaceVisibility,
    ).toBe("hidden");
    // Faces turned away leave the tab order: only Front faces the viewer now.
    const focusable = [
      ...document.querySelectorAll<HTMLElement>('[data-ink-view-cube-hotspot="face"]'),
    ]
      .filter((button) => button.tabIndex === 0)
      .map((button) => button.getAttribute("aria-label"));
    expect(focusable).toEqual(["Front view"]);
    // A visible face can still lose every pointer target when its parent turns edge-on.
    for (const [x, kind] of [
      [front.width / 2, "face"],
      [front.width - 6, "edge"],
    ] as const) {
      const hit = document.elementFromPoint(front.left + x, front.top + front.height / 2);
      expect(hit?.getAttribute("data-ink-view-cube-hotspot")).toBe(kind);
      expect(
        hit?.closest("[data-ink-view-cube-face]")?.getAttribute("data-ink-view-cube-face"),
      ).toBe("front");
    }
    expect(
      document.querySelectorAll('[data-ink-view-cube-hotspot="face"][aria-hidden="true"]'),
    ).toHaveLength(5);

    // Home waits beside the cube, dimmed until the pointer is near.
    const home = view.getByRole("button", { name: "Home view" });
    await expect.poll(() => getComputedStyle(home.element()).opacity).toBe("1");
    await home.click();
    expect(onResetView).toHaveBeenCalledOnce();
  });
  it("keeps the shared edge and corner clickable across the rounded faces", async () => {
    const { viewport } = fakeViewport({ yaw: -55, pitch: 30, eye: [170, -245, 150] });
    await using _view = await render(
      <InkViewCube
        viewportRef={{ current: viewport }}
        onSetView={vi.fn()}
        onOrbit={vi.fn()}
        onResetView={vi.fn()}
      />,
    );
    const body = document.querySelector<HTMLElement>("[data-ink-view-cube-body]")!;
    await expect.poll(() => body.dataset.yaw).toBe("-55.000");
    // A scan between the centers of adjacent facets must never hit their
    // borders, the unrotated parent box or a different target.
    for (const key of ["1,-1,0", "1,-1,1"]) {
      const centers = ["front", "right", ...(key.endsWith("1") ? ["top"] : [])].map((face) => {
        const rect = body
          .querySelector(`[data-ink-view-cube-face="${face}"] [data-view-key="${key}"]`)!
          .getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      const segments = centers.length === 2 ? 1 : centers.length;
      for (let index = 0; index < segments; index++) {
        const a = centers[index]!;
        const b = centers[(index + 1) % centers.length]!;
        for (let i = 0; i <= 16; i++) {
          const hit = document.elementFromPoint(
            a.x + ((b.x - a.x) * i) / 16,
            a.y + ((b.y - a.y) * i) / 16,
          );
          expect(hit?.getAttribute("data-view-key")).toBe(key);
        }
      }
    }
  });

  it("runs no frame loop at rest, and wakes for a camera move or a layout change", async () => {
    await page.viewport(1000, 700);
    // Frames run only when the test runs them, so "at rest" is a frame queue left empty.
    const queue = new Map<number, FrameRequestCallback>();
    let nextFrame = 1;
    using _request = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      queue.set(nextFrame, callback);
      return nextFrame++;
    });
    using _cancel = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation((id) => void queue.delete(id));
    /** Runs frames until none is asked for; how many rounds that took. */
    const runFrames = () => {
      let rounds = 0;
      while (queue.size > 0 && rounds < 100) {
        rounds += 1;
        const due = [...queue.values()];
        queue.clear();
        for (const callback of due) callback(rounds * 16);
      }
      return rounds;
    };
    const camera = { yaw: -55, pitch: 30, eye: [170, -245, 150] };
    const { viewport } = fakeViewport(camera);
    const readCamera = vi.spyOn(viewport.player, "getCameraState");
    await using _view = await render(
      <>
        <div data-ink-stage-top-lane="" style={{ position: "fixed", top: 64, left: 0, right: 0 }}>
          <div data-lane-item="" style={{ height: 36 }} />
        </div>
        <InkViewCube
          viewportRef={{ current: viewport }}
          onSetView={vi.fn()}
          onOrbit={vi.fn()}
          onResetView={vi.fn()}
        />
      </>,
    );
    const root = document.querySelector<HTMLElement>("[data-ink-view-cube]")!;
    const body = document.querySelector<HTMLElement>("[data-ink-view-cube-body]")!;

    // It places and turns itself, then stops asking for frames.
    expect(runFrames()).toBeLessThan(20);
    expect(body.dataset.yaw).toBe("-55.000");
    expect(queue.size).toBe(0);
    const reads = readCamera.mock.calls.length;

    // A camera move marks the player dirty: it wakes, follows, and rests again.
    camera.yaw = 10;
    viewport.player.markDirty(true);
    expect(queue.size).toBe(1);
    expect(runFrames()).toBeLessThan(20);
    expect(body.dataset.yaw).toBe("10.000");
    expect(queue.size).toBe(0);
    expect(readCamera.mock.calls.length).toBeGreaterThan(reads);

    // A tool bar closing resizes the top lane: the cube moves up into the stage's own corner.
    expect(root.getBoundingClientRect().top).toBe(64 + 36 + 12);
    document.querySelector<HTMLElement>("[data-lane-item]")!.style.display = "none";
    await vi.waitFor(() => expect(queue.size).toBeGreaterThan(0));
    expect(runFrames()).toBeLessThan(20);
    expect(root.getBoundingClientRect().top).toBe(60);
    expect(Math.round(1000 - root.getBoundingClientRect().right)).toBe(16);
    expect(queue.size).toBe(0);
  });

  it("keeps the top-right corner under a details popover, and clears the top lane", async () => {
    await page.viewport(1000, 700);
    const { viewport } = fakeViewport({ yaw: -55, pitch: 30, eye: [170, -245, 150] });
    await using _view = await render(
      <>
        <div
          data-ink-stage-top-lane=""
          style={{ position: "fixed", top: 64, left: 0, right: 0, display: "flex" }}
        >
          <div data-lane-item="" style={{ display: "none", width: 980, height: 36 }} />
        </div>
        <div
          data-workspace-area="details"
          style={{ position: "fixed", top: 64, right: 12, width: 300, height: 400 }}
        />
        <InkViewCube
          viewportRef={{ current: viewport }}
          onSetView={vi.fn()}
          onOrbit={vi.fn()}
          onResetView={vi.fn()}
        />
      </>,
    );
    const root = document.querySelector<HTMLElement>("[data-ink-view-cube]")!;
    const card = document.querySelector<HTMLElement>('[data-workspace-area="details"]')!;
    const box = () => root.getBoundingClientRect();
    const corner = () => [Math.round(1000 - box().right), Math.round(box().top)];
    await expect.poll(corner).toEqual([16, 60]);
    expect(root.style.bottom).toBe("");
    expect(box().width).toBe(96);
    expect(box().bottom).toBeLessThan(700 / 2);

    // Controls in the top lane that reach across the corner push it down rather than overlap.
    const lane = document.querySelector<HTMLElement>("[data-lane-item]")!;
    lane.style.display = "block";
    await expect.poll(corner).toEqual([16, 64 + 36 + 12]);

    // Closing the popover then moves nothing.
    card.style.display = "none";
    await expect.poll(corner).toEqual([16, 64 + 36 + 12]);

    // The cube itself clears this row, but the camera tools below it would collide.
    const item = document.querySelector<HTMLElement>("[data-lane-item]")!;
    item.style.marginTop = "110px";
    await expect.poll(() => box().top).toBe(item.getBoundingClientRect().bottom + 12);

    // Home and the snapshot menu share one row centred under the cube.
    const home = document
      .querySelector<HTMLElement>("[data-ink-view-cube-home]")!
      .getBoundingClientRect();
    const camera = document
      .querySelector<HTMLElement>("[data-ink-camera-tools]")!
      .getBoundingClientRect();
    expect(home.top).toBe(box().bottom);
    expect(camera.top).toBe(home.top);
    expect(home.right).toBe(box().left + box().width / 2);
    expect(camera.left).toBe(home.right);
  });
});

describe("dragging the view cube", () => {
  /** The cube over a full-window stage, worked with the real mouse. */
  async function openCube() {
    await page.viewport(1000, 700);
    const { viewport } = fakeViewport({ yaw: -55, pitch: 30, eye: [170, -245, 150] });
    const viewportRef = { current: viewport };
    const orbit = vi.fn();
    const endDrag = vi.fn();
    Object.assign(viewport.player, { orbit, endDrag });
    const onSetView = vi.fn();
    const onOrbit = vi.fn();
    const onResetView = vi.fn();
    const view = await render(
      <>
        <div data-testid="stage" style={{ position: "fixed", inset: 0 }} />
        <InkViewCube
          viewportRef={viewportRef}
          onSetView={onSetView}
          onOrbit={onOrbit}
          onResetView={onResetView}
        />
      </>,
    );
    const body = document.querySelector<HTMLElement>("[data-ink-view-cube-body]")!;
    await expect.poll(() => body.dataset.yaw).toBe("-55.000");
    const front = view.getByRole("button", { name: "Front view" });
    const box = front.element().getBoundingClientRect();
    const at = {
      x: Math.round(box.left + box.width / 2),
      y: Math.round(box.top + box.height / 2),
    };
    /** Moves the mouse to `(dx, dy)` from its start on Front. */
    const move = (dx: number, dy: number) =>
      view.getByTestId("stage").hover({ position: { x: at.x + dx, y: at.y + dy }, force: true });
    const drags = () => document.querySelectorAll("[data-ink-view-cube] [data-dragging]").length;
    /** Another pointer's event over Front, as a second hand on the screen makes it. */
    const touch = (type: string, x: number) =>
      front.element().dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          isPrimary: true,
          pointerType: "touch",
          pointerId: 77,
          button: type === "pointermove" ? -1 : 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX: x,
          clientY: at.y,
        }),
      );
    return {
      view,
      viewportRef,
      touch,
      onSetView,
      onOrbit,
      onResetView,
      orbit,
      endDrag,
      front,
      move,
      drags,
      [Symbol.asyncDispose]: async () => {
        await commands.pointerUp();
        await view[Symbol.asyncDispose]();
      },
    };
  }

  it("orbits by the pointer's whole travel, off the cube too, and its release picks no view", async () => {
    await using cube = await openCube();
    await cube.move(0, 0);
    expect(document.querySelectorAll("[data-hovered]").length).toBeGreaterThan(0);
    await commands.pointerDown();
    await cube.move(6, 2);
    await expect.poll(cube.drags).toBe(1);
    expect(document.querySelectorAll("[data-hovered]")).toHaveLength(0);
    expect(getComputedStyle(cube.front.element()).cursor).toBe("grabbing");
    await cube.move(-150, 90);
    await cube.move(3, 1);
    expect(cube.orbit.mock.calls).toEqual([
      [6, 2],
      [-156, 88],
      [153, -89],
    ]);
    expect(cube.onOrbit).toHaveBeenCalledTimes(3);
    expect(cube.endDrag).not.toHaveBeenCalled();
    // Let go over the face it began on, where the browser still sends a click.
    await commands.pointerUp();
    await expect.poll(cube.drags).toBe(0);
    expect(cube.endDrag).toHaveBeenCalledOnce();
    expect(cube.onSetView).not.toHaveBeenCalled();

    // The drag spent, moving turns nothing, and the keyboard and the next click pick as ever.
    await cube.move(20, 20);
    expect(cube.orbit).toHaveBeenCalledTimes(3);
    (cube.front.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(cube.onSetView.mock.calls).toEqual([["front"]]);
    await cube.front.click();
    expect(cube.onSetView).toHaveBeenCalledTimes(2);
  });

  it("orbits when its first move already left the cube, and is over once let go out there", async () => {
    await using cube = await openCube();
    await cube.move(0, 0);
    await commands.pointerDown();
    await cube.move(-100, 75);
    expect(cube.orbit.mock.calls).toEqual([[-100, 75]]);
    await commands.pointerUp();
    expect(cube.endDrag).toHaveBeenCalledOnce();
    // Back over the cube with nothing held.
    await cube.move(0, 0);
    await cube.move(8, 8);
    expect(cube.orbit).toHaveBeenCalledOnce();
    await expect.poll(cube.drags).toBe(0);
    expect(cube.onSetView).not.toHaveBeenCalled();
  });

  it("picks nothing when a fast drag comes straight back to the face it began on", async () => {
    await using cube = await openCube();
    await cube.move(0, 0);
    await commands.pointerDown();
    await cube.move(-100, 75);
    await cube.move(0, 0);
    await commands.pointerUp();
    expect(cube.orbit.mock.calls).toEqual([
      [-100, 75],
      [100, -75],
    ]);
    expect(cube.onSetView).not.toHaveBeenCalled();
  });

  it("keeps a drag with the pointer that began it", async () => {
    await using cube = await openCube();
    await cube.move(0, 0);
    await commands.pointerDown();
    await cube.move(10, 0);
    cube.touch("pointerdown", 900);
    cube.touch("pointermove", 960);
    cube.touch("pointerup", 960);
    expect(cube.endDrag).not.toHaveBeenCalled();
    await cube.move(30, 0);
    expect(cube.orbit.mock.calls).toEqual([
      [10, 0],
      [20, 0],
    ]);
    await commands.pointerUp();
    expect(cube.endDrag).toHaveBeenCalledOnce();
    expect(cube.onSetView).not.toHaveBeenCalled();
  });

  it("lets go of the player it grabbed when another takes its place, and never turns the new one", async () => {
    await using cube = await openCube();
    await cube.move(0, 0);
    await commands.pointerDown();
    await cube.move(10, 0);
    const next = { orbit: vi.fn(), endDrag: vi.fn() };
    const { viewport } = fakeViewport({ yaw: -55, pitch: 30, eye: [170, -245, 150] });
    Object.assign(viewport.player, next);
    cube.viewportRef.current = viewport;
    await cube.move(30, 0);
    expect(cube.endDrag).toHaveBeenCalledOnce();
    await expect.poll(cube.drags).toBe(0);
    await cube.move(0, 0);
    await commands.pointerUp();
    expect(cube.orbit).toHaveBeenCalledOnce();
    expect(cube.endDrag).toHaveBeenCalledOnce();
    expect(next.orbit).not.toHaveBeenCalled();
    expect(next.endDrag).not.toHaveBeenCalled();
    expect(cube.onSetView).not.toHaveBeenCalled();
  });

  it("lets go of the player when the cube leaves the stage mid-drag", async () => {
    await using cube = await openCube();
    await cube.move(0, 0);
    await commands.pointerDown();
    await cube.move(10, 0);
    await cube.view.rerender(<div data-testid="stage" style={{ position: "fixed", inset: 0 }} />);
    expect(cube.endDrag).toHaveBeenCalledOnce();
    await cube.move(40, 0);
    await commands.pointerUp();
    expect(cube.orbit).toHaveBeenCalledOnce();
    expect(cube.endDrag).toHaveBeenCalledOnce();
  });

  it("still picks a view when a click jitters, and never orbits from Home or a missed release", async () => {
    await using cube = await openCube();
    await cube.move(0, 0);
    await commands.pointerDown();
    await cube.move(2, 2);
    await commands.pointerUp();
    expect(cube.onSetView.mock.calls).toEqual([["front"]]);
    expect(cube.orbit).not.toHaveBeenCalled();
    expect(cube.endDrag).not.toHaveBeenCalled();

    // A right-button drag is not the cube's.
    await commands.pointerDown("right");
    await cube.move(12, 12);
    await commands.pointerUp("right");
    // A press whose release a context menu swallowed does not orbit on the pointer's return.
    const target = cube.front.element();
    const send = (type: string, buttons: number, x: number) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          isPrimary: true,
          pointerId: 1,
          button: type === "pointerdown" ? 0 : -1,
          buttons,
          clientX: x,
          clientY: 100,
        }),
      );
    send("pointerdown", 1, 900);
    send("pointermove", 0, 930);
    send("pointermove", 1, 960);
    expect(cube.orbit).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Home view" }).hover();
    await commands.pointerDown();
    await cube.move(0, 0);
    await commands.pointerUp();
    expect(cube.orbit).not.toHaveBeenCalled();
  });

  it.each(["pointercancel", "lostpointercapture"])("ends the drag on %s", async (ending) => {
    await using cube = await openCube();
    await cube.move(0, 0);
    await commands.pointerDown();
    await cube.move(10, 0);
    await expect.poll(cube.drags).toBe(1);
    const dragged = document.querySelector("[data-ink-view-cube] [data-dragging]")!;
    const end = (target: Element, pointerId: number) =>
      target.dispatchEvent(new PointerEvent(ending, { bubbles: true, pointerId }));
    // Another finger's end is not this drag's.
    end(dragged, 99);
    expect(cube.endDrag).not.toHaveBeenCalled();
    end(dragged, 1);
    expect(cube.endDrag).toHaveBeenCalledOnce();
    await expect.poll(cube.drags).toBe(0);
    await cube.move(40, 0);
    await commands.pointerUp();
    expect(cube.orbit.mock.calls).toEqual([[10, 0]]);
    expect(cube.endDrag).toHaveBeenCalledOnce();
    expect(cube.onSetView).not.toHaveBeenCalled();
  });
});

describe("section cut", () => {
  it("cuts on the mid-plane, slides, flips, and clears on close or a model switch", async () => {
    await page.viewport(1000, 700);
    // The camera at −Y and +X of the model, as in the home view.
    const { viewport, setSlicePlane } = fakeViewport({ yaw: -55, pitch: 30, eye: [1, -1, 1] });
    const refs = stageRefs(viewport);
    await using view = await render(<Stage refs={refs} sceneKey="a" />);
    using _closed = {
      [Symbol.dispose]: () => {
        useInkSectionCutStore.getState().close();
        useInkSectionCutStore.getState().setAxis(1);
      },
    };
    expect(document.querySelector("[data-ink-section-cut-bar]")).toBeNull();

    useInkSectionCutStore.getState().toggle();
    await expect.element(view.getByRole("toolbar", { name: "Section cut" })).toBeVisible();
    expect(setSlicePlane).toHaveBeenLastCalledWith({ origin: [0, 81, 0], normal: [0, 1, 0] });
    await expect.element(view.getByText("81.0 mm")).toBeVisible();

    const slider = view.getByRole("slider", { name: "Section position along Y" });
    await slider.click();
    await userEvent.keyboard("{End}");
    expect(setSlicePlane).toHaveBeenLastCalledWith({ origin: [0, 162, 0], normal: [0, 1, 0] });
    await expect.element(view.getByText("162.0 mm")).toBeVisible();

    await view.getByRole("button", { name: "Flip", exact: true }).click();
    expect(setSlicePlane).toHaveBeenLastCalledWith({ origin: [0, 162, 0], normal: [0, -1, 0] });

    await view.getByRole("button", { name: "Reset section cut" }).click();
    expect(setSlicePlane).toHaveBeenLastCalledWith({ origin: [0, 81, 0], normal: [0, 1, 0] });
    await expect.element(slider).toHaveAttribute("aria-valuetext", "81 mm");
    slider.element().focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(slider).toHaveAttribute("aria-valuetext", "81.4 mm");

    // Z re-centres on the box, keeping the half below a camera that looks down.
    await view.getByRole("button", { name: "Cut across Z" }).click();
    expect(setSlicePlane).toHaveBeenLastCalledWith({ origin: [0, 0, 36], normal: [0, 0, -1] });

    await view.getByRole("button", { name: "Close section cut" }).click();
    expect(setSlicePlane).toHaveBeenLastCalledWith(null);
    expect(document.querySelector("[data-ink-section-cut-bar]")).toBeNull();

    // A cut left open closes when another model takes the stage.
    useInkSectionCutStore.getState().toggle();
    await expect.element(view.getByRole("toolbar", { name: "Section cut" })).toBeVisible();
    await view.rerender(<Stage refs={refs} sceneKey="b" />);
    expect(useInkSectionCutStore.getState().active).toBe(false);
    expect(setSlicePlane).toHaveBeenLastCalledWith(null);
  });
});
