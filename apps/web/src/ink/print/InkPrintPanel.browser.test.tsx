import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../../index.css";
import { render, stubGlobal } from "../../../test/render";
import { InkTopbarToolsSlot } from "../viewer/inkTopbarSlot";
import { InkStageFrameProbe, useInkStageFraming } from "../viewer/stageFrame";
import { useViewerEscape } from "../viewer/useViewerEscape";
import { useInkViewerStore } from "../viewer/viewerStore";
import { InkPrintPanel } from "./InkPrintPanel";

const button = (name: string) => page.getByRole("button", { name, exact: true });
const picker = (name: string) => page.getByRole("combobox", { name, exact: true });
const printer = { id: "Studio-01", driver: "octoprint", machine: "prusa", material: "petg" };
const job = "12345678abcdef01";
const summary = {
  layer_count: 120,
  estimated_time_s: 2841.7671398359284,
  filament_length_mm: 8475.082650000337,
  filament_mass_g: 25.8889026170652,
};

function setup(initial: "empty" | "idle" | "printing" | "offline") {
  const original = useInkViewerStore.getState();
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
  const real = globalThis.fetch;
  const fetchStub = stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const prefix = "/api/ink/p/demo/print/";
    if (!url.startsWith(prefix)) return real(url, init);
    const action = url.slice(prefix.length);
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ action, body });
    switch (action) {
      case "printers":
        return initial === "offline"
          ? Response.json({ error: "Service offline" }, { status: 503 })
          : Response.json(initial === "empty" ? [] : [printer]);
      case "discover":
        return Response.json([{ driver: "moonraker", host: "bench.local", port: 7125 }]);
      case "fit":
        return Response.json({
          bed_fit: body.machine !== "a1",
          part_mm: [78, 78, 24],
          bed_mm: [250, 220, 270],
        });
      case "slice":
        return Response.json({
          id: "slice",
          summary,
          filename: body.machine === "x2d" ? "drive.gcode.3mf" : "drive.gcode",
          risks: {},
          warnings: [],
          wholeModel: true,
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
    },
  };
}

function Stage() {
  useViewerEscape(true);
  const bounds = useInkStageFraming(useRef(null));
  return (
    <div ref={bounds} className="fixed inset-0 bg-background text-foreground">
      <div className="fixed top-0 right-3 flex h-12 items-center">
        <InkTopbarToolsSlot />
      </div>
      <InkStageFrameProbe bottomOffsetPx={148} />
      <div className="fixed inset-x-0 bottom-0 h-36" data-composer="" />
      <InkPrintPanel />
    </div>
  );
}
async function open() {
  await button("Print").click();
  await expect.element(page.getByText("Fits bed")).toBeVisible();
  await expect.element(page.getByText("78 × 78 × 24 mm")).toBeVisible();
}

it("checks fit, changes settings, expires old results and slices without a running service", async () => {
  using device = setup("offline");
  await using view = await render(<Stage />);
  await open();
  await expect.element(view.getByText("Service offline")).toBeVisible();
  await picker("Machine").selectOptions("a1");
  await expect.element(view.getByText("Exceeds bed")).toBeVisible();
  await expect.element(button("Slice")).toBeDisabled();
  await picker("Machine").selectOptions("x2d");
  await picker("Profile").selectOptions("fine");
  await button("Slice").click();
  await expect.element(button("Download 3MF")).toBeVisible();
  expect(device.calls.at(-1)?.body).toMatchObject({ machine: "x2d", intent: "fine", revision: 1 });
  await picker("Material").selectOptions("abs");
  expect(button("Download 3MF").query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(page.getByRole("dialog").query()).toBeNull();
});

it("keeps the selected print settings readable on a narrow screen", async () => {
  const prior = [innerWidth, innerHeight] as const;
  using _device = setup("idle");
  await using view = await render(<Stage />);
  try {
    await page.viewport(320, 820);
    await open();
    await picker("Printer").selectOptions(printer.id);
    await picker("Machine").selectOptions("x2d");
    const panel = view.getByRole("dialog").element();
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
  await using view = await render(<Stage />);
  await open();
  await expect.element(view.getByText("No printers found on this network")).toBeVisible();
  expect(device.calls.some((c) => c.action === "discover")).toBe(false);
  await button("Add printer").click();
  await expect.element(view.getByText(/printers.json/)).toBeVisible();
  await button("Scan").click();
  await expect.element(view.getByText(/bench.local/)).toBeVisible();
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
  await using view = await render(<Stage />);
  await open();
  await picker("Printer").selectOptions(printer.id);
  await expect.element(view.getByText("237.5 °C", { exact: true })).toBeVisible();
  expect(device.streams).toHaveLength(1);
  await button("Close print panel").click();
  await vi.waitFor(() => expect(device.streams[0]!.aborted).toBe(true));
  const reads = device.calls.filter((c) => c.action === "queue").length;
  await button("Print").click();
  await expect.element(view.getByText("237.5 °C", { exact: true })).toBeVisible();
  expect(device.streams).toHaveLength(2);
  expect(device.calls.filter((c) => c.action === "queue").length).toBeGreaterThan(reads);
});

it("shows live progress only for the selected printer and gates physical controls for the exact job", async () => {
  using device = setup("printing");
  const confirm = vi.fn(() => false);
  using _confirm = stubGlobal("confirm", confirm);
  await using view = await render(<Stage />);
  await open();
  await picker("Printer").selectOptions(printer.id);
  await button("Slice").click();
  for (const text of ["47m 22s", "8.48 m", "25.89 g", "120", "237.5 °C", "80 °C"])
    await expect.element(view.getByText(text, { exact: true })).toBeVisible();
  await expect.element(view.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "64");
  for (const [w, h] of [
    [1280, 740],
    [1440, 900],
  ] as const) {
    await page.viewport(w, h);
    const panel = view.getByRole("dialog").element();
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
  await expect.element(view.getByText("unavailable")).toBeVisible();
  expect(view.getByText("237.5 °C").query()).toBeNull();
  expect(view.getByRole("progressbar").query()).toBeNull();
});

it("slices for a Prusa MINI and cancels, but never resumes, one waiting at its screen", async () => {
  using device = setup("printing");
  await using view = await render(<Stage />);
  await open();
  await picker("Machine").selectOptions("mini");
  await expect.element(view.getByText("Fits bed")).toBeVisible();
  await button("Slice").click();
  await vi.waitFor(() =>
    expect(device.calls.find((c) => c.action === "slice")?.body).toMatchObject({ machine: "mini" }),
  );
  await picker("Printer").selectOptions(printer.id);
  await expect.element(button("Pause")).toBeVisible();
  device.sample("attention");
  await expect.element(view.getByText("Needs attention")).toBeVisible();
  await expect.element(button("Cancel")).toBeVisible();
  expect(button("Pause").query()).toBeNull();
});
