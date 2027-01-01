import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../test/render";
import { InkEngineSettingsSection } from "./InkEngineSettingsSection";
import type { CombinedInkDiagnosticsBundle, InkExternalPluginReport } from "./inkDiagnostics";

const INSTALL = "ink plugins install electronics";
const viewer = vi.hoisted(() => ({
  isSignedIn: false,
  environmentId: null as string | null,
  electronics: null as unknown,
  engine: {} as Record<string, unknown>,
  checkCount: 0,
  /** While true, each diagnostics run waits until the test releases it. */
  hold: false,
  release: [] as Array<() => void>,
  diagCalls: [] as Array<string | null>,
  restartHold: null as (() => Promise<Response>) | null,
}));

vi.mock("./inkApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./inkApi")>();
  return {
    ...actual,
    inkFetch: (target: unknown, path: string, init?: RequestInit) =>
      path === "/api/ink/restart" && viewer.restartHold
        ? viewer.restartHold()
        : actual.inkFetch(target as Parameters<typeof actual.inkFetch>[0], path, init),
  };
});

vi.mock("../components/settings/SettingsScopeContext", () => ({
  useOptionalSettingsScope: () =>
    viewer.environmentId
      ? {
          scope: { kind: "environment" },
          target: { environmentId: viewer.environmentId },
          targets: [],
          connectedEnvironments: [],
        }
      : null,
}));

vi.mock("../cloud/inkAccount", () => ({
  inkAccount: null,
  openInkSignIn: () => {},
  useInkAccount: () => ({ isLoaded: true, isSignedIn: viewer.isSignedIn }),
}));
vi.mock("../cloud/publicConfig", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../cloud/publicConfig")>()),
  hasInkAccountConfig: () => true,
}));
vi.mock("./inkDiagnostics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./inkDiagnostics")>()),
  fetchCombinedDiagnostics: async (
    _timeoutMs?: number,
    target?: { readonly environmentId?: string | null } | null,
  ): Promise<CombinedInkDiagnosticsBundle> => {
    viewer.diagCalls.push(target?.environmentId ?? null);
    if (viewer.hold) await new Promise<void>((resolve) => viewer.release.push(resolve));
    return {
      copiedAt: "2026-12-09T00:00:00.000Z",
      serverDiagnosticsError: null,
      webgpu: { adapterAvailable: true },
      serverDiagnostics: {
        generatedAt: "2026-12-09T00:00:00.000Z",
        overallStatus: "healthy",
        doctor: {
          report: {
            checks: Array.from({ length: viewer.checkCount }, (_, i) => ({
              id: String(i),
              name: `Check ${i + 1}`,
              status: "pass",
              summary: "OK",
            })),
          },
        },
        engine: {
          available: true,
          bootState: "ready",
          runtimeMode: "unified",
          binaryPath: "/opt/ink/ink",
          version: "1.0.0",
          project: null,
          startupMs: null,
          startupAttempts: 1,
          lastError: null,
          lastErrorHint: null,
          stderrTail: [],
          ...viewer.engine,
        },
        capabilities: {
          runtimeMode: "unified",
          builtinMechanical: [{ id: "print", available: true, source: "built-in" }],
          externalPlugins: [viewer.electronics],
        },
      },
    } as unknown as CombinedInkDiagnosticsBundle;
  },
}));

const electronics = (status: InkExternalPluginReport["status"]): InkExternalPluginReport => ({
  id: "electronics",
  name: "Electronics / PCB",
  status,
  localManifestPath: status === "local" ? "/opt/ink/ink-electronics.ink-plugin.json" : null,
  installHint: INSTALL,
});

it("keeps healthy engine, viewport and installed plugins quiet", async () => {
  viewer.isSignedIn = false;
  viewer.electronics = electronics("local");
  await using screen = await render(<InkEngineSettingsSection />);
  await expect.element(screen.getByText("Electronics / PCB")).toBeVisible();
  await expect.element(screen.getByText("3D print", { exact: true })).toBeVisible();
  expect(screen.getByText(/Available locally|Healthy|Ready|Connected/).elements()).toHaveLength(0);
  expect(screen.getByText(INSTALL).query()).toBeNull();
});

it("shows idle without recovery controls until a viewer starts", async ({ onTestFinished }) => {
  viewer.electronics = electronics("local");
  viewer.engine = { available: false, bootState: "idle", startupAttempts: 0 };
  onTestFinished(() => {
    viewer.engine = {};
  });
  await using screen = await render(<InkEngineSettingsSection />);
  await expect.element(screen.getByText(/Idle/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Restart engine" }).query()).toBeNull();
  expect(screen.getByText(/Starting|Stopped/).query()).toBeNull();

  viewer.engine = { available: false, bootState: "starting" };
  await screen.getByRole("button", { name: "Re-run checks" }).click();
  await expect.element(screen.getByText("Starting")).toBeVisible();
  expect(screen.getByText(/Idle/).query()).toBeNull();
});

it("shows the check count in Details as diagnostics change", async ({ onTestFinished }) => {
  viewer.electronics = electronics("local");
  onTestFinished(() => {
    viewer.checkCount = 0;
  });
  await using screen = await render(<InkEngineSettingsSection />);
  const details = (name: string) => screen.getByRole("button", { name, exact: true });
  await expect.element(details("Details")).toBeVisible();

  viewer.checkCount = 1;
  await screen.getByRole("button", { name: "Re-run checks" }).click();
  await expect.element(details("Details and 1 check")).toBeVisible();

  viewer.checkCount = 2;
  await screen.getByRole("button", { name: "Re-run checks" }).click();
  await expect.element(details("Details and 2 checks")).toBeVisible();
});

it("copies the displayed diagnostics and confirms the write", async () => {
  viewer.electronics = electronics("local");
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await using screen = await render(<InkEngineSettingsSection />);
  await screen.getByRole("button", { name: "Copy diagnostics" }).click();
  await expect.element(screen.getByRole("button", { name: "Copied diagnostics" })).toBeVisible();
  expect(JSON.parse(write.mock.calls[0]![0])).toMatchObject({
    serverDiagnostics: { engine: { version: "1.0.0" } },
  });
});

it("offers local installation for missing electronics", async () => {
  viewer.electronics = electronics("not-installed");
  await using screen = await render(<InkEngineSettingsSection />);
  await expect.element(screen.getByText("Optional · Install locally")).toBeVisible();
  await expect.element(screen.getByText(INSTALL)).not.toBeVisible();
  await screen.getByText("Optional · Install locally").click();
  await expect.element(screen.getByText(INSTALL)).toBeVisible();
});

it("leaves the cloud account and balance request to Compute", async () => {
  viewer.isSignedIn = true;
  viewer.electronics = electronics("not-installed");
  const fetch = vi.fn(async () => new Response(null, { status: 404 }));
  using _server = stubGlobal("fetch", fetch);
  await using screen = await render(<InkEngineSettingsSection />);
  await expect.element(screen.getByText("Electronics / PCB")).toBeVisible();
  expect(screen.getByText("Ink Cloud", { exact: true }).query()).toBeNull();
  expect(fetch.mock.calls.flat()).not.toContain("/api/ink/cloud/status");
});

it("says the engine didn't start in plain words, keeps the raw error in Details, and reports a failed restart", async () => {
  viewer.isSignedIn = false;
  viewer.electronics = electronics("local");
  viewer.engine = {
    available: false,
    bootState: "failed",
    lastError: "spawn /opt/ink/ink-engine ENOENT",
    lastErrorHint: "Re-extract the Ink Build package.",
  };
  using _server = stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/ink/restart") throw new TypeError("Failed to fetch");
      return new Response("not found", { status: 404 });
    }),
  );
  await using screen = await render(<InkEngineSettingsSection />);
  await expect.element(screen.getByText("The engine didn't start.")).toBeVisible();
  await expect.element(screen.getByText("Re-extract the Ink Build package.")).toBeVisible();
  expect(screen.getByText(/ENOENT/).query()).toBeNull();

  await screen.getByRole("button", { name: /Details/ }).click();
  await expect.element(screen.getByText("spawn /opt/ink/ink-engine ENOENT")).toBeVisible();

  await screen.getByRole("button", { name: "Restart engine" }).click();
  await expect.element(screen.getByText("Couldn't restart the engine.")).toBeVisible();
  expect(screen.getByText("Re-extract the Ink Build package.").query()).toBeVisible();
  viewer.engine = {};
});

it("holds Restart while checks run, and settles a restart once its follow-up checks land", async () => {
  viewer.isSignedIn = false;
  viewer.electronics = electronics("local");
  viewer.engine = { available: false, bootState: "failed", lastError: "boom", lastErrorHint: null };
  const restart = vi.fn(async () => Response.json({ ok: true }));
  using _server = stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url === "/api/ink/restart" ? restart() : new Response("not found", { status: 404 }),
    ),
  );
  await using screen = await render(<InkEngineSettingsSection />);
  const restartButton = screen.getByRole("button", { name: "Restart engine" });
  await expect.element(restartButton).toBeEnabled();

  // A re-run in flight: restarting now would race its answer.
  viewer.hold = true;
  await screen.getByRole("button", { name: "Re-run checks" }).click();
  await expect.element(restartButton).toBeDisabled();
  viewer.hold = false;
  viewer.release.splice(0).forEach((resolve) => resolve());
  await expect.element(restartButton).toBeEnabled();

  // The restart's own follow-up checks decide what shows, and clear "Restarting…".
  viewer.hold = true;
  await restartButton.click();
  await expect.element(screen.getByRole("button", { name: "Restarting…" })).toBeDisabled();
  expect(restart).toHaveBeenCalledOnce();
  expect(screen.getByText("Stopped").query()).toBeNull();
  expect(screen.getByText("The engine didn't start.").query()).toBeNull();
  viewer.engine = {};
  viewer.hold = false;
  await expect.poll(() => viewer.release.length).toBe(1);
  viewer.release.splice(0).forEach((resolve) => resolve());
  await expect.element(screen.getByRole("button", { name: /Restart/ })).not.toBeInTheDocument();
  expect(screen.getByText("Ready").query()).toBeNull();
});

it("drops a stale host's restart and follow-up checks when switching hosts mid-restart", async () => {
  viewer.isSignedIn = false;
  viewer.environmentId = "host-a";
  viewer.electronics = electronics("local");
  viewer.engine = {
    available: false,
    bootState: "failed",
    lastError: "host-a-down",
    lastErrorHint: null,
  };
  viewer.diagCalls.length = 0;
  let resolveRestart: ((res: Response) => void) | null = null;
  viewer.restartHold = () =>
    new Promise<Response>((resolve) => {
      resolveRestart = resolve;
    });
  await using screen = await render(<InkEngineSettingsSection />);
  await expect.element(screen.getByText("The engine didn't start.")).toBeVisible();

  await screen.getByRole("button", { name: "Restart engine" }).click();
  await expect.element(screen.getByRole("button", { name: "Restarting…" })).toBeDisabled();

  // Switch to host-b (healthy) while host-a's restart POST is still in flight.
  viewer.environmentId = "host-b";
  viewer.engine = { available: true, bootState: "ready", version: "2.0.0" };
  await screen.rerender(<InkEngineSettingsSection />);
  await expect.element(screen.getByText("v2.0.0 · Unified binary")).toBeVisible();
  const diagCountOnHostB = viewer.diagCalls.length;

  (resolveRestart as ((res: Response) => void) | null)?.(
    Response.json({ ok: false }, { status: 500 }),
  );
  await Promise.resolve();
  await Promise.resolve();
  expect(viewer.diagCalls).toHaveLength(diagCountOnHostB);
  expect(screen.getByText("Couldn't restart the engine.").query()).toBeNull();
  viewer.restartHold = null;

  viewer.environmentId = "host-a";
  viewer.engine = { available: false, bootState: "failed", lastError: "host-a-down" };
  await screen.rerender(<InkEngineSettingsSection />);
  await expect.element(screen.getByText("The engine didn't start.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Restart engine" }).query()).toBeEnabled();
  viewer.environmentId = null;
  viewer.engine = {};
});
