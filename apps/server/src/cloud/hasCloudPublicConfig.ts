import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

declare const __T3CODE_BUILD_RELAY_URL__: string | undefined;
declare const __INK_BUILD_WORKOS_AUTHKIT_DOMAIN__: string | undefined;
declare const __INK_BUILD_WORKOS_CLIENT_ID__: string | undefined;

export function readBuildTimeValue(value: string | undefined): string {
  return typeof value === "undefined" ? "" : value.trim();
}

export const buildTimeRelayUrl =
  typeof __T3CODE_BUILD_RELAY_URL__ === "undefined"
    ? ""
    : (normalizeSecureRelayUrl(__T3CODE_BUILD_RELAY_URL__) ?? "");
export const buildTimeAuthkitDomain = readBuildTimeValue(
  typeof __INK_BUILD_WORKOS_AUTHKIT_DOMAIN__ === "undefined"
    ? undefined
    : __INK_BUILD_WORKOS_AUTHKIT_DOMAIN__,
);
export const buildTimeWorkosClientId = readBuildTimeValue(
  typeof __INK_BUILD_WORKOS_CLIENT_ID__ === "undefined"
    ? undefined
    : __INK_BUILD_WORKOS_CLIENT_ID__,
);

export const hasCloudPublicConfig = Boolean(
  (normalizeSecureRelayUrl(process.env.T3CODE_RELAY_URL ?? "") ?? buildTimeRelayUrl) &&
  (process.env.INK_WORKOS_AUTHKIT_DOMAIN?.trim() || buildTimeAuthkitDomain) &&
  (process.env.INK_WORKOS_CLIENT_ID?.trim() || buildTimeWorkosClientId),
);
