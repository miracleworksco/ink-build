import * as Base64Url from "effect/encoding/Base64Url";
import { describe, expect, it } from "vite-plus/test";

import {
  buildAuthkitAuthorizeUrl,
  connectLoopbackRedirectUri,
  normalizeAuthkitDomain,
  readAuthkitIdentity,
} from "./connectAuth.ts";

const unsignedJwt = (claims: object) =>
  `${Base64Url.encode(JSON.stringify({ alg: "none" }))}.${Base64Url.encode(JSON.stringify(claims))}.`;

describe("connectAuth", () => {
  it("builds a PKCE authorize request against the AuthKit domain", () => {
    const url = new URL(
      buildAuthkitAuthorizeUrl({
        domain: "https://auth.ink.build",
        clientId: "client_123",
        redirectUri: connectLoopbackRedirectUri(34338),
        state: "state-1",
        nonce: "nonce-1",
        codeChallenge: "challenge-1",
      }),
    );

    expect(url.origin + url.pathname).toBe("https://auth.ink.build/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "client_123",
      redirect_uri: "http://127.0.0.1:34338/callback",
      response_type: "code",
      scope: "openid profile email offline_access",
      state: "state-1",
      nonce: "nonce-1",
      code_challenge: "challenge-1",
      code_challenge_method: "S256",
    });
  });

  it("accepts only an HTTPS origin as the AuthKit domain", () => {
    expect(normalizeAuthkitDomain(" https://auth.ink.build/ ")).toBe("https://auth.ink.build");
    expect(normalizeAuthkitDomain("http://auth.ink.build")).toBeNull();
    expect(normalizeAuthkitDomain("https://auth.ink.build/oauth2")).toBeNull();
  });

  it("reads display identity from an ID token", () => {
    expect(
      readAuthkitIdentity(
        unsignedJwt({ sub: "user_1", email: "a@ink.build", given_name: "Ada", family_name: "L" }),
      ),
    ).toEqual({ userId: "user_1", email: "a@ink.build", name: "Ada L", picture: null });
    expect(readAuthkitIdentity(unsignedJwt({ email: "a@ink.build" }))).toBeNull();
    expect(readAuthkitIdentity("not-a-jwt")).toBeNull();
    expect(readAuthkitIdentity(undefined)).toBeNull();
  });
});
