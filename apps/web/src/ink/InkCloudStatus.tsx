import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useLocale } from "gt-react";
import { useEffect, useState } from "react";

import { useInkAccount } from "../cloud/inkAccount";
import { hasInkAccountConfig } from "../cloud/publicConfig";
import { useInkSignIn } from "../components/account/useInkSignIn";
import { Button } from "../components/ui/button";
import { RefreshIcon } from "../components/ui/refresh-icon";
import { Badge } from "../components/ui/badge";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useInkRequestHost } from "./useInkRequestHost";
import { inkApiTarget } from "./inkApi";
import { fetchInkCloudStatus, type InkCloudStatusPayload } from "./inkDiagnostics";

function useInkCloudStatus(environmentId: EnvironmentId | null | undefined, signedIn: boolean) {
  const [request, setRequest] = useState(signedIn ? 1 : 0);
  const [result, setResult] = useState<{ request: number; status: InkCloudStatusPayload | null }>({
    request: 0,
    status: null,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load once per signed-in account and host, then on explicit refresh
  useEffect(() => {
    if (!request || environmentId === undefined) return;
    let cancelled = false;
    void fetchInkCloudStatus(inkApiTarget(environmentId)).then((status) => {
      if (!cancelled) setResult({ request, status });
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, request]);
  return {
    status: result.status,
    loading: request !== result.request,
    failed: result.request > 0 && result.status === null,
    refresh: () => setRequest((value) => value + 1),
  };
}

function formatPercent(value: number, locale: string, digits = 2) {
  if (value > 0 && value < 0.01) return `<${(0.01).toLocaleString(locale)}`;
  if (value < 100 && value > 99.99) return `>${(99.99).toLocaleString(locale)}`;
  return value.toLocaleString(locale, {
    maximumFractionDigits: value < 1 || value > 99 ? 2 : digits,
  });
}

function useInkCloudDetail(status: InkCloudStatusPayload | null) {
  const gt = useGT();
  const locale = useLocale();
  if (!status || status.status !== "ready") return null;
  const balance = status.balance;
  const limit = balance?.weeklyLimitMicros;
  const share = (micros: number | null | undefined) =>
    micros != null &&
    Number.isSafeInteger(micros) &&
    micros >= 0 &&
    limit != null &&
    Number.isSafeInteger(limit) &&
    limit > 0
      ? (100 * micros) / limit
      : null;
  const available = share(balance?.availableMicros);
  const held = share(balance?.heldMicros);
  // Older hosts rounded the percentage to tenths, even when the raw balance was positive.
  const remaining = share(balance?.remainingMicros) ?? balance?.remainingPercent;
  const percent =
    remaining != null && Number.isFinite(remaining) && remaining >= 0
      ? formatPercent(remaining, locale, 0)
      : null;
  const plan = balance?.plan;
  const planLabel =
    plan && /^(free|pro|max)$/.test(plan) ? plan.charAt(0).toUpperCase() + plan.slice(1) : plan;
  const parts = [
    available !== null
      ? gt`${{ percent: formatPercent(available, locale) }}% of weekly limit available`
      : (balance?.summary ?? (percent !== null ? gt`${{ percent }}% weekly limit left` : null)),
    held !== null && held > 0
      ? gt`${{ percent: formatPercent(held, locale) }}% reserved for active jobs`
      : null,
    status.authSource === "api-key" ? planLabel : null,
    status.authSource === "api-key" ? gt`Host API key` : null,
  ].filter((part): part is string => Boolean(part));
  if (parts.length === 0 && typeof status.latencyMs === "number") {
    parts.push(gt`${{ ms: status.latencyMs }} ms`);
  }
  const value = available ?? (percent !== null ? remaining : null);
  const primaryWidth = value == null ? null : Math.min(100, value);
  const heldWidth = available !== null && held ? Math.min(Math.max(0, 100 - available), held) : 0;
  const reset = balance?.resetsAt ? new Date(balance.resetsAt) : null;
  return {
    plan: status.authSource === "api-key" ? null : planLabel,
    summary: parts.join(" · "),
    primaryWidth,
    heldWidth,
    reset:
      reset && Number.isFinite(reset.getTime())
        ? reset.toLocaleString(locale, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })
        : null,
  };
}

/** Connected / Sign-in expired / Unavailable; nothing for the quiet signed-out and off states. */
function InkCloudStatusBadge({ status }: { readonly status: InkCloudStatusPayload }) {
  const gt = useGT();
  if (status.status === "ready") {
    return (
      <Badge variant="success" size="sm">
        {gt`Connected`}
      </Badge>
    );
  }
  if (status.status === "unauthorized") {
    return (
      <Badge variant="warning" size="sm">
        {gt`Sign-in expired`}
      </Badge>
    );
  }
  if (status.status === "unreachable" || status.status === "error") {
    const badge = (
      <Badge variant="error" size="sm">
        {gt`Unavailable`}
      </Badge>
    );
    return status.error ? <SharedTooltipTrigger label={status.error} render={badge} /> : badge;
  }
  return null;
}

/** Account surfaces use this device. Compute can also check a selected host's API key. */
export function InkCloudStatus({
  environmentId = null,
  compute = false,
}: {
  environmentId?: EnvironmentId | null;
  compute?: boolean;
}) {
  const { isLoaded, isSignedIn, userId } = useInkAccount();
  const host = useInkRequestHost(environmentId);
  if (!isLoaded || (!compute && !hasInkAccountConfig())) return null;
  return (
    <CloudBalance
      key={JSON.stringify([host, userId, isSignedIn])}
      environmentId={host}
      signedIn={isSignedIn}
      compute={compute}
    />
  );
}

function CloudBalance({
  environmentId,
  signedIn,
  compute,
}: {
  environmentId: EnvironmentId | null | undefined;
  signedIn: boolean;
  compute: boolean;
}) {
  const gt = useGT();
  const { status, refresh, loading, failed } = useInkCloudStatus(environmentId, signedIn);
  const detail = useInkCloudDetail(status);
  const { signIn, startingSignIn } = useInkSignIn();
  const canSignIn = hasInkAccountConfig();
  const signedOut = status?.status === "signed-out" || (!status && !signedIn);
  const expired = status?.status === "unauthorized" && status.authSource !== "api-key";
  const description = failed
    ? gt`Couldn't reach Ink Cloud right now.`
    : status?.status === "ready"
      ? detail?.summary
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
    <div className="space-y-2.5 px-3 py-3 sm:px-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">{gt`Ink Cloud`}</h3>
        {detail?.plan ? <Badge variant="secondary">{detail.plan}</Badge> : null}
        {status && (compute || status.status !== "ready") ? (
          <InkCloudStatusBadge status={status} />
        ) : null}
        <div className="ms-auto flex flex-wrap items-center gap-2">
          {canSignIn && (signedOut || expired) ? (
            <Button size="sm" disabled={startingSignIn} onClick={signIn}>
              {compute ? gt`Sign in` : gt`Sign in to Ink Account`}
            </Button>
          ) : null}
          {compute || signedIn ? (
            <SharedTooltipTrigger
              label={gt`Refresh Ink Cloud status`}
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={gt`Refresh Ink Cloud status`}
                  disabled={loading}
                  onClick={refresh}
                >
                  <RefreshIcon refreshing={loading} />
                </Button>
              }
            />
          ) : null}
        </div>
      </div>
      {detail?.primaryWidth != null ? (
        <div
          role="progressbar"
          aria-label={gt`Weekly limit remaining`}
          aria-valuenow={detail.primaryWidth}
          aria-valuetext={detail.summary}
          className="flex h-1.5 overflow-hidden rounded-full bg-foreground/10"
        >
          <div className="shrink-0 bg-primary" style={{ width: `${detail.primaryWidth}%` }} />
          {detail.heldWidth > 0 ? (
            <div className="shrink-0 bg-warning" style={{ width: `${detail.heldWidth}%` }} />
          ) : null}
        </div>
      ) : null}
      {description || detail?.reset ? (
        <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
          <span>{description}</span>
          {detail?.reset ? <span>{gt`Resets ${{ date: detail.reset }}`}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
