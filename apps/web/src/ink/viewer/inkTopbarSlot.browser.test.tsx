import { PanelRightIcon } from "lucide-react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../../index.css";

import { render } from "../../../test/render";
import { Toggle } from "../../components/ui/toggle";
import { InkMarkupControls } from "../InkMarkupOverlay";
import { useInkMarkupStore } from "../inkMarkupStore";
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

    // Order along the bar: Annotate, Section cut, hairline, then the panel toggles.
    const divider = slot.querySelector<HTMLElement>("[data-ink-topbar-divider]")!;
    const right = (element: Element) => element.getBoundingClientRect().right;
    const left = (element: Element) => element.getBoundingClientRect().left;
    expect(right(annotate.element())).toBeLessThanOrEqual(left(section.element()));
    expect(right(section.element())).toBeLessThanOrEqual(left(divider));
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
});
