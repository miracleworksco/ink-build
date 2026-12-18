import {
  authkitEndpoints,
  connectLoopbackRedirectUri,
  CONNECT_OAUTH_SCOPES,
  DEFAULT_HOSTED_APP_URL,
  normalizeAuthkitDomain,
} from "@t3tools/shared/connectAuth";
import { isRelayTracingEnabled } from "@t3tools/shared/otelEnvironment";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

declare const __T3CODE_BUILD_RELAY_URL__: string | undefined;
declare const __INK_BUILD_WORKOS_AUTHKIT_DOMAIN__: string | undefined;
declare const __INK_BUILD_WORKOS_CLIENT_ID__: string | undefined;
declare const __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_URL__: string | undefined;
declare const __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_DATASET__: string | undefined;
declare const __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_TOKEN__: string | undefined;

const CLOUD_CLI_OAUTH_LOOPBACK_PORT = 34338;
const CLOUD_CLI_OAUTH_SCOPES = CONNECT_OAUTH_SCOPES;

function validateRelayUrl(value: string) {
  const relayUrl = normalizeSecureRelayUrl(value);
  return relayUrl === null
    ? Effect.fail(
        new Config.ConfigError(
          new Schema.SchemaError(
            new SchemaIssue.InvalidValue({
              message: "Relay URL must be a secure absolute HTTPS origin.",
            }),
          ),
        ),
      )
    : Effect.succeed(relayUrl);
}

function readBuildTimeValue(value: string | undefined): string {
  return typeof value === "undefined" ? "" : value.trim();
}

function normalizeSecureUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

const buildTimeRelayUrl =
  typeof __T3CODE_BUILD_RELAY_URL__ === "undefined"
    ? ""
    : (normalizeSecureRelayUrl(__T3CODE_BUILD_RELAY_URL__) ?? "");
const buildTimeAuthkitDomain = readBuildTimeValue(
  typeof __INK_BUILD_WORKOS_AUTHKIT_DOMAIN__ === "undefined"
    ? undefined
    : __INK_BUILD_WORKOS_AUTHKIT_DOMAIN__,
);
const buildTimeWorkosClientId = readBuildTimeValue(
  typeof __INK_BUILD_WORKOS_CLIENT_ID__ === "undefined"
    ? undefined
    : __INK_BUILD_WORKOS_CLIENT_ID__,
);
const buildTimeRelayClientTracing = {
  tracesUrl: readBuildTimeValue(
    typeof __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_URL__ === "undefined"
      ? undefined
      : __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_URL__,
  ),
  tracesDataset: readBuildTimeValue(
    typeof __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_DATASET__ === "undefined"
      ? undefined
      : __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_DATASET__,
  ),
  tracesToken: readBuildTimeValue(
    typeof __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_TOKEN__ === "undefined"
      ? undefined
      : __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_TOKEN__,
  ),
} as const;

export function resolveRelayClientTracingConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fallback = buildTimeRelayClientTracing,
) {
  if (!isRelayTracingEnabled(env)) {
    return null;
  }

  const tracesUrl = env.T3CODE_RELAY_CLIENT_OTLP_TRACES_URL?.trim() || fallback.tracesUrl;
  const tracesDataset =
    env.T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET?.trim() || fallback.tracesDataset;
  const tracesToken = env.T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN?.trim() || fallback.tracesToken;
  const normalizedTracesUrl = normalizeSecureUrl(tracesUrl);
  return normalizedTracesUrl && tracesDataset && tracesToken
    ? { tracesUrl: normalizedTracesUrl, tracesDataset, tracesToken }
    : null;
}

function makeRelayUrlConfig(fallback = buildTimeRelayUrl) {
  const runtimeConfig = Config.NonEmptyString("T3CODE_RELAY_URL");
  return (fallback ? runtimeConfig.pipe(Config.withDefault(fallback)) : runtimeConfig).pipe(
    Config.mapEffect(validateRelayUrl),
  );
}

export const relayUrlConfig = makeRelayUrlConfig();

/** The hosted app, which also approves agent sign-ins on the Ink Connect address. */
export const hostedAppUrlConfig = makePublicValueConfig(
  "T3CODE_HOSTED_APP_URL",
  DEFAULT_HOSTED_APP_URL,
).pipe(Config.mapEffect(validateHostedAppUrl));

function validateHostedAppUrl(value: string) {
  try {
    const url = new URL(value);
    const isLoopbackHttp =
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
    if (
      (url.protocol !== "https:" && !isLoopbackHttp) ||
      url.pathname !== "/" ||
      url.search !== "" ||
      url.hash !== ""
    ) {
      throw new Error("invalid hosted app origin");
    }
    return Effect.succeed(url.origin);
  } catch {
    return Effect.fail(
      new Config.ConfigError(
        new Schema.SchemaError(
          new SchemaIssue.InvalidValue({
            message: "Hosted app URL must be an absolute HTTPS origin (or HTTP loopback origin).",
          }),
        ),
      ),
    );
  }
}

function makePublicValueConfig(name: string, fallback: string) {
  const runtimeConfig = Config.NonEmptyString(name);
  return (fallback ? runtimeConfig.pipe(Config.withDefault(fallback)) : runtimeConfig).pipe(
    Config.map((value) => value.trim()),
  );
}

export interface CloudCliOAuthConfig {
  readonly authkitDomain: string;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint: string;
  readonly deviceAuthorizationEndpoint: string;
  readonly clientId: string;
  readonly loopbackPort: number;
  readonly redirectUri: string;
  readonly scopes: typeof CLOUD_CLI_OAUTH_SCOPES;
}

function validateAuthkitDomain(value: string) {
  const domain = normalizeAuthkitDomain(value);
  return domain === null
    ? Effect.fail(
        new Config.ConfigError(
          new Schema.SchemaError(
            new SchemaIssue.InvalidValue({
              message: "INK_WORKOS_AUTHKIT_DOMAIN must be an HTTPS origin.",
            }),
          ),
        ),
      )
    : Effect.succeed(domain);
}

export function makeCloudCliOAuthConfig({
  authkitDomainFallback = buildTimeAuthkitDomain,
  clientIdFallback = buildTimeWorkosClientId,
}: {
  readonly authkitDomainFallback?: string;
  readonly clientIdFallback?: string;
} = {}) {
  return Config.all({
    authkitDomain: makePublicValueConfig("INK_WORKOS_AUTHKIT_DOMAIN", authkitDomainFallback).pipe(
      Config.mapEffect(validateAuthkitDomain),
    ),
    clientId: makePublicValueConfig("INK_WORKOS_CLIENT_ID", clientIdFallback),
  }).pipe(
    Config.map(({ authkitDomain, clientId }) => {
      const endpoints = authkitEndpoints(authkitDomain);
      return {
        authkitDomain,
        tokenEndpoint: endpoints.token,
        revocationEndpoint: endpoints.revoke,
        deviceAuthorizationEndpoint: endpoints.deviceAuthorization,
        clientId,
        loopbackPort: CLOUD_CLI_OAUTH_LOOPBACK_PORT,
        redirectUri: connectLoopbackRedirectUri(CLOUD_CLI_OAUTH_LOOPBACK_PORT),
        scopes: CLOUD_CLI_OAUTH_SCOPES,
      } satisfies CloudCliOAuthConfig;
    }),
  );
}

export const cloudCliOAuthConfig = makeCloudCliOAuthConfig();

export const hasCloudPublicConfig = Boolean(
  (normalizeSecureRelayUrl(process.env.T3CODE_RELAY_URL ?? "") ?? buildTimeRelayUrl) &&
  (process.env.INK_WORKOS_AUTHKIT_DOMAIN?.trim() || buildTimeAuthkitDomain) &&
  (process.env.INK_WORKOS_CLIENT_ID?.trim() || buildTimeWorkosClientId),
);

/**
 * Whether this build can sign users in to an Ink account (a WorkOS AuthKit domain and client id,
 * from the environment or baked in at build time). Release builds with sign-in reach Ink Cloud.
 */
export function hasInkAccountConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fallback: { readonly authkitDomain: string; readonly clientId: string } = {
    authkitDomain: buildTimeAuthkitDomain,
    clientId: buildTimeWorkosClientId,
  },
): boolean {
  const domain = env.INK_WORKOS_AUTHKIT_DOMAIN?.trim() || fallback.authkitDomain;
  const clientId = env.INK_WORKOS_CLIENT_ID?.trim() || fallback.clientId;
  return normalizeAuthkitDomain(domain) !== null && clientId.length > 0;
}
