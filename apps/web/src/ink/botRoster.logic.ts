import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { isListedThreadLineage, type EnvironmentId, type ProjectId } from "@t3tools/contracts";

import type { ProjectBotRoster } from "./botRosterStore";

export type BotActivity = "working" | "waiting" | "idle";

export interface ResolvedBotRoster {
  readonly primary: EnvironmentThreadShell | null;
  readonly owners: readonly EnvironmentThreadShell[];
  /** Only bots the user hid. */
  readonly hidden: readonly EnvironmentThreadShell[];
}

function byCreatedAt(a: EnvironmentThreadShell, b: EnvironmentThreadShell): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

/**
 * Splits one project's threads into its primary bot, the owner bots under it, and the bots the
 * user hid. Owner bots keep creation order so the roster stays put while bots work. Subagents and
 * delegated tasks are left out, as in T3's thread list: their parent's Thread Details card lists
 * them under Lineage and Subagents.
 */
export function resolveBotRoster(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly roster: ProjectBotRoster;
  readonly delegatedUnderParent: ReadonlySet<string>;
}): ResolvedBotRoster {
  const hiddenIds = new Set<string>(input.roster.hiddenThreadIds);
  const listed: EnvironmentThreadShell[] = [];
  const hidden: EnvironmentThreadShell[] = [];
  for (const thread of input.threads) {
    if (thread.environmentId !== input.environmentId || thread.projectId !== input.projectId) {
      continue;
    }
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (!isListedThreadLineage(thread.lineage) || input.delegatedUnderParent.has(key)) {
      continue;
    }
    if (hiddenIds.has(thread.id)) {
      hidden.push(thread);
    } else {
      listed.push(thread);
    }
  }
  listed.sort(byCreatedAt);
  const primary =
    listed.find((thread) => thread.id === input.roster.primaryThreadId) ?? listed[0] ?? null;
  return {
    primary,
    owners: listed.filter((thread) => thread !== primary),
    hidden: hidden.sort(byCreatedAt),
  };
}

export function resolveBotActivity(thread: EnvironmentThreadShell): BotActivity {
  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null
  ) {
    return "waiting";
  }
  return isThreadWorking(thread) ? "working" : "idle";
}

/** The latest visible message as one plain line, without Markdown syntax. */
export function botMessagePreview(thread: EnvironmentThreadShell): string | null {
  const text = thread.source.latestVisibleMessage?.text;
  if (!text) return null;
  const plain = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 0 ? plain.slice(0, 160) : null;
}

export type PendingBotName =
  | { readonly kind: "rename"; readonly thread: EnvironmentThreadShell; readonly name: string }
  | { readonly kind: "settled"; readonly threadId: string };

/**
 * What to do with names picked before a bot's thread existed. A name waits while the server is
 * generating a title, since a generated title would replace it; it is renamed in afterwards and
 * settled once the thread carries it. Threads without a pending name are left alone.
 */
export function resolvePendingBotNames(
  threads: readonly EnvironmentThreadShell[],
  pendingNames: Readonly<Record<string, string>>,
): PendingBotName[] {
  const result: PendingBotName[] = [];
  for (const thread of threads) {
    const name = pendingNames[thread.id];
    if (name === undefined || thread.titleRegeneration != null) continue;
    result.push(
      thread.title.trim() === name.trim()
        ? { kind: "settled", threadId: thread.id }
        : { kind: "rename", thread, name },
    );
  }
  return result;
}
