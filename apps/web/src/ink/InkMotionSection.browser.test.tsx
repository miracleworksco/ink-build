import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../index.css";
import { render } from "../../test/render";
import { InkMotionSection } from "./InkMotionSection";
import { InkMotionCheck } from "./InkMotionCheck";
import { useInkViewerStore } from "./viewer/viewerStore";

it("keeps playing on a secondary press and commits keyboard scrubs", async () => {
  const initial = useInkViewerStore.getState();
  try {
    initial.setMotionScene("test", [0, 8], 2);
    await using _view = await render(<InkMotionSection />);
    await page.getByRole("button", { name: "Play" }).click();
    const range = page.getByRole("slider", { name: "Motion time" }).element() as HTMLInputElement;
    range.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 2 }));
    expect(useInkViewerStore.getState().motion.playing).toBe(true);
    range.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(useInkViewerStore.getState().motion).toMatchObject({
      playing: false,
      scrubbing: false,
      time: 2.08,
    });
    expect(range.getAttribute("aria-valuetext")).toBe("2.08 / 8.00 s");
  } finally {
    useInkViewerStore.setState(initial);
  }
});

it("says that Play is starting while the scene has no motion yet", async () => {
  const initial = useInkViewerStore.getState();
  try {
    initial.setMotionScene("test", [0, 8], 2);
    await using view = await render(<InkMotionSection />);
    await page.getByRole("button", { name: "Play" }).click();
    useInkViewerStore.getState().setMotionWaits(true);
    await expect.element(view.getByText("Starting…")).toBeVisible();
    useInkViewerStore.getState().setMotionWaits(false);
    await expect.element(view.getByText("2.00 / 8.00 s")).toBeVisible();
  } finally {
    useInkViewerStore.setState(initial);
  }
});

it("keeps a usable keyboard timeline beside a long duration in a narrow inspector", async () => {
  const initial = useInkViewerStore.getState();
  try {
    initial.setMotionScene("test", [0, 3600], 1234.5);
    await using view = await render(
      <div style={{ width: 206 }}>
        <InkMotionSection />
      </div>,
    );
    const range = view.getByRole("slider", { name: "Motion time" });
    (view.getByRole("button", { name: "Play" }).element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(range).toHaveFocus();
    expect(getComputedStyle(range.element()).boxShadow).toContain("inset");
    const track = range.element().getBoundingClientRect();
    expect(track.width).toBeGreaterThan(90);
    const readout = view.getByText("1234.5 / 3600.0 s").element();
    expect(readout.getBoundingClientRect().top).toBeGreaterThanOrEqual(track.bottom);
    await userEvent.keyboard("{Home}");
    expect(useInkViewerStore.getState().motion.time).toBe(0);
  } finally {
    useInkViewerStore.setState(initial);
  }
});

it("shows a clash time even without a named pair and disables checks while opening", async () => {
  const initial = useInkViewerStore.getState();
  try {
    useInkViewerStore.setState({
      openingModelPath: "next.ink",
      motionCheck: { status: "failed", pair: null, time: 0 },
    });
    await using _view = await render(<InkMotionCheck range={[0, 8]} />);
    await expect.element(page.getByRole("button", { name: "Check motion" })).toBeDisabled();
    await expect.element(page.getByText("≈ 0 s", { exact: true })).toBeVisible();
  } finally {
    useInkViewerStore.setState(initial);
  }
});
