import type { CSSProperties, ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { textContrast } from "../../../test/contrast";
import { fakeTimers, render } from "../../../test/render";
import { InkMarkupControls } from "../InkMarkupOverlay";
import { InkModelLoadingBar } from "../InkModelLoadingBar";
import { InkStageTopLane } from "../InkViewerOverlay";
import type { FitInsets, ViewportHandle } from "../vendor/ink-viewport.js";
import { InkChatShadeToggle } from "./InkStageChrome";
import { pointAtPart } from "./partPointer";
import { InkStageRecoveryBanner } from "./InkStageRecoveryBanner";
import {
  adoptInkStageFraming,
  currentStageFrame,
  InkStageFrameProbe,
  runViewportSnapshot,
  forgetSnapshotCamera,
  ownCamera,
  useInkStageFraming,
} from "./stageFrame";
import { useInkViewerStore } from "./viewerStore";

const TOPBAR_PX = 48;
const SHADE_TOGGLE_BOTTOM_PX = 120;

function fakeViewport() {
  let storedInsets: FitInsets = {};
  const setFitInsets = vi.fn((insets: FitInsets) => {
    storedInsets = { ...insets };
  });
  const focusPart = vi.fn((_query: string, _animate?: boolean) => true);
  return {
    setFitInsets,
    focusPart,
    getStoredInsets: () => storedInsets,
    handle: { setFitInsets, focusPart } as unknown as ViewportHandle,
  };
}

interface Layout {
  readonly sidebar: number;
  readonly rightPanel: number;
  /** Space the floating details card takes from the chat lane's end. */
  readonly laneEnd?: number;
  /** Optional override for top bar height to test pure vertical translation. */
  readonly topBarPx?: number;
  /** Collapses the chat column to 0px like a maximized right panel. */
  readonly rightPanelMaximized?: boolean;
  readonly probe?: boolean;
  /** Mounts a second probe in the same document to test unmount handoff. */
  readonly extraProbe?: boolean;
}

/** The app's stage geometry: left sidebar gap, chat column (top bar, canvas), right panel. */
function Stage({
  layout,
  viewportRef,
  children,
}: {
  readonly layout: Layout;
  readonly viewportRef: { current: ViewportHandle | null };
  readonly children?: ReactNode;
}) {
  const boundsRef = useInkStageFraming(viewportRef);
  const topBarPx = layout.topBarPx ?? TOPBAR_PX;
  return (
    <div style={{ "--workspace-topbar-height": `${topBarPx}px` } as CSSProperties}>
      <div ref={boundsRef} className="contents">
        <div className="fixed inset-0 flex">
          <div className="shrink-0" style={{ width: layout.sidebar }} />
          <div
            className={
              layout.rightPanelMaximized
                ? "relative flex w-0 flex-none min-h-0 flex-col overflow-hidden"
                : "relative flex min-w-0 flex-1 flex-col"
            }
          >
            <div className="shrink-0" style={{ height: topBarPx }} />
            <div
              data-testid="chat-canvas"
              className="relative min-h-0 flex-1"
              style={{ "--chat-lane-inset-end": `${layout.laneEnd ?? 0}px` } as CSSProperties}
            >
              {layout.probe === false ? null : (
                <InkStageFrameProbe bottomOffsetPx={SHADE_TOGGLE_BOTTOM_PX} />
              )}
              {layout.extraProbe ? (
                <InkStageFrameProbe bottomOffsetPx={SHADE_TOGGLE_BOTTOM_PX} />
              ) : null}
              <InkChatShadeToggle
                minimized
                bottomOffsetPx={SHADE_TOGGLE_BOTTOM_PX}
                isWorking={false}
                needsAttention={false}
                hasError={false}
                onToggle={() => undefined}
              />
            </div>
          </div>
          <div className="shrink-0" style={{ width: layout.rightPanel }} />
        </div>
        {children}
      </div>
    </div>
  );
}

function lastInsets(setFitInsets: ReturnType<typeof fakeViewport>["setFitInsets"]) {
  return setFitInsets.mock.lastCall?.[0] ?? null;
}

function rectOf(selector: string): DOMRect {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`missing ${selector}`);
  return element.getBoundingClientRect();
}

const centerX = (rect: DOMRect) => rect.left + rect.width / 2;

const BUILD_ERROR = {
  kind: "bundle",
  title: "Couldn't load gimbal",
  detail: "error[E0308]: mismatched types at gimbal.ink:42:7",
  modelName: "gimbal",
} as const;

function StageBanner({ engineStarting = false }: { readonly engineStarting?: boolean }) {
  return (
    <InkStageRecoveryBanner
      covered={false}
      recoveryNotice={
        engineStarting
          ? {
              kind: "engine_starting",
              title: "Starting Ink engine…",
              detail: "The first start can take a few extra seconds.",
              hint: null,
            }
          : null
      }
      stageError={engineStarting ? null : BUILD_ERROR}
      onDismissNotice={() => undefined}
      onDismissError={() => undefined}
      onRetryViewport={() => undefined}
      onRetryError={() => undefined}
    />
  );
}

function StageControls() {
  return (
    <InkMarkupControls
      visible
      selectedPart="root/gimbal/yoke/tilt-motor"
      onAskAboutPart={() => undefined}
      onClearSelection={() => undefined}
      onFrameSelection={() => undefined}
    />
  );
}

/**
 * The viewport's overlay colorbar as it mounts beside the full-window canvas, with the inline
 * styles the vendored `ColorbarHud` gives it (title, then a 160px gradient with its tick labels).
 */
function SimColorbar({ title = "Speed (mm/s)" }: { title?: string }) {
  return (
    <div className="fixed inset-0 z-0">
      <div className="absolute inset-0">
        <canvas className="block h-full w-full" />
        <div
          className="ink-sim-colorbar"
          style={{
            position: "absolute",
            right: 20,
            bottom: 20,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 10,
            fontFamily: "monospace",
            fontSize: 11,
            lineHeight: 1,
          }}
        >
          <div>{title}</div>
          <div style={{ display: "flex", gap: 6, height: 160 }}>
            <div style={{ position: "relative", height: 160, minWidth: 36 }} />
            <div style={{ width: 10, height: 160 }} />
          </div>
        </div>
      </div>
    </div>
  );
}

describe("Ink Build viewer framing", () => {
  it("waits for glass, keeps pointing through lighting, and stops on a scene change", async () => {
    await page.viewport(1200, 800);
    await using _stage = await render(
      <Stage
        layout={{ sidebar: 200, rightPanel: 200 }}
        viewportRef={{ current: fakeViewport().handle }}
      />,
    );
    await vi.waitFor(() => expect(currentStageFrame()).toBeTruthy());
    using _timers = fakeTimers();
    const destination = { eye: [0, 1, 0], center: [1, 0, 0] };
    const player = {
      canvas: document.createElement("canvas"),
      state: {},
      fly: { to: destination } as { to: typeof destination } | null,
      dirtyEpoch: 1,
      pickEpoch: 1,
      restSample: 1,
      sheetsOverrideLoading: true,
      getCameraState: (): typeof destination =>
        player.fly ? { eye: [0, 2, 0], center: [0, 0, 0] } : destination,
      getInstancePaths: () => ["rack/front"],
      visibleRows: vi.fn(async () => ({
        pixel: [1, 1],
        rows: [{ complete: true, y: 320, runs: [[450, 750]], scene: [450, 750] }],
      })),
    };
    const show = vi.fn();
    const stop = pointAtPart(player as unknown as ViewportHandle["player"], "front", show);
    try {
      vi.advanceTimersToNextFrame();
      expect(player.visibleRows).not.toHaveBeenCalled();
      player.fly = null;
      vi.advanceTimersToNextFrame();
      expect(player.visibleRows).not.toHaveBeenCalled();
      player.sheetsOverrideLoading = false;
      player.pickEpoch++;
      player.dirtyEpoch++;
      await vi.advanceTimersByTimeAsync(32);
      expect(show).toHaveBeenCalledWith(expect.objectContaining({ y: 320 }));
      expect(player.visibleRows).toHaveBeenCalledTimes(1);
      player.dirtyEpoch++;
      vi.advanceTimersToNextFrame();
      expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ y: 320 }));
      expect(player.visibleRows).toHaveBeenCalledTimes(1);
      player.pickEpoch++;
      player.dirtyEpoch++;
      vi.advanceTimersToNextFrame();
      expect(show).toHaveBeenLastCalledWith(null);
    } finally {
      stop?.();
    }
  });

  it("fits models inside the panels that are open, clamps on narrow windows, and re-applies on reboot", async () => {
    await page.viewport(1200, 800);
    const first = fakeViewport();
    const viewportRef: { current: ViewportHandle | null } = { current: first.handle };
    const stage = (layout: Layout) => <Stage layout={layout} viewportRef={viewportRef} />;

    // Nothing measured yet: the default framing.
    await using screen = await render(stage({ sidebar: 240, rightPanel: 360, probe: false }));
    expect(lastInsets(first.setFitInsets)).toEqual({
      top: 0.06,
      right: 0,
      bottom: 0.23,
      left: 0.09,
    });

    // Sidebar 240 / 1200 on the left, right panel 360 / 1200 on the right; the top clears the top
    // bar and controls row (48 + 44 of 800), the bottom the composer and shade toggle (120 + 36).
    await screen.rerender(stage({ sidebar: 240, rightPanel: 360 }));
    await vi.waitFor(() => {
      const insets = lastInsets(first.setFitInsets);
      expect(insets?.left).toBeCloseTo(0.2, 2);
      expect(insets?.right).toBeCloseTo(0.3, 2);
      expect(insets?.top).toBeCloseTo(92 / 800, 2);
      expect(insets?.bottom).toBeCloseTo(156 / 800, 2);
    });

    await screen.rerender(stage({ sidebar: 300, rightPanel: 0 }));
    await vi.waitFor(() => {
      expect(lastInsets(first.setFitInsets)?.left).toBeCloseTo(0.25, 2);
      expect(lastInsets(first.setFitInsets)?.right).toBe(0);
    });

    // A laptop with space for a real stage between chat and Parts keeps both edges.
    await page.viewport(1100, 780);
    await screen.rerender(stage({ sidebar: 408, rightPanel: 360 }));
    await vi.waitFor(() => {
      expect(lastInsets(first.setFitInsets)?.left).toBeCloseTo(408 / 1100, 2);
      expect(lastInsets(first.setFitInsets)?.right).toBeCloseTo(360 / 1100, 2);
    });

    // Both panels exceed the available room. Preserve their ratio after the per-side cap,
    // leaving the same quarter-window minimum as the renderer.
    await page.viewport(700, 800);
    await screen.rerender(stage({ sidebar: 240, rightPanel: 360 }));
    await vi.waitFor(() => {
      const insets = lastInsets(first.setFitInsets);
      expect(insets?.left).toBeGreaterThan(0);
      expect(insets?.right).toBeGreaterThan(insets?.left ?? 1);
      expect(insets).toMatchObject({ left: 0.324, right: 0.425 });
    });
    const settled = lastInsets(first.setFitInsets);
    const callsBefore = first.setFitInsets.mock.calls.length;

    // A device-loss reboot hands a new viewport the current framing, once.
    const rebooted = fakeViewport();
    viewportRef.current = rebooted.handle;
    adoptInkStageFraming(rebooted.handle);
    adoptInkStageFraming(rebooted.handle);
    expect(rebooted.setFitInsets).toHaveBeenCalledOnce();
    expect(lastInsets(rebooted.setFitInsets)).toEqual(settled);
    expect(first.setFitInsets).toHaveBeenCalledTimes(callsBefore);

    // Closing the stage's chat column falls back to the default framing.
    await screen.rerender(stage({ sidebar: 240, rightPanel: 360, probe: false }));
    expect(lastInsets(rebooted.setFitInsets)).toEqual({
      top: 0.06,
      right: 0,
      bottom: 0.23,
      left: 0.09,
    });
  });

  it("stacks a stage banner above the Annotate and selected-part controls without overlap", async () => {
    await page.viewport(1200, 800);
    const lane = (engineStarting: boolean) => (
      <div style={{ "--workspace-topbar-height": `${TOPBAR_PX}px` } as CSSProperties}>
        <InkStageTopLane>
          <StageBanner engineStarting={engineStarting} />
          <StageControls />
        </InkStageTopLane>
      </div>
    );
    await using screen = await render(lane(false));

    await expect.element(screen.getByRole("alert")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Section cut" })).toBeVisible();
    const controls = rectOf("[data-ink-markup-controls]");
    expect(rectOf("[data-ink-stage-error]").bottom).toBeLessThanOrEqual(controls.top);
    expect(rectOf("[data-ink-stage-error]").top).toBeGreaterThanOrEqual(TOPBAR_PX);

    await screen.rerender(lane(true));
    await expect.element(screen.getByRole("status").first()).toBeVisible();
    expect(rectOf("[data-ink-engine-starting]").bottom).toBeLessThanOrEqual(
      rectOf("[data-ink-markup-controls]").top,
    );

    // The lane itself never takes the pointer; only its cards and buttons do.
    const laneElement = document.querySelector<HTMLElement>("[data-ink-stage-top-lane]");
    expect(laneElement && getComputedStyle(laneElement).pointerEvents).toBe("none");
    expect(
      getComputedStyle(document.querySelector("[data-ink-engine-starting]")!).pointerEvents,
    ).toBe("auto");
    expect(
      getComputedStyle(document.querySelector("[data-ink-section-cut-toggle]")!).pointerEvents,
    ).toBe("auto");
  });

  it("centers the top lane, loading card and shade toggle during playback on the unobstructed stage", async () => {
    await page.viewport(1200, 800);
    useInkViewerStore.getState().setMotionScene("routine", [0, 4], 1);
    using _motion = {
      [Symbol.dispose]: () => useInkViewerStore.getState().setMotionScene(null, null, 0),
    };
    const viewportRef = { current: null };
    const view = (settling: boolean) => (
      <Stage layout={{ sidebar: 240, rightPanel: 360, laneEnd: 100 }} viewportRef={viewportRef}>
        <InkStageTopLane>
          <StageBanner />
          <StageControls />
          <InkModelLoadingBar
            visible
            modelName="gimbal"
            building
            refining={settling}
            buildProgress={
              settling ? { phase: "settling", done: 269, total: 477, elapsedMs: 500 } : null
            }
            loadingBundle={false}
            hasVisibleScene={settling}
            graceDelayMs={0}
          />
        </InkStageTopLane>
      </Stage>
    );
    await using screen = await render(view(false));

    // Between the sidebar (240) and the details card beside the right panel (1200 - 360 - 100).
    const stageCenter = (240 + 740) / 2;
    await vi.waitFor(() => {
      expect(centerX(rectOf("[data-ink-stage-frame-probe]"))).toBeCloseTo(stageCenter, 0);
      expect(centerX(rectOf("[data-ink-stage-top-lane]"))).toBeCloseTo(stageCenter, 0);
    });
    await expect.element(screen.getByRole("button", { name: "Show chat" })).toBeVisible();
    for (const selector of [
      "[data-ink-stage-error]",
      "[data-ink-markup-controls]",
      '[data-ink-loading-bar="blocking"]',
      "[data-ink-chat-toggle]",
    ]) {
      expect(Math.abs(centerX(rectOf(selector)) - stageCenter), selector).toBeLessThanOrEqual(1);
    }

    await page.viewport(1600, 1000);
    await screen.rerender(view(true));
    await expect.element(screen.getByText("Settling wires…")).toBeVisible();
    await expect.element(screen.getByText("269 / 477")).toBeVisible();
    const pill = rectOf('[data-ink-loading-bar="refining"]');
    expect(pill.top).toBeGreaterThanOrEqual(rectOf("[data-ink-markup-controls]").bottom);
    expect(pill.bottom).toBeLessThanOrEqual(rectOf("[data-ink-chat-toggle]").top);
  });

  it("updates Home framing on a panel swap without moving the camera", async () => {
    await page.viewport(1200, 800);
    const vp = fakeViewport();
    const viewportRef = { current: vp.handle };
    const { sceneVisible } = useInkViewerStore.getState();
    using _scene = { [Symbol.dispose]: () => useInkViewerStore.setState({ sceneVisible }) };
    useInkViewerStore.setState({ sceneVisible: true });
    const view = (sidebar: number, rightPanel: number) => (
      <Stage layout={{ sidebar, rightPanel }} viewportRef={viewportRef}>
        <InkStageTopLane>
          <StageBanner />
        </InkStageTopLane>
      </Stage>
    );
    await using screen = await render(view(240, 0));
    await vi.waitFor(() => expect(vp.getStoredInsets().left).toBeCloseTo(0.2, 2));
    await screen.rerender(view(0, 240));
    await vi.waitFor(() => expect(vp.getStoredInsets().right).toBeCloseTo(0.2, 2));
    expect(vp.getStoredInsets().left).toBe(0);
    expect(vp.focusPart).not.toHaveBeenCalled();
  });

  it("keeps the camera still, tracks pure translations, restores after snapshots, avoids maximized crush, and preserves a surviving probe", async () => {
    await page.viewport(1200, 800);
    const vp = fakeViewport();
    const viewportRef: { current: ViewportHandle | null } = { current: vp.handle };
    useInkViewerStore.setState({ sceneVisible: true });
    using _scene = {
      [Symbol.dispose]: () => useInkViewerStore.setState({ sceneVisible: false }),
    };

    const view = (layout: Layout) => (
      <Stage layout={layout} viewportRef={viewportRef}>
        <InkStageTopLane>
          <StageBanner />
        </InkStageTopLane>
      </Stage>
    );

    // 1. Swapping a 240px left sidebar for a 240px right panel moves the probe without resizing it,
    //    and a 32px vertical shift moves it vertically: both must update the insets and lane without moving the model.
    await using screen = await render(view({ sidebar: 240, rightPanel: 0, extraProbe: true }));
    await vi.waitFor(() => {
      expect(vp.getStoredInsets().left).toBeCloseTo(0.2, 2);
      expect(vp.getStoredInsets().right).toBe(0);
    });
    vp.focusPart.mockClear();

    await screen.rerender(
      view({ sidebar: 0, rightPanel: 240, topBarPx: TOPBAR_PX + 32, extraProbe: true }),
    );
    await vi.waitFor(() => {
      expect(vp.getStoredInsets().left).toBe(0);
      expect(vp.getStoredInsets().right).toBeCloseTo(0.2, 2);
      expect(vp.getStoredInsets().top).toBeCloseTo((TOPBAR_PX + 32 + 44) / 800, 2);
      expect(centerX(rectOf("[data-ink-stage-top-lane]"))).toBeCloseTo(480, 0);
    });
    expect(vp.focusPart).not.toHaveBeenCalled();

    // 2. Unmounting one of two same-document probes keeps the surviving probe's measurement.
    await screen.rerender(
      view({ sidebar: 0, rightPanel: 240, topBarPx: TOPBAR_PX + 32, extraProbe: false }),
    );
    expect(vp.getStoredInsets().right).toBeCloseTo(0.2, 2);

    // 3. A snapshot restoring its pre-capture insets in `finally` cannot undo a panel resize made
    //    while the capture was pending.
    const capture = Promise.withResolvers<void>();
    const resized = Promise.withResolvers<FitInsets>();
    vp.focusPart.mockClear();
    const pendingSnapshot = runViewportSnapshot(vp.handle, async () => {
      const saved = vp.getStoredInsets();
      vp.handle.setFitInsets({});
      vp.setFitInsets.mockImplementationOnce(resized.resolve);
      try {
        await capture.promise;
      } finally {
        vp.handle.setFitInsets(saved);
      }
    });
    await screen.rerender(view({ sidebar: 0, rightPanel: 360 }));
    expect((await resized.promise).right).toBeCloseTo(0.3, 2);
    // The capture and the panel change must both leave the camera in place.
    expect(vp.focusPart).not.toHaveBeenCalled();
    capture.resolve();
    await pendingSnapshot;
    expect(vp.getStoredInsets().right).toBeCloseTo(0.3, 2);
    expect(vp.focusPart).not.toHaveBeenCalled();

    // A device loss during snapshot capture must see the original camera until
    // an explicit camera command replaces it. The capture itself may frame a part.
    const camera = { whole: false };
    Object.assign(vp.handle, { player: { getCameraState: () => ({ ...camera }) } });
    await runViewportSnapshot(vp.handle, async () => {
      camera.whole = true;
      expect(ownCamera(vp.handle)).toMatchObject({ whole: false });
      forgetSnapshotCamera(vp.handle);
      expect(ownCamera(vp.handle)).toBeNull();
    });
    await screen.rerender(view({ sidebar: 0, rightPanel: 200 }));
    await vi.waitFor(() => expect(vp.getStoredInsets().right).toBeCloseTo(200 / 1200, 2));
    expect(vp.focusPart).not.toHaveBeenCalled();

    // 3c. Real CSS transitions and keyframe animations on an ancestor above the probe's parent
    //     settle at their final offset only when transitionend / animationend fire.
    const ancestor = document.querySelector<HTMLElement>("[data-testid='chat-canvas']")
      ?.parentElement?.parentElement;
    expect(ancestor).not.toBeNull();
    const motionStyle = document.createElement("style");
    motionStyle.textContent = `
      .ink-test-ancestor-transition { transition: transform 80ms linear; transform: translateY(80px); }
      @keyframes ink-test-ancestor-shift { from { transform: translateY(0px); } to { transform: translateY(60px); } }
      .ink-test-ancestor-animation { animation: ink-test-ancestor-shift 80ms linear forwards; }
    `;
    document.head.appendChild(motionStyle);
    try {
      ancestor!.classList.add("ink-test-ancestor-transition");
      await vi.waitFor(() => {
        expect(vp.getStoredInsets().top).toBeCloseTo((TOPBAR_PX + 80 + 44) / 800, 2);
      });
      ancestor!.classList.remove("ink-test-ancestor-transition");
      await vi.waitFor(() => {
        expect(vp.getStoredInsets().top).toBeCloseTo((TOPBAR_PX + 44) / 800, 2);
      });

      ancestor!.classList.add("ink-test-ancestor-animation");
      await vi.waitFor(() => {
        expect(vp.getStoredInsets().top).toBeCloseTo((TOPBAR_PX + 60 + 44) / 800, 2);
      });
      ancestor!.classList.remove("ink-test-ancestor-animation");
    } finally {
      motionStyle.remove();
    }

    // 4. Maximizing the right panel collapses the chat column to 0px; the error card must stay full-width.
    await screen.rerender(view({ sidebar: 0, rightPanel: 1200, rightPanelMaximized: true }));
    await vi.waitFor(() => {
      expect(rectOf("[data-ink-stage-error]").width).toBeGreaterThanOrEqual(300);
    });
  });

  it("wraps a long scalar title inside even a narrow stage and shields it from the model", async () => {
    await page.viewport(640, 600);
    const title = "GearboxHousingOutletVelocity".repeat(3) + " (mm/s)";
    await using screen = await render(
      <Stage layout={{ sidebar: 120, rightPanel: 280 }} viewportRef={{ current: null }}>
        <SimColorbar title={title} />
      </Stage>,
    );
    const label = screen.getByText(title).element();
    await vi.waitFor(() => {
      const frame = rectOf("[data-ink-stage-frame-probe]");
      const box = label.getBoundingClientRect();
      expect(box.left).toBeGreaterThanOrEqual(frame.left);
      expect(box.right).toBeLessThanOrEqual(frame.right);
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    });
    expect(getComputedStyle(label).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(textContrast(label)).toBeGreaterThanOrEqual(4.5);
    expect(rectOf(".ink-sim-colorbar > :last-child").height).toBeLessThan(160);
    expect(getComputedStyle(label).fontSize).toBe("11px");
  });

  it("keeps the overlay colorbar in the open stage's corner, clear of the panels, card and composer", async () => {
    const viewportRef = { current: null };
    const view = (layout: Layout) => (
      <Stage layout={layout} viewportRef={viewportRef}>
        <SimColorbar />
      </Stage>
    );
    const expectInsideStage = async (label: string) => {
      await vi.waitFor(() => {
        const stage = rectOf("[data-ink-stage-frame-probe]");
        const bar = rectOf(".ink-sim-colorbar");
        expect(bar.right, label).toBeLessThanOrEqual(stage.right);
        expect(bar.bottom, label).toBeLessThanOrEqual(stage.bottom);
        expect(bar.left, label).toBeGreaterThanOrEqual(stage.left);
        expect(bar.top, label).toBeGreaterThanOrEqual(stage.top);
        // Tucked into the corner rather than floating mid-stage.
        expect(stage.right - bar.right, label).toBeLessThanOrEqual(24);
        expect(stage.bottom - bar.bottom, label).toBeLessThanOrEqual(24);
      });
    };

    // The right panel and the details card beside it cover the window's bottom-right corner, and
    // the composer and shade toggle (156px) cover the stage's bottom edge.
    await page.viewport(1200, 800);
    await using screen = await render(view({ sidebar: 240, rightPanel: 360, laneEnd: 100 }));
    await expectInsideStage("right panel and card");

    await screen.rerender(view({ sidebar: 0, rightPanel: 0, laneEnd: 280 }));
    await expectInsideStage("details card only");

    await page.viewport(390, 740);
    await screen.rerender(view({ sidebar: 0, rightPanel: 0 }));
    await expectInsideStage("phone");
    await page.viewport(1680, 900);
    await screen.rerender(view({ sidebar: 280, rightPanel: 480 }));
    await expectInsideStage("wide with drawer");
    await screen.rerender(view({ sidebar: 280, rightPanel: 0 }));
    await expectInsideStage("wide after closing drawer");

    // A short window shrinks the bar so it stays below the view cube's corner.
    await page.viewport(1200, 560);
    await screen.rerender(view({ sidebar: 240, rightPanel: 360, laneEnd: 100 }));
    await expectInsideStage("short window");
    expect(rectOf(".ink-sim-colorbar").height).toBeLessThan(160);

    // Without a measured stage it falls back to the window corner.
    await page.viewport(1200, 800);
    await screen.rerender(view({ sidebar: 0, rightPanel: 0, probe: false }));
    await vi.waitFor(() => {
      expect(window.innerWidth - rectOf(".ink-sim-colorbar").right).toBeCloseTo(16, 0);
    });
  });
});
