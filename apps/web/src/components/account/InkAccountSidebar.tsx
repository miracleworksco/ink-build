import { T, useGT } from "gt-react";
import { LogInIcon } from "lucide-react";
import { useState } from "react";

import { openInkSignIn, useInkAccount } from "../../cloud/inkAccount";
import { hasInkAccountConfig } from "../../cloud/publicConfig";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { InkAccountAvatar } from "./InkAccountAvatar";
import { useT3ConnectAccountPage } from "./InkAccountPages";

export function InkAccountSidebar() {
  if (!hasInkAccountConfig()) return null;

  return <ConfiguredInkAccountSidebar />;
}

function ConfiguredInkAccountSidebar() {
  const gt = useGT();
  const { isLoaded, isSignedIn, identity } = useInkAccount();
  const accountPage = useT3ConnectAccountPage();
  // A second click would overwrite the pending PKCE request the first browser tab returns to.
  const [startingSignIn, setStartingSignIn] = useState(false);

  if (!isLoaded) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        {isSignedIn ? (
          <SidebarMenuButton
            onClick={() => accountPage.open?.("account")}
            title={identity?.email ?? undefined}
            aria-label={gt`Ink account`}
          >
            <InkAccountAvatar identity={identity} className="size-5 text-3xs" />
            <span className="truncate">{identity?.name ?? identity?.email ?? gt`Ink account`}</span>
          </SidebarMenuButton>
        ) : (
          <SidebarMenuButton
            disabled={startingSignIn}
            onClick={() => {
              if (startingSignIn) return;
              setStartingSignIn(true);
              void openInkSignIn().finally(() => setStartingSignIn(false));
            }}
          >
            <LogInIcon />
            <span>
              <T>Sign in to your Ink account</T>
            </span>
          </SidebarMenuButton>
        )}
      </SidebarMenuItem>
      {accountPage.portals}
    </SidebarMenu>
  );
}
