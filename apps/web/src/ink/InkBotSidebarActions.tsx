import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  EllipsisIcon,
  EyeOffIcon,
  PaletteIcon,
  PencilIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";

import { useThreadActions } from "../hooks/useThreadActions";
import { cn } from "../lib/utils";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { Button } from "../components/ui/button";
import {
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import { Input } from "../components/ui/input";
import { Popover, PopoverPopup } from "../components/ui/popover";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarInput } from "../components/ui/sidebar";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  BotAvatar,
  BotLookPicker,
  describeBotLook,
  resolveBotLook,
  type BotLook,
} from "./botAvatars";
import { EMPTY_PROJECT_BOT_ROSTER, useBotRosterStore } from "./botRosterStore";
import { INK_INSET_FOCUS_RING } from "./inkFocus";

/** Everything a bot row can do, bound to the active project. */
export interface BotActions {
  readonly selectedThreadId: string | null;
  readonly lookFor: (thread: EnvironmentThreadShell, isPrimary: boolean) => BotLook;
  /** The look for any bot id, including a new bot whose thread does not exist yet. */
  readonly lookForId: (threadId: ThreadId, isPrimary: boolean) => BotLook;
  /** The name to show: one picked before the thread started wins until the thread carries it. */
  readonly nameFor: (thread: EnvironmentThreadShell) => string;
  readonly pendingNameFor: (threadId: ThreadId) => string | null;
  readonly setPendingName: (threadId: ThreadId, name: string | null) => void;
  readonly open: (thread: EnvironmentThreadShell) => void;
  /** Writes the thread's title; resolves `false` when the server refused it. */
  readonly rename: (thread: EnvironmentThreadShell, title: string) => Promise<boolean>;
  /** Names a bot from the UI, replacing a name still waiting for its thread if there is one. */
  readonly setName: (thread: EnvironmentThreadShell, title: string) => void;
  readonly setPrimary: (thread: EnvironmentThreadShell) => void;
  readonly hide: (thread: EnvironmentThreadShell) => void;
  readonly unhide: (thread: EnvironmentThreadShell) => void;
  readonly setLook: (threadId: ThreadId, look: BotLook) => void;
  readonly remove: (thread: EnvironmentThreadShell) => void;
}

/** Binds every bot action to the active project's roster. */
export function useBotActions({
  activeProjectKey,
  selectedThreadId,
  open,
}: {
  activeProjectKey: string | null;
  selectedThreadId: string | null;
  open: (thread: EnvironmentThreadShell) => void;
}): BotActions {
  const gt = useGT();
  const { confirmAndDeleteThread } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const rosters = useBotRosterStore((store) => store.rosters);
  const setPrimary = useBotRosterStore((store) => store.setPrimary);
  const hideBot = useBotRosterStore((store) => store.hideBot);
  const unhideBot = useBotRosterStore((store) => store.unhideBot);
  const undoHideBot = useBotRosterStore((store) => store.undoHideBot);
  const setLook = useBotRosterStore((store) => store.setLook);
  const setPendingName = useBotRosterStore((store) => store.setPendingName);
  const activeRoster =
    (activeProjectKey ? rosters[activeProjectKey] : undefined) ?? EMPTY_PROJECT_BOT_ROSTER;
  const lookForId = (threadId: ThreadId, isPrimary: boolean) =>
    resolveBotLook(threadId, isPrimary, activeRoster.lookByThreadId[threadId]);
  const pendingNameFor = (threadId: ThreadId) =>
    activeRoster.pendingNameByThreadId[threadId] ?? null;

  const actions: BotActions = {
    selectedThreadId,
    lookFor: (thread, isPrimary) => lookForId(thread.id, isPrimary),
    lookForId,
    nameFor: (thread) => pendingNameFor(thread.id) ?? thread.title,
    pendingNameFor,
    setPendingName: (threadId, name) => {
      if (activeProjectKey) setPendingName(activeProjectKey, threadId, name);
    },
    open,
    rename: async (thread, title) => {
      const trimmed = title.trim();
      if (trimmed.length === 0 || trimmed === thread.title) return true;
      const result = await updateThreadMetadata({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, title: trimmed },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastManager.add(stackedThreadToast({ type: "error", title: gt`Failed to rename bot` }));
        return false;
      }
      return true;
    },
    setName: (thread, title) => {
      if (title.trim().length === 0) return;
      if (activeProjectKey && pendingNameFor(thread.id) !== null) {
        setPendingName(activeProjectKey, thread.id, title);
      } else {
        void actions.rename(thread, title);
      }
    },
    setPrimary: (thread) => {
      if (activeProjectKey) setPrimary(activeProjectKey, thread.id);
    },
    hide: (thread) => {
      if (!activeProjectKey) return;
      const undoToken = hideBot(activeProjectKey, thread.id);
      // The bot leaves the roster for a collapsed shelf; say where it went and offer the way back.
      const toastId = toastManager.add({
        type: "info",
        title: gt`${{ bot: actions.nameFor(thread) }} moved to Hidden bots`,
        actionProps: {
          children: gt({ context: "verb, reverses the last action" })`Undo`,
          onClick: () => {
            toastManager.close(toastId);
            undoHideBot(undoToken);
          },
        },
      });
    },
    unhide: (thread) => {
      if (activeProjectKey) unhideBot(activeProjectKey, thread.id);
    },
    setLook: (threadId, look) => {
      if (activeProjectKey) setLook(activeProjectKey, threadId, look);
    },
    remove: (thread) => {
      void confirmAndDeleteThread(scopeThreadRef(thread.environmentId, thread.id), thread.title);
    },
  };
  return actions;
}

/**
 * An inline title editor: Enter or leaving the field saves, Escape cancels. `onDone` runs once;
 * `fromKeyboard` means focus is still in the field and should go back to the bot.
 */
export function BotNameEditor({
  initialTitle,
  className,
  onDone,
}: {
  initialTitle: string;
  className?: string;
  onDone: (title: string | null, fromKeyboard: boolean) => void;
}) {
  const gt = useGT();
  const [startingTitle] = useState(() => initialTitle.trim());
  const [title, setTitle] = useState(initialTitle);
  // Enter and Escape move focus back to the bot, which blurs the field; that blur must not save.
  const settled = useRef(false);
  const settle = (next: string | null, fromKeyboard: boolean) => {
    if (settled.current) return;
    settled.current = true;
    // Skip writes when the user didn't change the draft, so a newer remote title isn't overwritten.
    const committed = next !== null && next.trim() !== startingTitle ? next : null;
    onDone(committed, fromKeyboard);
  };
  return (
    <div
      className={cn(
        "flex h-7 min-w-0 items-center rounded-md bg-sidebar-control-surface px-1.5 ring-1 ring-inset ring-ring/70",
        className,
      )}
    >
      <SidebarInput
        autoFocus
        nativeInput
        aria-label={gt`Bot name`}
        className="min-w-0 flex-1"
        value={title}
        onChange={(event) => setTitle(event.currentTarget.value)}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={() => settle(title, false)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            settle(title, true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            settle(null, true);
          }
        }}
      />
    </div>
  );
}

/** Inline rename for a bot whose name editor stands in for its title until it settles. */
export function useBotRename(thread: EnvironmentThreadShell | null, actions: BotActions) {
  const [renaming, setRenaming] = useState(false);
  const botButtonRef = useRef<HTMLButtonElement>(null);
  const finishRenaming = (title: string | null, fromKeyboard: boolean) => {
    if (fromKeyboard) {
      // Commit now so the bot's button is back in the DOM to take focus from the closing editor.
      flushSync(() => setRenaming(false));
      botButtonRef.current?.focus();
    } else {
      setRenaming(false);
    }
    if (thread && title !== null) actions.setName(thread, title);
  };
  return { renaming, startRenaming: () => setRenaming(true), finishRenaming, botButtonRef };
}

/** Which bot's customizer is open, and whether it took focus or left it where the user types. */
export interface BotCustomizing {
  readonly threadId: ThreadId;
  readonly takeFocus: boolean;
}

/**
 * A bot's name, character and color. A started bot's name saves on Enter, blur or close; a new
 * bot's saves per key. Opened without focus, it lets the user keep typing in the composer, and the
 * first key typed outside it puts it away so it never hides what they write.
 */
export function BotCustomizerPopover({
  name,
  placeholder,
  look,
  anchor,
  open,
  takeFocus,
  nameWhileTyping = false,
  onOpenChange,
  onLookChange,
  onNameChange,
}: {
  name: string;
  placeholder: string;
  look: BotLook;
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  takeFocus: boolean;
  nameWhileTyping?: boolean;
  onOpenChange: (open: boolean) => void;
  onLookChange: (look: BotLook) => void;
  onNameChange: (name: string) => void;
}) {
  const gt = useGT();
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverPopup
        aria-label={gt`Customize ${{ bot: name || placeholder }}`}
        anchor={anchor}
        side="right"
        collisionAvoidance={{ side: "shift", align: "shift", fallbackAxisSide: "none" }}
        align="start"
        sideOffset={8}
        padding="compact"
        touchBackdrop
        initialFocus={takeFocus}
        finalFocus={takeFocus}
      >
        <BotCustomizer
          name={name}
          placeholder={placeholder}
          look={look}
          nameWhileTyping={nameWhileTyping}
          closeOnTypingElsewhere={!takeFocus}
          onLookChange={onLookChange}
          onNameChange={onNameChange}
          onDone={() => onOpenChange(false)}
        />
      </PopoverPopup>
    </Popover>
  );
}

function BotCustomizer({
  name,
  placeholder,
  look,
  nameWhileTyping,
  closeOnTypingElsewhere,
  onLookChange,
  onNameChange,
  onDone,
}: {
  name: string;
  placeholder: string;
  look: BotLook;
  nameWhileTyping: boolean;
  closeOnTypingElsewhere: boolean;
  onLookChange: (look: BotLook) => void;
  onNameChange: (name: string) => void;
  onDone: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(name);
  // What the field holds and what was last saved, read when the customizer closes.
  const latest = useRef({ draft: name, saved: name.trim() });
  const save = (value: string) => {
    latest.current.draft = value;
    const trimmed = value.trim();
    // Clearing a started bot's name would leave it nameless; keep the old one instead.
    if (trimmed === latest.current.saved || (trimmed.length === 0 && !nameWhileTyping)) return;
    latest.current.saved = trimmed;
    onNameChange(trimmed);
  };
  const saveOnClose = useEffectEvent(() => save(latest.current.draft));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves the typed name when the customizer closes, however it closes
  useEffect(() => () => saveOnClose(), []);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(() => onDone());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for typing in the composer, which lives outside React's tree for this popup
  useEffect(() => {
    if (!closeOnTypingElsewhere) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      close();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [closeOnTypingElsewhere]);
  const { character, color } = describeBotLook(look, gt);
  return (
    <div ref={rootRef} className="flex w-64 max-w-full flex-col gap-2.5">
      <div className="flex items-center gap-2.5">
        <BotAvatar look={look} className="size-11" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Input
            nativeInput
            size="sm"
            aria-label={gt`Bot name`}
            placeholder={placeholder}
            value={draft}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setDraft(value);
              latest.current.draft = value;
              if (nameWhileTyping) save(value);
            }}
            onBlur={() => save(latest.current.draft)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                save(draft);
                onDone();
              } else if (event.key === "Escape") {
                // Escape still closes the customizer; it just drops the unsaved edit first.
                latest.current.draft = latest.current.saved;
              }
            }}
          />
          <span className="truncate px-0.5 text-xs leading-4 text-muted-foreground">
            {gt`${{ character }} in ${{ color }}`}
          </span>
        </div>
      </div>
      <BotLookPicker look={look} onChange={onLookChange} />
    </div>
  );
}

/**
 * A bot's portrait as its own button: it opens the customizer, while the rest of the row opens
 * the bot. A small palette badge says so on hover and focus, and always on a bot just started.
 */
export function BotAvatarButton({
  name,
  className,
  badgeClassName,
  emphasize = false,
  onClick,
  children,
}: {
  name: string;
  className?: string;
  badgeClassName?: string;
  emphasize?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      label={gt`Customize`}
      render={
        <button
          type="button"
          aria-label={gt`Customize ${{ bot: name }}`}
          className={cn(
            "group/avatar flex cursor-pointer items-center justify-center transition-[background-color,scale] duration-150 hover:bg-sidebar-row-hover motion-safe:active:scale-95 motion-reduce:transition-none",
            INK_INSET_FOCUS_RING,
            className,
          )}
          onClick={(event) => {
            event.stopPropagation();
            onClick();
          }}
        />
      }
    >
      {children}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute flex size-4.5 items-center justify-center rounded-full bg-sidebar text-foreground/75 shadow-xs ring-1 ring-sidebar-border transition-opacity duration-150",
          emphasize
            ? "opacity-100"
            : "opacity-0 group-hover/avatar:opacity-100 group-focus-visible/avatar:opacity-100",
          badgeClassName,
        )}
      >
        <PaletteIcon className="size-3" />
      </span>
    </SharedTooltipTrigger>
  );
}

/** Row actions that show on hover, focus, an open menu, or any coarse pointer. */
export const HOVER_ACTION_CLASS =
  "flex opacity-0 transition-opacity motion-reduce:transition-none group-focus-within/bot:opacity-100 group-hover/bot:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

export function BotActionsMenu({
  thread,
  name,
  actions,
  isPrimary,
  onRename,
  onCustomize,
  className,
}: {
  thread: EnvironmentThreadShell;
  name: string;
  actions: BotActions;
  isPrimary: boolean;
  onRename: () => void;
  onCustomize: () => void;
  className?: string;
}) {
  const gt = useGT();
  // Rename and the look picker start once the menu has closed, so the menu handing focus back to
  // its trigger cannot read as focus leaving the name field or the picker.
  const pendingAction = useRef<"rename" | "customize" | null>(null);
  return (
    <span className={cn(HOVER_ACTION_CLASS, className)}>
      <Menu
        onOpenChange={(open) => {
          if (open) pendingAction.current = null;
        }}
        onOpenChangeComplete={(open) => {
          const action = pendingAction.current;
          pendingAction.current = null;
          if (open) return;
          if (action === "rename") onRename();
          else if (action === "customize") onCustomize();
        }}
      >
        <SharedTooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  aria-label={gt`Actions for ${{ bot: name }}`}
                  size="icon-xs-pill"
                  className="sm:size-6"
                  variant="ghost"
                  onClick={(event) => event.stopPropagation()}
                />
              }
            />
          }
          label={gt`Bot actions`}
        >
          <EllipsisIcon />
        </SharedTooltipTrigger>
        <MenuPopup align="end" className="w-48">
          <MenuItem onClick={() => (pendingAction.current = "rename")}>
            <PencilIcon />
            <MenuItemLabel>
              <T>Rename</T>
            </MenuItemLabel>
          </MenuItem>
          {isPrimary ? null : (
            <MenuItem onClick={() => actions.setPrimary(thread)}>
              <StarIcon />
              <MenuItemLabel>
                <T>Set as primary</T>
              </MenuItemLabel>
            </MenuItem>
          )}
          <MenuItem onClick={() => (pendingAction.current = "customize")}>
            <PaletteIcon />
            <MenuItemLabel>
              <T>Customize</T>
            </MenuItemLabel>
          </MenuItem>
          <MenuItem onClick={() => actions.hide(thread)}>
            <EyeOffIcon />
            <MenuItemLabel>
              <T>Hide bot</T>
            </MenuItemLabel>
          </MenuItem>
          <MenuSeparator />
          <MenuItem variant="destructive" onClick={() => actions.remove(thread)}>
            <Trash2Icon />
            <MenuItemLabel>
              <T>Delete</T>
            </MenuItemLabel>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </span>
  );
}
