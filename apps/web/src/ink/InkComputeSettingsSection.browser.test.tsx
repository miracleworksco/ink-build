import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { signedInAccount, accountStatus } from "../../test/inkAccount";
import { useInkAccount } from "../cloud/inkAccount";
import { render, stubGlobal } from "../../test/render";
import { InkBenchSettingsSection } from "./InkBenchSettingsSection";
import { InkComputeSettingsSection } from "./InkComputeSettingsSection";
import type { InkCloudStatusPayload } from "./inkDiagnostics";
import { useInkProcurementStore } from "./useInkProcurement";

const signIn = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../cloud/inkAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../cloud/inkAccount")>()),
  openInkSignIn: signIn,
  useInkAccount: vi.fn(
    (await importOriginal<typeof import("../cloud/inkAccount")>()).useInkAccount,
  ),
}));
vi.mock("../cloud/publicConfig", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../cloud/publicConfig")>()),
  hasInkAccountConfig: () => true,
}));

const CLOUD_READY: InkCloudStatusPayload = {
  configured: true,
  authenticated: true,
  authSource: "api-key",
  reachable: true,
  endpoint: "https://cloud.ink.test",
  status: "ready",
  commands: ["flow", "solve"],
  electronicsAvailable: true,
  balance: {
    remainingMicros: 8_400_000,
    weeklyLimitMicros: 10_000_000,
    remainingPercent: 84,
    summary: null,
    resetsAt: null,
    plan: "pro",
  },
  latencyMs: 42,
  error: null,
};

function stubComputeServer(cloud: InkCloudStatusPayload) {
  const fetch = vi.fn(async (url: string) =>
    url === "/api/ink/cloud/status" ? Response.json(cloud) : new Response(null, { status: 404 }),
  );
  const stub = stubGlobal("fetch", fetch);
  return { fetch, [Symbol.dispose]: () => stub[Symbol.dispose]() };
}

it("loads a signed-in balance automatically and refreshes on demand", async () => {
  using server = stubComputeServer(accountStatus);
  vi.mocked(useInkAccount).mockReturnValue(signedInAccount);
  using _restore = { [Symbol.dispose]: () => vi.mocked(useInkAccount).mockReset() };
  await using screen = await render(<InkComputeSettingsSection />);
  const meter = screen.getByRole("progressbar", { name: "Weekly limit remaining" });
  await expect.element(meter).toHaveAttribute("aria-valuenow", "72");
  await expect.element(screen.getByText("Pro", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("72% of weekly limit available · 8% reserved for active jobs"))
    .toBeVisible();
  await expect.element(screen.getByText(/Resets .*Dec/)).toBeVisible();
  const checks = () => server.fetch.mock.calls.filter(([url]) => url === "/api/ink/cloud/status");
  expect(checks()).toHaveLength(1);
  await screen.getByRole("button", { name: "Refresh Ink Cloud status" }).click();
  await vi.waitFor(() => expect(checks()).toHaveLength(2));
});

it("when signed out contacts Cloud only on refresh and never offers execution routing", async () => {
  using server = stubComputeServer(CLOUD_READY);
  await using screen = await render(<InkComputeSettingsSection />);
  expect(screen.getByRole("button", { name: "Auto" }).query()).toBeNull();
  expect(server.fetch).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Refresh Ink Cloud status" }).click();
  await expect.element(screen.getByText("Connected", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("84% weekly limit left · Pro · Host API key"))
    .toBeVisible();
  expect(server.fetch.mock.calls.filter(([url]) => url === "/api/ink/cloud/status")).toHaveLength(
    1,
  );
});

it("shows only available credit and clears reservations on refresh", async () => {
  const balance = {
    ...CLOUD_READY.balance!,
    weeklyLimitMicros: 5_000_000,
    remainingMicros: 4_440,
    remainingPercent: 0.0888,
    availableMicros: 0,
    heldMicros: 4_440,
  };
  using _server = stubComputeServer({ ...CLOUD_READY, balance });
  await using screen = await render(<InkComputeSettingsSection />);
  await screen.getByRole("button", { name: "Refresh Ink Cloud status" }).click();
  await expect
    .element(
      screen.getByText(
        "0% of weekly limit available · 0.09% reserved for active jobs · Pro · Host API key",
      ),
    )
    .toBeVisible();

  balance.availableMicros = 4_440;
  balance.heldMicros = 0;
  await screen.getByRole("button", { name: "Refresh Ink Cloud status" }).click();
  await expect
    .element(screen.getByText("0.09% of weekly limit available · Pro · Host API key"))
    .toBeVisible();
});

it("keeps a small reservation visible across a weekly reset", async () => {
  using _server = stubComputeServer({
    ...CLOUD_READY,
    balance: {
      ...CLOUD_READY.balance!,
      weeklyLimitMicros: 5_000_000,
      remainingMicros: 5_000_000,
      remainingPercent: 100,
      availableMicros: 4_999_556,
      heldMicros: 444,
    },
  });
  await using screen = await render(<InkComputeSettingsSection />);
  await screen.getByRole("button", { name: "Refresh Ink Cloud status" }).click();
  await expect
    .element(
      screen.getByText(
        ">99.99% of weekly limit available · <0.01% reserved for active jobs · Pro · Host API key",
      ),
    )
    .toBeVisible();
});

it("recovers tiny balances rounded to zero by older hosts without claiming availability", async () => {
  using _server = stubComputeServer({
    ...CLOUD_READY,
    balance: {
      ...CLOUD_READY.balance!,
      remainingMicros: 1,
      remainingPercent: 0,
    },
  });
  await using screen = await render(<InkComputeSettingsSection />);
  await screen.getByRole("button", { name: "Refresh Ink Cloud status" }).click();
  await expect
    .element(screen.getByText("<0.01% weekly limit left · Pro · Host API key"))
    .toBeVisible();
});

it("clamps the reserved bar segment so bonus credits with active jobs never shrink the available bar", async () => {
  using _server = stubComputeServer({
    ...CLOUD_READY,
    balance: {
      ...CLOUD_READY.balance!,
      weeklyLimitMicros: 5_000_000,
      remainingMicros: 5_500_000,
      remainingPercent: 110,
      availableMicros: 4_000_000,
      heldMicros: 1_500_000,
    },
  });
  await using screen = await render(<InkComputeSettingsSection />);
  await screen.getByRole("button", { name: "Refresh Ink Cloud status" }).click();
  const meterLocator = screen.getByRole("progressbar", { name: "Weekly limit remaining" });
  await expect.element(meterLocator).toHaveAttribute("aria-valuenow", "80");
  const [primary, warning] = Array.from(meterLocator.element().children) as HTMLElement[];
  expect(primary?.style.width).toBe("80%");
  expect(warning?.style.width).toBe("20%");
});

it("offers sign-in when this viewer is signed out of Ink Cloud", async () => {
  using _server = stubComputeServer({
    ...CLOUD_READY,
    authenticated: false,
    authSource: "none",
    reachable: false,
    status: "signed-out",
    balance: null,
    latencyMs: null,
  });
  await using screen = await render(<InkComputeSettingsSection />);
  await screen.getByRole("button", { name: "Refresh Ink Cloud status" }).click();
  await expect.element(screen.getByText("Not signed in")).toBeVisible();
  await screen.getByRole("button", { name: "Sign in" }).click();
  expect(signIn).toHaveBeenCalledOnce();
});

function stubShopProfileServer(initial: {
  readonly source: "active" | "none";
  readonly beforeReply?: (post: number) => Promise<Response | void>;
  readonly profiles: readonly { readonly id: string; readonly name: string }[];
}) {
  let profile = {
    id: "home-garage",
    name: "Home Garage",
    altitude: "adaptive",
    capabilities: ["3d-printer"],
    body: "## Machines & Capabilities\n- Bambu X1C",
    sourcingRegion: "any",
  };
  let source = initial.source;
  let version = 0;
  const posts: Record<string, unknown>[] = [];
  const refreshShop = vi.fn(async () => {});
  const original = useInkProcurementStore.getState().refreshShop;
  useInkProcurementStore.setState({ refreshShop });
  const fetch = stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/ink/shop-profile" && init?.method === "POST") {
        const post = JSON.parse(String(init.body)) as Record<string, unknown>;
        posts.push(post);
        const { action: _action, expectedVersion: _version, ...edit } = post;
        const failure = await initial.beforeReply?.(posts.length);
        if (failure) return failure;
        const selected = initial.profiles.find((item) => item.id === edit.id);
        profile = { ...profile, ...edit, ...selected };
        source = "active";
        version++;
      }
      return Response.json({
        version: `v${version}`,
        activeId: profile.id,
        activePath: "/home/test/.ink/profiles/home-garage.md",
        displayPath: "~/.ink/profiles/home-garage.md",
        source,
        projectOverridePath: null,
        profile,
        profiles: source === "none" ? [] : initial.profiles,
        presets: [
          { id: "home-maker", name: "Home Maker", tagline: "3D printer and hand tools" },
          { id: "frc-team", name: "FRC Robotics Team", tagline: "CNC plate router" },
        ],
        capabilitiesCatalog: [],
      });
    }),
  );
  return {
    posts,
    refreshShop,
    [Symbol.dispose]() {
      fetch[Symbol.dispose]();
      useInkProcurementStore.setState({ refreshShop: original });
    },
  };
}

it("edits the Shop Profile: altitude, capability chips, and Markdown memory saved with Ctrl+S", async () => {
  using server = stubShopProfileServer({
    source: "active",
    profiles: [
      { id: "home-garage", name: "Home Garage" },
      { id: "makerspace", name: "Makerspace" },
    ],
  });
  const { posts } = server;

  await using screen = await render(<InkBenchSettingsSection />);
  await expect.element(screen.getByRole("heading", { name: "Shop Profile" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Direct" })).toBeVisible();
  expect(screen.getByText(/home-garage\.md/).query()).toBeNull();
  await screen.getByRole("button", { name: "Direct" }).click();
  await expect.element(screen.getByText("Calculations and exact part choices")).toBeVisible();
  await screen.getByRole("button", { name: "Laser" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Laser" }))
    .toHaveAttribute("aria-pressed", "true");

  const memory = screen.getByRole("textbox", { name: /Shop memory/ });
  await memory.fill("## Machines & Capabilities\n- Bambu X1C\n- xTool P2S");
  await expect.element(screen.getByText("Unsaved changes")).toBeVisible();
  await userEvent.keyboard("{Control>}s{/Control}");
  await expect.element(screen.getByText("Saved · new chats will use it")).toBeVisible();
  expect(posts).toEqual([
    { action: "save", expectedVersion: "v0", altitude: "direct" },
    { action: "save", expectedVersion: "v1", capabilities: ["3d-printer", "laser"] },
    {
      action: "save",
      expectedVersion: "v2",
      name: "Home Garage",
      body: "## Machines & Capabilities\n- Bambu X1C\n- xTool P2S",
    },
  ]);
  // Every confirmed write re-reads the shop behind the Parts panel.
  expect(server.refreshShop).toHaveBeenCalledTimes(3);

  await screen.getByRole("button", { name: "New Shop Profile" }).click();
  await screen.getByRole("menuitem", { name: /FRC Robotics Team/ }).click();
  await expect.poll(() => posts.at(-1)).toEqual({ action: "create", presetId: "frc-team" });
});

it("switches the sourcing region in one tap without touching unsaved memory", async () => {
  using server = stubShopProfileServer({
    source: "active",
    profiles: [{ id: "home-garage", name: "Home Garage" }],
  });
  await using screen = await render(<InkBenchSettingsSection />);
  await expect
    .element(screen.getByRole("button", { name: "Any" }))
    .toHaveAttribute("aria-pressed", "true");
  const memory = screen.getByRole("textbox", { name: /Shop memory/ });
  await memory.fill("- Prusa MK4S");
  await screen.getByRole("button", { name: "Europe" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Europe" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => server.posts)
    .toContainEqual({ action: "save", expectedVersion: "v1", sourcingRegion: "eu" });
  // The region rides in the file, never in the memory text being typed.
  await expect.element(memory).toHaveValue("- Prusa MK4S");
  await screen.getByRole("button", { name: "Asia / China" }).click();
  await expect
    .poll(() => server.posts.at(-1))
    .toEqual({ action: "save", expectedVersion: "v2", sourcingRegion: "asia" });
});

it("commits typed edits on blur, once, even when the blur comes from clicking Save", async () => {
  using server = stubShopProfileServer({
    source: "active",
    profiles: [{ id: "home-garage", name: "Home Garage" }],
  });
  await using screen = await render(<InkBenchSettingsSection />);
  await expect.element(screen.getByRole("textbox", { name: "Profile name" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Delete Shop Profile" }).elements()).toHaveLength(0);

  await screen.getByRole("textbox", { name: "Profile name" }).fill("Garage Lab");
  await screen.getByRole("textbox", { name: /Shop memory/ }).click();
  await expect.poll(() => server.posts).toHaveLength(1);
  expect(server.posts[0]).toMatchObject({ action: "save", name: "Garage Lab" });
  await expect.element(screen.getByText("Saved · new chats will use it")).toBeVisible();

  await screen.getByRole("textbox", { name: /Shop memory/ }).fill("- Prusa MK4S");
  await screen.getByRole("button", { name: "Save" }).click();
  await expect.element(screen.getByText("Saved · new chats will use it")).toBeVisible();
  expect(server.posts).toEqual([
    expect.objectContaining({ name: "Garage Lab" }),
    { action: "save", expectedVersion: "v1", name: "Garage Lab", body: "- Prusa MK4S" },
  ]);
  expect(server.refreshShop).toHaveBeenCalledTimes(2);
});

it("prevents edits to the departing Shop Profile while a switch is pending", async () => {
  const release = Promise.withResolvers<void>();
  using server = stubShopProfileServer({
    source: "active",
    profiles: [
      { id: "home-garage", name: "Home Garage" },
      { id: "makerspace", name: "Makerspace" },
    ],
    beforeReply: () => release.promise,
  });
  await using screen = await render(<InkBenchSettingsSection />);
  await screen.getByRole("combobox", { name: "Active Shop Profile" }).click();
  await screen.getByRole("option", { name: "Makerspace" }).click();
  await expect.poll(() => server.posts).toEqual([{ action: "switch", id: "makerspace" }]);
  const memory = screen.getByRole("textbox", { name: /Shop memory/ });
  try {
    expect(memory.element()).toBeDisabled();
    expect(screen.getByLabelText("Profile name").element()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Laser" }).element()).toBeDisabled();
  } finally {
    release.resolve();
  }
  await expect.element(screen.getByLabelText("Profile name")).toHaveValue("Makerspace");
  await expect.element(memory).toBeEnabled();
});

it("saves a second edit blurred while the first Shop Profile write is pending", async () => {
  const release = Promise.withResolvers<void>();
  using server = stubShopProfileServer({
    source: "active",
    profiles: [{ id: "home-garage", name: "Home Garage" }],
    beforeReply: async (index) => {
      if (index !== 1) return;
      await release.promise;
      return Response.json({ error: "offline" }, { status: 503 });
    },
  });
  await using screen = await render(<InkBenchSettingsSection />);
  const memory = screen.getByRole("textbox", { name: /Shop memory/ });
  await memory.fill("first");
  await userEvent.keyboard("{Control>}s{/Control}");
  await expect.poll(() => server.posts).toHaveLength(1);
  await memory.fill("second");
  await userEvent.tab();
  expect(server.posts).toHaveLength(1);
  release.resolve();
  await vi.waitFor(() =>
    expect(server.posts.map((post) => post.body)).toEqual(["first", "second"]),
  );
  await expect.element(screen.getByText("Saved · new chats will use it")).toBeVisible();
  expect(screen.getByRole("alert").query()).toBeNull();
});

it("offers the starter presets up front before any Shop Profile is saved", async () => {
  using server = stubShopProfileServer({ source: "none", profiles: [] });
  await using screen = await render(<InkBenchSettingsSection />);
  await expect.element(screen.getByRole("button", { name: /Home Maker/ })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Start blank" })).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Active Shop Profile" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Delete Shop Profile" }).elements()).toHaveLength(0);

  await screen.getByRole("button", { name: /FRC Robotics Team/ }).click();
  await expect.poll(() => server.posts).toEqual([{ action: "create", presetId: "frc-team" }]);
  await expect.element(screen.getByRole("combobox", { name: "Active Shop Profile" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Start blank" }).elements()).toHaveLength(0);
});

it("offers Try again when the Shop Profile can't load, and recovers", async () => {
  using server = stubShopProfileServer({
    source: "active",
    profiles: [{ id: "home-garage", name: "Home Garage" }],
  });
  const working = globalThis.fetch;
  let fail = true;
  using _flaky = stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      fail
        ? Response.json({ error: "EACCES: ~/.ink/profiles" }, { status: 500 })
        : working(input, init),
    ),
  );
  await using screen = await render(<InkBenchSettingsSection />);
  await expect.element(screen.getByText("Couldn't load your Shop Profile")).toBeVisible();
  expect(screen.container.textContent).not.toContain("EACCES");

  fail = false;
  await screen.getByRole("button", { name: "Try again" }).click();
  await expect.element(screen.getByLabelText("Profile name")).toHaveValue("Home Garage");
  expect(server.posts).toHaveLength(0);
});

it("words a failed Shop Profile save plainly, keeping the host's error for hover", async () => {
  using _server = stubShopProfileServer({
    source: "active",
    profiles: [{ id: "home-garage", name: "Home Garage" }],
  });
  const working = globalThis.fetch;
  using _readOnly = stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({ error: "EROFS: read-only file system" }, { status: 500 })
        : working(input, init),
    ),
  );
  await using screen = await render(<InkBenchSettingsSection />);
  await screen.getByRole("button", { name: "Laser" }).click();
  await expect
    .element(screen.getByText("Couldn't save your Shop Profile. Try again."))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("EROFS");
});
