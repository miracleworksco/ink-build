import { useGT } from "gt-react";
import { RulerIcon } from "lucide-react";
import { create } from "zustand";

import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Toggle } from "../../components/ui/toggle";
import { ExplodeIcon } from "../InkExplodeBar";
import { useInkMarkupStore } from "../inkMarkupStore";
import { InkShareControl } from "../share/InkShareControl";
import { CLEARED_MEASURE, useInkViewerStore } from "./viewerStore";
import { observeResize } from "~/lib/observeResize";

/**
 * The spot in the top bar, just left of the panel toggles, where the viewer's tools (Measure, Explode, Section cut,
 * Annotate, the redline toolbar) render while the stage is up. The stage mounts at the layout
 * root, so the tools reach the bar through a portal into this element.
 */
const useInkTopbarSlotStore = create<{ readonly slot: HTMLElement | null }>(() => ({ slot: null }));

/** Below this chat column width the redline toolbar drops its text labels and keeps the icons. */
const COMPACT_BELOW_PX = 720;

export function useInkTopbarSlot(): HTMLElement | null {
  return useInkTopbarSlotStore((state) => state.slot);
}

/** Compacts the redline toolbar when the chat column, and so the title beside it, runs narrow. */
function fitToBar(slot: HTMLElement) {
  const column =
    slot.closest("[data-chat-column]") ?? slot.ownerDocument.querySelector("[data-chat-column]");
  if (!column) return () => undefined;
  const measure = () => {
    const compact = column.getBoundingClientRect().width < COMPACT_BELOW_PX;
    slot.dataset.compact = compact ? "true" : "false";
  };
  measure();
  return observeResize(column, measure);
}

/**
 * Rendered first among the panel toggles; its box shrinks to the tools, and holds nothing while the
 * chat covers the stage, so the title only clears it when there is something to clear.
 */
export function InkTopbarToolsSlot() {
  const register = (element: HTMLDivElement | null) => {
    // A thread popped out into another window has no stage behind its bar.
    if (!element || element.ownerDocument !== document) return;
    useInkTopbarSlotStore.setState({ slot: element });
    const stopFitting = fitToBar(element);
    return () => {
      stopFitting();
      if (useInkTopbarSlotStore.getState().slot === element) {
        useInkTopbarSlotStore.setState({ slot: null });
      }
    };
  };
  const visible = useInkViewerStore((s) => s.sceneVisible && s.open);
  return (
    <div
      ref={register}
      data-ink-topbar-tools=""
      className="group/ink-topbar flex h-full shrink-0 items-center empty:hidden"
    >
      {visible ? (
        <>
          {/* The redline tools arrive by portal, in whatever order they mount; Measure and Explode
              lead the inspection tools, while Print (order-1) and Share (order-2) sit before the
              hairline separating the viewer from the panels. */}
          <div className="order-first flex items-center gap-1 pr-1">
            <InkMeasureToggle />
            <InkExplodeToggle />
          </div>
          <div className="order-2 flex items-center gap-1 pl-1">
            <InkShareControl />
            <span
              aria-hidden="true"
              data-ink-topbar-divider=""
              className="mx-1 h-4 w-px shrink-0 bg-border"
            />
          </div>
        </>
      ) : null}
    </div>
  );
}

/** Measure on or off, as its button and the M key do: drawing stops, and the points start over. */
export function setInkMeasuring(measuring: boolean): void {
  if (measuring) useInkMarkupStore.getState().setActive(false);
  useInkViewerStore.setState({ measuring, ...CLEARED_MEASURE });
}

function InkMeasureToggle() {
  const gt = useGT();
  const active = useInkViewerStore((state) => state.measuring);
  return (
    <SharedTooltipTrigger
      render={
        <Toggle
          variant="ghost"
          size="sm"
          className="pointer-events-auto shrink-0 [-webkit-app-region:no-drag]"
          pressed={active}
          aria-label={gt`Measure`}
          aria-keyshortcuts="M"
          onPressedChange={setInkMeasuring}
        />
      }
      label={
        active ? gt`Stop measuring (${{ shortcut: "M" }})` : gt`Measure (${{ shortcut: "M" }})`
      }
      side="bottom"
    >
      <RulerIcon className="size-4" />
    </SharedTooltipTrigger>
  );
}

function InkExplodeToggle() {
  const gt = useGT();
  const active = useInkViewerStore((state) => state.explodeOpen);
  return (
    <SharedTooltipTrigger
      render={
        <Toggle
          variant="ghost"
          size="sm"
          className="pointer-events-auto shrink-0 [-webkit-app-region:no-drag]"
          pressed={active}
          aria-label={gt`Explode`}
          aria-keyshortcuts="E"
          data-ink-explode-toggle=""
          onPressedChange={() => useInkViewerStore.getState().toggleExplode()}
        />
      }
      label={
        active
          ? gt`Put the parts back together (${{ shortcut: "E" }})`
          : gt`Explode (${{ shortcut: "E" }})`
      }
      side="bottom"
    >
      <ExplodeIcon className="size-4" />
    </SharedTooltipTrigger>
  );
}
