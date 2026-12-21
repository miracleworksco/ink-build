import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../index.css";

import { testPdf } from "../../test/testPdf";
import { render, stubGlobal } from "../../test/render";
import { InkBlueprintsSurface } from "./InkBlueprintsSurface";
import type { InkReferenceFile, InkReferenceState } from "./useInkReferenceFiles";

const IMAGE_SHEET: InkReferenceFile = {
  name: "nasa-1970-sheet-1.png",
  relPath: "reference/nasa-1970-sheet-1.png",
  kind: "image",
  sizeBytes: 123,
};

const IMAGE_SHEET_2: InkReferenceFile = {
  name: "nasa-1970-sheet-2.png",
  relPath: "reference/nasa-1970-sheet-2.png",
  kind: "image",
  sizeBytes: 456,
};

const PDF_SHEET: InkReferenceFile = {
  name: "apollo-latch.pdf",
  relPath: "tdp/apollo-latch.pdf",
  kind: "pdf",
  sizeBytes: 9000,
};

const EMPTY_STATE: InkReferenceState = {
  files: [],
  status: "ready",
  // No environmentId: the hook uses plain same-origin fetch, which the stub below answers.
  target: null,
  projectRoot: "/projects/nasa",
};

function makeState(files: readonly InkReferenceFile[]): InkReferenceState {
  return { ...EMPTY_STATE, files };
}

/** Stub for `inkFetch`: answers an oversized sheet so a blueprint URL resolves without a real server. */
function stubReferenceFetch() {
  const original = globalThis.fetch;
  return stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (typeof url === "string" && url.includes("apollo-latch.pdf")) return new Response(testPdf());
    if (typeof url === "string" && url.includes("/api/ink/reference/file")) {
      return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="2000"/>', {
        status: 200,
        headers: { "content-type": "image/svg+xml" },
      });
    }
    return original(url, init);
  });
}

it("renders nothing when a project has no reference files", async () => {
  await using screen = await render(<InkBlueprintsSurface reference={makeState([])} />);
  expect(screen.container.innerHTML).toBe("");
});

it("stays hidden while the listing is still loading or errored, so normal projects stay quiet", async () => {
  await using screen = await render(
    <InkBlueprintsSurface reference={{ ...EMPTY_STATE, status: "loading" }} />,
  );
  expect(screen.container.innerHTML).toBe("");
  await screen.rerender(<InkBlueprintsSurface reference={{ ...EMPTY_STATE, status: "error" }} />);
  expect(screen.container.innerHTML).toBe("");
});

it("switches sheets with buttons, the focused keyboard and selector", async () => {
  using _fetch = stubReferenceFetch();
  await using screen = await render(
    <div style={{ width: 500, height: 600 }}>
      <InkBlueprintsSurface reference={makeState([IMAGE_SHEET, IMAGE_SHEET_2, PDF_SHEET])} />
    </div>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Next blueprint" }).element());
  await expect.element(screen.getByText("Sheet 2 of 3")).toBeVisible();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(screen.getByText("Sheet 1 of 3")).toBeVisible();
  await userEvent.selectOptions(screen.getByRole("combobox").element(), "3 · apollo latch");
  await expect
    .element(screen.getByRole("link", { name: "Open in new tab" }))
    .toHaveAttribute("target", "_blank");
  await vi.waitFor(
    () =>
      expect(
        screen.container.querySelector('canvas[aria-label="Page 1"]')?.getBoundingClientRect()
          .width,
      ).toBeGreaterThan(0),
    { timeout: 10000 },
  );
});

it("keeps arrow keys in the PDF find box instead of turning the sheet", async () => {
  using _fetch = stubReferenceFetch();
  await using screen = await render(
    <div style={{ width: 500, height: 600 }}>
      <InkBlueprintsSurface reference={makeState([IMAGE_SHEET, PDF_SHEET])} />
    </div>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Next blueprint" }).element());
  const region = await vi.waitFor(
    () => {
      const pdf = screen.container.querySelector<HTMLElement>('[role="region"]');
      const canvas = pdf?.querySelector('canvas[aria-label="Page 1"]');
      if (!pdf || !canvas?.getBoundingClientRect().width) throw new Error("Waiting for the PDF");
      return pdf;
    },
    { timeout: 10000 },
  );
  region.focus();
  await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
  const find = screen.getByRole("searchbox", { name: "Find in PDF" });
  await expect.element(find).toHaveFocus();
  await userEvent.keyboard("latch{ArrowLeft}{ArrowLeft}x");
  await expect.element(find).toHaveValue("latxch");
  await expect.element(screen.getByText("Sheet 2 of 2")).toBeVisible();
});

it("centers oversized sheets on Fit and follows resizing and rotation until manual zoom", async () => {
  using _fetch = stubReferenceFetch();
  await using screen = await render(<InkBlueprintsSurface reference={makeState([IMAGE_SHEET])} />);
  const stage = screen.container.querySelector<HTMLElement>("[data-ink-blueprint-stage]")!;
  stage.style.cssText = "flex:none;width:800px;height:600px";
  const img = await vi.waitFor(() => {
    const image = stage.querySelector("img");
    if (!image?.naturalWidth) throw new Error("Waiting for scan");
    return image;
  });
  const click = async (name: string) =>
    userEvent.click(page.getByRole("button", { name, exact: true }).element());
  const checkFit = async (width: number, height: number) =>
    vi.waitFor(() => {
      const box = img.getBoundingClientRect(),
        rect = stage.getBoundingClientRect();
      expect(box.width).toBeCloseTo(width, 1);
      expect(box.height).toBeCloseTo(height, 1);
      expect(box.left + box.width / 2 - rect.left).toBeCloseTo(rect.width / 2, 1);
      expect(box.top + box.height / 2 - rect.top).toBeCloseTo(rect.height / 2, 1);
    });
  expect(getComputedStyle(img).backgroundColor).toBe("rgb(255, 255, 255)");
  await expect
    .element(screen.getByRole("link", { name: "Download" }))
    .toHaveAttribute("download", IMAGE_SHEET.name);
  await click("Reset");
  expect(img.getBoundingClientRect().width).toBe(3000);
  await click("Fit");
  await checkFit(776, (776 * 2) / 3);
  await click("Rotate 90°");
  await checkFit(384, 576);
  stage.style.width = "300px";
  await checkFit(276, 414);
  await click("Zoom in");
  stage.style.width = "400px";
  await checkFit(345, 517.5);
});

it("reports undecodable images without offering unusable zoom controls", async () => {
  using _fetch = stubGlobal("fetch", async () => new Response("invalid image"));
  await using screen = await render(
    <div style={{ width: 320, height: 400 }}>
      <InkBlueprintsSurface reference={makeState([IMAGE_SHEET])} />
    </div>,
  );
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Couldn't load blueprint.");
  expect(screen.getByRole("button", { name: "Zoom in" }).query()).toBeNull();
});

it("keeps sheet names, keyboard focus and related controls together in a narrow drawer", async () => {
  using _fetch = stubReferenceFetch();
  const file = { ...IMAGE_SHEET, name: "gearbox-mounting-plate-left-hand-revision-C.png" };
  await using screen = await render(
    <div style={{ width: 224, height: 520 }}>
      <InkBlueprintsSurface reference={makeState([file, PDF_SHEET])} />
    </div>,
  );
  const title = screen.getByRole("heading").element();
  expect(title.scrollHeight).toBeLessThanOrEqual(title.clientHeight);
  const selector = screen.getByRole("combobox");
  (screen.getByRole("region").element() as HTMLElement).focus();
  await userEvent.tab();
  await expect.element(selector).toHaveFocus();
  expect(getComputedStyle(selector.element().closest("label")!).boxShadow).toContain("2px inset");
  expect(selector.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
    title.getBoundingClientRect().bottom,
  );
  const top = (name: string) =>
    screen.getByRole("button", { name, exact: true }).element().getBoundingClientRect().top;
  const download = screen.getByRole("link", { name: "Download" });
  await expect.element(download).toBeVisible();
  expect(top("Fit")).toBe(download.element().getBoundingClientRect().top);
  expect(top("Zoom out")).toBe(top("Rotate 90°"));
  await userEvent.selectOptions(selector.element(), "2 · apollo latch");
  await expect.element(screen.getByRole("button", { name: "Fit width" })).toBeVisible();
  expect(top("Zoom in")).toBe(top("Zoom out"));
});
