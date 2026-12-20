import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import {
  CodeFontPreview,
  PromptFontPreview,
  TERMINAL_PREVIEW_TRANSCRIPT,
} from "./SettingsFontPreviews";

it("previews the same motor mount edit in the composer, diff and terminal", async () => {
  await using screen = await render(
    <>
      <PromptFontPreview />
      <CodeFontPreview />
    </>,
  );
  await expect.element(screen.getByText(/increase the M5 clearance holes/)).toBeVisible();
  expect(TERMINAL_PREVIEW_TRANSCRIPT).toContain("ink check mount.ink");
  expect(TERMINAL_PREVIEW_TRANSCRIPT).not.toMatch(/t3code|vite/i);
  await vi.waitFor(() => {
    const diff = Array.from(screen.container.querySelectorAll("div"))
      .map((node) => node.shadowRoot?.textContent)
      .join("");
    expect(diff).toContain("(param hole-d 5.5)");
  });
});
