import { describe, expect, it, vi } from "vite-plus/test";

import "../index.css";
import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { InkPartsSurface } from "./InkPartsSurface";
import { usePartInspection } from "./InkViewerOverlay";
import { makeBomReport, seedProcurementStore } from "./testHelpers";
import { useInkProcurementStore } from "./useInkProcurement";
import { WebGpuPlayer, type PartOverride } from "./vendor/ink-viewport.js";
import { createInkStageActions } from "./viewer/stageActions";
import type { InkStageRefs } from "./viewer/types";
import { useInkViewerStore } from "./viewer/viewerStore";

const paths = [
  "root/frame",
  "root/motor/rotor",
  "root/motor/stator",
  "root/screw-a",
  "root/screw-b",
];

function setup() {
  const report = makeBomReport({
    print_3d: [
      ...Array.from({ length: 10 }, (_, i) => makePart(`Cover ${i}`, [`root/cover-${i}`])),
      { ...makePart("Duplicate", ["root/first"]), id: "a", line_id: "first" },
      { ...makePart("Duplicate", ["root/second"]), id: "b", line_id: "second" },
      makePart("Motor", ["root/motor/(rotor stator)"]),
      makePart("Screw", ["root/screw-a", "root/screw-b"]),
    ],
  });
  const offline = seedProcurementStore({
    setState: (state) => useInkProcurementStore.setState(state),
    report,
    stubGlobal,
  });
  // Use the shipped player for path resolution, selection, focus and override expansion.
  // Replace only camera motion and the GPU writes with observations.
  // The camera: a part's focus lands it close, and a stage pose command moves it at once.
  const camera = { eye: [100, 100, 100], center: [0, 0, 0] };
  const focusInstances = vi.fn((_indices: number[]) => {
    camera.eye = [10, 10, 10];
    camera.center = [1, 1, 1];
    return true;
  });
  const setCameraPose = vi.fn((eye: number[], target: number[]) => {
    camera.eye = [...eye];
    camera.center = [...target];
  });
  const selectInstances = vi.fn();
  const setOverrides = vi.fn((entries: Iterable<[number, PartOverride]>) => new Map(entries));
  const clearOverrides = vi.fn();
  const player = Object.assign(Object.create(WebGpuPlayer.prototype), {
    state: {
      bundle: { manifest: { instances: paths.map((path) => ({ path })) } },
      setOverrides,
      clearOverrides,
    },
    focusInstances,
    selectInstances,
    overridesChanged: vi.fn(),
    getCameraState: () => ({ eye: camera.eye, center: camera.center }),
  }) as WebGpuPlayer;
  const refs = {
    viewportRef: {
      current: {
        player,
        focusPart: player.focusPart.bind(player),
        selectPart: player.selectPart.bind(player),
        setPartOverrides: player.setPartOverrides.bind(player),
        clearPartOverrides: player.clearPartOverrides.bind(player),
        setCameraPose,
      },
    },
    loadedBundleKeyRef: { current: "engine:1" },
    visualOverridesRef: { current: null },
    jointOverridesRef: { current: new Map() },
  } as unknown as InkStageRefs;
  const actions = createInkStageActions({
    refs,
    isDisposed: () => false,
    setStageError: vi.fn(),
    clearOverlayError: vi.fn(),
    registerOverlayJob: vi.fn(),
    verifyUnsupportedRef: { current: false },
    postSelection: vi.fn(),
    syncCamera: vi.fn(),
  });
  const previous = useInkViewerStore.getState();
  previous.setActions(actions);
  function Panel({ bundle = "engine:1" }: { bundle?: string | null }) {
    usePartInspection(refs, bundle, 1);
    return (
      <div className="flex flex-col" style={{ width: "24rem", height: "20rem" }}>
        <InkPartsSurface />
      </div>
    );
  }
  return {
    Panel,
    refs,
    focusInstances,
    selectInstances,
    setOverrides,
    clearOverrides,
    camera,
    setCameraPose,
    [Symbol.dispose]() {
      useInkViewerStore.setState(previous);
      offline[Symbol.dispose]();
    },
  };
}

function makePart(name: string, instance_paths: string[]) {
  return {
    id: name,
    name,
    instance_paths,
    quantity: instance_paths.length,
    material: "PETG",
    material_inferred: false,
    envelope_mm: [10, 20, 30] as const,
    estimation_assumptions: "",
    classification_reason: "",
  };
}

describe("Part detail in the viewer", () => {
  it("reveals a picked body, focuses the group, and restores the assembly on Back and close", async () => {
    using stage = setup();
    const { Panel } = stage;
    await using screen = await render(<Panel />);
    const viewer = useInkViewerStore.getState();
    const motor = screen.getByRole("button", { name: "Details for Motor" });
    const list = motor.element().closest('[data-slot="scroll-area-viewport"]')!;
    expect(motor.element().getBoundingClientRect().top).toBeGreaterThan(
      list.getBoundingClientRect().bottom,
    );
    viewer.setSelectedPart({ part: paths[2]!, instance: 2 });
    await expect.element(motor).toHaveAttribute("data-part-selected", "true");
    await expect.poll(() => list.scrollTop).toBeGreaterThan(0);
    expect(document.activeElement).not.toBe(motor.element());
    await motor.click();
    expect(stage.focusInstances.mock.calls[0]?.[0]).toEqual([1, 2]);
    expect(stage.selectInstances).toHaveBeenCalledWith([1, 2]);
    expect(stage.setOverrides.mock.results.at(-1)?.value).toEqual(
      new Map([
        [0, { ghost: true }],
        [1, { ghost: false }],
        [2, { ghost: false }],
        [3, { ghost: true }],
        [4, { ghost: true }],
      ]),
    );
    expect(useInkViewerStore.getState().selectedPart?.part).toBe("root/motor");
    await screen.getByRole("button", { name: "Parts" }).click();
    expect(stage.clearOverrides).toHaveBeenCalledTimes(1);
    await expect.element(motor).toHaveAttribute("data-part-selected", "true");
    viewer.setSelectedPart(null);
    await expect.element(motor).not.toHaveAttribute("data-part-selected");
    viewer.setSelectedPart({ part: paths[4]!, instance: 4 });
    const screw = screen.getByRole("button", { name: "Details for Screw" });
    await expect.element(screw).toHaveAttribute("data-part-selected", "true");
    await screw.click();
    expect(stage.selectInstances).toHaveBeenLastCalledWith([4]);
    await screen.unmount();
    expect(stage.clearOverrides).toHaveBeenCalledTimes(2);
  });

  it("flies back to the view it left when the detail closes, unless the person moved the camera", async () => {
    using stage = setup();
    const { Panel, camera } = stage;
    await using screen = await render(<Panel />);
    using _timers = fakeTimers();
    const press = (name: string | RegExp) =>
      act(() => (screen.getByRole("button", { name }).element() as HTMLElement).click());
    const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));
    await press("Details for Screw");
    expect(camera.eye).toEqual([10, 10, 10]);
    // Stepping to the other placement keeps the way home, and does not fly there in between.
    await press(/Show next in 3D/);
    await tick(1);
    expect(stage.setCameraPose).not.toHaveBeenCalled();
    await press("Parts");
    await tick(1);
    expect(camera).toEqual({ eye: [100, 100, 100], center: [0, 0, 0] });
    expect(stage.setCameraPose).toHaveBeenCalledOnce();

    // A rebuild under the open detail: no bounce while it downloads, and the same way home after.
    await press("Details for Screw");
    await tick(500);
    await act(() => screen.rerender(<Panel bundle={null} />));
    await tick(500);
    expect(stage.setCameraPose).toHaveBeenCalledOnce();
    expect(camera.eye).toEqual([10, 10, 10]);
    stage.refs.loadedBundleKeyRef.current = "engine:2";
    await act(() => screen.rerender(<Panel bundle="engine:2" />));
    await tick(500);
    await press("Parts");
    await tick(1);
    expect(camera).toEqual({ eye: [100, 100, 100], center: [0, 0, 0] });
    expect(stage.setCameraPose).toHaveBeenCalledTimes(2);

    // The person orbits after the flight lands: closing leaves the camera where they put it.
    await press("Details for Motor");
    await tick(500);
    camera.eye = [20, 5, 5];
    await press("Parts");
    await tick(500);
    expect(camera.eye).toEqual([20, 5, 5]);
    expect(stage.setCameraPose).toHaveBeenCalledTimes(2);
  });

  it("keeps a posed child solid and restores the joint pose without the inspection", async () => {
    using stage = setup();
    const { Panel } = stage;
    const pose = { offset: [1, 2, 3] as [number, number, number] };
    stage.refs.jointOverridesRef.current = new Map([["root/motor/rotor", pose]]);
    await using screen = await render(<Panel />);
    await screen.getByRole("button", { name: "Details for Motor" }).click();
    expect(stage.setOverrides.mock.results.at(-1)?.value.get(1)).toEqual({ ...pose, ghost: false });
    await screen.getByRole("button", { name: "Parts" }).click();
    expect(stage.setOverrides.mock.results.at(-1)?.value).toEqual(new Map([[1, pose]]));
    expect(stage.clearOverrides).not.toHaveBeenCalled();
  });

  it("follows the placement when different lines have the same display name", async () => {
    using stage = setup();
    const { Panel } = stage;
    await using screen = await render(<Panel />);
    useInkViewerStore.getState().setSelectedPart({ part: "root/second" });
    const selected = () =>
      screen.container.querySelector<HTMLElement>("[data-part-selected=true]")?.dataset.partId;
    await expect.poll(selected).toBe("second");
    await screen.getByRole("button", { name: "Spreadsheet" }).click();
    await expect.poll(selected).toBe("second");
  });

  it("leaves a miss alone, waits for the bundle, and removes ghosting on model change", async () => {
    using stage = setup();
    const { Panel } = stage;
    await using screen = await render(<Panel />);
    await screen.getByRole("button", { name: "Details for Cover 0" }).click();
    expect(stage.setOverrides).not.toHaveBeenCalled();
    expect(stage.selectInstances).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Parts" }).click();
    await screen.rerender(<Panel bundle={null} />);
    await screen.getByRole("button", { name: "Details for Motor" }).click();
    expect(stage.focusInstances).not.toHaveBeenCalled();
    await screen.rerender(<Panel />);
    await expect.poll(() => stage.setOverrides.mock.calls.length).toBe(1);
    await screen.rerender(<Panel bundle="engine:2" />);
    await expect.poll(() => stage.clearOverrides.mock.calls.length).toBe(1);
    expect(stage.setOverrides).toHaveBeenCalledTimes(1);
  });
});
