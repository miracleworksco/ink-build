import { expect, it } from "vite-plus/test";
import "../index.css";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { InkModelLoadingBar } from "./InkModelLoadingBar";

it("keeps the rebuild label still as saves reset the part count", async () => {
  const rebuild = (total: number) => (
    <InkModelLoadingBar
      visible
      modelName="Gimbal"
      building
      refining={false}
      buildProgress={total ? { phase: "compiling", done: 39, total, elapsedMs: 140 } : null}
      loadingBundle={false}
      hasVisibleScene
      graceDelayMs={0}
    />
  );
  await using screen = await render(rebuild(0));
  const pill = () => screen.getByText("Rebuilding…").element().parentElement!;
  const width = pill().offsetWidth;
  await screen.rerender(rebuild(41));
  await expect
    .element(screen.getByRole("progressbar"))
    .toHaveAttribute("aria-valuetext", "39 / 41");
  expect(pill().offsetWidth).toBe(width);
});

it("keeps the model name and count readable until the final part finishes", async () => {
  const modelName = "Pan-tilt gimbal mounting bracket assembly";
  const bar = (done: number) => (
    <InkModelLoadingBar
      visible
      modelName={modelName}
      building
      refining={false}
      buildProgress={{ phase: "compiling", done, total: 343, elapsedMs: 500 }}
      loadingBundle={false}
      hasVisibleScene={false}
      graceDelayMs={0}
    />
  );
  await using screen = await render(bar(342));
  const label = screen.getByText("Building Pan-tilt gimbal mounting bracket assembly…").element();
  expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
  expect(label.scrollHeight).toBeLessThanOrEqual(label.clientHeight);
  const progress = screen.getByRole("progressbar");
  await expect.element(progress).toHaveAttribute("aria-valuenow", "99");
  await expect.element(progress).toHaveAttribute("aria-valuetext", "342 / 343 parts");
  await screen.rerender(bar(343));
  await expect.element(progress).toHaveAttribute("aria-valuenow", "100");
});

it("gives the model and part count their own lines in a narrow viewer", async () => {
  const previous = [innerWidth, innerHeight] as const;
  await page.viewport(232, 400);
  try {
    await using screen = await render(
      <InkModelLoadingBar
        visible
        building
        modelName="ShoulderTransmissionBearingCarrierLeftHand"
        refining={false}
        buildProgress={{ phase: "compiling", done: 1843, total: 2456, elapsedMs: 500 }}
        loadingBundle={false}
        hasVisibleScene={false}
        graceDelayMs={0}
      />,
    );
    const label = screen.getByText(/^Building /).element();
    const counter = screen.getByText("1843 / 2456 parts").element();
    expect(label.scrollHeight).toBeLessThanOrEqual(label.clientHeight);
    expect(label.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      counter.getBoundingClientRect().top,
    );
  } finally {
    await page.viewport(...previous);
  }
});
