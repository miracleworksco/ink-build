import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { DiffFilePathCopyButton } from "./DiffFilePathCopyButton";

describe("DiffFilePathCopyButton", () => {
  it("reveals the complete path on keyboard focus", async () => {
    const path = "assemblies/manipulator/end-effector/wrist-bearing-retainer.ink";
    await using screen = await render(
      <DiffFilePathCopyButton filePath={path} workspaceRoot={undefined} />,
      { router: false },
    );
    const copy = screen.getByRole("button", { name: "Copy file path" });
    await userEvent.keyboard("{Tab}");
    await expect.element(copy).toHaveFocus();
    await expect.element(page.getByText(path, { exact: true })).toBeVisible();
  });

  it("names the button Copied while the checkmark shows", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await using screen = await render(
      <DiffFilePathCopyButton filePath="src/index.ts" workspaceRoot={undefined} />,
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Copy file path" }));
    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledOnce();
    writeText.mockRestore();
  });
});
