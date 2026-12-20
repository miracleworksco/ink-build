import { T, useGT } from "gt-react";

import { useInkSignIn } from "../components/account/useInkSignIn";
import { useInkAccount } from "../cloud/inkAccount";
import { hasInkAccountConfig } from "../cloud/publicConfig";
import { InkAccountProfile, useT3ConnectAccountPage } from "../components/account/InkAccountPages";
import { SettingsSection } from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { InkCloudStatus } from "./InkCloudStatus";
import { Button } from "../components/ui/button";

export function InkAccountSettingsSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { isLoaded, isSignedIn } = useInkAccount();
  const { signIn, startingSignIn } = useInkSignIn();
  const accountPage = useT3ConnectAccountPage();
  if (!hasInkAccountConfig() || !isLoaded) return null;

  return (
    <SettingsSection {...setting("ink-account")}>
      <div className="px-3 py-3 sm:px-4">
        {isSignedIn ? (
          <InkAccountProfile onManage={() => accountPage.open?.("account")} />
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 basis-56 text-xs text-muted-foreground">
              <T>
                One account for inkbuild.com, the ink MCP server, Ink Build, and Ink Connect across
                your devices.
              </T>
            </p>
            <Button size="sm" disabled={startingSignIn} onClick={signIn}>
              {gt`Sign in to Ink Account`}
            </Button>
          </div>
        )}
      </div>
      {isSignedIn && <InkCloudStatus />}
      {accountPage.portals}
    </SettingsSection>
  );
}
