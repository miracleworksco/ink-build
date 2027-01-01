import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { InkStageRecoveryBanner } from "./InkStageRecoveryBanner";
import type { InkEngineStatusReply, StageError } from "./types";
import { engineRecoveryNotice, useViewportCopy } from "./viewportBoot";
import { useInkViewerStore } from "./viewerStore";

const COMPILER_ERROR = [
  "error[E0308]: mismatched types at gimbal.ink:42:7",
  "  expected `Length`, found `Angle`",
  "  note: the yoke arm sweep must be a length",
  "  help: did you mean `arm_len`?",
].join("\n");

async function resizeForTest(width: number, height: number) {
  const { innerWidth, innerHeight } = window;
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

function banner(
  stageError: StageError | null,
  handlers: { onDismissError?: () => void; onRetryError?: () => void } = {},
) {
  return (
    <InkStageRecoveryBanner
      covered={false}
      recoveryNotice={null}
      stageError={stageError}
      onDismissNotice={() => undefined}
      onDismissError={handlers.onDismissError ?? (() => undefined)}
      onRetryViewport={() => undefined}
      onRetryError={handlers.onRetryError ?? (() => undefined)}
    />
  );
}

/** The banner as the stage shows it for an engine status, with the real localized copy. */
function EngineBanner({
  status,
  startingForMs,
  onRetryViewport,
  desktop = false,
}: {
  readonly status: InkEngineStatusReply;
  readonly startingForMs: number;
  readonly onRetryViewport?: () => void;
  readonly desktop?: boolean;
}) {
  const copy = useViewportCopy();
  return (
    <InkStageRecoveryBanner
      covered={false}
      desktop={desktop}
      recoveryNotice={engineRecoveryNotice(status, copy, startingForMs, desktop)}
      stageError={null}
      onDismissNotice={() => undefined}
      onDismissError={() => undefined}
      onRetryViewport={onRetryViewport ?? (() => undefined)}
      onRetryError={() => undefined}
    />
  );
}

describe("Ink Build viewer recovery banner", () => {
  it("keeps diagnostics and actions out of the stage until explicitly requested", async () => {
    const onDismissError = vi.fn();
    await using view = await render(
      banner(
        {
          kind: "build",
          title: "Couldn't build gimbal",
          detail: COMPILER_ERROR,
          modelName: "gimbal",
        },
        { onDismissError },
      ),
    );

    expect(document.querySelector("[data-ink-stage-error]")).toBeNull();
    expect(document.body.textContent).not.toContain(COMPILER_ERROR);
    await view.getByRole("button", { name: "Model unavailable" }).click();
    await expect.element(view.getByText("Couldn't build gimbal")).toBeVisible();
    // The raw error is a clamped preview, never a wall.
    const preview = document.querySelector("[data-ink-stage-error-detail]");
    expect(preview?.textContent).toBe(COMPILER_ERROR);
    expect(preview?.className).toContain("line-clamp-2");
    await expect.element(view.getByRole("button", { name: "Copy details" })).toBeVisible();
    expect(page.getByRole("button", { name: "Retry" }).elements()).toHaveLength(0);

    try {
      await view.getByRole("button", { name: "Ask bot to fix" }).click();
      const prompt = useInkViewerStore.getState().pendingChatPrompt?.text ?? "";
      expect(prompt).toContain("gimbal");
      expect(prompt).toContain(COMPILER_ERROR);

      await view.getByRole("button", { name: "Dismiss error" }).click();
      expect(onDismissError).toHaveBeenCalledOnce();
    } finally {
      useInkViewerStore.setState({ pendingChatPrompt: null });
    }
  });

  it("keeps a long build title clear of Dismiss and hands it keyboard focus", async () => {
    const title = "Couldn't build ShoulderTransmissionBearingCarrierLeftHand";
    const onDismissError = vi.fn();
    await using view = await render(
      <div style={{ width: 210 }}>
        {banner({ kind: "build", title, detail: COMPILER_ERROR }, { onDismissError })}
      </div>,
    );
    await userEvent.keyboard("{Tab}{Enter}");
    const dismiss = view.getByRole("button", { name: "Dismiss error" });
    await expect.element(dismiss).toHaveFocus();
    const label = view.getByText(title).element();
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    expect(label.getBoundingClientRect().right).toBeLessThanOrEqual(
      dismiss.element().getBoundingClientRect().left,
    );
    const card = view.getByRole("alert").element();
    expect(card.scrollWidth).toBe(card.clientWidth);
    await userEvent.keyboard("{Enter}");
    expect(onDismissError).toHaveBeenCalledOnce();
  });

  it("fits the cause and source location into the preview even under a long directory", async () => {
    await using _viewport = await resizeForTest(540, 240);
    const diagnostic =
      "harbor.ink:17:15: unknown name 'backing' (declare it: (param backing VALUE) or (def backing EXPR))";
    const detail =
      "/private/tmp/ink-round4.JaRPwyTU/profile.g1g6TIkf/Projects/harbor/" + diagnostic;
    await using view = await render(
      banner({ kind: "build", title: "Couldn't build harbor", detail }),
    );
    await view.getByRole("button", { name: "Model unavailable" }).click();
    const preview = view.getByText(/unknown name/).element();
    expect(preview.scrollHeight).toBe(preview.clientHeight);
    expect(preview.textContent).toBe(diagnostic);
  });

  it("shortens only leading build locations and hands both actions the entire diagnostic", async () => {
    await using _viewport = await resizeForTest(312, 240);
    const detail = [
      "Could not load assembly:",
      "error: /tmp/project/model.ink:1: unknown name",
      "  C:\\My Projects\\stand.ink:8:3: failed to import C:\\lib\\base.ink:12:4",
      "  C:\\lib\\base.ink:12: unknown form 'extrude'",
      "  C:\\lib\\other.ink: file not found",
      "  parts/foot.ink:6:2: check the radius",
    ].join("\r\n");
    const error = { title: "Couldn't build stand", detail };
    await using view = await render(banner({ ...error, kind: "build" }));
    await view.getByRole("button", { name: "Model unavailable" }).click();
    const preview = () => view.getByText(/Could not load assembly/).element().textContent;
    expect(preview()).toBe(
      detail
        .replace("/tmp/project/", "")
        .replace("C:\\My Projects\\", "")
        .replace("  C:\\lib\\base.ink", "  base.ink"),
    );

    using writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await view.getByRole("button", { name: "Copy details" }).click();
    expect(writeText).toHaveBeenCalledWith(detail);
    try {
      await view.getByRole("button", { name: "Ask bot to fix" }).click();
      expect(useInkViewerStore.getState().pendingChatPrompt?.text).toContain("\n\n" + detail);
    } finally {
      useInkViewerStore.setState({ pendingChatPrompt: null });
    }

    await view.rerender(banner({ ...error, kind: "open" }));
    expect(preview()).toBe(detail);
  });

  it("offers Retry for a scene that failed to load, and no Ask bot", async () => {
    const onRetryError = vi.fn();
    await using view = await render(
      banner(
        {
          kind: "bundle",
          title: "Couldn't load the 3D scene",
          detail: "Failed to load scene bundle (502)",
        },
        { onRetryError },
      ),
    );

    await expect.element(view.getByText("Couldn't load the 3D scene")).toBeVisible();
    expect(page.getByRole("button", { name: "Ask bot to fix" }).elements()).toHaveLength(0);
    await view.getByRole("button", { name: "Retry" }).click();
    expect(onRetryError).toHaveBeenCalledOnce();
  });

  it("leaves the viewer quiet before the first engine request", async () => {
    await using view = await render(
      <EngineBanner status={{ available: false, bootState: "idle" }} startingForMs={30_000} />,
    );
    expect(view.getByText(/Starting Ink engine/).query()).toBeNull();
    expect(view.getByRole("button", { name: "Retry" }).query()).toBeNull();
  });

  it("shows a normal engine start calmly, with no Retry that would restart it", async () => {
    await using view = await render(
      <EngineBanner status={{ available: false, bootState: "starting" }} startingForMs={3_500} />,
    );

    await expect.element(view.getByText("Starting Ink engine…")).toBeVisible();
    expect(document.querySelector("[data-ink-engine-starting]")).not.toBeNull();
    expect(page.getByRole("button", { name: "Retry" }).elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "Copy diagnostics" }).elements()).toHaveLength(0);
  });

  it("sends a computer without Ink to get it, instead of retrying an engine it lacks", async () => {
    await using view = await render(
      <EngineBanner
        status={{ available: false, bootState: "unavailable", viewerMissing: true }}
        startingForMs={0}
      />,
    );
    await expect.element(view.getByText("Ink isn't installed")).toBeVisible();
    await expect
      .element(view.getByText("Install Ink 0.3.2 or later to see your models in 3D."))
      .toBeVisible();
    const get = view.getByRole("link", { name: "Get Ink Build" });
    expect(get.element().getAttribute("href")).toBe("https://inkbuild.com/download");
    expect(page.getByRole("button", { name: "Retry" }).elements()).toHaveLength(0);
    await expect.element(view.getByRole("button", { name: "Copy diagnostics" })).toBeVisible();
  });

  it("tells the desktop app its own engine was removed or blocked, and offers a reinstall", async () => {
    await using view = await render(
      <EngineBanner
        desktop
        status={{ available: false, bootState: "unavailable", viewerMissing: true }}
        startingForMs={0}
      />,
    );
    await expect
      .element(view.getByText("Ink Build's engine is missing or was blocked"))
      .toBeVisible();
    await expect
      .element(
        view.getByText(
          "Security software may have blocked or removed it. Reinstall Ink Build to restore it.",
        ),
      )
      .toBeVisible();
    expect(page.getByText("Ink isn't installed").elements()).toHaveLength(0);
    const reinstall = view.getByRole("link", { name: "Reinstall Ink Build" });
    expect(reinstall.element().getAttribute("href")).toBe("https://inkbuild.com/download");
    await expect.element(view.getByRole("button", { name: "Copy diagnostics" })).toBeVisible();
  });

  it("escalates to Retry and diagnostics only once a start stalls or the engine fails", async () => {
    await using view = await render(
      <EngineBanner status={{ available: false, bootState: "starting" }} startingForMs={30_000} />,
    );
    await expect.element(view.getByText("Ink engine is taking too long to start")).toBeVisible();
    await expect.element(view.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect.element(view.getByRole("button", { name: "Copy diagnostics" })).toBeVisible();

    const rawError = "thread 'main' panicked at src/engine.rs:88: GPU adapter request failed";
    await view.rerender(
      <EngineBanner
        status={{
          available: false,
          bootState: "failed",
          lastError: rawError,
          lastErrorHint: "Update your GPU drivers and retry.",
        }}
        startingForMs={0}
      />,
    );
    await expect.element(view.getByText("Ink engine isn't running")).toBeVisible();
    await expect.element(view.getByText("Update your GPU drivers and retry.")).toBeVisible();
    // The raw engine error lives in Copy diagnostics, not on screen.
    expect(document.body.textContent).not.toContain(rawError);
    await expect.element(view.getByRole("button", { name: "Retry" })).toBeVisible();
  });

  it("omits 'Fix the error below' when a build error has no detail, and reports clipboard denial", async () => {
    await using view = await render(
      banner({ kind: "build", title: "Couldn't build gimbal", detail: null, modelName: "gimbal" }),
    );
    await view.getByRole("button", { name: "Model unavailable" }).click();
    try {
      await view.getByRole("button", { name: "Ask bot to fix" }).click();
      const prompt = useInkViewerStore.getState().pendingChatPrompt?.text ?? "";
      expect(prompt).toContain("gimbal");
      expect(prompt).not.toContain("error below");
    } finally {
      useInkViewerStore.setState({ pendingChatPrompt: null });
    }

    // Deny both paths. Chromium can still copy through the legacy fallback.
    using fallback = vi.spyOn(document, "execCommand").mockReturnValue(false);
    const writeText = vi.fn().mockRejectedValue(new Error("Clipboard denied"));
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    try {
      await view.rerender(
        banner({
          kind: "build",
          title: "Couldn't build gimbal",
          detail: COMPILER_ERROR,
          modelName: "gimbal",
        }),
      );
      await view.getByRole("button", { name: "Model unavailable" }).click();
      await view.getByRole("button", { name: "Copy details" }).click();
      await expect.element(view.getByRole("button", { name: "Copy failed" })).toBeVisible();

      expect(writeText).toHaveBeenCalledWith(COMPILER_ERROR);
      expect(fallback).toHaveBeenCalledWith("copy");

      // Neither a rejection nor a successful write settling after unmount may schedule a timer.
      let rejectPending: ((error: Error) => void) | null = null;
      writeText.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectPending = reject;
          }),
      );
      await view.getByRole("button", { name: "Copy failed" }).click();
      await view.rerender(banner(null));
      using setTimeoutSpy = vi.spyOn(window, "setTimeout");
      (rejectPending as ((error: Error) => void) | null)?.(new Error("Clipboard denied late"));
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      expect(setTimeoutSpy).not.toHaveBeenCalled();

      let resolvePending: (() => void) | null = null;
      writeText.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolvePending = resolve;
          }),
      );
      await view.rerender(
        banner({
          kind: "build",
          title: "Couldn't build gimbal",
          detail: COMPILER_ERROR,
          modelName: "gimbal",
        }),
      );
      await view.getByRole("button", { name: "Model unavailable" }).click();
      await view.getByRole("button", { name: "Copy details" }).click();
      await view.rerender(banner(null));
      (resolvePending as (() => void) | null)?.();
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      expect(setTimeoutSpy).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
      });
    }
  });

  it("keeps the engine recovery banner on a failed restart and clears it once restart succeeds", async () => {
    const onRetryViewport = vi.fn();
    using fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ available: false, bootState: "failed" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ available: true, bootState: "ready" }), { status: 200 }),
      );

    await using view = await render(
      <EngineBanner
        status={{ available: false, bootState: "failed", lastErrorHint: "Check logs." }}
        startingForMs={0}
        onRetryViewport={onRetryViewport}
      />,
    );

    const retryButton = view.getByRole("button", { name: "Retry" });
    await retryButton.click();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    await expect.element(retryButton).toBeEnabled();
    expect(onRetryViewport).not.toHaveBeenCalled();

    await retryButton.click();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    await expect.element(retryButton).toBeEnabled();
    expect(onRetryViewport).not.toHaveBeenCalled();

    await retryButton.click();
    await vi.waitFor(() => expect(onRetryViewport).toHaveBeenCalledOnce());
  });
});
