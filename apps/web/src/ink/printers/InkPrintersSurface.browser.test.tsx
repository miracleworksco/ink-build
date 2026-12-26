import { it, expect, vi } from "vite-plus/test";
import "../../index.css";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import InkPrintersSurface from "./InkPrintersSurface";
import { Checklist } from "./PartBuild";
import { SpoolPicker, Spools } from "./InkPrinterSpools";

const cards = ["X1C", "P1S", "A1", "H2D"].map((model, i) => ({
  id: model,
  model,
  name: ["Studio X1 Carbon", "Workshop P1S", "Bench A1", "Lab H2D"][i],
  state: ["running", "idle", "offline", "pause"][i],
  job: "Motor bracket",
  mc_percent: 65,
  mc_remaining_time: 81,
  nozzle_temper: 215,
  bed_temper: 60,
}));
function panel() {
  return (
    <div className="h-[480px] w-[340px] bg-background text-foreground">
      <InkPrintersSurface environmentId={null} />
    </div>
  );
}
it("only offers connection for an empty shop", async () => {
  using _mock = stubGlobal("fetch", async () => Response.json({ printers: [] }));
  await using screen = await render(panel());
  await expect.element(screen.getByText("Connect printer")).toBeVisible();
  expect(screen.container.querySelectorAll("button")).toHaveLength(1);
  await screen.getByRole("button").click();
  await expect.element(screen.getByPlaceholder("LAN access code")).toBeVisible();
});
it("keeps progress legible and the job controls together in a narrow panel", async () => {
  const printer = { ...cards[0], mc_remaining_time: 741, layer_num: 325, total_layer_num: 500 };
  using _mock = stubGlobal("fetch", async () => Response.json({ printers: [printer] }));
  await using screen = await render(
    <div style={{ width: 280, height: 590 }}>
      <InkPrintersSurface environmentId={null} />
    </div>,
  );
  const status = screen.getByText("Printing · 65%");
  await expect.element(status).toBeVisible();
  expect(status.element().scrollWidth).toBeLessThanOrEqual(status.element().clientWidth);
  await status.click();
  const layer = screen.getByText(/Layer 325/).element();
  expect(layer.scrollWidth).toBeLessThanOrEqual(layer.clientWidth);
  const top = (name: string) =>
    screen.getByRole("button", { name }).element().getBoundingClientRect().top;
  expect(top("Pause")).toBe(top("Stop"));
});

it("shows progress only while printing and releases the camera on stop and back", async () => {
  const signals: AbortSignal[] = [];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (JSON.parse(String(init.body)).action !== "camera")
      return Response.json({ printers: cards });
    if (init.signal) signals.push(init.signal);
    return new Response(new ReadableStream());
  });
  await using screen = await render(panel());
  await expect.element(screen.getByText("Studio X1 Carbon")).toBeVisible();
  expect(screen.container.querySelectorAll("button")).toHaveLength(5);
  // Printing and paused jobs both show how far along they are; idle and offline printers do not.
  expect(screen.container.querySelectorAll("[role=progressbar]")).toHaveLength(2);
  await expect.element(screen.getByText("Printing · 65%")).toBeVisible();
  // A calm dot says printing; nothing pulses.
  expect(screen.container.querySelector('[class*="animate-pulse"]')).toBeNull();
  await screen.getByText("Studio X1 Carbon").click();
  expect(signals).toHaveLength(0);
  const start = screen.getByRole("button", { name: "Start camera" });
  const stop = screen.getByRole("button", { name: "Stop camera" });
  await start.click();
  await vi.waitFor(() => expect(signals).toHaveLength(1));
  // Stoppable while still connecting, before the first frame arrives.
  await stop.click();
  expect(signals[0]?.aborted).toBe(true);
  await start.click();
  await vi.waitFor(() => expect(signals).toHaveLength(2));
  await screen.getByRole("button", { name: "Back to printers" }).click();
  expect(signals[1]?.aborted).toBe(true);
});
it("cancels the pending body read on Stop even when the transport ignores abort", async () => {
  const cancel = vi.fn();
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) =>
    JSON.parse(String(init.body)).action === "camera"
      ? new Response(new ReadableStream({ cancel }))
      : Response.json({ printers: cards }),
  );
  await using screen = await render(panel());
  await screen.getByText("Workshop P1S").click();
  await screen.getByRole("button", { name: "Start camera" }).click();
  await screen.getByRole("button", { name: "Stop camera" }).click();
  expect(cancel).toHaveBeenCalledOnce();
});

it("lets go of the camera while the window is hidden", async () => {
  const signals: AbortSignal[] = [];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (JSON.parse(String(init.body)).action !== "camera")
      return Response.json({ printers: cards });
    if (init.signal) signals.push(init.signal);
    return new Response(new ReadableStream());
  });
  await using screen = await render(panel());
  await screen.getByText("Workshop P1S").click();
  await screen.getByRole("button", { name: "Start camera" }).click();
  await vi.waitFor(() => expect(signals).toHaveLength(1));
  Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  try {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
    await expect.element(screen.getByRole("button", { name: "Start camera" })).toBeVisible();
  } finally {
    Reflect.deleteProperty(document, "hidden");
  }
});
/** One multipart camera frame, as the server sends it. */
function cameraFrame() {
  const jpeg = new Uint8Array([255, 216, 42, 255, 217]);
  const head = new TextEncoder().encode(
    `--ink\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`,
  );
  const part = new Uint8Array(head.length + jpeg.length + 2);
  part.set(head);
  part.set(jpeg, head.length);
  part.set([13, 10], head.length + jpeg.length);
  return part;
}
/** A camera response that sends `frames` frames, then closes or stays open. */
function cameraStream(frames: number, close: boolean) {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < frames; i++) controller.enqueue(cameraFrame());
        if (close) controller.close();
      },
    }),
  );
}
it("drops a pending reconnect on Stop and on switching printers", async () => {
  const cameras: string[] = [];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action, id } = JSON.parse(String(init.body));
    if (action !== "camera") return Response.json({ printers: cards });
    cameras.push(id);
    return cameraStream(1, id === "X1C");
  });
  await using screen = await render(panel());
  await screen.getByText("Studio X1 Carbon").click();
  const click = async (name: string) => {
    await act(() => (screen.getByRole("button", { name }).element() as HTMLButtonElement).click());
    await act(() => vi.advanceTimersByTimeAsync(0));
  };
  using _timers = fakeTimers();
  await click("Start camera");
  expect(screen.getByRole("img", { name: "Live camera" }).query()).not.toBeNull();
  await click("Stop camera");
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(cameras).toEqual(["X1C"]);
  await click("Start camera");
  await click("Back to printers");
  await act(() => (screen.getByText("Workshop P1S").element() as HTMLElement).click());
  await click("Start camera");
  await act(() => vi.advanceTimersByTimeAsync(8000));
  expect(cameras).toEqual(["X1C", "X1C", "P1S"]);
  expect(screen.getByRole("img", { name: "Live camera" }).query()).not.toBeNull();
  await click("Stop camera");
});

it("quietly reconnects a camera that drops while playing, and offers a calm retry when it never starts", async () => {
  // Plays, drops, reconnects to nothing, then plays again; later a fresh start that never plays.
  const responses = [
    cameraStream(1, true),
    cameraStream(0, true),
    cameraStream(1, false),
    cameraStream(0, true),
  ];
  let cameras = 0;
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (JSON.parse(String(init.body)).action !== "camera")
      return Response.json({ printers: cards });
    return responses[cameras++]!;
  });
  await using screen = await render(panel());
  await screen.getByText("Studio X1 Carbon").click();
  await screen.getByRole("button", { name: "Start camera" }).click();
  const video = screen.getByRole("img", { name: "Live camera" });
  await expect.element(video).toBeVisible();
  // The first stream ends after a frame: the last frame stays up while it reconnects, and a
  // reconnect that shows nothing is just another drop, not the end.
  await vi.waitFor(() => expect(cameras).toBe(3), { timeout: 6000 });
  await expect.element(video).toBeVisible();
  expect(screen.container.textContent).not.toContain("Camera unavailable");
  await screen.getByRole("button", { name: "Stop camera" }).click();
  // A camera that closes before any frame settles on the resting art with a retry button.
  await screen.getByRole("button", { name: "Start camera" }).click();
  await expect.element(screen.getByText("Camera unavailable")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Start camera" })).toBeVisible();
  expect(screen.container.querySelector(".bg-black")).toBeNull();
  expect(cameras).toBe(4);
});
it("says why when the server refuses the camera, without retrying", async () => {
  const reason =
    "Camera needs ffmpeg to show this printer's video. Install ffmpeg, then start the camera again.";
  let cameras = 0;
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (JSON.parse(String(init.body)).action !== "camera")
      return Response.json({ printers: cards });
    cameras++;
    return Response.json({ message: reason }, { status: 400 });
  });
  await using screen = await render(panel());
  await screen.getByText("Studio X1 Carbon").click();
  await screen.getByRole("button", { name: "Start camera" }).click();
  await expect.element(screen.getByText(reason)).toBeVisible();
  expect(screen.container.textContent).not.toContain("Camera unavailable");
  expect(cameras).toBe(1);
  // Starting again asks again.
  await screen.getByRole("button", { name: "Start camera" }).click();
  await vi.waitFor(() => expect(cameras).toBe(2));
  await expect.element(screen.getByText(reason)).toBeVisible();
});
it("stops quietly reconnecting a camera that keeps dropping", async () => {
  let cameras = 0;
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (JSON.parse(String(init.body)).action !== "camera")
      return Response.json({ printers: cards });
    cameras++;
    return cameraStream(1, true);
  });
  await using screen = await render(panel());
  await screen.getByText("Studio X1 Carbon").click();
  await screen.getByRole("button", { name: "Start camera" }).click();
  // Backs off 1, 2 and 3 seconds between the three quiet reconnects, then gives up. Real time:
  // the browser feeds a response body on tasks that fake timers never run.
  await expect.element(screen.getByText("Camera unavailable"), { timeout: 10_000 }).toBeVisible();
  expect(cameras).toBe(4);
});
it.each(["preparing", "streaming"])("times out a silent camera while %s", async (phase) => {
  const signals: AbortSignal[] = [];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (JSON.parse(String(init.body)).action !== "camera")
      return Response.json({ printers: cards });
    const signal = init.signal!;
    signals.push(signal);
    if (phase === "preparing") return new Promise<Response>(() => {});
    // Like a real fetch body: silent, then errored by the request's abort.
    return new Response(
      new ReadableStream({
        start: (controller) =>
          signal.addEventListener("abort", () => controller.error(signal.reason)),
      }),
    );
  });
  await using screen = await render(panel());
  await screen.getByText("Workshop P1S").click();
  const play = screen.getByRole("button", { name: "Start camera" });
  await expect.element(play).toBeVisible();
  {
    using _timers = fakeTimers();
    await act(() => (play.element() as HTMLButtonElement).click());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(signals).toHaveLength(1);
    expect(screen.container.textContent).toContain("Connecting…");
    await act(() => vi.advanceTimersByTimeAsync(24_000));
    expect(signals[0]?.aborted).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(2_000));
  }
  expect(signals[0]?.aborted).toBe(true);
  await expect.element(screen.getByText("Camera unavailable")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Connecting…");
});
it("keeps a half-filled connection form through a missed poll", async () => {
  let polls = 0;
  using _mock = stubGlobal("fetch", async () => {
    polls++;
    if (polls > 1) throw new TypeError("offline");
    return Response.json({ printers: cards });
  });
  await using screen = await render(panel());
  await screen.getByText("Connect printer").click();
  const name = screen.getByPlaceholder("Printer name");
  await name.fill("Garage P1S");
  await vi.waitFor(() => expect(polls).toBeGreaterThan(1), { timeout: 6000 });
  await expect.element(name).toHaveValue("Garage P1S");
});
it("loads and updates the project checklist", async () => {
  const requests: unknown[] = [];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ state: "ordered" });
  });
  await using screen = await render(
    <Checklist projectId="one" host={null} part="plate" printable />,
  );
  const ordered = screen.getByRole("button", { name: "Ordered" });
  const printed = screen.getByRole("button", { name: "Printed" });
  await expect.element(ordered).toHaveAttribute("aria-pressed", "true");
  await printed.click();
  await expect.element(printed).toHaveAttribute("aria-pressed", "true");
  await expect.element(ordered).toHaveAttribute("aria-pressed", "false");
  expect(requests.at(-1)).toEqual({
    action: "checklist",
    projectId: "one",
    part: "plate",
    state: "printed",
  });
});

it("lets a part open the manual project file slicer without starting it in the background", async () => {
  const requests: string[] = [];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    requests.push(action);
    return Response.json(action === "list" ? { printers: cards, studio: true } : {});
  });
  await using screen = await render(
    <Checklist
      host={null}
      projectId="test"
      part="bracket"
      printable
      partSlicer={<p>Bracket slicer</p>}
    />,
  );
  await screen.getByRole("button", { name: "Print", exact: true }).click();
  await expect.element(screen.getByText("Bracket slicer")).toBeVisible();
  expect(requests).not.toContain("list");
  await screen.getByText("Print a project file…").click();
  await screen.getByPlaceholder("Project path (.ink or .stl)").fill("bracket.stl");
  await screen.getByText("Back to this part").click();
  await expect.element(screen.getByText("Bracket slicer")).toBeVisible();
  expect(requests).not.toContain("print");
});

it("requires confirmation after slicing before sending a print", async () => {
  const requests: string[] = [];
  let approved = false;
  using _confirm = stubGlobal("confirm", () => approved);
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    requests.push(action);
    if (action === "list") return Response.json({ printers: cards, studio: true });
    if (action === "slice")
      return Response.json({ job: "one", printable: true, filename: "bracket.3mf" });
    return Response.json({});
  });
  await using screen = await render(
    <Checklist host={null} projectId="test" part="bracket" printable />,
  );
  await screen.getByRole("button", { name: "Print Beta" }).click();
  await screen.getByPlaceholder("Project path (.ink or .stl)").fill("bracket.stl");
  await screen.getByRole("combobox", { name: "Printer" }).selectOptions("P1S");
  await screen.getByText("Slice", { exact: true }).click();
  await screen.getByText("Start print").click();
  expect(requests).not.toContain("print");
  approved = true;
  await screen.getByText("Start print").click();
  await expect.element(screen.getByText("Print accepted")).toBeVisible();
  expect(requests.filter((action) => action === "print")).toHaveLength(1);
});
it("draws the newer H and X machines and the Mini without product images", async () => {
  const shop = ["H3C", "X2D", "A1 Mini"].map((model, i) => ({
    ...cards[i],
    id: model,
    model,
    name: "Bench " + model,
  }));
  using _mock = stubGlobal("fetch", async () => Response.json({ printers: shop }));
  await using screen = await render(panel());
  await expect.element(screen.getByText("Bench H3C")).toBeVisible();
  const art = [...screen.container.querySelectorAll<SVGSVGElement>("svg[data-model]")];
  expect(art.map((svg) => [svg.dataset.model, svg.getBoundingClientRect().width])).toEqual([
    ["H3C", 48],
    ["X2D", 48],
    ["A1 Mini", 48],
  ]);
  for (const svg of art) {
    expect(svg.getBBox().width).toBeGreaterThan(80);
    expect(svg.querySelector("image")).toBeNull();
    for (const shape of svg.querySelectorAll('[fill^="url(#"]')) {
      const id = shape.getAttribute("fill")!.slice(5, -1);
      expect(svg.contains(document.getElementById(id))).toBe(true);
    }
  }
});

it("starts a bot-prepared print only after the person confirms it", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  let approved = false;
  using _confirm = stubGlobal("confirm", () => approved);
  const prepared = {
    token: "prepared-token",
    file: "parts/spacer.stl",
    material: "petg",
    minutes: 95,
    grams: 41.2,
  };
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    bodies.push(body);
    if (body.action === "list")
      return Response.json({
        printers: cards.map((card) => (card.id === "P1S" ? { ...card, prepared } : card)),
      });
    return Response.json({ ok: true });
  });
  await using screen = await render(panel());
  await expect.element(screen.getByText("Print ready")).toBeVisible();
  await screen.getByText("Workshop P1S").click();
  await expect.element(screen.getByText("parts/spacer.stl")).toBeVisible();
  await expect
    .element(screen.getByText("Prepared by a bot · PETG · 1h 35m · 41.2 g"))
    .toBeVisible();
  const start = screen.getByRole("button", { name: "Start print" });
  await start.click();
  expect(bodies.some((body) => body.action === "print")).toBe(false);
  approved = true;
  await start.click();
  await vi.waitFor(() =>
    expect(bodies.filter((body) => body.action === "print")).toEqual([
      { action: "print", id: "P1S", prepared: "prepared-token", confirm: true },
    ]),
  );
});

it("follows checklist changes a bot makes while the part is open", async () => {
  let state = "ordered";
  using _mock = stubGlobal("fetch", async () => Response.json({ state }));
  await using screen = await render(
    <Checklist projectId="one" host={null} part="spacer" printable />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Ordered" }))
    .toHaveAttribute("aria-pressed", "true");
  state = "printed";
  await vi.waitFor(
    () =>
      expect(
        screen.getByRole("button", { name: "Printed" }).element().getAttribute("aria-pressed"),
      ).toBe("true"),
    { timeout: 7000 },
  );
});

const spools = [
  {
    slot: "A1",
    ams: 0,
    tray: 0,
    material: "PLA",
    name: "PLA Matte",
    colors: ["#000000ff"],
    remain: 80,
  },
  { slot: "A2", ams: 0, tray: 1, material: "PETG", colors: ["#ff6a13ff"] },
  { slot: "Ext", ams: 254, tray: 0, material: "TPU", colors: ["#ec008cff", "#00aeefff"] },
];
it("shows a dual-nozzle print's layers, heating targets, chamber and loaded spools", async () => {
  const h2d = {
    id: "H2D",
    model: "H2D",
    name: "Lab H2D",
    state: "running",
    job: "Motor bracket",
    preview:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    mc_percent: 30,
    mc_remaining_time: 81,
    layer_num: 45,
    total_layer_num: 180,
    nozzles: [
      { id: 1, temp: 150, target: 220 },
      { id: 0, temp: 219, target: 220 },
    ],
    bed_temper: 60,
    bed_target_temper: 60,
    chamber_temper: 38,
    spools,
    tray_now: 0,
  };
  const idle = { id: "P1S", model: "P1S", name: "Workshop P1S", state: "idle", nozzle_temper: 24 };
  using _mock = stubGlobal("fetch", async () => Response.json({ printers: [h2d, idle] }));
  await using screen = await render(panel());
  await screen.getByText("Lab H2D").click();
  await expect.element(screen.getByText("30% · Layer 45 / 180")).toBeVisible();
  // The plate fills in by height: 45 of 180 layers is a quarter.
  expect(screen.container.querySelector("img[data-printed]")?.getAttribute("data-printed")).toBe(
    "25",
  );
  const temps = screen.container.querySelector("dl")?.textContent;
  // Only the left nozzle is still heating, so only it shows where it is going.
  expect(temps).toBe("Left150° / 220°Right219°Bed60°Chamber38°");
  const loaded = screen.getByRole("list", { name: "Loaded spools" });
  await expect.element(loaded).toBeVisible();
  expect([...loaded.element().querySelectorAll("[role=img]")].map((dot) => dot.ariaLabel)).toEqual([
    "A1 · PLA Matte · 80% · In use",
    "A2 · PETG",
    "External · TPU",
  ]);

  // An idle printer without an AMS stays as quiet as before: one temperature, no spools.
  await screen.getByRole("button", { name: "Back to printers" }).click();
  await screen.getByText("Workshop P1S").click();
  await expect.element(screen.getByText("Nozzle")).toBeVisible();
  expect(screen.container.querySelector("dl")?.textContent).toBe("Nozzle24°");
  expect(screen.container.querySelector("[aria-label='Loaded spools']")).toBeNull();
});
it("prints from the AMS slot the person picks, and sends nothing when the spools changed", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const asked: string[] = [];
  let reply = 200;
  using _confirm = stubGlobal("confirm", (message: string) => asked.push(message) > 0);
  const x1c = {
    ...cards[1],
    id: "X1C",
    model: "X1C",
    name: "Studio X1C",
    spools,
    tray_now: 0,
    spoolPick: true,
  };
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    bodies.push(body);
    if (body.action === "list") return Response.json({ printers: [x1c, cards[1]], studio: true });
    if (body.action === "slice")
      return Response.json({ job: "one", printable: true, filename: "bracket.3mf" });
    return Response.json({}, { status: reply });
  });
  await using screen = await render(
    <Checklist host={null} projectId="test" part="bracket" printable />,
  );
  await screen.getByRole("button", { name: "Print Beta" }).click();
  await screen.getByPlaceholder("Project path (.ink or .stl)").fill("bracket.stl");
  // A printer without an AMS offers no spool choice.
  await screen.getByRole("combobox", { name: "Printer" }).selectOptions("P1S");
  expect(screen.container.querySelector("[role=radiogroup]")).toBeNull();
  await screen.getByRole("combobox", { name: "Printer" }).selectOptions("X1C");
  const a1 = screen.getByRole("radio", { name: "A1 · PLA Matte · 80%" });
  const a2 = screen.getByRole("radio", { name: "A2 · PETG" });
  // The PLA spool feeding now is offered first.
  await expect.element(a1).toHaveAttribute("aria-checked", "true");
  await a2.click();
  await expect.element(a2).toHaveAttribute("aria-checked", "true");
  await screen.getByText("Slice", { exact: true }).click();
  reply = 422;
  await screen.getByText("Start print").click();
  await expect
    .element(screen.getByText("The loaded spools changed. Nothing was sent."))
    .toBeVisible();
  expect(asked.at(-1)).toContain("Prints with A2 · PETG.");
  reply = 200;
  await screen.getByText("Start print").click();
  await expect.element(screen.getByText("Print accepted")).toBeVisible();
  const a2Pick = { ams: 0, tray: 1, material: "PETG", color: "#ff6a13ff" };
  expect(bodies.filter((body) => body.action === "print").map((body) => body.spool)).toEqual([
    a2Pick,
    a2Pick,
  ]);
});
it("never pre-picks a spool of another material and says when the pick differs from the slice", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const asked: string[] = [];
  using _confirm = stubGlobal("confirm", (message: string) => asked.push(message) > 0);
  const x1c = {
    ...cards[1],
    id: "X1C",
    model: "X1C",
    name: "Studio X1C",
    spoolPick: true,
    tray_now: 1,
    spools: [
      { slot: "A2", ams: 0, tray: 1, material: "PETG", colors: ["#ff6a13ff"] },
      { slot: "A3", ams: 0, tray: 2, material: "PLA-CF", colors: ["#2b2b2bff"] },
    ],
  };
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    bodies.push(body);
    if (body.action === "list") return Response.json({ printers: [x1c], ink: true });
    if (body.action === "slice")
      return Response.json({ job: "one", printable: true, filename: "bracket.gcode.3mf" });
    return Response.json({});
  });
  await using screen = await render(
    <Checklist host={null} projectId="test" part="bracket" printable />,
  );
  await screen.getByRole("button", { name: "Print Beta" }).click();
  await screen.getByPlaceholder("Project path (.ink or .stl)").fill("bracket.ink");
  await screen.getByRole("combobox", { name: "Printer" }).selectOptions("X1C");
  // Sliced for PLA with no PLA loaded: nothing is picked, even the PETG feeding now.
  await expect.element(screen.getByText("Pick a spool")).toBeVisible();
  await screen.getByText("Slice", { exact: true }).click();
  const start = screen.getByRole("button", { name: "Start print" });
  await expect.element(start).toBeDisabled();
  await screen.getByRole("radio", { name: "A3 · PLA-CF" }).click();
  await start.click();
  expect(asked.at(-1)).toBe(
    "Start printing bracket.ink on Studio X1C?\nPrints with A3 · PLA-CF. Check the plate and nozzle first.\nSliced for PLA.",
  );
  await vi.waitFor(() =>
    expect(bodies.find((body) => body.action === "print")?.spool).toEqual({
      ams: 0,
      tray: 2,
      material: "PLA-CF",
      color: "#2b2b2bff",
    }),
  );
});

it("keeps four loaded AMS units and the selected label inside a narrow panel", async () => {
  const loaded = Array.from({ length: 16 }, (_, i) => ({
    ...spools[0]!,
    slot: "ABCD"[Math.floor(i / 4)]! + ((i % 4) + 1),
    ams: Math.floor(i / 4),
    tray: i % 4,
  }));
  const printer = {
    id: "test",
    model: "X1C" as const,
    name: "Studio",
    state: "idle",
    spoolPick: true,
    spools: loaded,
  };
  await using screen = await render(
    <div style={{ width: 280 }}>
      <Spools printer={printer} />
      <SpoolPicker printer={printer} value={loaded[15]} onChange={vi.fn()} />
    </div>,
  );
  const panel = screen.container.firstElementChild!;
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
  await expect.element(screen.getByText("D4 · PLA Matte · 80%")).toBeVisible();
});

it("says connecting before a printer reports, and why an offline printer cannot be reached", async () => {
  const prepared = { token: "t", file: "spacer.stl", material: "pla", minutes: 5, grams: 2 };
  const shop = [
    { ...cards[1], id: "starting", name: "Starting P1S", state: "prepare" },
    { ...cards[1], id: "new", name: "New P1S", state: "connecting" },
    { ...cards[1], id: "locked", name: "Locked P1S", state: "offline", problem: "access" },
    { ...cards[1], id: "away", name: "Away P1S", state: "offline", prepared },
    { ...cards[0], id: "working", name: "Working X1C", prepared },
  ];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    if (action === "list") return Response.json({ printers: shop });
    return Response.json({}, { status: 400 });
  });
  await using screen = await render(panel());
  await expect.element(screen.getByText("Connecting…")).toBeVisible();
  await expect.element(screen.getByText("Access code rejected")).toBeVisible();
  expect(screen.getByText("Print ready").query()).toBeNull();
  await screen.getByText("Starting P1S").click();
  expect(screen.getByRole("button", { name: "Stop", exact: true }).query()).toBeNull();
  await screen.getByRole("button", { name: "Back to printers" }).click();
  await screen.getByText("Locked P1S").click();
  await expect
    .element(
      screen.getByText(
        "Remove this printer and connect it again with the access code from its network settings.",
      ),
    )
    .toBeVisible();
  // Settings changes fail as settings changes, not as printer commands.
  await screen.getByRole("button", { name: "Printer settings" }).click();
  await screen.getByText("Save").click();
  await expect.element(screen.getByText("Couldn’t rename the printer. Try again.")).toBeVisible();
  await screen.getByRole("button", { name: "Back to printers" }).click();
  // Nothing waits for a printer: a prepared print says why it cannot start yet.
  await screen.getByText("Away P1S").click();
  await expect
    .element(
      screen.getByText(
        "Can’t reach the printer. Check it’s on and on the same network as Ink Build.",
      ),
    )
    .toBeVisible();
  await expect.element(screen.getByText("Printer offline")).toBeVisible();
  await screen.getByRole("button", { name: "Back to printers" }).click();
  await screen.getByText("Working X1C").click();
  await expect.element(screen.getByText("Printer busy")).toBeVisible();
});
it("gives each connection action its own failure message", async () => {
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    if (action === "list") return Response.json({ printers: [] });
    const refused = action === "discover" ? discoverStatus.shift() : undefined;
    if (refused !== undefined) return Response.json({}, { status: refused });
    return Response.json({}, { status: action === "add" ? 401 : 400 });
  });
  // Discover needs only printer control; a 401 there is not about settings.
  const discoverStatus = [401];
  await using screen = await render(panel());
  await screen.getByText("Connect printer").click();
  await screen.getByText("Discover").click();
  await expect
    .element(screen.getByText("You don’t have permission to control printers."))
    .toBeVisible();
  await screen.getByText("Discover").click();
  await expect.element(screen.getByText("Couldn’t search the network. Try again.")).toBeVisible();
  await screen.getByPlaceholder("Printer name").fill("Garage");
  await screen.getByRole("combobox", { name: "Model" }).selectOptions("P1S");
  await screen.getByPlaceholder("LAN IP address").fill("10.0.0.5");
  await screen.getByPlaceholder("Serial number").fill("01P00A000000001");
  await screen.getByPlaceholder("LAN access code").fill("12345678");
  await screen.getByRole("button", { name: "Connect", exact: true }).click();
  await expect
    .element(screen.getByText("You don’t have permission to change printer settings."))
    .toBeVisible();
});
it("shows why slicing or printing failed and keeps a slice whose download failed", async () => {
  let slices = 0;
  using _confirm = stubGlobal("confirm", () => true);
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    if (action === "list") return Response.json({ printers: cards, studio: true });
    if (action === "slice")
      return ++slices === 1
        ? Response.json(
            {
              error: "Printer request failed",
              message: "Another slice is running. Try again when it finishes.",
            },
            { status: 400 },
          )
        : Response.json({ job: "one", printable: true, filename: "bracket.3mf" });
    if (action === "download") return Response.json({}, { status: 502 });
    return Response.json(
      { error: "Slice expired", message: "Slice expired. Slice again to print." },
      { status: 410 },
    );
  });
  await using screen = await render(
    <Checklist host={null} projectId="test" part="bracket" printable />,
  );
  await screen.getByRole("button", { name: "Print Beta" }).click();
  await screen.getByPlaceholder("Project path (.ink or .stl)").fill("bracket.stl");
  await screen.getByRole("combobox", { name: "Printer" }).selectOptions("P1S");
  await screen.getByText("Slice", { exact: true }).click();
  await expect
    .element(screen.getByText("Another slice is running. Try again when it finishes."))
    .toBeVisible();
  await screen.getByText("Slice", { exact: true }).click();
  await screen.getByText("Download").click();
  await expect.element(screen.getByText("Download failed. Try again.")).toBeVisible();
  // The slice is still there to download again or print.
  await screen.getByText("Start print").click();
  await expect.element(screen.getByText("Slice expired. Slice again to print.")).toBeVisible();
  await expect.element(screen.getByText("Slice", { exact: true })).toBeVisible();
});
it("keeps the slice when a print is refused with a reason, so it can be started again", async () => {
  using _confirm = stubGlobal("confirm", () => true);
  const prints: string[] = [];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    if (action === "list") return Response.json({ printers: cards, studio: true });
    if (action === "slice")
      return Response.json({ job: "one", printable: true, filename: "bracket.3mf" });
    if (action !== "print") return Response.json({ state: null });
    prints.push(action);
    return prints.length === 1
      ? Response.json(
          {
            error: "Printer request failed",
            message: "The printer isn’t ready for a new print. Nothing was sent.",
          },
          { status: 400 },
        )
      : Response.json({ ok: true });
  });
  await using screen = await render(
    <Checklist host={null} projectId="test" part="bracket" printable />,
  );
  await screen.getByRole("button", { name: "Print Beta" }).click();
  await screen.getByPlaceholder("Project path (.ink or .stl)").fill("bracket.stl");
  await screen.getByRole("combobox", { name: "Printer" }).selectOptions("P1S");
  await screen.getByText("Slice", { exact: true }).click();
  await screen.getByText("Start print").click();
  await expect
    .element(screen.getByText("The printer isn’t ready for a new print. Nothing was sent."))
    .toBeVisible();
  await screen.getByText("Start print").click();
  await expect.element(screen.getByText("Print accepted")).toBeVisible();
  expect(prints).toEqual(["print", "print"]);
});
it("says the printer list is missing rather than the slicer", async () => {
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    if (action === "checklist") return Response.json({ state: null });
    throw new TypeError("offline");
  });
  await using screen = await render(
    <Checklist host={null} projectId="test" part="bracket" printable />,
  );
  await screen.getByRole("button", { name: "Print Beta" }).click();
  await expect.element(screen.getByText("Couldn’t load printers. Retrying…")).toBeVisible();
});

it("keeps the outcome when the printer claims the prepared job before the reply", async () => {
  let claimed = false;
  const prepared = { token: "first", file: "plate.ink", material: "pla", minutes: 5, grams: 2 };
  using _confirm = stubGlobal("confirm", () => true);
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    if (action === "list")
      return Response.json({
        printers: [{ ...cards[1], prepared: claimed ? undefined : prepared }],
      });
    if (action === "discard") return Response.json({}, { status: 500 });
    claimed = true;
    return Response.json({ message: "Upload failed. The print didn’t start." }, { status: 410 });
  });
  await using screen = await render(panel());
  await screen.getByText("Workshop P1S").click();
  await screen.getByText("Discard").click();
  await expect
    .element(screen.getByText("Couldn’t discard the prepared print. Try again."))
    .toBeVisible();
  await screen.getByText("Start print").click();
  await expect.element(screen.getByText("plate.ink")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Upload failed. The print didn’t start.")).toBeVisible();
});

it("requires a fresh report before starting a prepared print after a missed poll", async () => {
  const prepared = { token: "one", file: "plate.ink", material: "pla", minutes: 5, grams: 2 };
  let offline = false;
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    if (action === "rename") {
      offline = true;
      return Response.json({ ok: true });
    }
    if (offline) throw new TypeError("offline");
    return Response.json({ printers: [{ ...cards[1], prepared }] });
  });
  await using screen = await render(panel());
  await screen.getByText("Workshop P1S").click();
  const start = screen.getByRole("button", { name: "Start print" });
  await expect.element(start).toBeEnabled();
  // Save triggers an immediate refresh, just like the timer.
  await screen.getByRole("button", { name: "Printer settings" }).click();
  await screen.getByText("Save").click();
  await expect.element(screen.getByText("Printers unavailable · Retry")).toBeVisible();
  await expect.element(start).toBeDisabled();
  offline = false;
  await screen.getByText("Printers unavailable · Retry").click();
  await expect.element(start).toBeEnabled();
});

it("connects a Prusa MINI with only its address and PrusaLink password", async () => {
  const added: unknown[] = [];
  const password = "not-a-real-password";
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.action === "add") added.push(body.config);
    return Response.json({ printers: [] });
  });
  await using screen = await render(panel());
  await screen.getByText("Connect printer").click();
  // Bambu's fields until a Prusa is picked.
  await expect.element(screen.getByPlaceholder("Serial number")).toBeVisible();
  await screen.getByRole("combobox", { name: "Model" }).selectOptions("Prusa MINI");
  await expect.element(screen.getByText(/Settings, Network, PrusaLink/)).toBeVisible();
  expect(screen.getByPlaceholder("Serial number").query()).toBeNull();
  await screen.getByPlaceholder("Printer name").fill("Home MINI");
  await screen.getByPlaceholder("LAN IP address").fill("192.168.1.50");
  await screen.getByPlaceholder("PrusaLink password").fill(password);
  await screen.getByRole("button", { name: "Connect" }).click();
  await vi.waitFor(() =>
    expect(added).toEqual([
      {
        name: "Home MINI",
        model: "Prusa MINI",
        host: "192.168.1.50",
        accessCode: password,
      },
    ]),
  );
});
it("fills in a discovered Prusa, and leaves its model blank unless it says", async () => {
  const added: unknown[] = [];
  const password = "not-a-real-password";
  const devices = [
    { kind: "prusa", host: "192.168.1.50", name: "prusa-mini", model: "Prusa MINI" },
    // A renamed printer says nothing about its model; an XL says one Ink Build doesn't drive.
    { kind: "prusa", host: "192.168.1.51", name: "Shelf", model: "" },
    { kind: "prusa", host: "192.168.1.52", name: "prusa-xl", model: "Prusa XL" },
  ];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.action === "discover") return Response.json({ devices });
    if (body.action === "add") added.push(body.config);
    return Response.json({ printers: [] });
  });
  await using screen = await render(panel());
  await screen.getByText("Connect printer").click();
  await screen.getByText("Discover").click();
  const model = screen.getByRole("combobox", { name: "Model" });
  const field = screen.getByPlaceholder("PrusaLink password");
  await screen.getByRole("button", { name: /prusa-xl/ }).click();
  await expect.element(model).toHaveValue("");
  await expect.element(model).toHaveFocus();
  expect(screen.getByPlaceholder("Serial number").query()).toBeNull();
  await screen.getByRole("button", { name: /Shelf PrusaLink/ }).click();
  await expect.element(model).toHaveValue("");
  await expect.element(model).toHaveFocus();
  await expect.element(screen.getByPlaceholder("LAN IP address")).toHaveValue("192.168.1.51");
  expect(screen.getByPlaceholder("Serial number").query()).toBeNull();
  // Nothing is saved until the person says which machine it is.
  await field.fill(password);
  await screen.getByRole("button", { name: "Connect", exact: true }).click();
  expect((model.element() as HTMLSelectElement).validity.valueMissing).toBe(true);
  expect(added).toEqual([]);
  await screen.getByRole("button", { name: /prusa-mini/ }).click();
  await expect.element(model).toHaveValue("Prusa MINI");
  await expect.element(screen.getByPlaceholder("Printer name")).toHaveValue("prusa-mini");
  await expect.element(screen.getByPlaceholder("LAN IP address")).toHaveValue("192.168.1.50");
  await expect.element(field).toHaveFocus();
  expect(screen.getByPlaceholder("Serial number").query()).toBeNull();
  await field.fill(password);
  await screen.getByRole("button", { name: "Connect", exact: true }).click();
  await vi.waitFor(() =>
    expect(added).toEqual([
      { name: "prusa-mini", model: "Prusa MINI", host: "192.168.1.50", accessCode: password },
    ]),
  );
});
it("shows a Prusa MINI at work without a camera, and stops one waiting at its screen", async () => {
  const mini = { ...cards[0], id: "mini", model: "Prusa MINI", name: "Home MINI", jobToken: "now" };
  let state = "running";
  const actions: Array<Record<string, unknown>> = [];
  using _confirm = stubGlobal("confirm", () => true);
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    actions.push(JSON.parse(String(init.body)));
    return Response.json({ printers: [{ ...mini, state }] });
  });
  await using screen = await render(panel());
  await expect.element(screen.getByText("Printing · 65%")).toBeVisible();
  await screen.getByText("Home MINI").click();
  await expect.element(screen.getByRole("button", { name: "Pause" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Start camera" }).query()).toBeNull();
  state = "attention";
  await expect
    .element(screen.getByText(/waiting for an answer on its own screen/), { timeout: 8000 })
    .toBeVisible();
  await expect.element(screen.getByText("Needs attention")).toBeVisible();
  expect(screen.getByRole("button", { name: "Pause" }).query()).toBeNull();
  await screen.getByRole("button", { name: "Stop" }).click();
  await vi.waitFor(() =>
    expect(actions).toContainEqual(
      expect.objectContaining({ action: "stop", id: "mini", confirm: true, jobToken: "now" }),
    ),
  );
});

it("fills in a discovered Klipper printer, with its port and an optional API key", async () => {
  const added: unknown[] = [];
  const devices = [
    { kind: "moonraker", host: "192.168.1.40", port: 7126, name: "shed", model: "" },
    {
      kind: "moonraker",
      host: "192.168.1.40",
      port: 7125,
      name: "voron-2.4-350",
      model: "Voron 2.4 350",
    },
  ];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.action === "discover") return Response.json({ devices });
    if (body.action === "add") added.push(body.config);
    return Response.json({ printers: [] });
  });
  await using screen = await render(panel());
  await screen.getByText("Connect printer").click();
  await screen.getByText("Discover").click();
  const model = screen.getByRole("combobox", { name: "Model" });
  const port = screen.getByRole("spinbutton", { name: "Moonraker port" });
  // Two Moonrakers on one host, told apart by their ports. An unnamed machine is left to pick.
  await screen.getByRole("button", { name: /shed Klipper · 192.168.1.40:7126/ }).click();
  await expect.element(model).toHaveValue("");
  await expect.element(model).toHaveFocus();
  await expect.element(port).toHaveValue(7126);
  expect(screen.getByPlaceholder("Serial number").query()).toBeNull();
  expect(screen.getByPlaceholder("LAN access code").query()).toBeNull();
  await screen.getByRole("button", { name: /voron-2.4-350/ }).click();
  await expect.element(model).toHaveValue("Voron 2.4 350");
  await expect.element(port).toHaveValue(7125);
  await expect.element(screen.getByPlaceholder("LAN IP address")).toHaveValue("192.168.1.40");
  // No key: Moonraker trusts its LAN by default.
  await screen.getByRole("button", { name: "Connect", exact: true }).click();
  await vi.waitFor(() =>
    expect(added).toEqual([
      {
        name: "voron-2.4-350",
        model: "Voron 2.4 350",
        host: "192.168.1.40",
        port: "7125",
        apiKey: "",
      },
    ]),
  );
});

it("resumes a paused Klipper print without a camera, and shows why a stop was refused", async () => {
  const voron = {
    ...cards[0],
    id: "voron",
    model: "Voron 2.4 350",
    name: "Home Voron",
    state: "pause",
    jobToken: "now",
    elapsed_time: 75,
  };
  const actions: Array<Record<string, unknown>> = [];
  using _confirm = stubGlobal("confirm", () => true);
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    actions.push(body);
    return body.action === "stop"
      ? Response.json(
          { message: "A different print is running now. Nothing was sent." },
          { status: 400 },
        )
      : Response.json({ printers: [voron] });
  });
  await using screen = await render(panel());
  await screen.getByText("Home Voron").click();
  await expect.element(screen.getByText(/1h 15m elapsed/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Start camera" }).query()).toBeNull();
  await screen.getByRole("button", { name: "Resume" }).click();
  await vi.waitFor(() =>
    expect(actions).toContainEqual(
      expect.objectContaining({ action: "resume", id: "voron", confirm: true, jobToken: "now" }),
    ),
  );
  await screen.getByRole("button", { name: "Stop" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("A different print is running now. Nothing was sent.");
});

it("keeps Start print off, and says what to do, while a Klipper printer must not start", async () => {
  const prepared = { token: "t", file: "duct.ink", material: "abs", minutes: 30, grams: 12 };
  const voron = (id: string, extra: Record<string, unknown>) => ({
    id,
    model: "Voron 2.4 350",
    name: id,
    state: "idle",
    prepared,
    ...extra,
  });
  const printers = [
    voron("Sagged", { needsLevel: "QUAD_GANTRY_LEVEL" }),
    voron("Rested", {
      needsLevel: "QUAD_GANTRY_LEVEL",
      prepared: { ...prepared, levels: "QUAD_GANTRY_LEVEL" },
    }),
    voron("Silent", { model: "Voron Trident 300", levelUnknown: "z_tilt" }),
    voron("Paused", { stillPaused: true }),
    voron("Level", {}),
  ];
  using _mock = stubGlobal("fetch", async () => Response.json({ printers }));
  await using screen = await render(panel());
  for (const [name, guidance] of [
    ["Sagged", /run G28, then QUAD_GANTRY_LEVEL/],
    ["Silent", /Check \[z_tilt\] is set up/],
    ["Paused", /Run CLEAR_PAUSE/],
    ["Rested", undefined],
    ["Level", undefined],
  ] as const) {
    await screen.getByText(name, { exact: true }).click();
    const start = screen.getByRole("button", { name: "Start print" });
    if (guidance) {
      await expect.element(screen.getByText(guidance)).toBeVisible();
      await expect.element(start).toBeDisabled();
    } else await expect.element(start).toBeEnabled();
    await screen.getByRole("button", { name: "Back to printers" }).click();
  }
});

it("does not offer to start a sliced part on a gantry that needs leveling", async () => {
  const printers = [
    {
      id: "v",
      model: "Voron Trident 300",
      name: "Trident",
      state: "idle",
      needsLevel: "Z_TILT_ADJUST",
    },
  ];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) =>
    JSON.parse(String(init.body)).action === "slice"
      ? Response.json({ job: "one", printable: true, filename: "duct.gcode" })
      : Response.json({ printers, ink: true }),
  );
  await using screen = await render(
    <Checklist host={null} projectId="test" part="duct" printable />,
  );
  await screen.getByRole("button", { name: "Print Beta" }).click();
  await screen.getByPlaceholder("Project path (.ink or .stl)").fill("duct.ink");
  await screen.getByRole("combobox", { name: "Printer" }).selectOptions("v");
  await expect.element(screen.getByText(/run G28, then Z_TILT_ADJUST/)).toBeVisible();
  await screen.getByText("Slice", { exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Start print" })).toBeDisabled();
});

it("offers to start a slice that levels its own gantry after the motors switched off", async () => {
  const printers = [
    {
      id: "v",
      model: "Voron Trident 300",
      name: "Trident",
      state: "idle",
      needsLevel: "Z_TILT_ADJUST",
    },
  ];
  using _mock = stubGlobal("fetch", async (_url: string, init: RequestInit) =>
    JSON.parse(String(init.body)).action === "slice"
      ? Response.json({
          job: "one",
          printable: true,
          filename: "duct.gcode",
          levels: "Z_TILT_ADJUST",
        })
      : Response.json({ printers, ink: true }),
  );
  await using screen = await render(
    <Checklist host={null} projectId="test" part="duct" printable />,
  );
  await screen.getByRole("button", { name: "Print Beta" }).click();
  await screen.getByPlaceholder("Project path (.ink or .stl)").fill("duct.ink");
  await screen.getByRole("combobox", { name: "Printer" }).selectOptions("v");
  await screen.getByText("Slice", { exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Start print" })).toBeEnabled();
  expect(screen.getByText(/run G28, then Z_TILT_ADJUST/).query()).toBeNull();
});

it("says nothing of a lost level on a Voron with no print waiting", async () => {
  const printers = [
    {
      id: "v",
      model: "Voron Trident 300",
      name: "Trident",
      state: "idle",
      needsLevel: "Z_TILT_ADJUST",
    },
  ];
  using _mock = stubGlobal("fetch", async () => Response.json({ printers }));
  await using screen = await render(panel());
  await screen.getByText("Trident", { exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Back to printers" })).toBeVisible();
  expect(screen.getByText(/run G28/).query()).toBeNull();
});
