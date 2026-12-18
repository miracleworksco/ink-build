import type { ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../lib/storage";
import { legacyBotLook, type BotLook } from "./botAvatars";

/** What the user chose for one project's bots: its primary, the bots they hid, and their looks. */
export interface ProjectBotRoster {
  readonly primaryThreadId: ThreadId | null;
  readonly hiddenThreadIds: readonly ThreadId[];
  /** The look the user picked per bot; bots without one get a look from their id. */
  readonly lookByThreadId: Readonly<Record<string, BotLook>>;
  /**
   * Names chosen for bots that have not started yet. Each becomes the thread's title once the
   * thread exists and no generated title is pending, then is cleared.
   */
  readonly pendingNameByThreadId: Readonly<Record<string, string>>;
}

export const EMPTY_PROJECT_BOT_ROSTER: ProjectBotRoster = {
  primaryThreadId: null,
  hiddenThreadIds: [],
  lookByThreadId: {},
  pendingNameByThreadId: {},
};

/** One-shot token returned by `hideBot`, tying Undo to that exact hide and primary revision. */
export interface HideBotUndoToken {
  readonly projectKey: string;
  readonly threadId: ThreadId;
  readonly hideToken: number;
  readonly primaryRev: number;
  readonly wasChosenPrimary: boolean;
}

interface BotRosterStoreState {
  /** The project the sidebar shows when the open page has none of its own. */
  readonly activeProjectKey: string | null;
  readonly rosters: Readonly<Record<string, ProjectBotRoster>>;
  readonly hiddenSectionExpanded: boolean;
  setActiveProject: (projectKey: string) => void;
  setPrimary: (projectKey: string, threadId: ThreadId) => void;
  hideBot: (projectKey: string, threadId: ThreadId) => HideBotUndoToken;
  unhideBot: (projectKey: string, threadId: ThreadId) => void;
  /**
   * One-shot undo for a specific hide: brings the bot back only if that exact hide is still
   * active, and restores primary only if no later explicit primary choice superseded it.
   */
  undoHideBot: (token: HideBotUndoToken) => void;
  setLook: (projectKey: string, threadId: ThreadId, look: BotLook) => void;
  /** Sets or, with `null`, clears the name waiting for a bot's thread to start. */
  setPendingName: (projectKey: string, threadId: ThreadId, name: string | null) => void;
  setHiddenSectionExpanded: (expanded: boolean) => void;
}

function updateRoster(
  rosters: Readonly<Record<string, ProjectBotRoster>>,
  projectKey: string,
  update: (roster: ProjectBotRoster) => ProjectBotRoster,
): Readonly<Record<string, ProjectBotRoster>> {
  return { ...rosters, [projectKey]: update(rosters[projectKey] ?? EMPTY_PROJECT_BOT_ROSTER) };
}

function isIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function decodeLook(value: unknown): BotLook | null {
  if (typeof value !== "object" || value === null) return null;
  const { shape, color } = value as Partial<Record<keyof BotLook, unknown>>;
  return isIndex(shape) && isIndex(color) ? { shape, color } : null;
}

function entriesOf(value: unknown): [string, unknown][] {
  return typeof value === "object" && value !== null ? Object.entries(value) : [];
}

function decodeRoster(value: unknown): ProjectBotRoster | null {
  if (typeof value !== "object" || value === null) return null;
  const roster = value as Partial<Record<keyof ProjectBotRoster | "avatarByThreadId", unknown>>;
  const looks: Record<string, BotLook> = {};
  const pendingNames: Record<string, string> = {};
  for (const [threadId, name] of entriesOf(roster.pendingNameByThreadId)) {
    if (typeof name === "string" && name.trim().length > 0) pendingNames[threadId] = name;
  }
  // Before looks split into shape and color, a pick was one index into seven fixed avatars.
  for (const [threadId, avatar] of entriesOf(roster.avatarByThreadId)) {
    if (isIndex(avatar)) looks[threadId] = legacyBotLook(avatar);
  }
  for (const [threadId, stored] of entriesOf(roster.lookByThreadId)) {
    const look = decodeLook(stored);
    if (look) looks[threadId] = look;
  }
  return {
    primaryThreadId:
      typeof roster.primaryThreadId === "string" ? (roster.primaryThreadId as ThreadId) : null,
    hiddenThreadIds: Array.isArray(roster.hiddenThreadIds)
      ? roster.hiddenThreadIds.filter((id): id is ThreadId => typeof id === "string")
      : [],
    lookByThreadId: looks,
    pendingNameByThreadId: pendingNames,
  };
}

let nextHideToken = 0;
const activeHideTokens = new Map<string, number>();
const primaryChoiceRevs = new Map<string, number>();
const hideKey = (projectKey: string, threadId: ThreadId) => `${projectKey}\0${threadId}`;

export const useBotRosterStore = create<BotRosterStoreState>()(
  persist(
    (set, get) => ({
      activeProjectKey: null,
      rosters: {},
      hiddenSectionExpanded: false,
      setActiveProject: (projectKey) => set({ activeProjectKey: projectKey }),
      setPrimary: (projectKey, threadId) => {
        activeHideTokens.delete(hideKey(projectKey, threadId));
        primaryChoiceRevs.set(projectKey, (primaryChoiceRevs.get(projectKey) ?? 0) + 1);
        set((state) => ({
          rosters: updateRoster(state.rosters, projectKey, (roster) => ({
            ...roster,
            primaryThreadId: threadId,
            hiddenThreadIds: roster.hiddenThreadIds.filter((id) => id !== threadId),
          })),
        }));
      },
      hideBot: (projectKey, threadId) => {
        const before = get().rosters[projectKey] ?? EMPTY_PROJECT_BOT_ROSTER;
        const wasChosenPrimary = before.primaryThreadId === threadId;
        const hideToken = ++nextHideToken;
        const primaryRev = primaryChoiceRevs.get(projectKey) ?? 0;
        activeHideTokens.set(hideKey(projectKey, threadId), hideToken);
        set((state) => ({
          rosters: updateRoster(state.rosters, projectKey, (roster) => ({
            ...roster,
            primaryThreadId: roster.primaryThreadId === threadId ? null : roster.primaryThreadId,
            hiddenThreadIds: roster.hiddenThreadIds.includes(threadId)
              ? roster.hiddenThreadIds
              : [...roster.hiddenThreadIds, threadId],
          })),
        }));
        return { projectKey, threadId, hideToken, primaryRev, wasChosenPrimary };
      },
      unhideBot: (projectKey, threadId) => {
        activeHideTokens.delete(hideKey(projectKey, threadId));
        set((state) => ({
          rosters: updateRoster(state.rosters, projectKey, (roster) => ({
            ...roster,
            hiddenThreadIds: roster.hiddenThreadIds.filter((id) => id !== threadId),
          })),
        }));
      },
      undoHideBot: (token) => {
        const key = hideKey(token.projectKey, token.threadId);
        if (activeHideTokens.get(key) !== token.hideToken) return;
        activeHideTokens.delete(key);
        const primaryUnchanged =
          (primaryChoiceRevs.get(token.projectKey) ?? 0) === token.primaryRev;
        set((state) => {
          const roster = state.rosters[token.projectKey];
          if (!roster?.hiddenThreadIds.includes(token.threadId)) return state;
          return {
            rosters: updateRoster(state.rosters, token.projectKey, (current) => ({
              ...current,
              primaryThreadId:
                token.wasChosenPrimary && primaryUnchanged && current.primaryThreadId === null
                  ? token.threadId
                  : current.primaryThreadId,
              hiddenThreadIds: current.hiddenThreadIds.filter((id) => id !== token.threadId),
            })),
          };
        });
      },
      setLook: (projectKey, threadId, look) =>
        set((state) => ({
          rosters: updateRoster(state.rosters, projectKey, (roster) => ({
            ...roster,
            lookByThreadId: { ...roster.lookByThreadId, [threadId]: look },
          })),
        })),
      setPendingName: (projectKey, threadId, name) =>
        set((state) => {
          const roster = state.rosters[projectKey] ?? EMPTY_PROJECT_BOT_ROSTER;
          const trimmed = name?.trim() ?? "";
          if ((roster.pendingNameByThreadId[threadId] ?? "") === trimmed) return state;
          const rest: Record<string, string> = { ...roster.pendingNameByThreadId };
          delete rest[threadId];
          return {
            rosters: updateRoster(state.rosters, projectKey, (current) => ({
              ...current,
              pendingNameByThreadId: trimmed.length > 0 ? { ...rest, [threadId]: trimmed } : rest,
            })),
          };
        }),
      setHiddenSectionExpanded: (expanded) => set({ hiddenSectionExpanded: expanded }),
    }),
    {
      name: "ink:bot-roster:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      version: 1,
      partialize: (state) => ({
        activeProjectKey: state.activeProjectKey,
        rosters: state.rosters,
        hiddenSectionExpanded: state.hiddenSectionExpanded,
      }),
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as Partial<Record<string, unknown>>;
        const rosters: Record<string, ProjectBotRoster> = {};
        if (typeof stored.rosters === "object" && stored.rosters !== null) {
          for (const [key, value] of Object.entries(stored.rosters)) {
            const roster = decodeRoster(value);
            if (roster) rosters[key] = roster;
          }
        }
        return {
          ...current,
          activeProjectKey:
            typeof stored.activeProjectKey === "string" ? stored.activeProjectKey : null,
          rosters,
          hiddenSectionExpanded: stored.hiddenSectionExpanded === true,
        };
      },
    },
  ),
);
