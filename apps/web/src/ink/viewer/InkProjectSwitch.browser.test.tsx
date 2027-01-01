import { useInkSectionCutStore } from "../inkSectionCut";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { page, userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../../test/render";
import { shouldTypeToFocusComposer } from "../../components/chat/composerFocusRedirect";
import { toastManager } from "../../components/ui/toast";
import { enqueueInkHomeSwitch, type InkApiTarget, type InkEventsStreamHandlers } from "../inkApi";
import { InkViewportSettingsSection } from "../InkViewportSettingsSection";
import { InkStageWorldSession } from "../InkViewerOverlay";
import { resolveInkStageSession } from "../inkProjectsHome.logic";
import { useInkExportStore } from "../useInkExport";
import { useInkProcurementStore } from "../useInkProcurement";
import { useInkMarkupStore } from "../InkMarkupOverlay";
import { captureInkMarkupAttachment } from "../inkMarkupCapture";
import type { SimOverlay, ViewportHandle, ViewportOptions } from "../vendor/ink-viewport.js";
import { NOOP_ACTIONS, type InkEngineStateSummary, type InkSseEventPayload } from "./types";
import { runViewportSnapshot } from "./stageFrame";
import { playerFrame } from "./viewportPlayer";
import { pointAtPart } from "./partPointer";
import { useInkViewerStore } from "./viewerStore";

vi.mock("./partPointer", { spy: true });

interface FakeStream {
  readonly target: InkApiTarget | null | undefined;
  readonly handlers: InkEventsStreamHandlers;
  readonly close: ReturnType<typeof vi.fn>;
}

interface PendingBundle {
  readonly path: string;
  readonly target: InkApiTarget | null | undefined;
  readonly signal: AbortSignal | null | undefined;
  readonly resolve: (revision: number) => void;
}

/** A scripted engine: every SSE stream, JSON request, bundle fetch and viewport the stage makes. */
const engine = vi.hoisted(() => ({
  streams: [] as FakeStream[],
  requests: [] as Array<{
    readonly url: string;
    readonly body: Record<string, unknown> | undefined;
    readonly target: InkApiTarget | null | undefined;
  }>,
  bundles: [] as PendingBundle[],
  /** Unless this is set, when it rejects. */
  abortable: false,
  /** Told of each piece of the scene on its way. */
  heard: undefined as (() => void) | undefined,
  /** When set, a scene's bytes wait for it. */
  holdBody: null as null | Promise<void>,
  /** How many requests for a scene find no connection. */
  refused: 0,
  viewports: [] as ViewportHandle[],
  /** What each viewport was booted with, in boot order. */
  viewportOptions: [] as ViewportOptions[],
  /** The camera every scripted viewport's player reports. */
  camera: { eye: [100, -100, 80], center: [0, 0, 0] } as {
    eye: number[];
    center: number[];
    /** False once someone has put it there themselves. */
    whole?: boolean;
  },
  /** The [lo, hi] box of the scene each scripted viewport shows. */
  bounds: [
    [-50, -50, 0],
    [50, 50, 20],
  ] as [number[], number[]],
  /** When set, the next viewport boot waits for the test to finish it. */
  holdBoot: null as null | { resolve: () => void },
  /** How many viewport boots, from the next on, fail as they do where the device is lost in them. */
  failBoots: 0,
  /** When set, each `/api/ink/open` waits here for the test to answer it. */
  heldOpens: null as null | Array<{
    readonly file: unknown;
    readonly answer: (ok: boolean) => void;
    /** Settles after the stage's own handler of this answer has run. */
    readonly handled: Promise<unknown>;
  }>,
  /** When set, each `/api/ink/status` waits here for the test to answer it. */
  heldStatus: null as null | Array<{
    readonly answer: (body: Record<string, unknown>) => void;
  }>,
  /** When set, each `/api/ink/inspect` waits here for the test to say whether the engine took it. */
  heldInspects: null as null | Array<(ok: boolean) => void>,
  selectReply: null as (() => Promise<{ ok: boolean; status: number; body: object }>) | null,
  /** Optional handler for overlay POST requests via `inkJsonRequest`. */
  overlayPostResponse: null as
    | null
    | ((url: string) => Promise<{ ok: boolean; status: number; body: Record<string, unknown> }>),
  /** Optional decoded overlay returned when `/api/ink/overlay/*` is fetched. */
  decodedOverlay: null as SimOverlay | null,
  /** When set, answers any JSON request it returns a reply for. */
  jsonReply: null as
    | null
    | ((url: string) => Promise<{ ok: boolean; status: number; body: object }> | null),
}));

vi.mock("../inkApi", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openInkEventsStream: (target: InkApiTarget | null, handlers: InkEventsStreamHandlers) => {
    const stream = { target, handlers, close: vi.fn() };
    engine.streams.push(stream);
    return { close: stream.close };
  },
  inkJsonRequest: (
    url: string,
    body: Record<string, unknown> | undefined,
    target: InkApiTarget | null,
  ) => {
    engine.requests.push({ url, body, target });
    const scripted = engine.jsonReply?.(url);
    if (scripted) return scripted;
    if (url === "/api/ink/select" && engine.selectReply) return engine.selectReply();
    if (url === "/api/ink/open" && engine.heldOpens) {
      let answer: (ok: boolean) => void = () => undefined;
      const reply = new Promise<{ ok: boolean; status: number; body: object }>((resolve) => {
        answer = (ok) => resolve({ ok, status: ok ? 200 : 500, body: {} });
      });
      // Registered after the stage's handler, so awaiting it means that handler has run.
      const handled = Promise.resolve().then(() => reply);
      engine.heldOpens.push({ file: body?.file, answer, handled });
      return reply;
    }
    if (url === "/api/ink/inspect" && engine.heldInspects) {
      return new Promise<{ ok: boolean; status: number; body: object }>((resolve) => {
        engine.heldInspects!.push((ok) => resolve({ ok, status: ok ? 200 : 503, body: {} }));
      });
    }
    if (url === "/api/ink/status" && engine.heldStatus) {
      return new Promise<{ ok: boolean; status: number; body: Record<string, unknown> }>(
        (resolve) => {
          engine.heldStatus!.push({
            answer: (replyBody) => resolve({ ok: true, status: 200, body: replyBody }),
          });
        },
      );
    }
    if (url === "/api/ink/overlays/verify" && engine.overlayPostResponse) {
      return engine.overlayPostResponse(url);
    }
    return Promise.resolve({ ok: true, status: 200, body: {} });
  },
  inkFetch: (target: InkApiTarget | null, path: string, init: RequestInit = {}) => {
    if (path.startsWith("/api/ink/overlay/") && engine.decodedOverlay) {
      return Promise.resolve(new Response(new Uint8Array([1]), { status: 200 }));
    }
    if (path.startsWith("/api/ink/snapshot-bundle/")) {
      return Promise.resolve(new Response("INKB"));
    }
    if (!path.startsWith("/api/ink/bundle")) {
      return Promise.resolve(new Response("{}", { status: 404 }));
    }
    if (engine.refused > 0) {
      engine.refused -= 1;
      return Promise.reject(new Error("The environment is not connected."));
    }
    // Deliberately ignores abort, so a late reply tests the stage's own superseded guard.
    return new Promise<Response>((resolve, reject) => {
      if (engine.abortable)
        init.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      engine.bundles.push({
        path,
        target,
        signal: init.signal,
        resolve: (revision) =>
          resolve(
            new Response(new TextEncoder().encode("INKB....").buffer, {
              headers: { "x-ink-bundle-revision": String(revision) },
            }),
          ),
      });
    });
  },
}));

vi.mock("../vendor/ink-viewport.js", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    parseInkvAsync: (buffer: ArrayBuffer) =>
      engine.decodedOverlay
        ? Promise.resolve(engine.decodedOverlay)
        : (original.parseInkvAsync as (buf: ArrayBuffer) => Promise<SimOverlay>)(buffer),
    createViewport: vi.fn((_canvas: HTMLCanvasElement, options: ViewportOptions) => {
      engine.viewportOptions.push(options);
      if (engine.failBoots > 0) {
        engine.failBoots -= 1;
        return Promise.reject(new Error("A valid external Instance reference no longer exists."));
      }
      const tick = (now: number) => {
        frame = requestAnimationFrame(tick);
        options.onFrame?.(now);
      };
      let frame = requestAnimationFrame(tick);
      const handle = {
        player: {
          setOrthographic: vi.fn(),
          matchParts: (query: string) => (query === "root/arm" ? [0] : []),
          getCameraState: () => ({
            eye: [...engine.camera.eye],
            center: [...engine.camera.center],
            yaw: 0,
            pitch: 0,
            radius: 1,
            time: 0,
            whole: engine.camera.whole ?? true,
          }),
          state: { sweptBounds: () => engine.bounds },
          get gbufState() {
            return this.state;
          },
          passes: { eye: {} },
          presentedFrame: null,
          time: 0,
        },
        bundleRevision: null,
        supportsTransformOverrides: true,
        receive: async (body: ReadableStream<Uint8Array>, heard?: () => void) => {
          engine.heard = heard;
          await engine.holdBody;
          return new Response(body).arrayBuffer();
        },
        // Like the real player, only a reload of the scene it holds keeps its time.
        load: vi.fn(
          async (_: ArrayBuffer, options?: { revision?: number; preserveCamera?: boolean }) => {
            if (!options?.preserveCamera || handle.bundleRevision === null) {
              Object.assign(handle.player, { time: 0 });
            }
            Object.assign(handle, { bundleRevision: options?.revision ?? null });
          },
        ),
        destroy: vi.fn(() => cancelAnimationFrame(frame)),
        setStudio: vi.fn(),
        setQuality: vi.fn(),
        setScrollPans: vi.fn(),
        getResolvedQuality: () => "performance",
        captureSnapshot: vi.fn(),
        clearSimOverlays: vi.fn(),
        setSimOverlays: vi.fn(),
        selectPart: vi.fn((query: string | null) => (query === "root/arm" ? [0] : [])),
        selectInstance: vi.fn(),
        // Only root/arm has geometry; framing it flies the camera there.
        focusPart: vi.fn((query: string) => {
          if (!query) return true;
          if (query !== "root/arm") return false;
          engine.camera = { eye: [40, -60, 50], center: [12, 0, 8] };
          return true;
        }),
        resetHome: vi.fn(() => {
          engine.camera = { eye: [100, -100, 80], center: [0, 0, 0] };
        }),
        setCameraPose: vi.fn((eye: number[], target: number[]) => {
          engine.camera = { eye: [...eye], center: [...target] };
        }),
        setTime: vi.fn((time: number) => {
          Object.assign(handle.player, {
            time,
            presentedFrame: { time, startedAt: Number.MAX_SAFE_INTEGER },
          });
        }),
        setPartOverrides: vi.fn(),
        clearPartOverrides: vi.fn(),
        setSlicePlane: vi.fn(),
        setPlaying: vi.fn(),
        setFitInsets: vi.fn(),
      } as unknown as ViewportHandle;
      engine.viewports.push(handle);
      const held = engine.holdBoot;
      if (!held) return Promise.resolve(handle);
      engine.holdBoot = null;
      return new Promise<ViewportHandle>((resolve) => {
        held.resolve = () => resolve(handle);
      });
    }),
  };
});

const LIMESTONE_ROOT = "/work/limestone";
const ARBOR_ROOT = "/work/arbor-press";
const ARBOR_MODEL = `${ARBOR_ROOT}/arbor_press.ink`;

function sessionFor(id: string, workspaceRoot: string) {
  return resolveInkStageSession({
    hasShownTarget: true,
    routeProjectResolved: true,
    activeProject: { environmentId: "local" as EnvironmentId, id, workspaceRoot },
  });
}

const LIMESTONE = sessionFor("limestone", LIMESTONE_ROOT);
const ARBOR_PRESS = sessionFor("arbor-press", ARBOR_ROOT);

const LIMESTONE_BUILT: InkEngineStateSummary = {
  instanceId: "limestone-engine",
  project: LIMESTONE_ROOT,
  modelName: "Limestone",
  file: "limestone.ink",
  fileAbs: `${LIMESTONE_ROOT}/limestone.ink`,
  bundleRevision: 4,
  build: { state: "ok" },
  catalog: [{ name: "Limestone", path: `${LIMESTONE_ROOT}/limestone.ink` }],
};

/** What a freshly spawned pooled engine first reports for ArborPress: nothing open yet. */
const ARBOR_FRESH: InkEngineStateSummary = {
  instanceId: "arbor-engine",
  project: ARBOR_ROOT,
  file: null,
  fileAbs: null,
  bundleRevision: 0,
  build: { state: "empty" },
  catalog: [{ name: "ArborPress", path: ARBOR_MODEL }],
};

const ARBOR_BUILT: InkEngineStateSummary = {
  ...ARBOR_FRESH,
  modelName: "ArborPress",
  file: "arbor_press.ink",
  fileAbs: ARBOR_MODEL,
  bundleRevision: 1,
  build: { state: "ok" },
};

function lastStream(): FakeStream {
  const stream = engine.streams.at(-1);
  if (!stream) throw new Error("No engine stream is open.");
  return stream;
}

function emitState(stream: FakeStream, state: InkEngineStateSummary) {
  stream.handlers.onMessage({ event: "ink", data: JSON.stringify({ type: "state", state }) });
}

function emitPlayback(stream: FakeStream, action: string, revision = 4) {
  stream.handlers.onMessage({
    event: "ink",
    data: JSON.stringify({ type: "playback_command", action, bundle_revision: revision }),
  });
}

function posted(url: string) {
  return engine.requests.filter((request) => request.url === url);
}

/** A slider write's own fields, without who wrote it and against what. */
function bareWrite(body: unknown) {
  const { writer: _writer, expect: _expect, ...rest } = (body ?? {}) as Record<string, unknown>;
  return rest;
}

function canvasShown(): boolean {
  const canvas = document.querySelector("canvas");
  return canvas !== null && !canvas.parentElement!.classList.contains("invisible");
}

/** The stage booted for the session: its stream is open and its viewport is up. */
async function waitForStage(streams: number, viewports: number) {
  await vi.waitFor(() => {
    expect(engine.streams).toHaveLength(streams);
    expect(engine.viewports).toHaveLength(viewports);
    expect(useInkViewerStore.getState().actions).not.toBe(NOOP_ACTIONS);
  });
}

function expectStoresUnloaded() {
  const viewer = useInkViewerStore.getState();
  expect(viewer.engineState).toBeNull();
  expect(viewer.sceneVisible).toBe(false);
  expect(viewer.activeTarget).toBeNull();
  expect(viewer.actions).toBe(NOOP_ACTIONS);
  expect(viewer.openingModelPath).toBeNull();
  expect(useInkProcurementStore.getState().target).toBeNull();
  expect(useInkExportStore.getState().target).toBeNull();
}

function emitCamera(stream: FakeStream, command: Omit<InkSseEventPayload, "type">) {
  stream.handlers.onMessage({
    event: "ink",
    data: JSON.stringify({ type: "camera_command", ...command }),
  });
}

/** Boots Limestone and puts its model on screen with the stage open. */
async function openLimestoneScene(prepare?: (viewport: ViewportHandle) => void) {
  await waitForStage(1, 1);
  prepare?.(engine.viewports[0]!);
  emitState(lastStream(), LIMESTONE_BUILT);
  await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
  engine.bundles[0]!.resolve(4);
  await vi.waitFor(() => expect(canvasShown()).toBe(true));
  useInkViewerStore.getState().setOpen(true);
}

/**
 * Gives `viewport` instance paths per revision, and a manifest placing each instance: every path
 * sits at the origin unless `placed[revision][path]` moves it along x.
 */
function fakeScenes(
  viewport: ViewportHandle,
  scenes: Record<number, string[]>,
  placed: Record<number, Record<string, number>> = {},
) {
  const paths = () => scenes[viewport.bundleRevision ?? 4] ?? [];
  Object.assign(viewport.player, {
    getInstancePaths: paths,
    getSelectedInstances: () => [],
    matchParts: (query: string) => paths().flatMap((path, i) => (path === query ? [i] : [])),
    getManifest: () => {
      const x = placed[viewport.bundleRevision ?? 4] ?? {};
      return {
        instances: paths().map((path) => ({
          path,
          body: 0,
          xf: [1, 0, 0, 0, 1, 0, 0, 0, 1, x[path] ?? 0, 0, 0],
        })),
        bodies: [{ bounds_lo: [0, 0, 0], bounds_hi: [1, 1, 1] }],
      };
    },
  });
  Object.assign(viewport, { selectInstances: vi.fn() });
}

/** The overrides the viewport draws now: the last of `setPartOverrides` and `clearPartOverrides`. */
function drawnOverrides(viewport: ViewportHandle): Map<number, Record<string, unknown>> {
  const set = vi.mocked(viewport.setPartOverrides).mock;
  const clear = vi.mocked(viewport.clearPartOverrides).mock;
  const setAt = set.invocationCallOrder.at(-1) ?? -1;
  const clearAt = clear.invocationCallOrder.at(-1) ?? -1;
  if (setAt < clearAt || setAt < 0) return new Map();
  return set.lastCall![0] as Map<number, Record<string, unknown>>;
}

function stage(session: typeof LIMESTONE, covered = false) {
  return <InkStageWorldSession session={session} covered={covered} resolvedTheme="light" />;
}

/** Rebuilds the Limestone model on screen as `revision`, now spanning `bounds`. */
async function rebuildLimestone(revision: number, bounds: [number[], number[]]) {
  const viewport = engine.viewports.at(-1)!;
  const selections = vi.mocked(viewport.selectPart).mock.calls.length;
  engine.bounds = bounds;
  emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: revision });
  await vi.waitFor(() => expect(engine.bundles.length).toBeGreaterThan(revision - 4));
  engine.bundles.at(-1)!.resolve(revision);
  // Every shown scene re-applies the selection, just after the stage has framed it.
  await vi.waitFor(() =>
    expect(vi.mocked(viewport.selectPart).mock.calls.length).toBeGreaterThan(selections),
  );
}

/** The whole-model fits the stage itself asked the viewport for. */
function modelFits(viewport: ViewportHandle): number {
  return vi.mocked(viewport.focusPart).mock.calls.filter(([query]) => query === "").length;
}

const TALLER: [number[], number[]] = [
  [-50, -50, 0],
  [50, 50, 140],
];

/** Starts a test on a fresh scripted engine and leaves the viewer store empty when it ends. */
function freshEngine(): Disposable {
  engine.streams.length = 0;
  engine.requests.length = 0;
  engine.bundles.length = 0;
  engine.viewports.length = 0;
  engine.viewportOptions.length = 0;
  engine.camera = { eye: [100, -100, 80], center: [0, 0, 0] };
  engine.bounds = [
    [-50, -50, 0],
    [50, 50, 20],
  ];
  engine.holdBoot = null;
  engine.failBoots = 0;
  engine.refused = 0;
  engine.abortable = false;
  engine.holdBody = null;
  engine.heard = undefined;
  engine.heldOpens = null;
  engine.heldStatus = null;
  engine.heldInspects = null;
  engine.selectReply = null;
  engine.overlayPostResponse = null;
  engine.decodedOverlay = null;
  engine.jsonReply = null;
  // The stage checks for WebGPU before booting; the viewport itself is scripted.
  const fakedGpu = !("gpu" in navigator);
  if (fakedGpu) Object.defineProperty(navigator, "gpu", { value: {}, configurable: true });
  return {
    [Symbol.dispose]: () => {
      useInkViewerStore.getState().clearScene();
      if (fakedGpu) Reflect.deleteProperty(navigator, "gpu");
    },
  };
}

describe("Ink Build viewer project sessions", () => {
  it("draws a scene named before the connection is back, once it is", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    engine.refused = 2;
    await waitForStage(1, 1);
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    expect(engine.refused).toBe(0);
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    expect(page.getByRole("button", { name: "Retry" }).elements()).toHaveLength(0);
  });

  it("asks again for a scene on its way when the connection turns out dead", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    engine.abortable = true;
    await waitForStage(1, 1);
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    lastStream().handlers.onOpen?.(null);
    expect(engine.bundles).toHaveLength(1);
    lastStream().handlers.onOpen?.(Infinity);
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    expect(page.getByRole("button", { name: "Retry" }).elements()).toHaveLength(0);
  });

  it("lets a scene that still comes in come, however slow the connection", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    engine.abortable = true;
    const rest = Promise.withResolvers<void>();
    engine.holdBody = rest.promise;
    await waitForStage(1, 1);
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(engine.heard).toBeDefined());
    engine.heard!();
    lastStream().handlers.onOpen?.(0);
    expect(engine.bundles[0]!.signal!.aborted).toBe(false);
    rest.resolve();
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    expect(engine.bundles).toHaveLength(1);
  });

  it("says when contact with the engine is lost, over a picture still in use, till it is heard", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const lost = page.getByText("Lost contact with the engine, trying again");
    const cube = page.getByLabelText("View cube");
    await vi.waitFor(() => expect(cube.elements()).toHaveLength(1));
    const drop = () => lastStream().handlers.onError?.(new Error("Ink event stream went silent"));

    drop();
    expect(lost.elements()).toHaveLength(0);
    await vi.waitFor(() => expect(lost.elements()).toHaveLength(1), { timeout: 6_000 });
    // The next try gets no answer either: still lost, with the last picture up and usable.
    drop();
    expect(lost.elements()).toHaveLength(1);
    expect(page.getByText("This picture may be out of date.").elements()).toHaveLength(1);
    expect(canvasShown()).toBe(true);
    expect(cube.elements()).toHaveLength(1);
    // Nor does it stand in the way of a failure with something to press.
    engine.viewportOptions[0]!.onError?.("Buffer is too small");
    await vi.waitFor(() => {
      expect(page.getByRole("button", { name: "Retry" }).elements()).toHaveLength(1);
      expect(lost.elements()).toHaveLength(1);
    });
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() => expect(lost.elements()).toHaveLength(0));
  });

  it("switches projection from viewer settings and P, leaving typed P alone", async () => {
    using _engine = freshEngine();
    await using screen = await render(
      <>
        {stage(LIMESTONE)}
        <InkViewportSettingsSection />
        <input aria-label="Draft" />
      </>,
    );
    await openLimestoneScene();
    const projection = engine.viewports[0]!.player.setOrthographic;
    const perspective = screen.getByRole("button", { name: "Perspective", exact: true });
    await expect.element(perspective).toHaveAttribute("aria-pressed", "true");
    await screen.getByRole("button", { name: "Orthographic", exact: true }).click();
    expect(projection).toHaveBeenCalledWith(true);
    expect(localStorage.getItem("ink.viewport.projection")).toBe("orthographic");
    const key = () => new KeyboardEvent("keydown", { key: "p", bubbles: true });
    screen.getByLabelText("Draft").element().dispatchEvent(key());
    expect(projection).toHaveBeenCalledTimes(1);
    window.dispatchEvent(key());
    expect(projection).toHaveBeenLastCalledWith(false);
    await expect.element(perspective).toHaveAttribute("aria-pressed", "true");
    expect(localStorage.getItem("ink.viewport.projection")).toBe("perspective");
    expect(screen.getByRole("button", { name: "Switch to orthographic" }).query()).toBeNull();
    localStorage.removeItem("ink.viewport.projection");
  });

  it("declines on the wrong thread first, then lets the matching viewer finish queued work", async () => {
    using _engine = freshEngine();
    const tab = (id: string, covered = false) => (
      <InkStageWorldSession
        session={LIMESTONE}
        threadId={ThreadId.make(id)}
        covered={covered}
        resolvedTheme="light"
      />
    );
    await using _other = await render(tab("other"));
    await waitForStage(1, 1);
    let stream = lastStream();
    useInkViewerStore.getState().setOpen(true);
    emitState(stream, { ...LIMESTONE_BUILT, timeSpan: [0, 11] });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    const send = (type: string, id?: string) =>
      stream.handlers.onMessage({
        event: "ink",
        data: JSON.stringify({
          type,
          request_id: id,
          origin: "here",
          bundle_revision: 4,
          action: "pause",
          focus: "root/arm",
        }),
      });
    const replies = () => posted("/api/ink/command-reply");
    send("camera_command", "opaque /+id");
    send("playback_command", "p");
    send("playhead_request", "read");
    send("playhead_request");
    expect(replies().map((r) => r.body)).toEqual(
      ["opaque /+id", "p", "read"].map((request_id) => ({
        kind: "declined",
        request_id,
        bundle_revision: 4,
      })),
    );
    expect(replies().every((r) => r.target === stream.target)).toBe(true);
    await using screen = await render(tab("here"));
    await waitForStage(2, 2);
    stream = lastStream();
    useInkViewerStore.getState().setOpen(true);
    emitState(stream, { ...LIMESTONE_BUILT, timeSpan: [0, 11] });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    send("camera_command", "opaque /+id");
    send("playback_command", "p");
    expect(replies()).toHaveLength(3);
    engine.bundles[1]!.resolve(4);
    await vi.waitFor(() =>
      expect(
        replies()
          .slice(3)
          .map((r) => r.body?.kind)
          .sort(),
      ).toEqual(["camera", "playback"]),
    );
    await screen.rerender(tab("here", true));
    send("camera_command", "covered");
    expect(replies().at(-1)?.body).toMatchObject({ kind: "declined", request_id: "covered" });
    await screen.rerender(tab("here"));
    using _hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    for (const type of ["camera_command", "playback_command", "playhead_request"]) send(type, type);
    expect(
      replies()
        .slice(-3)
        .map((r) => r.body?.kind),
    ).toEqual(["declined", "declined", "declined"]);
  });

  it("declines queued work when the tab becomes hidden while loading", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const stream = lastStream();
    useInkViewerStore.getState().setOpen(true);
    emitState(stream, { ...LIMESTONE_BUILT, timeSpan: [0, 11] });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    emitCamera(stream, { request_id: "camera", bundle_revision: 4, focus: "root/arm" });
    stream.handlers.onMessage({
      event: "ink",
      data: JSON.stringify({
        type: "playback_command",
        request_id: "play",
        action: "play",
        bundle_revision: 4,
      }),
    });
    const replies = () => posted("/api/ink/command-reply");
    expect(replies()).toHaveLength(0);
    using _hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() =>
      expect(replies().map((r) => r.body?.kind)).toEqual(["declined", "declined"]),
    );
    expect(
      replies()
        .map((r) => r.body?.request_id)
        .sort(),
    ).toEqual(["camera", "play"]);
  });

  it("answers a live read without confirming a stalled render or disturbing playback", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const stream = lastStream();
    const store = useInkViewerStore.getState;
    store().setOpen(true);
    emitState(stream, { ...LIMESTONE_BUILT, t: 5, timeSpan: [2, 13] });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(store().sceneVisible && store().motion.span).toEqual([2, 13]));
    const player = engine.viewports[0]!.player;
    const draw = vi.mocked(engine.viewports[0]!.setTime);
    draw.mockImplementation((time: number) => {
      Object.assign(player, { time });
    });
    const before = 0;
    Object.assign(player, { presentedFrame: { time: 5, startedAt: before } });
    const send = (payload: Record<string, unknown>) =>
      stream.handlers.onMessage({
        event: "ink",
        data: JSON.stringify({ bundle_revision: 4, ...payload }),
      });
    const replies = () => posted("/api/ink/command-reply").map((request) => request.body);
    send({ type: "playback_command", action: "restart", request_id: "show" });
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(2.05));
    Object.assign(player, { presentedFrame: { time: 5.1, startedAt: before } });
    const tick = store().motion.time;
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(tick));
    send({ type: "playhead_request", request_id: "old", bundle_revision: 3 });
    send({ type: "playhead_request", request_id: "elsewhere", origin: "elsewhere" });
    expect(replies()).toEqual([
      { kind: "declined", request_id: "old", bundle_revision: 3 },
      { kind: "declined", request_id: "elsewhere", bundle_revision: 4 },
    ]);
    const live = store().motion.time;
    send({ type: "playhead_request", request_id: "read" });
    expect(replies().slice(2)).toEqual([
      { kind: "playback", request_id: "read", bundle_revision: 4, playing: true, t: live },
    ]);
    expect(store().motion.playing).toBe(true);
    Object.assign(player, { presentedFrame: { time: live, startedAt: Number.MAX_SAFE_INTEGER } });
    await vi.waitFor(() => expect(replies()[3]).toMatchObject({ request_id: "show", t: live }));
  });

  it("confirms playback after the matching clock advances, and pause at the held time", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const stream = lastStream();
    const store = useInkViewerStore.getState;
    store().setOpen(true);
    emitState(stream, { ...LIMESTONE_BUILT, t: 5, timeSpan: [2, 13] });
    const send = (action: string, id: string, revision = 4) =>
      stream.handlers.onMessage({
        event: "ink",
        data: JSON.stringify({
          type: "playback_command",
          action,
          bundle_revision: revision,
          request_id: id,
        }),
      });
    const replies = () => posted("/api/ink/command-reply").map((request) => request.body);
    send("restart", "start");
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    expect(replies()).toEqual([]);
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(replies()).toHaveLength(1));
    expect(replies()[0]).toMatchObject({
      kind: "playback",
      request_id: "start",
      bundle_revision: 4,
      playing: true,
    });
    expect(Number(replies()[0]?.t)).toBeGreaterThan(2);
    expect(Number(replies()[0]?.t)).toBeLessThan(5);
    send("pause", "hold");
    const held = store().motion.time;
    expect(replies()[1]).toEqual({
      kind: "playback",
      request_id: "hold",
      bundle_revision: 4,
      playing: false,
      t: held,
    });
    send("restart", "old", 3);
    store().beginMotionScrub();
    send("play", "during-drag");
    store().endMotionScrub();
    expect(replies().slice(2)).toEqual([
      { kind: "declined", request_id: "old", bundle_revision: 3 },
      { kind: "declined", request_id: "during-drag", bundle_revision: 4 },
    ]);
    expect(store().motion.playing).toBe(false);
  });

  it("does not start an expired flight or clock after a slow first load", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const stream = lastStream();
    const store = useInkViewerStore.getState;
    store().setOpen(true);
    emitState(stream, { ...LIMESTONE_BUILT, t: 5, timeSpan: [2, 13] });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    using clock = vi.spyOn(performance, "now");
    clock.mockReturnValue(0);
    emitCamera(stream, { request_id: "camera", bundle_revision: 4, focus: "root/arm" });
    stream.handlers.onMessage({
      event: "ink",
      data: JSON.stringify({
        type: "playback_command",
        action: "restart",
        bundle_revision: 4,
        request_id: "play",
      }),
    });
    clock.mockReturnValue(31_000);
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    expect(engine.viewports[0]!.focusPart).not.toHaveBeenCalled();
    expect(store().motion.playing).toBe(false);
    expect(posted("/api/ink/command-reply")).toEqual([]);
  });

  it("confirms a slow flight already underway after the queue deadline", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    using _timers = fakeTimers();
    emitCamera(lastStream(), { request_id: "slow", bundle_revision: 4, focus: "root/arm" });
    const player = engine.viewports[0]!.player;
    Object.assign(player, { fly: {} });
    vi.advanceTimersByTime(26_000);
    expect(posted("/api/ink/command-reply")).toEqual([]);
    Object.assign(player, { fly: null });
    vi.advanceTimersByTime(1000);
    expect(posted("/api/ink/command-reply").at(-1)?.body).toMatchObject({
      request_id: "slow",
      kind: "camera",
    });
  });

  it("reports only settled camera commands including refocus, and rejects missing geometry", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const viewport = engine.viewports[0]!;
    const replies = () => posted("/api/ink/command-reply").map((request) => request.body);
    using _timers = fakeTimers();
    const focus = (id: string, part = "root/arm", revision = 4) =>
      emitCamera(lastStream(), { request_id: id, bundle_revision: revision, focus: part });
    focus("old", "root/arm", 3);
    expect(replies()).toEqual([{ kind: "declined", request_id: "old", bundle_revision: 3 }]);
    engine.requests.length = 0;
    expect(viewport.focusPart).not.toHaveBeenCalled();
    focus("first");
    Object.assign(viewport.player, { fly: {} });
    vi.advanceTimersByTime(1000);
    expect(replies()).toEqual([]);
    Object.assign(viewport.player, { fly: null });
    vi.advanceTimersByTime(1000);
    focus("same");
    const canvas = document.querySelector("canvas")!;
    canvas.dispatchEvent(new PointerEvent("pointerdown"));
    window.dispatchEvent(new PointerEvent("pointerup"));
    vi.advanceTimersByTime(1000);
    const expected = {
      kind: "camera",
      camera: { eye: [40, -60, 50], target: [12, 0, 8] },
      focus: "root/arm",
      bundle_revision: 4,
    };
    expect(replies()).toMatchObject([
      { ...expected, request_id: "first" },
      { ...expected, request_id: "same" },
    ]);
    focus("bad", "missing");
    expect(replies().at(-1)).toEqual({
      kind: "missing_focus",
      request_id: "bad",
      bundle_revision: 4,
    });
    focus("interrupted");
    document.querySelector("canvas")!.dispatchEvent(new WheelEvent("wheel"));
    vi.advanceTimersByTime(1000);
    expect(replies().at(-1)).toMatchObject({
      kind: "camera_interrupted",
      request_id: "interrupted",
    });

    focus("drag");
    canvas.dispatchEvent(new PointerEvent("pointerdown"));
    canvas.dispatchEvent(new PointerEvent("pointermove", { buttons: 1 }));
    engine.camera = { eye: [99, -20, 35], center: [2, 3, 4] };
    vi.advanceTimersByTime(1000);
    expect(replies()).toHaveLength(5);
    expect(replies().at(-1)).toMatchObject({ kind: "camera_interrupted", request_id: "drag" });
    window.dispatchEvent(new PointerEvent("pointerup"));
    vi.advanceTimersByTime(1000);
    expect(posted("/api/ink/camera").at(-1)?.body).toEqual({
      camera: { eye: engine.camera.eye, target: engine.camera.center },
    });

    emitCamera(lastStream(), { request_id: "fit", bundle_revision: 4, view: "top" });
    expect(viewport.focusPart).toHaveBeenLastCalledWith("", true, "top");
    useInkViewerStore.getState().actions.resetView();
    expect(replies().at(-1)).toMatchObject({ kind: "camera_interrupted", request_id: "fit" });
  });

  it("plays the requested Limestone revision on screen and gives the playhead back to the user", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const stream = lastStream();
    const store = useInkViewerStore.getState;
    store().setOpen(true);
    emitState(stream, { ...LIMESTONE_BUILT, t: 5, timeSpan: [2, 13] });
    emitPlayback(stream, "play");
    emitPlayback(stream, "pause", 3);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    expect(store().motion.playing).toBe(false);
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(5));
    expect(engine.viewports[0]!.player.time).toBe(store().motion.time);
    emitPlayback(stream, "play");
    expect(store().motion.playing).toBe(true);
    expect(store().motion.time).toBeGreaterThan(5);
    expect(posted("/api/ink/inspect")).toHaveLength(0);
    emitPlayback(stream, "restart");
    expect(store().motion.time).toBe(2);
    expect(store().motion.playing).toBe(true);
    emitPlayback(stream, "pause");
    emitPlayback(stream, "pause");
    expect(store().motion.playing).toBe(false);
    expect(posted("/api/ink/inspect").map((req) => req.body)).toEqual([{ t: 2 }]);
    store().beginMotionScrub();
    store().setMotionTime(8);
    emitPlayback(stream, "restart");
    expect(store().motion).toMatchObject({ scrubbing: true, playing: false, time: 8 });
    store().endMotionScrub();
    emitPlayback(stream, "play", 3);
    emitPlayback(stream, "bogus");
    expect(store().motion.playing).toBe(false);
    expect(engine.viewports[0]!.captureSnapshot).not.toHaveBeenCalled();
  });

  it.each(["play", "pause"])(
    "keeps a restart followed by %s while Limestone loads",
    async (action) => {
      using _engine = freshEngine();
      await using _screen = await render(stage(LIMESTONE));
      await waitForStage(1, 1);
      const stream = lastStream();
      const store = useInkViewerStore.getState;
      store().setOpen(true);
      emitState(stream, { ...LIMESTONE_BUILT, t: 5, timeSpan: [2, 13] });
      await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
      emitPlayback(stream, "restart");
      emitPlayback(stream, action);
      engine.bundles[0]!.resolve(4);
      await vi.waitFor(() => expect(store().motion.span).toEqual([2, 13]));
      if (action === "play") {
        await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(2));
        expect(store().motion.time).toBeLessThan(5);
        expect(posted("/api/ink/inspect")).toHaveLength(0);
      } else {
        expect(store().motion).toMatchObject({ playing: false, time: 2 });
        expect(posted("/api/ink/inspect").map((req) => req.body)).toEqual([{ t: 2 }]);
      }
    },
  );

  it("only lets the active bot reveal a demonstration over chat", async () => {
    using _engine = freshEngine();
    const bot = {
      threadId: ThreadId.make("here"),
      character: "Pivot",
      accent: "currentColor",
    } as const;
    await using screen = await render(
      <InkStageWorldSession
        session={LIMESTONE}
        threadId={null}
        bot={bot}
        covered={false}
        resolvedTheme="light"
      />,
    );
    await waitForStage(1, 1);
    const stream = lastStream();
    const play = (origin?: string) =>
      stream.handlers.onMessage({
        event: "ink",
        data: JSON.stringify({
          type: "playback_command",
          action: "play",
          origin,
          bundle_revision: 4,
        }),
      });
    const store = useInkViewerStore.getState;
    store().setOpen(false);
    emitState(stream, { ...LIMESTONE_BUILT, timeSpan: [0, 11] });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(store().motion.span).toEqual([0, 11]));
    play("elsewhere");
    play();
    expect(store().open).toBe(false);
    // A draft can display the primary bot, but it does not own the primary chat.
    play(bot.threadId);
    expect(store().open).toBe(false);
    await screen.rerender(
      <InkStageWorldSession
        session={LIMESTONE}
        threadId={bot.threadId}
        covered={false}
        resolvedTheme="light"
      />,
    );
    play(bot.threadId);
    expect(store().open).toBe(true);
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(0));
    store().setOpen(false);
    await vi.waitFor(() => expect(store().motion.playing).toBe(false));
  });

  it("holds the inspected pose through capture and seeks even to the engine's last reported time", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const stream = lastStream();
    const store = useInkViewerStore.getState;
    emitState(stream, { ...LIMESTONE_BUILT, t: 0, timeSpan: [0, 11] });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(store().motion.span).toEqual([0, 11]));
    store().setOpen(true);
    const send = (payload: Record<string, unknown>) =>
      stream.handlers.onMessage({ event: "ink", data: JSON.stringify(payload) });
    send({ type: "playback_command", action: "play", bundle_revision: 4 });
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(0));
    const viewport = engine.viewports[0]!;
    const release = Promise.withResolvers<void>();
    vi.mocked(viewport.captureSnapshot).mockImplementationOnce(async (options) => {
      viewport.setTime(options!.t!);
      await release.promise;
      return { pngBase64: "YQ==", width: 1, height: 1 };
    });
    send({ type: "snapshot_request", request_id: "motion", t: 8 });
    try {
      await vi.waitFor(() => expect(viewport.captureSnapshot).toHaveBeenCalled());
      const captured = store().motion.time;
      await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(captured));
      expect(viewport.player.time).toBe(8);
    } finally {
      release.resolve();
    }
    await vi.waitFor(() => expect(viewport.player.time).toBe(store().motion.time));
    engine.viewportOptions[0]!.onPick!({ path: "root/arm", instance: 0, point: [1, 2, 3] });
    expect(posted("/api/ink/select").at(-1)?.body).toMatchObject({ part: "root/arm", point: null });
    send({ type: "playback_command", action: "seek", t: 0, bundle_revision: 4 });
    expect(store().motion).toMatchObject({ time: 0, playing: false });
    expect(viewport.player.time).toBe(0);
    expect(posted("/api/ink/inspect")).toHaveLength(0);
  });

  it("never replays an old command on a replacement model or behind Settings", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const stream = lastStream();
    const store = useInkViewerStore.getState;
    store().setOpen(true);
    const moving = { ...LIMESTONE_BUILT, timeSpan: [0, 11] as const };
    emitState(stream, moving);
    emitPlayback(stream, "play");
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    emitState(stream, { ...moving, bundleRevision: 5 });
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(store().motion.span).toEqual([0, 11]));
    expect(store().motion.playing).toBe(false);
    await screen.rerender(stage(LIMESTONE, true));
    emitPlayback(stream, "play", 5);
    await screen.rerender(stage(LIMESTONE));
    await vi.waitFor(() => expect(store().motion.span).toEqual([0, 11]));
    expect(store().motion.playing).toBe(false);
    emitPlayback(stream, "play", 5);
    expect(store().motion.playing).toBe(true);
  });

  it("sends the latest selection after a delayed click without holding up the stage", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const pick = engine.viewportOptions[0]!.onPick!;
    const hit = { path: "root/arm", instance: 0, point: [1, 2, 3] as [number, number, number] };
    const delayed = Promise.withResolvers<{ ok: boolean; status: number; body: object }>();
    engine.selectReply = () => delayed.promise;
    pick(hit);
    engine.selectReply = null;
    pick({ ...hit, point: [3, 2, 1] });
    useInkViewerStore.getState().actions.clearSelection();
    expect(useInkViewerStore.getState().selectedPart).toBeNull();
    expect(posted("/api/ink/select")).toHaveLength(1);
    delayed.resolve({ ok: true, status: 200, body: {} });
    await vi.waitFor(() => expect(posted("/api/ink/select")).toHaveLength(2));
    expect(posted("/api/ink/select").at(-1)?.body).toEqual({
      part: null,
      instance: null,
      point: null,
    });
  });

  it("drops a queued clear when a different target replaces the model", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const pick = engine.viewportOptions[0]!.onPick!;
    const delayed = Promise.withResolvers<{ ok: boolean; status: number; body: object }>();
    engine.selectReply = () => delayed.promise;
    pick({ path: "root/arm", instance: 0, point: [1, 2, 3] });
    useInkViewerStore.getState().actions.clearSelection();
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5, target: "arm" });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    engine.selectReply = null;
    delayed.reject(new Error("disconnected"));
    await vi.waitFor(() => expect(engine.viewports[0]!.bundleRevision).toBe(5));
    pick({ path: "root/arm", instance: 0, point: [4, 5, 6] });
    await vi.waitFor(() => expect(posted("/api/ink/select")).toHaveLength(2));
    expect(posted("/api/ink/select").at(-1)?.body).toMatchObject({
      point: [4, 5, 6],
      bundleRevision: 5,
    });
  });

  it("retires a refused pick across a rebuild without clearing the engine's newer pick", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    const paths = ["root/arm", "root/base"];
    await openLimestoneScene((viewport) => fakeScenes(viewport, { 4: paths, 5: paths }));
    const store = useInkViewerStore.getState;
    const conflict = { ok: false, status: 409, body: {} };
    const delayed = Promise.withResolvers<typeof conflict>();
    engine.selectReply = () => delayed.promise;
    store().actions.pickPart({ path: "root/arm", instance: 0, point: [1, 2, 3] }, false);
    useInkViewerStore.setState({ isolated: true });
    emitState(lastStream(), {
      ...LIMESTONE_BUILT,
      bundleRevision: 5,
      selection: { part: "root/base" },
    });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(store().selectedPart?.point).toBeNull());
    delayed.resolve(conflict);
    await vi.waitFor(() => expect(store().selectedPart).toBeNull());
    expect(store().isolated).toBe(false);
    expect(store().engineState?.selection?.part).toBe("root/base");
    expect(posted("/api/ink/select")).toHaveLength(1);
  });

  it("retires a refused pick without undoing a newer pick on the same part", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const pick = engine.viewportOptions[0]!.onPick!;
    const hit = { path: "root/arm", instance: 0, point: [1, 2, 3] as [number, number, number] };
    const conflict = { ok: false, status: 409, body: {} };
    const delayed = Promise.withResolvers<typeof conflict>();
    engine.selectReply = () => delayed.promise;
    pick(hit);
    engine.selectReply = null;
    pick(hit);
    delayed.resolve(conflict);
    await delayed.promise;
    await vi.waitFor(() => expect(posted("/api/ink/select")).toHaveLength(2));
    expect(useInkViewerStore.getState().selectedPart?.part).toBe(hit.path);
    const viewport = engine.viewports[0]!;
    vi.mocked(viewport.selectPart).mockClear();
    engine.selectReply = async () => conflict;
    pick(hit);
    await vi.waitFor(() => expect(useInkViewerStore.getState().selectedPart).toBeNull());
    expect(viewport.selectPart).toHaveBeenCalledWith(null);
  });

  it.each([
    ["restarted engine", { instanceId: "restarted" }],
    ["different target", { target: "arm" }],
    ["switch away and back", {}],
  ] as const)("drops a matching old part path after a %s", async (reason, change) => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    engine.viewportOptions[0]!.onPick!({ path: "root/arm", instance: 0, point: [1, 2, 3] });
    if (reason === "switch away and back")
      emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5, target: "arm" });
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 6, ...change });
    await vi.waitFor(() => expect(engine.bundles.length).toBeGreaterThan(1));
    engine.bundles.at(-1)!.resolve(6);
    await vi.waitFor(() => expect(engine.viewports[0]!.bundleRevision).toBe(6));
    expect(useInkViewerStore.getState().selectedPart).toBeNull();
  });

  it("keeps a selected part and requests a delta when progress omits the resolved target", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const shown: InkEngineStateSummary = {
      ...LIMESTONE_BUILT,
      target: "rack",
      build: { state: "ok" },
    };
    emitState(lastStream(), shown);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    engine.viewportOptions[0]!.onPick!({ path: "root/arm", instance: 0, point: [1, 2, 3] });
    for (const state of ["building", "failed", "building"] as const) {
      emitState(lastStream(), { ...shown, target: null, build: { state } });
    }
    emitState(lastStream(), { ...shown, bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    expect.soft(engine.bundles[1]!.path).toBe("/api/ink/bundle?base=4&keep_motion=1");
    engine.bundles[1]!.resolve(5);
    const viewport = engine.viewports[0]!;
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(5));
    expect
      .soft(viewport.load)
      .toHaveBeenLastCalledWith(expect.anything(), { preserveCamera: true, revision: 5 });
    expect(useInkViewerStore.getState().selectedPart).toEqual({ part: "root/arm", instance: 0 });
  });

  it("preserves the camera on same-file updates from an engine without an instance ID", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const { instanceId: _id, ...shown } = LIMESTONE_BUILT;
    emitState(lastStream(), shown);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    emitState(lastStream(), { ...shown, bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    expect(engine.bundles[1]!.path).toBe("/api/ink/bundle?base=4&keep_motion=1");
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() =>
      expect(engine.viewports[0]!.load).toHaveBeenLastCalledWith(expect.anything(), {
        preserveCamera: true,
        revision: 5,
      }),
    );
  });

  it("identifies the picture clicked while a newer revision is downloading", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    const pick = engine.viewportOptions[0]!.onPick!;
    pick({ path: "rack/arm", instance: 0, point: [-32, 0, 4] });
    expect(posted("/api/ink/select").at(-1)?.body).toEqual({
      part: "rack/arm",
      instance: 0,
      point: [-32, 0, 4],
      instanceId: "limestone-engine",
      bundleRevision: 4,
    });
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(engine.viewports[0]!.bundleRevision).toBe(5));
    pick({ path: "rack/arm", instance: 1, point: [-32, 0, 4], fromPreviousScene: true });
    expect(posted("/api/ink/select").at(-1)?.body).toEqual({
      part: "rack/arm",
      instance: 1,
      point: null,
      instanceId: "limestone-engine",
      bundleRevision: 5,
    });
    const sent = posted("/api/ink/select").length;
    pick({ path: "rack/arm", instance: 1, point: [32, 0, 4] });
    await vi.waitFor(() => expect(posted("/api/ink/select")).toHaveLength(sent + 1));
    expect(posted("/api/ink/select").at(-1)?.body).toMatchObject({
      point: [32, 0, 4],
      bundleRevision: 5,
    });
  });

  it("leaves the model of a project opened from Home to Home", async () => {
    using _engine = freshEngine();
    const home = Promise.withResolvers<{ instanceId: string; revision: number }>();
    const local = { environmentId: "local" as EnvironmentId };
    const switching = enqueueInkHomeSwitch(local, () => home.promise);
    await using _screen = await render(stage(ARBOR_PRESS));
    await waitForStage(1, 1);
    // Its engine answers with nothing open yet, before it has been told what Home asked for.
    const fresh = { ...ARBOR_FRESH, instanceId: "arbor-from-home", revision: 2 };
    emitState(lastStream(), fresh);
    expect(useInkViewerStore.getState().engineState).toMatchObject(fresh);
    expect(posted("/api/ink/open")).toEqual([]);
    // Told since, and Home has its answer: the stream can still bring what was before.
    home.resolve({ instanceId: "arbor-from-home", revision: 4 });
    await switching;
    emitState(lastStream(), { ...fresh, revision: 3 });
    expect(posted("/api/ink/open")).toEqual([]);
    // Another engine with nothing open, one restarted, is not the one Home asked.
    emitState(lastStream(), { ...ARBOR_FRESH, revision: 1 });
    await vi.waitFor(() => expect(posted("/api/ink/open")).toHaveLength(1));
  });

  it("unloads Limestone on Home, then opens ArborPress on its primary model", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const limestoneStream = lastStream();
    const [limestoneViewport] = engine.viewports;
    expect(posted("/api/ink/project").map((request) => request.body)).toEqual([
      { project: LIMESTONE_ROOT, autoOpen: false },
    ]);
    expect(useInkProcurementStore.getState().target?.projectId).toBe("limestone");

    emitState(limestoneStream, LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    expect(limestoneViewport!.load).toHaveBeenCalledTimes(1);
    expect(useInkViewerStore.getState().sceneVisible).toBe(true);
    expect(posted("/api/ink/overlays/available")).toHaveLength(0);

    // Home: the whole Limestone session goes, not just its picture.
    await screen.rerender(stage(null));
    expect(limestoneViewport!.destroy).toHaveBeenCalledTimes(1);
    expect(limestoneStream.close).toHaveBeenCalled();
    expect(document.querySelector("canvas")).toBeNull();
    expect(document.querySelector('[data-ink-stage="idle"]')).not.toBeNull();
    expectStoresUnloaded();

    // ArborPress: a fresh pooled engine that has nothing open yet.
    engine.requests.length = 0;
    await screen.rerender(stage(ARBOR_PRESS));
    await waitForStage(2, 2);
    const arborStream = lastStream();
    expect(arborStream.target?.projectId).toBe("arbor-press");
    expect(posted("/api/ink/project").map((request) => request.body)).toEqual([
      { project: ARBOR_ROOT, autoOpen: false },
    ]);

    emitState(arborStream, ARBOR_FRESH);
    await vi.waitFor(() =>
      expect(posted("/api/ink/open").map((request) => request.body)).toEqual([
        { file: ARBOR_MODEL },
      ]),
    );
    expect(useInkViewerStore.getState().openingModelPath).toBe(ARBOR_MODEL);
    expect(document.querySelector("[data-ink-empty-stage]")).toBeNull();

    // The engine echoing the same empty state never asks twice.
    emitState(arborStream, ARBOR_FRESH);
    expect(posted("/api/ink/open")).toHaveLength(1);

    emitState(arborStream, ARBOR_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    expect(engine.bundles[1]!.target?.projectId).toBe("arbor-press");
    engine.bundles[1]!.resolve(1);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));

    const arborViewport = engine.viewports[1]!;
    expect(arborViewport.load).toHaveBeenCalledTimes(1);
    expect(limestoneViewport!.load).toHaveBeenCalledTimes(1);
    const viewer = useInkViewerStore.getState();
    expect(viewer.engineState?.project).toBe(ARBOR_ROOT);
    expect(viewer.openingModelPath).toBeNull();
    expect(viewer.activeTarget?.projectId).toBe("arbor-press");
    expect(viewer.sceneVisible).toBe(true);
  });

  it("reopens the model on the stage when a restarted server starts empty, not after a crash", async () => {
    using _engine = freshEngine();
    engine.heldStatus = [];
    await using _screen = await render(stage(ARBOR_PRESS));
    await waitForStage(1, 1);
    const other = `${ARBOR_ROOT}/other.ink`;
    const opens = () => posted("/api/ink/open").map((request) => request.body);
    emitState(lastStream(), { ...ARBOR_BUILT, file: other, fileAbs: other });
    expect(opens()).toEqual([]);

    const restarted = { ...ARBOR_FRESH, instanceId: "after-restart" };
    emitState(lastStream(), restarted);
    emitState(lastStream(), restarted);
    expect(opens()).toEqual([{ file: other }]);

    emitState(lastStream(), {
      ...ARBOR_BUILT,
      file: other,
      fileAbs: other,
      instanceId: "after-restart",
    });
    engine.heldStatus = [];
    lastStream().handlers.onError?.(new Error("Engine exited"));
    await vi.waitFor(() => expect(engine.heldStatus).toHaveLength(1));
    engine.heldStatus[0]!.answer({ available: false, bootState: "failed" });
    await vi.waitFor(() => expect(document.body.textContent).toContain("Retry"));
    emitState(lastStream(), { ...ARBOR_FRESH, instanceId: "after-crash" });
    expect(opens()).toHaveLength(1);
  });

  it("keeps a docked conversation in place when sending before the first frame", () => {
    using _engine = freshEngine();
    const viewer = useInkViewerStore.getState();
    viewer.setOpen(true);
    viewer.setEngineState(ARBOR_BUILT);
    viewer.showBuildProgress("arbor");
    expect(useInkViewerStore.getState()).toMatchObject({ open: true, waitingForDesign: null });
    viewer.setOpen(false);
    viewer.setSceneVisible(true);
    expect(useInkViewerStore.getState().open).toBe(false);
  });

  it("shows the first build in chat, then the model once, unless the user chose chat", async () => {
    using _engine = freshEngine();
    const viewer = useInkViewerStore.getState();
    await using _screen = await render(stage(ARBOR_PRESS));
    await waitForStage(1, 1);
    const stream = lastStream();
    emitState(stream, { ...ARBOR_FRESH, catalog: [] });
    viewer.setOpen(true);
    viewer.showBuildProgress("arbor");
    expect(useInkViewerStore.getState().open).toBe(false);
    // Choosing chat cancels the reveal until the next message to the empty project.
    viewer.setOpen(false);
    viewer.showBuildProgress("arbor");
    emitState(stream, ARBOR_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    expect(useInkViewerStore.getState().open).toBe(false);
    engine.bundles[0]!.resolve(1);
    await vi.waitFor(() => expect(useInkViewerStore.getState().open).toBe(true));
    viewer.showBuildProgress("arbor");
    expect(useInkViewerStore.getState().open).toBe(true);
    viewer.setSceneVisible(false);
    viewer.showBuildProgress("arbor");
    expect(useInkViewerStore.getState().waitingForDesign).toBeNull();
    emitState(stream, { ...ARBOR_FRESH, catalog: [] });
    viewer.showBuildProgress("arbor");
    expect(useInkViewerStore.getState().waitingForDesign).toBe("arbor");
    viewer.setOpen(false);
    viewer.setSceneVisible(true);
    expect(useInkViewerStore.getState().open).toBe(false);
  });

  it("keeps the stage open for a starter and respects chat chosen while its model loads", async () => {
    using _engine = freshEngine();
    const viewer = useInkViewerStore.getState();
    viewer.setOpen(true);
    await using _screen = await render(stage(ARBOR_PRESS));
    await waitForStage(1, 1);
    const stream = lastStream();
    emitState(stream, { ...ARBOR_FRESH, catalog: [] });
    await page.getByRole("button", { name: "Robot mechanism" }).click();
    expect(useInkViewerStore.getState().pendingChatPrompt?.text).toBeTruthy();
    expect(useInkViewerStore.getState().open).toBe(true);
    useInkViewerStore.setState({ pendingChatPrompt: null });
    emitState(stream, ARBOR_FRESH);
    emitState(stream, ARBOR_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    viewer.toggle();
    engine.bundles[0]!.resolve(1);
    await vi.waitFor(() => expect(useInkViewerStore.getState().sceneVisible).toBe(true));
    expect(useInkViewerStore.getState().open).toBe(false);
  });

  it("aborts a bundle still loading on Home and ignores its late reply", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    const [bundle] = engine.bundles;
    const [viewport] = engine.viewports;

    await screen.rerender(stage(null));
    expect(bundle!.signal?.aborted).toBe(true);

    bundle!.resolve(4);
    await vi.waitFor(() => expect(viewport!.destroy).toHaveBeenCalled());
    expect(viewport!.load).not.toHaveBeenCalled();
    expectStoresUnloaded();
  });

  it("ignores device loss from a timed-out player while freeing its late handle", async () => {
    using _engine = freshEngine();
    const boot = { resolve: () => undefined as void };
    engine.holdBoot = boot;
    using _timers = fakeTimers();
    await using _screen = await render(stage(LIMESTONE));
    expect(engine.viewports).toHaveLength(1);
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.advanceTimersByTimeAsync(10_001);
    engine.viewportOptions[0]!.onError?.("WebGPU device lost (unknown): reset");
    boot.resolve();
    await vi.advanceTimersByTimeAsync(500);
    expect(engine.viewports[0]!.destroy).toHaveBeenCalledOnce();
    expect(engine.viewports).toHaveLength(1);
  });

  it("frees a viewport that finishes booting after the stage has gone", async () => {
    using _engine = freshEngine();
    const boot = { resolve: () => undefined as void };
    engine.holdBoot = boot;
    await using screen = await render(stage(LIMESTONE));
    await vi.waitFor(() => expect(engine.viewports).toHaveLength(1));

    await screen.rerender(stage(null));
    boot.resolve();
    await vi.waitFor(() => expect(engine.viewports[0]!.destroy).toHaveBeenCalledTimes(1));
    expectStoresUnloaded();
  });

  it("keeps Limestone warm under Settings and stays unloaded under Home's Settings", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const stream = lastStream();

    await screen.rerender(stage(LIMESTONE, true));
    expect(engine.viewports[0]!.destroy).not.toHaveBeenCalled();
    expect(stream.close).not.toHaveBeenCalled();
    await screen.rerender(stage(LIMESTONE));
    expect(engine.streams).toHaveLength(1);
    expect(engine.viewports).toHaveLength(1);

    await screen.rerender(stage(null, true));
    expect(engine.viewports[0]!.destroy).toHaveBeenCalledTimes(1);
    expect(document.querySelector("canvas")).toBeNull();
    expect(engine.streams).toHaveLength(1);
    expectStoresUnloaded();
  });

  it("clears inspection tools between threads without reloading the project", async () => {
    using _engine = freshEngine();
    const tab = (id: string) => (
      <InkStageWorldSession
        session={LIMESTONE}
        threadId={id}
        covered={false}
        resolvedTheme="light"
      />
    );
    await using screen = await render(tab("first"));
    await openLimestoneScene();
    const viewer = useInkViewerStore.getState();
    const delayed = Promise.withResolvers<{ ok: boolean; status: number; body: object }>();
    engine.selectReply = () => delayed.promise;
    engine.viewportOptions[0]!.onPick!({ path: "root/arm", instance: 0, point: [1, 2, 3] });
    engine.selectReply = null;
    engine.viewports[0]!.player.getInstancePaths = () => ["root/arm", "root/base"];
    useInkProcurementStore.getState().setPartKey("arm");
    useInkMarkupStore.getState().setActive(true);
    viewer.toggleExplode();
    useInkSectionCutStore.getState().toggle();
    useInkViewerStore.setState({
      measuring: true,
      isolated: true,
      hidden: [1],
      overlaySelection: "stress",
      jointSpins: { drive: true },
      controlsOpen: true,
    });
    await screen.rerender(tab("second"));
    delayed.resolve({ ok: true, status: 200, body: {} });
    await vi.waitFor(() =>
      expect(posted("/api/ink/select").at(-1)?.body).toMatchObject({ part: null }),
    );
    expect(useInkViewerStore.getState()).toMatchObject({
      selectedPart: null,
      selectedParts: [],
      hidden: [],
      isolated: false,
      measuring: false,
      explodeOpen: false,
      explode: 0,
      overlaySelection: null,
      controlsOpen: false,
    });
    expect(useInkViewerStore.getState().jointSpins).toEqual({});
    expect(useInkMarkupStore.getState().active).toBe(false);
    expect(useInkProcurementStore.getState().partKey).toBeNull();
    expect(useInkSectionCutStore.getState().active).toBe(false);
    expect(engine.viewports).toHaveLength(1);
    expect(engine.bundles).toHaveLength(1);
    expect(canvasShown()).toBe(true);
  });

  it("switches straight from Limestone to ArborPress without carrying anything over", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const limestoneStream = lastStream();
    emitState(limestoneStream, LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));

    await screen.rerender(stage(ARBOR_PRESS));
    expect(engine.viewports[0]!.destroy).toHaveBeenCalledTimes(1);
    expect(limestoneStream.close).toHaveBeenCalled();
    expect(canvasShown()).toBe(false);
    await waitForStage(2, 2);
    expect(lastStream().target?.projectId).toBe("arbor-press");
    expect(posted("/api/ink/project").at(-1)?.body).toEqual({
      project: ARBOR_ROOT,
      autoOpen: false,
    });
    const viewer = useInkViewerStore.getState();
    expect(viewer.engineState).toBeNull();
    expect(viewer.activeTarget?.projectId).toBe("arbor-press");
    expect(useInkProcurementStore.getState().target?.projectId).toBe("arbor-press");

    // A late Limestone frame on the old stream changes nothing.
    emitState(limestoneStream, LIMESTONE_BUILT);
    expect(useInkViewerStore.getState().engineState).toBeNull();
  });
  it("keeps a picked model loading while an older state still names the model it replaces", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const arm = `${LIMESTONE_ROOT}/arm.ink`;

    useInkViewerStore.getState().actions.openModel(arm);
    expect(useInkViewerStore.getState().openingModelPath).toBe(arm);
    emitState(lastStream(), LIMESTONE_BUILT);
    expect(useInkViewerStore.getState().openingModelPath).toBe(arm);

    emitState(lastStream(), {
      ...LIMESTONE_BUILT,
      file: "arm.ink",
      fileAbs: arm,
      bundleRevision: 5,
    });
    expect(useInkViewerStore.getState().openingModelPath).toBeNull();
  });

  it("lets the user choose another model when recovery returns an empty engine", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(ARBOR_PRESS));
    await waitForStage(1, 1);
    emitState(lastStream(), ARBOR_BUILT);
    emitState(lastStream(), ARBOR_FRESH);
    expect(posted("/api/ink/open")).toHaveLength(0);
    const other = `${ARBOR_ROOT}/press_frame.ink`;
    useInkViewerStore.getState().actions.openModel(other);
    expect(posted("/api/ink/open").map((request) => request.body)).toEqual([{ file: other }]);
  });

  it("keeps a file picked before a restored project's first empty state", async () => {
    using _engine = freshEngine();
    engine.heldOpens = [];
    await using _screen = await render(stage(ARBOR_PRESS));
    await waitForStage(1, 1);
    const chosen = ARBOR_ROOT + "/press_frame.ink";
    const catalog = [...ARBOR_FRESH.catalog!, { name: "Frame", path: chosen }];
    emitState(lastStream(), { ...ARBOR_FRESH, catalog, build: { state: "building" } });
    useInkViewerStore.getState().actions.openModel(chosen);
    emitState(lastStream(), { ...ARBOR_FRESH, catalog });
    expect(engine.heldOpens.map(({ file }) => file)).toEqual([chosen]);
    expect(useInkViewerStore.getState().openingModelPath).toBe(chosen);
    engine.heldOpens[0]!.answer(true);
    await engine.heldOpens[0]!.handled;
  });

  it("retains unsent marks on a rejected pick and retires them on a real file change", async () => {
    using _engine = freshEngine();
    engine.heldOpens = [];
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const markup = useInkMarkupStore.getState;
    markup().addStroke(
      {
        tool: "draw",
        points: [
          [0, 0],
          [0.5, 0.5],
        ],
      },
      null,
    );
    useInkViewerStore.getState().actions.openModel(LIMESTONE_ROOT + "/missing.ink");
    engine.heldOpens[0]!.answer(false);
    await engine.heldOpens[0]!.handled;
    expect(markup().strokes).toHaveLength(1);
    emitState(lastStream(), {
      ...LIMESTONE_BUILT,
      file: "other.ink",
      fileAbs: LIMESTONE_ROOT + "/other.ink",
      bundleRevision: 5,
    });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(engine.viewports[0]!.bundleRevision).toBe(5));
    expect(markup().strokes).toHaveLength(0);
  });

  it("finishes the current download if the next pick fails", async () => {
    using _engine = freshEngine();
    engine.heldOpens = [];
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    useInkViewerStore.getState().actions.openModel(`${LIMESTONE_ROOT}/missing.ink`);
    const picked = engine.heldOpens[0]!;
    picked.answer(false);
    await picked.handled;
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    await expect.element(page.getByText(/Couldn't open missing/)).toBeVisible();
  });

  it.each(["failed", "shown", "downloading", "pending"])(
    "keeps the user's pick pending when the earlier auto-open is %s",
    async (autoState) => {
      using _engine = freshEngine();
      engine.heldOpens = [];
      await using _screen = await render(stage(ARBOR_PRESS));
      await waitForStage(1, 1);
      emitState(lastStream(), ARBOR_FRESH);
      await vi.waitFor(() => expect(engine.heldOpens).toHaveLength(1));
      const other = `${ARBOR_ROOT}/press_frame.ink`;
      useInkViewerStore.getState().actions.openModel(other);
      const [auto, picked] = engine.heldOpens;
      expect(auto?.file).toBe(ARBOR_MODEL);
      expect(picked?.file).toBe(other);

      auto!.answer(autoState !== "failed");
      await auto!.handled;
      if (autoState === "shown" || autoState === "downloading")
        emitState(lastStream(), ARBOR_BUILT);
      const showAuto = async () => {
        engine.bundles[0]!.resolve(1);
        await vi.waitFor(() => expect(canvasShown()).toBe(true));
      };
      if (autoState === "shown") await showAuto();
      expect(useInkViewerStore.getState().openingModelPath).toBe(other);
      expect(page.getByText(/Couldn't open/).query()).toBeNull();

      picked!.answer(false);
      await picked!.handled;
      if (autoState === "pending") {
        emitState(lastStream(), {
          ...ARBOR_BUILT,
          bundleRevision: 0,
          build: { state: "building" },
        });
        emitState(lastStream(), ARBOR_BUILT);
      }
      if (autoState === "downloading" || autoState === "pending") await showAuto();
      expect(useInkViewerStore.getState().openingModelPath).toBeNull();
      const failure = page.getByText("Couldn't open press_frame. Try opening it again.");
      await expect.element(failure).toBeInTheDocument();
      emitState(lastStream(), {
        ...ARBOR_BUILT,
        file: "press_frame.ink",
        fileAbs: other,
        bundleRevision: 2,
      });
      await expect.element(failure).not.toBeInTheDocument();
    },
  );
});

/** Limestone as a moving model: the engine last heard time 5 of a routine running 2 to 13. */
const LIMESTONE_MOVING: InkEngineStateSummary = { ...LIMESTONE_BUILT, t: 5, timeSpan: [2, 13] };

/** Boots Limestone's routine on screen with the stage open and the playhead at the engine's time. */
async function openLimestoneRoutine() {
  await waitForStage(1, 1);
  useInkViewerStore.getState().setOpen(true);
  emitState(lastStream(), LIMESTONE_MOVING);
  await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
  engine.bundles[0]!.resolve(4);
  await vi.waitFor(() => expect(useInkViewerStore.getState().motion.span).toEqual([2, 13]));
}

function inspectedTimes() {
  return posted("/api/ink/inspect").map((request) => request.body?.t);
}

/** Drags the playhead to `time` and lets go. */
function scrubTo(time: number) {
  const store = useInkViewerStore.getState();
  store.beginMotionScrub();
  store.setMotionTime(time);
  store.endMotionScrub();
}

describe("Ink Build viewer playback and overlays through live changes", () => {
  it("starts Play by itself once the scene that moves is on screen, and says so till then", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const store = useInkViewerStore.getState;
    store().setOpen(true);
    const player = engine.viewports[0]!.player;
    let motion: object | null = null;
    Object.assign(player, { getManifest: () => ({ instances: [], bodies: [], motion }) });
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 3 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(3);
    await vi.waitFor(() => expect(store().sceneVisible).toBe(true));

    emitState(lastStream(), LIMESTONE_MOVING);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    await vi.waitFor(() => expect(store().motion.span).toEqual([2, 13]));
    await userEvent.keyboard(" ");
    await vi.waitFor(() => expect(store().motion.playing).toBe(true));
    const frame = engine.viewportOptions[0]!.onFrame!;
    frame(0);
    frame(100);
    expect(store().motionWaits).toBe(true);
    expect(store().motion).toMatchObject({ playing: true, time: 5 });

    engine.bundles[1]!.resolve(4);
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(5));
    expect(store().motionWaits).toBe(false);
    expect(player.time).toBe(store().motion.time);

    // One that moves plays on while the next version of it is on its way.
    motion = {};
    emitState(lastStream(), { ...LIMESTONE_MOVING, bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(3));
    const { time } = store().motion;
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(time));
    expect(store().motionWaits).toBe(false);
  });

  it("plays on when the model opened by its file's default design becomes exact", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const store = useInkViewerStore.getState;
    store().setOpen(true);
    const rough: InkEngineStateSummary = {
      ...LIMESTONE_MOVING,
      target: null,
      build: { state: "building" },
    };
    emitState(lastStream(), { ...rough, bundleRevision: 0 });
    emitState(lastStream(), { ...rough, target: "root", refining: true });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(store().motion.span).toEqual([2, 13]));
    store().setMotionPlaying(true);
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(5.05));

    emitState(lastStream(), { ...LIMESTONE_MOVING, target: "root", bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(engine.viewports[0]!.bundleRevision).toBe(5));
    expect(store().motion.playing).toBe(true);
    expect(store().motion.time).toBeGreaterThan(5);
  });

  it("holds the playhead where it was playing while Settings covers the stage", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await openLimestoneRoutine();
    const store = useInkViewerStore.getState;
    store().setMotionPlaying(true);
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(5.05));

    await screen.rerender(stage(LIMESTONE, true));
    await vi.waitFor(() => expect(store().motion.playing).toBe(false));
    const held = store().motion.time;
    expect(held).toBeGreaterThan(5.05);
    // The engine hears where playback stopped, so a picture taken meanwhile shows that moment.
    expect(inspectedTimes()).toEqual([held]);
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: held });

    await screen.rerender(stage(LIMESTONE));
    await vi.waitFor(() => expect(store().motion.span).toEqual([2, 13]));
    expect(store().motion).toMatchObject({ time: held, playing: false });
    expect(engine.viewports[0]!.player.time).toBe(held);
    expect(inspectedTimes()).toEqual([held]);
  });

  it("follows a time the engine reports while the stage is covered", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await openLimestoneRoutine();
    const store = useInkViewerStore.getState;

    await screen.rerender(stage(LIMESTONE, true));
    await vi.waitFor(() => expect(store().motion.span).toBeNull());
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 9 });
    expect(engine.viewports[0]!.player.time).toBe(9);

    await screen.rerender(stage(LIMESTONE));
    await vi.waitFor(() => expect(store().motion.span).toEqual([2, 13]));
    expect(store().motion).toMatchObject({ time: 9, playing: false });
    expect(inspectedTimes()).toEqual([]);
  });

  it("keeps playing from the same moment when an edit changes how long the routine runs", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneRoutine();
    const store = useInkViewerStore.getState;
    store().setMotionPlaying(true);
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(5.05));

    // The agent lengthens the routine. The engine still reports the last time it heard.
    emitState(lastStream(), { ...LIMESTONE_MOVING, bundleRevision: 5, timeSpan: [2, 16] });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(engine.viewports[0]!.bundleRevision).toBe(5));
    await vi.waitFor(() => expect(store().motion.span).toEqual([2, 16]));
    expect(store().motion.playing).toBe(true);
    const after = store().motion.time;
    expect(after).toBeGreaterThan(5.05);
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(after));
    expect(engine.viewports[0]!.player.time).toBe(store().motion.time);

    // A seek past the old end that arrives with a longer routine lands where the engine said.
    store().setMotionPlaying(false);
    emitState(lastStream(), { ...LIMESTONE_MOVING, bundleRevision: 6, t: 19, timeSpan: [2, 20] });
    await vi.waitFor(() => expect(store().motion.span).toEqual([2, 20]));
    expect(store().motion.time).toBe(19);
    expect(engine.viewports[0]!.player.time).toBe(19);

    // Cut short of a parked playhead, the routine holds its new last moment.
    emitState(lastStream(), { ...LIMESTONE_MOVING, bundleRevision: 7, t: 19, timeSpan: [2, 8] });
    await vi.waitFor(() => expect(store().motion.span).toEqual([2, 8]));
    expect(store().motion).toMatchObject({ time: 8, playing: false });
    expect(inspectedTimes().at(-1)).toBe(8);
  });

  it.each(["paused", "playing", "covered"])(
    "replaces a queued stop when an edit cuts the routine short (%s)",
    async (mode) => {
      using _engine = freshEngine();
      engine.heldInspects = [];
      await using screen = await render(stage(LIMESTONE));
      await openLimestoneRoutine();
      scrubTo(6);
      scrubTo(11);
      const store = useInkViewerStore.getState;
      if (mode === "playing") store().setMotionPlaying(true);
      if (mode === "covered") await screen.rerender(stage(LIMESTONE, true));
      emitState(lastStream(), { ...LIMESTONE_MOVING, bundleRevision: 5, timeSpan: [2, 8] });
      await vi.waitFor(() =>
        expect(store().motion.span).toEqual(mode === "covered" ? null : [2, 8]),
      );
      expect(store().motion.playing).toBe(mode === "playing");
      if (mode === "paused") expect(store().motion.time).toBe(8);
      engine.heldInspects[0]!(true);
      await vi.waitFor(() => expect(inspectedTimes()).toHaveLength(2));
      expect(inspectedTimes()).toEqual([6, 8]);
    },
  );

  it("stops for a different target in the same file but keeps playing through rebuild progress", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneRoutine();
    const store = useInkViewerStore.getState;
    store().setMotionPlaying(true);
    store().setControlsOpen(true);
    const arm = { ...LIMESTONE_MOVING, target: "arm", bundleRevision: 5, t: 2 };
    emitState(lastStream(), arm);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(engine.viewports[0]!.bundleRevision).toBe(5));
    expect(store().motion).toMatchObject({ time: 2, playing: false });
    expect(store().controlsOpen).toBe(false);
    store().setMotionPlaying(true);
    emitState(lastStream(), { ...arm, target: null, build: { state: "building" } });
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(2.05));
    expect(store().motion.playing).toBe(true);
    expect(inspectedTimes()).toEqual([]);
  });

  it("tells the engine each stop in order and ignores their echoes", async () => {
    using _engine = freshEngine();
    engine.heldInspects = [];
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneRoutine();
    const store = useInkViewerStore.getState;
    // A stop where the engine already is leaves nothing to tell it.
    scrubTo(5);
    expect(inspectedTimes()).toEqual([]);
    // Three quick steps on a slow link. Only the newest waits behind the one the engine has not
    // answered, so a later stop can never reach the engine before an earlier one.
    scrubTo(6);
    scrubTo(9);
    scrubTo(11);
    expect(inspectedTimes()).toEqual([6]);
    // The first echo returns after the playhead moved on, and does not pull it back.
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 6 });
    expect(store().motion.time).toBe(11);
    engine.heldInspects[0]!(true);
    await vi.waitFor(() => expect(inspectedTimes()).toEqual([6, 11]));
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 11 });
    expect(store().motion.time).toBe(11);

    // A time nobody here sent is someone else's move, and the engine's word after it stands.
    engine.heldInspects[1]!(true);
    scrubTo(7);
    await vi.waitFor(() => expect(inspectedTimes()).toEqual([6, 11, 7]));
    scrubTo(8);
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 3 });
    expect(store().motion.time).toBe(3);
    engine.heldInspects[2]!(true);
    store().setMotionPlaying(true);
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(3.05));
    expect(inspectedTimes()).toEqual([6, 11, 7]);
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 7 });
    expect(store().motion.time).toBe(7);
  });

  it("cancels an unsent stop on a seek without letting a new scrub overtake the old write", async () => {
    using _engine = freshEngine();
    engine.heldInspects = [];
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneRoutine();
    const store = useInkViewerStore.getState;
    scrubTo(6);
    scrubTo(8);
    // Seeking to the engine's current time need not produce another state frame.
    lastStream().handlers.onMessage({
      event: "ink",
      data: JSON.stringify({ type: "playback_command", action: "seek", t: 5, bundle_revision: 4 }),
    });
    expect(store().motion.time).toBe(5);
    engine.heldInspects[0]!(true);
    store().setMotionPlaying(true);
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(5.05));
    expect(inspectedTimes()).toEqual([6]);
    scrubTo(7);
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 3 });
    scrubTo(9);
    expect(inspectedTimes()).toEqual([6, 7]);
    engine.heldInspects[1]!(true);
    await vi.waitFor(() => expect(inspectedTimes()).toEqual([6, 7, 9]));
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 7 });
    expect(store().motion.time).toBe(9);
    // The engine applied 9 before its HTTP reply. After an outside move, 9 is a new stop.
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 9 });
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 4 });
    scrubTo(9);
    engine.heldInspects[2]!(true);
    await vi.waitFor(() => expect(inspectedTimes()).toEqual([6, 7, 9, 9]));
  });

  it("keeps a new scrub when the first of two identical stops echoes before an outside seek", async () => {
    using _engine = freshEngine();
    engine.heldInspects = [];
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneRoutine();
    scrubTo(7);
    scrubTo(8);
    engine.heldInspects[0]!(true);
    await vi.waitFor(() => expect(inspectedTimes()).toEqual([7, 8]));
    scrubTo(7);
    engine.heldInspects[1]!(true);
    await vi.waitFor(() => expect(inspectedTimes()).toEqual([7, 8, 7]));

    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 7 });
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 4 });
    scrubTo(9);
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 7 });
    expect(useInkViewerStore.getState().motion.time).toBe(9);
    engine.heldInspects[2]!(true);
    await vi.waitFor(() => expect(inspectedTimes()).toEqual([7, 8, 7, 9]));
  });

  it("takes a seek to where a stop never landed as news", async () => {
    using _engine = freshEngine();
    engine.heldInspects = [];
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneRoutine();
    const store = useInkViewerStore.getState;
    scrubTo(7);
    engine.heldInspects[0]!(false);
    store().setMotionPlaying(true);
    await vi.waitFor(() => expect(store().motion.time).toBeGreaterThan(7.05));
    emitState(lastStream(), { ...LIMESTONE_MOVING, t: 7 });
    expect(store().motion.time).toBe(7);
  });

  it("starts a new model stopped and accepts a seek matching the previous model's last stop", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneRoutine();
    const store = useInkViewerStore.getState;
    scrubTo(7);
    store().setMotionPlaying(true);
    const arm = { ...LIMESTONE_MOVING, file: "arm.ink", fileAbs: `${LIMESTONE_ROOT}/arm.ink` };
    emitState(lastStream(), { ...arm, build: { state: "building" } });
    await vi.waitFor(() => expect(canvasShown()).toBe(false));
    emitState(lastStream(), { ...arm, bundleRevision: 5, t: 3, timeSpan: [3, 9] });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(store().motion.span).toEqual([3, 9]));
    expect(store().motion.time).toBe(3);
    expect(engine.viewports[0]!.player.time).toBe(3);
    expect(store().motion.playing).toBe(false);
    emitState(lastStream(), { ...arm, bundleRevision: 5, t: 7, timeSpan: [3, 9] });
    expect(store().motion.time).toBe(7);
  });

  it("never shows the previous model as the one picked after it while that builds or fails", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const store = useInkViewerStore.getState;
    const arm = `${LIMESTONE_ROOT}/arm.ink`;
    const catalog = [...LIMESTONE_BUILT.catalog!, { name: "Arm", path: arm }];
    // Until the arm is built the engine still serves Limestone's scene, name and motion.
    const armBuilding: InkEngineStateSummary = {
      ...LIMESTONE_BUILT,
      file: "arm.ink",
      fileAbs: arm,
      timeSpan: [0, 4],
      build: { state: "building" },
      catalog,
    };
    store().actions.openModel(arm);
    emitState(lastStream(), armBuilding);
    await vi.waitFor(() => expect(canvasShown()).toBe(false));
    await expect.element(page.getByText("Building Arm…")).toBeVisible();
    expect(store().sceneVisible).toBe(false);
    expect(store().motion.span).toBeNull();
    emitState(lastStream(), {
      ...armBuilding,
      buildProgress: { phase: "compiling", done: 1, total: 3, elapsedMs: 200 },
    });
    expect(engine.bundles).toHaveLength(1);

    emitState(lastStream(), { ...armBuilding, build: { state: "failed", message: "bad syntax" } });
    await screen.getByRole("button", { name: "Model unavailable" }).click();
    await expect.element(screen.getByText("Couldn't build Arm")).toBeVisible();
    expect(canvasShown()).toBe(false);
    expect(engine.bundles).toHaveLength(1);

    // A 3D viewer that restarts, by itself or on Retry, starts from the same engine state.
    engine.viewportOptions[0]!.onError?.("WebGPU device lost (unknown): GPU process crashed");
    await vi.waitFor(() => expect(engine.viewports[1]?.setStudio).toHaveBeenCalled());
    engine.viewportOptions[1]!.onError?.("Buffer is too small");
    await screen.getByRole("button", { name: "Retry" }).click();
    await vi.waitFor(() => expect(engine.viewports[2]?.setStudio).toHaveBeenCalled());
    expect(engine.bundles).toHaveLength(1);
    expect(canvasShown()).toBe(false);
    const viewport = engine.viewports[2]!;

    // Fixed, the arm arrives as a new model. Going back gives Limestone its own picture again.
    emitState(lastStream(), { ...armBuilding, modelName: "Arm", bundleRevision: 5, build: {} });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    expect(engine.bundles[1]!.path).toBe("/api/ink/bundle");
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    expect(viewport.load).toHaveBeenLastCalledWith(expect.anything(), {
      preserveCamera: false,
      revision: 5,
    });
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 6, catalog });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(3));
    engine.bundles[2]!.resolve(6);
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(6));
    expect(canvasShown()).toBe(true);
  });

  it("shows a recovered drawing after restart only for its own file", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    useInkViewerStore.getState().setOpen(true);
    const recovered: InkEngineStateSummary = {
      ...LIMESTONE_BUILT,
      instanceId: "restarted-engine",
      build: { state: "failed", message: "Missing part" },
      older: true,
      sceneForFile: true,
    };
    emitState(lastStream(), { ...recovered, sceneForFile: false, older: false, bundleRevision: 0 });
    await screen.getByRole("button", { name: "Model unavailable" }).click();
    await screen.getByRole("button", { name: "Dismiss error" }).click();
    await expect.element(screen.getByRole("button", { name: "Model unavailable" })).toBeVisible();
    // An interrupted first build can leave a partial preview with no earlier good version.
    emitState(lastStream(), { ...recovered, older: false });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(recovered.bundleRevision!);
    await expect
      .element(screen.getByRole("button", { name: "Couldn't build Limestone" }))
      .toBeVisible();
    emitState(lastStream(), recovered);
    const label = screen.getByRole("button", { name: "Saved drawing · view only" });
    await label.click();
    await expect
      .element(screen.getByText("Ink couldn’t rebuild this model. Checks and ordering are paused."))
      .toBeVisible();
    await screen.getByRole("button", { name: "Dismiss error" }).click();
    await expect.element(label).toBeVisible();
    engine.heldOpens = [];
    useInkViewerStore.getState().actions.openModel(`${LIMESTONE_ROOT}/arm.ink`);
    await vi.waitFor(() => expect(engine.heldOpens).toHaveLength(1));
    engine.heldOpens[0]!.answer(false);
    await engine.heldOpens[0]!.handled;
    await screen.getByRole("button", { name: "Dismiss error" }).click();
    await expect.element(label).toBeVisible();
    emitState(lastStream(), {
      ...recovered,
      sceneForFile: false,
      fileAbs: `${LIMESTONE_ROOT}/arm.ink`,
    });
    await vi.waitFor(() => expect(canvasShown()).toBe(false));
  });

  it("shows a legacy engine's failed model only once it has seen that model built", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    useInkViewerStore.getState().setOpen(true);
    // A tab opened mid-switch. The engine serves the last model's scene and name under the new
    // file, which the project does not list, and never says whose they are.
    const bracket: InkEngineStateSummary = {
      ...LIMESTONE_BUILT,
      instanceId: "unseen-engine",
      file: "parts/bracket.ink",
      fileAbs: `${LIMESTONE_ROOT}/parts/bracket.ink`,
      build: { state: "building" },
    };
    emitState(lastStream(), bracket);
    await expect.element(page.getByText("Building bracket…")).toBeVisible();
    emitState(lastStream(), { ...bracket, build: { state: "failed", message: "bad syntax" } });
    await screen.getByRole("button", { name: "Model unavailable" }).click();
    await expect.element(screen.getByText("Couldn't build bracket")).toBeVisible();
    expect(engine.bundles).toHaveLength(0);
    expect(canvasShown()).toBe(false);

    // Built, it is on screen, and stays through a later failed edit.
    const built: InkEngineStateSummary = {
      ...bracket,
      modelName: "Bracket",
      bundleRevision: 5,
      build: { state: "ok" },
    };
    emitState(lastStream(), built);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(5);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    emitState(lastStream(), { ...built, build: { state: "failed", message: "bad syntax" } });
    await expect
      .element(screen.getByRole("button", { name: "Showing last good version" }))
      .toBeVisible();
    expect(canvasShown()).toBe(true);

    // Home takes the stage and all it held. Back, another model building over this scene still
    // shows nothing, and an edit of this model still shows its last good scene meanwhile.
    await screen.rerender(stage(null));
    await screen.rerender(stage(LIMESTONE));
    await waitForStage(2, 2);
    const arm = { file: "arm.ink", fileAbs: `${LIMESTONE_ROOT}/arm.ink` };
    emitState(lastStream(), { ...built, ...arm, build: { state: "building" } });
    expect(engine.bundles).toHaveLength(1);
    emitState(lastStream(), { ...built, build: { state: "failed", message: "bad syntax" } });
    expect(engine.bundles).toHaveLength(2);
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    // A different model could have built while the stage was away.
    emitState(lastStream(), { ...built, bundleRevision: 6, build: { state: "building" } });
    await vi.waitFor(() => expect(canvasShown()).toBe(false));
    expect(engine.bundles).toHaveLength(2);
    // The engine's own preview of the model it is building is that model's, seen built or not.
    emitState(lastStream(), {
      ...built,
      bundleRevision: 7,
      refining: true,
      build: { state: "building" },
    });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(3));
    engine.bundles[2]!.resolve(7);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
  });

  it("patches a first open's preview into the exact scene, from the view the user has turned to", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    // As the engine says it: no target while it builds the file's own, which it names once built.
    emitState(lastStream(), {
      ...LIMESTONE_BUILT,
      target: null,
      bundleRevision: 4,
      refining: true,
      build: { state: "building" },
    });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    expect(engine.bundles[0]!.path).toBe("/api/ink/bundle");
    engine.bundles[0]!.resolve(4);
    const viewport = engine.viewports[0]!;
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(4));
    const fits = modelFits(viewport);
    const refining = page.getByText("Loading full model…");
    await expect.element(refining).toBeVisible();

    emitState(lastStream(), { ...LIMESTONE_BUILT, target: "root", bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    expect(engine.bundles[1]!.path).toBe("/api/ink/bundle?base=4&keep_motion=1");
    // The engine is done, and the picture is not.
    expect(refining.elements()).toHaveLength(1);
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(5));
    await vi.waitFor(() => expect(refining.elements()).toHaveLength(0));
    expect(viewport.load).toHaveBeenLastCalledWith(expect.anything(), {
      preserveCamera: true,
      revision: 5,
    });
    expect(modelFits(viewport)).toBe(fits);
  });

  it("keeps an overtaken preview marked until the complete scene can be picked", async () => {
    using _engine = freshEngine();
    useInkViewerStore.getState().setOpen(true);
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const viewport = engine.viewports[0]!;
    const preview = { ...LIMESTONE_BUILT, refining: true, build: { state: "building" as const } };
    // Progress repeats the preview revision while its first upload is still in flight.
    emitState(lastStream(), preview);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    emitState(lastStream(), preview);
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5 });
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    const bar = page.getByText("Loading full model…");
    await expect.element(bar).toBeVisible();

    // The final upload completes while the canvas and hit data still belong to the preview.
    const player = viewport.player!;
    let drawn: unknown = null;
    Object.defineProperty(player, "gbufState", { get: () => drawn });
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(5));
    const frame = engine.viewportOptions[0]!.onFrame!;
    await act(() => frame(10));
    expect(bar.elements()).toHaveLength(1);
    await runViewportSnapshot(viewport, async () => {
      drawn = playerFrame(player).state;
      await act(() => frame(20));
      expect(bar.elements()).toHaveLength(1);
      Object.assign(player, { dirty: true, presentedFrame: { time: 0, startedAt: 20 } });
    });
    // The capture restored the camera, but its hit buffer is still there until the redraw.
    await act(() => frame(30));
    expect(bar.elements()).toHaveLength(1);
    Object.assign(player, { dirty: false, presentedFrame: { time: 0, startedAt: 40 } });
    await vi.waitFor(() => expect(bar.elements()).toHaveLength(0));
  });

  it("does not uncover an unfinished preview after a failed upload", async () => {
    using _engine = freshEngine();
    useInkViewerStore.getState().setOpen(true);
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const viewport = engine.viewports[0]!;
    Object.defineProperty(viewport.player, "gbufState", { value: null });
    emitState(lastStream(), { ...LIMESTONE_BUILT, refining: true, build: { state: "building" } });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await expect.element(page.getByText("Loading full model…")).toBeVisible();
    vi.mocked(viewport.load).mockRejectedValueOnce(new Error("upload failed"));
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    await page.getByRole("button", { name: "Dismiss error" }).click();
    expect(canvasShown()).toBe(false);
    expect(document.querySelector("[data-ink-loading-bar]")).toBeNull();
  });

  it("is done refining once the engine says the picture up is all of it", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const viewport = engine.viewports[0]!;
    const built = { ...LIMESTONE_BUILT, bundleRevision: 4 };
    emitState(lastStream(), { ...built, refining: true, build: { state: "building" } });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(4));
    const refining = page.getByText("Loading full model…");
    await expect.element(refining).toBeVisible();
    emitState(lastStream(), built);
    await vi.waitFor(() => expect(refining.elements()).toHaveLength(0));
    // Another model revision on its way refines nothing.
    emitState(lastStream(), { ...built, bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    expect(refining.elements()).toHaveLength(0);
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(5));
  });

  it("says a model is being built while its first picture has no part in it", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const viewport = engine.viewports[0]!;
    const player = viewport.player!;
    const manifest = (...empty: boolean[]) => ({
      instances: [],
      bodies: empty.map((e) => ({ empty: e })),
    });
    const draw = async (revision: number, scene: object) => {
      Object.assign(player, { getManifest: () => scene });
      emitState(lastStream(), {
        ...LIMESTONE_BUILT,
        bundleRevision: revision,
        refining: true,
        build: { state: "building" },
      });
      await vi.waitFor(() => expect(engine.bundles).toHaveLength(revision - 3));
      engine.bundles.at(-1)!.resolve(revision);
      await vi.waitFor(() => expect(viewport.bundleRevision).toBe(revision));
    };
    const bar = (kind: string) => document.querySelector(`[data-ink-loading-bar="${kind}"]`);
    await draw(4, manifest(true, true));
    await vi.waitFor(() => expect(bar("blocking")).not.toBeNull());
    await draw(5, manifest(false, true));
    await vi.waitFor(() => expect(bar("refining")).not.toBeNull());
  });

  it.each([
    ["the person moved stays", true],
    ["no one moved is framed again", false],
  ])("a view %s when its first scene is overtaken as it comes, then up", async (_, moved) => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const viewport = engine.viewports[0]!;
    // The first scene is on screen well before its load is done: its shaders are still being made.
    let up!: () => void;
    const load = vi.mocked(viewport.load);
    const real = load.getMockImplementation()!;
    load.mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (up = resolve));
      return real(...args);
    });
    const building = { ...LIMESTONE_BUILT, refining: true, build: { state: "building" as const } };
    emitState(lastStream(), { ...building, bundleRevision: 4 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    emitState(lastStream(), { ...building, bundleRevision: 5 });
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(load).toHaveBeenLastCalledWith(expect.anything(), {
      preserveCamera: false,
      revision: 4,
    });
    if (moved) document.querySelector("canvas")!.dispatchEvent(new WheelEvent("wheel"));

    // The one that overtakes it is overtaken too: only the last is ever fetched, once the first is up.
    emitState(lastStream(), { ...building, bundleRevision: 6 });
    up();
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    // The first was on screen all the same: the last patches it, and is framed where it outgrows it.
    expect(engine.bundles[1]!.path).toBe("/api/ink/bundle?base=4&keep_motion=1");
    const fits = modelFits(viewport);
    engine.bounds = TALLER;
    engine.bundles[1]!.resolve(6);
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(6));
    expect(engine.bundles).toHaveLength(2);
    expect(load).toHaveBeenLastCalledWith(expect.anything(), {
      preserveCamera: true,
      revision: 6,
    });
    await vi.waitFor(() => expect(modelFits(viewport)).toBe(moved ? fits : fits + 1));

    // Another model is framed whatever was done to the last.
    emitState(lastStream(), {
      ...LIMESTONE_BUILT,
      file: "arm.ink",
      fileAbs: `${LIMESTONE_ROOT}/arm.ink`,
      bundleRevision: 7,
    });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(3));
    engine.bundles[2]!.resolve(7);
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(7));
    expect(load).toHaveBeenLastCalledWith(expect.anything(), {
      preserveCamera: false,
      revision: 7,
    });
  });

  it("keeps the model and its camera on screen while the same file rebuilds", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const viewport = engine.viewports[0]!;
    const fits = modelFits(viewport);
    const homes = vi.mocked(viewport.resetHome).mock.calls.length;

    // A quick edit: the last good version stays up under a quiet pill, never the blocking card.
    emitState(lastStream(), { ...LIMESTONE_BUILT, build: { state: "building" } });
    await expect.element(page.getByText("Rebuilding…")).toBeVisible();
    expect(document.querySelector('[data-ink-loading-bar="blocking"]')).toBeNull();
    expect(canvasShown()).toBe(true);

    // A slow one: the engine publishes a coarse preview of the edit while the exact build runs.
    emitState(lastStream(), {
      ...LIMESTONE_BUILT,
      bundleRevision: 5,
      refining: true,
      build: { state: "building" },
    });
    expect(canvasShown()).toBe(true);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    expect(engine.bundles[1]!.path).toBe("/api/ink/bundle?base=4&keep_motion=1");
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(5));
    expect(viewport.load).toHaveBeenLastCalledWith(expect.anything(), {
      preserveCamera: true,
      revision: 5,
    });
    expect(canvasShown()).toBe(true);
    await expect.element(page.getByText("Loading full model…")).toBeVisible();

    // The exact build replaces the preview from the same view.
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 6 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(3));
    engine.bundles[2]!.resolve(6);
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(6));
    expect(viewport.load).toHaveBeenLastCalledWith(expect.anything(), {
      preserveCamera: true,
      revision: 6,
    });
    expect(canvasShown()).toBe(true);
    expect(modelFits(viewport)).toBe(fits);
    expect(vi.mocked(viewport.resetHome).mock.calls.length).toBe(homes);
    await vi.waitFor(() => expect(document.querySelector("[data-ink-loading-bar]")).toBeNull());

    // Another model building over this scene still never shows it.
    emitState(lastStream(), {
      ...LIMESTONE_BUILT,
      file: "arm.ink",
      fileAbs: `${LIMESTONE_ROOT}/arm.ink`,
      bundleRevision: 7,
      build: { state: "building" },
    });
    await vi.waitFor(() => expect(canvasShown()).toBe(false));
    expect(engine.bundles).toHaveLength(3);
  });

  it("carries Measure, hidden parts, isolation and a multi-selection across a same-file revision", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    // Revision 5 adds a part ahead of the rest; revision 6 deletes root/c.
    await openLimestoneScene((viewport) =>
      fakeScenes(viewport, {
        4: ["root/arm", "root/b", "root/c"],
        5: ["root/new", "root/arm", "root/b", "root/c"],
        6: ["root/new", "root/arm", "root/b"],
        7: ["arm/a", "arm/b", "arm/c"],
      }),
    );
    const viewport = engine.viewports[0]!;
    const points: [number, number, number][] = [
      [0, 0, 0],
      [12, 0, 0],
    ];
    useInkViewerStore.setState({
      measuring: true,
      measurePoints: points,
      measureAnchors: [0, 2],
      hidden: [1],
      selectedParts: [
        { part: "root/arm", instance: 0 },
        { part: "root/c", instance: 2 },
      ],
      selectedPart: { part: "root/c", instance: 2 },
      isolated: true,
    });
    const rebuild = async (state: InkEngineStateSummary) => {
      const bundles = engine.bundles.length;
      emitState(lastStream(), state);
      await vi.waitFor(() => expect(engine.bundles).toHaveLength(bundles + 1));
      // act() returns once React has committed the new scene revision and run its effects.
      await act(async () => {
        engine.bundles.at(-1)!.resolve(state.bundleRevision!);
        await vi.waitFor(() => expect(viewport.bundleRevision).toBe(state.bundleRevision));
      });
    };

    await rebuild({ ...LIMESTONE_BUILT, bundleRevision: 5 });
    let state = useInkViewerStore.getState();
    expect(state.measuring).toBe(true);
    expect(state.measurePoints).toBe(points);
    expect(state.measureAnchors).toEqual([1, 3]);
    expect(state.hidden).toEqual([2]);
    expect(state.isolated).toBe(true);
    expect(state.selectedParts).toEqual([
      { part: "root/arm", instance: 1, point: null },
      { part: "root/c", instance: 3, point: null },
    ]);
    expect(state.selectedPart).toEqual({ part: "root/c", instance: 3, point: null });
    expect(viewport.selectInstances).toHaveBeenLastCalledWith([1, 3]);
    await expect.element(page.getByText("12 mm", { exact: true })).toBeVisible();

    // A part that is gone takes its pin's measurement and its selection with it.
    await rebuild({ ...LIMESTONE_BUILT, bundleRevision: 6 });
    state = useInkViewerStore.getState();
    expect(state.measuring).toBe(true);
    expect(state.measurePoints).toEqual([]);
    expect(state.hidden).toEqual([2]);
    expect(state.selectedParts).toEqual([{ part: "root/arm", instance: 1, point: null }]);
    expect(state.isolated).toBe(true);

    // Another model starts clean, on screen too: its colors drew it with the old hidden parts.
    await rebuild({
      ...LIMESTONE_BUILT,
      modelName: "Arm",
      file: "arm.ink",
      fileAbs: `${LIMESTONE_ROOT}/arm.ink`,
      bundleRevision: 7,
      partColors: { "arm/a": [1, 0, 0] },
    });
    state = useInkViewerStore.getState();
    expect(state.measuring).toBe(false);
    expect(state.hidden).toEqual([]);
    expect(state.isolated).toBe(false);
    for (const [index, override] of drawnOverrides(viewport)) {
      expect({ index, hidden: override.hidden, ghost: override.ghost }).toEqual({
        index,
        hidden: undefined,
        ghost: undefined,
      });
    }
  });

  it("closes a right-click menu when a rebuild lands under it, before it can act on another part", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    // Revision 5 puts a part ahead of the rest, so index 1 is no longer root/b.
    await openLimestoneScene((viewport) =>
      fakeScenes(viewport, { 4: ["root/arm", "root/b"], 5: ["root/new", "root/arm", "root/b"] }),
    );
    const viewport = engine.viewports[0]!;
    Object.assign(viewport, {
      pick: async () => ({ path: "root/b", instance: 1, point: [0, 0, 0] }),
    });
    await act(() => useInkViewerStore.getState().setOpen(true));
    const canvas = document.querySelector<HTMLCanvasElement>("[data-ink-model-canvas]")!;
    // (Without the app's styles the canvas is its bare 300 by 150.)
    await userEvent.click(canvas, { button: "right", position: { x: 150, y: 75 }, force: true });
    await expect.element(page.getByRole("menuitem", { name: "Hide" })).toBeVisible();
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    await act(async () => {
      engine.bundles[1]!.resolve(5);
      await vi.waitFor(() => expect(viewport.bundleRevision).toBe(5));
    });
    await vi.waitFor(() => expect(page.getByRole("menuitem", { name: "Hide" }).query()).toBeNull());
    expect(useInkViewerStore.getState()).toMatchObject({
      canvasMenu: null,
      hidden: [],
      isolated: false,
    });
  });

  it("drops a measurement whose part an edit moved, keeping the rest of the inspection", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    // Revision 5 moves root/c 3 mm along x without changing its path or index.
    await openLimestoneScene((viewport) =>
      fakeScenes(
        viewport,
        { 4: ["root/arm", "root/b", "root/c"], 5: ["root/arm", "root/b", "root/c"] },
        { 4: { "root/c": 12 }, 5: { "root/c": 15 } },
      ),
    );
    const viewport = engine.viewports[0]!;
    const points: [number, number, number][] = [
      [0, 0, 0],
      [12, 0, 0],
    ];
    const { actions } = useInkViewerStore.getState();
    actions.pickPart({ path: "root/c", instance: 2, point: points[1]! }, false);
    useInkViewerStore.setState({
      measuring: true,
      measurePoints: points,
      measureAnchors: [0, 2],
      hidden: [1],
    });
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    await act(async () => {
      engine.bundles[1]!.resolve(5);
      await vi.waitFor(() => expect(viewport.bundleRevision).toBe(5));
    });
    const state = useInkViewerStore.getState();
    expect(state.measuring).toBe(true);
    expect(state.measurePoints).toEqual([]);
    expect(state.measureAnchors).toEqual([]);
    expect(state.hidden).toEqual([1]);
    // A later Shift-click would measure from the old point even with Measure off.
    expect(state.selectedParts).toEqual([{ part: "root/c", instance: 2, point: null }]);
    expect(state.selectedPart).toEqual(state.selectedParts[0]);
    expect(page.getByText("12 mm", { exact: true }).query()).toBeNull();
  });

  it("drops a measurement made on the picture another version left, though nothing seems moved", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    const paths = ["root/arm", "root/b", "root/c"];
    await openLimestoneScene((viewport) => fakeScenes(viewport, { 4: paths, 5: paths, 6: paths }));
    const viewport = engine.viewports[0]!;
    const measured = { measuring: true, hidden: [1], measureAnchors: [0, 2] };
    const points: [number, number, number][] = [
      [0, 0, 0],
      [12, 0, 0],
    ];
    const show = async (state: InkEngineStateSummary) => {
      const bundles = engine.bundles.length;
      emitState(lastStream(), state);
      await vi.waitFor(() => expect(engine.bundles).toHaveLength(bundles + 1));
      await act(async () => {
        engine.bundles.at(-1)!.resolve(state.bundleRevision!);
        await vi.waitFor(() => expect(viewport.bundleRevision).toBe(state.bundleRevision));
      });
    };
    await show({ ...LIMESTONE_BUILT, bundleRevision: 5, older: true, refining: true });
    await expect.element(page.getByText("An earlier picture. Rebuilding…")).toBeVisible();
    useInkViewerStore.setState({ ...measured, measurePoints: points });
    await show({ ...LIMESTONE_BUILT, bundleRevision: 6 });
    const state = useInkViewerStore.getState();
    expect(state.measurePoints).toEqual([]);
    expect(state.hidden).toEqual([1]);
  });

  it("keeps a measurement once the model has come to the very picture another version left", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    const paths = ["root/arm", "root/b", "root/c"];
    await openLimestoneScene((viewport) => fakeScenes(viewport, { 4: paths, 5: paths, 6: paths }));
    const viewport = engine.viewports[0]!;
    const points: [number, number, number][] = [
      [0, 0, 0],
      [12, 0, 0],
    ];
    const show = async (state: InkEngineStateSummary) => {
      const bundles = engine.bundles.length;
      emitState(lastStream(), state);
      await vi.waitFor(() => expect(engine.bundles).toHaveLength(bundles + 1));
      await act(async () => {
        engine.bundles.at(-1)!.resolve(state.bundleRevision!);
        await vi.waitFor(() => expect(viewport.bundleRevision).toBe(state.bundleRevision));
      });
    };
    await show({ ...LIMESTONE_BUILT, bundleRevision: 5, older: true, refining: true });
    await expect.element(page.getByText("An earlier picture. Rebuilding…")).toBeVisible();
    // The same scene keeps its revision, so none is loaded.
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5 });
    await vi.waitFor(() =>
      expect(page.getByText("An earlier picture. Rebuilding…").query()).toBeNull(),
    );
    useInkViewerStore.setState({ measuring: true, measurePoints: points, measureAnchors: [0, 2] });
    await show({ ...LIMESTONE_BUILT, bundleRevision: 6 });
    expect(useInkViewerStore.getState().measurePoints).toEqual(points);
  });

  it("carries the inspection over an upload that a newer edit superseded", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    const paths = ["root/new", "root/arm", "root/b", "root/c"];
    await openLimestoneScene((viewport) =>
      fakeScenes(viewport, { 4: ["root/arm", "root/b", "root/c"], 5: paths, 6: paths }),
    );
    const viewport = engine.viewports[0]!;
    const points: [number, number, number][] = [
      [0, 0, 0],
      [12, 0, 0],
    ];
    useInkViewerStore.setState({
      measuring: true,
      measurePoints: points,
      measureAnchors: [0, 2],
      hidden: [1],
      selectedPart: { part: "root/c", instance: 2 },
      selectedParts: [{ part: "root/c", instance: 2 }],
      isolated: true,
    });
    // Revision 5 uploads, but the next edit arrives before it reaches the screen.
    let finishUpload = () => undefined as void;
    const load = vi.mocked(viewport.load);
    const plainLoad = load.getMockImplementation()!;
    load.mockImplementationOnce(
      (buffer, options) =>
        new Promise<void>((resolve) => {
          finishUpload = () => void plainLoad(buffer, options).then(resolve);
        }),
    );
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 6 });
    await act(async () => {
      finishUpload();
      await vi.waitFor(() => expect(viewport.bundleRevision).toBe(5));
      // It asks for what is new since the one that went up, not for the whole scene again.
      await vi.waitFor(() => expect(engine.bundles).toHaveLength(3));
      expect(engine.bundles[2]!.path).toBe("/api/ink/bundle?base=5&keep_motion=1");
      engine.bundles[2]!.resolve(6);
      await vi.waitFor(() => expect(viewport.bundleRevision).toBe(6));
    });
    const state = useInkViewerStore.getState();
    expect(state.measurePoints).toBe(points);
    expect(state.measureAnchors).toEqual([1, 3]);
    expect(state.hidden).toEqual([2]);
    expect(state.isolated).toBe(true);
    expect(state.selectedPart).toMatchObject({ part: "root/c", instance: 3 });
    const drawn = drawnOverrides(viewport);
    expect(drawn.get(2)).toMatchObject({ hidden: true });
    expect(drawn.get(3)).toEqual({ ghost: false });
  });

  it("fetches joints once per built source fingerprint, not per revision", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const joints = () => posted("/api/ink/joints").length;
    // act() returns once React has rendered the state and run the effects that fetch.
    const emit = (state: InkEngineStateSummary) => act(() => emitState(lastStream(), state));
    const built = { ...LIMESTONE_BUILT, sourceFingerprint: "aa" };
    await emit(built);
    expect(joints()).toBe(1);
    // The edit builds, previews and refines: none of it has joints of its own.
    await emit({ ...built, sourceFingerprint: null, build: { state: "building" } });
    await emit({
      ...built,
      sourceFingerprint: null,
      bundleRevision: 5,
      refining: true,
      build: { state: "building" },
    });
    expect(joints()).toBe(1);
    // A rebuild of unchanged sources is the same answer; an edit to them is a new one.
    await emit({ ...built, bundleRevision: 6 });
    expect(joints()).toBe(1);
    await emit({ ...built, bundleRevision: 7, sourceFingerprint: "bb" });
    expect(joints()).toBe(2);
    await emit({ ...built, bundleRevision: 8, sourceFingerprint: "bb" });
    expect(joints()).toBe(2);
  });

  it("keeps visible witnesses off until selected and clears them immediately on None", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const viewport = engine.viewports[0]!;
    const store = useInkViewerStore.getState;
    const checks = {
      id: "checks",
      title: "Checks",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
    };
    engine.decodedOverlay = {
      ...checks,
      witnesses: [
        {
          id: "bolt",
          label: "Bolt",
          severity: "info",
          radius_mm: 1,
          geometry: { kind: "point", at_mm: [0, 0, 0] },
        },
      ],
    };
    const state = { ...LIMESTONE_BUILT, overlays: [checks] };
    emitState(lastStream(), state);
    expect(store().overlaySelection).toBeNull();
    expect(viewport.setSimOverlays).not.toHaveBeenCalled();
    store().actions.selectOverlay({ kind: "overlay", id: checks.id });
    await vi.waitFor(() =>
      expect(viewport.setSimOverlays).toHaveBeenCalledWith([engine.decodedOverlay]),
    );
    vi.mocked(viewport.clearSimOverlays).mockClear();
    store().actions.selectOverlay({ kind: "none" });
    expect(viewport.clearSimOverlays).toHaveBeenCalled();
    emitState(lastStream(), { ...state, overlays: [] });
    emitState(lastStream(), state);
    expect(store().overlaySelection).toBeNull();
    expect(viewport.setSimOverlays).toHaveBeenCalledTimes(1);
  });

  it.each([null, "thermal"])("ignores a late Verify result after choosing %s", async (id) => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const store = useInkViewerStore.getState;
    const thermal = {
      id: "thermal",
      title: "Thermal",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
    };
    engine.decodedOverlay = thermal;
    emitState(lastStream(), { ...LIMESTONE_BUILT, overlays: [thermal] });
    using _timers = fakeTimers();
    engine.overlayPostResponse = async () => ({ ok: true, status: 202, body: { jobId: "slow" } });
    store().actions.selectOverlay({ kind: "verify" });
    expect(store().busyOverlayKey).toBe("verify");
    store().actions.selectOverlay(id ? { kind: "overlay", id } : { kind: "none" });
    expect(store().busyOverlayKey).toBeNull();
    lastStream().handlers.onMessage({
      event: "ink",
      data: JSON.stringify({
        type: "overlay_ready",
        jobId: "slow",
        overlay: { id: "late", visible: true },
      }),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(store().overlaySelection).toBe(id);
  });

  it("retires an overlay failure when Verify succeeds on the same scene", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const store = useInkViewerStore.getState;
    engine.overlayPostResponse = async () => ({
      ok: false,
      status: 500,
      body: { error: "Verify stopped" },
    });
    store().actions.selectOverlay({ kind: "verify" });
    const error = page.getByText("Verify stopped");
    await expect.element(error).toBeVisible();
    engine.overlayPostResponse = async () => ({
      ok: true,
      status: 200,
      body: { overlay: { id: "checks", title: "Checks", visible: true } },
    });
    store().actions.selectOverlay({ kind: "verify" });
    await vi.waitFor(() => expect(store().overlaySelection).toBe("checks"));
    await expect.element(error).not.toBeInTheDocument();
  });

  it("keeps an unchecked preview marked when an overlay failure hides the controls", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    emitState(lastStream(), { ...LIMESTONE_BUILT, showsFile: false });
    const preview = page.getByText("Preview", { exact: true });
    await expect.element(preview).toBeVisible();
    engine.overlayPostResponse = async () => ({
      ok: false,
      status: 500,
      body: { error: "Verify stopped" },
    });
    useInkViewerStore.getState().actions.selectOverlay({ kind: "verify" });
    await expect.element(page.getByText("Verify stopped")).toBeVisible();
    expect(canvasShown()).toBe(true);
    const warning = page.getByText("Changes are a preview. Checks apply to the saved model.");
    await expect.element(warning).toBeVisible();
    await page.getByRole("button", { name: "Dismiss error" }).click();
    await expect.element(preview).toBeVisible();
    await expect.element(warning).not.toBeInTheDocument();
  });

  it("releases Verify when its completion event never arrives and ignores a late reply", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const store = useInkViewerStore.getState;
    engine.overlayPostResponse = async () => ({ ok: true, status: 202, body: { jobId: "lost" } });
    {
      using _timers = fakeTimers();
      store().actions.selectOverlay({ kind: "verify" });
      await vi.advanceTimersByTimeAsync(0);
      expect(store().busyOverlayKey).toBe("verify");
      vi.advanceTimersByTime(210_000);
      expect(store().busyOverlayKey).toBeNull();
    }
    await expect.element(page.getByText("Connection timed out")).toBeVisible();
    engine.overlayPostResponse = async () => ({
      ok: true,
      status: 200,
      body: { overlay: { id: "retry", title: "Checks", visible: true } },
    });
    store().actions.selectOverlay({ kind: "verify" });
    await vi.waitFor(() => expect(store().overlaySelection).toBe("retry"));
    lastStream().handlers.onMessage({
      event: "ink",
      data: JSON.stringify({
        type: "overlay_ready",
        jobId: "lost",
        overlay: { id: "late", visible: true },
      }),
    });
    expect(store().overlaySelection).toBe("retry");
  });

  it("ends an overlay run with the scene it was for, so the next choice is not ignored", async () => {
    using _engine = freshEngine();
    const replies: Array<
      (reply: { ok: boolean; status: number; body: Record<string, unknown> }) => void
    > = [];
    engine.overlayPostResponse = () => new Promise((resolve) => replies.push(resolve));
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const store = useInkViewerStore.getState;

    store().actions.selectOverlay({ kind: "verify" });
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    replies[0]!({ ok: true, status: 202, body: { jobId: "verify-4" } });
    expect(store().busyOverlayKey).toBe("verify");

    // A failed switch returns to the very same revision. Its earlier job stays retired.
    engine.heldOpens = [];
    store().actions.openModel(`${LIMESTONE_ROOT}/missing.ink`);
    await vi.waitFor(() => expect(engine.heldOpens).toHaveLength(1));
    engine.heldOpens[0]!.answer(false);
    await engine.heldOpens[0]!.handled;
    store().actions.selectOverlay({ kind: "verify" });
    await vi.waitFor(() => expect(replies).toHaveLength(2));
    lastStream().handlers.onMessage({
      event: "ink",
      data: JSON.stringify({
        type: "overlay_ready",
        jobId: "verify-4",
        overlay: { id: "retired", title: "Old", visible: true },
      }),
    });
    expect(store().overlaySelection).not.toBe("retired");
    expect(store().busyOverlayKey).toBe("verify");
    replies[1]!({ ok: true, status: 202, body: { jobId: "retry-4" } });
    // An edit replaces the scene. The old run keeps going on the server and can no longer land.
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5 });
    expect(store().busyOverlayKey).toBeNull();
    store().actions.selectOverlay({ kind: "verify" });
    await vi.waitFor(() => expect(replies).toHaveLength(3));
    replies[2]!({ ok: true, status: 202, body: { jobId: "verify-5" } });
    await vi.waitFor(() => expect(store().busyOverlayKey).toBe("verify"));

    // The old run's late answer neither lands nor ends the new run.
    const send = (payload: Record<string, unknown>) =>
      lastStream().handlers.onMessage({ event: "ink", data: JSON.stringify(payload) });
    send({ type: "overlay_failed", jobId: "retry-4", error: "stale", cancelled: true });
    expect(store().busyOverlayKey).toBe("verify");
    send({
      type: "overlay_ready",
      jobId: "verify-5",
      overlay: { id: "verify", title: "Checks", visible: true },
    });
    await vi.waitFor(() => expect(store().busyOverlayKey).toBeNull());
    expect(store().overlaySelection).toBe("verify");
  });
});

describe("Ink Build viewer camera and GPU recovery", () => {
  it("tells the engine where the camera came to rest and drops marks the move made stale", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const markup = useInkMarkupStore.getState();
    markup.addStroke(
      {
        tool: "draw",
        points: [
          [0.2, 0.2],
          [0.4, 0.4],
        ],
      },
      { eye: [100, -100, 80], target: [0, 0, 0] },
    );

    // An orbit starts on the canvas and ends in a pointerup; the runtime never reports camera moves.
    engine.camera = { eye: [10, -240, 30], center: [5, 0, 0] };
    document.querySelector("canvas")?.dispatchEvent(new PointerEvent("pointerdown"));
    window.dispatchEvent(new PointerEvent("pointerup"));
    await vi.waitFor(
      () =>
        expect(posted("/api/ink/camera").map((request) => request.body)).toEqual([
          { camera: { eye: [10, -240, 30], target: [5, 0, 0] } },
        ]),
      { timeout: 3000 },
    );
    expect(useInkMarkupStore.getState().strokes).toEqual([]);
    useInkMarkupStore.getState().reset();
  });

  // Escape leaves Drawing but keeps the marks. Commands that wait are held when they run.
  it.each(["now", "after a rebuild", "after a picture"])(
    "declines a bot's camera command over unsent marks after Escape, and takes it once they go (%s)",
    async (when) => {
      using _engine = freshEngine();
      await using _screen = await render(
        <InkStageWorldSession
          session={LIMESTONE}
          threadId={ThreadId.make("here")}
          covered={false}
          resolvedTheme="light"
        />,
      );
      await openLimestoneScene();
      const viewport = engine.viewports[0]!;
      const stream = lastStream();
      const markup = useInkMarkupStore.getState;
      const opening = { eye: [100, -100, 80], target: [0, 0, 0] } as const;
      const revision = when === "after a rebuild" ? 5 : 4;
      const focus = (id: string) =>
        emitCamera(stream, {
          request_id: id,
          origin: "here",
          bundle_revision: revision,
          focus: "root/arm",
        });
      const replies = () => posted("/api/ink/command-reply").map((request) => request.body);
      const picture = Promise.withResolvers<{ pngBase64: string; width: number; height: number }>();
      vi.mocked(viewport.captureSnapshot).mockReturnValue(picture.promise);
      using note = vi.spyOn(toastManager, "add");

      if (when === "after a rebuild") {
        emitState(stream, { ...LIMESTONE_BUILT, bundleRevision: 5 });
        await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
      } else if (when === "after a picture") {
        stream.handlers.onMessage({
          event: "ink",
          data: JSON.stringify({ type: "snapshot_request", request_id: "picture" }),
        });
        await vi.waitFor(() => expect(viewport.captureSnapshot).toHaveBeenCalled());
      }
      // A command that waits was sent before there was anything to protect.
      if (when !== "now") focus("held");
      expect(replies()).toEqual([]);
      await act(() => markup().setActive(true));
      await act(() =>
        markup().addStroke(
          {
            tool: "draw",
            points: [
              [0.2, 0.2],
              [0.4, 0.4],
            ],
          },
          opening,
        ),
      );
      await userEvent.keyboard("{Escape}");
      expect(markup().active).toBe(false);
      if (when === "now") focus("held");
      engine.bundles[1]?.resolve(5);
      picture.resolve({ pngBase64: "YQ==", width: 1, height: 1 });
      await vi.waitFor(() =>
        expect(replies()).toEqual([
          { kind: "declined", request_id: "held", bundle_revision: revision },
        ]),
      );
      // An unlabelled pose, as another client's look at a check sends, is held the same way.
      emitCamera(stream, { pose: { eye: [9, 9, 9], target: [1, 2, 3] } });

      using _timers = fakeTimers();
      vi.advanceTimersByTime(1000);
      expect(viewport.focusPart).not.toHaveBeenCalled();
      expect(viewport.setCameraPose).not.toHaveBeenCalled();
      expect(engine.camera).toEqual({ eye: [100, -100, 80], center: [0, 0, 0] });
      expect(markup().strokes).toHaveLength(1);
      expect(markup().history).toHaveLength(1);
      expect(note).toHaveBeenCalledOnce();

      markup().clearStrokes();
      focus("free");
      vi.advanceTimersByTime(1000);
      expect(viewport.focusPart).toHaveBeenCalledExactlyOnceWith("root/arm", true);
      expect(replies().at(-1)).toMatchObject({
        kind: "camera",
        request_id: "free",
        focus: "root/arm",
      });
      markup().reset();
    },
  );

  it("focuses and points only after the revised geometry is on screen", async () => {
    using _engine = freshEngine();
    const bot = {
      threadId: ThreadId.make("arm"),
      character: "Pivot",
      accent: "currentColor",
    } as const;
    const stop = vi.fn();
    vi.mocked(pointAtPart).mockReturnValueOnce(stop);
    await using _screen = await render(
      <StrictMode>
        <InkStageWorldSession session={LIMESTONE} bot={bot} covered={false} resolvedTheme="light" />
      </StrictMode>,
    );
    await openLimestoneScene();
    const viewport = engine.viewports[0]!;
    const stream = lastStream();
    emitState(stream, { ...LIMESTONE_BUILT, bundleRevision: 5 });
    emitCamera(stream, { focus: "root/arm", origin: bot.threadId });
    // Late traffic from the old scene cannot displace a valid pending request.
    emitCamera(stream, { focus: "old", bundle_revision: 4 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    expect(viewport.focusPart).not.toHaveBeenCalled();
    expect(pointAtPart).not.toHaveBeenCalled();
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() =>
      expect(pointAtPart).toHaveBeenCalledWith(viewport.player, "root/arm", expect.any(Function)),
    );
    expect(viewport.focusPart).toHaveBeenCalledExactlyOnceWith("root/arm", true);
    expect(stop).not.toHaveBeenCalled();
  });

  it.each(["bare", "override", "wheel", "later command"])(
    "frames the revised part before inspection and waits to point (%s)",
    async (mode) => {
      using _engine = freshEngine();
      const bot = {
        threadId: ThreadId.make("arm"),
        character: "Pivot",
        accent: "currentColor",
      } as const;
      await using _screen = await render(
        <StrictMode>
          <InkStageWorldSession
            session={LIMESTONE}
            bot={bot}
            covered={false}
            resolvedTheme="light"
          />
        </StrictMode>,
      );
      await openLimestoneScene();
      const viewport = engine.viewports[0]!;
      const stream = lastStream();
      const finish = Promise.withResolvers<void>();
      const poses: number[][] = [];
      vi.mocked(viewport.captureSnapshot).mockImplementation(async () => {
        poses.push([...engine.camera.center]);
        await finish.promise;
        return { pngBase64: "YQ==", width: 1, height: 1 };
      });
      emitState(stream, { ...LIMESTONE_BUILT, bundleRevision: 5 });
      const focus = () => emitCamera(stream, { focus: "root/arm", origin: bot.threadId });
      if (mode !== "later command") focus();
      for (const id of ["first", "next"]) {
        stream.handlers.onMessage({
          event: "ink",
          data: JSON.stringify({
            type: "snapshot_request",
            request_id: id,
            min_bundle_revision: 5,
            ...(mode === "override" ? { view: "top" } : {}),
          }),
        });
      }
      if (mode === "later command") focus();
      await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
      engine.bundles[1]!.resolve(5);
      await vi.waitFor(() => expect(poses).toHaveLength(1));
      expect(pointAtPart).not.toHaveBeenCalled();
      if (mode === "wheel")
        document.querySelector("canvas")!.dispatchEvent(new WheelEvent("wheel"));
      finish.resolve();
      await vi.waitFor(() => expect(posted("/api/ink/snapshot-reply")).toHaveLength(2));
      const center = mode === "later command" ? [0, 0, 0] : [12, 0, 8];
      expect(poses).toEqual([center, center]);
      expect(viewport.focusPart).toHaveBeenCalledExactlyOnceWith("root/arm", true);
      expect(pointAtPart).toHaveBeenCalledTimes(mode === "wheel" ? 0 : 1);
    },
  );

  it.each(["ordered", "interrupted"])(
    "keeps each inspection with its own preceding camera command (%s)",
    async (mode) => {
      using _engine = freshEngine();
      await using _screen = await render(stage(LIMESTONE));
      await openLimestoneScene();
      const stream = lastStream();
      const poses: number[][] = [];
      const finish = Promise.withResolvers<void>();
      vi.mocked(engine.viewports[0]!.captureSnapshot).mockImplementation(async () => {
        poses.push([...engine.camera.center]);
        await finish.promise;
        return { pngBase64: "YQ==", width: 1, height: 1 };
      });
      const inspect = (id: string) =>
        stream.handlers.onMessage({
          event: "ink",
          data: JSON.stringify({ type: "snapshot_request", request_id: id }),
        });
      inspect("initial");
      await vi.waitFor(() => expect(poses).toHaveLength(1));
      emitCamera(stream, { focus: "root/arm" });
      inspect("arm");
      if (mode === "interrupted")
        document.querySelector("canvas")!.dispatchEvent(new WheelEvent("wheel"));
      emitCamera(stream, { pose: { eye: [20, 0, 0], target: [1, 2, 3] } });
      inspect("detail");
      finish.resolve();
      await vi.waitFor(() => expect(posted("/api/ink/snapshot-reply")).toHaveLength(3));
      expect(poses).toEqual([[0, 0, 0], mode === "ordered" ? [12, 0, 8] : [0, 0, 0], [1, 2, 3]]);
      expect(engine.camera.center).toEqual([1, 2, 3]);
    },
  );

  it.each(["arrival", "wheel", "stalled"])(
    "lets an agent flight settle or yield before taking a snapshot (%s)",
    async (mode) => {
      using _engine = freshEngine();
      await using _screen = await render(stage(LIMESTONE));
      await openLimestoneScene();
      using _timers = fakeTimers();
      const viewport = engine.viewports[0]!;
      const flyTo = vi.fn();
      const to = { eye: [40, -60, 50], yaw: 56, pitch: 28 };
      emitCamera(lastStream(), { focus: "root/arm" });
      Object.assign(viewport.player, { fly: { to }, flyTo });
      const eyes: number[][] = [];
      vi.mocked(viewport.captureSnapshot).mockImplementationOnce(async () => {
        eyes.push([...engine.camera.eye]);
        return { pngBase64: "YQ==", width: 1, height: 1 };
      });
      engine.camera.eye = [80, -80, 65];
      lastStream().handlers.onMessage({
        event: "ink",
        data: JSON.stringify({ type: "snapshot_request", request_id: "flight" }),
      });
      await vi.advanceTimersByTimeAsync(120);
      expect(eyes).toEqual([]);
      expect(flyTo).not.toHaveBeenCalled();
      if (mode === "stalled") {
        await vi.advanceTimersByTimeAsync(2000);
        expect(eyes).toEqual([]);
        expect(flyTo).not.toHaveBeenCalled();
        expect(posted("/api/ink/snapshot-reply")[0]?.body?.error).toMatch(/Camera is still moving/);
        return;
      }
      if (mode === "wheel") {
        document.querySelector("canvas")!.dispatchEvent(new WheelEvent("wheel"));
        Object.assign(viewport.player, { fly: null, zoomLeft: -0.2 });
        await vi.advanceTimersByTimeAsync(60);
        expect(eyes).toEqual([]);
      }
      const settled = mode === "wheel" ? [70, -75, 60] : to.eye;
      engine.camera.eye = settled;
      Object.assign(viewport.player, { fly: null, zoomLeft: 0 });
      await vi.advanceTimersByTimeAsync(100);
      expect(eyes).toEqual([settled]);
      expect(flyTo).not.toHaveBeenCalled();
      expect(posted("/api/ink/snapshot-reply")).toHaveLength(1);
    },
  );

  it("finishes a suspended background flight before a snapshot saves the live pose", async () => {
    using _hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const viewport = engine.viewports[0]!;
    const to = { eye: [40, -60, 50], yaw: 56, pitch: 28 };
    const flyTo = vi.fn();
    vi.mocked(viewport.focusPart).mockImplementationOnce(() => {
      Object.assign(viewport.player, { fly: { to }, flyTo });
      return true;
    });
    vi.mocked(viewport.captureSnapshot).mockResolvedValueOnce({
      pngBase64: "YQ==",
      width: 1,
      height: 1,
    });
    emitCamera(lastStream(), { focus: "root/arm" });
    lastStream().handlers.onMessage({
      event: "ink",
      data: JSON.stringify({ type: "snapshot_request", request_id: "flight", view: "top" }),
    });
    await vi.waitFor(() => expect(posted("/api/ink/snapshot-reply")).toHaveLength(1));
    expect(flyTo).toHaveBeenCalledExactlyOnceWith(to, false);
    expect(flyTo).toHaveBeenCalledBefore(vi.mocked(viewport.captureSnapshot));
  });

  it.each(["wheel", "drag", "command", "revision", "navigation", "thread"])(
    "drops an early focus superseded by %s",
    async (reason) => {
      using _engine = freshEngine();
      await using screen = await render(stage(LIMESTONE));
      await openLimestoneScene();
      const viewport = engine.viewports[0]!;
      const stream = lastStream();
      const selections = vi.mocked(viewport.selectPart).mock.calls.length;
      emitState(stream, { ...LIMESTONE_BUILT, bundleRevision: 5 });
      emitCamera(stream, { focus: "root/arm" });
      await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
      if (reason === "wheel")
        document.querySelector("canvas")!.dispatchEvent(new WheelEvent("wheel"));
      if (reason === "drag") {
        const canvas = document.querySelector("canvas")!;
        canvas.dispatchEvent(new PointerEvent("pointerdown"));
        canvas.dispatchEvent(new PointerEvent("pointermove", { buttons: 1 }));
        canvas.dispatchEvent(new PointerEvent("pointerup"));
      }
      if (reason === "thread") {
        await screen.rerender(
          <InkStageWorldSession
            session={LIMESTONE}
            covered={false}
            resolvedTheme="light"
            bot={{ threadId: ThreadId.make("other"), character: "Pivot", accent: "currentColor" }}
          />,
        );
      }
      if (reason === "command")
        emitCamera(stream, { pose: { eye: [20, 0, 0], target: [0, 0, 0] } });
      if (reason === "navigation") await screen.rerender(stage(LIMESTONE, true));
      if (reason === "revision") {
        // (It is asked for once the one coming in is up.)
        emitState(stream, { ...LIMESTONE_BUILT, bundleRevision: 6 });
        engine.bundles[1]!.resolve(5);
        await vi.waitFor(() => expect(engine.bundles).toHaveLength(3));
        engine.bundles[2]!.resolve(6);
        await vi.waitFor(() => expect(viewport.load).toHaveBeenCalledTimes(3));
      }
      engine.bundles[1]!.resolve(5);
      await vi.waitFor(() =>
        expect(vi.mocked(viewport.selectPart).mock.calls.length).toBeGreaterThan(selections),
      );
      expect(viewport.focusPart).not.toHaveBeenCalledWith("root/arm", expect.anything());
    },
  );

  it("retires a part indication on project change and ignores stale camera targets", async () => {
    using _engine = freshEngine();
    const stop = vi.fn();
    const start = vi.mocked(pointAtPart).mockReturnValueOnce(stop);
    const bot = {
      threadId: ThreadId.make("arm"),
      character: "Pivot",
      accent: "currentColor",
    } as const;
    await using screen = await render(
      <InkStageWorldSession session={LIMESTONE} bot={bot} covered={false} resolvedTheme="light" />,
    );
    await openLimestoneScene();
    const focus = { focus: "root/arm", origin: bot.threadId };
    emitCamera(lastStream(), { focus: "root/arm" });
    emitCamera(lastStream(), { ...focus, origin: "other-bot" });
    emitCamera(lastStream(), { ...focus, bundle_revision: 3 });
    emitCamera(lastStream(), { ...focus, focus: "missing" });
    expect(start).not.toHaveBeenCalled();
    emitCamera(lastStream(), focus);
    expect(start).toHaveBeenCalledWith(
      engine.viewports[0]!.player,
      "root/arm",
      expect.any(Function),
    );
    expect(stop).not.toHaveBeenCalled();
    await screen.rerender(stage(ARBOR_PRESS));
    expect(stop).toHaveBeenCalledOnce();
  });

  it("posts the pose a Frame click flies to, and Show in 3D with no pointer involved", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    useInkViewerStore.getState().setSelectedPart({ part: "root/arm", instance: null });

    // Opening can settle before a browser click. Give it a deterministic place in the sequence.
    const opening = { camera: { eye: [100, -100, 80], target: [0, 0, 0] } };
    await vi.waitFor(() => expect(posted("/api/ink/camera")[0]?.body).toEqual(opening), {
      timeout: 3000,
    });
    await screen.getByRole("button", { name: "Frame Arm" }).click();
    expect(engine.viewports[0]!.focusPart).toHaveBeenCalledWith("root/arm", true);
    await vi.waitFor(
      () =>
        expect(posted("/api/ink/camera").map((request) => request.body)).toEqual([
          opening,
          { camera: { eye: [40, -60, 50], target: [12, 0, 8] } },
        ]),
      { timeout: 3000 },
    );

    {
      using _timers = fakeTimers();
      useInkViewerStore.getState().actions.resetView();
      vi.advanceTimersByTime(2000);
      expect(posted("/api/ink/camera").at(-1)?.body).toEqual({
        camera: { eye: [100, -100, 80], target: [0, 0, 0] },
      });
      useInkViewerStore.getState().actions.focusPart("root/arm");
      vi.advanceTimersByTime(2000);
      expect(posted("/api/ink/camera").at(-1)?.body).toEqual({
        camera: { eye: [40, -60, 50], target: [12, 0, 8] },
      });
    }
  });

  it("honors reduced motion for view and pose commands even without a part", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const viewport = engine.viewports[0]!;
    Object.assign(viewport, { setView: vi.fn() });
    using _media = vi
      .spyOn(window, "matchMedia")
      .mockReturnValue({ matches: true } as MediaQueryList);
    await rebuildLimestone(5, TALLER);
    expect(viewport.focusPart).toHaveBeenCalledWith("", false);
    emitCamera(lastStream(), { view: "front" });
    emitCamera(lastStream(), { pose: { eye: [1, -90, 40], target: [0, 0, 6] } });
    expect(viewport.setView).toHaveBeenCalledWith("front", false);
    expect(viewport.setCameraPose).toHaveBeenCalledWith([1, -90, 40], [0, 0, 6], false);
  });

  it("reports the live framing after opening, part focus and preset views exactly once", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const reports = () => posted("/api/ink/camera").map((request) => request.body);
    const opening = { camera: { eye: [100, -100, 80], target: [0, 0, 0] } };
    await vi.waitFor(() => expect(reports()).toEqual([opening]), { timeout: 3000 });

    using _timers = fakeTimers();
    const arm = { camera: { eye: [40, -60, 50], target: [12, 0, 8] } };
    emitCamera(lastStream(), { focus: "root/arm" });
    vi.advanceTimersByTime(2000);
    expect(reports()).toEqual([opening, arm]);
    document.querySelector("canvas")!.dispatchEvent(new PointerEvent("pointerdown"));
    window.dispatchEvent(new PointerEvent("pointerup"));
    vi.advanceTimersByTime(2000);
    expect(reports()).toEqual([opening, arm]);

    Object.assign(engine.viewports[0]!, {
      setView: () => {
        engine.camera = { eye: [0, -80, 0], center: [0, 0, 0] };
      },
    });
    emitCamera(lastStream(), { view: "front" });
    vi.advanceTimersByTime(2000);
    expect(reports()).toEqual([opening, arm, { camera: { eye: [0, -80, 0], target: [0, 0, 0] } }]);
  });

  it("waits out a paused flight even if its unfinished pose stops changing", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    using _timers = fakeTimers();
    const player = engine.viewports[0]!.player!;
    emitCamera(lastStream(), { focus: "root/arm" });
    const destination = engine.camera;
    // A background tab may stop drawing with a new target but the old eye.
    Object.assign(player, { fly: { to: destination } });
    engine.camera = { ...destination, eye: [100, -100, 80] };
    vi.advanceTimersByTime(2000);
    expect(posted("/api/ink/camera")).toEqual([]);
    Object.assign(player, { fly: null });
    engine.camera = destination;
    vi.advanceTimersByTime(2000);
    expect(posted("/api/ink/camera").map((request) => request.body)).toEqual([
      { camera: { eye: destination.eye, target: destination.center } },
    ]);
  });

  it("never reports a temporary snapshot angle while a bot focus is settling", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const finish = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    vi.mocked(engine.viewports[0]!.captureSnapshot).mockImplementationOnce(async () => {
      const live = engine.camera;
      engine.camera = { eye: [0, 0, 90], center: [0, 0, 0] };
      started.resolve();
      await finish.promise;
      engine.camera = live;
      return { pngBase64: "YQ==", width: 1, height: 1 };
    });
    using _timers = fakeTimers();
    emitCamera(lastStream(), { focus: "root/arm" });
    lastStream().handlers.onMessage({
      event: "ink",
      data: JSON.stringify({ type: "snapshot_request", request_id: "held", view: "top" }),
    });
    await started.promise;
    await vi.advanceTimersByTimeAsync(2000);
    expect(posted("/api/ink/camera")).toEqual([]);
    finish.resolve();
    await vi.advanceTimersByTimeAsync(2000);
    expect(posted("/api/ink/camera").map((request) => request.body)).toEqual([
      { camera: { eye: [40, -60, 50], target: [12, 0, 8] } },
    ]);
  });

  it("never posts back a pose the engine asked for, even right after a local drag", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const [viewport] = engine.viewports;

    {
      using _timers = fakeTimers();
      engine.camera = { eye: [10, -240, 30], center: [5, 0, 0] };
      document.querySelector("canvas")?.dispatchEvent(new PointerEvent("pointerdown"));
      window.dispatchEvent(new PointerEvent("pointerup"));
      emitCamera(lastStream(), { pose: { eye: [1, -90, 40], target: [0, 0, 6] } });
      // Unrelated keyup or non-canvas pointerup must never promote the engine move to a local POST.
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "a" }));
      window.dispatchEvent(new PointerEvent("pointerup"));
      vi.advanceTimersByTime(2000);
    }
    expect(viewport!.setCameraPose).toHaveBeenCalledWith([1, -90, 40], [0, 0, 6], true);
    expect(posted("/api/ink/camera")).toEqual([]);
  });

  it("keeps a growing model in an untouched view without moving it for edits that fit", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const viewport = engine.viewports[0]!;

    // A cut inside the old box, then a click that only picks a part: no camera move.
    await rebuildLimestone(5, [
      [-50, -50, 0],
      [50, 50, 20],
    ]);
    const canvas = document.querySelector("canvas")!;
    canvas.dispatchEvent(new PointerEvent("pointerdown"));
    canvas.dispatchEvent(new PointerEvent("pointerup"));
    expect(modelFits(viewport)).toBe(0);

    // Ease out to include the new geometry while keeping the current angle.
    await rebuildLimestone(6, TALLER);
    expect(viewport.focusPart).toHaveBeenLastCalledWith("", true);
    expect(modelFits(viewport)).toBe(1);

    // A shorter upright still fits the wider view, so the camera stays.
    await rebuildLimestone(7, [
      [-50, -50, 0],
      [50, 50, 90],
    ]);
    // Growing back into the last fitted box must not pull the camera in.
    await rebuildLimestone(8, [
      [-50, -50, 0],
      [50, 50, 110],
    ]);
    expect(modelFits(viewport)).toBe(1);
    expect(posted("/api/ink/camera")).toEqual([]);
  });

  it("keeps an early first-build focus when a later edit grows the model", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const viewport = engine.viewports[0]!;
    emitState(lastStream(), LIMESTONE_BUILT);
    emitCamera(lastStream(), { focus: "root/arm" });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() =>
      expect(viewport.focusPart).toHaveBeenCalledExactlyOnceWith("root/arm", true),
    );
    await rebuildLimestone(5, TALLER);
    expect(modelFits(viewport)).toBe(0);
  });

  it("stops following the model once the person navigates, focuses or the agent points the view", async () => {
    const moves: Array<[string, () => void]> = [
      [
        "drag",
        () => {
          const canvas = document.querySelector("canvas")!;
          canvas.dispatchEvent(new PointerEvent("pointerdown"));
          canvas.dispatchEvent(new PointerEvent("pointermove", { buttons: 1 }));
          canvas.dispatchEvent(new PointerEvent("pointerup"));
        },
      ],
      ["wheel", () => document.querySelector("canvas")!.dispatchEvent(new WheelEvent("wheel"))],
      ["reset", () => useInkViewerStore.getState().actions.resetView()],
      ["show in 3D", () => useInkViewerStore.getState().actions.focusPart("root/arm")],
      ["agent view", () => emitCamera(lastStream(), { view: "front" })],
    ];
    for (const [name, move] of moves) {
      using _engine = freshEngine();
      await using _screen = await render(stage(LIMESTONE));
      await openLimestoneScene();
      const viewport = engine.viewports[0]!;
      Object.assign(viewport, { setView: vi.fn() });
      move();
      await rebuildLimestone(5, TALLER);
      expect(modelFits(viewport), name).toBe(0);
    }
  });

  it("drops a pending camera check when the scene is forgotten", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const markup = useInkMarkupStore.getState();
    markup.addStroke(
      {
        tool: "draw",
        points: [
          [0.2, 0.2],
          [0.4, 0.4],
        ],
      },
      { eye: [100, -100, 80], target: [0, 0, 0] },
    );

    {
      using _timers = fakeTimers();
      engine.camera = { eye: [10, -240, 30], center: [5, 0, 0] };
      document.querySelector("canvas")?.dispatchEvent(new PointerEvent("pointerdown"));
      window.dispatchEvent(new PointerEvent("pointerup"));
      // A shared engine switched to another project: this stage forgets its scene.
      emitState(lastStream(), ARBOR_BUILT);
      await screen.rerender(stage(LIMESTONE));
      expect(canvasShown()).toBe(false);
      vi.advanceTimersByTime(2000);
    }
    expect(posted("/api/ink/camera")).toEqual([]);
  });

  it("closes a Show in 3D note when the stage session ends", async () => {
    using _engine = freshEngine();
    using add = vi.spyOn(toastManager, "add").mockImplementation(() => "missing-note");
    using close = vi.spyOn(toastManager, "close").mockImplementation(() => undefined);
    await using screen = await render(stage(LIMESTONE));
    await openLimestoneScene();

    useInkViewerStore.getState().actions.focusPart("root/cables/usb-c-lead");
    expect(add).toHaveBeenCalledOnce();
    await screen.rerender(stage(null));
    expect(close).toHaveBeenCalledWith("missing-note");
  });

  it("shows a newly loaded scene where the playhead is, at first and after a GPU loss", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneRoutine();
    const store = useInkViewerStore.getState;
    // The player starts every new scene at the routine's start. The engine had this one at 5.
    expect(engine.viewports[0]!.player.time).toBe(5);

    scrubTo(9);
    engine.viewportOptions[0]!.onError?.("WebGPU device lost (unknown): GPU process crashed");
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    expect(store().motion).toMatchObject({ time: 9, playing: false });
    expect(engine.viewports[1]!.player.time).toBe(9);

    // Hold the new viewport's clock. Neither the browser alone nor the lost viewport can play.
    using _timers = fakeTimers();
    const current = engine.viewportOptions[1]!;
    const frame = current.onFrame!;
    current.onFrame = () => undefined;
    await act(() => store().setMotionPlaying(true));
    vi.advanceTimersByTime(50);
    frame(100);
    engine.viewportOptions[0]!.onFrame!(125);
    expect(store().motion.time).toBe(9);
    frame(150);
    expect(store().motion.time).toBeCloseTo(9.05);
    expect(engine.viewports[1]!.player.time).toBe(store().motion.time);
  });

  it.each([
    { by: "device loss", whole: false, restarted: false },
    { by: "device loss and an engine restart", whole: false, restarted: true },
    { by: "Retry after a graphics error", whole: false, restarted: false },
    { by: "device loss", whole: true, restarted: false },
  ])(
    "a viewport made anew by $by keeps a view someone set, not the whole model: whole $whole",
    async ({ by, whole, restarted }) => {
      using _engine = freshEngine();
      await using _screen = await render(stage(LIMESTONE));
      await openLimestoneScene();
      engine.camera = { eye: [7, 8, 9], center: [1, 2, 3], whole };

      if (by.startsWith("Retry")) {
        engine.viewportOptions[0]!.onError?.("Buffer is too small");
        await page.getByRole("button", { name: "Retry" }).click();
      } else
        engine.viewportOptions[0]!.onError?.("WebGPU device lost (unknown): GPU process crashed");
      if (restarted)
        emitState(lastStream(), { ...LIMESTONE_BUILT, instanceId: "restarted-engine" });
      await vi.waitFor(() => expect(engine.viewports).toHaveLength(2));
      await vi.waitFor(() => {
        engine.bundles.at(-1)!.resolve(4);
        expect(engine.viewports[1]!.load).toHaveBeenCalled();
      });
      const [, options] = vi.mocked(engine.viewports[1]!.load).mock.calls[0]!;
      expect(options?.camera).toEqual(
        whole ? undefined : expect.objectContaining({ eye: [7, 8, 9], center: [1, 2, 3] }),
      );
    },
  );

  it("a device lost while a model goes up keeps no view: the camera is not that model's yet", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    engine.camera.whole = false;
    await waitForStage(1, 1);
    const goingUp = Promise.withResolvers<never>();
    vi.mocked(engine.viewports[0]!.load).mockReturnValue(goingUp.promise);
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(engine.viewports[0]!.load).toHaveBeenCalled());

    engine.viewportOptions[0]!.onError?.("WebGPU device lost (unknown): GPU process crashed");
    goingUp.reject(new Error("The viewport is gone."));
    await vi.waitFor(() => expect(engine.viewports).toHaveLength(2));
    await vi.waitFor(() => {
      engine.bundles.at(-1)!.resolve(4);
      expect(engine.viewports[1]!.load).toHaveBeenCalled();
    });
    expect(vi.mocked(engine.viewports[1]!.load).mock.calls[0]![1]?.camera).toBeUndefined();
  });

  it("reboots the viewport on device loss instead of showing the raw GPU message", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const [lost] = engine.viewports;

    engine.viewportOptions[0]!.onError?.("WebGPU device lost (unknown): GPU process crashed");
    expect(lost!.destroy).toHaveBeenCalledTimes(1);
    await waitForStage(1, 2);
    expect(screen.container.ownerDocument.body.textContent).not.toContain("WebGPU device lost");

    // The new viewport's errors surface; a late one from the lost viewport is ignored.
    engine.viewportOptions[1]!.onError?.("Buffer is too small");
    await vi.waitFor(() =>
      expect(screen.container.ownerDocument.body.textContent).toContain("Buffer is too small"),
    );
    engine.viewportOptions[0]!.onError?.("Stale buffer from the lost device");
    await screen.rerender(stage(LIMESTONE));
    expect(screen.container.ownerDocument.body.textContent).toContain("Buffer is too small");
    expect(screen.container.ownerDocument.body.textContent).not.toContain("Stale buffer");
  });

  it("mirrors the latest exact inspection colors without disturbing selection or leaking to another scene", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const viewport = engine.viewports[0]!;
    const a = "root/left/motor-1";
    const b = "root/left/motor-10";
    const c = "root/right/motor-1";
    let paths = [a, b, c];
    viewport.player.getInstancePaths = () => paths;
    const red = [1, 0, 0];
    const blue = [0, 0, 1];
    const stream = lastStream();
    const both = { ...LIMESTONE_BUILT, partColors: { [a]: red, [b]: blue } };
    emitState(stream, both);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    expect(viewport.setPartOverrides).not.toHaveBeenCalled();
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() =>
      expect(viewport.setPartOverrides).toHaveBeenCalledWith(
        new Map([
          [0, { color: red }],
          [1, { color: blue }],
        ]),
      ),
    );
    useInkViewerStore.getState().setSelectedPart({ part: c, instance: 2 });
    vi.mocked(viewport.selectPart).mockClear();
    const one = {
      ...LIMESTONE_BUILT,
      partColors: { [a]: blue, "motor-1": red, "*": red, [b]: [1, 2, 3] },
    };
    emitState(stream, one);
    expect(viewport.setPartOverrides).toHaveBeenLastCalledWith(new Map([[0, { color: blue }]]));
    emitState(stream, { ...one, t: 1 });
    expect(viewport.setPartOverrides).toHaveBeenCalledTimes(2);
    emitState(stream, { ...one, partColors: {} });
    expect(viewport.clearPartOverrides).toHaveBeenCalledOnce();
    expect(viewport.selectPart).not.toHaveBeenCalled();
    expect(useInkViewerStore.getState().selectedPart).toEqual({ part: c, instance: 2 });

    // A new revision can reorder the same paths. Never address it using the previous indices.
    emitState(stream, { ...one, bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    expect(viewport.setPartOverrides).toHaveBeenCalledTimes(2);
    paths = [c, b, a];
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() =>
      expect(viewport.setPartOverrides).toHaveBeenLastCalledWith(new Map([[2, { color: blue }]])),
    );
    emitState(stream, { ...LIMESTONE_BUILT, bundleRevision: 5 });
    expect(viewport.clearPartOverrides).toHaveBeenCalledTimes(2);
  });

  it("keeps an agent's highlight and its way out until the scene it is drawn on goes", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await openLimestoneScene((viewport) =>
      fakeScenes(viewport, { 4: ["root/arm", "root/b"], 5: ["root/arm", "root/b"] }),
    );
    const viewport = engine.viewports[0]!;
    const chip = screen.getByRole("button", { name: "Exit: Agent highlighting" });
    const highlight = { ghosting: true, keepParts: ["root/arm"] };
    emitState(lastStream(), { ...LIMESTONE_BUILT, ...highlight });
    await expect.element(chip).toBeVisible();
    // The next revision has no highlight, but it is still downloading: the old one is on screen.
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5 });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    useInkViewerStore.setState({ hidden: [0] });
    useInkViewerStore.setState({ hidden: [] });
    expect(drawnOverrides(viewport).get(1)).toEqual({ ghost: true });
    await expect.element(chip).toBeVisible();
    engine.bundles[1]!.resolve(5);
    await expect.element(chip).not.toBeInTheDocument();
    expect(drawnOverrides(viewport).size).toBe(0);
  });

  it("gives typing back to the chat when the viewer closes over a focused model", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const canvas = document.querySelector<HTMLCanvasElement>("[data-ink-model-canvas]")!;
    const starts = () => {
      let typed: boolean | undefined;
      const listener = (event: KeyboardEvent) => (typed = shouldTypeToFocusComposer(event));
      document.addEventListener("keydown", listener, { once: true });
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "h", bubbles: true, cancelable: true }),
      );
      return typed;
    };
    await act(() => canvas.focus());
    expect(document.activeElement).toBe(canvas);
    await act(() => useInkViewerStore.getState().toggle());
    // At once, even before the browser moves focus off the model behind the chat.
    expect(starts()).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).not.toBe(canvas));
    expect(starts()).toBe(true);
  });

  it("starts each bot without the last one's unsent marks or their undo", async () => {
    using _engine = freshEngine();
    const thread = (id: string) => (
      <InkStageWorldSession
        session={LIMESTONE}
        threadId={ThreadId.make(id)}
        covered={false}
        resolvedTheme="light"
      />
    );
    await using screen = await render(thread("first"));
    await openLimestoneScene();
    const markup = useInkMarkupStore.getState;
    const points: [number, number][] = [
      [0.2, 0.2],
      [0.4, 0.4],
    ];
    markup().setActive(true);
    markup().addStroke({ tool: "draw", points }, null);
    await screen.rerender(thread("first"));
    expect(markup().strokes).toHaveLength(1);
    await screen.rerender(thread("second"));
    await vi.waitFor(() =>
      expect(markup()).toMatchObject({ active: false, strokes: [], history: [], future: [] }),
    );
  });

  it("keeps every mode's way out on the stage through Measure, drawing and an error banner", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await openLimestoneScene((viewport) => fakeScenes(viewport, { 4: ["root/arm", "root/b"] }));
    const exit = (name: string) => screen.getByRole("button", { name: `Exit: ${name}` });
    useInkViewerStore.setState({ hidden: [1], measuring: true });
    await expect.element(exit("Measuring")).toBeVisible();
    await expect.element(exit("1 hidden")).toBeVisible();
    useInkMarkupStore.getState().setActive(true);
    engine.viewportOptions[0]!.onError?.("Buffer is too small");
    await expect.element(screen.getByText("Buffer is too small")).toBeInTheDocument();
    await expect.element(exit("Drawing")).toBeVisible();
    await exit("1 hidden").click();
    expect(useInkViewerStore.getState().hidden).toEqual([]);
    await exit("Drawing").click();
    expect(useInkMarkupStore.getState().active).toBe(false);
  });

  it("ghosts around the requested occurrences, defaulting only an empty keep to focus", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const viewport = engine.viewports[0]!;
    const paths = ["root/left/motor-1/body", "root/left/motor-10/body", "root/right/motor-1/body"];
    viewport.player.getInstancePaths = () => paths;
    const state = {
      ...LIMESTONE_BUILT,
      ghosting: true,
      keepParts: ["root/left/motor-1"],
      focus: "drive",
      parts: [{ id: paths[2]!, subsystem: "drive" }],
    };
    emitState(lastStream(), state);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    const kept = () => {
      const overrides = vi.mocked(viewport.setPartOverrides).mock.lastCall?.[0];
      if (!(overrides instanceof Map)) return [];
      return paths.filter((_, i) => !(overrides.get(i) ?? overrides.get("*"))?.ghost);
    };
    await vi.waitFor(() => expect(kept()).toEqual([paths[0]]));
    emitState(lastStream(), { ...state, keepParts: ["motor-1"] });
    expect(kept()).toEqual([paths[0], paths[2]]);
    emitState(lastStream(), { ...state, keepParts: [] });
    expect(kept()).toEqual([paths[2]]);
    emitState(lastStream(), { ...state, keepParts: ["missing"] });
    expect(viewport.clearPartOverrides).toHaveBeenCalledOnce();
    emitState(lastStream(), state);
    emitState(lastStream(), { ...state, ghosting: false });
    expect(viewport.clearPartOverrides).toHaveBeenCalledTimes(2);
    expect(viewport.focusPart).not.toHaveBeenCalled();
  });

  it("attaches markup from the open model when another target is being photographed", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const viewport = engine.viewports[0]!;
    const live = engine.camera;
    const finish = Promise.withResolvers<void>();
    const frame = document.createElement("canvas");
    const image = {
      pngBase64: frame.toDataURL().split(",")[1]!,
      width: frame.width,
      height: frame.height,
    };
    const pick = vi.fn(async () => ({
      path: "rack/arm",
      instance: 0,
      point: [-32, 0, 4],
      fromPreviousScene: true,
    }));
    Object.assign(viewport, { pick });
    vi.mocked(viewport.captureSnapshot)
      .mockImplementationOnce(async () => {
        engine.camera = { eye: [50, 0, 0], center: [5, 0, 0] };
        await finish.promise;
        engine.camera = live;
        return image;
      })
      .mockResolvedValueOnce(image);
    useInkMarkupStore.getState().addStroke(
      {
        tool: "arrow",
        points: [
          [0.2, 0.2],
          [0.4, 0.4],
        ],
      },
      { eye: [100, -100, 80], target: [0, 0, 0] },
    );
    lastStream().handlers.onMessage({
      event: "ink",
      data: JSON.stringify({
        type: "snapshot_request",
        request_id: "other",
        bundle_url: "/snapshot-bundle/other",
      }),
    });
    await vi.waitFor(() => expect(viewport.captureSnapshot).toHaveBeenCalledTimes(1));
    const attachment = captureInkMarkupAttachment(null);
    expect(viewport.captureSnapshot).toHaveBeenCalledTimes(1);
    finish.resolve();
    const context = (await attachment)?.contextLine;
    expect(context).toContain("rack/arm");
    expect(context).not.toContain("-32");
    expect(viewport.captureSnapshot).toHaveBeenCalledTimes(2);
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "restores live overlays and time after a temporary snapshot (failure=%s)",
    async (fails) => {
      using _engine = freshEngine();
      const thermal = {
        id: "sim:heat:thermal",
        title: "Thermal",
        visible: true,
        vectorCount: 0,
        polylineCount: 0,
      };
      engine.decodedOverlay = { id: thermal.id, title: thermal.title };
      await using _screen = await render(stage(LIMESTONE));
      await openLimestoneScene();
      const viewport = engine.viewports[0]!;
      const state = { ...LIMESTONE_BUILT, overlays: [thermal], t: 1 };
      emitState(lastStream(), state);
      useInkViewerStore.getState().actions.selectOverlay({ kind: "overlay", id: thermal.id });
      const layer = expect.objectContaining({ id: thermal.id, visible: true });
      await vi.waitFor(() => expect(viewport.setSimOverlays).toHaveBeenCalledWith([layer]));
      vi.mocked(viewport.captureSnapshot).mockImplementationOnce(async () => {
        // The user moves the playhead during capture. The player restores the old
        // camera time and discards the simulation layers when reloading the original.
        emitState(lastStream(), { ...state, t: 2 });
        viewport.setTime(1);
        viewport.setSimOverlays([]);
        if (fails) throw new Error("capture failed");
        return { pngBase64: "YQ==", width: 1, height: 1 };
      });
      lastStream().handlers.onMessage({
        event: "ink",
        data: JSON.stringify({
          type: "snapshot_request",
          request_id: "alt",
          bundle_url: "/snapshot-bundle/alt",
        }),
      });
      await vi.waitFor(() => expect(posted("/api/ink/snapshot-reply")).toHaveLength(1));
      expect(posted("/api/ink/snapshot-reply")[0]?.body).toMatchObject(
        fails ? { error: "capture failed" } : { pngBase64: "YQ==" },
      );
      expect(viewport.setSimOverlays).toHaveBeenLastCalledWith([layer]);
      expect(viewport.setTime).toHaveBeenLastCalledWith(2);
      expect(engine.bundles).toHaveLength(1);
    },
  );

  it.each(["missing", "uncompiled", "saving"])(
    "reloads the full live model on a failed snapshot restore (%s)",
    async (failure) => {
      using _engine = freshEngine();
      await using _screen = await render(stage(LIMESTONE));
      await openLimestoneScene();
      const viewport = engine.viewports[0]!;
      vi.mocked(viewport.captureSnapshot).mockImplementationOnce(async () => {
        if (failure === "saving")
          emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5 });
        if (failure === "uncompiled") Object.assign(viewport.player, { passes: { eye: null } });
        else Object.assign(viewport.player, { state: null });
        throw new Error("restore failed");
      });
      lastStream().handlers.onMessage({
        event: "ink",
        data: JSON.stringify({
          type: "snapshot_request",
          request_id: "alt",
          bundle_url: "/snapshot-bundle/alt",
        }),
      });
      await vi.waitFor(() => expect(posted("/api/ink/snapshot-reply")).toHaveLength(1));
      expect(posted("/api/ink/snapshot-reply")[0]?.body).toMatchObject({ error: "restore failed" });
      const revision = failure === "saving" ? 5 : 4;
      if (failure === "saving") expect(engine.bundles[1]!.signal?.aborted).toBe(true);
      expect(engine.bundles).toHaveLength(failure === "saving" ? 3 : 2);
      engine.bundles.at(-1)!.resolve(revision);
      await vi.waitFor(() => expect(viewport.load).toHaveBeenCalledTimes(2));
      expect(viewport.load).toHaveBeenLastCalledWith(expect.any(ArrayBuffer), {
        preserveCamera: false,
        revision,
      });
    },
  );

  function prepareFlowFixture() {
    const flowSummary = {
      id: "flow:duct:velocity",
      title: "Velocity",
      visible: true,
      vectorCount: 0,
      polylineCount: 1,
    };
    engine.decodedOverlay = {
      id: flowSummary.id,
      title: flowSummary.title,
      scalar: {
        units: "m/s",
        min: 0,
        max: 2,
        colormap: "viridis",
        fluid: true,
        volume: {
          origin_mm: [0, 0, 0],
          step_mm: [1, 1, 1],
          dims: [2, 2, 2],
          values: [0, 1, 2, 1, 0, 1, 2, 1],
        },
      },
      polylines: [
        {
          points_mm: [
            [0.5, 0.5, 0.5],
            [1.5, 1.5, 1.5],
          ],
          color: [1, 1, 1],
        },
      ],
    };

    return flowSummary;
  }

  it("keeps a flow section off when it was dismissed during a snapshot", async () => {
    using _engine = freshEngine();
    const flow = prepareFlowFixture();
    await using _screen = await render(stage(LIMESTONE));
    await openLimestoneScene();
    const viewport = engine.viewports[0]!;
    useInkViewerStore.getState().setFlowPresentation(flow.id, "slice");
    emitState(lastStream(), { ...LIMESTONE_BUILT, overlays: [flow] });
    useInkViewerStore.getState().actions.selectOverlay({ kind: "overlay", id: flow.id });
    await vi.waitFor(() => expect(viewport.setSlicePlane).toHaveBeenCalledWith(expect.any(Object)));
    const plane = vi.mocked(viewport.setSlicePlane).mock.calls.at(-1)![0];
    vi.mocked(viewport.captureSnapshot).mockImplementationOnce(async () => {
      emitState(lastStream(), { ...LIMESTONE_BUILT, overlays: [] });
      await vi.waitFor(() => expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(null));
      viewport.setSlicePlane(plane);
      return { pngBase64: "YQ==", width: 1, height: 1 };
    });
    lastStream().handlers.onMessage({
      event: "ink",
      data: JSON.stringify({ type: "snapshot_request", request_id: "section", slice: plane }),
    });
    await vi.waitFor(() => expect(posted("/api/ink/snapshot-reply")).toHaveLength(1));
    expect(posted("/api/ink/snapshot-reply")[0]?.body).toMatchObject({ pngBase64: "YQ==" });
    expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(null);
  });

  it("drops stale flow ghosting when the GPU reboots after a flow overlay disappears", async () => {
    using _engine = freshEngine();
    const flowSummary = prepareFlowFixture();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    emitState(lastStream(), { ...LIMESTONE_BUILT, overlays: [flowSummary] });
    useInkViewerStore.getState().actions.selectOverlay({ kind: "overlay", id: flowSummary.id });
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => {
      expect(engine.viewports[0]!.setPartOverrides).toHaveBeenCalledWith(
        new Map([["*", { ghost: true }]]),
      );
    });

    // GPU dies while ghosting is active; before the replacement viewport finishes reloading, the
    // flow overlay is gone. The replacement viewport must not inherit the lost device's ghosting.
    engine.viewportOptions[0]!.onError?.("WebGPU device lost (unknown): GPU process crashed");
    emitState(lastStream(), { ...LIMESTONE_BUILT, bundleRevision: 5, overlays: [] });
    await waitForStage(1, 2);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    await vi.waitFor(() => expect(engine.viewports[1]!.clearSimOverlays).toHaveBeenCalled());

    expect(engine.viewports[1]!.setPartOverrides).not.toHaveBeenCalled();
  });

  it("stops rebooting after repeated losses with no scene in between, then Retry boots cleanly", async () => {
    using _engine = freshEngine();
    await using screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);

    // Each reboot comes up fine but dies before a scene loads, so the budget is not refilled.
    for (let boot = 1; boot <= 3; boot += 1) {
      engine.viewportOptions[boot - 1]!.onError?.("WebGPU device lost (unknown): reset");
      await vi.waitFor(() => expect(engine.viewports).toHaveLength(boot + 1), { timeout: 3000 });
    }
    engine.viewportOptions[3]!.onError?.("WebGPU device lost (unknown): reset");
    await expect.element(page.getByText("3D graphics device lost")).toBeVisible();
    expect(engine.viewports[3]!.destroy).toHaveBeenCalledOnce();
    expect(engine.viewports).toHaveLength(4);

    await screen.getByRole("button", { name: "Retry" }).click();
    await waitForStage(1, 5);
    expect(page.getByText("3D graphics device lost").query()).toBeNull();

    // Back to a scene: a later loss reboots on its own again.
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    engine.viewportOptions[4]!.onError?.("WebGPU device lost (unknown): reset");
    await vi.waitFor(() => expect(engine.viewports).toHaveLength(6), { timeout: 3000 });
  });

  it("boots again by itself after a boot that fails, and says so once none comes up", async () => {
    using _engine = freshEngine();
    engine.failBoots = 1;
    await using screen = await render(stage(LIMESTONE));
    await vi.waitFor(() => expect(engine.viewports).toHaveLength(1), { timeout: 3000 });
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    expect(page.getByText("3D viewer failed to initialize").query()).toBeNull();

    engine.failBoots = 9;
    engine.viewportOptions[1]!.onError?.("WebGPU device lost (unknown): reset");
    await expect
      .element(page.getByText("3D viewer failed to initialize"), { timeout: 3000 })
      .toBeVisible();
    engine.failBoots = 0;
    await screen.getByRole("button", { name: "Retry" }).click();
    await vi.waitFor(() => expect(engine.viewports).toHaveLength(2));
  });

  it("stops rebooting a device that each scene's first picture kills", async () => {
    using _engine = freshEngine();
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    emitState(lastStream(), LIMESTONE_BUILT);
    for (let boot = 1; boot <= 4; boot += 1) {
      await vi.waitFor(() => expect(engine.bundles).toHaveLength(boot), { timeout: 3000 });
      engine.bundles[boot - 1]!.resolve(4);
      await vi.waitFor(() => expect(canvasShown()).toBe(true));
      engine.viewportOptions[boot - 1]!.onError?.("WebGPU device lost (unknown): out of memory");
    }
    await expect.element(page.getByText("3D graphics device lost")).toBeVisible();
    expect(engine.viewports).toHaveLength(4);
  });

  it("drops a late startup status reply once SSE proves the engine live", async () => {
    using _engine = freshEngine();
    engine.heldStatus = [];
    await using screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);

    // Trigger an SSE error to kick off /api/ink/status, then deliver a live SSE state before it settles.
    lastStream().handlers.onError?.(new Error("disconnect"));
    await vi.waitFor(() => expect(engine.heldStatus).toHaveLength(1));

    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));

    engine.heldStatus[0]!.answer({ available: false, bootState: "starting" });
    await screen.rerender(stage(LIMESTONE));
    expect(document.querySelector("[data-ink-engine-starting]")).toBeNull();
  });

  it("keeps failed edits marked across rebuilds and drops stale overlay results", async () => {
    using _engine = freshEngine();
    const pendingOverlayReplies: Array<
      (reply: { ok: boolean; status: number; body: Record<string, unknown> }) => void
    > = [];
    engine.overlayPostResponse = () =>
      new Promise((resolve) => {
        pendingOverlayReplies.push(resolve);
      });
    await using screen = await render(stage(LIMESTONE));
    await openLimestoneScene();

    // Start Verify on model A while its HTTP 202 is still in flight, switch to model B, start B's
    // Verify, and deliver A's overlay_ready BEFORE A's HTTP 202 arrives.
    useInkViewerStore.getState().actions.selectOverlay({ kind: "verify" });
    await vi.waitFor(() => expect(pendingOverlayReplies).toHaveLength(1));
    expect(useInkViewerStore.getState().busyOverlayKey).toBe("verify");

    const otherModel: InkEngineStateSummary = {
      ...LIMESTONE_BUILT,
      modelName: "Limestone",
      file: "sub/limestone.ink",
      fileAbs: `${LIMESTONE_ROOT}/sub/limestone.ink`,
      bundleRevision: 5,
      overlays: [],
    };
    useInkViewerStore.getState().actions.openModel(otherModel.fileAbs!);
    emitState(lastStream(), otherModel);
    await vi.waitFor(() =>
      expect(useInkViewerStore.getState().engineState?.fileAbs).toBe(otherModel.fileAbs),
    );

    useInkViewerStore.getState().actions.selectOverlay({ kind: "verify" });
    await vi.waitFor(() => expect(pendingOverlayReplies).toHaveLength(2));
    pendingOverlayReplies[1]!({ ok: true, status: 202, body: { accepted: true, jobId: "job-2" } });
    await vi.waitFor(() => expect(useInkViewerStore.getState().busyOverlayKey).toBe("verify"));

    // A's overlay_ready arrives before A's 202: must neither merge into model B nor clear B's busy state.
    lastStream().handlers.onMessage({
      event: "ink",
      data: JSON.stringify({
        type: "overlay_ready",
        jobId: "job-1",
        overlay: { id: "stale-verify", kind: "verify", label: "Stale Verify" },
      }),
    });
    pendingOverlayReplies[0]!({ ok: true, status: 202, body: { accepted: true, jobId: "job-1" } });
    await screen.rerender(stage(LIMESTONE));
    expect(useInkViewerStore.getState().engineState?.overlays ?? []).toEqual([]);
    expect(useInkViewerStore.getState().busyOverlayKey).toBe("verify");

    // Switch back to model A and confirm late overlay_failed for job-2 is dropped.
    emitState(lastStream(), LIMESTONE_BUILT);
    await vi.waitFor(() =>
      expect(useInkViewerStore.getState().engineState?.fileAbs).toBe(LIMESTONE_BUILT.fileAbs),
    );
    lastStream().handlers.onMessage({
      event: "ink",
      data: JSON.stringify({ type: "overlay_failed", jobId: "job-2", error: "Old verify failed" }),
    });
    await screen.rerender(stage(LIMESTONE));
    expect(document.querySelector("[data-ink-stage-error='overlay']")).toBeNull();
    expect(useInkViewerStore.getState().busyOverlayKey).toBeNull();

    // A new failed edit takes precedence over an earlier Verify error on the same drawing.
    useInkViewerStore.getState().actions.selectOverlay({ kind: "verify" });
    await vi.waitFor(() => expect(pendingOverlayReplies).toHaveLength(3));
    pendingOverlayReplies[2]!({ ok: false, status: 500, body: { error: "Earlier failure" } });
    await expect.element(screen.getByText("Earlier failure")).toBeVisible();

    // Hide the diagnostic, but keep the last good picture marked until the model builds.
    const broken: InkEngineStateSummary = {
      ...LIMESTONE_BUILT,
      sceneForFile: true,
      older: false,
      build: { state: "failed", message: "bad syntax" },
    };
    emitState(lastStream(), broken);
    const details = screen.getByRole("button", { name: "Showing last good version" });
    await expect.element(details).toBeVisible();
    expect(canvasShown()).toBe(true);
    expect(document.querySelector("[data-ink-stage-error]")).toBeNull();
    useInkViewerStore.getState().setOpen(false);
    await expect.element(details).not.toBeInTheDocument();
    useInkViewerStore.getState().setOpen(true);
    await details.click();
    await expect.element(screen.getByText("Couldn't build Limestone")).toBeVisible();
    await screen.getByRole("button", { name: "Dismiss error" }).click();
    expect(document.querySelector("[data-ink-stage-error='build']")).toBeNull();
    await expect.element(details).toBeVisible();

    emitState(lastStream(), { ...LIMESTONE_BUILT, build: { state: "building" } });
    emitState(lastStream(), broken);
    await screen.rerender(stage(LIMESTONE));
    expect(document.querySelector("[data-ink-stage-error='build']")).toBeNull();
    await expect.element(details).toBeVisible();

    useInkViewerStore.getState().actions.selectOverlay({ kind: "verify" });
    await vi.waitFor(() => expect(pendingOverlayReplies).toHaveLength(4));
    pendingOverlayReplies[3]!({ ok: false, status: 500, body: { error: "Verify stopped" } });
    await expect.element(screen.getByText("Verify stopped")).toBeVisible();
    await expect.element(details).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Dismiss error" }).click();
    await expect.element(details).toBeVisible();

    // The engine still reports the last built model's name. The file names the one that failed.
    emitState(lastStream(), {
      ...otherModel,
      build: { state: "failed", message: "other error" },
    });
    await screen
      .getByRole("button", { name: /Showing last good version|Model unavailable/ })
      .click();
    await expect
      .element(screen.getByText("Couldn't build limestone", { exact: true }))
      .toBeVisible();

    // Returning to failed model A replaces model B's banner instead of staying stuck on B.
    emitState(lastStream(), broken);
    await screen
      .getByRole("button", { name: /Showing last good version|Model unavailable/ })
      .click();
    await expect.element(screen.getByText("Couldn't build Limestone")).toBeVisible();
    emitState(lastStream(), LIMESTONE_BUILT);
    await expect.element(screen.getByText("Couldn't build Limestone")).not.toBeInTheDocument();
    await expect.element(details).not.toBeInTheDocument();
  });
});

describe("Ink Build viewer geometry sweeps", () => {
  const WALL = {
    name: "wall",
    label: "Wall",
    unit: "mm",
    defaultValue: 2,
    limits: [1.2, 4],
    limitsDeclared: true,
    step: 0.005,
    live: "sweep",
  };
  /** The sweep's playhead where the wall reads `value`. */
  const u = (value: number) => (value - 1.2) / (4 - 1.2);
  const ROUTINE: InkEngineStateSummary = { ...LIMESTONE_BUILT, t: 4, timeSpan: [0, 10] };
  /** What the engine reports once `wall` sweeps as the timeline: `t` and `timeSpan` are the sweep's. */
  const SWEPT = {
    ...LIMESTONE_BUILT,
    bundleRevision: 5,
    t: u(2),
    timeSpan: [0, 1],
    sweep: { name: "wall", lo: 1.2, hi: 4, t: 4 },
  } as InkEngineStateSummary;

  it("drags an armed sweep through the viewport's clock, which nothing snaps back to the playhead", async () => {
    using _engine = freshEngine();
    engine.jsonReply = (url) =>
      url === "/api/ink/joints"
        ? Promise.resolve({
            ok: true,
            status: 200,
            body: {
              ok: true,
              file: ROUTINE.fileAbs,
              bundleRevision: 4,
              joints: [],
              params: [WALL],
            },
          })
        : null;
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const stream = lastStream();
    const store = useInkViewerStore.getState;
    const viewport = engine.viewports[0]!;
    emitState(stream, ROUTINE);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    store().setOpen(true);
    await vi.waitFor(() => expect(store().params.map((param) => param.name)).toEqual(["wall"]));
    await vi.waitFor(() => expect(store().motion).toMatchObject({ span: [0, 10], time: 4 }));
    expect(viewport.player.time).toBe(4);

    // Grabbing arms the sweep, the routine held where it stands. Until its scene is on screen,
    // the routine's pose holds.
    const gesture = store().beginParamDrag("wall")!;
    expect(posted("/api/ink/params/sweep").map((request) => bareWrite(request.body))).toEqual([
      { name: "wall", lo: 1.2, hi: 4, value: 2, values: {}, heldT: 4 },
    ]);
    expect((posted("/api/ink/params/sweep")[0]!.body as { expect: unknown }).expect).toEqual({
      instanceId: "limestone-engine",
      file: ROUTINE.fileAbs,
      target: null,
    });
    store().setParamValue("wall", 2.5);
    expect(viewport.player.time).toBe(4);
    emitState(stream, SWEPT);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    // The sweep's scene starts at the slider's value, not at the routine's time.
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(5));
    await vi.waitFor(() => expect(viewport.player.time).toBeCloseTo(u(2.5), 9));
    // The routine keeps its range and place; the play bar does not jump to the sweep's axis.
    expect(store().motion).toMatchObject({ span: [0, 10], time: 4 });

    // Every move is one clock change and no request.
    const draws = vi.mocked(viewport.setTime);
    draws.mockClear();
    for (const value of [3, 3.25, 3.5]) store().setParamValue("wall", value);
    expect(draws.mock.calls.map(([time]) => time)).toEqual([u(3), u(3.25), u(3.5)]);
    expect(posted("/api/ink/params")).toEqual([]);
    expect(posted("/api/ink/params/sweep")).toHaveLength(1);

    // The engine's sweep time is not a moment of the routine, and the playhead moving does not
    // move a swept scene.
    emitState(stream, { ...SWEPT, t: 0.9 });
    expect(store().motion.time).toBe(4);
    store().setMotionTime(6);
    expect(viewport.player.time).toBeCloseTo(u(3.5), 9);
    expect(draws.mock.calls.some(([time]) => time === 6)).toBe(false);

    // A snapshot borrows the clock and gives back the sweep's, not the playhead's.
    vi.mocked(viewport.captureSnapshot).mockImplementationOnce(async () => {
      viewport.setTime(0);
      return { pngBase64: "YQ==", width: 1, height: 1 };
    });
    stream.handlers.onMessage({
      event: "ink",
      data: JSON.stringify({ type: "snapshot_request", request_id: "swept" }),
    });
    await vi.waitFor(() => expect(posted("/api/ink/snapshot-reply")).toHaveLength(1));
    expect(viewport.player.time).toBeCloseTo(u(3.5), 9);

    // Letting go builds the value exactly; that scene, no longer swept, shows the playhead again.
    store().endParamDrag(gesture);
    expect(posted("/api/ink/params").map((request) => bareWrite(request.body))).toEqual([
      { values: { wall: 3.5 }, units: { wall: "mm" }, settle: true },
    ]);
    emitState(stream, {
      ...ROUTINE,
      bundleRevision: 6,
      params: { wall: 3.5 },
    } as InkEngineStateSummary);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(3));
    engine.bundles[2]!.resolve(6);
    await vi.waitFor(() => expect(viewport.player.time).toBe(6));
    expect(store().paramValues).toEqual({ wall: 3.5 });
  });

  it("starts a sweep's first preview frame on the slider, before the exact scene arrives", async () => {
    using _engine = freshEngine();
    engine.jsonReply = (url) =>
      url === "/api/ink/joints"
        ? Promise.resolve({
            ok: true,
            status: 200,
            body: {
              ok: true,
              file: ROUTINE.fileAbs,
              bundleRevision: 4,
              joints: [],
              params: [WALL],
            },
          })
        : null;
    await using _screen = await render(stage(LIMESTONE));
    await waitForStage(1, 1);
    const stream = lastStream();
    const store = useInkViewerStore.getState;
    const viewport = engine.viewports[0]!;
    emitState(stream, { ...ROUTINE, showsFile: true } as InkEngineStateSummary);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(1));
    engine.bundles[0]!.resolve(4);
    await vi.waitFor(() => expect(canvasShown()).toBe(true));
    store().setOpen(true);
    await vi.waitFor(() => expect(store().params.map((param) => param.name)).toEqual(["wall"]));
    await vi.waitFor(() => expect(viewport.player.time).toBe(4));
    const gesture = store().beginParamDrag("wall")!;
    store().setParamValue("wall", 1.9);
    // The routine at 4 s, the slider at a quarter: a refining preview of the swept scene, still
    // building, draws first. The engine names the sweep it was drawn with.
    const sweep = { name: "wall", lo: 1.2, hi: 4, t: 4 };
    emitState(stream, {
      ...SWEPT,
      build: { state: "building" },
      refining: true,
      showsFile: false,
      shownSweep: sweep,
    } as InkEngineStateSummary);
    await vi.waitFor(() => expect(engine.bundles).toHaveLength(2));
    engine.bundles[1]!.resolve(5);
    await vi.waitFor(() => expect(viewport.bundleRevision).toBe(5));
    // Its very first frame is the slider's quarter, never the routine's 4 s.
    expect(vi.mocked(viewport.setTime).mock.calls.at(-1)?.[0]).toBeCloseTo(u(1.9), 9);
    expect(viewport.player.time).toBeCloseTo(u(1.9), 9);
    expect(u(1.9)).toBeCloseTo(0.25, 9);
    store().cancelParamDrag(gesture);
  });
});
