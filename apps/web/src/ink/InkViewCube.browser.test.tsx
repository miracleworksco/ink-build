import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../index.css";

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
      state: {
        sweptBounds: () => [
          [-20, 0, 10],
          [340, 162, 62],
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
    flowVisualActiveRef: { current: false },
    pushedOverlayKeyRef: { current: null },
  } as unknown as InkStageRefs;
}

describe("view cube", () => {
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

    // Hovering the cube shows Home beside it.
    const home = view.getByRole("button", { name: "Home view" });
    await expect.poll(() => getComputedStyle(home.element()).opacity).toBe("1");
    await home.click();
    expect(onResetView).toHaveBeenCalledOnce();
  });
  it("sits in the top-right corner, left of the details card and clear of the top lane", async () => {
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
          onResetView={vi.fn()}
        />
      </>,
    );
    const root = document.querySelector<HTMLElement>("[data-ink-view-cube]")!;
    const card = document.querySelector<HTMLElement>('[data-workspace-area="details"]')!;
    const box = () => root.getBoundingClientRect();
    // Level with the card's top, with breathing room to its left, and never floating mid-stage.
    await expect.poll(() => Math.round(box().top)).toBe(64);
    expect(Math.round(card.getBoundingClientRect().left - box().right)).toBe(18);
    expect(root.style.bottom).toBe("");
    expect(box().width).toBe(80);
    expect(box().bottom).toBeLessThan(700 / 2);

    // With the card closed it moves into the stage's own corner.
    card.style.display = "none";
    await expect.poll(() => Math.round(1000 - box().right)).toBe(16);
    expect(Math.round(box().top)).toBe(60);

    // Controls in the top lane that reach across the corner push it down rather than overlap.
    const lane = document.querySelector<HTMLElement>("[data-lane-item]")!;
    lane.style.display = "block";
    await expect.poll(() => Math.round(box().top)).toBe(64 + 36 + 12);

    // Home tucks onto the cube's top-left corner.
    const home = document
      .querySelector<HTMLElement>("[data-ink-view-cube-home]")!
      .getBoundingClientRect();
    expect(home.left).toBeLessThan(box().left + 4);
    expect(home.top).toBeLessThan(box().top + 4);
    expect(home.right).toBeGreaterThan(box().left);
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
    await expect.element(view.getByText("0.0 mm")).toBeVisible();

    const slider = view.getByRole("slider", { name: "Section position along Y" });
    await slider.click();
    await userEvent.keyboard("{End}");
    expect(setSlicePlane).toHaveBeenLastCalledWith({ origin: [0, 162, 0], normal: [0, 1, 0] });
    await expect.element(view.getByText("+81.0 mm")).toBeVisible();

    await view.getByRole("button", { name: "Flip section" }).click();
    expect(setSlicePlane).toHaveBeenLastCalledWith({ origin: [0, 162, 0], normal: [0, -1, 0] });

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
