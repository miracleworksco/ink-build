import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "../../index.css";
import { render, stubGlobal } from "../../../test/render";

it("makes the downloads page the primary action for a manual update", async () => {
  using _bridge = stubGlobal("desktopBridge", {
    getUpdateState: async () => ({
      status: "manual",
      enabled: false,
      channel: "latest",
      channelLocked: true,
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
  await page.viewport(700, 740);
  // Space left by the modal frame, icon rail and header at this size.
  await using screen = await render(
    <div className="fixed top-[101px] right-6 bottom-6 left-20 flex flex-col">
      <AboutSettingsPanel />
    </div>,
    { router: "/settings/about" },
  );
  await expect.element(screen.getByText(/Update 1\.2\.3 available/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open downloads" }))
    .toHaveClass("bg-primary");
  expect(screen.getByRole("button", { name: "Check for Updates" }).query()).toBeNull();
  const track = screen.getByRole("combobox", { name: "Update track" }).element();
  expect(track).toBeDisabled();
  const scroll = track.closest("[data-settings-page-scroll]")!;
  expect(scroll.scrollTop).toBe(0);
  expect(track.getBoundingClientRect().bottom).toBeLessThan(scroll.getBoundingClientRect().bottom);
});
