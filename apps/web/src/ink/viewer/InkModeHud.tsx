import { useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { Button } from "../../components/ui/button";
import { InkSelectionPill, useToolLane } from "../InkSelectionPill";
import { INK_STAGE_X } from "./stageFrame";
import { VIEWER_MODES, useActiveViewerModes, type ViewerModeId } from "./viewerModes";
import { ViewerToolButton } from "./ViewerToolbar";

/**
 * Why the model does not look plain, and the way back: one chip per active mode, above the
 * composer, for as long as the model is on screen. The selected part's own pill, with what it can
 * do, stands in for that mode's chip until a tool over the model takes the clicks.
 */
export function InkModeHud(props: ComponentProps<typeof InkSelectionPill>) {
  const gt = useGT();
  const messages = useMessages();
  const active = useActiveViewerModes();
  const root = useToolLane(active.length > 0, true);
  if (active.length === 0) return null;
  const restorable = active.filter(([id]) => VIEWER_MODES[id].restoresAll);
  const on = (mode: ViewerModeId) => active.some(([id]) => id === mode);
  const showPill = on("selection") && !on("draw") && !on("measure");
  const chips = showPill ? active.filter(([id]) => id !== "selection") : active;
  return (
    <div
      ref={root}
      data-ink-mode-hud=""
      className={`pointer-events-none fixed z-30 flex flex-col items-center gap-2 px-2 ${INK_STAGE_X}`}
    >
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
                <span className="max-w-48 truncate">{label}</span>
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
              onClick={() => {
                for (const [id] of restorable) VIEWER_MODES[id].exit();
              }}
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
