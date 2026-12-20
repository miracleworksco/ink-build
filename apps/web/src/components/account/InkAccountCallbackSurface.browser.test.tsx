import { StrictMode } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ToastProvider, toastManager } from "../ui/toast";
import { page } from "vite-plus/test/browser";
import { InkAccountCallbackSurface, InkSignInConfirmation } from "./InkAccountCallbackSurface";

const account = await vi.hoisted(async () =>
  (await import("../../../test/inkAccount")).loadTestInkAccount(),
);

it("keeps the sign-in title close to the wordmark on the compact card", async () => {
  using _pending = vi
    .spyOn(account, "completeSignIn")
    .mockImplementation(() => new Promise(() => {}));
  await using screen = await render(<InkAccountCallbackSurface />);
  const heading = screen.getByRole("heading", { level: 1 }).element();
  expect(getComputedStyle(heading).marginTop).toBe("16px");
});

it("confirms a successful callback once across the redirect and subsequent reloads", async () => {
  const { href, pathname, search } = window.location;
  using _restore = {
    [Symbol.dispose]: () => window.history.replaceState(null, "", href),
  };
  // A fragment-only return exercises location.replace without navigating the test frame away.
  using completeSignIn = vi
    .spyOn(account, "completeSignIn")
    .mockResolvedValueOnce({ returnTo: pathname + search + "#returned" });
  using add = vi.spyOn(toastManager, "add");
  await using screen = await render(
    <StrictMode>
      <InkAccountCallbackSurface />
    </StrictMode>,
  );
  await expect.poll(() => window.location.hash).toBe("#returned");
  expect(completeSignIn).toHaveBeenCalledOnce();
  expect(add).not.toHaveBeenCalled();
  const app = (
    <ToastProvider>
      <InkSignInConfirmation />
    </ToastProvider>
  );
  await screen.rerender(app);
  await expect.element(page.getByText("Signed in to Ink Build")).toBeVisible();
  await screen.rerender(null);
  await screen.rerender(app);
  expect(add).toHaveBeenCalledExactlyOnceWith({ type: "success", title: "Signed in to Ink Build" });
});
