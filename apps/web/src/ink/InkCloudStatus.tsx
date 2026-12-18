import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import { useState } from "react";

import { Badge } from "../components/ui/badge";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { inkApiTarget } from "./inkApi";
import { fetchInkCloudStatus, type InkCloudStatusPayload } from "./inkDiagnostics";

/** Refresh only on request. Opening Settings must never contact Cloud. */
export function useInkCloudStatus(environmentId: EnvironmentId | null) {
  const [status, setStatus] = useState<InkCloudStatusPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const refresh = async () => {
    setLoading(true);
    const result = await fetchInkCloudStatus(inkApiTarget(environmentId));
    setStatus(result);
    setFailed(result === null);
    setLoading(false);
  };
  return { status, loading, failed, refresh };
}

function formatPercent(value: number, locale: string, digits = 2) {
  if (value > 0 && value < 0.01) return `<${(0.01).toLocaleString(locale)}`;
  if (value < 100 && value > 99.99) return `>${(99.99).toLocaleString(locale)}`;
  return value.toLocaleString(locale, {
    maximumFractionDigits: value < 1 || value > 99 ? 2 : digits,
  });
}

/** Plain-English balance and auth detail for a connected Ink Cloud, or null when there is none. */
export function useInkCloudDetail(status: InkCloudStatusPayload | null): string | null {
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
  const parts = [
    available !== null
      ? gt`${{ percent: formatPercent(available, locale) }}% of weekly limit available`
      : (balance?.summary ?? (percent !== null ? gt`${{ percent }}% weekly limit left` : null)),
    held !== null && held > 0
      ? gt`${{ percent: formatPercent(held, locale) }}% reserved for active jobs`
      : null,
    plan && /^(free|pro|max)$/.test(plan) ? plan.charAt(0).toUpperCase() + plan.slice(1) : plan,
    status.authSource === "api-key" ? gt`Host API key` : null,
  ].filter((part): part is string => Boolean(part));
  if (parts.length === 0 && typeof status.latencyMs === "number") {
    parts.push(gt`${{ ms: status.latencyMs }} ms`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Connected / Sign-in expired / Unavailable; nothing for the quiet signed-out and off states. */
export function InkCloudStatusBadge({ status }: { readonly status: InkCloudStatusPayload }) {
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
