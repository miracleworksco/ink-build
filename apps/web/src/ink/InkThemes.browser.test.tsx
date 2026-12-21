import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../test/render";
import { ThemeLibrary } from "../components/settings/ThemeSettings";
import { useTheme } from "../hooks/useTheme";
import { InkBuildWordmark } from "./InkLogo";

function Appearance() {
  const preferences = useTheme();
  return (
    <>
      <InkBuildWordmark />
      <ThemeLibrary
        {...preferences}
        initialAppearance={preferences.resolvedTheme}
        customThemes={[]}
        isImportOpen={false}
        onImportOpenChange={() => {}}
      />
    </>
  );
}

it("applies a Workshop ink to the signature and controls in either appearance", async () => {
  await using screen = await render(<Appearance />, { router: "/settings/appearance" });
  const pick = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const signature = screen.container.querySelector("[data-ink-signature]")!;
  const outlines = () =>
    Array.from(
      screen.container.querySelectorAll("[data-signing-nib] path[fill^='url']"),
      (path) => getComputedStyle(path).stroke,
    );
  const primary = () =>
    getComputedStyle(document.documentElement).getPropertyValue("--primary").trim();
  await pick("Use light mode");
  await expect
    .element(page.getByRole("button", { name: "Use Orange Ink theme, currently active" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(getComputedStyle(signature).stroke).toBe("rgb(206, 88, 38)");
  expect(primary()).toBe("#ad441e");
  expect(outlines()).toEqual(Array(3).fill("rgb(37, 37, 37)"));
  await pick("Use dark mode");
  expect(outlines()).toEqual(Array(3).fill("rgb(244, 123, 70)"));
  await pick("Use light mode");
  await pick("Use Teal Ink theme");
  await expect
    .element(page.getByRole("button", { name: "Use Teal Ink theme, currently active" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(localStorage.getItem("t3code:theme")).toBe("ink:teal");
  expect(getComputedStyle(signature).stroke).toBe("rgb(7, 137, 115)");
  expect(primary()).toBe("#066f60");
  await pick("Use dark mode");
  expect(getComputedStyle(signature).stroke).toBe("rgb(46, 193, 164)");
  expect(primary()).toBe("#2ec1a4");
  await pick("Use Black Ink theme");
  await expect
    .element(page.getByRole("button", { name: "Use Black Ink theme, currently active" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(localStorage.getItem("t3code:theme")).toBe("ink:black");
  expect(getComputedStyle(signature).stroke).toBe("rgb(228, 228, 231)");
  expect(primary()).toBe("#e4e4e7");
  await pick("Use light mode");
  expect(getComputedStyle(signature).stroke).toBe("rgb(24, 24, 27)");
  expect(primary()).toBe("#18181b");
  await pick("Use dark mode");
  await pick("Use Default theme");
  expect(primary()).toBe("#faf9f6");
  await pick("Follow the system appearance");
});
