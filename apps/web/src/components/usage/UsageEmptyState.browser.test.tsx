import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { UsageEmptyState } from "./UsageEmptyState";

it.each([true, false])("links directly to provider setup (limits: %s)", async (limits) => {
  await using screen = await render(<UsageEmptyState limits={limits} />, { router: "/usage" });
  await expect
    .element(screen.getByRole("link", { name: "Configure providers" }))
    .toHaveAttribute("href", "/settings/providers");
  await expect
    .element(screen.getByRole("heading"))
    .toHaveTextContent(limits ? "No subscription limits reported" : "No activity in this window.");
});
