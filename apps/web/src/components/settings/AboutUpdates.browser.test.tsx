import { expect, it } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";

it("makes the downloads page the primary action for a manual update", async () => {
  using _bridge = stubGlobal("desktopBridge", {
    getUpdateState: async () => ({
      status: "manual",
      enabled: false,
      channel: "latest",
      availableVersion: "1.2.3",
    }),
    onUpdateState: () => () => {},
    getLocalEnvironmentEnabled: () => true,
    getRelayTelemetryEnabled: () => false,
    getAppBranding: () => null,
    getPreferredSystemLanguages: () => ["en"],
    getSystemLocale: () => "en-US",
    getLocalEnvironmentBootstraps: () => [],
    getClientSettings: async () => ({}),
  });
  const { AboutSettingsPanel } = await import("./SettingsPanels");
  await using screen = await render(<AboutSettingsPanel />, { router: "/settings/about" });
  await expect.element(screen.getByText(/Update 1\.2\.3 available/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open downloads" }))
    .toHaveClass("bg-primary");
  expect(screen.getByRole("button", { name: "Check for Updates" }).query()).toBeNull();
});
