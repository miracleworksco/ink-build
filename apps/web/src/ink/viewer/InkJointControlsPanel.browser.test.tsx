import { Profiler } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render, stubGlobal } from "../../../test/render";
import { useInkMarkupStore } from "../InkMarkupOverlay";
import "../../index.css";
import { InkMotionDock } from "../InkMotionDock";
import { InkMotionSection } from "../InkMotionSection";
import { InkJointControlsPanel } from "./InkJointControlsPanel";
import type { PartOverride, PartOverrideMap } from "../vendor/ink-viewport.js";
import type { InkJointDescriptor, InkStageRefs } from "./types";
import { useInkJointsController } from "./useInkJointsController";
import { useInkMotionController } from "./useInkMotionController";
import { useInkViewerStore } from "./viewerStore";

const BASE = {
  name: "",
  subsystem: null,
  axis: "z",
  worldOrigin: [0, 0, 0],
  worldAxis: [0, 0, 1],
  defaultValue: 0,
  speedLimits: null,
  defaultSpeed: 0,
  readsT: false,
  affectedParts: ["shooter/hood"],
  parentJointId: null,
} as const;

const HOOD: InkJointDescriptor = {
  ...BASE,
  id: "hood",
  label: "Hood",
  kind: "turn",
  controlKind: "bounded",
  limits: [0, 60],
};

const FLYWHEEL: InkJointDescriptor = {
  ...BASE,
  id: "flywheel",
  label: "Flywheel",
  kind: "turn",
  controlKind: "continuous",
  limits: null,
  speedLimits: [0, 36_000],
  defaultSpeed: 18_000,
};

/** Puts a model with `joints` and a demo routine on the stage until the test ends. */
function loadScene(joints: readonly InkJointDescriptor[]): Disposable {
  const store = useInkViewerStore.getState();
  store.setJointsForScene(null, []);
  store.setMotionScene("routine", [0, 4], 0);
  store.setJointsForScene("model", joints);
  return {
    [Symbol.dispose]: () => {
      const latest = useInkViewerStore.getState();
      latest.setControlsOpen(false);
      useInkViewerStore.setState({ motionDockOpen: false });
      latest.setJointsForScene(null, []);
      latest.setMotionScene(null, null, 0);
      latest.setMotionPlaying(false);
      latest.setOpen(false);
      latest.setSceneVisible(false);
      latest.setJointRotationLive(false);
      useInkMarkupStore.getState().reset();
    },
  };
}

const STAGE_REFS = {
  viewportRef: { current: null },
  motionFrameRef: { current: null },
  playbackReplyRef: { current: null },
  motionStopsRef: { current: null },
} as unknown as InkStageRefs;

/** The stage's keyboard (Space, Escape) over an open stage with the model on screen. */
function StageKeys({ covered = false }: { readonly covered?: boolean }) {
  useInkMotionController({
    refs: STAGE_REFS,
    covered,
    stageActive: true,
    canvasVisible: true,
    markupActive: false,
    motionSceneKey: "routine",
    visibleMotionSpan: [0, 4],
  });
  return null;
}

describe("InkJointControlsPanel", () => {
  it("renders nothing for a model without joints or a hidden stage", async () => {
    using _empty = loadScene([]);
    await using screen = await render(<InkJointControlsPanel />);
    expect(screen.container.querySelector("[data-ink-controls-toggle]")).toBeNull();

    using _hood = loadScene([HOOD]);
    await screen.rerender(<InkMotionSection />);
    expect(screen.container.querySelector("[data-ink-controls-toggle]")).toBeNull();
  });

  it("poses a joint by hand, pausing the demo routine until it plays again", async () => {
    using _scene = loadScene([HOOD, FLYWHEEL]);
    useInkViewerStore.getState().toggleMotionPlaying();
    useInkViewerStore.getState().setSceneVisible(true);
    await using screen = await render(<InkMotionSection />);

    await screen.getByRole("button", { name: "Controls" }).click();
    const drawer = page.getByRole("region", { name: "Joint controls" });
    await expect.element(drawer).toBeVisible();
    await expect.element(drawer.getByRole("slider", { name: "Hood" })).toBeVisible();
    await expect.element(drawer.getByRole("button", { name: "Run Flywheel" })).toBeVisible();
    expect(drawer.getByRole("heading").elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "Reset all" }).elements()).toHaveLength(0);

    const hood = page.getByRole("slider", { name: "Hood" });
    (hood.element() as HTMLInputElement).focus();
    await userEvent.keyboard("{End}");
    await expect.element(hood).toHaveAttribute("aria-valuetext", "60.0°");
    expect(useInkViewerStore.getState().motion.playing).toBe(false);
    await expect.element(page.getByText("Preview")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Run Flywheel" }).click();
    await expect
      .element(page.getByRole("button", { name: "Stop Flywheel" }))
      .not.toHaveAttribute("aria-pressed");
    await expect.element(page.getByText("3,000 RPM")).toBeVisible();

    await page.getByRole("button", { name: "Play", exact: true }).click();
    const state = useInkViewerStore.getState();
    expect(state.motion.playing).toBe(true);
    expect(state.jointValues).toEqual({});
    expect(state.jointSpins).toEqual({});
    await expect.element(hood).toHaveAttribute("aria-valuetext", "0.0°");
    await expect.element(page.getByRole("button", { name: "Run Flywheel" })).toBeVisible();
  });

  it("tells no value of a joint the routine is moving, and poses it from rest once touched", async () => {
    const deploy = { ...HOOD, id: "deploy", label: "Deploy", defaultValue: 130, readsT: true };
    using _scene = loadScene([
      { ...deploy, limits: [-12, 130] },
      { ...FLYWHEEL, readsT: true },
      HOOD,
    ]);
    const store = useInkViewerStore.getState();
    store.setSceneVisible(true);
    store.setControlsOpen(true);
    await using screen = await render(<InkMotionSection />);
    const readouts = () =>
      [...document.querySelectorAll("[data-ink-joint-readout]")].map((e) => e.textContent);
    const atRest = readouts();
    expect(atRest).toEqual(["130°", "0.0°", "3,000 RPM"]);

    // Playing, and paused on the way: only the joint the routine leaves alone still tells its own.
    await act(() => useInkViewerStore.getState().setMotionPlaying(true));
    expect(readouts()).toEqual(["Routine", "0.0°", "Routine"]);
    await act(() => {
      useInkViewerStore.getState().setMotionTime(2.5);
      useInkViewerStore.getState().setMotionPlaying(false);
    });
    expect(readouts()).toEqual(["Routine", "0.0°", "Routine"]);
    const slider = screen.getByLabelText("Deploy", { exact: true });
    await expect.element(slider).toHaveAttribute("aria-valuetext", "Moved by the routine");

    await slider.fill("90");
    const { motion, jointValues } = useInkViewerStore.getState();
    expect(motion).toMatchObject({ playing: false, time: 0 });
    expect(jointValues).toEqual({ deploy: 90 });
    expect(readouts()).toEqual(["90°", "0.0°", "3,000 RPM"]);

    // A moment asked for from elsewhere is the routine's again, not the pose on top of it.
    await act(() => useInkViewerStore.getState().setMotionPlaying(false, 2.5));
    expect(useInkViewerStore.getState().jointValues).toEqual({});
    expect(readouts()).toEqual(["Routine", "0.0°", "Routine"]);

    // So is one the engine names, or another tab: nothing set by hand stays on top of it.
    await slider.fill("90");
    await act(() => useInkViewerStore.getState().setMotionTime(2.5));
    expect(useInkViewerStore.getState().jointValues).toEqual({});
    expect(readouts()).toEqual(["Routine", "0.0°", "Routine"]);

    // A key or a click takes it too where it leaves the value as it was.
    const handle = slider.element() as HTMLInputElement;
    handle.focus();
    await userEvent.keyboard("{End}");
    expect(useInkViewerStore.getState().motion.time).toBe(0);
    expect(readouts()).toEqual(atRest);
    await act(() => useInkViewerStore.getState().setMotionTime(2.5));
    await act(() => handle.click());
    expect(useInkViewerStore.getState().motion.time).toBe(0);
    expect(readouts()).toEqual(atRest);
    await act(() => useInkViewerStore.getState().setMotionTime(2.5));

    // Its drive is the same: run by hand, it runs from rest.
    await act(() => useInkViewerStore.getState().toggleJointSpin("flywheel"));
    expect(useInkViewerStore.getState().motion.time).toBe(0);
    expect(readouts()).toEqual(atRest);
  });

  it("keeps drives beside their subsystem sliders and fits a narrow Inspector while running", async () => {
    const label = "Counter-rotating flywheel transmission";
    using _scene = loadScene([
      { ...FLYWHEEL, id: "hopper", label: "Hopper", subsystem: "Roller Floor" },
      { ...HOOD, subsystem: "Shooter" },
      { ...FLYWHEEL, label, subsystem: "Shooter" },
    ]);
    const store = useInkViewerStore.getState();
    store.setJointRotationLive(true);
    await using screen = await render(
      <div style={{ width: 206 }}>
        <InkJointControlsPanel />
      </div>,
    );
    await screen.getByRole("button", { name: "Controls" }).click();
    const shooter = screen.getByRole("group", { name: "Shooter" });
    await shooter.getByRole("button", { name: "Run " + label }).click();
    await expect.element(shooter.getByRole("slider", { name: "Hood" })).toBeVisible();
    await expect.element(shooter.getByRole("slider", { name: label + " speed" })).toBeVisible();
    const floor = screen.getByRole("group", { name: "Roller Floor" });
    await expect.element(floor.getByRole("button", { name: "Run Hopper" })).toBeVisible();
    for (const text of ["Controls", "Preview", label]) {
      const element = screen.getByText(text, { exact: true }).element();
      expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
    }
    const viewport = screen.container.querySelector('[data-slot="scroll-area-viewport"]')!;
    expect(viewport.scrollWidth).toBe(viewport.clientWidth);
  });

  it("resets one joint or all of them, and closes from its header", async () => {
    using _scene = loadScene([HOOD, FLYWHEEL]);
    await using screen = await render(<InkJointControlsPanel />);
    await screen.getByRole("button", { name: "Controls" }).click();

    const store = useInkViewerStore.getState();
    store.setJointValue("hood", 30);
    store.toggleJointSpin("flywheel");
    await page.getByRole("button", { name: "Reset Hood" }).click();
    await expect
      .element(page.getByRole("slider", { name: "Hood" }))
      .toHaveAttribute("aria-valuetext", "0.0°");

    await page.getByRole("button", { name: "Reset all" }).click();
    expect(useInkViewerStore.getState().jointSpins).toEqual({});

    await page.getByRole("button", { name: "Controls" }).click();
    await expect.element(screen.getByRole("button", { name: "Controls" })).toBeVisible();
    expect(useInkViewerStore.getState().controlsOpen).toBe(false);
  });

  it("resets a drive dialed off its default speed", async () => {
    using _scene = loadScene([HOOD, FLYWHEEL]);
    await using screen = await render(<InkJointControlsPanel />);
    await screen.getByRole("button", { name: "Controls" }).click();
    expect(page.getByRole("button", { name: "Reset all" }).elements()).toHaveLength(0);

    useInkViewerStore.getState().setJointSpeed("flywheel", 6_000);
    await expect.element(page.getByText("1,000 RPM")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Reset all" })).toBeEnabled();
    await page.getByRole("button", { name: "Reset Flywheel" }).click();
    expect(useInkViewerStore.getState().jointSpeeds).toEqual({});
    await expect.element(page.getByText("3,000 RPM")).toBeVisible();
    // The reset button hides once the drive is home, so focus lands on its speed slider.
    await expect.element(page.getByRole("slider", { name: "Flywheel speed" })).toHaveFocus();
  });

  it("steps sliders so every press shows, ten at a time with Shift", async () => {
    using _scene = loadScene([HOOD, FLYWHEEL]);
    await using screen = await render(<InkJointControlsPanel />);
    await screen.getByRole("button", { name: "Controls" }).click();

    const hood = page.getByRole("slider", { name: "Hood" });
    (hood.element() as HTMLInputElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(hood).toHaveAttribute("aria-valuetext", "0.1°");
    await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
    await expect.element(hood).toHaveAttribute("aria-valuetext", "1.1°");
    await userEvent.keyboard("{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}");
    await expect.element(hood).toHaveAttribute("aria-valuetext", "0.0°");

    // A 6,000 RPM drive steps by whole RPM, not by an invisible sixth of one.
    const speed = page.getByRole("slider", { name: "Flywheel speed" });
    (speed.element() as HTMLInputElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(speed).toHaveAttribute("aria-valuetext", "3,001 RPM");
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    await expect.element(speed).toHaveAttribute("aria-valuetext", "2,991 RPM");
  });

  it("holds still while a drive runs, rather than re-rendering every frame", async () => {
    using _scene = loadScene([FLYWHEEL]);
    let commits = 0;
    await using screen = await render(
      <Profiler id="controls" onRender={() => (commits += 1)}>
        <InkJointControlsPanel />
      </Profiler>,
    );
    await screen.getByRole("button", { name: "Controls" }).click();
    await page.getByRole("button", { name: "Run Flywheel" }).click();
    await expect.element(page.getByRole("button", { name: "Stop Flywheel" })).toBeVisible();

    commits = 0;
    await act(() => {
      for (let frame = 0; frame < 10; frame += 1)
        useInkViewerStore.getState().stepJointSpins(1 / 60);
    });
    expect(useInkViewerStore.getState().jointValues.flywheel).toBeGreaterThan(0);
    expect(commits).toBe(0);
  });

  it("keeps the disclosure focused on open, returns focus on Escape, and off a reset button before it hides", async () => {
    using _scene = loadScene([HOOD]);
    await using screen = await render(<InkJointControlsPanel />);
    const toggle = screen.getByRole("button", { name: "Controls" });
    await expect.element(toggle).not.toHaveAttribute("aria-controls");
    (toggle.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(toggle).toHaveFocus();

    useInkViewerStore.getState().setJointValue("hood", 30);
    await page.getByRole("button", { name: "Reset Hood" }).click();
    await expect.element(page.getByRole("slider", { name: "Hood" })).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    expect(useInkViewerStore.getState().controlsOpen).toBe(false);
    await expect.element(screen.getByRole("button", { name: "Controls" })).toHaveFocus();
  });

  it("says plainly that turning joints do not move in the viewer yet", async () => {
    using _scene = loadScene([HOOD, FLYWHEEL]);
    await using screen = await render(<InkJointControlsPanel />);
    await screen.getByRole("button", { name: "Controls" }).click();
    await expect.element(page.getByText("Rotation preview unavailable")).toBeVisible();

    useInkViewerStore.getState().toggleJointSpin("flywheel");
    await expect.element(page.getByRole("button", { name: "Stop Flywheel" })).toBeVisible();
    expect(screen.container.querySelector("[data-ink-drive-spinner]")).toBeNull();

    useInkViewerStore.getState().setJointRotationLive(true);
    await expect.element(page.getByText("Rotation preview unavailable")).not.toBeInTheDocument();
    await expect
      .poll(() => screen.container.querySelector("[data-ink-drive-spinner]"))
      .not.toBeNull();
  });

  it("keeps playback and a long joint list inside the motion dock, including joint-only models", async () => {
    using _scene = loadScene(
      Array.from({ length: 32 }, (_, i) => ({ ...HOOD, id: String(i), label: "Arm " + i })),
    );
    const store = useInkViewerStore.getState();
    store.setSceneVisible(true);
    store.setJointRotationLive(true);
    await using screen = await render(
      <div style={{ width: "17.5rem" }}>
        <InkMotionDock />
      </div>,
    );
    await screen.getByRole("button", { name: "Motion", exact: true }).click();
    const section = screen.getByRole("region", { name: "Motion", exact: true });
    await expect.element(section.getByRole("slider", { name: "Motion time" })).toBeVisible();
    const mode = section.getByRole("button", { name: /Playback mode/ });
    const before = mode.element().getAttribute("data-ink-motion-mode");
    await mode.click();
    await expect.element(mode).not.toHaveAttribute("data-ink-motion-mode", before!);
    await mode.click();
    await section.getByRole("button", { name: "Controls" }).click();
    const scroller = section
      .element()
      .querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
    expect(scroller.clientHeight).toBeLessThanOrEqual(Math.ceil(window.innerHeight * 0.42));
    expect(scroller.scrollWidth).toBe(scroller.clientWidth);
    const last = section.getByRole("slider", { name: "Arm 31" });
    (last.element() as HTMLElement).focus();
    expect(scroller.scrollTop).toBeGreaterThan(0);
    await userEvent.keyboard("{Escape}");
    await expect.element(section.getByRole("button", { name: "Controls" })).toHaveFocus();
    store.setMotionScene(null, null, 0);
    await expect
      .element(section.getByRole("slider", { name: "Motion time" }))
      .not.toBeInTheDocument();
    await expect.element(section.getByRole("button", { name: "Controls" })).toBeVisible();
    store.setJointsForScene(null, []);
    await expect.element(section).not.toBeInTheDocument();
  });

  it("waits for the model to be on screen before offering Controls", async () => {
    using _scene = loadScene([HOOD]);
    await using screen = await render(<InkMotionSection />);
    await expect.element(page.getByRole("slider", { name: "Motion time" })).toBeVisible();
    expect(screen.container.querySelector("[data-ink-controls-toggle]")).toBeNull();

    useInkViewerStore.getState().setSceneVisible(true);
    await expect.element(screen.getByRole("button", { name: "Controls" })).toBeVisible();
  });

  it("flags a hand-set pose as an unvalidated preview until Reset all or Play", async () => {
    using _scene = loadScene([HOOD]);
    useInkViewerStore.getState().setSceneVisible(true);
    await using screen = await render(<InkMotionSection />);
    const previewBadge = () => screen.container.querySelector("[data-ink-motion-preview]");
    await expect.element(screen.getByRole("button", { name: "Controls" })).toBeVisible();
    expect(previewBadge()).toBeNull();

    useInkViewerStore.getState().setJointValue("hood", 30);
    const disclosure = page.getByRole("button", { name: "Controls · unchecked preview" });
    await expect.element(disclosure).toHaveAttribute("data-ink-controls-toggle", "active");
    await expect.poll(previewBadge).not.toBeNull();

    await disclosure.click();
    await expect.element(page.getByText("Preview")).toBeVisible();
    await page.getByRole("button", { name: "Reset all" }).click();
    await expect.element(page.getByRole("button", { name: "Controls", exact: true })).toBeVisible();
    expect(previewBadge()).toBeNull();

    const hood = page.getByRole("slider", { name: "Hood" });
    (hood.element() as HTMLInputElement).focus();
    await userEvent.keyboard("{End}");
    await expect.poll(previewBadge).not.toBeNull();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "Controls", exact: true })).toBeVisible();
    expect(previewBadge()).toBeNull();
  });
});

/** A viewport that honors `transform`, keeping every override map it is sent. */
function transformViewport() {
  const pushed: Map<string, PartOverride>[] = [];
  const viewport = {
    supportsTransformOverrides: true as const,
    // The controller always sends a fresh `Map` keyed by part path.
    setPartOverrides: (overrides: PartOverrideMap) =>
      pushed.push(overrides as Map<string, PartOverride>),
    clearPartOverrides: () => pushed.push(new Map()),
  };
  const refs = {
    viewportRef: { current: viewport },
    flowLayerRef: { current: null },
    loadedBundleKeyRef: { current: null },
    jointOverridesRef: { current: new Map() },
  } as unknown as InkStageRefs;
  return { refs, latest: (part: string) => pushed.at(-1)?.get(part) };
}

function JointsController({
  refs,
  sceneKey = null,
}: {
  refs: InkStageRefs;
  sceneKey?: string | null;
}) {
  useInkJointsController({
    refs,
    target: null,
    sceneKey,
    engineBundleRevision: null,
    sceneRevision: 0,
  });
  return null;
}

/** Where the viewport puts `point` under `pose`: `transform` first, then `offset` on top. */
function placed(pose: PartOverride | undefined, [x, y, z]: readonly [number, number, number]) {
  const m = pose?.transform ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  const offset = pose?.offset ?? [0, 0, 0];
  return [0, 1, 2].map(
    (row) =>
      m[row * 4]! * x + m[row * 4 + 1]! * y + m[row * 4 + 2]! * z + m[row * 4 + 3]! + offset[row]!,
  );
}

function expectPoint(actual: readonly number[], expected: readonly number[]) {
  expected.forEach((value, index) => expect(actual[index]).toBeCloseTo(value, 6));
}

describe("joint poses in a transform-capable viewport", () => {
  const hood = { ...HOOD, worldOrigin: [10, 0, 0], affectedParts: ["shooter/hood"] } as const;
  const flywheel = { ...FLYWHEEL, affectedParts: ["shooter/flywheel"] };
  const lift: InkJointDescriptor = {
    ...BASE,
    id: "lift",
    label: "Lift",
    kind: "slide",
    controlKind: "bounded",
    limits: [0, 500],
    affectedParts: ["elevator/carriage"],
  };

  it("drags a 0deg parameter to 20° and previews sin(angle) on its coupled slide", async () => {
    // Wire form of a 0deg angle driving a turn and a slide by (sin angle).
    const coupled = {
      worldOrigin: BASE.worldOrigin,
      worldAxis: BASE.worldAxis,
      defaultValue: 0,
      paramControlIds: { angle: "root#angle" },
      parentJointId: null,
    };
    const angle: InkJointDescriptor = {
      ...HOOD,
      id: "root#angle",
      name: "angle",
      label: "Angle",
      limits: [0, 20],
      affectedParts: ["root/arm", "root/rod"],
      coupledJoints: [
        {
          ...coupled,
          id: "root/arm",
          kind: "turn",
          driveExpr: "angle",
          affectedParts: ["root/arm"],
        },
        {
          ...coupled,
          id: "root/rod",
          kind: "slide",
          driveExpr: "(sin (deg->rad angle))",
          affectedParts: ["root/rod"],
        },
      ],
    };
    using _scene = loadScene([]);
    using _fetch = stubGlobal("fetch", async () => Response.json({ ok: true, joints: [angle] }));
    const { refs, latest } = transformViewport();
    useInkViewerStore.getState().setJointRotationLive(true);
    await using screen = await render(
      <>
        <JointsController refs={refs} sceneKey="model" />
        <InkJointControlsPanel />
      </>,
    );
    await screen.getByRole("button", { name: "Controls" }).click();
    const slider = screen.getByRole("slider", { name: "Angle" });
    await expect.element(slider).toHaveAttribute("aria-valuetext", "0.0°");
    const { width, height } = slider.element().getBoundingClientRect();
    await userEvent.dragAndDrop(slider, slider, {
      sourcePosition: { x: 5, y: height / 2 },
      targetPosition: { x: width - 2, y: height / 2 },
    });
    await expect.element(slider).toHaveAttribute("aria-valuetext", "20.0°");
    expect(useInkViewerStore.getState().jointValues["root#angle"]).toBe(20);
    const radians = (20 * Math.PI) / 180;
    expectPoint(placed(latest("root/arm"), [1, 0, 0]), [Math.cos(radians), Math.sin(radians), 0]);
    expectPoint(placed(latest("root/rod"), [0, 0, 0]), [0, 0, Math.sin(radians)]);
  });

  it("sends turns, drives and slides as one rigid transform each, moving slides once", async () => {
    const { refs, latest } = transformViewport();
    await using _controller = await render(<JointsController refs={refs} />);
    using _scene = loadScene([hood, flywheel, lift]);
    const store = useInkViewerStore.getState();

    // Posed before the viewport reports support: the slide falls back to an offset.
    store.setJointValue("lift", 25);
    expect(latest("elevator/carriage")).toEqual({ offset: [0, 0, 25] });
    store.setJointRotationLive(true);
    expect(latest("elevator/carriage")?.offset).toBeUndefined();
    expectPoint(placed(latest("elevator/carriage"), [1, 2, 3]), [1, 2, 28]);

    store.setJointValue("hood", 60);
    expect(latest("shooter/hood")?.offset).toBeUndefined();
    expectPoint(placed(latest("shooter/hood"), [10, 0, 0]), [10, 0, 0]);
    expectPoint(placed(latest("shooter/hood"), [20, 0, 0]), [15, 10 * Math.sin(Math.PI / 3), 0]);

    store.toggleJointSpin("flywheel");
    await expect
      .poll(() => useInkViewerStore.getState().jointValues.flywheel ?? 0)
      .toBeGreaterThan(0);
    // Read in one go: every step pushes its pose synchronously.
    const angle = (useInkViewerStore.getState().jointValues.flywheel! * Math.PI) / 180;
    const spun = latest("shooter/flywheel");
    expect(spun?.offset).toBeUndefined();
    expectPoint(placed(spun, [1, 0, 0]), [Math.cos(angle), Math.sin(angle), 0]);
    store.toggleJointSpin("flywheel");
  });

  it("moves coupled arm and nonlinear pin-in-slot hopper together from one slider, and warns on coupled turns", async () => {
    const deploy: InkJointDescriptor = {
      ...BASE,
      id: "intake#deploy",
      name: "deploy",
      label: "Deploy",
      subsystem: "Intake",
      kind: "turn",
      controlKind: "bounded",
      defaultValue: 130,
      limits: [-12, 142],
      affectedParts: ["intake/arm", "intake/hopper"],
      coupledJoints: [
        {
          id: "intake/j-arm",
          kind: "turn",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 0, 1],
          defaultValue: 0,
          driveExpr: "(* -1 (- deploy 130))",
          paramControlIds: { deploy: "intake#deploy" },
          affectedParts: ["intake/arm"],
          parentJointId: null,
        },
        {
          id: "intake/j-hopper",
          kind: "slide",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 1, 0],
          defaultValue: 0,
          driveExpr:
            "(let ((a (deg->rad (* -1 (- deploy 130))))) (+ 124.838713 (* 146.64208 (- (* 0.240079 (sin a)) (cos a))) (* 90.817561 (+ (* 0.240079 (cos a)) (sin a)))))",
          paramControlIds: { deploy: "intake#deploy" },
          affectedParts: ["intake/hopper"],
          parentJointId: null,
        },
      ],
    };
    const climb: InkJointDescriptor = {
      ...BASE,
      id: "climber#climb",
      name: "climb",
      label: "Climb",
      subsystem: "Climber",
      kind: "slide",
      controlKind: "bounded",
      defaultValue: 0,
      limits: [0, 200],
      affectedParts: ["climber/hook", "climber/spool"],
      coupledJoints: [
        {
          id: "climber/j-hook",
          kind: "slide",
          worldOrigin: [0, 0, 0],
          worldAxis: [0, 0, 1],
          defaultValue: 0,
          driveExpr: "climb",
          paramControlIds: { climb: "climber#climb" },
          affectedParts: ["climber/hook"],
          parentJointId: null,
        },
        {
          id: "climber/j-spool",
          kind: "turn",
          worldOrigin: [0, 0, 0],
          worldAxis: [1, 0, 0],
          defaultValue: 0,
          driveExpr: "(* 3 climb)",
          paramControlIds: { climb: "climber#climb" },
          affectedParts: ["climber/spool"],
          parentJointId: null,
        },
      ],
    };

    // A slide control with a coupled turning spool still reports that rotation preview is unavailable.
    using _climbOnly = loadScene([climb]);
    await using panel = await render(<InkJointControlsPanel />);
    await panel.getByRole("button", { name: "Controls" }).click();
    await expect.element(page.getByText("Rotation preview unavailable")).toBeVisible();

    const { refs, latest } = transformViewport();
    await using _controller = await render(<JointsController refs={refs} />);
    using _scene = loadScene([deploy]);
    const store = useInkViewerStore.getState();
    store.setJointRotationLive(true);

    // Move ONE slider (`Deploy`) to 0° -> arm turns +130° AND hopper slides its exact pin-in-slot delta together.
    store.setJointValue("intake#deploy", 0);
    const hopperAt = (d: number) => {
      const r = (-1 * (d - 130) * Math.PI) / 180;
      return (
        124.838713 +
        146.64208 * (0.240079 * Math.sin(r) - Math.cos(r)) +
        90.817561 * (0.240079 * Math.cos(r) + Math.sin(r))
      );
    };
    const aRad = (130 * Math.PI) / 180;
    const expectedHopperDelta = hopperAt(0) - hopperAt(130);
    expectPoint(placed(latest("intake/arm"), [10, 0, 0]), [
      10 * Math.cos(aRad),
      10 * Math.sin(aRad),
      0,
    ]);
    expectPoint(placed(latest("intake/hopper"), [0, 0, 0]), [0, expectedHopperDelta, 0]);
  });
});

describe("stage keys with joint controls", () => {
  it("opens Motion with Space without playing or losing the manual pose", async () => {
    using _scene = loadScene([HOOD]);
    await using screen = await render(
      <div data-ink-stage-bounds="">
        <StageKeys />
        <InkMotionDock />
      </div>,
    );
    useInkViewerStore.getState().setJointValue("hood", 30);
    const toggle = screen.container.querySelector<HTMLButtonElement>(
      "[data-ink-motion-dock] > button",
    )!;
    toggle.focus();
    await userEvent.keyboard(" ");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const state = useInkViewerStore.getState();
    expect(state.motion.playing).toBe(false);
    expect(state.jointValues.hood).toBe(30);
  });

  it.each(["stage", "popover"] as const)(
    "stops drives on Space in the %s before playing the routine",
    async (location) => {
      using _scene = loadScene([HOOD, FLYWHEEL]);
      await using screen = await render(
        <>
          <StageKeys />
          {location === "popover" ? (
            <div role="dialog">
              <div data-thread-details-panel="popover">
                <InkMotionSection />
              </div>
            </div>
          ) : null}
        </>,
      );
      if (location === "popover") {
        (screen.getByRole("slider", { name: "Motion time" }).element() as HTMLInputElement).focus();
      }
      const store = useInkViewerStore.getState();
      store.setJointValue("hood", 30);
      store.toggleJointSpin("flywheel");

      await userEvent.keyboard(" ");
      let state = useInkViewerStore.getState();
      expect(state.jointSpins).toEqual({});
      expect(state.jointValues.hood).toBe(30);
      expect(state.motion.playing).toBe(false);

      await userEvent.keyboard(" ");
      state = useInkViewerStore.getState();
      expect(state.motion.playing).toBe(true);
      expect(state.jointValues).toEqual({});
    },
  );

  it("pauses the routine and running drives while Home or a modal covers the stage", async () => {
    using _scene = loadScene([FLYWHEEL]);
    await using screen = await render(<StageKeys />);
    const store = useInkViewerStore.getState();
    store.toggleMotionPlaying();
    expect(useInkViewerStore.getState().motion.playing).toBe(true);
    await screen.rerender(<StageKeys covered />);
    expect(useInkViewerStore.getState().motion.playing).toBe(false);

    await screen.rerender(<StageKeys />);
    store.toggleJointSpin("flywheel");
    expect(useInkViewerStore.getState().jointSpins).toEqual({ flywheel: true });
    await screen.rerender(<StageKeys covered />);
    expect(useInkViewerStore.getState().jointSpins).toEqual({});
  });

  it("leaves confirmation keys and composing input to their owners", async () => {
    using _scene = loadScene([]);
    useInkViewerStore.getState().setOpen(true);
    await using screen = await render(
      <>
        <StageKeys />
        <div role="alertdialog" aria-label="Delete">
          <button type="button">Cancel</button>
        </div>
      </>,
    );
    const cancel = screen.getByRole("button", { name: "Cancel" }).element() as HTMLButtonElement;
    cancel.focus();
    await userEvent.keyboard(" ");
    expect(useInkViewerStore.getState().motion.playing).toBe(false);
    await userEvent.keyboard("{Escape}");
    expect(useInkViewerStore.getState().open).toBe(true);
    await userEvent.keyboard("{Control>}.{/Control}");
    expect(useInkViewerStore.getState().open).toBe(true);
    await screen.rerender(<StageKeys />);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true }));
    expect(useInkViewerStore.getState().open).toBe(true);
    await screen.rerender(
      <>
        <StageKeys />
        <button type="button" data-popup-open="">
          Send
        </button>
        <div role="tooltip" data-slot="tooltip-popup">
          Send message
        </div>
      </>,
    );
    await userEvent.keyboard("{Control>}.{/Control}");
    expect(useInkViewerStore.getState().open).toBe(false);
  });

  it("redoes a markup undo and respects an editor's own history", async () => {
    using _scene = loadScene([]);
    await using screen = await render(
      <>
        <StageKeys />
        <input aria-label="Notes" />
      </>,
    );
    const marks = useInkMarkupStore.getState();
    marks.setActive(true);
    marks.addStroke(
      {
        tool: "draw",
        points: [
          [0, 0],
          [0.5, 0.5],
        ],
      },
      null,
    );
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(useInkMarkupStore.getState().strokes).toHaveLength(0);
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    expect(useInkMarkupStore.getState().strokes).toHaveLength(1);
    await userEvent.keyboard("{Control>}zy{/Control}");
    expect(useInkMarkupStore.getState().strokes).toHaveLength(1);
    await screen.getByRole("textbox").click();
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(useInkMarkupStore.getState().strokes).toHaveLength(1);
  });

  it("lets the visible Inspector handle Escape, including from drive buttons", async () => {
    using _scene = loadScene([FLYWHEEL]);
    await using screen = await render(
      <>
        <StageKeys />
        <InkMotionSection />
      </>,
    );
    const store = useInkViewerStore.getState();
    store.setOpen(true);
    store.setSceneVisible(true);
    store.setControlsOpen(true);

    await expect.element(screen.getByRole("region", { name: "Joint controls" })).toBeVisible();
    // A drawer changes nothing on the model, so it takes Escape only from inside itself.
    useInkMarkupStore.getState().setActive(true);
    await userEvent.keyboard("{Escape}");
    expect(useInkMarkupStore.getState().active).toBe(false);
    expect(useInkViewerStore.getState().controlsOpen).toBe(true);
    await expect.element(screen.getByRole("region", { name: "Joint controls" })).toBeVisible();

    await userEvent.keyboard("{Escape}");
    expect(useInkViewerStore.getState().controlsOpen).toBe(true);
    expect(useInkViewerStore.getState().open).toBe(true);

    // A running drive renames the disclosure "Controls · unchecked preview".
    const controls = screen.getByRole("button", { name: /^Controls/ });
    await screen.getByRole("button", { name: "Run Flywheel" }).click();
    await userEvent.keyboard("{Escape}");
    await expect.element(controls).toHaveFocus();
    expect(useInkViewerStore.getState().open).toBe(true);
    await controls.click();
    await screen.rerender(<StageKeys />);
    await userEvent.keyboard("{Escape}");
    // Escape never closes the viewer: that step left a confused user lost in the chat.
    expect(useInkViewerStore.getState().open).toBe(true);
  });
});
