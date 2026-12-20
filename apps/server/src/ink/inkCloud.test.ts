import { describe, expect, it, vi } from "vite-plus/test";
import {
  fetchInkCloudStatus,
  INK_CLOUD_TOKEN_HEADER,
  resolveInkCloudAuth,
  resolveInkCloudConfig,
} from "./inkCloud.ts";
const WORKOS_TOKEN = "workos_tok_secret_123";
const API_KEY = "ink_headless_key_456";
const CLOUD = resolveInkCloudConfig({ INK_CLOUD_API_URL: "https://ink.build" })!;
// Replies as Platform sends them (ink/platform/app/src/api.ts), read as its api.test.ts reads them.

/** `GET /api/v1/capabilities`: the server filters each list for this caller (no engine, flow held). */
const PLATFORM_CAPABILITIES = {
  ink: {
    available: true,
    configured: true,
    identity: "ink-run-0.4.1",
    commands: [
      "check",
      "render",
      "mesh",
      "verify",
      "bom",
      "bench",
      "buy",
      "drawing",
      "step",
      "parts",
    ],
    readCommands: ["check", "render", "mesh", "verify", "bom", "bench", "buy", "parts"],
    writeCommands: ["drawing", "step"],
    comingSoon: ["flow"],
    limits: { cpus: 4, wallS: 300 },
  },
  electronics: { available: true, configured: true, commands: ["pcb"] },
  buy: {
    readOnly: true,
    configuredVendors: [],
    keylessVendors: ["oshcut_mcp", "slant3d_mcp"],
    liveQuotableVendors: ["oshcut_mcp"],
  },
  credits: {
    balance: 840_000,
    weeklyLimit: 1_000_000,
    used: 160_000,
    usedPercent: "16%",
    resetsAt: "2026-12-16T00:00:00.000Z",
  },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function platformFetch(answer: (url: string, body: unknown) => Response) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(url), body });
    return answer(String(url), body);
  });
  return { fetch, calls };
}

describe("inkCloud config, auth & live status probe", () => {
  it("defaults INK_CLOUD_API_URL to inkbuild.com when headless INK_CLOUD_API_KEY or Ink account sign-in is configured", () => {
    expect(resolveInkCloudConfig({})).toBeNull();
    expect(resolveInkCloudConfig({}, { inkAccountConfigured: false })).toBeNull();
    const expected = {
      baseUrl: "https://inkbuild.com/api/v1",
      capabilitiesUrl: "https://inkbuild.com/api/v1/capabilities",
    };
    expect(resolveInkCloudConfig({ INK_CLOUD_API_KEY: API_KEY })).toEqual(expected);
    expect(resolveInkCloudConfig({}, { inkAccountConfigured: true })).toEqual(expected);
    expect(
      resolveInkCloudConfig({
        INK_WORKOS_AUTHKIT_DOMAIN: "https://auth.ink.build",
        INK_WORKOS_CLIENT_ID: "client_123",
      }),
    ).toEqual(expected);
  });

  it.each(["", "  ", "off", "OFF", "false", "0", "none", "disabled"])(
    "is off when INK_CLOUD_API_URL=%j, even with Ink account sign-in",
    (value) => {
      expect(
        resolveInkCloudConfig({ INK_CLOUD_API_URL: value }, { inkAccountConfigured: true }),
      ).toBeNull();
    },
  );

  it.each([
    "https://ink.build",
    "https://ink.build/",
    "https://ink.build/api/v1",
    "https://ink.build/api/v1/",
    "https://ink.build/api/v1/electronics/run",
    " https://ink.build/api/v1/electronics/run/ ",
  ])("resolves %s to the cloud base URL", (value) => {
    expect(resolveInkCloudConfig({ INK_CLOUD_API_URL: value })).toMatchObject({
      baseUrl: "https://ink.build/api/v1",
    });
  });

  it("allows plain http only on loopback and refuses unsafe URLs", () => {
    expect(resolveInkCloudConfig({ INK_CLOUD_API_URL: "http://127.0.0.1:8787" })).toMatchObject({
      capabilitiesUrl: "http://127.0.0.1:8787/api/v1/capabilities",
    });
    expect(resolveInkCloudConfig({ INK_CLOUD_API_URL: "http://localhost:8787/v2" })).toMatchObject({
      capabilitiesUrl: "http://localhost:8787/v2/capabilities",
    });
    for (const unsafe of [
      "http://ink.build/api/v1",
      "ftp://ink.build/api/v1",
      "https://user:pass@ink.build/api/v1",
      "https://ink.build/api/v1?token=x",
      "https://ink.build/api/v1#frag",
      "not a url",
    ]) {
      expect(
        resolveInkCloudConfig({ INK_CLOUD_API_URL: unsafe }, { inkAccountConfigured: true }),
      ).toBeNull();
    }
  });

  it("prefers x-ink-cloud-token header over headless INK_CLOUD_API_KEY", () => {
    expect(
      resolveInkCloudAuth(
        { headers: { [INK_CLOUD_TOKEN_HEADER]: `Bearer ${WORKOS_TOKEN}` } },
        { INK_CLOUD_API_KEY: API_KEY },
      ),
    ).toEqual({ token: WORKOS_TOKEN, source: "token" });

    expect(resolveInkCloudAuth({ headers: {} }, { INK_CLOUD_API_KEY: API_KEY })).toEqual({
      token: API_KEY,
      source: "api-key",
    });

    expect(resolveInkCloudAuth({ headers: {} }, {})).toEqual({ token: null, source: "none" });
  });

  const probe = (body: unknown) =>
    fetchInkCloudStatus({
      config: CLOUD,
      auth: { token: WORKOS_TOKEN, source: "token" },
      fetch: platformFetch(() => json(body)).fetch,
    });

  it("reads Platform's nested ink and electronics commands and credits", async () => {
    const { fetch, calls } = platformFetch(() => json(PLATFORM_CAPABILITIES));
    const status = await fetchInkCloudStatus({
      config: CLOUD,
      auth: { token: WORKOS_TOKEN, source: "token" },
      fetch,
    });
    expect(calls.map((call) => call.url)).toEqual(["https://ink.build/api/v1/capabilities"]);
    expect(status).toMatchObject({
      status: "ready",
      authSource: "token",
      commands: [...PLATFORM_CAPABILITIES.ink.commands, "pcb"],
      electronicsAvailable: true,
      balance: {
        remainingMicros: 840_000,
        availableMicros: null,
        heldMicros: null,
        weeklyLimitMicros: 1_000_000,
        remainingPercent: 84,
        resetsAt: "2026-12-16T00:00:00.000Z",
      },
      error: null,
    });
    // Held and hidden commands stay hidden: only the server's filtered lists count.
    expect(status.commands).not.toContain("flow");
    expect(status.commands).not.toContain("engine");
  });

  it("keeps reservations separate from unspent credit and preserves tiny balances", async () => {
    const status = await probe({
      ...PLATFORM_CAPABILITIES,
      credits: { balance: 250, weeklyLimit: 5_000_000, held: 444, available: 0 },
    });
    expect(status.balance).toMatchObject({
      remainingMicros: 250,
      availableMicros: 0,
      heldMicros: 444,
      remainingPercent: 0.005,
    });
    const unknown = await probe({
      ...PLATFORM_CAPABILITIES,
      credits: { balance: null, held: -1, available: "0", weeklyLimit: 0 },
    });
    expect(unknown.balance).toMatchObject({
      remainingPercent: null,
      heldMicros: null,
      availableMicros: null,
    });
  });

  it("keeps electronics availability apart from the kernel's", async () => {
    const electronicsDown = await probe({
      ...PLATFORM_CAPABILITIES,
      electronics: { available: false, configured: true, commands: [] },
    });
    expect(electronicsDown).toMatchObject({
      status: "ready",
      electronicsAvailable: false,
      commands: PLATFORM_CAPABILITIES.ink.commands,
    });

    // A kernel still starting lists nothing runnable, while electronics is up.
    const kernelStarting = await probe({
      ...PLATFORM_CAPABILITIES,
      ink: { ...PLATFORM_CAPABILITIES.ink, available: false },
    });
    expect(kernelStarting).toMatchObject({
      status: "ready",
      electronicsAvailable: true,
      commands: ["pcb"],
    });
  });

  it("reports an unrecognised reply instead of a ready service with no commands", async () => {
    const flat = await probe({ commands: ["verify", "pcb"], electronicsAvailable: true });
    expect(flat).toMatchObject({
      status: "error",
      reachable: true,
      commands: [],
      error: "Ink Cloud answered without its capabilities.",
    });
  });

  it("returns signed-out without network calls and redacts secrets on errors", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const signedOut = await fetchInkCloudStatus({
      config: CLOUD,
      auth: { token: null, source: "none" },
      fetch: fetchSpy,
    });
    expect(signedOut.status).toBe("signed-out");
    expect(fetchSpy).not.toHaveBeenCalled();

    const failFetch = vi.fn<typeof fetch>(async () => {
      throw new Error(`boom with ${API_KEY}`);
    });
    const unreachable = await fetchInkCloudStatus({
      config: CLOUD,
      auth: { token: API_KEY, source: "api-key" },
      fetch: failFetch,
    });
    expect(unreachable.status).toBe("unreachable");
    expect(JSON.stringify(unreachable)).not.toContain(API_KEY);
  });
});
