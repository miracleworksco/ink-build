import { T, useGT } from "gt-react";
import { LogInIcon } from "lucide-react";

import { useInkSignIn } from "./useInkSignIn";
import { useInkAccount } from "../../cloud/inkAccount";
import { hasInkAccountConfig } from "../../cloud/publicConfig";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { InkAccountAvatar } from "./InkAccountAvatar";
import { useT3ConnectAccountPage } from "./InkAccountPages";

export function InkAccountSidebar({ compact = false }: { compact?: boolean }) {
  if (!hasInkAccountConfig()) return null;

  return <ConfiguredInkAccountSidebar compact={compact} />;
}

function ConfiguredInkAccountSidebar({ compact }: { compact: boolean }) {
  const gt = useGT();
  const { isLoaded, isSignedIn, identity } = useInkAccount();
  const accountPage = useT3ConnectAccountPage();
  const { startingSignIn, signIn } = useInkSignIn();
  if (!isLoaded) return null;

  const name = identity?.name?.trim() || identity?.email;
  const details =
    name && identity?.email && name !== identity.email ? `${name} · ${identity.email}` : name;
  const label = isSignedIn ? gt`Ink account` : gt`Sign in to Ink Account`;
  const button = (
    <SidebarMenuButton
      size={compact ? "icon" : "default"}
      aria-label={compact || isSignedIn ? label : gt`Sign in to your Ink account`}
      title={!compact && isSignedIn ? (details ?? undefined) : undefined}
      disabled={startingSignIn}
      onClick={isSignedIn ? () => accountPage.open?.("account") : signIn}
    >
      {isSignedIn ? (
        <InkAccountAvatar identity={identity} className="size-5 text-3xs" />
      ) : (
        <LogInIcon />
      )}
      {!compact && (
        <span className="truncate">{isSignedIn ? (name ?? label) : <T>Sign in</T>}</span>
      )}
    </SidebarMenuButton>
  );

  return (
    <SidebarMenuItem className="shrink-0">
      {compact ? (
        <SharedTooltipTrigger
          render={button}
          label={isSignedIn && name ? gt`Signed in as ${{ name }}` : label}
          side="top"
        />
      ) : (
        button
      )}
      {accountPage.portals}
    </SidebarMenuItem>
  );
}
