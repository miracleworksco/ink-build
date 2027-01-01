import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { AUTHKIT_SESSION_STORAGE_KEY } from "@t3tools/client-runtime/relay";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../index.css";
import { signedInAccount, connectConfig } from "../../test/inkAccount";
import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { setInkApiPrepareFetchForTests } from "./inkApi";
import { InkProjectSync } from "./InkProjectSync";
import type { SyncStatus } from "./projectSyncApi";

const account = await vi.hoisted(async () =>
  (await import("../../test/inkAccount")).loadTestInkAccount(),
);

async function show(signedIn = true) {
  if (signedIn) {
    localStorage.setItem(
      AUTHKIT_SESSION_STORAGE_KEY,
      JSON.stringify({
        ...account.config,
        ...signedInAccount.identity,
        accessToken: "test-access",
        refreshToken: "",
        expiresAtMs: Date.UTC(2099, 0, 1),
      }),
    );
    await account.syncFromStorage();
  } else await account.signOut();
  return render(<InkProjectSync project={project} />);
}

const project = {
  id: ProjectId.make("gimbal"),
  title: "Gimbal",
  workspaceRoot: "/work/gimbal",
  environmentId: EnvironmentId.make("workshop"),
};
const endpoint = "https://workshop.example/api/ink/p/gimbal/sync";
const identity = { installationId: "test-installation", accountId: "7" };
const local: SyncStatus = { state: "local", linked: false, managed: false };
const saved: SyncStatus = {
  ...identity,
  state: "saved",
  linked: true,
  managed: false,
  name: "Gimbal",
  projectId: "32",
  save: 3,
};
const preview = {
  ...local,
  ...identity,
  files: ["main.ink", "motor.ink"],
  excluded: [".env", "exports/"],
  projects: [
    {
      id: "32",
      name: project.title,
      save: 3,
      linked: false,
      updated: "",
      version: "v3",
      release: 0,
    },
  ],
  review: "new-project",
} satisfies SyncStatus;

const button = (name: string) => page.getByRole("button", { name, exact: true });
const comeBack = (event = "focus") =>
  act(() => {
    window.dispatchEvent(new Event(event));
  });

type Body = Record<string, unknown> | undefined;

function serve(
  reply: (body: Body, url: string) => SyncStatus | Promise<SyncStatus>,
  managed = false,
) {
  const bridge = stubGlobal(
    "desktopBridge",
    managed ? undefined : { connectConfig, getClientSettings: async () => ({}) },
  );
  const calls: Array<{
    body: Body;
    url: string;
    token: string | null;
    signal: AbortSignal | null;
  }> = [];
  setInkApiPrepareFetchForTests(async ({ environmentId, path }) => {
    const httpBaseUrl = "https://" + environmentId + ".example";
    return { url: httpBaseUrl + path, httpBaseUrl, headers: { authorization: "Bearer test" } };
  });
  const network = globalThis.fetch.bind(globalThis);
  const stub = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/ink/cloud/sync")) return Response.json({ configured: true, managed });
    if (!url.endsWith("/sync")) return network(input, init);
    const body = init?.body ? (JSON.parse(String(init.body)) as Body) : undefined;
    const token = new Headers(init?.headers).get("x-ink-cloud-token");
    calls.push({ url, body, token, signal: init?.signal ?? null });
    return Response.json({ ...(await reply(body, url)), managed });
  });
  return {
    calls,
    [Symbol.dispose]() {
      setInkApiPrepareFetchForTests(null);
      stub[Symbol.dispose]();
      bridge[Symbol.dispose]();
    },
  };
}

it("keeps a matching folder local until its owner chooses a destination and reviews that save", async () => {
  const { innerWidth, innerHeight } = window;
  await page.viewport(320, 568);
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
  const renamed = "MountingAssembly".repeat(4);
  using server = serve((body) => {
    if (!body) return local;
    if (body.action !== "preview") return saved;
    return body.projectId
      ? {
          ...preview,
          projects: preview.projects.map((project) => ({ ...project, name: renamed })),
          cloudSave: 4,
          localChanges: ["motor.ink", "main.ink"],
          cloudChanges: ["main.ink", "bracket.ink"],
          cloudOnly: ["legacy.bin"],
          review: "selected-save",
        }
      : preview;
  });
  await using screen = await show();
  await comeBack();
  expect(server.calls).toEqual([
    expect.objectContaining({ body: undefined, url: endpoint, token: null }),
  ]);
  expect(server.calls.every(({ token }) => token === null)).toBe(true);
  await screen.getByRole("button", { name: "Save to Ink Cloud" }).click();
  await expect.element(page.getByText(".env")).toBeVisible();
  await expect.element(button("Create project")).toBeDisabled();
  expect(server.calls.map(({ body }) => body)).toEqual([undefined, { action: "preview" }]);
  const destination = page.getByRole("combobox", { name: "Destination" });
  await destination.click();
  await page.getByRole("option", { name: "Gimbal" }).click();
  await expect.element(destination).toHaveTextContent(renamed);
  const field = destination.element();
  expect(field.scrollWidth).toBeLessThanOrEqual(field.clientWidth);
  expect(field.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
  for (const [name, path] of [
    ["Replaced in Ink Cloud", "main.ink"],
    ["Added to this folder", "bracket.ink"],
    ["Only in Ink Cloud", "legacy.bin"],
  ] as const) {
    await expect.element(page.getByRole("list", { name }).getByText(path)).toBeVisible();
  }
  await button("Link project").click();
  await expect.element(screen.getByText("Saved")).toBeVisible();
  expect(server.calls.map(({ body }) => body).slice(2, 4)).toEqual([
    { action: "preview", projectId: "32", ...identity },
    { action: "link", projectId: "32", expectedSave: 4, review: "selected-save", ...identity },
  ]);
  expect(server.calls.every(({ url }) => url === endpoint)).toBe(true);
  expect(server.calls[3]?.token).toBe("test-access");
});

it("recovers a lost create reply from the host's link without creating twice", async () => {
  let created = false;
  using server = serve((body) => {
    if (body?.action === "preview") return { ...preview, projects: [] };
    if (body?.action === "create") {
      created = true;
      throw new Error("Connection lost");
    }
    if (body?.action === "auto") return saved;
    return created ? { ...saved, state: "pending" } : local;
  });
  await using screen = await show();
  await screen.getByRole("button", { name: "Save to Ink Cloud" }).click();
  await button("Create project").click();
  await expect.element(page.getByText("Private save 3")).toBeVisible();
  await expect.element(page.getByText("Gimbal · Saved")).toBeVisible();
  expect(server.calls.map(({ body }) => body)).toEqual([
    undefined,
    { action: "preview" },
    { action: "create", name: project.title, review: "new-project", ...identity },
    undefined,
    { action: "auto" },
  ]);
});

it("hides unavailable cloud setup but keeps recovery for linked folders", async () => {
  using server = serve((body, url) =>
    body?.action === "disconnect"
      ? local
      : { ...(url === endpoint ? local : saved), configured: false },
  );
  await using screen = await show(false);
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  await screen.rerender(
    <InkProjectSync project={{ ...project, environmentId: EnvironmentId.make("other") }} />,
  );
  await screen.getByRole("button", { name: /Sign in/ }).click();
  await button("Disconnect").click();
  await button("Disconnect folder").click();
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  expect(server.calls.map(({ body }) => body)).toEqual([
    undefined,
    undefined,
    { action: "disconnect" },
  ]);
});

it("does not offer an ordinary folder a sign-in flow this build cannot start", async () => {
  using server = serve(() => local);
  using _bridge = stubGlobal("desktopBridge", undefined);
  await using screen = await show(false);
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  expect(server.calls.map(({ body }) => body)).toEqual([undefined]);
});

it("does not post or show a saved state while signed out of an ordinary host", async () => {
  using server = serve(() => saved);
  const signIn = vi.fn(async () => true);
  using _bridge = stubGlobal("desktopBridge", { connectConfig, openExternal: signIn });
  await using screen = await show(false);
  await comeBack("online");
  await screen.getByRole("button", { name: /Sign in/ }).click();
  await button("Sign in to Ink Account").click();
  await vi.waitFor(() => expect(signIn).toHaveBeenCalledOnce());
  expect(server.calls).toHaveLength(1);
  expect(server.calls.every(({ token }) => token === null)).toBe(true);
});

it("checks managed folders without account credentials, serializes polls and ignores an old host after switching", async () => {
  using _timers = fakeTimers();
  const pending = Promise.withResolvers<SyncStatus>();
  let hold = false;
  let state: SyncStatus["state"] = "offline";
  using server = serve((body, at) => {
    if (at !== endpoint) return local;
    if (!body) return { ...saved, state: "pending" };
    if (hold) return pending.promise;
    return { ...saved, state };
  }, true);
  await using screen = await show(false);
  await expect.element(screen.getByText("Offline")).toBeVisible();
  state = "saved";
  await comeBack("online");
  await expect.element(screen.getByText("Saved")).toBeVisible();
  state = "pending";
  await comeBack();
  await expect.element(screen.getByText("Saving")).toBeVisible();
  hold = true;
  await act(() => vi.advanceTimersByTimeAsync(6_000));
  await vi.waitFor(() => expect(server.calls).toHaveLength(5));
  await comeBack("online");
  await act(() => vi.advanceTimersByTimeAsync(12_000));
  expect(server.calls.map(({ body }) => body?.action)).toEqual([
    undefined,
    "auto",
    "auto",
    "auto",
    "auto",
  ]);
  const signal = server.calls.at(-1)?.signal;
  await screen.rerender(
    <InkProjectSync project={{ ...project, environmentId: EnvironmentId.make("other") }} />,
  );
  expect(signal?.aborted).toBe(true);
  await act(() => pending.resolve(saved));
  await act(() => vi.advanceTimersByTimeAsync(12_000));
  await expect.element(screen.getByText("Save to Ink Cloud")).toBeVisible();
  expect(server.calls).toHaveLength(6);
  expect(server.calls.every(({ token }) => token === null)).toBe(true);
});

it.each(["copy", "reapply"])(
  "requires a fresh choice when the reviewed files change before %s",
  async (choice) => {
    let review = "first";
    const polling = Promise.withResolvers<void>();
    const resolving = Promise.withResolvers<SyncStatus>();
    using server = serve(async (body) => {
      if (body?.action === "resolve") return resolving.promise;
      if (body?.action === "auto" && review === "second") await polling.promise;
      return {
        ...saved,
        state: "review",
        localChanges: ["main.ink", "removed.ink"],
        localRemoved: ["removed.ink"],
        cloudChanges: ["main.ink", "remote.ink"],
        cloudSave: 5,
        review,
      };
    });
    await using screen = await show();
    await screen.getByRole("button", { name: /Needs review/ }).click();
    await expect.element(page.getByText("remote.ink")).toBeVisible();
    const rows = page.getByRole("list", { name: "Local changes" }).getByRole("listitem");
    await expect.element(rows.first()).toHaveTextContent("main.ink");
    await expect.element(rows.nth(1).getByText("removed.ink", { exact: true })).toBeVisible();
    await expect.element(rows.nth(1).getByText("Removed", { exact: true })).toBeVisible();
    const option = page.getByRole("radio", {
      name: choice === "copy" ? /Save a local copy/ : /Reapply my changes/,
    });
    await option.click();
    await expect.element(button("Confirm choice")).toBeEnabled();
    review = "second";
    await comeBack();
    await expect.element(option).toBeEnabled();
    await expect.element(button("Confirm choice")).toBeDisabled();
    await act(() => polling.resolve());
    await expect.element(option).not.toBeChecked();
    await expect.element(button("Confirm choice")).toBeDisabled();
    await option.click();
    await button("Confirm choice").click();
    await vi.waitFor(() => expect(server.calls.at(-1)?.body?.action).toBe("resolve"));
    await comeBack();
    expect(server.calls.at(-1)?.body).toEqual({
      action: "resolve",
      choice,
      review,
    });
    await act(() =>
      resolving.resolve(choice === "copy" ? { ...saved, copyPath: "/work/arm-local" } : saved),
    );
    if (choice === "copy") {
      await expect.element(button("Open copy")).toBeVisible();
      await comeBack();
      await expect.element(page.getByText(/Your local copy is in \/work\/arm-local/)).toBeVisible();
      await expect.element(button("Open copy")).toBeVisible();
    } else {
      await expect.element(screen.getByText("Saved")).toBeVisible();
    }
  },
);

it("makes a newer cloud save invalidate an open restore, including on the older history page", async () => {
  let save = 51;
  using server = serve((body) => {
    if (body?.action !== "history") return { ...saved, save };
    const start = save - Number(body.offset);
    const history = Array.from({ length: Math.min(50, start) }, (_, i) => ({
      n: start - i,
      at: "2026-01-01T00:00:00Z",
      message: "",
      version: "shared-version",
    }));
    return { ...saved, save, history, total: save, cloudSave: save };
  });
  await using screen = await show();
  await screen.getByRole("button", { name: /Saved/ }).click();
  await button("Save history").click();
  await button("Older saves").click();
  await button("Restore save 1").click();
  await expect.element(button("Confirm restore")).toBeVisible();
  save += 1;
  await comeBack();
  await expect.element(button("Confirm restore")).not.toBeInTheDocument();
  await expect.element(button("Restore save 1")).toBeDisabled();
  await button("Refresh history").click();
  await button("Restore save 3").click();
  await button("Confirm restore").click();
  expect(server.calls.map(({ body }) => body).filter((body) => body?.action === "restore")).toEqual(
    [{ action: "restore", ...identity, projectId: saved.projectId, save: 3, expectedSave: 52 }],
  );
});

it("discards restore permission when the same folder is relinked at the same save number", async () => {
  let current = saved;
  using server = serve((body) =>
    body?.action === "history"
      ? {
          ...current,
          history: [{ n: 1, at: "2026-01-01T00:00:00Z", message: "Old project", version: "v1" }],
          total: 1,
        }
      : current,
  );
  await using screen = await show();
  await screen.getByRole("button", { name: /Saved/ }).click();
  await button("Save history").click();
  await button("Restore save 1").click();
  await expect.element(button("Confirm restore")).toBeVisible();
  current = { ...saved, installationId: "another-installation", name: "Replacement" };
  await comeBack();
  await expect.element(page.getByText("Replacement · Saved")).toBeVisible();
  await expect.element(button("Confirm restore")).not.toBeInTheDocument();
  expect(server.calls.some(({ body }) => body?.action === "restore")).toBe(false);
});

it("keeps manual saves and disconnect explicit, even with unsent work offline", async () => {
  using server = serve((body) => {
    if (body?.action === "disconnect") return local;
    if (body?.action === "save")
      return { ...saved, state: "offline", message: "Check the connection." };
    return { ...saved, state: "pending", localChanges: ["frame.ink"] };
  });
  await using screen = await show();
  await screen.getByRole("button", { name: /Saving/ }).click();
  await button("Save now").click();
  await expect.element(page.getByText("Check the connection.")).toBeVisible();
  await button("Disconnect").click();
  await expect.element(page.getByText(/Unsent changes will stay/)).toBeVisible();
  expect(server.calls.at(-1)?.body).toEqual({ action: "save" });
  await button("Disconnect folder").click();
  await expect.element(screen.getByText("Save to Ink Cloud")).toBeVisible();
  await comeBack();
  expect(server.calls.at(-1)?.body).toEqual({ action: "disconnect" });
  expect(server.calls.at(-1)?.token).toBeNull();
});

it("requires the server’s interrupted-save warning to be confirmed separately", async () => {
  using server = serve((body) => {
    if (body?.action !== "disconnect") return { ...saved, state: "offline" };
    if (body.review) return local;
    return { ...saved, state: "paused", review: "interrupted", message: "A save was interrupted." };
  });
  await using screen = await show();
  await screen.getByRole("button", { name: /Offline/ }).click();
  await button("Disconnect").click();
  await button("Disconnect folder").click();
  await expect.element(page.getByText("A save was interrupted.")).toBeVisible();
  await comeBack();
  await button("Disconnect anyway").click();
  await expect.element(screen.getByText("Save to Ink Cloud")).toBeVisible();
  expect(
    server.calls.filter(({ body }) => body?.action === "disconnect").map(({ body }) => body),
  ).toEqual([{ action: "disconnect" }, { action: "disconnect", review: "interrupted" }]);
});
