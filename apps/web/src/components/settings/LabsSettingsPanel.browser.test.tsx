import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../../hooks/useSettings";
import { LabsSettingsPanel } from "./LabsSettingsPanel";
import { SettingsScopeProvider } from "./SettingsScopeContext";

// Ink Build turns the command palette off, so the Workflows switch carries the only visible way in.
it("links the Workflows switch to the Workflows page", async () => {
  using cleanup = new DisposableStack();
  cleanup.defer(__resetClientSettingsPersistenceForTests);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, labsWarningAccepted: true });
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <LabsSettingsPanel />
    </SettingsScopeProvider>,
    { router: "/settings/labs" },
  );
  await expect
    .element(screen.getByRole("link", { name: "Workflows page" }))
    .toHaveAttribute("href", "/workflows");
});
