import { PanelRightIcon } from "lucide-react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../../index.css";

import { act, render } from "../../../test/render";
import { Toggle } from "../../components/ui/toggle";
import { InkMarkupControls } from "../InkMarkupOverlay";
import { useInkMarkupStore } from "../inkMarkupStore";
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

/** Drawing has no button of its own here; the marks and the mode go with the test. */
async function draw() {
  await act(() => useInkMarkupStore.getState().setActive(true));
  return { [Symbol.dispose]: () => useInkMarkupStore.getState().reset() };
}

// Real styles load here: the tools must match the panel toggles they sit beside.
describe("Viewer tools in the top bar", () => {
  it("keeps only Explode and Section cut on the model by default", async () => {
    await page.viewport(1200, 600);
    const initial = useInkViewerStore.getState();
    using _viewer = { [Symbol.dispose]: () => useInkViewerStore.setState(initial) };
    useInkViewerStore.setState({ open: true, sceneVisible: true });
    await using _view = await render(<TopBar width={900} selectedPart={null} />);
    const tools = () =>
      Array.from(document.querySelectorAll("[data-ink-topbar-tools] button"), (button) =>
        button.getAttribute("aria-label"),
      ).sort();
    await expect.poll(tools).toEqual(["Explode", "Section cut"]);
  });

  it("sits Explode and Section cut beside the panel toggles, styled like them, before a hairline", async () => {
    await page.viewport(1200, 600);
    const initial = useInkViewerStore.getState();
    using _viewer = { [Symbol.dispose]: () => useInkViewerStore.setState(initial) };
    useInkViewerStore.setState({ open: true, sceneVisible: true });
    await using view = await render(
      <TopBar width={900} selectedPart="root/gimbal/yoke/tilt-motor" />,
    );
    const slot = document.querySelector<HTMLElement>("[data-ink-topbar-tools]")!;
    const explode = view.getByRole("button", { name: "Explode" });
    const section = view.getByRole("button", { name: "Section cut" });
    const panelToggle = view.getByRole("button", { name: "Toggle right panel" });
    await expect.element(explode).toBeVisible();
    expect(slot.contains(explode.element())).toBe(true);
    expect(slot.contains(section.element())).toBe(true);
    // The old Reset view moved to the view cube's Home.
    expect(slot.querySelector("[data-ink-reset-view]")).toBeNull();

    // Same box, corners and borderless ghost look as the panel toggle; no capsule around them.
    for (const tool of [explode, section]) {
      const toolBox = tool.element().getBoundingClientRect();
      const toggleBox = panelToggle.element().getBoundingClientRect();
      expect(toolBox.width).toBe(toggleBox.width);
      expect(toolBox.height).toBe(toggleBox.height);
      const toolStyle = getComputedStyle(tool.element());
      const toggleStyle = getComputedStyle(panelToggle.element());
      expect(toolStyle.borderRadius).toBe(toggleStyle.borderRadius);
      expect(toolStyle.backgroundColor).toBe(toggleStyle.backgroundColor);

      const icon = getComputedStyle(tool.element().querySelector("svg")!);
      const panelIcon = getComputedStyle(panelToggle.element().querySelector("svg")!);
      expect(icon.width).toBe(panelIcon.width);
      expect(icon.height).toBe(panelIcon.height);
      expect(icon.strokeWidth).toBe(panelIcon.strokeWidth);
      expect(icon.stroke).toBe(panelIcon.stroke);
      expect(icon.opacity).toBe(panelIcon.opacity);
    }
    const primary = slot.querySelector<HTMLElement>("[data-ink-markup-primary]")!;
    for (let element: HTMLElement | null = section.element() as HTMLElement; element !== slot;) {
      element = element!.parentElement;
      if (!element || element === slot) break;
      expect(getComputedStyle(element).borderTopWidth).toBe("0px");
      expect(getComputedStyle(element).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    }
    expect(primary).not.toBeNull();

    // Section sits next to Explode, before the panel toggles.
    const divider = slot.querySelector<HTMLElement>("[data-ink-topbar-divider]")!;
    const right = (element: Element) => element.getBoundingClientRect().right;
    const left = (element: Element) => element.getBoundingClientRect().left;
    expect(right(explode.element())).toBeLessThanOrEqual(left(section.element()));
    expect(right(section.element())).toBeLessThanOrEqual(left(divider));
    expect(right(divider)).toBeLessThanOrEqual(left(panelToggle.element()));
    expect(divider.getBoundingClientRect().width).toBe(1);

    // The selected part stays in the lane below the bar, not squeezed into it.
    expect(slot.querySelector("[data-ink-selected-part-pill]")).toBeNull();
    expect(document.querySelector("[data-ink-selected-part-pill]")).not.toBeNull();

    using _drawing = await draw();
    expect(slot.querySelector("[data-ink-markup-toolbar]")).not.toBeNull();
    expect(document.querySelector("[data-ink-selected-part-pill]")).toBeNull();
    // The drawing tools join after Section cut, still before the panel toggles.
    const toolbar = slot.querySelector("[data-ink-markup-toolbar]")!;
    expect(right(section.element())).toBeLessThanOrEqual(left(toolbar));
    expect(right(toolbar)).toBeLessThanOrEqual(left(divider));
    // Exiting from the keyboard hands focus to Section cut in the bar.
    view.getByRole("button", { name: "Exit drawing" }).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(section).toHaveFocus();
  });

  it("drops the redline toolbar's labels to icons in a narrow chat column", async () => {
    const { innerWidth, innerHeight } = window;
    await page.viewport(560, 600);
    await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
    await using view = await render(<TopBar width={560} selectedPart={null} />);
    using _drawing = await draw();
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
        useInkMarkupStore.getState().reset();
        useInkViewerStore.setState(initial);
      },
    };
    useInkViewerStore.setState({ open: true, sceneVisible: true });
    await using view = await render(<TopBar width={480} selectedPart={null} />);
    // Marks kept from before offer Edit, which hands its focus to the drawing tools.
    await act(() =>
      useInkMarkupStore.getState().addStroke({ tool: "draw", points: [[0.2, 0.2]] }, null),
    );
    view.getByRole("button", { name: "Edit" }).element().focus();
    await userEvent.keyboard("{Enter}");
    const pen = view.getByRole("radio", { name: "Draw" });
    await expect.element(pen).toHaveFocus();
    const explode = view.getByRole("button", { name: "Explode" }).element().getBoundingClientRect();
    expect(explode.left).toBeGreaterThan(0);
    expect(pen.element().getBoundingClientRect().top).toBeGreaterThan(explode.bottom);
    view.getByRole("button", { name: "Exit drawing" }).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(view.getByRole("button", { name: "Section cut" })).toHaveFocus();
    // Clearing the marks takes the pill away, and focus with it, to the same place.
    view.getByRole("button", { name: "Clear", exact: true }).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(view.getByRole("button", { name: "Section cut" })).toHaveFocus();
    expect(useInkMarkupStore.getState().strokes).toHaveLength(0);
  });

  it("keeps its tools ghost-styled in themed headers", async () => {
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
    useInkViewerStore.setState({ open: true, sceneVisible: true });
    await using view = await render(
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
        <InkMarkupControls
          visible
          selectedPart={null}
          onAskAboutPart={() => undefined}
          onClearSelection={() => undefined}
          onFrameSelection={() => undefined}
        />
      </div>,
    );
    const background = (name: string) =>
      getComputedStyle(view.getByRole("button", { name }).element()).backgroundColor;
    await expect.element(view.getByRole("button", { name: "Section cut" })).toBeVisible();
    for (const name of ["Explode", "Section cut"]) {
      expect(background(name)).toBe(background("Toggle right panel"));
      expect(background(name)).not.toBe("rgb(255, 255, 255)");
    }
  });
});
