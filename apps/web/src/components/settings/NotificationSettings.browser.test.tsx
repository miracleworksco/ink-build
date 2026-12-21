import "~/index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { NotificationSettings } from "./NotificationSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";

it("keeps the current mode and explains how to recover from denied permission", async () => {
  const previous = getClientSettings();
  using cleanup = new DisposableStack();
  cleanup.defer(() => __setClientSettingsForTests(previous));
  __setClientSettingsForTests({ ...previous, notificationMode: "off" });
  using permission = vi.spyOn(Notification, "requestPermission").mockResolvedValue("denied");
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <NotificationSettings />
    </SettingsScopeProvider>,
  );
  const trigger = screen.getByRole("combobox", { name: "Thread notifications" });
  await trigger.click();
  await page.getByRole("option", { name: "Notifications only" }).click();
  expect(permission).toHaveBeenCalledOnce();
  await expect.element(trigger).toHaveTextContent("Off");
  const alert = screen.getByRole("alert");
  await expect.element(alert).toBeVisible();
  expect(alert.element().textContent).toContain("Sound only is still available.");
  await expect.element(screen.getByText(/System alerts when a thread/)).toBeVisible();
  await trigger.click();
  await page.getByRole("option", { name: "Sound only" }).click();
  await expect.element(trigger).toHaveTextContent("Sound only");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});
