import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ViewportHandle } from "../vendor/ink-viewport.js";
import { adoptInkViewportQuality, inkViewportQualityOptions } from "./inkViewportQuality";
import {
  INK_VIEWPORT_QUALITY_STORAGE_KEY,
  readInkViewportQuality,
  useInkViewerStore,
} from "./viewerStore";

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

beforeEach(() => {
  useInkViewerStore.setState({ quality: "auto", resolvedQuality: "performance" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("readInkViewportQuality", () => {
  it("reads every saved tier and migrates legacy tier names", () => {
    for (const tier of ["auto", "performance", "standard", "studio"] as const) {
      expect(
        readInkViewportQuality(memoryStorage({ [INK_VIEWPORT_QUALITY_STORAGE_KEY]: tier })),
      ).toBe(tier);
    }
    for (const [legacy, tier] of [
      ["low", "performance"],
      ["light", "performance"],
      ["medium", "standard"],
      ["high", "standard"],
      ["balanced", "standard"],
      ["ultra", "studio"],
    ] as const) {
      expect(
        readInkViewportQuality(memoryStorage({ [INK_VIEWPORT_QUALITY_STORAGE_KEY]: legacy })),
      ).toBe(tier);
    }
  });

  it("falls back to auto when nothing valid is saved or storage fails", () => {
    expect(readInkViewportQuality(memoryStorage())).toBe("auto");
    expect(readInkViewportQuality(null)).toBe("auto");
    expect(
      readInkViewportQuality(memoryStorage({ [INK_VIEWPORT_QUALITY_STORAGE_KEY]: "extreme" })),
    ).toBe("auto");
    expect(
      readInkViewportQuality(memoryStorage({ [INK_VIEWPORT_QUALITY_STORAGE_KEY]: "toString" })),
    ).toBe("auto");
    expect(
      readInkViewportQuality({
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {},
      }),
    ).toBe("auto");
  });
});

describe("viewer store quality", () => {
  it("starts at the saved quality, resolved to that tier", async () => {
    vi.stubGlobal("window", {
      localStorage: memoryStorage({ [INK_VIEWPORT_QUALITY_STORAGE_KEY]: "studio" }),
    });
    vi.resetModules();
    const { useInkViewerStore: fresh } = await import("./viewerStore");
    expect(fresh.getState().quality).toBe("studio");
    expect(fresh.getState().resolvedQuality).toBe("studio");
  });

  it("migrates a legacy saved ultra quality to studio on boot", async () => {
    vi.stubGlobal("window", {
      localStorage: memoryStorage({ [INK_VIEWPORT_QUALITY_STORAGE_KEY]: "ultra" }),
    });
    vi.resetModules();
    const { useInkViewerStore: fresh } = await import("./viewerStore");
    expect(fresh.getState().quality).toBe("studio");
    expect(fresh.getState().resolvedQuality).toBe("studio");
  });

  it("starts at auto (from performance) when the saved value is invalid", async () => {
    vi.stubGlobal("window", {
      localStorage: memoryStorage({ [INK_VIEWPORT_QUALITY_STORAGE_KEY]: "{}" }),
    });
    vi.resetModules();
    const { useInkViewerStore: fresh } = await import("./viewerStore");
    expect(fresh.getState().quality).toBe("auto");
    expect(fresh.getState().resolvedQuality).toBe("performance");
  });

  it("saves each pick, mirrors the tier the viewport will draw, and ignores bad values", () => {
    const storage = memoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
    const store = useInkViewerStore.getState();

    store.setQuality("standard");
    expect(useInkViewerStore.getState()).toMatchObject({
      quality: "standard",
      resolvedQuality: "standard",
    });
    expect(storage.getItem(INK_VIEWPORT_QUALITY_STORAGE_KEY)).toBe("standard");

    store.setQuality("auto");
    expect(useInkViewerStore.getState()).toMatchObject({
      quality: "auto",
      resolvedQuality: "performance",
    });
    expect(storage.getItem(INK_VIEWPORT_QUALITY_STORAGE_KEY)).toBe("auto");

    store.setQuality("extreme" as never);
    expect(useInkViewerStore.getState().quality).toBe("auto");
    expect(storage.getItem(INK_VIEWPORT_QUALITY_STORAGE_KEY)).toBe("auto");
  });

  it("keeps the pick for the session when storage refuses writes", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      },
    });
    useInkViewerStore.getState().setQuality("studio");
    expect(useInkViewerStore.getState().quality).toBe("studio");
  });
});

describe("viewport quality wiring", () => {
  it("boots the viewport at the saved quality and records what auto resolves to", () => {
    useInkViewerStore.setState({ quality: "standard", resolvedQuality: "standard" });
    const options = inkViewportQualityOptions();
    expect(options.quality).toBe("standard");

    useInkViewerStore.setState({ quality: "auto" });
    options.onQualityChange?.({ tier: "auto", resolved: "studio" });
    expect(useInkViewerStore.getState().resolvedQuality).toBe("studio");
  });

  it("catches a booted viewport up with a pick made while it started", () => {
    useInkViewerStore.setState({ quality: "auto", resolvedQuality: "studio" });
    const setQuality = vi.fn();
    const viewport = {
      setQuality,
      getResolvedQuality: () => "standard",
    } as unknown as ViewportHandle;

    adoptInkViewportQuality(viewport);

    expect(setQuality).toHaveBeenCalledWith("auto");
    expect(useInkViewerStore.getState().resolvedQuality).toBe("standard");
  });
});
