import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";

import { hasInkAccountConfig, makeCloudCliOAuthConfig } from "./publicConfig.ts";

const provideEnv = (env: Readonly<Record<string, string>>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

it.effect("derives AuthKit OAuth endpoints from statically injected public config", () =>
  Effect.gen(function* () {
    const config = yield* makeCloudCliOAuthConfig({
      authkitDomainFallback: "https://auth.example.test/",
      clientIdFallback: "client_embedded",
    }).pipe(provideEnv({}));

    assert.deepEqual(config, {
      authkitDomain: "https://auth.example.test",
      tokenEndpoint: "https://auth.example.test/oauth2/token",
      revocationEndpoint: "https://auth.example.test/oauth2/revoke",
      deviceAuthorizationEndpoint: "https://auth.example.test/oauth2/device_authorization",
      clientId: "client_embedded",
      loopbackPort: 34338,
      redirectUri: "http://127.0.0.1:34338/callback",
      scopes: ["openid", "profile", "email", "offline_access"],
    });
  }),
);

it.effect("lets runtime env override the embedded AuthKit domain, which must be HTTPS", () =>
  Effect.gen(function* () {
    const fallback = { authkitDomainFallback: "https://auth.example.test", clientIdFallback: "c" };
    const overridden = yield* makeCloudCliOAuthConfig(fallback).pipe(
      provideEnv({ INK_WORKOS_AUTHKIT_DOMAIN: "https://staging-auth.example.test" }),
    );
    assert.strictEqual(overridden.authkitDomain, "https://staging-auth.example.test");
    const insecure = yield* makeCloudCliOAuthConfig(fallback).pipe(
      provideEnv({ INK_WORKOS_AUTHKIT_DOMAIN: "http://auth.example.test" }),
      Effect.flip,
    );
    assert.include(String(insecure), "INK_WORKOS_AUTHKIT_DOMAIN must be an HTTPS origin");
  }),
);

it("has Ink account sign-in only with an HTTPS AuthKit domain and a client id", () => {
  const none = { authkitDomain: "", clientId: "" };
  const built = { authkitDomain: "https://auth.ink.build", clientId: "client_built" };
  assert.isFalse(hasInkAccountConfig({}, none));
  assert.isTrue(hasInkAccountConfig({}, built));
  assert.isTrue(
    hasInkAccountConfig(
      {
        INK_WORKOS_AUTHKIT_DOMAIN: "https://auth.example.test",
        INK_WORKOS_CLIENT_ID: "client_env",
      },
      none,
    ),
  );
  assert.isFalse(hasInkAccountConfig({ INK_WORKOS_CLIENT_ID: "client_env" }, none));
  assert.isFalse(
    hasInkAccountConfig(
      { INK_WORKOS_AUTHKIT_DOMAIN: "http://auth.example.test", INK_WORKOS_CLIENT_ID: "client_env" },
      none,
    ),
  );
});
