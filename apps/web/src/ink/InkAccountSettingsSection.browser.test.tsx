import { expect, it, vi } from "vite-plus/test";
import { AUTHKIT_SESSION_STORAGE_KEY } from "@t3tools/client-runtime/relay";
import { page } from "vite-plus/test/browser";

import "../index.css";
import { signedInAccount, accountStatus, connectConfig } from "../../test/inkAccount";
import { act, render, stubGlobal } from "../../test/render";
import {
  createRootRoute,
  createRouter,
  createMemoryHistory,
  createRoute,
  RouterProvider,
} from "@tanstack/react-router";
import { Route as Settings } from "../routes/_chat.settings";
import { Route as General } from "../routes/_chat.settings.general";
import { UsagePage } from "../components/usage/UsagePage";
import { SidebarProvider } from "../components/ui/sidebar";

const account = await vi.hoisted(async () =>
  (await import("../../test/inkAccount")).loadTestInkAccount(),
);

async function loadSignedInAccount() {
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
}

function setupAccount() {
  const openExternal = vi.fn(async () => true);
  const desktop = stubGlobal("desktopBridge", {
    connectConfig,
    openExternal,
    getLocalEnvironmentEnabled: () => true,
    getClientSettings: async () => ({}),
  });
  const status = vi.fn(async () => Response.json(accountStatus));
  const network = globalThis.fetch.bind(globalThis);
  const fetch = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input === "/api/ink/cloud/sync")
      return Response.json({ managed: false, configured: false });
    return input === "/api/ink/cloud/status" ? status() : network(input, init);
  });
  return {
    openExternal,
    status,
    [Symbol.dispose]() {
      fetch[Symbol.dispose]();
      desktop[Symbol.dispose]();
    },
  };
}

it("keeps Ink Account in the compact rail and General, from sign-in through sign-out", async () => {
  const { innerWidth, innerHeight } = window;
  await page.viewport(640, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
  };
  using server = setupAccount();
  await account.signOut();
  const root = createRootRoute();
  const chat = createRoute({ getParentRoute: () => root, id: "_chat" });
  const settings = Settings.update({ getParentRoute: () => chat, path: "/settings" } as never);
  const general = General.update({ getParentRoute: () => settings, path: "/general" } as never);
  const router = createRouter({
    routeTree: root.addChildren([chat.addChildren([settings.addChildren([general])])]),
    history: createMemoryHistory({ initialEntries: ["/settings/general"] }),
  });
  await router.load();
  await using _screen = await render(
    <SidebarProvider>
      <RouterProvider router={router} />
    </SidebarProvider>,
    { router: false },
  );
  const rail = page.getByRole("navigation", { name: "Settings sections" });
  const signIn = rail.getByRole("button", { name: "Sign in to Ink Account" });
  await expect.element(signIn).toBeVisible();
  await expect.element(signIn).toHaveAttribute("data-size", "icon");
  const section = () => page.elementLocator(document.querySelector("#ink-account")!);
  await expect.element(section().getByRole("heading", { name: "Ink Account" })).toBeVisible();
  await section().getByRole("button", { name: "Sign in to Ink Account" }).click();
  await vi.waitFor(() => expect(server.openExternal).toHaveBeenCalledOnce());

  await act(loadSignedInAccount);
  await expect.element(rail.getByRole("button", { name: "Ink account" })).toBeVisible();
  await expect.element(section().getByText("Alex Lee")).toBeVisible();
  await expect.element(section().getByText("alex@example.com")).toBeVisible();
  await expect.element(section().getByRole("progressbar")).toHaveAttribute("aria-valuenow", "72");
  await page.viewport(1280, 740);
  const accountButton = rail.getByRole("button", { name: "Ink account" });
  await expect.element(accountButton).toHaveAttribute("data-size", "default");
  const modal = page.getByRole("dialog", { name: "Settings" }).element().getBoundingClientRect();
  for (const item of [accountButton.element(), section().element()]) {
    const bounds = item.getBoundingClientRect();
    expect(bounds.top).toBeGreaterThanOrEqual(modal.top);
    expect(bounds.bottom).toBeLessThanOrEqual(modal.bottom);
  }
  await section().getByRole("button", { name: "Manage account" }).click();
  await expect.element(page.getByRole("dialog", { name: "Ink account" })).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Ink account" });
  await expect.element(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "72");
  expect(dialog.getByRole("navigation").query()).toBeNull();
  const bounds = dialog.element().getBoundingClientRect();
  expect(bounds.width).toBeLessThan(600);
  expect(bounds.height).toBeLessThan(400);
  await dialog.getByRole("button", { name: "Close" }).click();
  await section().getByRole("button", { name: "Sign out" }).click();
  await expect
    .element(rail.getByRole("button", { name: "Sign in to your Ink account" }))
    .toBeVisible();
  await expect
    .element(section().getByRole("button", { name: "Sign in to Ink Account" }))
    .toBeVisible();
});

it.each([true, false])("shows Ink Cloud in Usage (signed in: %s)", async (signedIn) => {
  using server = setupAccount();
  if (signedIn) await loadSignedInAccount();
  else await account.signOut();
  await using _screen = await render(
    <SidebarProvider>
      <UsagePage />
    </SidebarProvider>,
    { router: "/usage" },
  );
  const usage = page.getByRole("dialog", { name: "Usage" });
  if (signedIn) {
    await expect.element(usage.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "72");
    await expect.element(usage.getByText("Pro", { exact: true })).toBeVisible();
  } else {
    await expect
      .element(usage.getByRole("button", { name: "Sign in to Ink Account" }))
      .toBeVisible();
    expect(server.status).not.toHaveBeenCalled();
  }
});
