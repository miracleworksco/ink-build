import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import {
  BoxSelectIcon,
  EyeIcon,
  EyeOffIcon,
  FocusIcon,
  HouseIcon,
  ListTreeIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, type RefObject } from "react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
} from "../../components/ui/menu";
import { shortPartName } from "../inkMarkup.logic";
import { selectedIndices } from "../inkMeasure.logic";
import { useOpenInParts } from "../InkSelectionPill";
import type { InkStageRefs } from "./types";
import {
  VIEWER_MODES,
  hideParts,
  isolateParts,
  showAllParts,
  useActiveViewerModes,
} from "./viewerModes";
import { useInkViewerStore } from "./viewerStore";

const close = () => useInkViewerStore.setState({ canvasMenu: null });

function Item({
  icon: Icon,
  label,
  keys,
  onClick,
}: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly keys?: string;
  readonly onClick: () => void;
}) {
  return (
    <MenuItem onClick={onClick} aria-keyshortcuts={keys?.replace("⇧", "Shift+")}>
      <Icon />
      {label}
      {keys ? <MenuShortcut aria-hidden>{keys}</MenuShortcut> : null}
    </MenuItem>
  );
}

interface InkCanvasMenuProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: string | null;
  readonly viewportRef: InkStageRefs["viewportRef"];
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
}

/**
 * What a right-click on the model offers: the part under it, else the whole view. The part is lit
 * while the menu is open and the selection waits as it was, so closing the menu changes nothing.
 */
export function InkCanvasMenu(props: InkCanvasMenuProps) {
  const menu = useInkViewerStore((state) => state.canvasMenu);
  return menu ? <OpenMenu {...props} menu={menu} /> : null;
}

function OpenMenu({
  menu,
  environmentId,
  threadId,
  viewportRef,
  canvasRef,
}: InkCanvasMenuProps & {
  readonly menu: NonNullable<ReturnType<typeof useInkViewerStore.getState>["canvasMenu"]>;
}) {
  const gt = useGT();
  const actions = useInkViewerStore((state) => state.actions);
  const openInParts = useOpenInParts(environmentId, threadId);
  const altered = useActiveViewerModes().some(([id]) => VIEWER_MODES[id].restoresAll);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lights the menu's parts on the imperative viewport for as long as it is open
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || viewport.bundleRevision !== menu.revision) return;
    // Part Detail can outline placements without selecting anything.
    const { inspected, selectedPart } = useInkViewerStore.getState();
    const outline = inspected && !selectedPart ? viewport.player.getSelectedInstances() : [];
    const light = (parts: typeof menu.parts) =>
      viewport.selectInstances(selectedIndices(viewport.player, parts));
    light(menu.parts);
    return () => {
      if (viewportRef.current !== viewport || viewport.bundleRevision !== menu.revision) return;
      const current = useInkViewerStore.getState();
      if (current.selectedPart || !current.inspected) light(current.selectedParts);
      else if (current.inspected === inspected) viewport.selectInstances(outline);
    };
  }, [menu, viewportRef]);
  // A right-click outside closes the menu, and never opens the browser's.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one document listener while the menu is open
  useEffect(() => {
    const block = (event: Event) => event.preventDefault();
    document.addEventListener("contextmenu", block);
    return () => document.removeEventListener("contextmenu", block);
  }, []);

  const { parts, x, y } = menu;
  const run = (action: "hide" | "isolate" | "frame") => {
    const viewport = viewportRef.current;
    // The scene can be replaced a moment before the menu closes, and its instances with it.
    if (!viewport || viewport.bundleRevision !== menu.revision) return;
    if (action === "hide") hideParts(viewport.player, parts);
    else if (action === "isolate") isolateParts(parts);
    else actions.frameParts(parts);
  };
  const [part] = parts;
  const showInParts = parts.length === 1 && part ? openInParts(part.part) : null;
  return (
    <Menu open onOpenChange={(open) => (open ? undefined : close())}>
      <MenuPopup
        data-ink-canvas-menu=""
        data-ink-solid-surface=""
        align="start"
        sideOffset={2}
        anchor={{ getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }}
        finalFocus={canvasRef}
      >
        {part ? (
          <>
            <MenuGroup>
              <MenuGroupLabel title={part.part}>
                <span className="block max-w-56 truncate">
                  {parts.length === 1
                    ? shortPartName(part.part)
                    : gt`${{ count: parts.length }} parts selected`}
                </span>
              </MenuGroupLabel>
              <Item icon={EyeOffIcon} label={gt`Hide`} keys="⇧H" onClick={() => run("hide")} />
              <Item
                icon={BoxSelectIcon}
                label={gt`Isolate`}
                keys="I"
                onClick={() => run("isolate")}
              />
              <Item
                icon={FocusIcon}
                label={gt({ context: "verb, fits the camera to a 3D part" })`Frame`}
                keys="F"
                onClick={() => run("frame")}
              />
              {showInParts ? (
                <Item icon={ListTreeIcon} label={gt`Open in Parts`} onClick={showInParts} />
              ) : null}
            </MenuGroup>
          </>
        ) : (
          <>
            <Item
              icon={FocusIcon}
              label={gt({ context: "verb, fits the camera to the whole 3D model" })`Frame all`}
              onClick={() => actions.frameParts([])}
            />
            <Item icon={HouseIcon} label={gt`Reset view`} keys="H" onClick={actions.resetView} />
          </>
        )}
        {altered ? (
          <>
            <MenuSeparator />
            <Item icon={EyeIcon} label={gt`Show all`} keys="⇧A" onClick={showAllParts} />
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
