import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { Button, InlineButton } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { toastManager } from "../components/ui/toast";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { completeOnboarding } from "../onboarding/firstRun";
import { brandAppText, INK_UI_FEATURES } from "./features";
import { InkBuildWordmark } from "./InkLogo";
import { playDemoOnceLoaded } from "./InkProjectsHome";
import {
  copyExampleToProject,
  type InkFolderRequest,
  useInkHomeRequestHost,
  useInkProjectOpener,
  useInkStarterExamples,
} from "./useInkProjectsHome";

/** Starters a first look opens, best first: Limestone moves on its own. */
const FIRST_LOOK_STARTERS = ["frc-limestone", "pan-tilt-gimbal"] as const;

interface LookAroundFirst {
  readonly busy: boolean;
  readonly open: () => void;
}

/**
 * "Look around first": skips account and agent setup, opens the user's own copy of a moving
 * starter and plays it. Nothing until this computer's starters and connection are ready, so the
 * link never leads nowhere.
 */
function useLookAroundFirst(): LookAroundFirst | null {
  const gt = useGT();
  const { examples } = useInkStarterExamples();
  const requestHost = useInkHomeRequestHost(null);
  const { openFolder, canOpenFolder } = useInkProjectOpener();
  const [busy, setBusy] = useState(false);
  // A finished copy survives a failed open, so trying again reuses it.
  const copied = useRef<InkFolderRequest | null>(null);
  const names: Record<(typeof FIRST_LOOK_STARTERS)[number], string> = {
    "frc-limestone": gt`Limestone FRC robot`,
    "pan-tilt-gimbal": gt`Pan-tilt gimbal`,
  };
  const starter = FIRST_LOOK_STARTERS.find((id) => examples?.some((example) => example.id === id));
  if (!INK_UI_FEATURES.projectsHome || !starter || requestHost === undefined || !canOpenFolder) {
    return null;
  }
  return {
    busy,
    open: () => {
      if (busy) return;
      setBusy(true);
      void (async () => {
        const copy =
          copied.current ??
          (await copyExampleToProject({ exampleId: starter, name: names[starter], requestHost }));
        copied.current = copy;
        await openFolder(copy);
        playDemoOnceLoaded(copy.model);
        // Setup stays reachable from Settings; a failed save only shows Welcome once more.
        await completeOnboarding().catch(() => undefined);
      })().catch((error: unknown) => {
        setBusy(false);
        toastManager.add({
          type: "error",
          title: gt`Couldn’t open the starter`,
          description: error instanceof Error ? error.message : undefined,
        });
      });
    },
  };
}

/** The first-run Welcome screen, with "Look around first" when a starter can open. */
export function InkWelcome(props: {
  busy: boolean;
  onSignIn: (screenHint: "sign-up" | "sign-in") => void;
  onSkip: () => void;
}) {
  return <InkWelcomeView {...props} lookAround={useLookAroundFirst()} />;
}

export function InkWelcomeView({
  busy,
  onSignIn,
  onSkip,
  lookAround = null,
}: {
  busy: boolean;
  onSignIn: (screenHint: "sign-up" | "sign-in") => void;
  onSkip: () => void;
  lookAround?: LookAroundFirst | null;
}) {
  const gt = useGT();
  const locked = busy || lookAround?.busy === true;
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
              aria-busy={locked}
            >
              <Button size="xl-multiline" disabled={locked} onClick={() => onSignIn("sign-up")}>
                <T>Create account</T>
              </Button>
              <Button
                size="xl-multiline"
                variant="outline"
                disabled={locked}
                onClick={() => onSignIn("sign-in")}
              >
                {gt`Sign in to Ink Account`}
              </Button>
            </div>
            <div className="mt-2 flex flex-wrap justify-center text-sm [@media(max-height:30rem)]:mt-0.5">
              <InlineButton tone="muted" disabled={lookAround?.busy === true} onClick={onSkip}>
                {/* Always underlined; the span also gives the link its 44px target. */}
                <span className="flex min-h-11 items-center px-3 sm:text-base underline decoration-current/50 underline-offset-2 [@media(max-height:30rem)]:min-h-9">
                  {gt`Skip to agent setup`}
                </span>
              </InlineButton>
              {lookAround ? (
                <InlineButton
                  tone="muted"
                  data-ink-look-around=""
                  disabled={lookAround.busy}
                  onClick={lookAround.open}
                >
                  <span className="flex min-h-11 items-center px-3 sm:text-base underline decoration-current/50 underline-offset-2 [@media(max-height:30rem)]:min-h-9">
                    {lookAround.busy ? gt`Opening a starter…` : gt`Look around first`}
                  </span>
                </InlineButton>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
