import { useGT, useMessages } from "gt-react";
import { SlidersHorizontalIcon, XIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { INK_INSET_FOCUS_RING } from "../inkFocus";
import { InkMeasuredChip } from "../InkMeasureOverlay";
import { InkSelectionPill, useToolLane } from "../InkSelectionPill";
import { INK_STAGE_X } from "./stageFrame";
import { VIEWER_MODES, showAllParts, useActiveViewerModes, type ViewerModeId } from "./viewerModes";
import { useInkViewerStore } from "./viewerStore";
import { bringToolForward, useToolCollapsed } from "./viewerTools";
import { ViewerToolButton } from "./ViewerToolbar";

/**
 * Why the model does not look plain, and the way back: one chip per active mode, above the
 * composer. The selected part's own pill stands in for its chip until a tool takes the clicks. A
 * tool whose controls gave way to another's opens them from its chip.
 */
export function InkModeHud(props: ComponentProps<typeof InkSelectionPill>) {
  const gt = useGT();
  const messages = useMessages();
  const active = useActiveViewerModes();
  const collapsed = useToolCollapsed();
  const measured = useInkViewerStore((state) => (state.measuring ? null : state.measured));
  const shown = active.length > 0 || measured !== null;
  const root = useToolLane(shown, true);
  if (!shown) return null;
  const restorable = active.filter(([id]) => VIEWER_MODES[id].restoresAll);
  const on = (mode: ViewerModeId) => active.some(([id]) => id === mode);
  const showPill = on("selection") && !on("draw") && !on("measure");
  const chips = showPill ? active.filter(([id]) => id !== "selection") : active;
  return (
    <div
      ref={root}
      data-ink-mode-hud=""
      className={`@container/hud pointer-events-none fixed z-30 flex flex-col items-center gap-2 px-2 ${INK_STAGE_X}`}
    >
      {measured ? <InkMeasuredChip points={measured.points} /> : null}
      {chips.length > 0 ? (
        <div
          role="group"
          aria-label={gt`Active in the viewer`}
          className="flex max-w-full flex-wrap items-center justify-center gap-1.5"
        >
          {chips.map(([id, detail]) => {
            const label = VIEWER_MODES[id].label(messages, detail);
            return (
              <div
                key={id}
                data-ink-mode={id}
                className="surface-glass pointer-events-auto flex max-w-full min-w-0 items-center gap-0.5 rounded-full border border-border/60 py-0.5 pr-0.5 pl-2.5 text-xs shadow-sm"
              >
                {collapsed(id) ? (
                  <button
                    type="button"
                    data-ink-tool-expand=""
                    aria-label={gt`Show controls: ${{ mode: label }}`}
                    className={cn(
                      INK_INSET_FOCUS_RING,
                      "flex max-w-48 cursor-pointer items-center gap-1 rounded-full transition-colors hover:text-foreground",
                    )}
                    onClick={() => bringToolForward(id)}
                  >
                    <SlidersHorizontalIcon aria-hidden className="size-3 shrink-0 opacity-70" />
                    <span className="truncate">{label}</span>
                  </button>
                ) : (
                  <span className="max-w-48 truncate">{label}</span>
                )}
                <ViewerToolButton
                  size="icon-xs-pill"
                  aria-label={gt`Exit: ${{ mode: label }}`}
                  side="top"
                  data-ink-mode-exit=""
                  onClick={VIEWER_MODES[id].exit}
                >
                  <XIcon />
                </ViewerToolButton>
              </div>
            );
          })}
          {restorable.length > 1 ? (
            <Button
              size="xs-pill"
              variant="glass"
              className="pointer-events-auto h-6.5"
              data-ink-show-all=""
              onClick={showAllParts}
            >
              {gt`Show all`}
            </Button>
          ) : null}
        </div>
      ) : null}
      {showPill ? <InkSelectionPill {...props} /> : null}
    </div>
  );
}
