import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { inkSignInFailure, startInkSignIn, useInkAccount } from "../../cloud/inkAccount";
import { hasInkAccountConfig } from "../../cloud/publicConfig";
import { isElectron } from "../../env";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings, useClientSettingsHydrationStatus } from "../../hooks/useSettings";
import { usePrimaryManagedPolicy } from "../../state/managedPolicy";
import { INK_UI_FEATURES } from "../../ink/features";
import { InkWelcome } from "../../ink/InkWelcome";
import { toastManager } from "../ui/toast";

const SKIPPED_STORAGE_KEY = "t3code:desktop-welcome-sign-in-skipped:v1";

/** Optional first-run sign-in. AuthKit offers the methods configured for this Ink account. */
export function DesktopSignInStep({
  enabled,
  children,
}: {
  // False for routes that ask for a specific part of setup, such as importing projects.
  readonly enabled: boolean;
  readonly children: (props: {
    scene: ReactNode;
    showScene: boolean;
    firstRun: boolean;
    onBack?: () => void;
  }) => ReactNode;
}) {
  const gt = useGT();
  const { isLoaded, isSignedIn } = useInkAccount();
  const hydration = useClientSettingsHydrationStatus();
  const onboardingDone = useClientSettings((settings) => settings.onboardingCompletedAt) !== null;
  const connectDenied = managedCapabilityDenial(usePrimaryManagedPolicy(), "connect") !== undefined;
  const [skipped, setSkipped] = useLocalStorage(SKIPPED_STORAGE_KEY, false, Schema.Boolean);
  // Skip works even when storage refuses the write; storing it only spares the next launch.
  const [skippedNow, setSkippedNow] = useState(false);
  const [busy, setBusy] = useState(false);

  const skippedRef = useRef(false);
  const bypassSignIn =
    !enabled ||
    !isElectron ||
    !hasInkAccountConfig() ||
    isSignedIn ||
    hydration !== "ready" ||
    onboardingDone ||
    connectDenied;
  const showSetup = bypassSignIn || skipped || skippedNow;

  const signIn = async (screenHint: "sign-up" | "sign-in") => {
    if (busy) return;
    skippedRef.current = false;
    setBusy(true);
    try {
      await startInkSignIn(undefined, { screenHint });
    } catch (error) {
      if (!skippedRef.current) {
        toastManager.add({
          type: "error",
          title: gt`Could not sign in`,
          description: inkSignInFailure(error),
        });
      }
    }
    setBusy(false);
  };

  // A direct visit to /welcome can beat settings hydration. Mounting the
  // agents step even briefly starts a provider refresh and skips the intro.
  if (enabled && isElectron && (hydration === "pending" || (!bypassSignIn && !isLoaded))) {
    return null;
  }

  return children({
    firstRun: enabled && !onboardingDone && INK_UI_FEATURES.inkBranding,
    showScene: !showSetup,
    ...(!bypassSignIn &&
      skippedNow && {
        onBack: () => {
          setSkippedNow(false);
          setSkipped(false);
        },
      }),
    scene: (
      <InkWelcome
        busy={!isLoaded || busy}
        onSignIn={(hint) => void signIn(hint)}
        onSkip={() => {
          skippedRef.current = true;
          setSkippedNow(true);
          setSkipped(true);
        }}
      />
    ),
  });
}
