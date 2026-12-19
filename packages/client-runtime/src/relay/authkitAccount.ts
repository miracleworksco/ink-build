import {
  authkitEndpoints,
  type AuthkitIdentity,
  AuthkitOAuthError,
  AuthkitTokenResponse,
  buildAuthkitAuthorizeUrl,
  readAuthkitIdentity,
} from "@t3tools/shared/connectAuth";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { CloudAccountSource } from "./cloudAccountService.ts";

export interface AuthkitAccountConfig {
  readonly domain: string;
  readonly clientId: string;
}

/** Persistent key-value storage. Mobile clients back it with the keychain. */
export interface AuthkitAccountStorage {
  readonly get: (key: string) => Promise<string | null>;
  readonly set: (key: string, value: string) => Promise<void>;
  readonly remove: (key: string) => Promise<void>;
}

export interface AuthkitAccountPlatform {
  readonly storage: AuthkitAccountStorage;
  readonly randomBytes: (length: number) => Uint8Array;
  readonly sha256: (data: Uint8Array) => Promise<Uint8Array>;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
}

export type AuthkitAccountState =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "SignedOut" }
  | { readonly _tag: "SignedIn"; readonly identity: AuthkitIdentity };

export class AuthkitSignInError extends Schema.TaggedError<AuthkitSignInError>()(
  "AuthkitSignInError",
  {
    reason: Schema.Literals(["state_mismatch", "denied", "exchange_failed"]),
    detail: Schema.optional(Schema.String),
    status: Schema.optional(Schema.Number),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "state_mismatch":
        return "This sign-in link expired or was already used. Sign in again.";
      case "denied":
        return this.detail ? `Sign-in was cancelled: ${this.detail}` : "Sign-in was cancelled.";
      case "exchange_failed":
        return this.detail
          ? `Could not finish signing in: ${this.detail}`
          : "Could not finish signing in.";
    }
  }
}

export const isAuthkitSignInError = Schema.is(AuthkitSignInError);

export class AuthkitTokenRefreshError extends Schema.TaggedError<AuthkitTokenRefreshError>()(
  "AuthkitTokenRefreshError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not refresh the Ink account session.";
  }
}

export interface AuthkitAccount extends CloudAccountSource {
  readonly config: AuthkitAccountConfig;
  readonly getState: () => AuthkitAccountState;
  /** Notifies on every state change and token refresh. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Restores a stored session. Later calls share the first load. */
  readonly load: () => Promise<void>;
  /**
   * Saves a PKCE request and returns the AuthKit authorize URL to open. `forceLogin` asks AuthKit to
   * re-authenticate instead of reusing its browser session; it is implied after an explicit sign-out.
   */
  readonly beginSignIn: (input: {
    readonly redirectUri: string;
    readonly returnTo?: string;
    readonly forceLogin?: boolean;
    readonly screenHint?: "sign-up" | "sign-in";
  }) => Promise<string>;
  /** Finishes a sign-in from the redirect URL. Resolves to the saved `returnTo`. */
  readonly completeSignIn: (callbackUrl: string) => Promise<{ readonly returnTo: string | null }>;
  /** A current access token, refreshed when it is close to expiring; null when signed out. */
  readonly getAccessToken: () => Promise<string | null>;
  readonly signOut: () => Promise<void>;
  /** Re-reads the stored session after another tab or window changed it. */
  readonly syncFromStorage: () => Promise<void>;
}

/** Storage key of the session, for clients that watch storage written by other tabs. */
export const AUTHKIT_SESSION_STORAGE_KEY = "ink-account.session";

const SESSION_KEY = AUTHKIT_SESSION_STORAGE_KEY;
const PENDING_KEY = "ink-account.pending-sign-in";
// Set by an explicit sign-out so the next sign-in can pick another account.
const FORCE_LOGIN_KEY = "ink-account.force-login";
const TOKEN_REQUEST_TIMEOUT = "15 seconds";
const ACCESS_TOKEN_REFRESH_EARLY_MS = 60_000;
const PENDING_SIGN_IN_TTL_MS = 15 * 60_000;

// A desktop upgrade can switch AuthKit environments without changing renderer storage.
const application = { domain: Schema.String, clientId: Schema.String };
const StoredSession = Schema.Struct({
  ...application,
  accessToken: Schema.String,
  refreshToken: Schema.String,
  expiresAtMs: Schema.Number,
  userId: Schema.String,
  email: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  picture: Schema.NullOr(Schema.String),
});
type StoredSession = typeof StoredSession.Type;
const StoredSessionJson = Schema.fromJsonString(StoredSession);
const decodeStoredSession = Schema.decodeUnknownOption(StoredSessionJson);
const encodeStoredSession = Schema.encodeSync(StoredSessionJson);

const PendingSignIn = Schema.Struct({
  ...application,
  state: Schema.String,
  verifier: Schema.String,
  nonce: Schema.String,
  redirectUri: Schema.String,
  returnTo: Schema.NullOr(Schema.String),
  createdAtMs: Schema.Number,
});
const PendingSignInJson = Schema.fromJsonString(PendingSignIn);
const decodePendingSignIn = Schema.decodeUnknownOption(PendingSignInJson);
const encodePendingSignIn = Schema.encodeSync(PendingSignInJson);

const decodeTokenResponse = Schema.decodeUnknownOption(AuthkitTokenResponse);
const decodeOAuthError = Schema.decodeUnknownOption(AuthkitOAuthError);

const NonceClaim = Schema.fromJsonString(Schema.Struct({ nonce: Schema.optional(Schema.String) }));
const decodeNonceClaim = Schema.decodeUnknownOption(NonceClaim);

function idTokenNonce(idToken: string): string | undefined {
  const payload = idToken.split(".")[1];
  if (!payload) return undefined;
  const decoded = Base64Url.decodeString(payload);
  if (decoded._tag !== "Success") return undefined;
  return Option.getOrUndefined(decodeNonceClaim(decoded.success))?.nonce;
}

class TokenEndpointRejected extends Schema.TaggedError<TokenEndpointRejected>()(
  "TokenEndpointRejected",
  {
    status: Schema.Number,
    code: Schema.NullOr(Schema.String),
    description: Schema.NullOr(Schema.String),
  },
) {
  override get message(): string {
    return this.description ?? this.code ?? `HTTP ${this.status}`;
  }
}
const isTokenEndpointRejected = Schema.is(TokenEndpointRejected);

// OAuth descriptions and callback parameters can contain credentials. Only
// known protocol errors and our own fixed messages reach diagnostics.
const oauthDiagnostics = new Map([
  ["access_denied", "Access was denied."],
  ["invalid_grant", "The sign-in code expired or was already used. Sign in again."],
  ["invalid_client", "AuthKit did not recognize this app."],
  ["unauthorized_client", "AuthKit did not recognize this app."],
  ["invalid_request", "AuthKit rejected the sign-in request."],
  ["temporarily_unavailable", "AuthKit is temporarily unavailable. Try again."],
  ["server_error", "AuthKit is temporarily unavailable. Try again."],
]);

export function createAuthkitAccount(
  config: AuthkitAccountConfig,
  platform: AuthkitAccountPlatform,
): AuthkitAccount {
  const endpoints = authkitEndpoints(config.domain);
  const httpLayer = platform.fetch
    ? FetchHttpClient.layer.pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, platform.fetch)),
      )
    : FetchHttpClient.layer;
  // Resolves with the status and parsed body; rejects only when AuthKit is unreachable.
  const postForm = (url: string, params: Record<string, string>) =>
    Effect.runPromise(
      HttpClient.HttpClient.pipe(
        Effect.flatMap((client) =>
          client.execute(
            HttpClientRequest.post(url).pipe(
              HttpClientRequest.acceptJson,
              HttpClientRequest.bodyUrlParams(params),
            ),
          ),
        ),
        Effect.flatMap((response) =>
          response.json.pipe(
            Effect.orElseSucceed((): unknown => null),
            Effect.map((body) => ({ status: response.status, body })),
          ),
        ),
        // A hung request would otherwise hold `refreshing` forever; timing out aborts the fetch.
        Effect.timeout(TOKEN_REQUEST_TIMEOUT),
        // AuthKit accepts a simple form POST. Trace headers would force a
        // CORS preflight that the token and revocation endpoints reject.
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.provide(httpLayer),
      ),
    );
  const now = platform.now ?? Date.now;
  const listeners = new Set<() => void>();
  const accountListeners = new Set<(accountId: string | null) => void>();
  let state: AuthkitAccountState = { _tag: "Loading" };
  let session: StoredSession | null = null;
  let loading: Promise<void> | null = null;
  let refreshing: Promise<StoredSession | null> | null = null;
  // Bumped whenever the session is replaced outside a refresh, so a refresh in flight cannot
  // resurrect a session that was signed out or swapped meanwhile.
  let generation = 0;

  const notify = () => {
    for (const listener of listeners) listener();
    if (state._tag === "Loading") return;
    const accountId = session?.userId ?? null;
    for (const listener of accountListeners) listener(accountId);
  };

  const setSession = (next: StoredSession | null) => {
    session = next;
    state =
      next === null
        ? { _tag: "SignedOut" }
        : {
            _tag: "SignedIn",
            identity: {
              userId: next.userId,
              email: next.email,
              name: next.name,
              picture: next.picture,
            },
          };
    notify();
  };

  const matchesApplication = (value: AuthkitAccountConfig) =>
    value.domain === config.domain && value.clientId === config.clientId;

  const readStoredSession = async (): Promise<StoredSession | null> => {
    const stored = Option.getOrNull(decodeStoredSession(await platform.storage.get(SESSION_KEY)));
    return stored && matchesApplication(stored) ? stored : null;
  };

  const persistSession = async (next: StoredSession | null) => {
    if (next === null) await platform.storage.remove(SESSION_KEY);
    else await platform.storage.set(SESSION_KEY, encodeStoredSession(next));
    setSession(next);
  };

  const requestTokens = async (params: Record<string, string>) => {
    const { status, body } = await postForm(endpoints.token, params);
    if (status < 200 || status >= 300) {
      const error = Option.getOrNull(decodeOAuthError(body));
      throw new TokenEndpointRejected({
        status,
        code: error?.error ?? null,
        description: error?.error_description ?? null,
      });
    }
    const tokens = Option.getOrNull(decodeTokenResponse(body));
    if (tokens === null) {
      throw new AuthkitSignInError({
        reason: "exchange_failed",
        status,
        detail: "AuthKit returned an unreadable token response.",
      });
    }
    return tokens;
  };

  const sessionFromTokens = (
    tokens: AuthkitTokenResponse,
    previous: StoredSession | null,
  ): StoredSession => {
    const access = readAuthkitIdentity(tokens.access_token);
    const profile = readAuthkitIdentity(tokens.id_token);
    const userId = access?.userId ?? profile?.userId;
    if (!userId)
      throw new AuthkitSignInError({
        reason: "exchange_failed",
        detail: "AuthKit returned a token without a subject.",
      });
    const sameUser = previous?.userId === userId;
    return {
      ...config,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? previous?.refreshToken ?? "",
      expiresAtMs: now() + tokens.expires_in * 1_000,
      userId,
      email: profile?.email ?? access?.email ?? (sameUser ? previous.email : null),
      name: profile?.name ?? access?.name ?? (sameUser ? previous.name : null),
      picture: profile?.picture ?? access?.picture ?? (sameUser ? previous.picture : null),
    };
  };

  const refresh = async (current: StoredSession): Promise<StoredSession | null> => {
    const started = generation;
    const superseded = () => generation !== started;
    // Another tab or window may already have rotated the refresh token; adopt its session.
    const stored = await readStoredSession().catch(() => null);
    if (superseded()) return session;
    if (
      stored &&
      stored.refreshToken !== current.refreshToken &&
      stored.expiresAtMs - ACCESS_TOKEN_REFRESH_EARLY_MS > now()
    ) {
      setSession(stored);
      return stored;
    }
    if (!current.refreshToken) {
      await persistSession(null);
      return null;
    }
    try {
      const tokens = await requestTokens({
        grant_type: "refresh_token",
        refresh_token: current.refreshToken,
        client_id: config.clientId,
      });
      if (superseded()) return session;
      const next = sessionFromTokens(tokens, current);
      await persistSession(next);
      return next;
    } catch (cause) {
      if (superseded()) return session;
      // Rate limits, timeouts, outages, and network errors say nothing about the session.
      if (
        !isTokenEndpointRejected(cause) ||
        cause.status >= 500 ||
        cause.status === 429 ||
        cause.status === 408
      ) {
        throw new AuthkitTokenRefreshError({ cause });
      }
      // Public clients rotate refresh tokens; another tab or window may have rotated this one.
      const latest = await readStoredSession();
      if (superseded()) return session;
      if (latest && latest.refreshToken !== current.refreshToken) {
        setSession(latest);
        return latest;
      }
      await persistSession(null);
      return null;
    }
  };

  const load = () =>
    (loading ??= readStoredSession().then(
      (stored) => setSession(stored),
      () => setSession(null),
    ));

  const getAccessToken = async (): Promise<string | null> => {
    await load();
    const current = session;
    if (current === null) return null;
    if (current.expiresAtMs - ACCESS_TOKEN_REFRESH_EARLY_MS > now()) return current.accessToken;
    refreshing ??= refresh(current).finally(() => {
      refreshing = null;
    });
    return (await refreshing)?.accessToken ?? null;
  };

  const randomToken = (length: number) => Base64Url.encode(platform.randomBytes(length));

  const beginSignIn: AuthkitAccount["beginSignIn"] = async (input) => {
    const forceLogin =
      input.forceLogin === true || (await platform.storage.get(FORCE_LOGIN_KEY)) !== null;
    const verifier = randomToken(32);
    const challenge = Base64Url.encode(await platform.sha256(new TextEncoder().encode(verifier)));
    const pending = {
      ...config,
      state: randomToken(16),
      verifier,
      nonce: randomToken(16),
      redirectUri: input.redirectUri,
      returnTo: input.returnTo ?? null,
      createdAtMs: now(),
    };
    await platform.storage.set(PENDING_KEY, encodePendingSignIn(pending));
    return buildAuthkitAuthorizeUrl({
      domain: config.domain,
      clientId: config.clientId,
      redirectUri: pending.redirectUri,
      state: pending.state,
      nonce: pending.nonce,
      codeChallenge: challenge,
      forceLogin,
      ...(input.screenHint && { screenHint: input.screenHint }),
    });
  };

  const completeSignIn: AuthkitAccount["completeSignIn"] = async (callbackUrl) => {
    const started = generation;
    const url = new URL(callbackUrl);
    const pending = Option.getOrNull(decodePendingSignIn(await platform.storage.get(PENDING_KEY)));
    const returnedState = url.searchParams.get("state");
    if (
      pending === null ||
      !matchesApplication(pending) ||
      returnedState !== pending.state ||
      now() - pending.createdAtMs > PENDING_SIGN_IN_TTL_MS
    ) {
      throw new AuthkitSignInError({ reason: "state_mismatch" });
    }
    await platform.storage.remove(PENDING_KEY);
    const issuer = url.searchParams.get("iss");
    if (issuer !== null && issuer.replace(/\/+$/u, "") !== endpoints.issuer) {
      throw new AuthkitSignInError({ reason: "exchange_failed", detail: "unexpected issuer" });
    }
    const error = url.searchParams.get("error");
    if (error !== null) {
      throw new AuthkitSignInError({
        reason: "denied",
        detail: oauthDiagnostics.get(error),
      });
    }
    const code = url.searchParams.get("code");
    if (!code) throw new AuthkitSignInError({ reason: "exchange_failed", detail: "missing code" });
    let tokens: AuthkitTokenResponse;
    try {
      tokens = await requestTokens({
        grant_type: "authorization_code",
        code,
        redirect_uri: pending.redirectUri,
        client_id: config.clientId,
        code_verifier: pending.verifier,
      });
    } catch (cause) {
      if (isAuthkitSignInError(cause)) throw cause;
      if (isTokenEndpointRejected(cause)) {
        const detail = oauthDiagnostics.get(cause.code ?? "") ?? "AuthKit rejected the request.";
        throw new AuthkitSignInError({
          reason: "exchange_failed",
          status: cause.status,
          detail: `${detail} (HTTP ${cause.status})`,
        });
      }
      throw new AuthkitSignInError({
        reason: "exchange_failed",
        detail: "Could not reach AuthKit. Check your connection and try again.",
      });
    }
    if (tokens.id_token && idTokenNonce(tokens.id_token) !== pending.nonce) {
      throw new AuthkitSignInError({ reason: "exchange_failed", detail: "nonce mismatch" });
    }
    await load();
    if (started !== generation) throw new AuthkitSignInError({ reason: "state_mismatch" });
    generation += 1;
    const next = sessionFromTokens(tokens, null);
    try {
      await persistSession(next);
    } catch {
      throw new AuthkitSignInError({
        reason: "exchange_failed",
        detail: "Could not save your session. Check that local storage is available.",
      });
    }
    await platform.storage.remove(FORCE_LOGIN_KEY).catch(() => undefined);
    return { returnTo: pending.returnTo };
  };

  const signOut = async () => {
    await load();
    const current = session;
    generation += 1;
    await persistSession(null);
    await platform.storage.remove(PENDING_KEY).catch(() => undefined);
    await platform.storage.set(FORCE_LOGIN_KEY, "1").catch(() => undefined);
    if (!current?.refreshToken) return;
    await postForm(endpoints.revoke, {
      token: current.refreshToken,
      token_type_hint: "refresh_token",
      client_id: config.clientId,
    }).catch(() => undefined);
  };

  const syncFromStorage = async () => {
    await load();
    const stored = await readStoredSession();
    if (stored?.accessToken === session?.accessToken) return;
    generation += 1;
    setSession(stored);
  };

  return {
    config,
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      // UI subscribers may be the only observers when no relay is configured.
      void load();
      return () => listeners.delete(listener);
    },
    addListener: (listener) => {
      accountListeners.add(listener);
      if (state._tag !== "Loading") listener(session?.userId ?? null);
      else void load();
      return () => accountListeners.delete(listener);
    },
    load,
    beginSignIn,
    completeSignIn,
    getAccessToken,
    signOut,
    syncFromStorage,
  };
}
