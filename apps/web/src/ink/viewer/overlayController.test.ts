import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { InkApiTarget } from "../inkApi";
import type { InkOverlaySummary } from "../inkOverlays.logic";
import type { SimOverlay, ViewportHandle } from "../vendor/ink-viewport.js";
import { useInkSectionCutStore } from "../inkSectionCut";
import { setShownExplosion } from "./explodeState";
import { pushActiveOverlays, syncPartOverrides } from "./overlayController";
import type { InkStageRefs } from "./types";
import { useInkViewerStore } from "./viewerStore";

// The fake `.inkv` body is the overlay's JSON; freezing it makes any mutation of a cached decode throw.
vi.mock(import("../vendor/ink-viewport.js"), async (original) => ({
  ...(await original()),
  parseInkvAsync: async (buffer: ArrayBuffer) =>
    deepFreeze(JSON.parse(new TextDecoder().decode(buffer)) as SimOverlay),
}));

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const summary = (id: string, title: string): InkOverlaySummary => ({
  id,
  title,
  visible: true,
  vectorCount: 0,
  polylineCount: id.startsWith("flow:") ? 1 : 0,
});
const THERMAL = summary("sim:heat:thermal", "Thermal");
const STRESS = summary("sim:load:stress", "Stress");
const FLOW = summary("flow:duct:velocity", "Velocity");

const PAYLOADS: Record<string, SimOverlay> = {
  [THERMAL.id]: { id: THERMAL.id, title: THERMAL.title },
  [STRESS.id]: { id: STRESS.id, title: STRESS.title },
  [FLOW.id]: {
    id: FLOW.id,
    title: FLOW.title,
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
      },
    ],
  },
};

function stage(target: InkApiTarget | null = null) {
  const viewport = {
    setSimOverlays: vi.fn(),
    clearSimOverlays: vi.fn(),
    setSlicePlane: vi.fn(),
    setPartOverrides: vi.fn(),
    clearPartOverrides: vi.fn(),
  };
  const refs = {
    viewportRef: { current: viewport as unknown as ViewportHandle },
    activeTargetRef: { current: target },
    loadedBundleKeyRef: { current: "inst-1:1" as string | null },
    pushedOverlayKeyRef: { current: null },
    flowVisualActiveRef: { current: false },
    decodedOverlaysRef: { current: new Map() },
    overlayPushGenerationRef: { current: 0 },
    visualOverridesRef: { current: null },
    jointOverridesRef: { current: new Map() },
    playbackReplyRef: { current: null },
    motionStopsRef: { current: null },
  } satisfies InkStageRefs;
  const lastPushed = () => (viewport.setSimOverlays.mock.lastCall?.[0] ?? []) as SimOverlay[];
  return { refs, viewport, lastPushed };
}

function serveOverlays() {
  const fetchMock = vi.fn(async (url: string) => {
    const id = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return new Response(JSON.stringify(PAYLOADS[id]));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Each overlay download waits until the test answers it, in any order. */
function holdOverlays() {
  const held: Array<{ readonly id: string; readonly answer: (ok: boolean) => void }> = [];
  const fetchMock = vi.fn(
    (url: string) =>
      new Promise<Response>((resolve) => {
        const id = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
        held.push({
          id,
          answer: (ok) =>
            resolve(
              ok ? new Response(JSON.stringify(PAYLOADS[id])) : new Response("", { status: 500 }),
            ),
        });
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, held };
}

function show(overlays: readonly InkOverlaySummary[], selection: string | null) {
  useInkViewerStore.setState({
    engineState: { overlays },
    overlaySelection: selection,
    flowPresentationByOverlay: {},
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  useInkViewerStore.setState({
    engineState: null,
    overlaySelection: null,
    flowPresentationByOverlay: {},
  });
});

describe("pushActiveOverlays decoded cache", () => {
  it("decodes each overlay once while switching Thermal and Stress back and forth", async () => {
    const fetchMock = serveOverlays();
    const { refs, viewport } = stage();

    show([THERMAL, STRESS], THERMAL.id);
    await pushActiveOverlays(refs);
    show([THERMAL, STRESS], STRESS.id);
    await pushActiveOverlays(refs);
    show([THERMAL, STRESS], THERMAL.id);
    await pushActiveOverlays(refs);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(viewport.setSimOverlays).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: THERMAL.id, visible: true }),
    ]);
  });

  it("toggles Streamlines and Slice from the cached decode without mutating it", async () => {
    const fetchMock = serveOverlays();
    const { refs, viewport, lastPushed } = stage();

    show([FLOW], FLOW.id);
    await pushActiveOverlays(refs);
    const streamlines = lastPushed();
    expect(streamlines[0]?.polylines?.[0]?.values).toHaveLength(2);

    useInkViewerStore.getState().setFlowPresentation(FLOW.id, "slice");
    await pushActiveOverlays(refs);
    expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(expect.objectContaining({}));
    expect(lastPushed()[0]?.polylines).toEqual([]);

    useInkViewerStore.getState().setFlowPresentation(FLOW.id, "streamlines");
    await pushActiveOverlays(refs);
    expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(null);
    expect(lastPushed()[0]?.polylines).toEqual(streamlines[0]?.polylines);

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("keeps an open section cut over a flow's own slice, which returns when the cut closes", async () => {
    serveOverlays();
    const { refs, viewport } = stage();
    const cut = useInkSectionCutStore.getState();
    using _cut = { [Symbol.dispose]: () => useInkSectionCutStore.getState().close() };
    cut.toggle();
    cut.place(
      [
        [0, 0, 0],
        [10, 20, 30],
      ],
      [0, -1, 0],
    );
    const userPlane = { origin: [0, 10, 0], normal: [0, 1, 0] };

    show([FLOW], FLOW.id);
    useInkViewerStore.getState().setFlowPresentation(FLOW.id, "slice");
    await pushActiveOverlays(refs);
    // A re-push (rebuild, reboot, presentation switch) must not take the plane from the user.
    expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(userPlane);

    useInkSectionCutStore.getState().close();
    refs.pushedOverlayKeyRef.current = null;
    await pushActiveOverlays(refs);
    expect(viewport.setSlicePlane).not.toHaveBeenLastCalledWith(userPlane);
    expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(expect.objectContaining({}));
  });

  it("evicts an overlay the engine dropped, and every decode from a previous project", async () => {
    const fetchMock = serveOverlays();
    const projectA: InkApiTarget = { environmentId: null, projectId: "proj-a" };
    const { refs } = stage(projectA);

    show([THERMAL, STRESS], THERMAL.id);
    await pushActiveOverlays(refs);
    show([STRESS], STRESS.id);
    await pushActiveOverlays(refs);
    expect(refs.decodedOverlaysRef.current.size).toBe(1);

    show([THERMAL, STRESS], THERMAL.id);
    await pushActiveOverlays(refs);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    refs.activeTargetRef.current = { environmentId: null, projectId: "proj-b" };
    refs.loadedBundleKeyRef.current = "inst-2:1";
    show([THERMAL], THERMAL.id);
    await pushActiveOverlays(refs);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringContaining("/p/proj-b/"),
      expect.anything(),
    );
    expect([...refs.decodedOverlaysRef.current.keys()]).toEqual([
      expect.stringMatching(/^\|proj-b\|/),
    ]);
  });

  it("refetches a removed overlay that comes back, shown or not when it went", async () => {
    const fetchMock = serveOverlays();
    const { refs } = stage();

    show([THERMAL], THERMAL.id);
    await pushActiveOverlays(refs);
    show([], null);
    await pushActiveOverlays(refs);
    show([THERMAL], THERMAL.id);
    await pushActiveOverlays(refs);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    show([THERMAL, STRESS], STRESS.id);
    await pushActiveOverlays(refs);
    show([THERMAL, STRESS], THERMAL.id);
    await pushActiveOverlays(refs);
    // Stress leaves the list while hidden; the shown overlays do not change.
    show([THERMAL], THERMAL.id);
    await pushActiveOverlays(refs);
    show([THERMAL, STRESS], STRESS.id);
    await pushActiveOverlays(refs);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("keeps a newer download when an older one for the same overlay fails", async () => {
    const { fetchMock, held } = holdOverlays();
    const { refs } = stage();

    show([THERMAL], THERMAL.id);
    const first = pushActiveOverlays(refs);
    show([], null);
    await pushActiveOverlays(refs);
    show([THERMAL], THERMAL.id);
    const second = pushActiveOverlays(refs);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    held[0]?.answer(false);
    await first;
    held[1]?.answer(true);
    await second;

    // The failed first download left the second one's decode cached.
    expect(refs.decodedOverlaysRef.current.size).toBe(1);
    await expect([...refs.decodedOverlaysRef.current.values()][0]).resolves.toMatchObject({
      id: THERMAL.id,
    });
  });

  it("uploads only the latest push when the selection goes Thermal, Stress, Thermal", async () => {
    const { held } = holdOverlays();
    const { refs, viewport } = stage();

    show([THERMAL, STRESS], THERMAL.id);
    const first = pushActiveOverlays(refs);
    show([THERMAL, STRESS], STRESS.id);
    const second = pushActiveOverlays(refs);
    show([THERMAL, STRESS], THERMAL.id);
    const third = pushActiveOverlays(refs);
    for (const download of held) download.answer(true);
    await Promise.all([first, second, third]);

    expect(viewport.setSimOverlays).toHaveBeenCalledOnce();
    expect(viewport.setSimOverlays).toHaveBeenCalledWith([
      expect.objectContaining({ id: THERMAL.id }),
    ]);
  });

  it("uploads nothing that was downloaded for the project the stage just left", async () => {
    const { held } = holdOverlays();
    const { refs, viewport } = stage({ environmentId: null, projectId: "proj-a" });

    show([THERMAL], THERMAL.id);
    const push = pushActiveOverlays(refs);
    refs.activeTargetRef.current = { environmentId: null, projectId: "proj-b" };
    held[0]?.answer(true);
    await push;

    expect(viewport.setSimOverlays).not.toHaveBeenCalled();
    expect(refs.pushedOverlayKeyRef.current).toBeNull();
  });
});

describe("turning overlays off", () => {
  const PATHS = ["root/housing", "root/cover"];
  /** An exploded two-part scene, as the Explode bar leaves it. */
  function explodedStage() {
    const scene = stage();
    Object.assign(scene.viewport, {
      bundleRevision: 1,
      player: { getInstancePaths: () => PATHS, matchParts: () => [] },
    });
    setShownExplosion(scene.refs.viewportRef.current!, {
      vectors: [
        [0, 0, 0],
        [0, 0, 10],
      ],
      factor: 1,
      revision: 1,
    });
    return scene;
  }
  const lastOverrides = (viewport: ReturnType<typeof stage>["viewport"]) =>
    viewport.setPartOverrides.mock.lastCall?.[0] as Map<string | number, unknown> | undefined;

  afterEach(() => useInkSectionCutStore.getState().close());

  it("clears a stress overlay without touching the cut plane or the parts", async () => {
    serveOverlays();
    const { refs, viewport } = stage();
    show([STRESS], STRESS.id);
    await pushActiveOverlays(refs);
    expect(viewport.setSimOverlays).toHaveBeenCalledOnce();

    show([STRESS], null);
    await pushActiveOverlays(refs);
    expect(viewport.clearSimOverlays).toHaveBeenCalledOnce();
    expect(viewport.setSlicePlane).not.toHaveBeenCalled();
    expect(viewport.setPartOverrides).not.toHaveBeenCalled();
    expect(viewport.clearPartOverrides).not.toHaveBeenCalled();
  });

  it("drops a flow's see-through housing but keeps the explosion and an open section cut", async () => {
    serveOverlays();
    const { refs, viewport } = explodedStage();
    const cut = useInkSectionCutStore.getState();
    cut.toggle();
    cut.place(
      [
        [0, 0, 0],
        [10, 20, 30],
      ],
      [0, -1, 0],
    );
    const userPlane = { origin: [0, 10, 0], normal: [0, 1, 0] };
    try {
      show([FLOW], FLOW.id);
      await pushActiveOverlays(refs);
      // Streamlines see through the housing, the cut stays the user's, and the cover stays out.
      expect(lastOverrides(viewport)?.get("*")).toEqual({ ghost: true });
      expect(lastOverrides(viewport)?.get(1)).toMatchObject({ ghost: true, offset: [0, 0, 10] });
      expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(userPlane);

      show([FLOW], null);
      await pushActiveOverlays(refs);
      expect(viewport.clearSimOverlays).toHaveBeenCalled();
      const overrides = lastOverrides(viewport);
      expect(overrides?.has("*")).toBe(false);
      expect(overrides?.get(1)).toEqual({ offset: [0, 0, 10] });
      expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(userPlane);
    } finally {
      setShownExplosion(refs.viewportRef.current!, null);
    }
  });

  it("puts the plain model back when a flow's own cut gives way to a stress overlay, then None", async () => {
    serveOverlays();
    const { refs, viewport } = stage();
    show([FLOW, STRESS], FLOW.id);
    useInkViewerStore.getState().setFlowPresentation(FLOW.id, "slice");
    await pushActiveOverlays(refs);
    expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(expect.objectContaining({}));

    useInkViewerStore.setState({ overlaySelection: STRESS.id });
    await pushActiveOverlays(refs);
    expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(null);
    expect(viewport.setSimOverlays).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: STRESS.id }),
    ]);
    expect(refs.flowVisualActiveRef.current).toBe(false);

    useInkViewerStore.setState({ overlaySelection: null });
    await pushActiveOverlays(refs);
    expect(viewport.clearSimOverlays).toHaveBeenCalledOnce();
    expect(viewport.setSlicePlane).toHaveBeenLastCalledWith(null);
    expect(viewport.setPartOverrides).not.toHaveBeenCalled();
  });
});

describe("syncPartOverrides with an explosion", () => {
  it("keeps a joint posed by its sub-assembly's path and a hidden part while moving them out", () => {
    const { refs, viewport } = stage();
    const paths = ["root/frame", "root/arm/upper", "root/arm/lower"];
    const pose = [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0];
    Object.assign(viewport, {
      bundleRevision: 1,
      player: {
        getInstancePaths: () => paths,
        // The viewport matches text keys loosely: a sub-assembly's path names its bodies.
        matchParts: (query: string) =>
          paths.flatMap((path, i) => (path === query || path.startsWith(`${query}/`) ? [i] : [])),
      },
    });
    refs.jointOverridesRef.current = new Map([["root/arm", { transform: pose }]]);
    const initial = useInkViewerStore.getState();
    useInkViewerStore.setState({ hidden: [2] });
    setShownExplosion(refs.viewportRef.current!, {
      vectors: [
        [0, 0, -10],
        [0, 0, 10],
        [0, 0, 20],
      ],
      factor: 0.5,
      revision: 1,
    });
    try {
      syncPartOverrides(refs);
      const map = viewport.setPartOverrides.mock.lastCall?.[0] as Map<string | number, unknown>;
      expect(map.get(0)).toEqual({ offset: [0, 0, -5] });
      expect(map.get(1)).toEqual({ transform: pose, offset: [0, 0, 5] });
      expect(map.get(2)).toEqual({ transform: pose, hidden: true, offset: [0, 0, 10] });
    } finally {
      setShownExplosion(refs.viewportRef.current!, null);
      useInkViewerStore.setState(initial);
    }
  });
});
