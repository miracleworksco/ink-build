import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { openInkSignIn, useInkAccount } from "../cloud/inkAccount";
import { hasInkAccountConfig } from "../cloud/publicConfig";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { useOptionalSettingsScope } from "../components/settings/SettingsScopeContext";
import { Button } from "../components/ui/button";
import { RefreshIcon } from "../components/ui/refresh-icon";
import { InkCloudStatusBadge, useInkCloudDetail, useInkCloudStatus } from "./InkCloudStatus";

export function InkComputeSettingsSection() {
  const gt = useGT();
  const environmentId = useOptionalSettingsScope()?.target?.environmentId ?? null;
  const { isSignedIn } = useInkAccount();
  return (
    <SettingsSection
      id="ink-compute"
      title={gt`Compute`}
      description={gt`Checks and simulations run on this host.`}
    >
      <CloudAccount
        key={JSON.stringify([environmentId, isSignedIn])}
        environmentId={environmentId}
        isSignedIn={isSignedIn}
      />
    </SettingsSection>
  );
}

function CloudAccount({
  environmentId,
  isSignedIn,
}: {
  environmentId: EnvironmentId | null;
  isSignedIn: boolean;
}) {
  const gt = useGT();
  const { status, refresh, loading, failed } = useInkCloudStatus(environmentId);
  const detail = useInkCloudDetail(status);
  const canSignIn = hasInkAccountConfig();
  const signedOut = status?.status === "signed-out" || (!status && !isSignedIn);
  const expired = status?.status === "unauthorized" && status.authSource !== "api-key";
  const description = failed
    ? gt`Couldn't reach Ink Cloud right now.`
    : status?.status === "ready"
      ? detail
      : status?.status === "not-configured"
        ? gt`Not configured on this host.`
        : expired
          ? null
          : status?.status === "unauthorized"
            ? gt`Ink Cloud rejected this host's API key.`
            : status?.status === "signed-out"
              ? canSignIn
                ? gt`Not signed in`
                : gt`Set a host API key`
              : status
                ? gt`Couldn't reach Ink Cloud right now.`
                : null;
  return (
    <SettingsRow
      title={gt`Ink Cloud`}
      description={<span className="tabular-nums">{description}</span>}
      control={
        <>
          {canSignIn && (signedOut || expired) ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={openInkSignIn}
            >{gt`Sign in`}</Button>
          ) : null}
          <Button type="button" size="sm" variant="outline" disabled={loading} onClick={refresh}>
            <RefreshIcon refreshing={loading} />
            {gt`Refresh Ink Cloud status`}
          </Button>
          {status ? <InkCloudStatusBadge status={status} /> : null}
        </>
      }
    />
  );
}
