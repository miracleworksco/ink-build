import { Spinner } from "~/components/ui/spinner";
import { useNavigate } from "@tanstack/react-router";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { CircleCheckIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";
import { use, useEffect, useEffectEvent, useState, type CSSProperties } from "react";

import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import {
  primaryServerProvidersAtom,
  primaryServerProvidersIgnoringCheckedAtAtom,
} from "../../state/server";
import { getProviderUpdateSidebarPillView } from "../ProviderUpdateLaunchNotification.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

// Matches the pill's `duration-180` class.
const PROVIDER_UPDATE_PILL_EXIT_MS = 180;

const PROVIDER_UPDATE_PILL_STYLES = {
  loading:
    "bg-sidebar-control-surface text-sidebar-foreground group-has-[button[data-provider-update-main]:hover]/provider-update:bg-sidebar-row-hover",
  success:
    "bg-sidebar-control-surface text-sidebar-foreground group-has-[button[data-provider-update-main]:hover]/provider-update:bg-sidebar-row-hover",
  error:
    "bg-destructive/12 text-destructive group-has-[button[data-provider-update-main]:hover]/provider-update:bg-destructive/18",
} as const;

function latestProviderCheckedAt(
  providers: ReadonlyArray<Pick<ServerProvider, "checkedAt">>,
): string | undefined {
  return providers.reduce<string | undefined>(
    (latest, provider) =>
      latest === undefined || provider.checkedAt > latest ? provider.checkedAt : latest,
    undefined,
  );
}

// A sidebar remount must not replay a result the user already closed.
const dismissedUpdates = Atom.family((_environmentId: EnvironmentId | null) =>
  Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive),
);

export function SidebarProviderUpdatePill() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const environmentId = useAtomValue(primaryEnvironmentIdAtom);
  const registry = use(RegistryContext);
  const dismissedAtom = dismissedUpdates(environmentId);
  const dismissedKeys = useAtomValue(dismissedAtom);
  const [visibleAfterIso, setVisibleAfterIso] = useState<string | undefined>();
  // Read live check times once to seed the visibility cutoff, then ignore check-time-only pushes.
  const providers = useAtomValue(
    visibleAfterIso === undefined
      ? primaryServerProvidersAtom
      : primaryServerProvidersIgnoringCheckedAtAtom,
  );
  const effectiveVisibleAfterIso = visibleAfterIso ?? latestProviderCheckedAt(providers);
  const view = getProviderUpdateSidebarPillView(
    providers,
    {
      ...(effectiveVisibleAfterIso !== undefined
        ? { visibleAfterIso: effectiveVisibleAfterIso }
        : {}),
      dismissedKeys,
    },
    messages,
  );

  if (visibleAfterIso === undefined && effectiveVisibleAfterIso !== undefined) {
    setVisibleAfterIso(effectiveVisibleAfterIso);
  }

  const openProviderSettings = () => {
    void navigate({ to: "/settings/providers" });
  };
  // Keep only the outgoing view during its animation. The next result can change mid-exit.
  const [renderedView, setRenderedView] = useState(view);
  if (!renderedView && view) setRenderedView(view);
  const exiting = renderedView !== null && renderedView.key !== view?.key;
  const displayedView = exiting ? renderedView : view;
  const exitingKey = exiting ? renderedView.key : null;
  const dismissAfterVisibleMs = displayedView?.dismissAfterVisibleMs;
  const viewKey = displayedView?.key ?? null;
  const showDismissProgress = dismissAfterVisibleMs !== undefined && !exiting;

  const dismiss = () => {
    const keys = displayedView?.dismissKeys;
    if (keys?.length) registry.update(dismissedAtom, (previous) => new Set([...previous, ...keys]));
  };
  const exitAfterVisible = useEffectEvent((key: string) => {
    if (!exiting && viewKey === key) dismiss();
  });
  const finishExit = useEffectEvent(() => setRenderedView(view));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fallback timer that finishes the exit if the CSS transition never ends
  useEffect(() => {
    if (exitingKey === null) return;
    // A cancelled or skipped CSS transition must not keep a hidden spinner mounted.
    const timeoutId = window.setTimeout(finishExit, PROVIDER_UPDATE_PILL_EXIT_MS);
    return () => window.clearTimeout(timeoutId);
  }, [exitingKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timer that dismisses the pill after it has been visible for dismissAfterVisibleMs
  useEffect(() => {
    if (!dismissAfterVisibleMs || !viewKey) {
      return;
    }
    if (exitingKey === viewKey) {
      return;
    }
    const timeoutId = window.setTimeout(() => {
      exitAfterVisible(viewKey);
    }, dismissAfterVisibleMs);

    return () => window.clearTimeout(timeoutId);
  }, [dismissAfterVisibleMs, exitingKey, viewKey]);

  if (!displayedView) {
    return null;
  }

  return (
    <div
      className={`group/provider-update relative mx-(--sidebar-row-content-inset) flex min-h-7 shrink-0 items-center overflow-hidden rounded-lg text-2xs leading-4 font-medium transform-gpu transition-all duration-180 ease-drawer will-change-transform ${
        PROVIDER_UPDATE_PILL_STYLES[displayedView.tone]
      } ${
        exitingKey === displayedView.key
          ? "pointer-events-none translate-y-1.5 opacity-0"
          : "translate-y-0 opacity-100"
      }`}
    >
      {showDismissProgress ? (
        <div
          key={displayedView.key}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-full origin-left scale-x-0 border-r border-current/15 bg-foreground/8 inset-shadow-2xs inset-shadow-white/8 transition-transform duration-(--provider-update-pill-dismiss-ms) ease-linear starting:scale-x-100"
          style={
            {
              "--provider-update-pill-dismiss-ms": `${dismissAfterVisibleMs}ms`,
            } as CSSProperties
          }
        />
      ) : null}
      <div className="pointer-events-none absolute inset-0 rounded-lg transition-colors" />
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label={displayedView.description}
            data-provider-update-main
            className="relative z-[1] flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
            onClick={openProviderSettings}
          >
            {displayedView.tone === "loading" ? (
              <Spinner size="sm" className="shrink-0" />
            ) : displayedView.tone === "success" ? (
              <CircleCheckIcon className="size-3.5 shrink-0" />
            ) : (
              <TriangleAlertIcon className="size-3.5 shrink-0" />
            )}
            <span className="min-w-0 wrap-break-word">{displayedView.title}</span>
          </button>
        }
        label={displayedView.description}
      />
      {displayedView.dismissible && (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label={gt`Dismiss provider update notice`}
              className="relative z-[1] mr-1 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md opacity-70 outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={dismiss}
            >
              <XIcon className="size-3.5 shrink-0" />
            </button>
          }
          label={gt`Dismiss`}
        />
      )}
    </div>
  );
}
