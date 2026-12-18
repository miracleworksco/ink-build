import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { useInkMarkupStore } from "../InkMarkupOverlay";
import type { LoadedViewportScene } from "../inkProjectsHome.logic";
import type { SlicePlane, ViewportHandle } from "../vendor/ink-viewport.js";
import type { InkEngineStateSummary, InkSseEventPayload } from "./types";
import { useInkViewerStore } from "./viewerStore";
import { createBundleLoader } from "./viewportBundles";
import { createSnapshotResponder } from "./viewportSnapshot";

const TEST_PROJECT = "/tmp/ink-snapshot-test";
const TEST_FILE = `${TEST_PROJECT}/arm.ink`;

const TEST_COPY = {
  viewportUnmounted: "Viewport unmounted",
  snapshotUploadFailed: "Snapshot upload failed",
};

function makeViewport(
  overrides: Partial<Pick<ViewportHandle, "load" | "captureSnapshot">> = {},
): ViewportHandle {
  let rev = 0;
  return {
    get bundleRevision() {
      return rev;
    },
    load: vi.fn(async (_buf: ArrayBuffer, opts?: { revision?: number }) => {
      if (typeof opts?.revision === "number") rev = opts.revision;
    }),
    captureSnapshot: vi.fn(async () => ({
      pngBase64: "ZGVmYXVsdA==",
      width: 640,
      height: 480,
    })),
    selectPart: vi.fn(() => []),
    selectInstance: vi.fn(),
    setTime: vi.fn(),
    ...overrides,
  } as unknown as ViewportHandle;
}

function setEngineState(bundleRevision: number) {
  const state: InkEngineStateSummary = {
    instanceId: "inst-1",
    project: TEST_PROJECT,
    file: "arm.ink",
    fileAbs: TEST_FILE,
    bundleRevision,
  };
  useInkViewerStore.getState().setEngineState(state);
}

function scene(bundleRevision: number, file = "arm.ink"): InkEngineStateSummary {
  return {
    instanceId: "inst-1",
    project: TEST_PROJECT,
    fileAbs: `${TEST_PROJECT}/${file}`,
    bundleRevision,
  };
}

function bundleResponse(revision: number) {
  return new Response("INKB", { headers: { "x-ink-bundle-revision": String(revision) } });
}

function testLoader(
  viewport: ViewportHandle,
  setLoadedScene: (scene: LoadedViewportScene) => void,
  setLoadingBundle: (loading: boolean) => void = vi.fn(),
) {
  return createBundleLoader({
    refs: {
      viewportRef: { current: viewport },
      activeTargetRef: { current: null },
      loadedBundleKeyRef: { current: null },
    },
    projectRoot: TEST_PROJECT,
    isDisposed: () => false,
    setLoadingBundle,
    setLoadedScene,
    bumpSceneRevision: vi.fn(),
    onLoadFailed: vi.fn(),
    onSceneShown: vi.fn(),
  });
}

function isolatedScene(viewport = makeViewport(), target = () => bundleResponse(1)) {
  const refs = {
    viewportRef: { current: viewport },
    activeTargetRef: { current: { projectId: "fixture" } },
    loadedBundleKeyRef: { current: "inst-1:1" as string | null },
  };
  const bundles = createBundleLoader({
    refs,
    projectRoot: TEST_PROJECT,
    isDisposed: () => false,
    setLoadingBundle: vi.fn(),
    setLoadedScene: vi.fn(),
    bumpSceneRevision: vi.fn(),
    onLoadFailed: vi.fn(),
    onSceneShown: vi.fn(),
  });
  const respond = createSnapshotResponder({
    canvas: { width: 640, height: 480 },
    refs,
    projectRoot: TEST_PROJECT,
    copyRef: { current: TEST_COPY },
    bundles,
  });
  const reply = Promise.withResolvers<unknown>();
  const editDownloaded = Promise.withResolvers<void>();
  const targetDownloaded = Promise.withResolvers<void>();
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).endsWith("/snapshot-reply")) {
      reply.resolve(JSON.parse(String(init?.body)));
      return new Response("{}");
    }
    const alternate = String(url).endsWith("/snapshot-bundle/a1");
    const response = alternate ? target() : bundleResponse(2);
    const read = response.arrayBuffer.bind(response);
    response.arrayBuffer = async () => {
      const bytes = await read();
      queueMicrotask(() => (alternate ? targetDownloaded : editDownloaded).resolve());
      return bytes;
    };
    return response;
  });
  const capture = (options: Pick<InkSseEventPayload, "slice" | "only" | "hide"> = {}) => {
    respond({
      type: "snapshot_request",
      request_id: "a1",
      bundle_url: "/snapshot-bundle/a1",
      ...options,
    });
    return reply.promise;
  };
  return { viewport, fetch, capture, refs, bundles, editDownloaded, targetDownloaded };
}

describe("viewportBundles and viewportSnapshot", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useInkViewerStore.getState().clearScene();
    useInkMarkupStore.getState().reset();
  });

  it("keeps a clear behind a selection that is still reaching the engine", async () => {
    const loader = testLoader(makeViewport(), vi.fn());
    const expire = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(expire.signal);
    const slow = Promise.withResolvers<Response>();
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(async (_url, init) => {
        init?.signal?.addEventListener("abort", () => slow.reject(new Error("timed out")));
        return slow.promise;
      })
      .mockResolvedValueOnce(Response.json({}));
    loader.postSelection("arm");
    loader.postSelection(null);
    // A browser timeout leaves the server proxy working on the original request.
    vi.useFakeTimers();
    try {
      expire.abort();
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
    expect(fetch).toHaveBeenCalledOnce();
    slow.resolve(Response.json({}));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toMatchObject({ part: null });
  });

  it("fits the whole live canvas inside snapshot bounds, including after a resize", async () => {
    const viewport = makeViewport();
    const canvas = { width: 1460, height: 900 };
    const replies = Promise.withResolvers<void>();
    const sizes = [
      { width: 340, height: 340 },
      { width: 340, height: 340 },
      { width: 120, height: 340 },
      { width: 340 },
      { height: 340 },
      { width: 2000, height: 2000 },
      {},
    ];
    let sent = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      if (++sent === 1) Object.assign(canvas, { width: 900, height: 1440 });
      if (sent === sizes.length) replies.resolve();
      return new Response("{}");
    });
    const respond = createSnapshotResponder({
      canvas,
      refs: {
        viewportRef: { current: viewport },
        activeTargetRef: { current: null },
        loadedBundleKeyRef: { current: null },
      },
      projectRoot: TEST_PROJECT,
      copyRef: { current: TEST_COPY },
      bundles: { load: vi.fn() },
    });
    sizes.forEach((size, index) =>
      respond({ type: "snapshot_request", request_id: String(index), ...size }),
    );
    await replies.promise;
    expect(vi.mocked(viewport.captureSnapshot).mock.calls).toEqual([
      [{ width: 340 }],
      [{ height: 340 }],
      [{ width: 120 }],
      [{ width: 340 }],
      [{ height: 340 }],
      [{}],
      [{}],
    ]);
  });

  it("renders only the requested parts and section in an isolated target", async () => {
    const { capture, fetch, viewport } = isolatedScene();
    const section = { origin: [1, 2, 3], normal: [0, 0, 1] } satisfies SlicePlane;
    await capture({ only: ["left"], hide: ["left/pin"], slice: section });
    expect(vi.mocked(viewport.captureSnapshot).mock.calls).toEqual([
      [
        {
          only: ["left"],
          hide: ["left/pin"],
          slice: section,
          bundle: new TextEncoder().encode("INKB").buffer,
        },
      ],
    ]);
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      "/api/ink/p/fixture/snapshot-bundle/a1",
      "/api/ink/p/fixture/snapshot-reply",
    ]);
  });

  it("reports an oversized image with a usable retry instead of sending it again", async () => {
    const { capture, fetch } = isolatedScene();
    fetch
      .mockResolvedValueOnce(bundleResponse(1))
      .mockResolvedValueOnce(new Response(null, { status: 413 }));
    expect(await capture()).toEqual({
      requestId: "a1",
      error: "Snapshot too large. Retry with a smaller width or height.",
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("reports an unavailable isolated target instead of returning the open model", async () => {
    const { capture, viewport } = isolatedScene(
      makeViewport(),
      () => new Response(null, { status: 404 }),
    );
    expect(await capture()).toEqual({
      requestId: "a1",
      error: expect.stringContaining("404"),
    });
    expect(viewport.captureSnapshot).not.toHaveBeenCalled();
  });

  it("keeps the requesting engine identity through an asynchronous target download", async () => {
    setEngineState(1);
    const { capture, viewport } = isolatedScene(makeViewport(), () => {
      useInkViewerStore.getState().setEngineState({ ...scene(1), instanceId: "new" });
      return bundleResponse(1);
    });
    expect(await capture()).toEqual({
      requestId: "a1",
      error: "Viewport engine instance changed before snapshot",
    });
    expect(viewport.captureSnapshot).not.toHaveBeenCalled();
  });

  it("refuses a temporary target when there is no open scene to restore", async () => {
    const { capture, viewport, refs } = isolatedScene();
    refs.loadedBundleKeyRef.current = null;
    expect(await capture()).toMatchObject({ error: "No open scene to restore after snapshot" });
    expect(viewport.captureSnapshot).not.toHaveBeenCalled();
  });

  it("finishes a rejected delta's full retry before a queued capture", async () => {
    setEngineState(2);
    const { viewport, refs, bundles, fetch, capture, targetDownloaded } = isolatedScene();
    refs.loadedBundleKeyRef.current = null;
    fetch
      .mockResolvedValueOnce(bundleResponse(1))
      .mockResolvedValueOnce(new Response("INKD", { headers: { "x-ink-bundle-revision": "2" } }));
    await bundles.loadEngineScene(scene(1));
    const uploading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.mocked(viewport.load).mockImplementationOnce(async () => {
      uploading.resolve();
      await release.promise;
      throw new Error("wrong base");
    });
    const edit = bundles.loadEngineScene(scene(2));
    await uploading.promise;
    const image = capture();
    await targetDownloaded.promise;
    release.resolve();
    await edit;
    expect(viewport.load).toHaveBeenCalledTimes(3);
    expect(refs.loadedBundleKeyRef.current).toBe("inst-1:2");
    expect(await image).toMatchObject({ pngBase64: "ZGVmYXVsdA==" });
  });

  it.each(["edit", "snapshot"])(
    "finishes the %s before the other operation changes geometry",
    async (first) => {
      setEngineState(2);
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const order: string[] = [];
      const record = async (operation: string) => {
        if (operation === first) {
          started.resolve();
          await finish.promise;
        }
        order.push(operation);
      };
      const { capture, bundles, editDownloaded, targetDownloaded, refs } = isolatedScene(
        makeViewport({
          load: () => record("edit"),
          captureSnapshot: async () => {
            await record("snapshot");
            return { pngBase64: "YQ==", width: 1, height: 1 };
          },
        }),
      );
      const edit = () => bundles.loadEngineScene(scene(2));
      const editFirst = first === "edit";
      const pending = editFirst ? edit() : capture();
      await started.promise;
      const next = editFirst ? capture() : edit();
      await (editFirst ? targetDownloaded : editDownloaded).promise;
      finish.resolve();
      const results = await Promise.all([pending, next]);
      expect(results[editFirst ? 1 : 0]).toMatchObject({ requestId: "a1", pngBase64: "YQ==" });
      expect(order).toEqual(editFirst ? ["edit", "snapshot"] : ["snapshot", "edit"]);
      expect(refs.loadedBundleKeyRef.current).toBe("inst-1:2");
    },
  );

  it("refits after a superseded upload changed the player, even when returning to the original file", async () => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const downloaded = Promise.withResolvers<void>();
    const order: string[] = [];
    const viewport = makeViewport();
    const apply = viewport.load;
    viewport.load = vi.fn<ViewportHandle["load"]>(async (source, options) => {
      order.push(`start ${options?.revision}`);
      await apply(source, options);
      if (options?.revision === 2) {
        started.resolve();
        await finish.promise;
      }
      order.push(`end ${options?.revision}`);
    });
    const shown = vi.fn();
    const loader = testLoader(viewport, shown);
    let revision = 0;
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      const response = bundleResponse(++revision);
      if (revision === 3) {
        const read = response.arrayBuffer.bind(response);
        response.arrayBuffer = async () => {
          const bytes = await read();
          queueMicrotask(() => downloaded.resolve());
          return bytes;
        };
      }
      return response;
    });
    await loader.loadEngineScene(scene(1));
    const small = loader.loadEngineScene(scene(2, "small.ink"));
    await started.promise;
    const back = loader.loadEngineScene(scene(3));
    await downloaded.promise;
    finish.resolve();
    await Promise.all([small, back]);
    expect(vi.mocked(viewport.load).mock.calls[2]?.[1]).toEqual({
      revision: 3,
      preserveCamera: false,
    });
    expect(String(fetch.mock.calls[2]?.[0])).not.toContain("?base=");
    expect(order).toEqual(["start 1", "end 1", "start 2", "end 2", "start 3", "end 3"]);
    expect(shown.mock.calls.map(([s]) => s.bundleKey)).toEqual(["inst-1:1", "inst-1:3"]);
    await loader.loadEngineScene(scene(4));
    expect(vi.mocked(viewport.load).mock.calls[3]?.[1]).toEqual({
      revision: 4,
      preserveCamera: true,
    });
    expect(String(fetch.mock.calls[3]?.[0])).toContain("?base=3");
  });

  it("does not give an ahead-of-stream bundle the requested file's framing or identity", async () => {
    const viewport = makeViewport();
    const shown = vi.fn();
    const loading = vi.fn();
    const loader = testLoader(viewport, shown, loading);
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(bundleResponse(1))
      .mockResolvedValueOnce(bundleResponse(3))
      .mockResolvedValueOnce(bundleResponse(3))
      .mockResolvedValueOnce(bundleResponse(4));
    await loader.loadEngineScene(scene(1));
    await loader.loadEngineScene(scene(2));
    expect(loading).toHaveBeenLastCalledWith(false);
    expect(viewport.load).toHaveBeenCalledOnce();
    expect(shown).toHaveBeenCalledOnce();
    await loader.loadEngineScene(scene(3, "small.ink"));
    expect(shown).toHaveBeenLastCalledWith({
      bundleKey: "inst-1:3",
      file: TEST_PROJECT + "/small.ink",
      project: TEST_PROJECT,
    });
    expect(vi.mocked(viewport.load).mock.calls[1]?.[1]).toEqual({
      revision: 3,
      preserveCamera: false,
    });
    await loader.loadEngineScene(scene(4, "small.ink"));
    expect(vi.mocked(viewport.load).mock.calls[2]?.[1]).toEqual({
      revision: 4,
      preserveCamera: true,
    });
  });

  it("learns the file when its state event joins a snapshot upload before the next edit", async () => {
    const viewport = makeViewport();
    const loader = testLoader(viewport, vi.fn());
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(bundleResponse(3))
      .mockResolvedValueOnce(bundleResponse(4));
    const snapshot = loader.load("inst-1:3", null, TEST_PROJECT);
    await Promise.all([snapshot, loader.loadEngineScene(scene(3))]);
    await loader.loadEngineScene(scene(4));
    expect(viewport.load).toHaveBeenCalledTimes(2);
    expect(vi.mocked(viewport.load).mock.calls[1]?.[1]).toEqual({
      revision: 4,
      preserveCamera: true,
    });
  });

  it("joins a known newer build for a snapshot with an older minimum revision", async () => {
    setEngineState(3);
    const load = vi.fn(async () => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    const respond = createSnapshotResponder({
      canvas: { width: 640, height: 480 },
      refs: {
        viewportRef: { current: makeViewport() },
        activeTargetRef: { current: null },
        loadedBundleKeyRef: { current: "inst-1:1" },
      },
      projectRoot: TEST_PROJECT,
      copyRef: { current: TEST_COPY },
      bundles: { load },
    });
    respond({ type: "snapshot_request", request_id: "req-during-edit", min_bundle_revision: 2 });
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith("inst-1:3", TEST_FILE, TEST_PROJECT));
  });

  it("rejects an older bundle revision for snapshots and still loads the real revision next", async () => {
    setEngineState(6);
    const viewport = makeViewport();
    const refs = {
      viewportRef: { current: viewport as ViewportHandle | null },
      activeTargetRef: { current: { environmentId: null, projectRoot: TEST_PROJECT } },
      loadedBundleKeyRef: { current: null as string | null },
    };

    let bundleRevisionToServe = 6;
    const bundleRequests: string[] = [];
    const snapshotReplies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/ink/bundle")) {
        bundleRequests.push(url);
        return new Response(new Uint8Array([0x49, 0x4e, 0x4b, 0x42]), {
          status: 200,
          headers: { "x-ink-bundle-revision": String(bundleRevisionToServe) },
        });
      }
      if (url.includes("/api/ink/snapshot-reply")) {
        snapshotReplies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const bundles = createBundleLoader({
      refs,
      projectRoot: TEST_PROJECT,
      isDisposed: () => false,
      setLoadingBundle: vi.fn(),
      setLoadedScene: vi.fn(),
      bumpSceneRevision: vi.fn(),
      onLoadFailed: vi.fn(),
      onSceneShown: vi.fn(),
    });
    const respond = createSnapshotResponder({
      canvas: { width: 640, height: 480 },
      refs,
      projectRoot: TEST_PROJECT,
      copyRef: { current: TEST_COPY },
      bundles,
    });

    respond({
      type: "snapshot_request",
      request_id: "req-stale",
      min_bundle_revision: 7,
    });
    await vi.waitFor(() => {
      expect(snapshotReplies).toHaveLength(1);
    });

    expect(snapshotReplies[0]).toEqual({
      requestId: "req-stale",
      error: "Viewport did not load build revision 7 before snapshot",
    });
    expect(viewport.captureSnapshot).not.toHaveBeenCalled();
    expect(refs.loadedBundleKeyRef.current).toBe("inst-1:6");

    // Once revision 7 is actually ready, the loader must not skip it.
    bundleRevisionToServe = 7;
    setEngineState(7);
    await bundles.load("inst-1:7", TEST_FILE, TEST_PROJECT);
    expect(refs.loadedBundleKeyRef.current).toBe("inst-1:7");
    expect(bundleRequests).toHaveLength(2);
  });

  it("accepts a newer build revision when it satisfies min_bundle_revision", async () => {
    setEngineState(7);
    const viewport = makeViewport();
    const refs = {
      viewportRef: { current: viewport as ViewportHandle | null },
      activeTargetRef: { current: { environmentId: null, projectRoot: TEST_PROJECT } },
      loadedBundleKeyRef: { current: null as string | null },
    };
    const snapshotReplies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/ink/bundle")) {
        return new Response(new Uint8Array([0x49, 0x4e, 0x4b, 0x42]), {
          status: 200,
          headers: { "x-ink-bundle-revision": "8" },
        });
      }
      if (url.includes("/api/ink/snapshot-reply")) {
        snapshotReplies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const bundles = createBundleLoader({
      refs,
      projectRoot: TEST_PROJECT,
      isDisposed: () => false,
      setLoadingBundle: vi.fn(),
      setLoadedScene: vi.fn(),
      bumpSceneRevision: vi.fn(),
      onLoadFailed: vi.fn(),
      onSceneShown: vi.fn(),
    });
    const respond = createSnapshotResponder({
      canvas: { width: 640, height: 480 },
      refs,
      projectRoot: TEST_PROJECT,
      copyRef: { current: TEST_COPY },
      bundles,
    });

    respond({
      type: "snapshot_request",
      request_id: "req-newer",
      min_bundle_revision: 7,
    });
    await vi.waitFor(() => {
      expect(snapshotReplies).toHaveLength(1);
    });

    expect(refs.loadedBundleKeyRef.current).toBe("inst-1:8");
    expect(snapshotReplies[0]).toMatchObject({
      requestId: "req-newer",
      pngBase64: "ZGVmYXVsdA==",
    });
  });

  it("uses the replacement viewport after a reboot during load and discards captures from a replaced handle", async () => {
    setEngineState(2);
    let finishCapture!: () => void;
    const captureGate = new Promise<void>((resolve) => {
      finishCapture = resolve;
    });
    const oldViewport = makeViewport({
      captureSnapshot: vi.fn(async () => ({ pngBase64: "b2xk", width: 100, height: 100 })),
    });
    const replacementViewport = makeViewport({
      captureSnapshot: vi.fn(async () => {
        await captureGate;
        return { pngBase64: "bmV3", width: 200, height: 200 };
      }),
    });
    const refs = {
      viewportRef: { current: oldViewport as ViewportHandle | null },
      activeTargetRef: { current: { environmentId: null, projectRoot: TEST_PROJECT } },
      loadedBundleKeyRef: { current: null as string | null },
    };
    const snapshotReplies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/ink/snapshot-reply")) {
        snapshotReplies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const respond = createSnapshotResponder({
      canvas: { width: 640, height: 480 },
      refs,
      projectRoot: TEST_PROJECT,
      copyRef: { current: TEST_COPY },
      bundles: {
        load: async () => {
          // Simulate a GPU reboot swapping the viewport while awaiting the bundle load.
          refs.viewportRef.current = replacementViewport;
          refs.loadedBundleKeyRef.current = "inst-1:2";
        },
      },
    });

    respond({
      type: "snapshot_request",
      request_id: "req-reboot",
      min_bundle_revision: 2,
    });
    await vi.waitFor(() => {
      expect(replacementViewport.captureSnapshot).toHaveBeenCalledTimes(1);
    });
    expect(oldViewport.captureSnapshot).not.toHaveBeenCalled();

    // Simulate a second reboot while captureSnapshot is in flight: stale PNG must be discarded.
    refs.viewportRef.current = makeViewport();
    finishCapture();
    await vi.waitFor(() => {
      expect(snapshotReplies).toHaveLength(1);
    });
    expect(snapshotReplies[0]).toEqual({
      requestId: "req-reboot",
      error: TEST_COPY.viewportUnmounted,
    });
  });

  it("does not publish a bundle key onto a replacement viewport after a reboot mid-load", async () => {
    setEngineState(8);
    const replacementViewport = makeViewport();
    const refs = {
      viewportRef: { current: null as ViewportHandle | null },
      activeTargetRef: { current: { environmentId: null, projectRoot: TEST_PROJECT } },
      loadedBundleKeyRef: { current: null as string | null },
    };
    const oldViewport = makeViewport({
      load: vi.fn(async () => {
        // Queue a swap between completion of the upload and publication of the bundle key.
        queueMicrotask(() => {
          queueMicrotask(() => {
            refs.viewportRef.current = replacementViewport;
          });
        });
      }),
    });
    refs.viewportRef.current = oldViewport;

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Uint8Array([0x49, 0x4e, 0x4b, 0x42]), {
        status: 200,
        headers: { "x-ink-bundle-revision": "8" },
      }),
    );

    const bundles = createBundleLoader({
      refs,
      projectRoot: TEST_PROJECT,
      isDisposed: () => false,
      setLoadingBundle: vi.fn(),
      setLoadedScene: vi.fn(),
      bumpSceneRevision: vi.fn(),
      onLoadFailed: vi.fn(),
      onSceneShown: vi.fn(),
    });

    await bundles.load("inst-1:8", TEST_FILE, TEST_PROJECT);
    expect(refs.loadedBundleKeyRef.current).toBeNull();
  });

  it("rejects snapshots for a previous engine instance, including before SSE arrives or without a min revision", async () => {
    // 1. Engine restarted into "new" and serves /bundle before SSE updates engineState (still "old").
    useInkViewerStore.getState().setEngineState({
      instanceId: "old",
      project: TEST_PROJECT,
      file: "arm.ink",
      fileAbs: TEST_FILE,
      bundleRevision: 6,
    });
    const viewport = makeViewport();
    const refs = {
      viewportRef: { current: viewport as ViewportHandle | null },
      activeTargetRef: { current: { environmentId: null, projectRoot: TEST_PROJECT } },
      loadedBundleKeyRef: { current: null as string | null },
    };
    const snapshotReplies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/ink/bundle")) {
        return new Response(new Uint8Array([0x49, 0x4e, 0x4b, 0x42]), {
          status: 200,
          headers: {
            "x-ink-bundle-revision": "8",
            "x-ink-engine-instance": "new",
          },
        });
      }
      if (url.includes("/api/ink/snapshot-reply")) {
        snapshotReplies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const bundles = createBundleLoader({
      refs,
      projectRoot: TEST_PROJECT,
      isDisposed: () => false,
      setLoadingBundle: vi.fn(),
      setLoadedScene: vi.fn(),
      bumpSceneRevision: vi.fn(),
      onLoadFailed: vi.fn(),
      onSceneShown: vi.fn(),
    });
    const respond = createSnapshotResponder({
      canvas: { width: 640, height: 480 },
      refs,
      projectRoot: TEST_PROJECT,
      copyRef: { current: TEST_COPY },
      bundles,
    });

    respond({
      type: "snapshot_request",
      request_id: "req-before-sse",
      min_bundle_revision: 7,
    });
    await vi.waitFor(() => {
      expect(snapshotReplies).toHaveLength(1);
    });
    expect(snapshotReplies[0]).toEqual({
      requestId: "req-before-sse",
      error: "Viewport did not load build revision 7 before snapshot",
    });
    expect(refs.loadedBundleKeyRef.current).toBe("new:8");
    expect(viewport.captureSnapshot).not.toHaveBeenCalled();

    // 2. The loaded bundle is from a new instance before the store gets its SSE update.
    respond({
      type: "snapshot_request",
      request_id: "req-no-min-rev",
    });
    respond({
      type: "snapshot_request",
      request_id: "req-zero-min-rev",
      min_bundle_revision: 0,
    });
    await vi.waitFor(() => {
      expect(snapshotReplies).toHaveLength(3);
    });
    expect(snapshotReplies[1]).toEqual({
      requestId: "req-no-min-rev",
      error: "Viewport engine instance changed before snapshot",
    });
    expect(snapshotReplies[2]).toEqual({
      requestId: "req-zero-min-rev",
      error: "Viewport engine instance changed before snapshot",
    });
    expect(viewport.captureSnapshot).not.toHaveBeenCalled();
  });

  it("remaps selection by path across live reloads, clears removed/model-switch selections, syncs overrides before revision bump, and skips redundant setTime", async () => {
    let rev = 0;
    let instancePaths = ["root/base", "root/arm", "root/cap"];
    let selectedIndices: number[] = [];
    let playerTime = 0;
    const callOrder: string[] = [];
    const viewport = {
      player: {
        get time() {
          return playerTime;
        },
        getInstancePaths: () => instancePaths,
        getSelectedInstances: () => selectedIndices,
      },
      get bundleRevision() {
        return rev;
      },
      load: vi.fn(async (_buf: ArrayBuffer, opts?: { revision?: number }) => {
        if (typeof opts?.revision === "number") rev = opts.revision;
      }),
      selectPart: vi.fn((query: string | null) => {
        if (!query) {
          selectedIndices = [];
          return [];
        }
        selectedIndices = instancePaths.flatMap((p, i) =>
          p === query || p.startsWith(`${query}/`) ? [i] : [],
        );
        return selectedIndices;
      }),
      selectInstance: vi.fn((idx: number | null) => {
        selectedIndices = idx === null ? [] : [idx];
      }),
      selectInstances: vi.fn((indices: readonly number[]) => {
        selectedIndices = [...indices];
      }),
      setTime: vi.fn((t: number) => {
        playerTime = t;
      }),
      setPartOverrides: vi.fn(() => {
        callOrder.push("setPartOverrides");
      }),
      clearPartOverrides: vi.fn(),
    } as unknown as ViewportHandle;

    let servedRev = 1;
    const selectPosts: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/ink/select")) {
        selectPosts.push(init?.body ? JSON.parse(String(init.body)) : null);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(new Uint8Array([73, 78, 75, 66, 3, 0, 0, 0]), {
        status: 200,
        headers: {
          "x-ink-bundle-revision": String(servedRev),
          "x-ink-engine-instance": "inst-1",
        },
      });
    });

    const refs = {
      viewportRef: { current: viewport },
      activeTargetRef: { current: null },
      loadedBundleKeyRef: { current: null as string | null },
      visualOverridesRef: { current: null },
      jointOverridesRef: {
        current: new Map([["root/arm", { offset: [1, 2, 3] as [number, number, number] }]]),
      },
    };
    const loader = createBundleLoader({
      refs,
      projectRoot: TEST_PROJECT,
      isDisposed: () => false,
      setLoadingBundle: vi.fn(),
      setLoadedScene: vi.fn(),
      bumpSceneRevision: () => {
        callOrder.push("bumpSceneRevision");
      },
      onSceneShown: vi.fn(),
      onLoadFailed: vi.fn(),
    });

    // Initial load (rev 1)
    useInkViewerStore.getState().setEngineState({
      instanceId: "inst-1",
      project: TEST_PROJECT,
      file: "arm.ink",
      fileAbs: TEST_FILE,
      bundleRevision: 1,
      t: 0,
    });
    await loader.load("inst-1:1", TEST_FILE, TEST_PROJECT);
    useInkViewerStore.getState().setSelectedPart({ part: "root/arm", instance: 1 });
    selectedIndices = [1];

    // Live edit (rev 2): agent inserts "root/shim" before "root/arm" (arm shifts 1 -> 2),
    // viewport already kept arm selected at index 2 via selectPaths, and t stays 0.
    servedRev = 2;
    instancePaths = ["root/shim", "root/base", "root/arm", "root/cap"];
    selectedIndices = [2];
    callOrder.length = 0;
    vi.mocked(viewport.selectInstance).mockClear();
    vi.mocked(viewport.setTime).mockClear();
    await loader.load("inst-1:2", TEST_FILE, TEST_PROJECT);

    expect(useInkViewerStore.getState().selectedPart).toEqual({ part: "root/arm", instance: 2 });
    expect(viewport.selectInstance).not.toHaveBeenCalled(); // already selected at index 2 -> no redundant recomposite
    expect(viewport.setTime).not.toHaveBeenCalled(); // t unchanged (0 === 0) -> no moving-res flash
    expect(callOrder).toEqual(["setPartOverrides", "bumpSceneRevision"]);
    expect(selectPosts).toEqual([]); // index-only remap needs no /api/ink/select POST

    // Live edit (rev 3): playhead moved to 2.5 mid-reload and agent deleted "root/arm".
    servedRev = 3;
    instancePaths = ["root/shim", "root/base", "root/cap"];
    selectedIndices = [];
    useInkViewerStore.getState().setMotionScene("inst-1", [0, 10], 2.5);
    await loader.load("inst-1:3", TEST_FILE, TEST_PROJECT);

    expect(useInkViewerStore.getState().selectedPart).toBeNull();
    expect(viewport.setTime).toHaveBeenCalledWith(2.5);
    expect(selectPosts).toEqual([{ part: null, instance: null, point: null }]);

    // Subsystem/query selection (instance: null) keeps matching both exact path AND children across edits,
    // and clears both store and engine selection when its final match is removed.
    servedRev = 4;
    instancePaths = ["root/arm", "root/arm/bolt", "root/cap"];
    useInkViewerStore.getState().setSelectedPart({ part: "root/arm", instance: null });
    await loader.load("inst-1:4", TEST_FILE, TEST_PROJECT);
    expect(useInkViewerStore.getState().selectedPart).toEqual({
      part: "root/arm",
      instance: null,
    });
    expect(selectedIndices).toEqual([0, 1]);

    servedRev = 5;
    instancePaths = ["root/cap"];
    selectPosts.length = 0;
    await loader.load("inst-1:5", TEST_FILE, TEST_PROJECT);
    expect(useInkViewerStore.getState().selectedPart).toBeNull();
    expect(selectedIndices).toEqual([]);
    expect(selectPosts).toEqual([{ part: null, instance: null, point: null }]);

    // An exact pick that splits into duplicate exact paths across reload 1 stays exact-matched on
    // reload 2 rather than widening into a subsystem query that grabs children like `root/arm/bolt`.
    servedRev = 6;
    useInkViewerStore.getState().setSelectedPart({ part: "root/arm", instance: 2 });
    instancePaths = ["root/arm", "root/arm"];
    selectedIndices = [];
    await loader.load("inst-1:6", TEST_FILE, TEST_PROJECT);
    expect(useInkViewerStore.getState().selectedPart).toEqual({
      part: "root/arm",
      instance: null,
      exact: true,
    });
    expect(selectedIndices).toEqual([0, 1]);

    servedRev = 7;
    instancePaths = ["root/arm", "root/arm", "root/arm/bolt"];
    selectedIndices = [];
    await loader.load("inst-1:7", TEST_FILE, TEST_PROJECT);
    expect(useInkViewerStore.getState().selectedPart).toEqual({
      part: "root/arm",
      instance: null,
      exact: true,
    });
    expect(selectedIndices).toEqual([0, 1]);

    // Switching to a different model (preserveCamera: false) clears previous model's selection.
    servedRev = 8;
    const otherFile = `${TEST_PROJECT}/claw.ink`;
    await loader.load("inst-1:8", otherFile, TEST_PROJECT);
    expect(useInkViewerStore.getState().selectedPart).toBeNull();
  });
});
