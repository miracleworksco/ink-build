import { PanelRightIcon } from "lucide-react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../../index.css";

import { render } from "../../../test/render";
import { SharedTooltipProvider } from "../../components/ui/shared-tooltip";
import { Toggle } from "../../components/ui/toggle";
import { InkMarkupControls } from "../InkMarkupOverlay";
import { useInkMarkupStore } from "../inkMarkupStore";
import { InkPrintPanel } from "../print/InkPrintPanel";
import { useInkViewerStore } from "./viewerStore";
import { InkTopbarToolsSlot } from "./inkTopbarSlot";

/** The bar's right end as the app lays it out: the tools' slot, then a panel toggle. */
function TopBar({ width, selectedPart }: { width: number; selectedPart: string | null }) {
  return (
    <div data-chat-column="" style={{ position: "relative", width, height: 384 }}>
      <header data-chat-header="" style={{ height: 48, paddingInline: 12 }} />
      <div
        data-workspace-titlebar-controls=""
        className="fixed top-0 right-2 flex h-12 items-center gap-1"
      >
        <InkTopbarToolsSlot />
        <Toggle variant="ghost" size="sm" aria-label="Toggle right panel">
          <PanelRightIcon className="size-4" />
        </Toggle>
      </div>
      <div className="fixed top-20 inset-x-0 flex justify-center">
        <InkMarkupControls
          visible
          selectedPart={selectedPart}
          onAskAboutPart={() => undefined}
          onClearSelection={() => undefined}
          onFrameSelection={() => undefined}
        />
      </div>
    </div>
  );
}

// Real styles load here: the tools must match the panel toggles they sit beside.
describe("Viewer tools in the top bar", () => {
  it("sits Annotate and Section cut beside the panel toggles, styled like them, after a hairline", async () => {
    await page.viewport(1200, 600);
    const initial = useInkViewerStore.getState();
    using _viewer = { [Symbol.dispose]: () => useInkViewerStore.setState(initial) };
    useInkViewerStore.setState({ open: true, sceneVisible: true });
    await using view = await render(
      <TopBar width={900} selectedPart="root/gimbal/yoke/tilt-motor" />,
    );
    const slot = document.querySelector<HTMLElement>("[data-ink-topbar-tools]")!;
    const annotate = view.getByRole("button", { name: "Annotate", exact: true });
    const section = view.getByRole("button", { name: "Section cut" });
    const panelToggle = view.getByRole("button", { name: "Toggle right panel" });
    await expect.element(annotate).toBeVisible();
    expect(slot.contains(annotate.element())).toBe(true);
    expect(slot.contains(section.element())).toBe(true);
    // The old Reset view moved to the view cube's Home.
    expect(slot.querySelector("[data-ink-reset-view]")).toBeNull();

    // Same box, corners and borderless ghost look as the panel toggle; no capsule around them.
    for (const tool of [annotate, section]) {
      const toolBox = tool.element().getBoundingClientRect();
      const toggleBox = panelToggle.element().getBoundingClientRect();
      expect(toolBox.width).toBe(toggleBox.width);
      expect(toolBox.height).toBe(toggleBox.height);
      const toolStyle = getComputedStyle(tool.element());
      const toggleStyle = getComputedStyle(panelToggle.element());
      expect(toolStyle.borderRadius).toBe(toggleStyle.borderRadius);
      expect(toolStyle.backgroundColor).toBe(toggleStyle.backgroundColor);
    }
    const primary = slot.querySelector<HTMLElement>("[data-ink-markup-primary]")!;
    for (let element: HTMLElement | null = annotate.element() as HTMLElement; element !== slot;) {
      element = element!.parentElement;
      if (!element || element === slot) break;
      expect(getComputedStyle(element).borderTopWidth).toBe("0px");
      expect(getComputedStyle(element).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    }
    expect(primary).not.toBeNull();

    // Section sits next to Explode, before the drawing tools and panel toggles.
    const explode = view.getByRole("button", { name: "Explode" });
    const divider = slot.querySelector<HTMLElement>("[data-ink-topbar-divider]")!;
    const right = (element: Element) => element.getBoundingClientRect().right;
    const left = (element: Element) => element.getBoundingClientRect().left;
    expect(right(explode.element())).toBeLessThanOrEqual(left(section.element()));
    expect(right(section.element())).toBeLessThanOrEqual(left(annotate.element()));
    expect(right(annotate.element())).toBeLessThanOrEqual(left(divider));
    expect(right(divider)).toBeLessThanOrEqual(left(panelToggle.element()));
    expect(divider.getBoundingClientRect().width).toBe(1);

    // The selected part stays in the lane below the bar, not squeezed into it.
    expect(slot.querySelector("[data-ink-selected-part-pill]")).toBeNull();
    expect(document.querySelector("[data-ink-selected-part-pill]")).not.toBeNull();

    await annotate.click();
    expect(slot.querySelector("[data-ink-markup-toolbar]")).not.toBeNull();
    expect(document.querySelector("[data-ink-selected-part-pill]")).toBeNull();
    // Exiting from the keyboard hands focus back to Annotate in the bar.
    view.getByRole("button", { name: "Exit drawing" }).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(annotate).toHaveFocus();
  });

  it("drops the redline toolbar's labels to icons in a narrow chat column", async () => {
    const { innerWidth, innerHeight } = window;
    await page.viewport(560, 600);
    await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
    await using view = await render(<TopBar width={560} selectedPart={null} />);
    await view.getByRole("button", { name: "Annotate", exact: true }).click();
    using _drawing = {
      [Symbol.dispose]: () => useInkMarkupStore.getState().setActive(false),
    };
    const slot = document.querySelector<HTMLElement>("[data-ink-topbar-tools]")!;
    const toolbar = slot.querySelector<HTMLElement>("[data-ink-markup-toolbar]")!;
    expect(toolbar).not.toBeNull();
    await expect.poll(() => slot.dataset.compact).toBe("true");
    // Labels drop to icons but keep their names.
    await expect.element(view.getByRole("button", { name: "Attach" })).toBeVisible();
    expect(toolbar.getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
  });

  it("moves drawing tools below a phone header without losing inspection tools or keyboard focus", async () => {
    const prior = [innerWidth, innerHeight] as const;
    await page.viewport(480, 680);
    await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(...prior) };
    const initial = useInkViewerStore.getState();
    using _cleanup = {
      [Symbol.dispose]() {
        useInkMarkupStore.getState().setActive(false);
        useInkViewerStore.setState(initial);
      },
    };
    useInkViewerStore.setState({ open: true, sceneVisible: true });
    await using view = await render(<TopBar width={480} selectedPart={null} />);
    const annotate = view.getByRole("button", { name: "Annotate", exact: true });
    annotate.element().focus();
    await userEvent.keyboard("{Enter}");
    const draw = view.getByRole("radio", { name: "Draw" });
    await expect.element(draw).toHaveFocus();
    const measure = view.getByRole("button", { name: "Measure" }).element().getBoundingClientRect();
    expect(measure.left).toBeGreaterThan(0);
    expect(draw.element().getBoundingClientRect().top).toBeGreaterThan(measure.bottom);
    view.getByRole("button", { name: "Exit drawing" }).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(annotate).toHaveFocus();
  });

  it("keeps Print ghost-styled in themed headers and orders inspection tools before Print and Share", async () => {
    await page.viewport(1200, 600);
    const prevTheme = document.documentElement.dataset.themeId;
    document.documentElement.dataset.themeId = "ink:orange";
    const initial = useInkViewerStore.getState();
    using _cleanup = {
      [Symbol.dispose]() {
        useInkViewerStore.setState(initial);
        if (prevTheme === undefined) delete document.documentElement.dataset.themeId;
        else document.documentElement.dataset.themeId = prevTheme;
      },
    };
    useInkViewerStore.setState({
      open: true,
      sceneVisible: true,
      engineState: {
        file: "chopper.ink",
        fileAbs: "/tmp/proj/chopper.ink",
        bundleRevision: 1,
        project: "/tmp/proj",
        catalog: [],
        checks: [],
        overlays: [],
      } as unknown as ReturnType<typeof useInkViewerStore.getState>["engineState"],
    });
    await using view = await render(
      <SharedTooltipProvider>
        <div data-chat-column="" style={{ position: "relative", width: 1000, height: 384 }}>
          <header
            data-chat-header=""
            className="flex h-12 items-center justify-end px-3"
            style={{ ["--toolbar-control" as string]: "rgb(255, 255, 255)" }}
          >
            <div data-workspace-titlebar-controls="" className="flex h-12 items-center gap-1">
              <InkTopbarToolsSlot />
              <Toggle variant="ghost" size="sm" aria-label="Toggle right panel">
                <PanelRightIcon className="size-4" />
              </Toggle>
            </div>
          </header>
          <InkPrintPanel />
          <InkMarkupControls
            visible
            selectedPart={null}
            onAskAboutPart={() => undefined}
            onClearSelection={() => undefined}
            onFrameSelection={() => undefined}
          />
        </div>
      </SharedTooltipProvider>,
    );

    const measure = view.getByRole("button", { name: "Measure" });
    const explode = view.getByRole("button", { name: "Explode" });
    const section = view.getByRole("button", { name: "Section cut" });
    const annotate = view.getByRole("button", { name: "Annotate", exact: true });
    const print = view.getByRole("button", { name: "Print" });
    const share = view.getByRole("button", { name: "Share" });
    const panelToggle = view.getByRole("button", { name: "Toggle right panel" });
    const divider = document.querySelector<HTMLElement>("[data-ink-topbar-divider]")!;

    await expect.element(print).toBeVisible();
    await expect.element(share).toBeVisible();

    // Print keeps ghost styling inside themed [data-chat-header] instead of picking up --toolbar-control.
    expect(getComputedStyle(print.element()).backgroundColor).toBe(
      getComputedStyle(panelToggle.element()).backgroundColor,
    );
    expect(getComputedStyle(print.element()).backgroundColor).not.toBe("rgb(255, 255, 255)");

    // Inspection tools stay together, followed by Print, Share, hairline divider, and panel toggle.
    const boxes = [
      measure.element(),
      explode.element(),
      section.element(),
      annotate.element(),
      print.element(),
      share.element(),
      divider,
      panelToggle.element(),
    ].map((el) => el.getBoundingClientRect());
    for (let i = 0; i + 1 < boxes.length; i++) {
      expect(boxes[i]!.right).toBeLessThanOrEqual(boxes[i + 1]!.left + 0.5);
    }
  });
});
