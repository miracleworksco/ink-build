import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import type { MarkupStroke } from "./inkMarkup.logic";

const testState = vi.hoisted(() => ({
  toast: vi.fn((_toast: unknown) => `toast-${Math.random()}`),
  close: vi.fn(),
}));

vi.mock(import("../components/ui/toast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: { ...actual.toastManager, add: testState.toast, close: testState.close },
  };
});

import { InkMarkupControls, useInkMarkupStore } from "./InkMarkupOverlay";

const LINE: MarkupStroke = {
  tool: "draw",
  points: [
    [0, 0],
    [0.1, 0.1],
  ],
};
const POSE = { eye: [120, -180, 95], target: [0, 0, 20] } as const;

interface MarksToast {
  readonly title: string;
  readonly description?: string;
  readonly onClose: () => void;
  readonly actionProps: { readonly children: string; readonly onClick: () => void };
}

/** The `n`th toast raised (0-based), with its id. */
function toastAt(n: number) {
  const call = testState.toast.mock.calls[n];
  return { toast: call?.[0] as MarksToast, id: testState.toast.mock.results[n]?.value as string };
}

/** The markup controls over a fresh store, reset when the test ends. */
async function renderControls() {
  testState.toast.mockClear();
  testState.close.mockClear();
  const screen = await render(
    <InkMarkupControls
      visible
      selectedPart={null}
      onAskAboutPart={() => undefined}
      onClearSelection={() => undefined}
      onFrameSelection={() => undefined}
    />,
  );
  return {
    screen,
    async [Symbol.asyncDispose]() {
      for (const call of testState.toast.mock.calls) (call[0] as MarksToast).onClose();
      await screen[Symbol.asyncDispose]();
      useInkMarkupStore.getState().reset();
    },
  };
}

describe("InkMarkupControls", () => {
  it("brings cleared marks back with Undo, and an idle Clear's toast only undoes that clear", async () => {
    await using controls = await renderControls();
    const store = useInkMarkupStore.getState();
    store.setActive(true);
    store.addStroke(LINE, POSE);
    store.addStroke({ ...LINE, tool: "arrow" }, POSE);
    await controls.screen.getByRole("button", { name: "Clear marks" }).click();
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
    expect(useInkMarkupStore.getState().strokes).toHaveLength(0);
    await controls.screen.getByRole("button", { name: "Undo" }).click();
    await expect.element(controls.screen.getByText("2 marks")).toBeVisible();

    // Idle Clear raises an Undo toast; a later toolbar Undo and Clear make it stale.
    store.setActive(false);
    await controls.screen.getByRole("button", { name: "Clear", exact: true }).click();
    const first = toastAt(0);
    expect(first.toast).toMatchObject({ title: "Cleared 2 marks" });
    store.undo();
    expect(testState.close).toHaveBeenCalledWith(first.id);
    store.clearStrokes();
    first.toast.actionProps.onClick();
    expect(useInkMarkupStore.getState().strokes).toHaveLength(0);

    // A fresh idle Clear's toast still works.
    store.undo();
    await controls.screen.getByRole("button", { name: "Clear", exact: true }).click();
    toastAt(1).toast.actionProps.onClick();
    expect(useInkMarkupStore.getState().strokes).toHaveLength(2);
  });

  it("offers Try again for a failed capture until the marks, model or composer change", async () => {
    await using controls = await renderControls();
    const store = useInkMarkupStore.getState();
    const release = store.claimComposer(vi.fn());
    store.addStroke(LINE, POSE);
    // Without a viewport the capture fails before its first await.
    await controls.screen.getByRole("button", { name: "Attach" }).click();
    const failed = toastAt(0);
    expect(failed.toast).toMatchObject({
      title: "Couldn't capture the 3D markup.",
      description: "Your marks are still in the viewer.",
      actionProps: { children: "Try again" },
    });
    expect(useInkMarkupStore.getState().strokes).toHaveLength(1);
    failed.toast.actionProps.onClick();
    expect(testState.toast).toHaveBeenCalledTimes(2);

    // Dismissing a toast unsubscribes it so later store changes stop requesting closure.
    const dismissed = toastAt(1);
    dismissed.toast.onClose();
    testState.close.mockClear();
    store.addStroke(LINE, POSE);
    expect(testState.close).not.toHaveBeenCalledWith(dismissed.id);
    dismissed.toast.actionProps.onClick();
    expect(testState.toast).toHaveBeenCalledTimes(2);

    await controls.screen.getByRole("button", { name: "Attach" }).click();
    store.reset();
    expect(testState.close).toHaveBeenCalledWith(toastAt(2).id);

    store.addStroke(LINE, POSE);
    await controls.screen.getByRole("button", { name: "Attach" }).click();
    release();
    expect(testState.close).toHaveBeenCalledWith(toastAt(3).id);
    toastAt(3).toast.actionProps.onClick();
    expect(testState.toast).toHaveBeenCalledTimes(4);
    expect(useInkMarkupStore.getState().strokes).toHaveLength(1);
  });

  it.each(["success", "failure"])(
    "drops a late capture after switching composers (%s)",
    async (outcome) => {
      await using controls = await renderControls();
      const store = useInkMarkupStore.getState();
      const attach = vi.fn();
      const first = store.claimComposer(attach);
      const ready = Promise.withResolvers<void>();
      const canvas = document.createElement("canvas");
      canvas.getBoundingClientRect = () => new DOMRect(0, 0, canvas.width, canvas.height);
      const pick = vi.fn(async () => ({ path: "root/lid" }));
      const source = {
        canvas,
        viewport: {
          player: { getCameraState: () => ({ eye: [...POSE.eye], center: [...POSE.target] }) },
          pick,
          captureSnapshot: async () => {
            await ready.promise;
            if (outcome === "failure") throw new Error("gpu hiccup");
            return {
              pngBase64: canvas.toDataURL().split(",")[1],
              width: canvas.width,
              height: canvas.height,
            };
          },
        } as unknown as NonNullable<ReturnType<typeof store.stageSource>>["viewport"],
      };
      store.setStageSource(() => source);
      store.addStroke(LINE, POSE);
      const button = controls.screen.getByRole("button", { name: "Attach" });
      await button.click();
      await expect.element(button).toBeDisabled();

      first();
      const second = store.claimComposer(attach);
      ready.resolve();
      await expect.element(button).toBeEnabled();
      expect(testState.toast).not.toHaveBeenCalled();
      if (outcome === "success") expect(pick).toHaveBeenCalled();
      expect(attach).not.toHaveBeenCalled();
      expect(useInkMarkupStore.getState().strokes).toHaveLength(1);
      second();
      store.setStageSource(null);
    },
  );
});
