import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { InkViewportSettingsSection } from "./InkViewportSettingsSection";
import type { ViewportHandle } from "./vendor/ink-viewport.js";
import { inkViewportQualityOptions, useInkViewportQualitySync } from "./viewer/inkViewportQuality";
import { INK_VIEWPORT_QUALITY_STORAGE_KEY, useInkViewerStore } from "./viewer/viewerStore";

function LiveViewport({ viewportRef }: { readonly viewportRef: { current: ViewportHandle } }) {
  useInkViewportQualitySync(viewportRef);
  return null;
}

/** Starts from no saved quality and leaves none behind. */
function freshQuality(): Disposable {
  const reset = () => {
    localStorage.removeItem(INK_VIEWPORT_QUALITY_STORAGE_KEY);
    useInkViewerStore.setState({ quality: "auto", resolvedQuality: "performance" });
  };
  reset();
  return { [Symbol.dispose]: reset };
}

it("picks a quality, saves it on this device, and applies it to the live viewport", async () => {
  using _quality = freshQuality();
  const setQuality = vi.fn();
  const viewportRef = { current: { setQuality } as unknown as ViewportHandle };

  await using screen = await render(
    <>
      <InkViewportSettingsSection />
      <LiveViewport viewportRef={viewportRef} />
    </>,
  );

  await expect.element(screen.getByText("3D viewer")).toBeVisible();
  const group = screen.getByRole("group", { name: "3D viewer quality" });
  for (const name of ["Auto", "Performance", "Standard", "Ink Build"]) {
    await expect.element(group.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect
    .element(group.getByRole("button", { name: "Auto", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText(/Performance right now/)).toBeVisible();

  // Auto reports the tier the viewport moved to.
  inkViewportQualityOptions().onQualityChange?.({ tier: "auto", resolved: "standard" });
  await expect.element(screen.getByText(/Standard right now/)).toBeVisible();

  await group.getByRole("button", { name: "Ink Build", exact: true }).click();

  expect(setQuality).toHaveBeenLastCalledWith("studio");
  expect(useInkViewerStore.getState().quality).toBe("studio");
  expect(localStorage.getItem(INK_VIEWPORT_QUALITY_STORAGE_KEY)).toBe("studio");
  await expect
    .element(group.getByRole("button", { name: "Ink Build", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText(/Live ambient occlusion/)).toBeVisible();

  await group.getByRole("button", { name: "Auto", exact: true }).click();
  expect(setQuality).toHaveBeenLastCalledWith("auto");
  expect(setQuality).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem(INK_VIEWPORT_QUALITY_STORAGE_KEY)).toBe("auto");
});
