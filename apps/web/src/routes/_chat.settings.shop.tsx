import { createFileRoute } from "@tanstack/react-router";

import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { useOptionalSettingsScope } from "../components/settings/SettingsScopeContext";
import { InkBenchSettingsSection } from "../ink/InkBenchSettingsSection";

/** A project scope edits that project's `.ink/shop.md` when it has one. */
function SettingsShopRoute() {
  const projectId = useOptionalSettingsScope()?.target?.projectId ?? null;
  return (
    <SettingsPageContainer>
      <InkBenchSettingsSection projectId={projectId} />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/shop")({
  component: SettingsShopRoute,
});
