import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import * as inkApi from "./inkApi";
import { useInkViewerStore } from "./viewer/viewerStore";

import {
  fetchCombinedDiagnostics,
  formatDiagnosticsBundle,
  probeWebGpuCapability,
} from "./inkDiagnostics";

describe("inkDiagnostics", () => {
  it("distinguishes a failed session refresh from a signed-out host request", async () => {
    const offline = { getAccessToken: async () => Promise.reject(new Error("offline")) };
    await expect(inkApi.getInkCloudHeaders(offline)).rejects.toThrow("offline");
    expect(await inkApi.getInkCloudHeaders(null)).toEqual({});
    expect(await inkApi.getInkCloudHeaders({ getAccessToken: async () => "token" })).toEqual({
      "x-ink-cloud-token": "token",
    });
  });

  const originalGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, "gpu");

  afterEach(() => {
    if (originalGpuDescriptor) {
      Object.defineProperty(navigator, "gpu", originalGpuDescriptor);
    } else {
      Reflect.deleteProperty(navigator as unknown as Record<string, unknown>, "gpu");
    }
    vi.restoreAllMocks();
  });

  it("keeps raw check diagnostics in the active project's troubleshooting bundle only", async () => {
    Reflect.deleteProperty(navigator, "gpu");
    const cloud = vi.spyOn(inkApi, "getInkCloudHeadersForHost").mockResolvedValue({});
    vi.spyOn(inkApi, "inkJsonRequest").mockResolvedValue({ ok: true, status: 200, body: {} });
    const { activeTarget, engineState } = useInkViewerStore.getState();
    const diagnostic = {
      id: "stderr",
      name: "Ink",
      status: "warn",
      detail: "ink: plugin /tmp/bench left out",
    };
    const design = { name: "Wall thickness", status: "warn", detail: "Too thin" };
    try {
      useInkViewerStore.setState({
        activeTarget: { projectId: "drive" },
        engineState: { checks: [diagnostic, design] },
      });
      const bundle = await fetchCombinedDiagnostics(1000, { projectId: "drive" });
      expect(JSON.parse(formatDiagnosticsBundle(bundle)).checkDiagnostics).toEqual([diagnostic]);
      const other = await fetchCombinedDiagnostics(1000, { projectId: "other" });
      expect(other.checkDiagnostics).toBeUndefined();
      expect(cloud).not.toHaveBeenCalled();
    } finally {
      useInkViewerStore.setState({ activeTarget, engineState });
    }
  });

  it("reports unavailable when navigator.gpu is missing", async () => {
    Reflect.deleteProperty(navigator as unknown as Record<string, unknown>, "gpu");
    const cap = await probeWebGpuCapability(100);
    expect(cap.supported).toBe(false);
    expect(cap.adapterAvailable).toBe(false);
    expect(cap.timedOut).toBe(false);
    expect(cap.error).toBeTruthy();
  });

  it("times out cleanly if requestAdapter hangs on a blocked GPU process", async () => {
    Object.defineProperty(navigator, "gpu", {
      configurable: true,
      value: {
        requestAdapter: () => new Promise(() => {}),
      },
    });
    const cap = await probeWebGpuCapability(60);
    expect(cap.supported).toBe(true);
    expect(cap.adapterAvailable).toBe(false);
    expect(cap.timedOut).toBe(true);
    expect(cap.error).toContain("timed out");
  });

  it("reports adapter info when WebGPU adapter resolves", async () => {
    Object.defineProperty(navigator, "gpu", {
      configurable: true,
      value: {
        requestAdapter: async () => ({
          info: { vendor: "nvidia", architecture: "ada", device: "rtx", description: "RTX 4090" },
        }),
      },
    });
    const cap = await probeWebGpuCapability(200);
    expect(cap.supported).toBe(true);
    expect(cap.adapterAvailable).toBe(true);
    expect(cap.vendor).toBe("nvidia");
    expect(cap.description).toBe("RTX 4090");

    const text = formatDiagnosticsBundle({
      copiedAt: "2026-12-09T00:00:00.000Z",
      serverDiagnostics: null,
      serverDiagnosticsError: null,
      webgpu: cap,
    });
    expect(JSON.parse(text).webgpu.vendor).toBe("nvidia");
  });
});
