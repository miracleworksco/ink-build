import { LogOutIcon, ServerIcon, SmartphoneIcon, UserIcon } from "lucide-react";
import { msg, T, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { signOutOfInkAccount, useInkAccount } from "../../cloud/inkAccount";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { InkCloudStatus } from "../../ink/InkCloudStatus";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { AccountPage } from "./AccountPage";
import { InkAccountAvatar } from "./InkAccountAvatar";
import { MobileClientsUserProfilePage } from "./MobileClientsUserProfilePage";
import { T3ConnectUserProfilePage } from "./T3ConnectUserProfilePage";

const INK_ACCOUNT_PAGES = [
  {
    label: msg("Account"),
    url: "account",
    icon: <UserIcon className="size-4" />,
    content: <InkAccountOverviewPage />,
    needsRelay: false,
  },
  {
    label: msg("Mobile clients"),
    url: "mobile-clients",
    icon: <SmartphoneIcon className="size-4" />,
    content: <MobileClientsUserProfilePage />,
    needsRelay: true,
  },
  {
    label: msg("Ink Connect"),
    url: "t3-connect",
    icon: <ServerIcon className="size-4" />,
    content: <T3ConnectUserProfilePage />,
    needsRelay: true,
  },
] as const;

/** Signing in needs only AuthKit; the device and Connect pages read the relay. */
function inkAccountPages(relayConfigured: boolean) {
  return INK_ACCOUNT_PAGES.filter((entry) => relayConfigured || !entry.needsRelay);
}

export type T3ConnectAccountPageUrl = (typeof INK_ACCOUNT_PAGES)[number]["url"];

function InkAccountOverviewPage() {
  return (
    <AccountPage
      title={<T>Ink account</T>}
      description={
        <T>
          One account for inkbuild.com, the ink MCP server, Ink Build, and Ink Connect across your
          devices.
        </T>
      }
    >
      <div className="border-t py-4">
        <InkAccountProfile />
      </div>
      <div className="rounded-xl border border-border/60 bg-muted/20">
        <InkCloudStatus />
      </div>
    </AccountPage>
  );
}

export function InkAccountProfile({ onManage }: { onManage?: () => void }) {
  const { identity } = useInkAccount();
  const [signingOut, setSigningOut] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <InkAccountAvatar identity={identity} className="size-10 text-sm" />
      <div className="min-w-0 flex-1 basis-36">
        {identity?.name ? (
          <p className="wrap-anywhere select-text text-sm font-medium">{identity.name}</p>
        ) : null}
        <p className="wrap-anywhere select-text text-xs text-muted-foreground">
          {identity?.email ?? identity?.userId}
        </p>
      </div>
      {onManage && (
        <Button size="sm" variant="outline" onClick={onManage}>
          <T>Manage account</T>
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        disabled={signingOut}
        onClick={() => {
          setSigningOut(true);
          void signOutOfInkAccount().finally(() => setSigningOut(false));
        }}
      >
        <LogOutIcon aria-hidden="true" />
        <T>Sign out</T>
      </Button>
    </div>
  );
}

function InkAccountDialog({
  page,
  onPageChange,
  onClose,
}: {
  readonly page: T3ConnectAccountPageUrl | null;
  readonly onPageChange: (page: T3ConnectAccountPageUrl) => void;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const { isSignedIn } = useInkAccount();
  const pages = inkAccountPages(hasCloudPublicConfig());
  const hasNavigation = pages.length > 1;
  const current = pages.find((entry) => entry.url === page) ?? INK_ACCOUNT_PAGES[0];
  return (
    <Dialog
      open={page !== null && isSignedIn}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className={hasNavigation ? "sm:max-w-3xl" : "sm:max-w-lg"}>
        <DialogTitle className="sr-only">
          <T>Ink account</T>
        </DialogTitle>
        <div
          className={cn("flex min-h-0 flex-col sm:flex-row", hasNavigation && "sm:min-h-[28rem]")}
        >
          {hasNavigation ? (
            <nav className="flex shrink-0 gap-1 overflow-x-auto border-b p-3 sm:w-48 sm:flex-col sm:border-e sm:border-b-0">
              {pages.map((entry) => (
                <button
                  key={entry.url}
                  type="button"
                  aria-current={entry.url === current.url ? "page" : undefined}
                  onClick={() => onPageChange(entry.url)}
                  className={cn(
                    "flex shrink-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-start text-sm text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring hover:bg-accent hover:text-foreground",
                    entry.url === current.url && "bg-accent font-medium text-foreground",
                  )}
                >
                  {entry.icon}
                  <span>{m(entry.label)}</span>
                </button>
              ))}
            </nav>
          ) : null}
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-6">{current.content}</div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

/** Opens the Ink account dialog on a page. `portals` holds the dialog; render it in the caller. */
export function useT3ConnectAccountPage(): {
  readonly open: ((page?: T3ConnectAccountPageUrl) => void) | null;
  readonly portals: ReactNode;
} {
  const { isSignedIn } = useInkAccount();
  const [page, setPage] = useState<T3ConnectAccountPageUrl | null>(null);
  const portals = (
    <InkAccountDialog page={page} onPageChange={setPage} onClose={() => setPage(null)} />
  );
  return {
    open: isSignedIn ? (next: T3ConnectAccountPageUrl = "t3-connect") => setPage(next) : null,
    portals,
  };
}
