import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";

import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { ENVIRONMENT_RECONNECT_WARNING_GRACE_MS } from "../components/ChatView.logic";
import { Spinner } from "../components/ui/spinner";
import { isDesktopLocalConnectionTarget } from "../connection/desktopLocal";
import { clientHostEnvironmentAtom } from "../state/clientHostEnvironment";
import type { EnvironmentPresentation } from "../state/environments";
import { INK_UI_FEATURES } from "./features";

/** Heavy local builds can stall the server's event loop for a few seconds; that is not an outage. */
export const LOCAL_INK_RECONNECT_WARNING_GRACE_MS = 6_000;

export function reconnectWarningGraceMs(isLocalEnvironment: boolean, inkBranding: boolean): number {
  return inkBranding && isLocalEnvironment
    ? LOCAL_INK_RECONNECT_WARNING_GRACE_MS
    : ENVIRONMENT_RECONNECT_WARNING_GRACE_MS;
}

type CalmBanner = Partial<
  Pick<ComposerBannerStackItem, "variant" | "icon" | "title" | "description">
>;

interface InkLocalReconnect {
  readonly graceMs: number;
  readonly reconnecting: CalmBanner | null;
  readonly offline: CalmBanner | null;
}

/**
 * Ink Build's own machine reconnecting or not answering gets a longer grace and calm wording
 * instead of an offline warning; remote environments keep T3's behavior. Each banner is null
 * where T3's own wording applies.
 */
export function useInkLocalReconnect(
  activeEnvironment: EnvironmentPresentation | null,
): InkLocalReconnect {
  const gt = useGT();
  const isClientHost = useAtomValue(
    clientHostEnvironmentAtom(activeEnvironment?.environmentId ?? null),
  );
  return inkLocalReconnect(activeEnvironment, isClientHost, gt);
}

/**
 * A browser reaching an Ink Build server from another machine also connects as its primary, so
 * "local" means this machine hosts the environment, not the connection's kind.
 */
export function inkLocalReconnect(
  activeEnvironment: EnvironmentPresentation | null,
  isClientHost: boolean,
  gt: ReturnType<typeof useGT>,
): InkLocalReconnect {
  const local =
    activeEnvironment !== null &&
    (isClientHost || isDesktopLocalConnectionTarget(activeEnvironment.entry.target));
  const calm = INK_UI_FEATURES.inkBranding && local;
  const phase = activeEnvironment?.connection.phase;
  // An unsupported version is not an outage; T3's wording explains that case.
  const notAnswering = phase === "offline" || phase === "error";
  return {
    graceMs: reconnectWarningGraceMs(local, INK_UI_FEATURES.inkBranding),
    reconnecting: calm
      ? {
          variant: "default",
          icon: <Spinner size="sm" />,
          title: gt`Reconnecting to Ink Build…`,
          description: gt`Heavy builds can briefly pause the local connection. Your work is safe.`,
        }
      : null,
    offline:
      calm && notAnswering
        ? {
            variant: "warning",
            title: gt`Ink Build isn’t responding`,
            description: gt`Your files and work are safe. Reconnect once it’s running again.`,
          }
        : null,
  };
}
