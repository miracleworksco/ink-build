import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { ProblemList } from "./InkProblemList";
import type { OrderProblem } from "./inkProcurement.checks";

const WARN_ONE: OrderProblem = {
  tone: "warning",
  parts: ["lever"],
  text: "CNC Mill was assumed. Confirm the process in the model before ordering.",
};
const WARN_TWO: OrderProblem = {
  tone: "warning",
  parts: ["shaft"],
  text: "Material thickness is assumed.",
};
const ERROR: OrderProblem = {
  tone: "error",
  parts: ["mount"],
  text: "No matching tooling — vendor cannot make this part.",
};

describe("ProblemList", () => {
  it("collapses several vendor warnings behind a count toggle and expands on click", async () => {
    await using screen = await render(<ProblemList problems={[WARN_ONE, WARN_TWO]} />);
    const toggle = screen.getByRole("button", { name: /Show 2 vendor warnings/ });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByText("2 warnings")).toBeVisible();
    expect(screen.getByText(WARN_ONE.text).query()).toBeNull();

    await userEvent.click(toggle.element());
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText(WARN_ONE.text, { exact: false })).toBeVisible();
    await expect.element(screen.getByText(WARN_TWO.text, { exact: false })).toBeVisible();
  });

  it("stays fully open when any problem is an error — the user must see it right away", async () => {
    await using screen = await render(<ProblemList problems={[ERROR, WARN_ONE]} />);
    expect(screen.getByRole("button").query()).toBeNull();
    await expect.element(screen.getByText(ERROR.text, { exact: false })).toBeVisible();
    await expect.element(screen.getByText(WARN_ONE.text, { exact: false })).toBeVisible();
  });

  it("shows a lone warning without the collapse — one line is not noise", async () => {
    await using screen = await render(<ProblemList problems={[WARN_ONE]} />);
    expect(screen.getByRole("button").query()).toBeNull();
    await expect.element(screen.getByText(WARN_ONE.text, { exact: false })).toBeVisible();
  });
});
