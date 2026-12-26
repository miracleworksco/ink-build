import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../test/render";
import { InkVendorSettingsSection } from "./InkVendorSettingsSection";
import { useInkProcurementStore } from "./useInkProcurement";

type Status = {
  vendor: string;
  configured: boolean;
  last4: string | null;
  fromEnvironment: boolean;
};

/** A host that keeps keys to itself and answers with what a real one would show. */
function stubVendorServer(options: { readonly failSave?: boolean } = {}) {
  const saved = new Map<string, Record<string, string>>();
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];
  const status = (): Status[] =>
    ["fabworks", "digikey", "mouser", "craftcloud"].map((vendor) => {
      const values = saved.get(vendor);
      const secret = values ? Object.values(values).at(-1)! : "";
      return {
        vendor,
        configured: values !== undefined,
        last4: secret.length >= 12 ? secret.slice(-4) : null,
        fromEnvironment: vendor === "craftcloud",
      };
    });
  const refreshShop = vi.fn(async (_options?: { readonly keysChanged?: boolean }) => {});
  const original = useInkProcurementStore.getState().refreshShop;
  useInkProcurementStore.setState({ refreshShop });
  const fetch = stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ method, url, ...(body ? { body } : {}) });
      const vendor = url.split("/api/ink/vendor-credentials/")[1];
      if (method === "PUT" && vendor) {
        if (options.failSave) return Response.json({ error: "disk full" }, { status: 500 });
        saved.set(vendor, (body as { values: Record<string, string> }).values);
      }
      if (method === "DELETE" && vendor) saved.delete(vendor);
      return Response.json({ vendors: status() });
    }),
  );
  return {
    requests,
    refreshShop,
    [Symbol.dispose]() {
      fetch[Symbol.dispose]();
      useInkProcurementStore.setState({ refreshShop: original });
    },
  };
}

it("adds a two-part DigiKey key, shows only its last four, and removes it", async () => {
  using server = stubVendorServer();
  await using screen = await render(<InkVendorSettingsSection />);
  await expect.element(screen.getByText("Ready · No key needed")).toBeVisible();
  await expect.element(screen.getByText("OSH Cut", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("From host environment")).toBeVisible();

  await screen.getByRole("button", { name: "Add DigiKey key" }).click();
  await expect
    .element(screen.getByRole("link", { name: /Get a key/ }))
    .toHaveAttribute("href", "https://developer.digikey.com/");
  await expect.element(screen.getByLabelText("DigiKey Client ID")).toHaveFocus();
  await screen.getByLabelText("DigiKey Client ID").fill("client-123");
  await screen.getByLabelText("DigiKey Client secret").fill("secret-0123456789-zz99");
  expect(screen.getByLabelText("DigiKey Client secret").element()).toHaveAttribute(
    "type",
    "password",
  );
  await screen.getByRole("button", { name: "Save" }).click();

  await expect.element(screen.getByText("Key saved")).toBeVisible();
  await expect.element(screen.getByText("Ends in zz99")).toBeVisible();
  expect(screen.getByText("secret-0123456789-zz99").query()).toBeNull();
  expect(server.requests.find((r) => r.method === "PUT")).toEqual({
    method: "PUT",
    url: "/api/ink/vendor-credentials/digikey",
    body: {
      values: { DIGIKEY_CLIENT_ID: "client-123", DIGIKEY_CLIENT_SECRET: "secret-0123456789-zz99" },
    },
  });
  // The open order re-prices with the new key, retiring live quotes made without it.
  expect(server.refreshShop).toHaveBeenCalledTimes(1);
  expect(server.refreshShop).toHaveBeenCalledWith({ keysChanged: true });

  await screen.getByRole("button", { name: "Remove DigiKey key" }).click();
  await expect.element(screen.getByRole("button", { name: "Add DigiKey key" })).toBeVisible();
  expect(screen.getByText("Key saved").query()).toBeNull();
  expect(server.requests.at(-1)).toEqual({
    method: "DELETE",
    url: "/api/ink/vendor-credentials/digikey",
  });
  expect(server.refreshShop).toHaveBeenCalledTimes(2);
});

it("keeps the form open and says so when the host can't save the key", async () => {
  using server = stubVendorServer({ failSave: true });
  await using screen = await render(<InkVendorSettingsSection />);
  await screen.getByRole("button", { name: "Add Mouser key" }).click();
  await screen.getByLabelText("Mouser API key").fill("mouser-0123456789");
  await screen.getByRole("button", { name: "Save" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Couldn't update the Mouser key.");
  await expect.element(screen.getByLabelText("Mouser API key")).toBeVisible();
  expect(server.refreshShop).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(screen.getByRole("alert").query()).toBeNull();
});
