// oxlint-disable effecttsgo/node-builtin-import -- Isolated temporary userdata, projects and a fake slicer.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { renderShopMarkdown } from "@t3tools/provider-core/server/inkShopProfile";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { HttpRouter } from "effect/http";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { liveThreadsLayer } from "../mcp/McpToolAccess.testkit.ts";
import { checklist, readChecklistStates, writeChecklistParts } from "./checklist.ts";
import type { InkHttpDeps } from "./http/shared.ts";
import type { Report } from "./printBridge.ts";
import { makePrinterHub, makePrinterRoutes } from "./printersRoutes.ts";
import { savePrivate } from "./printersStore.ts";
import { InkShopToolkit, layer as shopToolsLayer, selectChecklistParts } from "./shopAgentTools.ts";
import { inkShopAppContext, registerShopRuntime } from "./shopContext.ts";
import { createTempDirTracker, fakeBridge } from "./testHelpers.ts";
import type { VendorSecrets } from "./vendorSecrets.ts";

const threadId = ThreadId.make("thread:shop");
// liveThreadShell's project.
const projectId = "project:mcp-test";

const PRINTERS = [
  {
    id: "printer-x1c",
    name: "Left bench",
    model: "X1C",
    host: "192.168.7.41",
    serial: "01S00C3B0900417",
    accessCode: "9f3Kq7Zp",
  },
  {
    id: "printer-x2d",
    name: "Right bench",
    model: "X2D",
    host: "10.20.30.77",
    serial: "0948AB1C2D3E4F",
    accessCode: "Ab12Cd34",
  },
];
const SECRET = "sk-live-fab-0123456789-WXYZ";

const { makeTempDir: temp, cleanup } = createTempDirTracker("ink-shop-tools-");

/** A stored (uncompressed) zip, enough for the slicer bridge's package check. */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text);
    const file = Buffer.from(name);
    const crc = NodeZlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(file.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(file.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, file, data);
    centrals.push(central, file);
    offset += local.length + file.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

interface World {
  readonly base: string;
  readonly root: string;
  /** What the printers were told to do. */
  readonly sent: () => unknown[];
  readonly connects: string[];
  readonly reports: Record<string, Report>;
  readonly hub: ReturnType<typeof makePrinterHub>;
  readonly unregister: () => void;
}
let world: World;
let previousSlicer: string | undefined;

beforeEach(() => {
  const base = temp();
  const root = temp();
  const tools = temp();
  savePrivate(NodePath.join(base, "ink", "printers.json"), PRINTERS);
  NodeFS.mkdirSync(NodePath.join(root, ".ink"));
  NodeFS.writeFileSync(
    NodePath.join(root, ".ink", "shop.md"),
    renderShopMarkdown({
      name: "Garage",
      altitude: "adaptive",
      capabilities: ["3d-printer", "laser"],
      body: "- Sourcing region: United States",
    }),
  );
  NodeFS.writeFileSync(NodePath.join(root, "bracket.ink"), "(body)");
  // A fake Ink Slicer: copies a print package to the requested output and reports like `--json`.
  const pkg = NodePath.join(tools, "package.3mf");
  NodeFS.writeFileSync(
    pkg,
    zip({
      "Metadata/plate_1.gcode": "G28\n",
      "Metadata/project_settings.config": JSON.stringify({ printer_model: "Bambu Lab X2D" }),
      "Metadata/slice_info.config":
        '<config><plate><metadata key="prediction" value="3900"/><metadata key="weight" value="41.27"/></plate></config>',
    }),
  );
  const slicer = NodePath.join(tools, "ink-slicer");
  NodeFS.writeFileSync(
    slicer,
    [
      "#!/bin/sh",
      'out=""; prev=""',
      'for a in "$@"; do case "$prev" in --gcode|--gcode-3mf) out="$a";; esac; prev="$a"; done',
      `cp '${pkg}' "$out"`,
      `echo '{"passed":true,"summary":{"layer_count":212,"estimated_time_s":3890,"filament_mass_g":41.2},"risk_counts":{"overhangs":2,"floating_islands":0,"thin_walls":1,"thermal_hotspots":0},"verification":{"ok":true}}'`,
    ].join("\n"),
    { mode: 0o700 },
  );
  previousSlicer = process.env.INK_SLICER_BIN;
  process.env.INK_SLICER_BIN = slicer;

  const connects: string[] = [];
  const reports: Record<string, Report> = {
    "printer-x1c": {
      state: "running",
      mc_percent: 64,
      mc_remaining_time: 18,
      job: "spacer.gcode.3mf",
      nozzle_temper: 219.6,
      bed_temper: 55,
    },
    "printer-x2d": { state: "idle", nozzle_temper: 28, bed_temper: 24 },
  };
  const bridge = fakeBridge(({ host }) => {
    const { id } = PRINTERS.find((p) => p.host === host)!;
    connects.push(id);
    return reports[id] ?? { state: "offline" };
  });
  const hub = makePrinterHub(base, base, bridge);
  const vendorSecrets: VendorSecrets = {
    status: () => [
      { vendor: "fabworks", configured: true, last4: "WXYZ", fromEnvironment: false },
      { vendor: "digikey", configured: false, last4: null, fromEnvironment: false },
      { vendor: "mouser", configured: false, last4: null, fromEnvironment: true },
      { vendor: "craftcloud", configured: false, last4: null, fromEnvironment: false },
    ],
    env: () => ({ FABWORKS_API_KEY: SECRET }),
    version: () => 1,
    save: () => Effect.void,
    remove: () => Effect.void,
  };
  const unregister = registerShopRuntime({
    baseDir: base,
    printers: hub,
    vendorSecrets,
    resolveProjectRoot: (id) => Effect.succeed(id === projectId ? root : null),
  });
  world = { base, root, sent: bridge.acted, connects, reports, hub, unregister };
});

afterEach(() => {
  world.unregister();
  world.hub.dispose();
  if (previousSlicer === undefined) delete process.env.INK_SLICER_BIN;
  else process.env.INK_SLICER_BIN = previousSlicer;
  cleanup();
});

const layerCaller = Layer.mergeAll(
  Layer.succeed(McpInvocationContext.McpInvocationContext, {
    environmentId: EnvironmentId.make("environment:shop"),
    requestNamespace: "provider:shop",
    thread: {
      threadId,
      providerSessionId: "provider:shop",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["orchestration" as const]),
    issuedAt: 0,
  }),
  liveThreadsLayer,
);
const layerTools = McpToolAccess.HandlersLayer.layer(shopToolsLayer).pipe(
  Layer.provideMerge(layerCaller),
);

const call = (name: keyof typeof InkShopToolkit.tools, params: object) =>
  Effect.gen(function* () {
    const toolkit = yield* InkShopToolkit;
    const results = yield* toolkit
      .handle(name as never, params as never)
      .pipe(Stream.unwrap, Stream.runCollect);
    const last = results.at(-1)!;
    return { result: last.result as never, failed: last.isFailure };
  });

const leaks = (text: string) =>
  PRINTERS.flatMap((p) => [p.host, p.serial, p.accessCode])
    .concat([SECRET, "WXYZ", "FABWORKS_API_KEY"])
    .filter((secret) => text.includes(secret));

it.effect("printer and shop answers never include LAN addresses, serials, codes or keys", () =>
  Effect.gen(function* () {
    // A turn's shop line never connects to printers itself; it shows no state it has not heard.
    const quiet = yield* inkShopAppContext(projectId, world.root);
    expect(world.connects).toEqual([]);
    expect(quiet[0]?.text).toBe(
      "Shop: US | Printers: X1C 256mm, X2D 256x256x260mm | Vendor keys: Fabworks, Mouser",
    );
    const printers = yield* call("ink_list_printers", {});
    const one = yield* call("ink_list_printers", { printerId: "printer-x1c" });
    const shop = yield* call("ink_shop_capabilities", {});
    const context = yield* inkShopAppContext(projectId, world.root);
    expect(leaks(JSON.stringify([printers, one, shop, context]))).toEqual([]);

    expect(printers.result).toMatchObject({
      printers: [
        {
          id: "printer-x1c",
          model: "X1C",
          status: "printing",
          progressPercent: 64,
          remainingMinutes: 18,
          nozzleC: 220,
          buildVolumeMm: { x: 256, y: 256, z: 256 },
        },
        { id: "printer-x2d", model: "X2D", status: "idle", buildVolumeMm: { z: 260 } },
      ],
      slicers: { inkSlicer: true },
    });
    expect(Object.keys((one.result as { printers: unknown[] }).printers)).toHaveLength(1);
    expect(shop.result).toMatchObject({
      profile: "Garage",
      capabilities: ["3d-printer", "laser"],
      sourcingRegion: "us",
      vendors: { keyConnected: ["Fabworks", "Mouser"] },
    });
    expect((shop.result as { vendors: { noKeyNeeded: string[] } }).vendors.noKeyNeeded).toContain(
      "OSH Cut",
    );
    expect(context).toEqual([
      {
        key: "ink_shop",
        text: "Shop: US | Printers: X1C printing 64% 18m left 256mm, X2D idle 256x256x260mm | Vendor keys: Fabworks, Mouser",
      },
    ]);
  }).pipe(Effect.provide(layerTools)),
);

it.effect("checklist updates round-trip through disk and the Parts panel's own reads", () =>
  Effect.gen(function* () {
    const before = yield* call("ink_update_build_checklist", { state: "ordered", vendor: "OSH" });
    expect(before.failed).toBe(true);
    expect(String(before.result)).toContain("Parts panel");

    writeChecklistParts(world.base, projectId, [
      { key: "custom:base-plate", name: "Base plate", vendor: "OSH Cut", quantity: 1 },
      { key: "custom:side-bracket", name: "Side bracket", vendor: "OSH Cut", quantity: 2 },
      { key: "spacer", name: "Spacer 10mm", vendor: null, quantity: 4, printable: true },
      { key: "spacer-tall", name: "Spacer 20mm", vendor: null, quantity: 2, printable: true },
      { key: "bearing", name: "608 bearing", vendor: "McMaster-Carr", quantity: 2 },
    ]);
    const ordered = yield* call("ink_update_build_checklist", {
      state: "ordered",
      vendor: "osh cut",
    });
    expect(ordered.result).toMatchObject({
      progress: { ready: 0, ordered: 2, total: 5 },
      updated: [
        { key: "custom:base-plate", state: "ordered" },
        { key: "custom:side-bracket", state: "ordered" },
      ],
    });
    // An exact key wins over the names it is part of.
    const byKey = yield* call("ink_update_build_checklist", {
      state: "printed",
      parts: ["spacer"],
    });
    expect(byKey.failed).toBe(false);
    expect(byKey.result).toMatchObject({ updated: [{ key: "spacer", state: "printed" }] });
    // A fragment naming two parts changes nothing and lists both.
    const vague = yield* call("ink_update_build_checklist", { state: "printed", parts: ["spac"] });
    expect(vague.failed).toBe(true);
    expect(String(vague.result)).toContain("Spacer 20mm");
    const onHand = yield* call("ink_update_build_checklist", {
      state: "on_hand",
      parts: ["608 BEARING"],
    });
    expect(onHand.result).toMatchObject({ progress: { ready: 2, ordered: 2, total: 5 } });

    // Persisted where the Parts panel reads it, in its own state names.
    expect(checklist(world.base, projectId, "bearing")).toEqual({ state: "onHand" });
    expect(checklist(world.base, projectId, "custom:base-plate")).toEqual({ state: "ordered" });
    expect(readChecklistStates(world.base, "another-project").size).toBe(0);

    const remaining = yield* call("ink_get_build_checklist", { state: "todo" });
    expect(remaining.result).toEqual({
      progress: { ready: 2, ordered: 2, total: 5 },
      parts: [
        { key: "spacer-tall", name: "Spacer 20mm", state: "todo", quantity: 2, printable: true },
      ],
    });
    const reset = yield* call("ink_update_build_checklist", { state: "todo", parts: ["spacer"] });
    expect(reset.result).toMatchObject({ updated: [{ key: "spacer", state: "todo" }] });
    expect(checklist(world.base, projectId, "spacer")).toEqual({ state: null });

    const [context] = yield* inkShopAppContext(projectId, world.root);
    expect(context?.text).toContain("Checklist: 1/5 ready, 2 ordered");
  }).pipe(Effect.provide(layerTools)),
);

it.effect("slicing reports time, filament, layers and risks without touching a printer", () =>
  Effect.gen(function* () {
    const sliced = yield* call("ink_slice_part", { file: "bracket.ink", printerModel: "X2D" });
    expect(sliced.result).toEqual({
      slicer: "ink-slicer",
      minutes: 65,
      grams: 41.2,
      layers: 212,
      verified: true,
      warnings: ["2 overhangs", "1 thin wall"],
    });
    const outside = yield* call("ink_slice_part", { file: "../../etc/passwd" });
    expect(outside.failed).toBe(true);
    expect(world.sent()).toEqual([]);
  }).pipe(Effect.provide(layerTools)),
);

it.effect("a prepared print waits for a confirmed Start print and never starts on its own", () =>
  Effect.gen(function* () {
    // Ink Slicer packages only X2D prints; an X1C slice is download-only and cannot be prepared.
    const unpackaged = yield* call("ink_prepare_print", {
      file: "bracket.ink",
      printerId: "printer-x1c",
    });
    expect(unpackaged.failed).toBe(true);
    expect(String(unpackaged.result)).toContain("X2D");

    const prepared = yield* call("ink_prepare_print", {
      file: "bracket.ink",
      printerId: "printer-x2d",
      material: "petg",
    });
    expect(prepared.result).toMatchObject({
      status: "awaiting_confirmation",
      printer: { id: "printer-x2d", model: "X2D" },
      slice: { minutes: 65, grams: 41.2 },
    });
    // The bot never receives the start token; only the panel's list carries it.
    expect(JSON.stringify(prepared.result)).not.toContain("token");
    const token = world.hub.prepared("printer-x2d")!.token;
    expect(world.sent()).toEqual([]);
    const listed = yield* call("ink_list_printers", { printerId: "printer-x2d" });
    expect(listed.result).toMatchObject({ printers: [{ preparedPrint: { file: "bracket.ink" } }] });

    // The Printers panel's route: no confirmation, wrong token, or a stale token all refuse.
    const routes = makePrinterRoutes(
      {
        config: { baseDir: world.base },
        homeDir: world.base,
        resolveProjectRoot: () => Effect.succeed(world.root),
        auth: {
          getSessionState: () =>
            Effect.succeed({
              authenticated: true,
              permissions: ["orchestration:operate"],
              sessionId: "session",
            }),
        },
      } as unknown as InkHttpDeps,
      world.hub,
    );
    const { handler, dispose } = HttpRouter.toWebHandler(routes.layer, { disableLogger: true });
    const post = (body: Record<string, unknown>) =>
      Effect.promise(() =>
        handler(
          new Request("http://localhost/api/ink/printers", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        ),
      );
    const list = yield* post({ action: "list" });
    const fleet = (yield* Effect.promise(() => list.json())) as {
      printers: Array<{ id: string; prepared?: { token: string } }>;
    };
    expect(fleet.printers.find((p) => p.id === "printer-x2d")?.prepared?.token).toBe(token);
    expect(leaks(JSON.stringify(fleet))).toEqual([]);
    for (const body of [
      { action: "print", id: "printer-x2d", prepared: token },
      { action: "print", id: "printer-x2d", prepared: token, confirm: "yes" },
      { action: "print", id: "printer-x1c", prepared: token, confirm: true },
    ])
      expect((yield* post(body)).status).toBe(400);
    // A forged token gets its own answer so the panel can say nothing was sent.
    expect(
      (yield* post({ action: "print", id: "printer-x2d", prepared: "forged", confirm: true }))
        .status,
    ).toBe(409);
    expect(world.sent()).toEqual([]);
    expect(world.hub.prepared("printer-x2d")?.token).toBe(token);
    // Discarding clears it, so even a later confirmed start has nothing to send.
    expect((yield* post({ action: "discard", id: "printer-x2d", prepared: token })).status).toBe(
      200,
    );
    expect(
      (yield* post({ action: "print", id: "printer-x2d", prepared: token, confirm: true })).status,
    ).toBe(409);
    expect(world.sent()).toEqual([]);
    yield* Effect.promise(() => dispose());
  }).pipe(Effect.provide(layerTools)),
);

/** The slicer bridge finds Bambu Studio and OrcaSlicer on the live PATH. Returns the old one. */
function swapPath(next: string | undefined): string | undefined {
  const previous = process.env.PATH;
  if (next === undefined) delete process.env.PATH;
  else process.env.PATH = next;
  return previous;
}

/** Runs `effect` as on a machine without Bambu Studio or OrcaSlicer. */
const withoutPathSlicers = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => swapPath("")),
    () => effect,
    (path) => Effect.sync(() => swapPath(path)),
  );

it.effect("slicing refusals say what to fix, without naming real paths", () =>
  Effect.gen(function* () {
    NodeFS.writeFileSync(NodePath.join(world.root, "notes.txt"), "hello");
    NodeFS.writeFileSync(NodePath.join(world.root, "spacer.stl"), "solid spacer\nendsolid");
    NodeFS.mkdirSync(NodePath.join(world.root, "parts.ink"));
    const message = (file: string) =>
      call("ink_slice_part", { file }).pipe(
        Effect.map(({ result, failed }) => {
          expect(failed).toBe(true);
          return (result as { message: string }).message;
        }),
      );
    expect(yield* message("missing.ink")).toBe('No file at "missing.ink" in this project.');
    expect(yield* message("../../etc/passwd")).toMatch(/is outside the project/);
    expect(yield* message("notes.txt")).toBe('"notes.txt" is not a .ink or .stl file.');
    expect(yield* message("parts.ink")).toBe('"parts.ink" is not a .ink or .stl file.');
    expect(yield* message(".")).toBe('"." is not a .ink or .stl file.');
    // A link out of the project answers the same whether or not the file beyond it exists.
    const elsewhere = temp();
    NodeFS.writeFileSync(NodePath.join(elsewhere, "real.stl"), "solid x\nendsolid");
    NodeFS.symlinkSync(elsewhere, NodePath.join(world.root, "ext"));
    expect(yield* message("ext/real.stl")).toBe('No file at "ext/real.stl" in this project.');
    expect(yield* message("ext/none.stl")).toBe('No file at "ext/none.stl" in this project.');

    // An .stl needs Bambu Studio or OrcaSlicer; with neither on PATH the bot hears exactly that.
    yield* withoutPathSlicers(
      Effect.gen(function* () {
        expect(yield* message("spacer.stl")).toMatch(/Neither Bambu Studio nor OrcaSlicer/);
        const prepared = yield* call("ink_prepare_print", {
          file: "spacer.stl",
          printerId: "printer-x2d",
        });
        expect((prepared.result as { message: string }).message).toMatch(/OrcaSlicer/);
      }),
    );
    const answers = JSON.stringify(yield* Effect.all([message("missing.ink"), message("/etc")]));
    expect(answers).not.toContain(world.root);
    expect(world.sent()).toEqual([]);
    expect(world.hub.prepared("printer-x2d")).toBeUndefined();
  }).pipe(Effect.provide(layerTools)),
);

it.effect("with no printers set up, printer tools say to add one", () =>
  Effect.gen(function* () {
    for (const printer of PRINTERS) world.hub.store.remove(printer.id);
    const listed = yield* call("ink_list_printers", {});
    expect(listed.result).toMatchObject({ printers: [] });
    for (const [name, params] of [
      ["ink_list_printers", { printerId: "printer-x2d" }],
      ["ink_slice_part", { file: "bracket.ink", printerId: "printer-x2d" }],
      ["ink_prepare_print", { file: "bracket.ink", printerId: "printer-x2d" }],
    ] as const) {
      const answer = yield* call(name, params);
      expect(answer.failed).toBe(true);
      expect((answer.result as { message: string }).message).toBe(
        "No printers are set up. Ask the user to add one in the Printers panel.",
      );
    }
    expect(world.sent()).toEqual([]);
  }).pipe(Effect.provide(layerTools)),
);

it.effect("a print discarded during the status check is no longer awaiting confirmation", () =>
  Effect.gen(function* () {
    const hub = world.hub;
    const views = hub.views;
    hub.views = async (options) => {
      const snapshot = await views(options);
      hub.drop("printer-x2d");
      return snapshot;
    };
    const answer = yield* call("ink_prepare_print", {
      file: "bracket.ink",
      printerId: "printer-x2d",
    });
    expect(answer.failed).toBe(true);
    expect(answer.result).toMatchObject({ message: expect.stringContaining("no longer waiting") });
    expect(world.sent()).toEqual([]);
  }).pipe(Effect.provide(layerTools)),
);

/** Asks every connected printer now, instead of waiting for its next poll. */
const poll = Effect.suspend(() =>
  Effect.forEach(
    [...world.hub.connections.values()],
    ({ monitor }) => Effect.promise(async () => monitor.refresh?.()),
    { concurrency: "unbounded" },
  ),
);

it.effect("a prepared print reports busy, offline and unrecognized printer states", () =>
  Effect.gen(function* () {
    world.reports["printer-x2d"] = { state: "running", mc_percent: 12, job: "other.gcode.3mf" };
    const busy = yield* call("ink_prepare_print", {
      file: "bracket.ink",
      printerId: "printer-x2d",
    });
    expect(busy.result).toMatchObject({
      status: "awaiting_confirmation",
      printer: { id: "printer-x2d", status: "printing" },
    });
    world.reports["printer-x2d"] = { state: "offline" };
    yield* poll;
    const offline = yield* call("ink_prepare_print", {
      file: "bracket.ink",
      printerId: "printer-x2d",
    });
    expect(offline.result).toMatchObject({ printer: { status: "offline" } });
    world.reports["printer-x2d"] = { state: "maintenance" };
    yield* poll;
    const unavailable = yield* call("ink_prepare_print", {
      file: "bracket.ink",
      printerId: "printer-x2d",
    });
    expect(unavailable.result).toMatchObject({ printer: { status: "unknown" } });
    // Preparing again replaced the first hold; nothing reached either printer.
    expect(world.sent()).toEqual([]);
  }).pipe(Effect.provide(layerTools)),
);

/** One representative call per shop tool. A new tool must be added here to pass. */
const EVERY_SHOP_TOOL: Record<keyof typeof InkShopToolkit.tools, ReadonlyArray<object>> = {
  ink_list_printers: [{}, { printerId: "printer-x2d" }, { printerId: "missing" }],
  ink_slice_part: [
    { file: "bracket.ink", printerId: "printer-x2d" },
    { file: "bracket.ink", printerModel: "X1C", material: "abs" },
  ],
  ink_prepare_print: [
    { file: "bracket.ink", printerId: "printer-x2d", material: "petg" },
    { file: "bracket.ink", printerId: "printer-x1c" },
    { file: "bracket.ink", printerId: "missing" },
  ],
  ink_get_build_checklist: [{}, { state: "todo" }],
  ink_update_build_checklist: [{ state: "printed", parts: ["missing"] }],
  ink_shop_capabilities: [{}],
};

it.effect("no shop tool, however called, sends anything to a printer", () =>
  Effect.gen(function* () {
    expect(Object.keys(EVERY_SHOP_TOOL).sort()).toEqual(Object.keys(InkShopToolkit.tools).sort());
    // Both printers idle and ready: the state in which a start would be accepted.
    world.reports["printer-x1c"] = { state: "idle" };
    for (const [name, calls] of Object.entries(EVERY_SHOP_TOOL))
      for (const params of calls) yield* call(name as keyof typeof InkShopToolkit.tools, params);
    // Back to back, as an agent's parallel calls arrive: one slices, the rest are told to wait.
    const raced = yield* Effect.forEach(
      [0, 1, 2],
      () => call("ink_prepare_print", { file: "bracket.ink", printerId: "printer-x2d" }),
      { concurrency: "unbounded" },
    );
    expect(raced.filter((answer) => !answer.failed).length).toBeGreaterThanOrEqual(1);
    for (const answer of raced.filter((entry) => entry.failed))
      expect((answer.result as { message: string }).message).toMatch(/Another slice is running/);
    expect(world.sent()).toEqual([]);
    expect(world.hub.prepared("printer-x2d")).toBeDefined();
  }).pipe(Effect.provide(layerTools)),
);

it("matches checklist parts by key, whole name, then a unique fragment", () => {
  const parts = [
    { key: "a", name: "M3 screw", vendor: "McMaster-Carr", quantity: 8, printable: false },
    { key: "b", name: "M3 screw long", vendor: "McMaster-Carr", quantity: 2, printable: false },
    { key: "c", name: "Lid", vendor: null, quantity: 1, printable: true },
  ];
  expect(selectChecklistParts(parts, ["m3 screw"], undefined).map((p) => p.key)).toEqual(["a"]);
  expect(selectChecklistParts(parts, ["b", "lid"], undefined).map((p) => p.key)).toEqual([
    "b",
    "c",
  ]);
  expect(selectChecklistParts(parts, undefined, "mcmaster").map((p) => p.key)).toEqual(["a", "b"]);
  expect(() => selectChecklistParts(parts, ["screw"], undefined)).toThrow(/matched 2 parts/);
  expect(() => selectChecklistParts(parts, undefined, undefined)).toThrow();
  // Blank selectors would match everything; they are refused.
  expect(() => selectChecklistParts(parts, undefined, " ")).toThrow(/blank/);
  expect(() => selectChecklistParts(parts, [""], undefined)).toThrow(/blank/);
});
