import { useGT } from "gt-react";

import { SettingsSection } from "../components/settings/settingsLayout";
import { useOptionalSettingsScope } from "../components/settings/SettingsScopeContext";
import { InkCloudStatus } from "./InkCloudStatus";

export function InkComputeSettingsSection() {
  const gt = useGT();
  const environmentId = useOptionalSettingsScope()?.target?.environmentId ?? null;
  return (
    <SettingsSection
      id="ink-compute"
      title={gt`Compute`}
      description={gt`Checks and simulations run on this host.`}
    >
      <InkCloudStatus compute environmentId={environmentId} />
    </SettingsSection>
  );
}
