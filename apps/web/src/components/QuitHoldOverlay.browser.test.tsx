import type { QuitShortcutHintEvent } from "@t3tools/contracts/ipc";
import { expect, it } from "vite-plus/test";

import { act, render, stubGlobal } from "../../test/render";
import { isMacPlatform } from "../lib/utils";
import { QuitHoldOverlay } from "./QuitHoldOverlay";

it("shows only the gesture that can quit in the selected mode", async () => {
  let hint!: (event: QuitShortcutHintEvent) => void;
  using _bridge = stubGlobal("desktopBridge", {
    onQuitShortcut(listener: typeof hint) {
      hint = listener;
      return () => {};
    },
  });
  await using screen = await render(<QuitHoldOverlay />, { router: false });
  const shortcut = isMacPlatform(navigator.platform) ? "⌘Q" : "Ctrl+Q";
  await act(() => hint({ state: "down", mode: "hold" }));
  expect(screen.container.textContent).toBe(`Hold ${shortcut} to quit`);
  await act(() => hint({ state: "down", mode: "double-click" }));
  expect(screen.container.textContent).toBe(`Press ${shortcut} again to quit`);
  await act(() => hint({ state: "up" }));
  expect(screen.container.textContent).toBe("");
});
