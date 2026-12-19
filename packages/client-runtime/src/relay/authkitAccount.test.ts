// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test PKCE against an independent SHA-256.
import * as NodeCrypto from "node:crypto";

import * as Base64Url from "effect/encoding/Base64Url";
import { describe, expect, it } from "vite-plus/test";

import { createAuthkitAccount } from "./authkitAccount.ts";

const DOMAIN = "https://auth.ink.build";

const jwt = (claims: object) =>
  `${Base64Url.encode(JSON.stringify({ alg: "RS256" }))}.${Base64Url.encode(JSON.stringify(claims))}.sig`;

function harness() {
  const stored = new Map<string, string>();
  const headers: Headers[] = [];
  const requests: Array<Record<string, string>> = [];
  let clock = 1_000_000;
  let respond: (params: Record<string, string>) => Response | Promise<Response> = () =>
    new Response("{}", { status: 500 });
  const platform = {
    storage: {
      get: async (key: string) => stored.get(key) ?? null,
      set: async (key: string, value: string) => void stored.set(key, value),
      remove: async (key: string) => void stored.delete(key),
    },
    randomBytes: (length: number) => new Uint8Array(NodeCrypto.randomBytes(length)),
    sha256: async (data: Uint8Array) =>
      new Uint8Array(NodeCrypto.createHash("sha256").update(data).digest()),
    fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
      const params = Object.fromEntries(new URLSearchParams(String(init?.body)));
      headers.push(new Headers(init?.headers));
      requests.push(params);
      return respond(params);
    },
    now: () => clock,
  };
  const account = createAuthkitAccount({ domain: DOMAIN, clientId: "client_1" }, platform);
  return {
    account,
    platform,
    stored,
    requests,
    headers,
    respondWith: (next: typeof respond) => {
      respond = next;
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const tokenResponse = (input: {
  readonly sub: string;
  readonly refresh: string;
  readonly nonce?: string;
}) =>
  Response.json({
    access_token: jwt({ sub: input.sub }),
    refresh_token: input.refresh,
    id_token: jwt({ sub: input.sub, email: `${input.sub}@ink.build`, nonce: input.nonce }),
    expires_in: 300,
    token_type: "Bearer",
  });

async function signIn(h: ReturnType<typeof harness>, sub = "user_1") {
  const authorizeUrl = new URL(
    await h.account.beginSignIn({
      redirectUri: "https://app.ink.build/auth/callback",
      returnTo: "/settings",
    }),
  );
  const nonce = authorizeUrl.searchParams.get("nonce") ?? "";
  h.respondWith(() => tokenResponse({ sub, refresh: "refresh-1", nonce }));
  const callback = new URL("https://app.ink.build/auth/callback");
  callback.searchParams.set("code", "code-1");
  callback.searchParams.set("state", authorizeUrl.searchParams.get("state") ?? "");
  callback.searchParams.set("iss", DOMAIN);
  return { authorizeUrl, result: await h.account.completeSignIn(callback.toString()) };
}

describe("createAuthkitAccount", () => {
  it("preserves the requested AuthKit screen alongside PKCE", async () => {
    const h = harness();
    for (const screenHint of ["sign-up", "sign-in"] as const) {
      const url = new URL(
        await h.account.beginSignIn({ redirectUri: "t3code://app/auth/callback", screenHint }),
      );
      expect(url.searchParams.get("screen_hint")).toBe(screenHint);
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    }
  });

  it.each(["sign-in", "sign-up"] as const)(
    "restores the pending desktop %s after the renderer reloads",
    async (screenHint) => {
      const h = harness();
      const redirectUri = "inkbuild://app/auth/callback";
      const url = new URL(
        await h.account.beginSignIn({ redirectUri, screenHint, returnTo: "/#/welcome" }),
      );
      expect(url.searchParams.get("redirect_uri")).toBe(redirectUri);
      const nonce = url.searchParams.get("nonce") ?? "";
      h.respondWith(() => tokenResponse({ sub: "desktop", refresh: "refresh-1", nonce }));
      const reloaded = createAuthkitAccount(h.account.config, h.platform);
      const result = await reloaded.completeSignIn(
        `t3code://app/?code=code-1&state=${url.searchParams.get("state")}#/auth/callback`,
      );
      expect(result.returnTo).toBe("/#/welcome");
      const restored = createAuthkitAccount(h.account.config, h.platform);
      await restored.load();
      expect(restored.getState()).toMatchObject({
        _tag: "SignedIn",
        identity: { userId: "desktop" },
      });
      expect(h.requests).toHaveLength(1);
      expect(h.requests[0]).toMatchObject({
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
      });
    },
  );

  it("reports exchange failures without echoing codes, tokens or provider descriptions", async () => {
    const h = harness();
    const complete = async () => {
      const redirectUri = "inkbuild://app/auth/callback";
      const url = new URL(await h.account.beginSignIn({ redirectUri }));
      return h.account.completeSignIn(
        `t3code://app/?code=private&state=${url.searchParams.get("state")}#/auth/callback`,
      );
    };
    h.respondWith(() =>
      Response.json({ error: "invalid_grant", error_description: "private" }, { status: 400 }),
    );
    await expect(complete()).rejects.toMatchObject({
      reason: "exchange_failed",
      status: 400,
      detail: "The sign-in code expired or was already used. Sign in again. (HTTP 400)",
    });
    h.respondWith(() => {
      throw new Error("private");
    });
    await expect(complete()).rejects.toThrow("Could not reach AuthKit");
    h.respondWith(() => Response.json({ access_token: "private" }));
    await expect(complete()).rejects.toThrow("unreadable token response");
    h.respondWith(() => tokenResponse({ sub: "user", refresh: "private", nonce: "wrong" }));
    await expect(complete()).rejects.toThrow("nonce mismatch");
    expect(h.stored.has("ink-account.session")).toBe(false);
  });

  it("keeps exchange, refresh and revoke simple CORS requests without trace headers", async () => {
    const h = harness();
    await signIn(h);
    h.advance(300_000);
    await h.account.getAccessToken();
    await h.account.signOut();
    expect(h.headers).toHaveLength(3);
    for (const headers of h.headers) {
      expect([...headers.keys()].sort()).toEqual(["accept", "content-type"]);
      expect(headers.get("content-type")).toMatch(/^application\/x-www-form-urlencoded/u);
    }
  });

  it("loads for UI subscribers without a relay or a token request", async () => {
    const h = harness();
    const changed = new Promise<void>((resolve) => h.account.subscribe(resolve));
    await changed;
    expect(h.account.getState()).toEqual({ _tag: "SignedOut" });
    expect(h.requests).toHaveLength(0);
  });

  it("isolates sessions and pending sign-ins across app and issuer changes", async () => {
    const h = harness();
    await signIn(h);
    const redirectUri = "https://app.ink.build/auth/callback";
    const url = new URL(await h.account.beginSignIn({ redirectUri }));
    for (const config of [
      { domain: DOMAIN, clientId: "client_2" },
      { domain: "https://other.example", clientId: "client_1" },
    ]) {
      const other = createAuthkitAccount(config, h.platform);
      expect(await other.getAccessToken()).toBeNull();
      await expect(
        other.completeSignIn(`${redirectUri}?code=x&state=${url.searchParams.get("state")}`),
      ).rejects.toMatchObject({ reason: "state_mismatch" });
    }
    expect(h.requests).toHaveLength(1);
  });

  it("rejects a browser return after sign-out and handles cancellation without exchange", async () => {
    const h = harness();
    const redirectUri = "t3code://app/auth/callback";
    for (const cancelled of [true, false]) {
      const url = new URL(await h.account.beginSignIn({ redirectUri }));
      if (!cancelled) await h.account.signOut();
      const result = cancelled ? "error=access_denied" : "code=late";
      await expect(
        h.account.completeSignIn(
          `t3code://app/?${result}&state=${url.searchParams.get("state")}#/auth/callback`,
        ),
      ).rejects.toMatchObject({ reason: cancelled ? "denied" : "state_mismatch" });
    }
    expect(h.requests).toHaveLength(0);
  });

  it("signs in with PKCE and emits the account once loaded", async () => {
    const h = harness();
    const emitted: Array<string | null> = [];
    h.account.addListener((accountId) => emitted.push(accountId));
    await h.account.load();

    const { authorizeUrl, result } = await signIn(h);
    expect(result).toEqual({ returnTo: "/settings" });
    expect(h.requests[0]).toMatchObject({
      grant_type: "authorization_code",
      code: "code-1",
      client_id: "client_1",
      redirect_uri: "https://app.ink.build/auth/callback",
    });
    const challenge = Base64Url.encode(
      new Uint8Array(
        NodeCrypto.createHash("sha256")
          .update(h.requests[0]?.code_verifier ?? "")
          .digest(),
      ),
    );
    expect(authorizeUrl.searchParams.get("code_challenge")).toBe(challenge);
    expect(h.account.getState()).toEqual({
      _tag: "SignedIn",
      identity: { userId: "user_1", email: "user_1@ink.build", name: null, picture: null },
    });
    expect(emitted).toEqual([null, "user_1"]);
  });

  it("rejects a callback whose state does not match, and a replayed callback", async () => {
    const h = harness();
    await h.account.load();
    await signIn(h);
    await expect(
      h.account.completeSignIn("https://app.ink.build/auth/callback?code=x&state=y"),
    ).rejects.toMatchObject({ _tag: "AuthkitSignInError", reason: "state_mismatch" });
  });

  it("refreshes near expiry, keeps the rotated refresh token, and restores it on reload", async () => {
    const h = harness();
    await signIn(h);
    const first = await h.account.getAccessToken();
    expect(h.requests).toHaveLength(1);

    h.advance(300_000);
    h.respondWith(() => tokenResponse({ sub: "user_1", refresh: "refresh-2" }));
    const [a, b] = await Promise.all([h.account.getAccessToken(), h.account.getAccessToken()]);
    expect(a).toBe(b);
    expect(h.requests).toHaveLength(2);
    expect(h.requests[1]).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "refresh-1",
    });
    expect(a).not.toBeNull();
    expect(first).not.toBeNull();

    const reloaded = createAuthkitAccount(
      { domain: DOMAIN, clientId: "client_1" },
      {
        storage: {
          get: async (key) => h.stored.get(key) ?? null,
          set: async () => undefined,
          remove: async () => undefined,
        },
        randomBytes: () => new Uint8Array(16),
        sha256: async () => new Uint8Array(32),
      },
    );
    await reloaded.load();
    expect(reloaded.getState()).toMatchObject({ _tag: "SignedIn" });
  });

  it("signs out when the refresh token is rejected, but not when AuthKit is unreachable", async () => {
    const h = harness();
    await signIn(h);
    h.advance(300_000);
    h.respondWith(() => new Response("bad gateway", { status: 502 }));
    await expect(h.account.getAccessToken()).rejects.toMatchObject({
      _tag: "AuthkitTokenRefreshError",
    });
    expect(h.account.getState()._tag).toBe("SignedIn");

    for (const status of [429, 408]) {
      h.respondWith(() => Response.json({ error: "slow_down" }, { status }));
      await expect(h.account.getAccessToken()).rejects.toMatchObject({
        _tag: "AuthkitTokenRefreshError",
      });
      expect(h.account.getState()._tag).toBe("SignedIn");
      expect(h.stored.has("ink-account.session")).toBe(true);
    }

    h.respondWith(() => Response.json({ error: "invalid_grant" }, { status: 400 }));
    expect(await h.account.getAccessToken()).toBeNull();
    expect(h.account.getState()).toEqual({ _tag: "SignedOut" });
    expect(h.stored.has("ink-account.session")).toBe(false);
  });

  it("does not let a refresh in flight resurrect a session signed out meanwhile", async () => {
    const h = harness();
    await signIn(h);
    h.advance(300_000);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requested: () => void = () => undefined;
    const refreshRequested = new Promise<void>((resolve) => {
      requested = resolve;
    });
    h.respondWith((params) => {
      if (params.grant_type !== "refresh_token") return new Response(null, { status: 200 });
      requested();
      return held.then(() => tokenResponse({ sub: "user_1", refresh: "refresh-2" }));
    });
    const fetchHeld = h.account.getAccessToken();
    await refreshRequested;
    await h.account.signOut();
    release();
    expect(await fetchHeld).toBeNull();
    expect(h.account.getState()).toEqual({ _tag: "SignedOut" });
    expect(h.stored.has("ink-account.session")).toBe(false);
  });

  it("adopts a session another tab already refreshed instead of refreshing again", async () => {
    const h = harness();
    await signIn(h);
    h.advance(300_000);
    const mine = h.stored.get("ink-account.session") ?? "";
    h.stored.set(
      "ink-account.session",
      mine
        .replace('"refreshToken":"refresh-1"', '"refreshToken":"refresh-other-tab"')
        .replace(/"expiresAtMs":\d+/, `"expiresAtMs":${1_000_000 + 900_000}`),
    );
    const requestsBefore = h.requests.length;
    expect(await h.account.getAccessToken()).not.toBeNull();
    expect(h.requests).toHaveLength(requestsBefore);
  });

  it("forces the AuthKit login screen after an explicit sign-out, once", async () => {
    const h = harness();
    await signIn(h);
    const begin = (forceLogin = false) =>
      h.account
        .beginSignIn({ redirectUri: "https://app.ink.build/auth/callback", forceLogin })
        .then((url) => new URL(url).searchParams.get("prompt"));
    expect(await begin()).toBeNull();
    expect(await begin(true)).toBe("login");
    h.respondWith(() => new Response(null, { status: 200 }));
    await h.account.signOut();
    expect(await begin()).toBe("login");
    await signIn(h);
    expect(await begin()).toBeNull();
  });

  it("revokes the refresh token on sign-out", async () => {
    const h = harness();
    await signIn(h);
    h.respondWith(() => new Response(null, { status: 200 }));
    await h.account.signOut();
    expect(h.requests.at(-1)).toEqual({
      token: "refresh-1",
      token_type_hint: "refresh_token",
      client_id: "client_1",
    });
    expect(h.account.getState()).toEqual({ _tag: "SignedOut" });
  });
});
