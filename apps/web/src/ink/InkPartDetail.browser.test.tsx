import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../index.css";
import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { selectedIndices } from "./inkMeasure.logic";
import { InkPartsSurface } from "./InkPartsSurface";
import { usePartInspection } from "./InkViewerOverlay";
import { makeBomReport, seedProcurementStore } from "./testHelpers";
import { useInkProcurementStore } from "./useInkProcurement";
import { WebGpuPlayer, type PartOverride } from "./vendor/ink-viewport.js";
import { InkStageFrameProbe } from "./viewer/stageFrame";
import { makeTestStage } from "./viewer/stageTestHelpers";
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
  const camera = { eye: [100, 100, 100], center: [0, 0, 0], whole: false };
  const fitView = vi.fn();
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
  const instances = paths.map((path) => ({ path, body: 0 }));
  const bodies = [{ bounds_lo: [-1, -1, -1], bounds_hi: [1, 1, 1] }];
  const player = Object.assign(Object.create(WebGpuPlayer.prototype), {
    state: {
      bundle: { manifest: { instances, bodies } },
      instances,
      shown: [0],
      drawnAs: (index: number) => [index],
      xf: paths.flatMap(() => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]),
      setOverrides,
      clearOverrides,
      carriedWires: () => [],
    },
    focusInstances,
    selectInstances,
    overridesChanged: vi.fn(),
    getCameraState: () => ({ ...camera, yaw: 0, pitch: 0 }),
    flyTo: ({ eye, center }: typeof camera) => setCameraPose(eye, center),
    fitView,
  }) as WebGpuPlayer;
  const { refs, actions } = makeTestStage(
    {
      player,
      focusPart: player.focusPart.bind(player),
      selectPart: player.selectPart.bind(player),
      selectInstances,
      setPartOverrides: player.setPartOverrides.bind(player),
      clearPartOverrides: player.clearPartOverrides.bind(player),
      setCameraPose,
    },
    "engine:1",
  );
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
    instances,
    refs,
    focusInstances,
    selectInstances,
    setOverrides,
    clearOverrides,
    camera,
    setCameraPose,
    fitView,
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
  it("never switches Show in 3D to a similarly named replacement during an edit", async () => {
    using stage = setup();
    const { Panel } = stage;
    await using screen = await render(<Panel />);
    await screen.getByRole("button", { name: "Details for Screw" }).click();
    await screen.getByRole("button", { name: "Show in 3D" }).click();
    expect(useInkViewerStore.getState().inspected?.paths).toEqual(["root/screw-a"]);
    await act(() => useInkProcurementStore.getState().retireRevision({ keepParts: true }));
    await screen.rerender(<Panel bundle={null} />);
    stage.instances[3]!.path = "root/screw-a2";
    stage.refs.loadedBundleKeyRef.current = "engine:2";
    await screen.rerender(<Panel bundle="engine:2" />);
    const { inspected, selectedParts } = useInkViewerStore.getState();
    expect(inspected).toBeNull();
    expect(stage.focusInstances).toHaveBeenCalledOnce();
    // The selection can outlive the open detail. It must not outline the replacement either.
    expect(selectedIndices(stage.refs.viewportRef.current!.player, selectedParts)).toEqual([]);
  });

  it("only fits and slices the current BOM body and retires its slice when that body changes", async () => {
    const viewer = useInkViewerStore.getState();
    const procurement = useInkProcurementStore.getState();
    const target = { projectId: "demo" };
    const report = (id: string, material = "PETG") =>
      makeBomReport({
        print_3d: [{ ...makePart("arm", ["root/arm"]), line_id: "arm-1", id, material }],
      });
    const previous = report("custom:old.arm");
    const requests: unknown[] = [];
    using _offline = stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.includes("/bom?")) return Response.json({ report: previous });
      if (!url.includes("/print/")) return Response.json({});
      const action = url.split("/").at(-1);
      requests.push({ action, ...JSON.parse(String(init?.body)) });
      return Response.json(
        action === "fit-part"
          ? { bed_fit: true, bed_mm: [200, 200, 200], part_mm: [20, 20, 20] }
          : { filename: "arm.gcode", warnings: [], risks: {} },
      );
    });
    try {
      useInkViewerStore.setState({
        activeTarget: target,
        engineState: { fileAbs: "/demo.ink", bundleRevision: 2 },
      });
      useInkProcurementStore.setState({
        target,
        revision: 1,
        bom: { status: "ready", value: previous },
        partKey: "arm-1",
        plan: { status: "idle" },
      });
      await using screen = await render(<InkPartsSurface />);
      await screen.getByRole("button", { name: "Print", exact: true }).click();
      await act(() =>
        useInkProcurementStore.setState({ revision: 2, bom: { status: "loading", previous } }),
      );
      const ready = (id: string, material?: string) =>
        act(() =>
          useInkProcurementStore.setState({
            bom: { status: "ready", value: report(id, material) },
          }),
        );
      await ready("custom:arm", "TPU");
      await expect.element(screen.getByText(/requires PLA, PETG or ABS/)).toBeVisible();
      const arm = report("custom:arm").print_3d[0]!;
      await act(() =>
        useInkProcurementStore.setState({
          bom: {
            status: "ready",
            value: makeBomReport({ print_3d: [arm, { ...arm, line_id: "arm-2" }] }),
          },
        }),
      );
      await expect.element(screen.getByText(/no unique printable body/)).toBeVisible();
      expect(requests).toEqual([]);
      await ready("custom:left.arm");
      await screen.getByRole("button", { name: "Slice", exact: true }).click();
      const download = screen.getByRole("button", { name: "Download G-code" });
      await expect.element(download).toBeVisible();
      await ready("custom:right.arm");
      await expect.element(screen.getByText("Fits bed")).toBeVisible();
      expect(download.query()).toBeNull();
      expect(requests).toMatchObject([
        { action: "fit-part", part: "left.arm", revision: 2 },
        { action: "slice-part", part: "left.arm", revision: 2, material: "petg" },
        { action: "fit-part", part: "right.arm", revision: 2 },
      ]);
    } finally {
      useInkViewerStore.setState(viewer);
      useInkProcurementStore.setState(procurement);
    }
  });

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
    expect(stage.focusInstances).not.toHaveBeenCalled();
    expect(useInkViewerStore.getState().selectedPart?.part).toBe(paths[2]);
    expect(useInkViewerStore.getState().inspected?.paths).toEqual(paths.slice(1, 3));
    await screen.getByRole("button", { name: "Show in 3D" }).click();
    expect(stage.focusInstances.mock.calls[0]?.[0]).toEqual([1, 2]);
    expect(stage.selectInstances).toHaveBeenCalledWith([1, 2]);
    expect(stage.setOverrides.mock.results.at(-1)?.value).toEqual(
      new Map([
        [0, { ghost: true, shellContext: true }],
        [1, { ghost: false }],
        [2, { ghost: false }],
        [3, { ghost: true, shellContext: true }],
        [4, { ghost: true, shellContext: true }],
      ]),
    );
    expect(useInkViewerStore.getState().selectedPart?.part).toBe("root/motor");
    await screen.getByRole("button", { name: "Parts" }).click();
    expect(stage.clearOverrides).toHaveBeenCalledTimes(2);
    await expect.element(motor).toHaveAttribute("data-part-selected", "true");
    viewer.setSelectedPart(null);
    await expect.element(motor).not.toHaveAttribute("data-part-selected");
    viewer.setSelectedPart({ part: paths[4]!, instance: 4 });
    const screw = screen.getByRole("button", { name: "Details for Screw" });
    await expect.element(screw).toHaveAttribute("data-part-selected", "true");
    await screw.click();
    expect(useInkViewerStore.getState().inspected?.paths).toEqual(paths.slice(3));
    await screen.getByRole("button", { name: "Show in 3D" }).click();
    expect(stage.selectInstances).toHaveBeenLastCalledWith([4]);
    await screen.unmount();
    expect(stage.clearOverrides).toHaveBeenCalledTimes(4);
  });

  it("slides only a covered highlight clear of Parts and yields to a pan before Back", async () => {
    await page.viewport(1100, 780);
    using stage = setup();
    const { Panel, camera } = stage;
    camera.eye = [100, -20, 0];
    const stageWithParts = (bundle: string | null) => (
      <>
        <div className="pointer-events-none fixed inset-y-0 left-[408px] right-[360px]">
          <InkStageFrameProbe bottomOffsetPx={20} />
        </div>
        <Panel bundle={bundle} />
      </>
    );
    await using screen = await render(stageWithParts("engine:1"));
    using _timers = fakeTimers();
    const press = async (name: string) => {
      await act(() => (screen.getByRole("button", { name }).element() as HTMLElement).click());
      await act(() => vi.advanceTimersByTime(1));
    };
    await press("Details for Motor");
    // Looking down -X, the origin started at x=841 behind Parts. The lane centers on x=574.
    expect(camera.eye[1]).toBeCloseTo((-24 * 200 * Math.tan(Math.PI / 12)) / 780, 1);
    expect(camera.eye[0]).toBe(100);
    expect(stage.focusInstances).not.toHaveBeenCalled();
    const preview = camera.eye;
    await act(() => screen.rerender(stageWithParts(null)));
    await act(() => vi.advanceTimersByTime(500));
    expect(camera.eye).toEqual(preview);
    stage.refs.loadedBundleKeyRef.current = "engine:2";
    await act(() => screen.rerender(stageWithParts("engine:2")));
    expect(stage.setCameraPose).toHaveBeenCalledOnce();
    await press("Show in 3D");
    expect(camera.eye).toEqual([10, 10, 10]);
    await press("Back to assembly");
    expect(camera.eye).toEqual(preview);
    await press("Parts");
    expect(camera.eye).toEqual([100, -20, 0]);

    // A view chosen during the highlight becomes the way back from the close-up.
    await press("Details for Motor");
    camera.eye = [100, 2, 0];
    await press("Show in 3D");
    await press("Back to assembly");
    expect(camera.eye).toEqual([100, 2, 0]);
    await press("Parts");
    await press("Details for Motor");
    expect(camera.eye).toEqual([100, 2, 0]);

    // A refreshed bill must respect a pan, but choosing a different part reveals it.
    camera.eye = [100, -20, 0];
    await act(() => useInkProcurementStore.setState(({ bom }) => ({ bom: structuredClone(bom) })));
    expect(camera.eye).toEqual([100, -20, 0]);
    await act(() => useInkViewerStore.getState().setSelectedPart({ part: paths[3]!, instance: 3 }));
    expect(camera.eye).toEqual(preview);
    await press("Parts");
    expect(camera.eye).toEqual([100, -20, 0]);
  });

  it("keeps a chosen view as the bill widens a pick, steps from a turned close-up, and clears an opening panel", async () => {
    await page.viewport(1100, 780);
    using stage = setup();
    const { Panel, camera } = stage;
    const covered = [100, -20, 0];
    camera.eye = covered;
    const withParts = (right: number) => (
      <>
        <div className="pointer-events-none fixed inset-y-0 left-[408px]" style={{ right }}>
          <InkStageFrameProbe bottomOffsetPx={20} />
        </div>
        <Panel />
      </>
    );
    await using screen = await render(withParts(0));
    const press = (name: string) =>
      act(() => (screen.getByRole("button", { name }).element() as HTMLElement).click());
    // Inspect opens Parts over the part it shows.
    await press("Details for Screw");
    expect(camera.eye).toEqual(covered);
    await screen.rerender(withParts(360));
    await vi.waitFor(() => expect(camera.eye[1]).toBeCloseTo(-1.65, 1));
    const shown = camera.eye;
    await press("Show in 3D");
    camera.eye = [12, 9, 10];
    await press("Show next in 3D 1 of 2");
    await press("Back to assembly");
    expect(camera.eye).toEqual(shown);
    await press("Parts");
    await vi.waitFor(() => expect(camera.eye).toEqual(covered));

    // One placement picked before the bill becomes its whole line when the bill arrives.
    const { inspectParts } = useInkViewerStore.getState();
    const leavePick = inspectParts!(["root/screw-a"], "Screw a")!;
    camera.eye = covered;
    leavePick();
    const leaveLine = inspectParts!(["root/screw-a", "root/screw-b"], "Screw")!;
    expect(camera.eye).toEqual(covered);
    leaveLine();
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
    await press("Show in 3D");
    expect(camera.eye).toEqual([10, 10, 10]);
    // Stepping to the other placement keeps the way home, and does not fly there in between.
    await press(/Show next in 3D/);
    await tick(1);
    expect(stage.setCameraPose).not.toHaveBeenCalled();
    await press("Parts");
    await tick(1);
    expect(camera).toEqual({ eye: [100, 100, 100], center: [0, 0, 0], whole: false });
    expect(stage.setCameraPose).toHaveBeenCalledOnce();

    // A rebuild under the open detail: no bounce while it downloads, and the same way home after.
    await press("Details for Screw");
    await press("Show in 3D");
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
    expect(camera).toEqual({ eye: [100, 100, 100], center: [0, 0, 0], whole: false });
    expect(stage.setCameraPose).toHaveBeenCalledTimes(2);

    // The person orbits after the flight lands: closing leaves the camera where they put it.
    await press("Details for Motor");
    await press("Show in 3D");
    await tick(500);
    camera.eye = [20, 5, 5];
    // A background BOM reload replaces the placement list without changing the model.
    await act(() => useInkProcurementStore.setState(({ bom }) => ({ bom: structuredClone(bom) })));
    await tick(500);
    expect(camera.eye).toEqual([20, 5, 5]);
    await press("Parts");
    await tick(500);
    expect(camera.eye).toEqual([20, 5, 5]);
    expect(stage.setCameraPose).toHaveBeenCalledTimes(2);

    // Away from the whole model, home is the whole model again, in the room there is by then.
    camera.whole = true;
    await press("Details for Motor");
    await press("Show in 3D");
    camera.whole = false;
    await tick(500);
    await press("Parts");
    await tick(1);
    expect(stage.fitView).toHaveBeenCalledOnce();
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
    await screen.getByRole("button", { name: "Parts list" }).click();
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
