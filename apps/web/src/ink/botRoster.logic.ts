import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

import type { ProjectBotRoster } from "./botRosterStore";

export type BotActivity = "working" | "waiting" | "idle";

export interface ResolvedBotRoster {
  /** Default portrait belongs to the original bot, even if it moves or is hidden. */
  readonly first: EnvironmentThreadShell | null;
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
  hidden.sort(byCreatedAt);
  const primary =
    listed.find((thread) => thread.id === input.roster.primaryThreadId) ?? listed[0] ?? null;
  return {
    first:
      hidden[0] && (!listed[0] || byCreatedAt(hidden[0], listed[0]) < 0)
        ? hidden[0]
        : (listed[0] ?? null),
    primary,
    owners: listed.filter((thread) => thread !== primary),
    hidden,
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
