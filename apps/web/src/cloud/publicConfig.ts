import { normalizeAuthkitDomain } from "@t3tools/shared/connectAuth";
import type { TelemetryTier } from "@t3tools/contracts/settings";
import { makeConsent } from "@t3tools/shared/relayTracing";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

import { isHostedStaticApp } from "../hostedPairing";

export interface CloudPublicConfig {
  readonly authkitDomain: string | null;
  readonly workosClientId: string | null;
  readonly relayUrl: string | null;
  readonly relayTracing: {
    readonly tracesUrl: string | null;
    readonly tracesDataset: string | null;
    readonly tracesToken: string | null;
  };
}

export function trimNonEmpty(value: string | undefined): string | null {
  return value?.trim() || null;
}

function normalizeSecureUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function resolveConnectConfig() {
  const authkitDomain = trimNonEmpty(import.meta.env.VITE_INK_WORKOS_AUTHKIT_DOMAIN);
  const workosClientId = trimNonEmpty(import.meta.env.VITE_INK_WORKOS_CLIENT_ID);
  const relayUrl = trimNonEmpty(import.meta.env.VITE_T3CODE_RELAY_URL);

  // Keep each deployment's account identity and relay together, even with a partial override.
  if (!authkitDomain && !workosClientId && !relayUrl && typeof window !== "undefined") {
    const bundled = window.desktopBridge?.connectConfig;
    if (bundled) return bundled;
  }
  return { authkitDomain, workosClientId, relayUrl };
}

export function resolveCloudPublicConfig(): CloudPublicConfig {
  const { authkitDomain, workosClientId, relayUrl } = resolveConnectConfig();
  return {
    authkitDomain: normalizeAuthkitDomain(authkitDomain ?? ""),
    workosClientId,
    relayUrl: normalizeSecureRelayUrl(relayUrl ?? ""),
    relayTracing: {
      tracesUrl: normalizeSecureUrl(
        (import.meta.env.VITE_RELAY_OTLP_TRACES_URL as string | undefined) ?? "",
      ),
      tracesDataset: trimNonEmpty(
        import.meta.env.VITE_RELAY_OTLP_TRACES_DATASET as string | undefined,
      ),
      tracesToken: trimNonEmpty(import.meta.env.VITE_RELAY_OTLP_TRACES_TOKEN as string | undefined),
    },
  };
}

let desktopRelayTelemetry: boolean | null = null;
let serverRelayTelemetry: boolean | null = null;

// This device's telemetry choice. Unknown until it loads, and nothing is sent until then.
let clientTelemetryTier: TelemetryTier | null = null;

/** Relay traces need this device's choice and the permission of its server or desktop shell. */
export const relayTracingConsent = makeConsent(
  () =>
    clientTelemetryTier !== null &&
    clientTelemetryTier !== "off" &&
    relayTelemetryEnabled() === true,
);

export function setServerRelayTelemetry(allowed: boolean | null): void {
  serverRelayTelemetry = allowed;
  relayTracingConsent.update();
}

export function setClientTelemetryTier(tier: TelemetryTier | null): void {
  clientTelemetryTier = tier;
  relayTracingConsent.update();
}

export const getClientTelemetryTier = () => clientTelemetryTier;

// The settings store imports the connection modules, so it registers its reader here instead.
let readClientLabs: () => ReadonlyArray<string> = () => [];
export function setClientLabsReader(read: () => ReadonlyArray<string>): void {
  readClientLabs = read;
}
/** Names of the Labs toggles that are on in this browser, sent to hosts at Full only. */
export const getClientLabs = () => (clientTelemetryTier === "full" ? readClientLabs() : []);

export function relayTelemetryEnabled(): boolean | null {
  if (typeof window === "undefined") return true;
  if (window.desktopBridge) {
    desktopRelayTelemetry ??= window.desktopBridge.getRelayTelemetryEnabled();
    return desktopRelayTelemetry;
  }
  return serverRelayTelemetry ?? (isHostedStaticApp() ? true : null);
}

export function resolveRelayTracingConfig() {
  // The relay exporter is created during module initialization, so this must be synchronous.
  if (relayTelemetryEnabled() === false) {
    return null;
  }
  const { relayTracing } = resolveCloudPublicConfig();
  return relayTracing.tracesUrl && relayTracing.tracesDataset && relayTracing.tracesToken
    ? {
        tracesUrl: relayTracing.tracesUrl,
        tracesDataset: relayTracing.tracesDataset,
        tracesToken: relayTracing.tracesToken,
      }
    : null;
}

/** Ink account sign-in (WorkOS AuthKit) needs only AuthKit; it works with no Connect relay. */
export function hasInkAccountConfig(): boolean {
  const config = resolveCloudPublicConfig();
  return Boolean(config.authkitDomain && config.workosClientId);
}

/** Connect relay features: an Ink account plus a relay to link environments through. */
export function hasCloudPublicConfig(): boolean {
  return hasInkAccountConfig() && resolveCloudPublicConfig().relayUrl !== null;
}
