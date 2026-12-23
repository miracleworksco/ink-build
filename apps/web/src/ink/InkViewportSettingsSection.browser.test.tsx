import { expect, it, vi } from "vite-plus/test";

import "../index.css";
import { render } from "../../test/render";
import { InkViewportSettingsSection } from "./InkViewportSettingsSection";
import type { ViewportHandle } from "./vendor/ink-viewport.js";
import { inkViewportQualityOptions, useInkViewportQualitySync } from "./viewer/inkViewportQuality";
import {
  INK_VIEWPORT_QUALITY_STORAGE_KEY,
  TRACKPAD_PAN_KEY,
  useInkViewerStore,
} from "./viewer/viewerStore";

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
  for (const name of ["Auto", "Performance", "Standard", "Studio"]) {
    await expect.element(group.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect
    .element(group.getByRole("button", { name: "Auto", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText(/Performance right now/)).toBeVisible();

  // Auto reports the tier the viewport moved to.
  inkViewportQualityOptions().onQualityChange?.({ tier: "auto", resolved: "standard" });
  await expect.element(screen.getByText(/Standard right now/)).toBeVisible();

  await group.getByRole("button", { name: "Studio", exact: true }).click();

  expect(setQuality).toHaveBeenLastCalledWith("studio");
  expect(useInkViewerStore.getState().quality).toBe("studio");
  expect(localStorage.getItem(INK_VIEWPORT_QUALITY_STORAGE_KEY)).toBe("studio");
  await expect
    .element(group.getByRole("button", { name: "Studio", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText(/Live ambient occlusion/)).toBeVisible();

  await group.getByRole("button", { name: "Auto", exact: true }).click();
  expect(setQuality).toHaveBeenLastCalledWith("auto");
  expect(setQuality).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem(INK_VIEWPORT_QUALITY_STORAGE_KEY)).toBe("auto");
});

it("pans with two fingers only once asked to, on this device and the live viewport", async () => {
  using _setting = {
    [Symbol.dispose]: () => {
      localStorage.removeItem(TRACKPAD_PAN_KEY);
      useInkViewerStore.setState({ trackpadPan: false });
    },
  };
  const setScrollPans = vi.fn();
  const viewportRef = { current: { setScrollPans } as unknown as ViewportHandle };
  await using screen = await render(
    <>
      <InkViewportSettingsSection />
      <LiveViewport viewportRef={viewportRef} />
    </>,
  );
  const pan = screen.getByRole("switch", { name: "Trackpad: two-finger pan" });
  await expect.element(pan).not.toBeChecked();
  await pan.click();
  await expect.element(pan).toBeChecked();
  expect(setScrollPans).toHaveBeenLastCalledWith(true);
  expect(localStorage.getItem(TRACKPAD_PAN_KEY)).toBe("true");
  await pan.click();
  expect(setScrollPans).toHaveBeenLastCalledWith(false);
  expect(localStorage.getItem(TRACKPAD_PAN_KEY)).toBe("false");
});
