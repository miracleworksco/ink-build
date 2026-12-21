import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "../index.css";
import { render, stubGlobal } from "../../test/render";
import { InkBenchSettingsSection } from "./InkBenchSettingsSection";
import { useInkProcurementStore } from "./useInkProcurement";

function payload(name: string, body: string, activePath: string, override: boolean) {
  return {
    version: "initial",
    activeId: name,
    activePath,
    source: "file",
    projectOverridePath: override ? activePath : null,
    profile: { id: name, name, altitude: "adaptive", capabilities: [], body },
    profiles: [{ id: name, name }],
    presets: [],
  };
}

it("keeps a save that answers after a project switch out of the next project's profile", async () => {
  const original = useInkProcurementStore.getState().refreshShop;
  // A saved answer re-reads the Parts shop last, so this marks the late answer fully handled.
  const refreshShop = vi.fn(async () => {});
  useInkProcurementStore.setState({ refreshShop });
  const saves: Array<{ url: string; body: Record<string, unknown> }> = [];
  let answerSave: (() => void) | null = null;
  using _fetch = stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const alpha = url.includes("projectId=alpha");
      if (init?.method !== "POST") {
        return Response.json(
          alpha
            ? payload("Alpha shop", "alpha notes", "/work/alpha/.ink/shop.md", true)
            : payload("Home bench", "home notes", "/home/me/.ink/profiles/home.md", false),
        );
      }
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      saves.push({ url, body });
      // Alpha's host is slow: its save answers only after the switch to beta.
      await new Promise<void>((resolve) => {
        answerSave = resolve;
      });
      return Response.json(
        payload(String(body.name), String(body.body), "/work/alpha/.ink/shop.md", true),
      );
    }),
  );
  try {
    await using screen = await render(<InkBenchSettingsSection projectId="alpha" />);
    const name = screen.getByRole("textbox", { name: "Profile name" });
    await expect.element(name).toHaveValue("Alpha shop");
    await name.fill("Alpha shop v2");
    await userEvent.keyboard("{Control>}s{/Control}");
    await expect.poll(() => saves.length).toBe(1);

    await screen.rerender(<InkBenchSettingsSection projectId="beta" />);
    await expect.element(name).toHaveValue("Home bench");
    answerSave!();
    await expect.poll(() => refreshShop.mock.calls.length).toBe(1);

    // The next edit saves beta's own profile, not alpha's late answer under beta's name.
    await name.fill("Home bench v2");
    await userEvent.keyboard("{Control>}s{/Control}");
    await expect.poll(() => saves.length).toBe(2);
    expect(saves[1]!.url).toContain("projectId=beta");
    expect(saves[1]!.body).toMatchObject({ name: "Home bench v2", body: "home notes" });
    expect(screen.getByText("Project override").query()).toBeNull();
    answerSave!();
  } finally {
    useInkProcurementStore.setState({ refreshShop: original });
  }
});

it("keeps the draft and offers to reload when a host provides no version", async () => {
  const path = "/home/me/.ink/profiles/home.md";
  let notes = "original notes";
  const save = vi.fn();
  using _fetch = stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") save();
    return Response.json({ ...payload("Home bench", notes, path, false), version: undefined });
  });
  await using screen = await render(<InkBenchSettingsSection />);
  const memory = screen.getByRole("textbox", { name: /Shop memory/ });
  await expect.element(memory).toHaveValue("original notes");
  await memory.fill("my draft");
  notes = "updated elsewhere";
  await userEvent.tab();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await expect.element(memory).toHaveValue("my draft");
  await screen.getByRole("button", { name: "Load the file and drop my changes" }).click();
  await expect.element(memory).toHaveValue("updated elsewhere");
  expect(save).not.toHaveBeenCalled();
});

it("stops queued edits on a concurrent save and guards each explicit replacement", async () => {
  const home = payload("Home bench", "original", "/home/me/.ink/profiles/home.md", false);
  const release = Promise.withResolvers<void>();
  const posts: Record<string, unknown>[] = [];
  let reads = 0;
  using _fetch = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "POST") {
      if (String(input).includes("/api/ink/shop-profile")) reads++;
      return Response.json(home);
    }
    const edit = JSON.parse(String(init.body)) as Record<string, unknown>;
    posts.push(edit);
    if (posts.length === 1) await release.promise;
    // The other tab wins once during autosave and again before the first replacement.
    if (posts.length <= 2) {
      const current = {
        ...home,
        version: `other-${posts.length}`,
        profile: { ...home.profile, name: "Renamed elsewhere", body: "their notes" },
      };
      return Response.json({ error: "Shop Profile changed", current }, { status: 409 });
    }
    return Response.json({
      ...home,
      version: "saved",
      profile: { ...home.profile, name: "Renamed elsewhere", ...edit },
    });
  });
  await using screen = await render(<InkBenchSettingsSection />);
  const memory = screen.getByRole("textbox", { name: /Shop memory/ });
  await memory.fill("first");
  await userEvent.keyboard("{Control>}s{/Control}");
  await expect.poll(() => posts.length).toBe(1);
  await memory.fill("latest draft");
  await screen.getByRole("button", { name: "Laser" }).click();
  release.resolve();
  const replace = screen.getByRole("button", { name: "Replace existing" });
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByRole("alert").element().textContent).toContain("Saving replaces that change.");
  await expect.element(replace).toBeEnabled();
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ expectedVersion: "initial", body: "first" });
  expect(reads).toBe(1);
  await expect.element(memory).toHaveValue("latest draft");
  await expect
    .element(screen.getByRole("button", { name: "Laser" }))
    .toHaveAttribute("aria-pressed", "true");
  await replace.click();
  await expect.poll(() => posts.length).toBe(2);
  await expect.element(replace).toBeEnabled();
  await replace.click();
  await expect.element(screen.getByLabelText("Profile name")).toHaveValue("Renamed elsewhere");
  await expect.element(memory).toHaveValue("latest draft");
  expect(screen.getByRole("alert").query()).toBeNull();
  expect(posts.slice(1)).toEqual(
    ["other-1", "other-2"].map((expectedVersion) => ({
      action: "save",
      expectedVersion,
      body: "latest draft",
      capabilities: ["laser"],
    })),
  );
  await screen.getByRole("button", { name: "Direct" }).click();
  await expect
    .poll(() => posts.at(-1))
    .toMatchObject({ expectedVersion: "saved", altitude: "direct" });
});

it("drops a refused toggle from the toggle queued behind it", async () => {
  const home = payload("Home bench", "notes", "/home/me/.ink/profiles/home.md", false);
  const release = Promise.withResolvers<void>();
  const posts: Record<string, unknown>[] = [];
  using _fetch = stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json(home);
    const edit = JSON.parse(String(init.body)) as Record<string, unknown>;
    posts.push(edit);
    if (posts.length === 1) {
      await release.promise;
      return Response.json({ error: "Disk full" }, { status: 500 });
    }
    return Response.json({ ...home, version: "saved", profile: { ...home.profile, ...edit } });
  });
  await using screen = await render(<InkBenchSettingsSection />);
  const laser = screen.getByRole("button", { name: "Laser" });
  const lathe = screen.getByRole("button", { name: "Lathe" });
  await laser.click();
  await expect.poll(() => posts.length).toBe(1);
  await lathe.click();
  release.resolve();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1]).toMatchObject({ expectedVersion: "initial", capabilities: ["lathe"] });
  await expect.element(lathe).toHaveAttribute("aria-pressed", "true");
  await expect.element(laser).toHaveAttribute("aria-pressed", "false");
  await expect.element(screen.getByRole("alert")).toBeVisible();
});

it.each([true, false])(
  "reloads a conflict and allows replacement only for the same file (same: %s)",
  async (sameFile) => {
    let current = payload("Home", "original", "/home.md", false);
    const posts: Record<string, unknown>[] = [];
    using _fetch = stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(current);
      posts.push(JSON.parse(String(init.body)));
      current = {
        ...payload("Work", "other file", sameFile ? "/home.md" : "/work.md", false),
        version: "switched",
      };
      return Response.json({ error: "Shop Profile changed", current }, { status: 409 });
    });
    await using screen = await render(<InkBenchSettingsSection />);
    const memory = screen.getByRole("textbox", { name: /Shop memory/ });
    await memory.fill("my draft");
    await userEvent.tab();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await expect.element(memory).toHaveValue("my draft");
    expect(screen.getByRole("button", { name: "Replace existing" }).elements()).toHaveLength(
      sameFile ? 1 : 0,
    );
    await screen.getByRole("button", { name: "Load the file and drop my changes" }).click();
    await expect.element(memory).toHaveValue("other file");
    expect(posts).toHaveLength(1);
  },
);

it("brightens an unselected talk style under the pointer like the selected one", async () => {
  using _fetch = stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(payload("Home bench", "", "/home/me/.ink/profiles/home.md", false)),
    ),
  );
  await using screen = await render(<InkBenchSettingsSection projectId="alpha" />);
  const color = (label: string) =>
    getComputedStyle(screen.getByText(label, { exact: true }).element()).color;
  await expect.element(screen.getByText("Direct", { exact: true })).toBeVisible();
  expect(color("Direct")).not.toBe(color("Adaptive"));
  await userEvent.hover(screen.getByText("Direct", { exact: true }));
  await expect.poll(() => color("Direct")).toBe(color("Adaptive"));
});
