import { useGT, useMessages } from "gt-react";
import { ChevronUpIcon, EyeIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useState, type ComponentProps } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { cn } from "../../lib/utils";
import { shortPartName } from "../inkMarkup.logic";
import { readablePartName } from "../inkPartLabels";
import { INK_INSET_FOCUS_RING } from "../inkFocus";
import { InkMeasuredChip } from "../InkMeasureOverlay";
import { InkSelectionPill, useToolLane } from "../InkSelectionPill";
import { INK_STAGE_X } from "./stageFrame";
import { VIEWER_MODES, showAllParts, useActiveViewerModes, type ViewerModeId } from "./viewerModes";
import { selectMotionPreview, useInkViewerStore } from "./viewerStore";
import { bringToolForward, useToolCollapsed } from "./viewerTools";
import { ViewerToolButton } from "./ViewerToolbar";

/** Each by the end of its path, or by the whole of it where two end alike; as the kernel's `a_few` says them. */
function shortNames(paths: readonly string[]): readonly string[] {
  const end = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  return paths.map((path) =>
    paths.filter((other) => end(other) === end(path)).length > 1 ? path : end(path),
  );
}

/**
 * Why the model does not look plain, and the way back: one chip above the composer per active mode
 * whose own controls are not on screen. The selected part's own pill stands in for its chip until a tool takes the clicks. A
 * tool whose controls gave way to another's opens them from its chip. Above them, what the engine
 * says of the picture that is not as the model has it, and which wires follow a part moved by hand.
 */
export function InkModeHud({
  motionDockVisible = true,
  ...props
}: ComponentProps<typeof InkSelectionPill> & { readonly motionDockVisible?: boolean }) {
  const gt = useGT();
  const messages = useMessages();
  const modes = useActiveViewerModes();
  const collapsed = useToolCollapsed();
  // Parts has Back, Controls owns its preview and reset, and an open tool bar has its own ×.
  const active = modes.filter(
    ([id]) =>
      id !== "inspect" && id !== "pose" && ((id !== "explode" && id !== "cut") || collapsed(id)),
  );
  const measured = useInkViewerStore((state) => (state.measuring ? null : state.measured));
  const carried = useInkViewerStore((state) => state.carriedWires);
  const names = shortNames(carried);
  const few = names.slice(0, 4).join(", ");
  const wires = names.length > 4 ? gt`${{ path: few }} +${{ count: names.length - 4 }} more` : few;
  const preview = useInkViewerStore(selectMotionPreview);
  const notes = [
    ...(!motionDockVisible && preview
      ? [gt`Changes are a preview. Checks apply to the saved model.`]
      : []),
    ...(useInkViewerStore((state) => state.engineState?.pictureNotes) ?? []),
    ...(carried.length > 0
      ? [gt`Drawn by a guess, between parts moved by hand: ${{ wires }}.`]
      : []),
  ];
  const said = notes.length > 0;
  const shown = active.length > 0 || measured !== null || said;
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
      {said ? (
        <p
          data-ink-picture-notes=""
          className="surface-glass line-clamp-6 max-w-md rounded-xl border border-border/60 px-2.5 py-1 text-center text-xs text-pretty text-muted-foreground shadow-sm"
        >
          {notes.join(" ")}
        </p>
      ) : null}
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
                {id === "hidden" ? (
                  <HiddenPartsMenu viewportRef={props.viewportRef} label={label} />
                ) : collapsed(id) ? (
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

function HiddenPartsMenu({
  viewportRef,
  label,
}: Pick<ComponentProps<typeof InkSelectionPill>, "viewportRef"> & { label: string }) {
  const gt = useGT();
  const hidden = useInkViewerStore((s) => s.hidden);
  const [paths, setPaths] = useState<readonly string[]>([]);
  const counts = new Map<string, number>();
  const rows = hidden.flatMap((index) => {
    const path = paths[index];
    if (!path) return [];
    const name = readablePartName(shortPartName(path));
    counts.set(name, (counts.get(name) ?? 0) + 1);
    return [{ index, path, name }];
  });
  return (
    <Menu
      onOpenChange={(open) => {
        if (open) setPaths(viewportRef.current?.player.getInstancePaths() ?? []);
      }}
    >
      <MenuTrigger>
        <span className="flex h-6 cursor-pointer items-center gap-1">
          {label}
          <ChevronUpIcon aria-hidden className="size-3 text-muted-foreground" />
        </span>
      </MenuTrigger>
      <MenuPopup side="top" sideOffset={8} data-ink-solid-surface="" className="max-w-72">
        {rows.map(({ index, path, name }) => {
          const repeated = counts.get(name) !== 1;
          return (
            <MenuItem
              key={index}
              title={path}
              aria-label={gt`Show ${{ part: repeated ? path : name }}`}
              closeOnClick={false}
              onClick={() => {
                // A model reload can reassign instance indices while this menu is open.
                const current = viewportRef.current?.player.getInstancePaths() ?? [];
                if (current[index] === path) useInkViewerStore.getState().reveal([index]);
                else setPaths(current);
              }}
            >
              <EyeIcon />
              <span className="min-w-0">
                <span className="block truncate">{name}</span>
                {repeated && (
                  <span className="block truncate text-xs text-muted-foreground">{path}</span>
                )}
              </span>
            </MenuItem>
          );
        })}
        <MenuSeparator />
        <MenuItem onClick={VIEWER_MODES.hidden.exit}>{gt`Show all`}</MenuItem>
      </MenuPopup>
    </Menu>
  );
}
