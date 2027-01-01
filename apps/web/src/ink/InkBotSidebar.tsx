import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, EyeIcon, FolderPlusIcon, PlusIcon } from "lucide-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useRef, useState } from "react";

import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { useStableCallback } from "../hooks/useStableCallback";
import { cn } from "../lib/utils";
import {
  useAllEnvironmentShellsBootstrapped,
  useDelegatedUnderParent,
  useVisibleThreadShells,
} from "../state/entities";
import { buildThreadRouteParams } from "../threadRoutes";
import { SidebarChromeFooter, SidebarChromeHeader } from "../components/sidebar/SidebarChrome";
import { SidebarFolderDrop } from "../components/sidebar/SidebarFolderDrop";
import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarContent, SidebarGroup, useSidebarMobile } from "../components/ui/sidebar";
import { Spinner } from "../components/ui/spinner";
import { BotAvatar, PRIMARY_BOT_LOOK } from "./botAvatars";
import { resolveBotActivity, resolveBotRoster, type BotActivity } from "./botRoster.logic";
import { EMPTY_PROJECT_BOT_ROSTER, useBotRosterStore } from "./botRosterStore";
import { FILE_DROP_OUTLINE, useBotFileDrop, useShownDraftId } from "./inkFileDrop";
import { INK_INSET_FOCUS_RING } from "./inkFocus";
import {
  BotActionsMenu,
  BotAvatarButton,
  BotCustomizerPopover,
  BotNameEditor,
  HOVER_ACTION_CLASS,
  useBotActions,
  useBotRename,
  type BotActions,
  type BotCustomizing,
} from "./InkBotSidebarActions";
import { projectKeyOf, useActiveInkProject } from "./useActiveInkProject";
import { InkProjectSync } from "./InkProjectSync";
import { InkDock, useDockCentered } from "./InkWorkspaceLayout";
import { useWorkspaceDock } from "./workspaceDock";
import { useInkViewerStore } from "./viewer/viewerStore";

const HIDDEN_BOTS_PAGE_SIZE = 40;

/**
 * Ink Build's left sidebar: one project at a time, its primary bot up top, persistent specialist
 * bots below, and the bots the user hid tucked into a shelf. Subagents and delegated workers live in
 * their parent's Thread Details card (Lineage / Subagents), not here.
 */
export function InkBotSidebar() {
  const gt = useGT();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const threads = useVisibleThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const {
    activeProject,
    activeProjectKey,
    routeThreadRef,
    routeThread,
    routeDraft,
    handleNewThread,
  } = useActiveInkProject();
  const setActiveProject = useBotRosterStore((store) => store.setActiveProject);
  const rosters = useBotRosterStore((store) => store.rosters);
  const hiddenExpanded = useBotRosterStore((store) => store.hiddenSectionExpanded);
  const setHiddenExpanded = useBotRosterStore((store) => store.setHiddenSectionExpanded);
  const [customizing, setCustomizing] = useState<BotCustomizing | null>(null);

  const roster = activeProject
    ? resolveBotRoster({
        threads,
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        roster: rosters[projectKeyOf(activeProject)] ?? EMPTY_PROJECT_BOT_ROSTER,
        delegatedUnderParent,
      })
    : null;
  // The new bot on screen joins the roster as soon as it is opened, before its first message.
  const newBotId =
    activeProject &&
    routeDraft &&
    projectKeyOf({ environmentId: routeDraft.environmentId, id: routeDraft.projectId }) ===
      activeProjectKey &&
    !threads.some(
      (thread) =>
        thread.environmentId === routeDraft.environmentId && thread.id === routeDraft.threadId,
    )
      ? routeDraft.threadId
      : null;

  const closeMobileSidebar = () => {
    if (isMobile) setOpenMobile(false);
  };
  const openThread = (thread: EnvironmentThreadShell) => {
    closeMobileSidebar();
    setActiveProject(projectKeyOf({ environmentId: thread.environmentId, id: thread.projectId }));
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
    });
  };
  const startNewBot = async (project: EnvironmentProject, offerCustomizer: boolean) => {
    closeMobileSidebar();
    setActiveProject(projectKeyOf(project));
    useInkViewerStore.getState().setOpen(false);
    const draft = await handleNewThread(scopeProjectRef(project.environmentId, project.id));
    if (!draft) return;
    // Reusing an empty draft does not trigger the usual focus on route entry.
    useInkViewerStore.setState({ pendingBotFocus: draft.draftId });
    // Offer a look and a name at once, beside the composer that keeps focus for typing.
    if (offerCustomizer && !isMobile) {
      setCustomizing({ threadId: draft.threadId, takeFocus: false });
    }
  };
  const addProject = () => {
    closeMobileSidebar();
    openCommandPalette({ open: "add-project" });
  };

  const actions = useBotActions({
    activeProjectKey,
    firstId: roster?.first?.id ?? null,
    selectedThreadId:
      routeThreadRef &&
      routeThread &&
      projectKeyOf({ environmentId: routeThread.environmentId, id: routeThread.projectId }) ===
        activeProjectKey
        ? routeThreadRef.threadId
        : (newBotId ?? null),
    open: openThread,
  });

  const primary = roster?.primary ?? null;
  const owners = roster?.owners ?? [];
  const hidden = roster?.hidden ?? [];
  // Send and Go to Next follows the roster as shown: the primary bot, then the specialists.
  const planNextBot = useStableCallback((threadRef: ScopedThreadRef) => {
    const shown = primary ? [primary, ...owners] : [];
    const index = shown.findIndex(
      (bot) => bot.id === threadRef.threadId && bot.environmentId === threadRef.environmentId,
    );
    const next = index < 0 ? undefined : shown[index + 1];
    return next ? () => openThread(next) : null;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this roster's order in the module-level advanceToNextThread registry
  useEffect(() => registerAdvanceToNextThread(planNextBot), [planNextBot]);
  const docked = useWorkspaceDock();
  const rosterVisible = useDockCentered() || !docked;
  const customizer: BotCustomizerControl = {
    // One opened for a new bot belongs to that draft; it must not come back once the bot is sent.
    customizing:
      rosterVisible && customizing && (customizing.takeFocus || customizing.threadId === newBotId)
        ? customizing
        : null,
    open: (threadId) => setCustomizing({ threadId, takeFocus: true }),
    close: (threadId) =>
      setCustomizing((current) => (current?.threadId === threadId ? null : current)),
  };
  const newBotInList = newBotId !== null && primary !== null;
  const shown = routeThread ?? routeDraft;
  const botList = (
    <SidebarContent className="min-h-full">
      <SidebarGroup>
        {activeProject === null ? (
          <NoProjectsState onAddProject={addProject} />
        ) : (
          <>
            {!(docked && primary) && (
              <PrimaryBotCard
                key={
                  primary
                    ? `${primary.environmentId}:${primary.id}`
                    : `empty:${activeProjectKey ?? ""}`
                }
                thread={primary}
                newBotId={primary ? null : newBotId}
                projectTitle={activeProject.title}
                actions={actions}
                customizer={customizer}
                onStart={() => void startNewBot(activeProject, false)}
              />
            )}
            {(docked && primary) || owners.length > 0 || newBotInList ? (
              <ul
                className="mt-2 flex flex-col gap-0.5"
                aria-label={docked ? gt`Bots` : gt`Specialist bots`}
              >
                {docked && primary && (
                  <OwnerBotRow
                    key={primary.id}
                    thread={primary}
                    actions={actions}
                    customizer={customizer}
                    primary
                  />
                )}
                {owners.map((thread) => (
                  <OwnerBotRow
                    key={`${thread.environmentId}:${thread.id}`}
                    thread={thread}
                    actions={actions}
                    customizer={customizer}
                  />
                ))}
                {newBotInList ? (
                  <NewBotRow
                    key={newBotId}
                    threadId={newBotId}
                    actions={actions}
                    customizer={customizer}
                    onFocus={() => void startNewBot(activeProject, false)}
                  />
                ) : null}
              </ul>
            ) : null}
            {hidden.length > 0 ? (
              <HiddenBotsSection
                key={activeProjectKey}
                bots={hidden}
                expanded={hiddenExpanded}
                actions={actions}
                onToggle={() => setHiddenExpanded(!hiddenExpanded)}
              />
            ) : null}
          </>
        )}
      </SidebarGroup>
    </SidebarContent>
  );

  return (
    <SidebarFolderDrop>
      <SidebarChromeHeader
        isElectron={isElectron}
        actions={
          activeProject ? (
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={gt`New bot`}
                  onClick={() => void startNewBot(activeProject, true)}
                  size="icon-sm"
                  variant="ghost"
                />
              }
              label={gt`New bot`}
              side="bottom"
            >
              <PlusIcon />
            </SharedTooltipTrigger>
          ) : null
        }
      />
      {docked ? (
        <InkDock
          roster={botList}
          primary={primary}
          owners={owners}
          actions={actions}
          draftId={newBotId}
        />
      ) : (
        botList
      )}
      {activeProject &&
        shown?.environmentId === activeProject.environmentId &&
        shown.projectId === activeProject.id && <InkProjectSync project={activeProject} />}
      <SidebarChromeFooter isElectron={isElectron} />
    </SidebarFolderDrop>
  );
}

/** Which bot's customizer is open; one at a time across the roster. */
interface BotCustomizerControl {
  readonly customizing: BotCustomizing | null;
  readonly open: (threadId: ThreadId) => void;
  readonly close: (threadId: ThreadId) => void;
}

function customizerProps(control: BotCustomizerControl, threadId: ThreadId) {
  const current = control.customizing?.threadId === threadId ? control.customizing : null;
  return {
    open: current !== null,
    takeFocus: current?.takeFocus ?? true,
    onOpenChange: (open: boolean) => (open ? control.open(threadId) : control.close(threadId)),
  };
}

function NoProjectsState({ onAddProject }: { onAddProject: () => void }) {
  if (!useAllEnvironmentShellsBootstrapped()) return null;
  return (
    <div className="flex flex-col items-center gap-3 px-6 pt-10 text-center">
      <BotAvatar look={PRIMARY_BOT_LOOK} className="size-20 opacity-90" />
      <p className="text-sm font-medium text-foreground">
        <T>No projects yet</T>
      </p>
      <Button size="sm-pill" variant="outline" onClick={onAddProject}>
        <FolderPlusIcon />
        <T>Add project</T>
      </Button>
    </div>
  );
}

function ActivityIndicator({ activity }: { activity: BotActivity }) {
  const gt = useGT();
  if (activity === "working") {
    return <Spinner size="xs" tone="muted" aria-label={gt`Working`} />;
  }
  if (activity === "waiting") {
    return (
      <span
        role="img"
        aria-label={gt`Waiting for you`}
        className="size-2 shrink-0 rounded-full bg-warning ring-3 ring-warning/20"
      />
    );
  }
  return null;
}

function useBotSubtitle(thread: EnvironmentThreadShell, activity: BotActivity, name: string) {
  const gt = useGT();
  if (thread.hasPendingApprovals) return gt`Needs your approval`;
  if (thread.hasPendingUserInput) return gt`Waiting for your answer`;
  if (activity === "waiting") return gt`Waiting for you`;
  const title = thread.title.trim();
  if (title && title !== name) return title;
  return activity === "working" ? gt`Working…` : null;
}

function PrimaryBotCard({
  thread,
  newBotId,
  projectTitle,
  actions,
  customizer,
  onStart,
}: {
  thread: EnvironmentThreadShell | null;
  /** The unsent new bot that will become the primary, when the project has no bots yet. */
  newBotId: ThreadId | null;
  projectTitle: string;
  actions: BotActions;
  customizer: BotCustomizerControl;
  onStart: () => void;
}) {
  const gt = useGT();
  const { renaming, startRenaming, finishRenaming, botButtonRef } = useBotRename(thread, actions);
  const cardRef = useRef<HTMLDivElement>(null);
  const shownDraftId = useShownDraftId();
  const fileDrop = useBotFileDrop(thread ?? (newBotId ? shownDraftId : null));
  const activity = thread ? resolveBotActivity(thread) : "idle";
  const botId = thread?.id ?? newBotId;
  const selected = botId !== null && actions.selectedThreadId === botId;
  const name =
    (thread
      ? actions.nameFor(thread)
      : newBotId
        ? actions.customNameFor(newBotId)
        : null
    )?.trim() || projectTitle;
  const look = botId ? actions.lookFor(botId) : PRIMARY_BOT_LOOK;
  const avatar = (
    <BotAvatar
      active={selected || actions.selectedThreadId === null}
      activity={activity}
      look={look}
      className="h-20 w-24"
    />
  );
  const activityBadge =
    activity === "idle" ? null : (
      <span className="absolute -top-0.5 -left-0.5 flex size-4 items-center justify-center rounded-full bg-sidebar">
        <ActivityIndicator activity={activity} />
      </span>
    );
  return (
    <div
      ref={cardRef}
      className={cn(
        "group/bot relative mx-auto my-1 w-full max-w-56 rounded-xl",
        fileDrop.active && FILE_DROP_OUTLINE,
      )}
      {...fileDrop.handlers}
    >
      <button
        ref={botButtonRef}
        type="button"
        aria-current={selected ? "page" : undefined}
        aria-label={thread ? gt`Open primary bot ${{ bot: name }}` : gt`Start the primary bot`}
        className={cn(
          "flex w-full cursor-pointer flex-col items-center gap-2 rounded-xl px-3 pt-4 pb-3 transition-[background-color,box-shadow] duration-150 hover:bg-sidebar-row-hover hover:shadow-sm",
          INK_INSET_FOCUS_RING,
          selected && "bg-sidebar-row-selected shadow-xs ring-1 ring-sidebar-border/60",
        )}
        onClick={() => (thread ? actions.open(thread) : onStart())}
      >
        {botId ? (
          // The portrait is its own button above this one; this keeps its place.
          <span aria-hidden="true" className="h-20 w-24" />
        ) : (
          <span className="relative">
            {avatar}
            {activityBadge}
          </span>
        )}
        {renaming ? null : (
          <span className="line-clamp-2 w-full text-center text-sm wrap-anywhere font-medium text-foreground">
            {name}
          </span>
        )}
      </button>
      {botId ? (
        <BotAvatarButton
          name={name}
          emphasize={thread === null}
          className="absolute top-4 left-1/2 h-20 w-24 -translate-x-1/2 rounded-2xl"
          badgeClassName="right-0.5 bottom-0.5 size-5"
          onClick={() => customizer.open(botId)}
        >
          {avatar}
          {activityBadge}
        </BotAvatarButton>
      ) : null}
      {renaming && thread ? (
        <div className="absolute inset-x-2 bottom-2.5">
          <BotNameEditor
            initialTitle={actions.nameFor(thread)}
            className="w-full text-center [&_input]:text-center"
            onDone={finishRenaming}
          />
        </div>
      ) : null}
      {thread && !renaming ? (
        <BotActionsMenu
          thread={thread}
          name={name}
          actions={actions}
          isPrimary
          onRename={startRenaming}
          onCustomize={() => customizer.open(thread.id)}
          className="absolute top-1.5 right-1.5"
        />
      ) : null}
      {thread ? (
        <BotCustomizerPopover
          {...customizerProps(customizer, thread.id)}
          name={actions.nameFor(thread)}
          placeholder={projectTitle}
          look={look}
          anchor={cardRef}
          onLookChange={(next) => actions.setLook(thread.id, next)}
          onNameChange={(next) => actions.setName(thread.id, next)}
        />
      ) : newBotId ? (
        <BotCustomizerPopover
          {...customizerProps(customizer, newBotId)}
          name={actions.customNameFor(newBotId) ?? ""}
          placeholder={projectTitle}
          look={look}
          anchor={cardRef}
          nameWhileTyping
          onLookChange={(next) => actions.setLook(newBotId, next)}
          onNameChange={(next) => actions.setName(newBotId, next)}
        />
      ) : null}
    </div>
  );
}

/** Specialist rows leave room on the left for the portrait, which is its own button. */
const ROW_AVATAR_BUTTON_CLASS = "absolute top-1/2 left-1 size-11 -translate-y-1/2 rounded-full";
const ROW_AVATAR_BADGE_CLASS = "-right-0.5 -bottom-0.5";

function OwnerBotRow({
  thread,
  primary = false,
  actions,
  customizer,
}: {
  thread: EnvironmentThreadShell;
  primary?: boolean;
  actions: BotActions;
  customizer: BotCustomizerControl;
}) {
  const { renaming, startRenaming, finishRenaming, botButtonRef } = useBotRename(thread, actions);
  const rowRef = useRef<HTMLLIElement>(null);
  const fileDrop = useBotFileDrop(thread);
  const activity = resolveBotActivity(thread);
  const selected = actions.selectedThreadId === thread.id;
  const name = actions.nameFor(thread);
  const subtitle = useBotSubtitle(thread, activity, name);
  const look = actions.lookFor(thread.id);
  const rowClassName = cn(
    "flex min-h-12 w-full items-center gap-3 rounded-xl py-2 pr-9 pl-13 text-left",
    selected && "bg-sidebar-row-selected",
  );
  const subtitleLine = subtitle && (
    <span
      dir="auto"
      className={cn(
        "text-xs leading-snug",
        activity === "waiting"
          ? "font-medium wrap-anywhere text-foreground"
          : "line-clamp-2 wrap-anywhere text-sidebar-muted-foreground",
      )}
    >
      {subtitle}
    </span>
  );
  return (
    <li
      ref={rowRef}
      data-ink-dock-bot=""
      className={cn("group/bot relative rounded-xl", fileDrop.active && FILE_DROP_OUTLINE)}
      {...fileDrop.handlers}
    >
      {renaming ? (
        // A field can't live inside the row's button, so a plain row holds its place while editing.
        <div className={rowClassName}>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <BotNameEditor initialTitle={name} className="-my-0.5 h-6" onDone={finishRenaming} />
            {subtitleLine}
          </span>
        </div>
      ) : (
        <button
          ref={botButtonRef}
          type="button"
          aria-current={selected ? "page" : undefined}
          className={cn(
            rowClassName,
            "cursor-pointer transition-colors hover:bg-sidebar-row-hover active:bg-sidebar-row-active",
            INK_INSET_FOCUS_RING,
          )}
          onClick={() => actions.open(thread)}
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 line-clamp-3 text-sm font-medium wrap-anywhere text-foreground">
                {name}
              </span>
              <ActivityIndicator activity={activity} />
            </span>
            {subtitleLine}
          </span>
        </button>
      )}
      <BotAvatarButton
        name={name}
        className={ROW_AVATAR_BUTTON_CLASS}
        badgeClassName={ROW_AVATAR_BADGE_CLASS}
        onClick={() => customizer.open(thread.id)}
      >
        <BotAvatar look={look} active={selected} activity={activity} className="size-8" />
      </BotAvatarButton>
      {renaming ? null : (
        <BotActionsMenu
          thread={thread}
          name={name}
          actions={actions}
          isPrimary={primary}
          onRename={startRenaming}
          onCustomize={() => customizer.open(thread.id)}
          className="absolute top-1/2 right-2 -translate-y-1/2"
        />
      )}
      <BotCustomizerPopover
        {...customizerProps(customizer, thread.id)}
        name={actions.customNameFor(thread.id) ?? ""}
        placeholder={name}
        look={look}
        anchor={rowRef}
        onLookChange={(next) => actions.setLook(thread.id, next)}
        onNameChange={(next) => actions.setName(thread.id, next)}
      />
    </li>
  );
}

/** The new bot on screen, listed before it is sent so its look and name can be picked first. */
function NewBotRow({
  threadId,
  actions,
  customizer,
  onFocus,
}: {
  threadId: ThreadId;
  actions: BotActions;
  customizer: BotCustomizerControl;
  onFocus: () => void;
}) {
  const gt = useGT();
  const rowRef = useRef<HTMLLIElement>(null);
  const fileDrop = useBotFileDrop(useShownDraftId());
  const customName = actions.customNameFor(threadId);
  const name = customName ?? gt`New bot`;
  const look = actions.lookFor(threadId);
  const popover = customizerProps(customizer, threadId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the new bot into view so its customizer has an anchor on screen
  useEffect(() => {
    rowRef.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <li
      ref={rowRef}
      data-ink-dock-bot=""
      className={cn("group/bot relative rounded-xl", fileDrop.active && FILE_DROP_OUTLINE)}
      {...fileDrop.handlers}
    >
      <button
        type="button"
        aria-current="page"
        className={cn(
          "flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-xl bg-sidebar-row-selected py-2 pr-3 pl-13 text-left",
          INK_INSET_FOCUS_RING,
        )}
        onClick={onFocus}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cn(
              "min-w-0 line-clamp-3 text-sm font-medium wrap-anywhere",
              customName ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {name}
          </span>
          <span className="text-xs leading-snug text-sidebar-muted-foreground">
            <T>Pick a look, or type</T>
          </span>
        </span>
      </button>
      <BotAvatarButton
        name={name}
        emphasize
        className={ROW_AVATAR_BUTTON_CLASS}
        badgeClassName={ROW_AVATAR_BADGE_CLASS}
        onClick={() => customizer.open(threadId)}
      >
        <BotAvatar look={look} active className="size-8" />
      </BotAvatarButton>
      <BotCustomizerPopover
        {...popover}
        name={customName ?? ""}
        placeholder={gt`New bot`}
        look={look}
        anchor={rowRef}
        nameWhileTyping
        onLookChange={(next) => actions.setLook(threadId, next)}
        onNameChange={(next) => actions.setName(threadId, next)}
      />
    </li>
  );
}

/** Keyed by project, so "Show more" never carries over to another project's shelf. */
function HiddenBotsSection({
  bots,
  expanded,
  actions,
  onToggle,
}: {
  bots: readonly EnvironmentThreadShell[];
  expanded: boolean;
  actions: BotActions;
  onToggle: () => void;
}) {
  const gt = useGT();
  const [limit, setLimit] = useState(HIDDEN_BOTS_PAGE_SIZE);
  const shown = bots.slice(0, limit);
  return (
    <section className="mt-3">
      <button
        type="button"
        aria-expanded={expanded}
        className={cn(
          "group/hidden flex h-8 w-full cursor-pointer items-center gap-1 rounded-lg px-2.5 text-sm text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground",
          INK_INSET_FOCUS_RING,
        )}
        onClick={onToggle}
      >
        <span>
          <T>Hidden bots</T>
        </span>
        <ChevronRightIcon
          className={cn(
            "size-3.5 opacity-0 transition-[transform,opacity] group-hover/hidden:opacity-70",
            expanded && "rotate-90 opacity-70",
          )}
        />
        <span className="ml-auto tabular-nums">{bots.length}</span>
      </button>
      {expanded ? (
        <ul className="mt-0.5 flex flex-col gap-px" aria-label={gt`Hidden bots`}>
          {shown.map((bot) => (
            <HiddenBotRow key={bot.id} thread={bot} actions={actions} />
          ))}
          {bots.length > shown.length ? (
            <li>
              <button
                type="button"
                className={cn(
                  "h-7 w-full cursor-pointer rounded-lg px-2.5 text-left text-xs text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground",
                  INK_INSET_FOCUS_RING,
                )}
                onClick={() => setLimit(limit + HIDDEN_BOTS_PAGE_SIZE)}
              >
                {gt`Show ${{ count: Math.min(bots.length - shown.length, HIDDEN_BOTS_PAGE_SIZE) }} more`}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </section>
  );
}

function HiddenBotRow({
  thread,
  actions,
}: {
  thread: EnvironmentThreadShell;
  actions: BotActions;
}) {
  const gt = useGT();
  const activity = resolveBotActivity(thread);
  const selected = actions.selectedThreadId === thread.id;
  const fileDrop = useBotFileDrop(thread);
  return (
    <li
      className={cn("group/bot relative rounded-lg", fileDrop.active && FILE_DROP_OUTLINE)}
      {...fileDrop.handlers}
    >
      <button
        type="button"
        aria-current={selected ? "page" : undefined}
        className={cn(
          "flex min-h-9 w-full py-1 cursor-pointer items-center gap-2.5 rounded-lg pr-9 pl-2.5 text-left transition-colors hover:bg-sidebar-row-hover",
          INK_INSET_FOCUS_RING,
          selected && "bg-sidebar-row-selected",
        )}
        onClick={() => actions.open(thread)}
      >
        <BotAvatar look={actions.lookFor(thread.id)} className="size-6" />
        <span className="min-w-0 flex-1 line-clamp-2 text-sm wrap-anywhere text-foreground/90">
          {actions.nameFor(thread)}
        </span>
        <ActivityIndicator activity={activity} />
      </button>
      <span className={cn("absolute top-1/2 right-2 -translate-y-1/2", HOVER_ACTION_CLASS)}>
        <SharedTooltipTrigger
          render={
            <Button
              aria-label={gt`Show ${{ bot: actions.nameFor(thread) }} in the roster`}
              size="icon-xs-pill"
              className="sm:size-6"
              variant="ghost-muted"
              onClick={() => actions.unhide(thread)}
            />
          }
          label={gt`Unhide bot`}
        >
          <EyeIcon />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
}
