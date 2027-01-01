import { AUTHKIT_SESSION_STORAGE_KEY } from "@t3tools/client-runtime/relay";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../../index.css";
import { connectConfig, signedInAccount } from "../../../test/inkAccount";
import { textContrast } from "../../../test/contrast";
import { render, stubGlobal } from "../../../test/render";
import { ToastProvider } from "../../components/ui/toast";
import { InkShareControl } from "./InkShareControl";
import { useInkViewerStore } from "../viewer/viewerStore";

const account = await vi.hoisted(async () =>
  (await import("../../../test/inkAccount")).loadTestInkAccount(),
);

async function signInTestAccount() {
  localStorage.setItem(
    AUTHKIT_SESSION_STORAGE_KEY,
    JSON.stringify({
      ...account.config,
      ...signedInAccount.identity,
      accessToken: "test-access-token",
      refreshToken: "",
      expiresAtMs: Date.UTC(2099, 0, 1),
    }),
  );
  await account.syncFromStorage();
}

function mountVisibleScene(): AsyncDisposable {
  const network = globalThis.fetch.bind(globalThis);
  const config = stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    input === "/api/ink/cloud/sync"
      ? Promise.resolve(Response.json({ managed: false, configured: false }))
      : network(input, init),
  );
  useInkViewerStore.setState({
    open: true,
    sceneVisible: true,
    activeTarget: { projectId: "proj-1" },
    engineState: {
      file: "gantry.ink",
      fileAbs: "/tmp/proj/gantry.ink",
      bundleRevision: 7,
      project: "/tmp/proj",
      catalog: [],
      checks: [],
      overlays: [],
    } as unknown as ReturnType<typeof useInkViewerStore.getState>["engineState"],
  });
  return {
    async [Symbol.asyncDispose]() {
      config[Symbol.dispose]();
      await account.signOut();
      useInkViewerStore.setState({
        open: false,
        sceneVisible: false,
        activeTarget: null,
        engineState: null,
      });
    },
  };
}

function renderShareControl() {
  return render(
    <ToastProvider>
      <div className="flex h-12 items-center justify-end px-4">
        <InkShareControl />
      </div>
    </ToastProvider>,
  );
}

describe("InkShareControl", () => {
  it("prompts signed-out users to sign in with a direct Sign in button", async () => {
    await account.signOut();
    await using _scene = mountVisibleScene();
    const openExternal = vi.fn<(url: string) => Promise<boolean>>(async () => true);
    using _desktop = stubGlobal("desktopBridge", { connectConfig, openExternal });

    await using view = await renderShareControl();

    const trigger = view.getByRole("button", { name: "Share" });
    await expect.element(trigger).toBeVisible();
    await trigger.click();

    await expect
      .element(
        page.getByText("Sign in to your Ink Account to publish this project or create a 3D link"),
      )
      .toBeVisible();
    const signInBtn = page.getByRole("button", { name: "Sign in" });
    await expect.element(signInBtn).toBeVisible();
    await signInBtn.click();

    await expect.poll(() => openExternal.mock.calls.length).toBe(1);
    expect(String(openExternal.mock.calls[0]?.[0])).toContain("https://auth.ink.test/");
  });

  it("uploads the active model when signed in, copies with toast, opens in browser, and removes the link", async () => {
    await signInTestAccount();
    await using _scene = mountVisibleScene();

    const openExternal = vi.fn<(url: string) => Promise<boolean>>(async () => true);
    using _desktop = stubGlobal("desktopBridge", { connectConfig, openExternal });
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    const clipboardSpy = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText);
    using _restoreClipboard = { [Symbol.dispose]: () => clipboardSpy.mockRestore() };

    const seenRequests: Array<{
      readonly method: string;
      readonly url: string;
      readonly token: string | null;
      readonly body: unknown;
    }> = [];
    const network = globalThis.fetch.bind(globalThis);
    using _fetch = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/ink/p/proj-1/share")) {
        const headers = new Headers(init?.headers);
        seenRequests.push({
          method: init?.method ?? "GET",
          url,
          token: headers.get("x-ink-cloud-token"),
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return Response.json(
          {
            id: "AbCdEf12345",
            url: "https://inkbuild.com/s/AbCdEf12345",
            viewerUrl: "https://inkbuild.com/s/AbCdEf12345/",
            previewUrl: "https://inkbuild.com/s/AbCdEf12345/preview.png",
            title: "gantry",
          },
          { status: 201 },
        );
      }
      if (url.endsWith("/api/ink/p/proj-1/share/AbCdEf12345") && init?.method === "DELETE") {
        const headers = new Headers(init?.headers);
        seenRequests.push({
          method: "DELETE",
          url,
          token: headers.get("x-ink-cloud-token"),
          body: null,
        });
        return Response.json({ id: "AbCdEf12345", deleted: true }, { status: 200 });
      }
      return network(input, init);
    });

    await using view = await renderShareControl();

    await view.getByRole("button", { name: "Share" }).click();
    const createBtn = page.getByRole("button", { name: "Create share link" });
    await expect.element(createBtn).toBeVisible();
    await createBtn.click();

    await expect.element(page.getByText("https://inkbuild.com/s/AbCdEf12345")).toBeVisible();
    expect(seenRequests).toEqual([
      {
        method: "POST",
        url: "/api/ink/p/proj-1/share",
        token: "test-access-token",
        body: { title: "gantry" },
      },
    ]);

    const copyBtn = page.getByRole("button", { name: /Copy link|Copied/ });
    await expect.element(copyBtn).toBeVisible();
    await copyBtn.click();
    await expect
      .poll(() =>
        writeText.mock.calls.some((call) => call[0] === "https://inkbuild.com/s/AbCdEf12345"),
      )
      .toBe(true);
    await expect.element(page.getByText("Share link copied")).toBeVisible();

    const openBtn = page.getByRole("button", { name: "Open in browser" });
    await expect.element(openBtn).toBeVisible();
    await openBtn.click();
    await expect.poll(() => openExternal.mock.calls.length).toBe(1);
    expect(openExternal.mock.calls[0]?.[0]).toBe("https://inkbuild.com/s/AbCdEf12345");

    const removeBtn = page.getByRole("button", { name: "Remove link" });
    await expect.element(removeBtn).toBeVisible();
    await removeBtn.click();
    await expect.element(page.getByText("Share link removed")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Create share link" })).toBeVisible();
    expect(seenRequests[1]).toEqual({
      method: "DELETE",
      url: "/api/ink/p/proj-1/share/AbCdEf12345",
      token: "test-access-token",
      body: null,
    });
  });

  it("keeps a link created across a rebuild available to copy until the model changes", async () => {
    await signInTestAccount();
    await using _scene = mountVisibleScene();
    using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const url = "https://inkbuild.com/s/rebuilt";
    const upload = Promise.withResolvers<Response>();
    const network = globalThis.fetch.bind(globalThis);
    using _fetch = stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const path = input instanceof Request ? input.url : String(input);
      if (path.endsWith("/proj-1/share")) return upload.promise;
      return network(input, init);
    });

    await using view = await renderShareControl();
    await view.getByRole("button", { name: "Share" }).click();
    await page.getByRole("button", { name: "Create share link" }).click();
    const model = useInkViewerStore.getState().engineState!;
    useInkViewerStore.setState({ engineState: { ...model, bundleRevision: 8 } });
    upload.resolve(Response.json({ id: "rebuilt", url }));
    await expect.poll(() => clipboard.mock.calls).toEqual([[url]]);
    await expect.element(page.getByText("Interactive 3D link ready")).toBeVisible();
    await page.getByRole("button", { name: /Copy link|Copied/ }).click();
    await expect.poll(() => clipboard.mock.calls).toEqual([[url], [url]]);

    useInkViewerStore.setState({
      engineState: { ...model, file: "arm.ink", fileAbs: "/tmp/proj/arm.ink" },
    });
    await expect.element(page.getByRole("button", { name: "Create share link" })).toBeVisible();
    expect(page.getByText("Interactive 3D link ready").query()).toBeNull();
  });

  it("keeps the current link available if removing it fails", async () => {
    await signInTestAccount();
    await using _scene = mountVisibleScene();
    using _clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const url = "https://inkbuild.com/s/keep";
    const network = globalThis.fetch.bind(globalThis);
    using _fetch = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = input instanceof Request ? input.url : String(input);
      if (path.endsWith("/proj-1/share")) return Response.json({ id: "keep", url });
      if (path.endsWith("/proj-1/share/keep") && init?.method === "DELETE") {
        return Response.json({ error: "Could not remove link" }, { status: 503 });
      }
      return network(input, init);
    });

    await using view = await renderShareControl();
    await view.getByRole("button", { name: "Share" }).click();
    await page.getByRole("button", { name: "Create share link" }).click();
    const remove = page.getByRole("button", { name: "Remove link" });
    await remove.click();
    await expect.element(page.getByText("Could not remove link")).toBeVisible();
    await expect.element(page.getByText(url)).toBeVisible();
    await expect.element(remove).toBeEnabled();
  });

  it("shows an actionable inline error when Ink Cloud is unreachable", async () => {
    await signInTestAccount();
    await using _scene = mountVisibleScene();
    using _desktop = stubGlobal("desktopBridge", {
      connectConfig,
      openExternal: vi.fn<(url: string) => Promise<boolean>>(async () => true),
    });
    const network = globalThis.fetch.bind(globalThis);
    using _fetch = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/ink/p/proj-1/share")) {
        return Response.json(
          {
            code: "unreachable",
            error: "Could not reach Ink Cloud. Check your connection and try again.",
          },
          { status: 502 },
        );
      }
      return network(input, init);
    });

    await using view = await renderShareControl();

    await view.getByRole("button", { name: "Share" }).click();
    await page.getByRole("button", { name: "Create share link" }).click();
    const message = page.getByText(
      "Could not reach Ink Cloud. Check your connection and try again.",
    );
    await expect.element(message).toBeVisible();
    expect(textContrast(message.element())).toBeGreaterThanOrEqual(4.5);
    await expect.element(page.getByRole("button", { name: "Create share link" })).toBeVisible();
  });
});
