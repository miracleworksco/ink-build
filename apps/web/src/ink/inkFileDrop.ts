import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useRouter } from "@tanstack/react-router";
import { useState, type DragEvent } from "react";

import { setFileDragActive } from "../components/Sidebar.logic";
import { makeWorkspaceFileDropHandlers } from "../components/chat/workspaceFileDrop";
import { useSidebar, useSidebarMobile } from "../components/ui/sidebar";
import type { DraftId } from "../composerDraftStore";
import { useComposerHandleContext } from "../composerHandleContext";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { onNavigationBlocked } from "../lib/navigationBlockers";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { buildThreadRouteParams } from "../threadRoutes";
import { useBotRosterStore } from "./botRosterStore";
import { useWorkspaceDock } from "./workspaceDock";
import { projectKeyOf } from "./useActiveInkProject";

declare module "@tanstack/react-router" {
  interface HistoryState {
    sidebarFileDropId?: string;
  }
}

/** An outline, because a selected bot's own background would cover T3's inset ring. */
export const FILE_DROP_OUTLINE = "outline-1 -outline-offset-1 outline-solid outline-primary/70";

// React bubbles drags out of portals (a bot's menu, its customizer) that sit elsewhere on screen.
function insideOnly(handler: (event: DragEvent) => void) {
  return (event: DragEvent) => {
    if (event.currentTarget.contains(event.target as Node)) handler(event);
  };
}

function useFileDropZone(host: {
  readonly canDrop: () => boolean;
  readonly addFiles: (files: File[]) => void;
  readonly addFolders: (folders: File[]) => void;
}) {
  const [active, setActive] = useState(false);
  const zone = makeWorkspaceFileDropHandlers({
    setDragActive: (next) => setFileDragActive(setActive, next && host.canDrop()),
    addFiles: host.addFiles,
    addFolders: host.addFolders,
  });
  return {
    active,
    handlers: {
      onDragEnter: insideOnly(zone.onDragEnter),
      onDragOver: insideOnly(zone.onDragOver),
      onDragLeave: insideOnly(zone.onDragLeave),
      onDrop: insideOnly(zone.onDrop),
    },
  };
}

export type InkFileDropZone = ReturnType<typeof useFileDropZone>;

/** The viewer covers T3's chat drop target, so it hands drops to the same composer on screen. */
export function useViewerFileDrop(): InkFileDropZone {
  const composerRef = useComposerHandleContext();
  const { setOpen } = useSidebar();
  const docked = useWorkspaceDock();
  const reveal = () => {
    // The docked composer lives in the sidebar, which may be collapsed.
    if (docked && composerRef?.current) setOpen(true);
  };
  return useFileDropZone({
    canDrop: () => !!composerRef?.current,
    addFiles: (files) => {
      reveal();
      composerRef?.current?.addDroppedFiles(files);
    },
    addFolders: (folders) => {
      reveal();
      composerRef?.current?.addDroppedFolders(folders);
    },
  });
}

export function useShownDraftId(): DraftId | null {
  const { shownTarget } = useShownThreadRouteTarget();
  return shownTarget?.kind === "draft" ? shownTarget.draftId : null;
}

let nextNavigationId = 0;

/**
 * T3's thread-row file drop for a bot: opens it, then attaches the files to its message box.
 * Null handlers leave the drop to the sidebar, which also takes folders dropped on a bot.
 */
export function useBotFileDrop(bot: EnvironmentThreadShell | DraftId | null) {
  const router = useRouter();
  const composerRef = useComposerHandleContext();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const setActiveProject = useBotRosterStore((store) => store.setActiveProject);

  const dropOn = (dest: EnvironmentThreadShell | DraftId, files: File[]) => {
    const { queuePendingFileDrop, clearPendingFileDrop } =
      useSidebarPendingFileDropStore.getState();
    const target = typeof dest === "string" ? dest : scopeThreadRef(dest.environmentId, dest.id);
    const location =
      typeof target === "string"
        ? ({ to: "/draft/$draftId", params: { draftId: target } } as const)
        : ({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) } as const);
    if (isMobile) setOpenMobile(false);
    if (router.buildLocation(location).pathname === router.state.location.pathname) {
      // The open thread can accept the drop immediately, including during a queued edit.
      const attached =
        typeof target === "string"
          ? null
          : composerRef?.current?.attachFilesToThread(target, files);
      if (!attached) queuePendingFileDrop({ target, files });
      return;
    }
    if (typeof dest !== "string") {
      setActiveProject(projectKeyOf({ environmentId: dest.environmentId, id: dest.projectId }));
    }
    // As in T3's sidebar, queue only once this drop's own history entry commits, so a declined
    // navigation never leaves files waiting for a bot that did not open.
    const navigationId = `ink-bot-file-drop-${(nextNavigationId += 1)}`;
    let queuedId: string | null = null;
    const settle = () => {
      unsubscribeCommit();
      unsubscribeBlocked();
    };
    const unsubscribeCommit = router.history.subscribe(({ location: { state } }) => {
      if (state.sidebarFileDropId !== navigationId) return;
      if (queuedId === null) queuedId = queuePendingFileDrop({ target, files });
      settle();
    });
    const unsubscribeBlocked = onNavigationBlocked(router.history, (state) => {
      if (state.sidebarFileDropId === navigationId) settle();
    });
    router.navigate({ ...location, state: { sidebarFileDropId: navigationId } }).catch(() => {
      if (queuedId !== null) clearPendingFileDrop(queuedId);
      settle();
    });
  };

  const { active, handlers } = useFileDropZone({
    canDrop: () => true,
    addFiles: (files) => {
      if (bot !== null) dropOn(bot, files);
    },
    addFolders: () => {},
  });
  return bot === null ? { active: false, handlers: null } : { active, handlers };
}
