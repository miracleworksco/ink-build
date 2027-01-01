import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../../index.css";
import { act, render, stubGlobal } from "../../../test/render";
import { InkPartsSurface } from "../InkPartsSurface";
import { makeBomReport } from "../testHelpers";
import { useInkProcurementStore } from "../useInkProcurement";
import { useViewerEscape } from "../viewer/useViewerEscape";
import { useInkViewerStore } from "../viewer/viewerStore";
import { InkPrintPanel } from "./InkPrintPanel";

const button = (name: string) => page.getByRole("button", { name, exact: true });
const printViewport = () =>
  page
    .getByRole("dialog", { name: "Print" })
    .element()
    .querySelector<HTMLElement>('[data-slot="popover-viewport"]')!;
const picker = (name: string) => page.getByRole("combobox", { name, exact: true });
const printer = { id: "Studio-01", driver: "octoprint", machine: "prusa", material: "petg" };
const job = "12345678abcdef01";
const summary = {
  layer_count: 120,
  estimated_time_s: 2841.7671398359284,
  filament_length_mm: 8475.082650000337,
  filament_mass_g: 25.8889026170652,
};

function setup(initial: "empty" | "idle" | "printing" | "offline", material = printer.material) {
  const original = useInkViewerStore.getState();
  const procurement = useInkProcurementStore.getState();
  useInkViewerStore.setState({
    activeTarget: { projectId: "demo" },
    sceneVisible: true,
    open: true,
    engineState: {
      instanceId: "test",
      fileAbs: "/design/flange.ink",
      bundleRevision: 1,
      modelName: "Drive flange",
    },
  });
  useInkProcurementStore.setState({
    target: { projectId: "demo" },
    revision: 1,
    bom: { status: "ready", value: makeBomReport() },
    plan: {
      status: "unavailable",
      unavailable: { available: false, reason: "plugin-missing", plugin: "buy", hint: "" },
    },
  });
  let mode: string = initial;
  const calls: { action: string; body: Record<string, unknown> }[] = [];
  const streams: AbortSignal[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array>;
  function sample(state: string, id = job) {
    const reading = {
      state,
      ...(["printing", "paused", "attention"].includes(state)
        ? { job: id, progress_pct: 64, nozzle_c: 237.5, bed_c: 80 }
        : {}),
    };
    stream.enqueue(new TextEncoder().encode("data: " + JSON.stringify(reading) + "\n\n"));
  }
  const fetchStub = stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const prefix = "/api/ink/p/demo/print/";
    if (!url.startsWith(prefix)) return new Response("{}", { status: 404 });
    const action = url.slice(prefix.length);
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ action, body });
    switch (action) {
      case "printers":
        return initial === "offline"
          ? Response.json({ error: "Service offline" }, { status: 503 })
          : Response.json(initial === "empty" ? [] : [{ ...printer, material }]);
      case "discover":
        return Response.json([{ driver: "moonraker", host: "bench.local", port: 7125 }]);
      case "fit-part":
      case "fit":
        return Response.json({
          bed_fit: body.machine !== "a1",
          part_mm: [78, 78, 24],
          bed_mm: [250, 220, 270],
        });
      case "slice-part":
      case "slice":
        return Response.json({
          id: "slice",
          summary,
          filename: body.machine === "x2d" ? "drive.gcode.3mf" : "drive.gcode",
          risks: {},
          warnings: [],
          wholeModel: !body.part && !useInkViewerStore.getState().engineState?.target,
        });
      case "queue":
        return Response.json(
          mode === "idle"
            ? []
            : [
                {
                  ...printer,
                  id: job,
                  part_name: "Drive flange",
                  state: mode,
                  summary,
                  risk_counts: {},
                  warnings: [],
                },
              ],
        );
      case "events?printer=Studio-01":
        if (init?.signal) streams.push(init.signal);
        return new Response(
          new ReadableStream({
            start(controller) {
              stream = controller;
              sample(mode);
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      case "submit":
        mode = "queued";
        break;
      case "upload":
        mode = "uploaded";
        break;
      case "start":
        mode = "submitted";
        break;
    }
    return Response.json({});
  });
  return {
    sample,
    calls,
    streams,
    [Symbol.dispose]() {
      fetchStub[Symbol.dispose]();
      useInkViewerStore.setState(original);
      useInkProcurementStore.setState(procurement);
    },
  };
}

function Stage() {
  useViewerEscape(true);
  return (
    <div className="fixed inset-0 bg-background text-foreground">
      <div
        data-right-panel-surface-content=""
        className="absolute end-0 top-12 bottom-0 flex w-96 max-w-full flex-col"
      >
        <InkPartsSurface />
      </div>
      <div className="fixed inset-x-0 bottom-0 h-36" data-composer="" />
    </div>
  );
}
async function open() {
  await page.getByRole("button", { name: "Parts list" }).click();
  await button("Print").click();
  await expect.element(page.getByText("Fits bed")).toBeVisible();
  await expect.element(page.getByText("78 × 78 × 24 mm")).toBeVisible();
}

it("checks fit, changes settings, expires old results and slices without a running service", async () => {
  using device = setup("offline");
  await using _view = await render(<Stage />);
  await open();
  await expect.element(page.getByText("Service offline")).toBeVisible();
  await picker("Machine").selectOptions("a1");
  await expect.element(page.getByText("Exceeds bed")).toBeVisible();
  await expect.element(button("Slice")).toBeDisabled();
  await picker("Machine").selectOptions("x2d");
  await picker("Profile").selectOptions("fine");
  await button("Slice").click();
  await expect.element(button("Download 3MF")).toBeVisible();
  expect(device.calls.at(-1)?.body).toMatchObject({ machine: "x2d", intent: "fine", revision: 1 });
  await picker("Material").selectOptions("abs");
  expect(button("Download 3MF").query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Print")).toHaveFocus();
  await expect.poll(() => page.getByRole("dialog").query()).toBeNull();
});

function arm(id: string, material: string) {
  return {
    id,
    name: "arm",
    material,
    quantity: 1,
    material_inferred: false,
    envelope_mm: [10, 20, 30] as const,
    estimation_assumptions: "",
    classification_reason: "",
  };
}

it("keeps focus on the same body when identically named parts change order", async () => {
  using _device = setup("offline");
  const left = arm("custom:left.arm", "PETG");
  const right = arm("custom:right.arm", "ABS");
  const show = (...print_3d: ReturnType<typeof arm>[]) =>
    act(() =>
      useInkProcurementStore.setState({
        bom: { status: "ready", value: makeBomReport({ print_3d }) },
      }),
    );
  await show(left, right);
  await using view = await render(<Stage />);
  for (const layout of ["By vendor", "Parts list"]) {
    await button(layout).click();
    const first = () => view.container.querySelector<HTMLElement>("[data-part-open]")!;
    first().focus();
    const focused = document.activeElement;
    await show(right, left);
    expect(first().dataset.partId).toBe(right.id);
    expect(document.activeElement).toBe(focused);
    expect(focused?.getAttribute("data-part-id")).toBe(left.id);
    await show(left, right);
  }
});

it("uses exact body IDs and each material even when three parts share a display name", async () => {
  using device = setup("offline");
  const value = makeBomReport({
    print_3d: [
      arm("custom:left.arm", "PETG"),
      arm("custom:right.arm", "ABS"),
      arm("custom:arm", "PLA"),
    ],
  });
  useInkProcurementStore.setState({ bom: { status: "ready", value } });
  await using _view = await render(<Stage />);
  await open();
  await button("Slice").click();
  await expect.element(page.getByRole("button", { name: "Download G-code" })).toBeVisible();
  expect(device.calls.find(({ action }) => action === "fit-part")?.body.part).toBe("left.arm");
  expect(device.calls.find(({ action }) => action === "slice-part")?.body).toMatchObject({
    part: "left.arm",
    material: "petg",
  });
  await picker("Part").selectOptions("right.arm");
  expect(button("Download G-code").query()).toBeNull();
  await button("Slice").click();
  await expect.element(button("Download G-code")).toBeVisible();
  expect(device.calls.filter(({ action }) => action === "slice-part").at(-1)?.body).toMatchObject({
    part: "right.arm",
    material: "abs",
  });
  // The assembly stays one explicit choice away.
  await picker("Part").selectOptions("");
  await button("Slice").click();
  await vi.waitFor(() => {
    const whole = device.calls.find(({ action }) => action === "slice");
    expect(whole?.body).toMatchObject({ model: "/design/flange.ink" });
    expect(whole?.body).not.toHaveProperty("part");
  });
});

it("fits and slices a second placement using its row's print target and never the reflected hand", async () => {
  using device = setup("offline");
  const normal = {
    ...arm("custom:root/reflected", "PETG"),
    quantity: 2,
    instance_paths: ["root/normal", "root/normal-2"],
    cad: { target: "root/normal" },
  };
  const mirror = {
    ...arm("mirror:root/reflected", "ABS"),
    instance_paths: ["root/reflected"],
    cad: null,
  };
  const report = makeBomReport({ print_3d: [normal, mirror] });
  const view = (target: string, value = report) =>
    act(() => {
      useInkViewerStore.setState((s) => ({ engineState: { ...s.engineState, target } }));
      useInkProcurementStore.setState({
        partsOutdated: false,
        revision: 1,
        bom: { status: "ready", value },
      });
    });
  await view("root/reflected");
  await using _view = await render(<InkPrintPanel />);
  await button("Print").click();
  await expect.element(page.getByText(/no unique printable body/)).toBeVisible();
  expect(button("Slice").query()).toBeNull();
  expect(device.calls.some(({ action }) => action.startsWith("fit"))).toBe(false);

  await view("root/normal-2");
  await expect.element(page.getByText("Fits bed")).toBeVisible();
  await button("Slice").click();
  await expect.element(button("Download G-code")).toBeVisible();

  const other = { ...arm("custom:other", "PLA"), instance_paths: ["root/normal-2"] };
  await view("root/normal-2", makeBomReport({ print_3d: [normal, other] }));
  await expect.element(page.getByText(/no unique printable body/)).toBeVisible();
  expect(button("Download G-code").query()).toBeNull();
  expect(button("Slice").query()).toBeNull();

  await view("root", makeBomReport({ print_3d: [mirror, other, other, normal] }));
  await expect.element(picker("Part")).toHaveValue("root/normal");
  const select = picker("Part").element() as HTMLSelectElement;
  expect(Array.from(select.options, (option) => option.value)).toEqual(["root/normal", ""]);
  await expect.element(page.getByText("Fits bed")).toBeVisible();

  await view("root", makeBomReport({ total_placed_instances: 1, print_3d: [mirror] }));
  await expect.element(page.getByText(/no unique printable body/)).toBeVisible();
  expect(button("Slice").query()).toBeNull();
  expect(device.calls.filter(({ action }) => /^(fit|slice)/.test(action))).toMatchObject([
    { action: "fit-part", body: { part: "root/normal" } },
    { action: "slice-part", body: { part: "root/normal", material: "petg" } },
    { action: "fit-part", body: { part: "root/normal" } },
  ]);
});

it("keeps the local print queue live across failed builds, empty projects and missing revisions", async () => {
  using device = setup("printing");
  using _confirm = stubGlobal("confirm", () => true);
  const viewer = useInkViewerStore;
  const model = viewer.getState().engineState!;
  viewer.setState({ engineState: { ...model, build: { state: "failed" } } });
  await using screen = await render(<Stage />);
  await expect.element(screen.getByText("Fix the model error first")).toBeVisible();
  const queue = button("Print queue");
  expect(queue.elements()).toHaveLength(1);
  await queue.click();
  await picker("Printer").selectOptions(printer.id);
  await expect.element(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "64");
  async function control(label: string) {
    expect(button("Slice").query()).toBeNull();
    await expect.element(picker("Printer")).toHaveValue(printer.id);
    await button(label).click();
    await vi.waitFor(() =>
      expect(device.calls).toContainEqual({
        action: label.toLowerCase(),
        body: { printer: printer.id, job, confirm: true },
      }),
    );
  }
  await control("Pause");
  device.sample("paused");
  await act(() => viewer.setState({ engineState: { project: "/design", catalog: [] } }));
  await expect.element(screen.getByText("No models yet")).toBeVisible();
  await control("Resume");
  device.sample("printing");
  await act(() =>
    viewer.setState({
      engineState: {
        project: "/design",
        catalog: [{ name: "Drive flange", path: "/design/flange.ink" }],
      },
    }),
  );
  await expect.element(screen.getByText("Choose a model")).toBeVisible();
  await expect.element(button("Pause")).toBeVisible();
  await act(() => viewer.setState({ engineState: null }));
  await expect.element(button("Pause")).toBeVisible();
  await act(() => viewer.setState({ engineState: { fileAbs: model.fileAbs! } }));
  await control("Cancel");
  expect(device.streams).toHaveLength(1);
  expect(device.streams[0]!.aborted).toBe(false);
  expect(device.calls.some(({ action }) => /^(fit|slice|submit)/.test(action))).toBe(false);
  await button("Close print panel").click();
  await expect.element(queue).toHaveFocus();
});

it("never falls back to whole-model slicing for an unmatched viewer target", async () => {
  using device = setup("printing");
  useInkViewerStore.setState((s) => ({
    engineState: { ...s.engineState, target: "left.arm" },
  }));
  useInkProcurementStore.setState({
    revision: 1,
    partsOutdated: false,
    bom: { status: "ready", value: makeBomReport({ print_3d: [] }) },
  });
  await using _view = await render(<Stage />);
  await button("Print").click();
  await expect.element(page.getByText(/no unique printable body/)).toBeVisible();
  await picker("Printer").selectOptions(printer.id);
  await expect.element(button("Pause")).toBeVisible();
  expect(button("Slice").query()).toBeNull();
  expect(device.calls.some(({ action }) => /^(fit|slice|submit)/.test(action))).toBe(false);
});

it("keeps the selected printer in part details without offering a second slicer", async () => {
  using device = setup("printing");
  const value = makeBomReport({ print_3d: [arm("custom:arm", "PETG")] });
  useInkProcurementStore.setState({ bom: { status: "ready", value } });
  await using screen = await render(<Stage />);
  await button("Print").click();
  await picker("Printer").selectOptions(printer.id);
  await expect.element(button("Pause")).toBeVisible();
  await button("Close print panel").click();
  await screen.getByRole("button", { name: "Details for Arm" }).click();
  expect(button("Print").elements()).toHaveLength(1);
  const before = device.calls.filter(({ action }) => action.startsWith("fit")).length;
  await button("Print queue").click();
  await expect.element(picker("Printer")).toHaveValue(printer.id);
  await expect.element(button("Pause")).toBeVisible();
  expect(button("Slice").query()).toBeNull();
  expect(device.calls.filter(({ action }) => action.startsWith("fit"))).toHaveLength(before);
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Print queue")).toHaveFocus();
  await button("Parts").click();
  await button("Print").click();
  await expect.element(picker("Printer")).toHaveValue(printer.id);
  await expect.element(button("Pause")).toBeVisible();
  await expect.element(button("Slice")).toBeVisible();
  expect(device.calls.filter(({ action }) => action === "printers")).toHaveLength(1);
});

it("keeps a running print controllable while stale, missing or unsupported parts block slicing", async () => {
  using device = setup("printing");
  using _confirm = stubGlobal("confirm", () => true);
  const left = arm("custom:left.arm", "PETG");
  const value = makeBomReport({ print_3d: [left] });
  useInkProcurementStore.setState({ revision: 0, bom: { status: "ready", value } });
  await using _view = await render(<InkPrintPanel />);
  await page.getByRole("button", { name: "Print", exact: true }).click();
  await expect.element(page.getByText(/Waiting for parts/)).toBeVisible();
  await picker("Printer").selectOptions(printer.id);
  await expect.element(button("Pause")).toBeVisible();
  await act(() => useInkProcurementStore.setState({ revision: 1, bom: { status: "idle" } }));
  await expect.element(button("Pause")).toBeVisible();
  await act(() =>
    useInkProcurementStore.setState({ revision: 1, bom: { status: "loading", previous: value } }),
  );
  await expect.element(button("Pause")).toBeVisible();
  await act(() =>
    useInkProcurementStore.setState({ bom: { status: "error", error: "Missing BOM" } }),
  );
  await expect.element(page.getByText(/Couldn’t load parts/)).toBeVisible();
  await expect.element(button("Pause")).toBeVisible();
  const ready = (...print_3d: ReturnType<typeof arm>[]) =>
    act(() =>
      useInkProcurementStore.setState({
        bom: { status: "ready", value: makeBomReport({ print_3d }) },
      }),
    );
  await ready(left, left);
  await expect.element(page.getByText(/no unique printable body/)).toBeVisible();
  await ready(arm(left.id, "TPU"));
  await expect.element(page.getByText(/requires PLA, PETG or ABS/)).toBeVisible();
  expect(button("Slice").query()).toBeNull();
  await button("Pause").click();
  await vi.waitFor(() =>
    expect(device.calls).toContainEqual({
      action: "pause",
      body: { printer: printer.id, job, confirm: true },
    }),
  );
  expect(
    device.calls.filter(
      ({ action }) => !["printers", "queue", "events?printer=Studio-01", "pause"].includes(action),
    ),
  ).toEqual([]);
  await ready(left);
  expect(device.streams).toHaveLength(1);
  expect(device.streams[0]!.aborted).toBe(false);
  await expect.element(page.getByText("Fits bed")).toBeVisible();
  await button("Close print panel").click();
  await expect.element(button("Print")).toHaveFocus();
});

it.each(["viewer target", "only body"])(
  "keeps the declared material of the %s when a printer uses a different filament",
  async (scope) => {
    using device = setup("idle", "pla");
    if (scope === "viewer target") {
      useInkViewerStore.setState((s) => ({
        engineState: { ...s.engineState, target: "left.arm" },
      }));
    }
    const value = makeBomReport({
      total_placed_instances: scope === "viewer target" ? 3 : 1,
      print_3d: [arm("custom:left.arm", "PETG")],
    });
    useInkProcurementStore.setState({
      revision: 1,
      partsOutdated: false,
      bom: { status: "ready", value },
    });
    await using _view = await render(<Stage />);
    await open();
    await picker("Printer").selectOptions(printer.id);
    await expect.element(picker("Material")).toHaveValue("petg");
    await button("Slice").click();
    await expect.element(button("Download G-code")).toBeVisible();
    expect(device.calls.find(({ action }) => action === "slice")?.body.material).toBe("petg");
    expect(button("Send to queue").query()).toBeNull();
    expect(device.calls.some(({ action }) => action === "submit")).toBe(false);
    if (scope === "viewer target") {
      await expect.element(page.getByText("Open the whole model to queue it.")).toBeVisible();
      return;
    }
    await page.getByText(/Use printer settings/).click();
    await expect.element(picker("Material")).toHaveValue("pla");
    expect(button("Download G-code").query()).toBeNull();
  },
);

it("keeps the selected print settings readable on a narrow screen", async () => {
  const prior = [innerWidth, innerHeight] as const;
  using _device = setup("idle");
  await using _view = await render(<Stage />);
  try {
    await page.viewport(320, 820);
    await open();
    await picker("Printer").selectOptions(printer.id);
    await picker("Machine").selectOptions("x2d");
    const panel = printViewport();
    expect(panel.scrollWidth).toBe(panel.clientWidth);
    const context = document.createElement("canvas").getContext("2d")!;
    for (const name of ["Machine", "Material", "Profile"]) {
      const select = picker(name).element() as HTMLSelectElement;
      const style = getComputedStyle(select);
      context.font = style.font;
      const space =
        select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      expect(context.measureText(select.selectedOptions[0]!.text).width).toBeLessThanOrEqual(space);
    }
    await userEvent.keyboard("{Escape}");
    await expect.element(button("Print")).toHaveFocus();
  } finally {
    await page.viewport(...prior);
  }
});

it("keeps LAN discovery explicit and never treats an advertisement as a paired printer", async () => {
  using device = setup("empty");
  await using _view = await render(<Stage />);
  await open();
  await expect.element(page.getByText("No printers found on this network")).toBeVisible();
  expect(device.calls.some((c) => c.action === "discover")).toBe(false);
  await button("Add printer").click();
  await expect.element(page.getByText(/printers.json/)).toBeVisible();
  await button("Scan").click();
  await expect.element(page.getByText(/bench.local/)).toBeVisible();
  expect(button("Send to queue").query()).toBeNull();
});

it("separates local queueing, confirmed upload, and confirmed physical start", async () => {
  using device = setup("idle");
  const confirm = vi.fn(() => false);
  using _confirm = stubGlobal("confirm", confirm);
  await using _view = await render(<Stage />);
  await open();
  await picker("Printer").selectOptions(printer.id);
  await button("Slice").click();
  await button("Send to queue").click();
  await expect.element(button("Upload")).toBeVisible();
  expect(device.calls.find((c) => c.action === "submit")?.body).toMatchObject({
    printer: printer.id,
    id: "slice",
  });
  for (const action of ["Upload", "Start"]) {
    await button(action).click();
    expect(device.calls.some((c) => c.action === action.toLowerCase())).toBe(false);
    confirm.mockReturnValueOnce(true);
    await button(action).click();
    await vi.waitFor(() =>
      expect(device.calls).toContainEqual({
        action: action.toLowerCase(),
        body: { printer: printer.id, job, confirm: true },
      }),
    );
  }
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("bed is clear"));
});

it("stops following the printer's queue while the panel is closed", async () => {
  using device = setup("printing");
  await using _view = await render(<Stage />);
  await open();
  await picker("Printer").selectOptions(printer.id);
  await expect.element(page.getByText("237.5 °C", { exact: true })).toBeVisible();
  expect(device.streams).toHaveLength(1);
  await button("Close print panel").click();
  await vi.waitFor(() => expect(device.streams[0]!.aborted).toBe(true));
  const reads = device.calls.filter((c) => c.action === "queue").length;
  await button("Print").click();
  await expect.element(page.getByText("237.5 °C", { exact: true })).toBeVisible();
  expect(device.streams).toHaveLength(2);
  expect(device.calls.filter((c) => c.action === "queue").length).toBeGreaterThan(reads);
});

it("shows live progress only for the selected printer and gates physical controls for the exact job", async () => {
  using device = setup("printing");
  const confirm = vi.fn(() => false);
  using _confirm = stubGlobal("confirm", confirm);
  await using _view = await render(<Stage />);
  await open();
  await picker("Printer").selectOptions(printer.id);
  await button("Slice").click();
  for (const text of ["47m 22s", "8.48 m", "25.89 g", "120", "237.5 °C", "80 °C"])
    await expect.element(page.getByText(text, { exact: true })).toBeVisible();
  await expect.element(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "64");
  for (const [w, h] of [
    [1280, 740],
    [1440, 900],
  ] as const) {
    await page.viewport(w, h);
    const panel = printViewport();
    expect(panel.getBoundingClientRect().bottom).toBeLessThan(
      document.querySelector("[data-composer]")!.getBoundingClientRect().top,
    );
    expect(panel.scrollWidth).toBe(panel.clientWidth);
    expect(panel.scrollHeight).toBe(panel.clientHeight);
  }
  for (const action of ["Pause", "Resume", "Cancel"]) {
    if (action === "Resume") device.sample("paused");
    await button(action).click();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(job));
    expect(device.calls.some((c) => c.action === action.toLowerCase())).toBe(false);
    confirm.mockReturnValueOnce(true);
    await button(action).click();
    await vi.waitFor(() =>
      expect(device.calls).toContainEqual({
        action: action.toLowerCase(),
        body: { printer: printer.id, job, confirm: true },
      }),
    );
  }
  device.sample("printing", "other");
  await vi.waitFor(() => expect(button("Cancel").query()).toBeNull());
  device.sample("unavailable");
  await expect.element(page.getByText("unavailable")).toBeVisible();
  expect(page.getByText("237.5 °C").query()).toBeNull();
  expect(page.getByRole("progressbar").query()).toBeNull();
});

it("slices for a Prusa MINI and cancels, but never resumes, one waiting at its screen", async () => {
  using device = setup("printing");
  await using _view = await render(<Stage />);
  await open();
  await picker("Machine").selectOptions("mini");
  await expect.element(page.getByText("Fits bed")).toBeVisible();
  await button("Slice").click();
  await vi.waitFor(() =>
    expect(device.calls.find((c) => c.action === "slice")?.body).toMatchObject({ machine: "mini" }),
  );
  await picker("Printer").selectOptions(printer.id);
  await expect.element(button("Pause")).toBeVisible();
  device.sample("attention");
  await expect.element(page.getByText("Needs attention")).toBeVisible();
  await expect.element(button("Cancel")).toBeVisible();
  expect(button("Pause").query()).toBeNull();
});
