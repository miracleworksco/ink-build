import { T, useGT } from "gt-react";

import { Button, InlineButton } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { brandAppText } from "./features";
import { InkBuildWordmark } from "./InkLogo";

export function InkWelcome({
  busy,
  onSignIn,
  onSkip,
}: {
  busy: boolean;
  onSignIn: (screenHint: "sign-up" | "sign-in") => void;
  onSkip: () => void;
}) {
  const gt = useGT();
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt`Welcome`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div data-ink-welcome="" className="relative flex min-h-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron className="absolute inset-x-0 top-0 z-10" />
        <div className="relative flex min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-5 py-(--workspace-topbar-height)">
          <div className="m-auto w-full text-center">
            <h1>
              <span className="sr-only">{brandAppText(gt`Welcome to Ink Build`)}</span>
              <span aria-hidden="true">
                <InkBuildWordmark className="mx-auto" />
              </span>
            </h1>
            <div
              className="mx-auto mt-5 grid w-full max-w-68 gap-2 [@media(max-height:34rem)]:mt-3"
              aria-busy={busy}
            >
              <Button size="xl-multiline" disabled={busy} onClick={() => onSignIn("sign-up")}>
                <T>Create account</T>
              </Button>
              <Button
                size="xl-multiline"
                variant="outline"
                disabled={busy}
                onClick={() => onSignIn("sign-in")}
              >
                {gt`Sign in to Ink Account`}
              </Button>
            </div>
            <div className="mt-2 flex justify-center text-sm [@media(max-height:30rem)]:mt-0.5">
              <InlineButton tone="muted" onClick={onSkip}>
                {/* Always underlined; the span also gives the link its 44px target. */}
                <span className="flex min-h-11 items-center px-3 sm:text-base underline decoration-current/50 underline-offset-2 [@media(max-height:30rem)]:min-h-9">
                  {gt`Skip to agent setup`}
                </span>
              </InlineButton>
            </div>
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
