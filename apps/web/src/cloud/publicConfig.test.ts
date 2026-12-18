import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  hasCloudPublicConfig,
  hasInkAccountConfig,
  resolveCloudPublicConfig,
} from "./publicConfig.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("hasCloudPublicConfig", () => {
  const stubConfig = (overrides: Readonly<Record<string, string>> = {}) => {
    const env = {
      VITE_INK_WORKOS_AUTHKIT_DOMAIN: "https://auth.example.test",
      VITE_INK_WORKOS_CLIENT_ID: "client_ink",
      VITE_T3CODE_RELAY_URL: "https://relay.example.test",
      ...overrides,
    };
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  };

  it("enables Ink accounts when AuthKit and the relay are configured", () => {
    stubConfig();
    expect(hasCloudPublicConfig()).toBe(true);
    expect(resolveCloudPublicConfig()).toMatchObject({
      authkitDomain: "https://auth.example.test",
      workosClientId: "client_ink",
    });
  });

  it("uses desktop defaults only when the frontend has no deployment of its own", () => {
    const connectConfig = {
      authkitDomain: "https://auth.example.com",
      workosClientId: "client_desktop",
      relayUrl: "https://relay.example.com",
    };
    stubConfig({
      VITE_INK_WORKOS_AUTHKIT_DOMAIN: "",
      VITE_INK_WORKOS_CLIENT_ID: "",
      VITE_T3CODE_RELAY_URL: "",
    });
    vi.stubGlobal("window", { desktopBridge: {} });
    expect(hasCloudPublicConfig()).toBe(false);

    vi.stubGlobal("window", { desktopBridge: { connectConfig } });
    expect(resolveCloudPublicConfig()).toMatchObject(connectConfig);
    expect(hasCloudPublicConfig()).toBe(true);

    vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://self-hosted.example.test");
    expect(hasCloudPublicConfig()).toBe(false);
    expect(resolveCloudPublicConfig().workosClientId).toBeNull();
  });

  it.each([
    ["an insecure relay URL", { VITE_T3CODE_RELAY_URL: "http://relay.example.test" }],
    ["an insecure AuthKit domain", { VITE_INK_WORKOS_AUTHKIT_DOMAIN: "http://auth.example.test" }],
    ["a missing client ID", { VITE_INK_WORKOS_CLIENT_ID: " " }],
  ])("rejects %s", (_label, overrides) => {
    stubConfig(overrides);
    expect(hasCloudPublicConfig()).toBe(false);
  });
});

describe("hasInkAccountConfig", () => {
  const stubAuthkit = (relayUrl: string) => {
    vi.stubEnv("VITE_INK_WORKOS_AUTHKIT_DOMAIN", "https://auth.example.test");
    vi.stubEnv("VITE_INK_WORKOS_CLIENT_ID", "client_ink");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", relayUrl);
  };

  it("signs in with AuthKit alone, keeping Connect relay features off without a relay", () => {
    stubAuthkit("");
    expect(hasInkAccountConfig()).toBe(true);
    expect(hasCloudPublicConfig()).toBe(false);
    expect(resolveCloudPublicConfig().relayUrl).toBeNull();
  });

  it("keeps relay linking on when a relay is configured too", () => {
    stubAuthkit("https://relay.example.test");
    expect(hasInkAccountConfig()).toBe(true);
    expect(hasCloudPublicConfig()).toBe(true);
  });

  it.each([
    ["no AuthKit domain", { VITE_INK_WORKOS_AUTHKIT_DOMAIN: "" }],
    ["an insecure AuthKit domain", { VITE_INK_WORKOS_AUTHKIT_DOMAIN: "http://auth.example.test" }],
    ["no client ID", { VITE_INK_WORKOS_CLIENT_ID: " " }],
  ])("stays signed out with %s", (_label, overrides) => {
    stubAuthkit("https://relay.example.test");
    for (const [key, value] of Object.entries(overrides)) vi.stubEnv(key, value);
    expect(hasInkAccountConfig()).toBe(false);
    expect(hasCloudPublicConfig()).toBe(false);
  });
});
