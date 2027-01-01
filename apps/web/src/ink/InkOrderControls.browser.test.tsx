import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../index.css";

import { render } from "../../test/render";
import { toastManager } from "../components/ui/toast";
import {
  OrderMenu,
  OrderStatus,
  VendorMenu,
  VendorButton,
  type ActionContext,
} from "./InkOrderControls";
import { openExternalUrl, useCopied } from "./inkBuyHelpers";
import { VendorGroupSection } from "./InkPartsRows";
import type { OrderGroup } from "./inkProcurement.logic";
import { useInkProcurementStore } from "./useInkProcurement";

const clipboard = vi.hoisted(() => ({ write: vi.fn(async (_text: string) => true) }));
vi.mock("../hooks/useCopyToClipboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/useCopyToClipboard")>()),
  writeTextToClipboard: clipboard.write,
}));

const signIn = vi.hoisted(() => vi.fn());
vi.mock("../components/account/useInkSignIn", () => ({
  useInkSignIn: () => ({ startingSignIn: false, signIn }),
}));
vi.mock("../cloud/publicConfig", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../cloud/publicConfig")>()),
  hasInkAccountConfig: () => true,
}));

const GROUP: OrderGroup = {
  key: "buy:McMaster-Carr",
  vendor: "McMaster-Carr",
  category: "buy",
  lines: [],
  subtotal: null,
  currency: undefined,
  needsQuote: false,
  customFab: false,
  priceFreshness: null,
  quote: null,
  handoffs: [],
  listText: null,
  problems: [],
  advisories: [],
  unpricedCount: 0,
};

const CTX: ActionContext = {
  outdated: false,
  live: { status: "idle" },
  copied: null,
  copy: () => undefined,
  runLive: () => undefined,
};

function orderStatusState(): Disposable {
  return {
    [Symbol.dispose]: () =>
      useInkProcurementStore.setState({ live: { status: "idle" }, exported: { status: "idle" } }),
  };
}

it("hands only web pages to the browser or the system shell", async () => {
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  for (const url of [
    "javascript:alert(document.domain)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "t3://app/index.html",
    "not a url",
  ])
    openExternalUrl(url);
  expect(opened).not.toHaveBeenCalled();
  openExternalUrl("https://www.mcmaster.com/order/");
  expect(opened).toHaveBeenCalledWith(
    "https://www.mcmaster.com/order/",
    "_blank",
    "noopener,noreferrer",
  );
});

it("does not open a bulk-order page after a failed copy", async () => {
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  using addToast = vi.spyOn(toastManager, "add");
  clipboard.write.mockResolvedValueOnce(false);
  function Bulk() {
    const { copy, copied } = useCopied();
    return (
      <VendorButton
        ctx={{ ...CTX, copy, copied }}
        group={GROUP}
        action={{
          id: "open-pad",
          label: "Bulk order",
          url: "https://example.test/order",
          copyText: "x",
        }}
      />
    );
  }
  await using screen = await render(<Bulk />);
  await screen.getByRole("button", { name: "Bulk order" }).click();
  await vi.waitFor(() =>
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" })),
  );
  expect(opened).not.toHaveBeenCalled();
});

it("does not navigate if a price refresh starts while bulk order is copying", async () => {
  using _state = orderStatusState();
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  let finish: (() => void) | undefined;
  await using screen = await render(
    <VendorButton
      ctx={{
        ...CTX,
        copy: (_key, _text, after) => {
          finish = after;
        },
      }}
      group={GROUP}
      action={{
        id: "open-pad",
        label: "Bulk order",
        url: "https://example.test/order",
        copyText: "x",
      }}
    />,
  );
  await screen.getByRole("button", { name: "Bulk order" }).click();
  useInkProcurementStore.setState({ live: { status: "running", vendor: null } });
  expect(finish).toBeDefined();
  finish!();
  expect(opened).not.toHaveBeenCalled();
});

it("shows a save that follows a failed price check", async () => {
  using _state = orderStatusState();
  const failedCheck = { status: "failed", error: "Digi-Key timed out", vendor: null } as const;
  useInkProcurementStore.setState({ live: failedCheck, exported: { status: "saving" } });
  await using screen = await render(<OrderStatus onLive={() => undefined} />);
  await expect.element(screen.getByText("Saving…")).toBeVisible();

  useInkProcurementStore.setState({ exported: { status: "saved", relativeDir: "o", dir: "/o" } });
  await expect.element(screen.getByText("Saved")).toBeVisible();

  useInkProcurementStore.setState({ exported: { status: "error", error: "disk full" } });
  await expect.element(screen.getByText("disk full")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Price check failed");
});

it("offers a sign-in when a live check needs one, and never when it would not help", async () => {
  using _state = orderStatusState();
  const refused = { status: "failed", error: "Your sign-in expired.", vendor: null } as const;
  useInkProcurementStore.setState({ live: { ...refused, refusal: "signed-out" } });
  await using screen = await render(<OrderStatus onLive={() => undefined} />);
  const button = screen.getByRole("button", { name: "Sign in" });
  await button.click();
  expect(signIn).toHaveBeenCalledOnce();
  useInkProcurementStore.setState({ live: { ...refused, refusal: "unauthorized" } });
  await expect.element(screen.getByText("Your sign-in expired.")).toBeVisible();
  await expect.element(button).toBeVisible();
  useInkProcurementStore.setState({ live: { ...refused, refusal: "offline" } });
  await expect.element(screen.getByText(/Ink is offline/)).toBeVisible();
  expect(button.query()).toBeNull();
});

it("explains a failed whole-order price check and packet save inline", async () => {
  using _state = orderStatusState();
  useInkProcurementStore.setState({
    live: { status: "failed", error: "Digi-Key timed out", vendor: null },
  });
  await using screen = await render(<OrderStatus onLive={() => undefined} />);
  const priceCheck = screen.getByText("Prices are stale. Digi-Key timed out");
  await expect.element(priceCheck).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  useInkProcurementStore.setState({
    live: { status: "idle" },
    exported: { status: "error", error: "EACCES: permission denied, mkdir 'orders'" },
  });
  await expect.element(screen.getByText(/EACCES/)).not.toBeVisible();
  await screen.getByText("Save failed").click();
  await expect.element(screen.getByText(/EACCES/)).toBeVisible();
});

it("confirms a copy picked from a vendor's menu, which closes as it copies", async () => {
  clipboard.write.mockClear();
  using addToast = vi.spyOn(toastManager, "add");
  await using screen = await render(
    <VendorMenu
      group={GROUP}
      actions={[{ id: "copy-pad", label: "Copy order pad", copyText: "91292A112\t8" }]}
      ctx={CTX}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "More for McMaster-Carr" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Copy order pad" }));

  expect(clipboard.write).toHaveBeenCalledWith("91292A112\t8");
  await vi.waitFor(() =>
    expect(addToast).toHaveBeenCalledWith({ type: "info", title: "Copied for McMaster-Carr" }),
  );
});

it.each([
  ["is refused", () => clipboard.write.mockRejectedValueOnce(new Error("denied"))],
  ["writes nothing", () => clipboard.write.mockResolvedValueOnce(false)],
])("says so when a menu copy %s", async (_case, failNextWrite) => {
  using addToast = vi.spyOn(toastManager, "add");
  failNextWrite();
  await using screen = await render(
    <VendorMenu
      group={GROUP}
      actions={[{ id: "copy-pad", label: "Copy order pad", copyText: "91292A112\t8" }]}
      ctx={CTX}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "More for McMaster-Carr" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Copy order pad" }));

  await vi.waitFor(() =>
    expect(addToast).toHaveBeenCalledWith({
      type: "error",
      title: "Couldn’t copy for McMaster-Carr",
    }),
  );
});

it.each([288, 320, 360])("keeps vendor headers inside a %ipx panel", async (width) => {
  const busy = (vendor: string): OrderGroup => ({
    ...GROUP,
    key: `buy:${vendor}`,
    vendor,
    subtotal: 12345.67,
    currency: "USD",
    unpricedCount: 12,
  });
  await using screen = await render(
    <div data-testid="panel" style={{ width }} className="@container/parts flex flex-col">
      {["OSH Cut", "WestCoast Products", "A custom fabrication shop with a long name"].map(
        (vendor) => (
          <VendorGroupSection
            key={vendor}
            group={busy(vendor)}
            actions={{ ...CTX, live: { status: "running", vendor } }}
            onOpenPart={() => undefined}
          />
        ),
      )}
    </div>,
  );
  await expect.element(screen.getByText("Getting quote…").first()).toBeVisible();
  const panel = screen.getByTestId("panel").element().getBoundingClientRect();
  for (const header of screen.container.querySelectorAll("header")) {
    for (const element of header.querySelectorAll("*")) {
      expect(element.getBoundingClientRect().right).toBeLessThanOrEqual(panel.right + 0.5);
    }
  }
  // The supplier name must never run under the price.
  const wcp = screen.getByRole("region", { name: "WestCoast Products" }).element();
  const name = wcp.querySelector("header > span")!.getBoundingClientRect();
  const price = [...wcp.querySelectorAll("header span")]
    .find((span) => span.textContent === "$12,345.67")!
    .getBoundingClientRect();
  expect(name.right <= price.left || name.bottom <= price.top).toBe(true);
});

it("offers the refresh, not a save that cannot work, after the whole-order check fails", async () => {
  using _state = orderStatusState();
  const exportPacket = vi.fn(async () => undefined);
  const original = useInkProcurementStore.getState().exportPacket;
  using _restore = {
    [Symbol.dispose]: () => useInkProcurementStore.setState({ exportPacket: original }),
  };
  useInkProcurementStore.setState({
    live: { status: "failed", error: "Digi-Key timed out", vendor: null },
    exportPacket,
  });
  const onLive = vi.fn();
  await using screen = await render(
    <>
      <OrderMenu canAct canAskLive onLive={onLive} />
      <OrderStatus onLive={onLive} />
    </>,
  );
  await screen.getByRole("button", { name: "More for this order" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Save order packet" })).toBeDisabled();
  await userEvent.keyboard("{Escape}");
  await screen.getByRole("button", { name: "Retry" }).click();
  expect(onLive).toHaveBeenCalledWith({ refresh: true });
  expect(exportPacket).not.toHaveBeenCalled();
});
