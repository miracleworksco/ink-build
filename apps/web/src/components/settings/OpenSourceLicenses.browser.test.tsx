import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { OpenSourceLicensesPanel } from "./OpenSourceLicenses";
import "~/index.css";

it("keeps long package names and versions inside the notice toggle", async () => {
  const name = "@workshop/" + "geometry".repeat(12);
  const version = "1.0.0-nightly." + "abcdef".repeat(15);
  const fetch = window.fetch;
  using _request = vi.spyOn(window, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.endsWith("/third-party-licenses.json")) return fetch(input, init);
    return Promise.resolve(
      Response.json({
        schemaVersion: 1,
        entries: [
          {
            name,
            version,
            kind: "package",
            bundles: ["web"],
            license: "MIT",
            noticeText: "Copyright Workshop",
            sourceUrl: "https://example.com",
          },
        ],
      }),
    );
  });
  await using screen = await render(
    <div style={{ width: 420 }}>
      <OpenSourceLicensesPanel />
    </div>,
    { router: "/settings/open-source-licenses" },
  );
  const toggle = screen.getByRole("button", { name: /@workshop/ });
  await expect.element(toggle).toBeVisible();
  for (const text of [name, version]) {
    const element = screen.getByText(text, { exact: true }).element();
    expect(element.clientWidth).toBeGreaterThan(0);
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
    expect(element.getBoundingClientRect().right).toBeLessThanOrEqual(
      toggle.element().getBoundingClientRect().right,
    );
  }
  await toggle.click();
  await expect.element(screen.getByText("Copyright Workshop")).toBeVisible();
});
