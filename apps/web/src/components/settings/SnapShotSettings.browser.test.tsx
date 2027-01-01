import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import {
  __setClientSettingsForTests,
  __resetClientSettingsPersistenceForTests,
} from "../../hooks/useSettings";
import { SnapShotSettings } from "./SnapShotSettings";

const bridge = {
  onSnapShotEvent: () => () => {},
  getSnapShotState: async () => ({
    mode: "direct",
    shortcut: DEFAULT_CLIENT_SETTINGS.snapShotShortcut,
    shortcutRegistered: true,
    shortcutMessage: null,
    message: null,
  }),
  setSnapShotShortcutSuppressed: async () => {},
  checkSnapShotShortcut: async () => ({ available: true, message: null }),
};

function setup() {
  vi.stubGlobal("desktopBridge", bridge);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, snapShotEnabled: true });
  return {
    [Symbol.dispose]() {
      vi.unstubAllGlobals();
      __resetClientSettingsPersistenceForTests();
    },
  };
}

it("keeps a verified shortcut ready to save when another recording is canceled", async () => {
  using _env = setup();
  await using screen = await render(<SnapShotSettings />);
  const recorder = screen.getByRole("button", { name: /Record snapshot shortcut/ });
  await recorder.click();
  await userEvent.keyboard("{Control>}{Shift>}7{/Shift}{/Control}");
  const save = screen.getByRole("button", { name: "Save" });
  await expect.element(save).toBeEnabled();
  await recorder.click();
  await expect.element(save).toBeDisabled();
  await userEvent.keyboard("{Escape}");
  await expect.element(save).toBeEnabled();
});
