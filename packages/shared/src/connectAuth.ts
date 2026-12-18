import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { normalizeSecureRelayUrl } from "./relayUrl.ts";

export const DEFAULT_HOSTED_APP_URL = "https://app.ink.build";

export const CONNECT_OAUTH_SCOPES = ["openid", "profile", "email", "offline_access"] as const;

/** Browser and desktop sign-ins return here; register `<origin>/auth/callback` on the AuthKit app. */
export const AUTHKIT_CALLBACK_PATH = "/auth/callback";

const CONNECT_LOOPBACK_CALLBACK_PATH = "/callback";

/** Accepts only an HTTPS origin, since the domain is both the token issuer and the JWKS host. */
export function normalizeAuthkitDomain(value: string): string | null {
  return normalizeSecureRelayUrl(value);
}

export interface AuthkitEndpoints {
  readonly issuer: string;
  readonly authorize: string;
  readonly token: string;
  readonly deviceAuthorization: string;
  readonly revoke: string;
  readonly jwks: string;
}

export function authkitEndpoints(domain: string): AuthkitEndpoints {
  return {
    issuer: domain,
    authorize: `${domain}/oauth2/authorize`,
    token: `${domain}/oauth2/token`,
    deviceAuthorization: `${domain}/oauth2/device_authorization`,
    revoke: `${domain}/oauth2/revoke`,
    jwks: `${domain}/oauth2/jwks`,
  };
}

/** Must match the loopback redirect URI registered on the AuthKit application. */
export function connectLoopbackRedirectUri(port: number): string {
  return `http://127.0.0.1:${port}${CONNECT_LOOPBACK_CALLBACK_PATH}`;
}

export function buildAuthkitAuthorizeUrl(input: {
  readonly domain: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly nonce: string;
  readonly codeChallenge: string;
  readonly scopes?: ReadonlyArray<string>;
  /** Asks AuthKit to re-authenticate instead of reusing its browser session (OIDC `prompt=login`). */
  readonly forceLogin?: boolean;
  readonly screenHint?: "sign-up" | "sign-in";
}): string {
  const url = new URL(authkitEndpoints(input.domain).authorize);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", (input.scopes ?? CONNECT_OAUTH_SCOPES).join(" "));
  url.searchParams.set("state", input.state);
  url.searchParams.set("nonce", input.nonce);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (input.screenHint) url.searchParams.set("screen_hint", input.screenHint);
  if (input.forceLogin) url.searchParams.set("prompt", "login");
  return url.toString();
}

export const AuthkitTokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  id_token: Schema.optional(Schema.String),
  expires_in: Schema.Number,
  token_type: Schema.String,
});
export type AuthkitTokenResponse = typeof AuthkitTokenResponse.Type;

export const AuthkitOAuthError = Schema.Struct({
  error: Schema.String,
  error_description: Schema.optional(Schema.String),
});

export interface AuthkitIdentity {
  readonly userId: string;
  readonly email: string | null;
  readonly name: string | null;
  readonly picture: string | null;
}

const IdentityClaimsJson = Schema.fromJsonString(
  Schema.Struct({
    sub: Schema.String,
    email: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
    given_name: Schema.optional(Schema.String),
    family_name: Schema.optional(Schema.String),
    picture: Schema.optional(Schema.String),
  }),
);
const decodeIdentityClaimsJson = Schema.decodeUnknownOption(IdentityClaimsJson);

/**
 * Reads display identity from an ID or access token without verifying it. Use it only for
 * display; the relay verifies every token it authorizes.
 */
export function readAuthkitIdentity(token: string | undefined): AuthkitIdentity | null {
  const payload = token?.split(".")[1];
  if (!payload) return null;
  const decoded = Base64Url.decodeString(payload);
  if (decoded._tag !== "Success") return null;
  const claims = decodeIdentityClaimsJson(decoded.success);
  if (Option.isNone(claims) || claims.value.sub.length === 0) return null;
  const { sub, email, name, given_name, family_name, picture } = claims.value;
  const fullName = name ?? ([given_name, family_name].filter(Boolean).join(" ") || null);
  return {
    userId: sub,
    email: email ?? null,
    name: fullName,
    picture: picture ?? null,
  };
}
