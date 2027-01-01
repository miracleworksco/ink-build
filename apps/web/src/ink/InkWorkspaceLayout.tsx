import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useGT } from "gt-react";
import { observeResize } from "../lib/observeResize";
import { createPortal } from "react-dom";
import { create } from "zustand";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useWorkspaceDock } from "./workspaceDock";
import { useThreadFindStore } from "../components/chat/threadFindStore";
import { SidebarFolderDrop } from "../components/sidebar/SidebarFolderDrop";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useSidebar } from "../components/ui/sidebar";
import type { BotActions } from "./InkBotSidebarActions";
import { BotAvatar } from "./botAvatars";
import { FILE_DROP_OUTLINE, useBotFileDrop, useShownDraftId } from "./inkFileDrop";
import { resolveBotActivity } from "./botRoster.logic";
import { isSettledEmptyProject } from "./inkProjectsHome.logic";
import { useInkViewerStore, type ViewerState } from "./viewer/viewerStore";
import "./workspaceLayout.css";

const useDock = create<{
  element: HTMLDivElement | null;
  center: HTMLDivElement | null;
  expanded: boolean;
}>(() => ({
  center: null,
  element: null,
  expanded: false,
}));
const register = (element: HTMLDivElement | null) => {
  useDock.setState({ element });
};

export function InkChatDestination({
  requestId,
  findOpen,
}: {
  requestId: string | undefined;
  findOpen: boolean;
}) {
  const { setOpen } = useSidebar();
  const findRequest = useThreadFindStore((s) => (findOpen ? s.focusRequestId : 0));
  // The first model moves a pending question into the sidebar automatically.
  // Ordinary chat toggles must respect a sidebar the user has since collapsed.
  const waitingForModel = useInkViewerStore(
    (s) => s.waitingForDesign !== null || chatPlacement(s) === "empty",
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal an incoming question or Find in the sidebar before its input takes focus
  useLayoutEffect(() => {
    if (!waitingForModel && (requestId || findRequest) && useInkViewerStore.getState().open) {
      setOpen(true);
    }
  }, [requestId, findRequest, waitingForModel, setOpen]);
  return (
    <div ref={registerCenter} aria-hidden data-ink-dock-center="">
      <div />
    </div>
  );
}

function registerCenter(center: HTMLDivElement | null) {
  useDock.setState({ center });
}

// A model still arriving belongs in the viewer layout. Only a confirmed
// empty project or an explicit switch to chat takes over the window.
function chatPlacement(s: ViewerState) {
  if (
    !s.sceneVisible &&
    !s.openingModelPath &&
    isSettledEmptyProject(s.engineState, s.engineState?.project)
  ) {
    return "empty";
  }
  return s.open ? "side" : "chat";
}

/** Whether the conversation has left the sidebar, giving its space to the bots. */
export function useDockCentered() {
  const centered = useInkViewerStore((s) => chatPlacement(s) !== "side");
  const hasConversation = useDock((s) => s.center !== null);
  return centered || !hasConversation;
}

// Keep T3's normal reading-list width for the bots. Only the docked
// conversation needs a wider default and an independent resize preference.
export function useInkSidebarWidth() {
  const dock = useWorkspaceDock();
  const centered = useDockCentered();
  return dock && !centered ? { key: "ink:side-chat-width", defaultWidth: 408 } : null;
}

function StripBot({
  bot,
  name,
  children,
  ...button
}: ComponentProps<"button"> & { bot: Parameters<typeof useBotFileDrop>[0]; name: string }) {
  const { active, handlers } = useBotFileDrop(bot);
  const title = bot && typeof bot !== "string" ? bot.title.trim() : "";
  const description = title && title !== name ? title : undefined;
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={description ? `${name} · ${description}` : name}
      render={
        <button
          type="button"
          aria-label={name}
          aria-description={description}
          className={active ? FILE_DROP_OUTLINE : undefined}
          {...button}
          {...handlers}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

export function InkDock({
  roster,
  primary,
  owners,
  actions,
  draftId,
}: {
  roster: ReactNode;
  primary: EnvironmentThreadShell | null;
  owners: readonly EnvironmentThreadShell[];
  actions: BotActions;
  draftId: ThreadId | null;
}) {
  const gt = useGT();
  const { open, setOpen } = useSidebar();
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const root = slot?.closest<HTMLElement>('[data-slot="sidebar-wrapper"]');
  const conversation = useRef<HTMLDivElement>(null);
  const shownDraftId = useShownDraftId();
  const center = useDock((s) => s.center);
  const placement = useInkViewerStore(chatPlacement);
  const centered = placement !== "side";
  const rosterOpen = open && (centered || !center);
  // A direct Ask action must reveal its destination before the editor focuses.
  const promptPending = useInkViewerStore((s) => !!(s.pendingPartPrompt || s.pendingChatPrompt));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal T3’s sidebar for a pending viewer prompt before the editor takes focus
  useLayoutEffect(() => {
    if (promptPending && !centered && !open) setOpen(true);
  }, [promptPending, centered, open, setOpen]);
  const lastPlacement = useRef(placement);
  // Both layouts use the same timeline and editor. Only their destination changes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- position the mounted editor at its measured destination before paint
  useLayoutEffect(() => {
    const panel = conversation.current;
    if (!panel || !slot || !root) return;
    const target = centered ? center : slot;
    const container = slot.closest<HTMLElement>('[data-slot="sidebar-container"]');
    if (!target || !container) return;
    // Animate deliberate toggles only. The first paint and live panel resizes
    // should track the measured destination exactly.
    let switching =
      panel.style.width !== "" && (placement !== "empty" || lastPlacement.current === "empty");
    lastPlacement.current = placement;
    let last = "";
    const position = () => {
      const box = target.getBoundingClientRect();
      // The sidebar spacer animates the left edge of the chat column. Use the
      // sidebar's settled width so the text has one final destination.
      // During a drag T3 sets the width directly on the container. Otherwise
      // read the destination, never an intermediate frame of its CSS transition.
      const sidebar = parseFloat(
        container.style.width || root.style.getPropertyValue("--sidebar-width"),
      );
      const inset = centered ? (open ? sidebar : 0) + target.offsetLeft : 0;
      const room = Math.max(0, box.right - inset);
      const width = centered
        ? Math.min(room, target.firstElementChild!.getBoundingClientRect().width)
        : sidebar - (container.offsetWidth - container.clientWidth);
      const x = centered ? inset + (room - width) / 2 : 0;
      const key = [x, box.top, width, box.height].join(",");
      if (key === last) return;
      last = key;
      panel.toggleAttribute("data-ink-dock-slide", switching);
      switching = false;
      panel.style.setProperty("--dock-x", `${x}px`);
      panel.style.setProperty("--dock-y", `${box.top}px`);
      panel.style.width = `${width}px`;
      panel.style.height = `${box.height}px`;
    };
    position();
    const child = target.firstElementChild;
    return observeResize(child ? [target, root, slot, child] : [target, root, slot], position);
  }, [root, slot, centered, center, open, placement]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish T3 sidebar visibility to the portal registry for the independently mounted chat
  useLayoutEffect(() => {
    useDock.setState({ expanded: open });
  }, [open]);
  return (
    <>
      <div ref={setSlot} className="relative min-h-0 flex-1" data-ink-dock-slot="">
        <div data-ink-dock-roster={rosterOpen ? "open" : "closed"} inert={!rosterOpen}>
          {roster}
        </div>
      </div>
      {root &&
        createPortal(
          <div
            ref={conversation}
            data-ink-dock-conversation={centered ? "center" : "side"}
            data-ink-dock-bots={rosterOpen ? "sidebar" : "strip"}
            inert={!centered && !open}
          >
            <SidebarFolderDrop className="relative shrink-0">
              <div data-ink-dock-strip="" inert={rosterOpen}>
                {primary &&
                  [primary, ...owners].map((bot) => {
                    const selected = actions.selectedThreadId === bot.id;
                    return (
                      <StripBot
                        bot={bot}
                        key={bot.id}
                        aria-pressed={selected}
                        name={actions.nameFor(bot)}
                        onClick={() => actions.open(bot)}
                      >
                        <BotAvatar
                          className="size-8"
                          active={selected}
                          look={actions.lookFor(bot.id)}
                          activity={resolveBotActivity(bot)}
                        />
                      </StripBot>
                    );
                  })}
                {draftId && (
                  <StripBot
                    bot={shownDraftId}
                    aria-pressed="true"
                    name={actions.customNameFor(draftId) ?? gt`New chat`}
                  >
                    <BotAvatar className="size-8" active look={actions.lookFor(draftId)} />
                  </StripBot>
                )}
              </div>
            </SidebarFolderDrop>
            <div
              ref={register}
              data-ink-dock=""
              className="relative flex min-h-0 flex-1 flex-col"
            />
          </div>,
          root,
        )}
    </>
  );
}

export function useInkWorkspaceLayout(hasStage: boolean) {
  const enabled = useWorkspaceDock() && hasStage;
  const { element, expanded } = useDock();
  const placement = useInkViewerStore(chatPlacement);
  const mode = !enabled ? undefined : placement === "side" && !expanded ? "focus" : placement;
  const dock = mode ? element : null;
  return {
    mode,
    dock,
    empty: mode === "empty",
    place: (node: ReactNode) => (dock ? createPortal(node, dock) : enabled ? null : node),
  };
}
