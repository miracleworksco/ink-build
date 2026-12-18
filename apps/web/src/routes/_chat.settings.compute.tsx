import { createFileRoute } from "@tanstack/react-router";

import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { InkComputeSettingsSection } from "../ink/InkComputeSettingsSection";

function SettingsComputeRoute() {
  return (
    <SettingsPageContainer>
      <InkComputeSettingsSection />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/compute")({
  component: SettingsComputeRoute,
});
