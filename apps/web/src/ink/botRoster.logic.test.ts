import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../test-fixtures";
import { botMessagePreview, resolveBotRoster, resolvePendingBotNames } from "./botRoster.logic";
import { EMPTY_PROJECT_BOT_ROSTER } from "./botRosterStore";

const environmentId = EnvironmentId.make("environment-test");
const projectId = ProjectId.make("project-test");

function bot(
  id: string,
  createdAt: string,
  overrides: Parameters<typeof makeThreadFixture>[0] = {},
) {
  return {
    ...makeThreadFixture({ id: ThreadId.make(id), title: id, ...overrides }),
    createdAt,
    updatedAt: createdAt,
  };
}

const first = bot("first", "2026-01-01T00:00:00.000Z");
const second = bot("second", "2026-01-02T00:00:00.000Z");
const third = bot("third", "2026-01-03T00:00:00.000Z");
const subagent = bot("subagent", "2026-01-04T00:00:00.000Z", {
  lineage: {
    rootThreadId: ThreadId.make("first"),
    parentThreadId: ThreadId.make("first"),
    relationshipToParent: "subagent",
  },
});
const otherProject = bot("elsewhere", "2025-12-01T00:00:00.000Z", {
  projectId: ProjectId.make("project-other"),
});
const archived = bot("archived", "2025-12-02T00:00:00.000Z", {
  archivedAt: "2026-02-01T00:00:00.000Z",
});
const threads = [third, subagent, otherProject, archived, second, first];

describe("resolveBotRoster", () => {
  it("makes the oldest listed thread primary and keeps the rest in creation order", () => {
    const roster = resolveBotRoster({
      threads,
      environmentId,
      projectId,
      roster: EMPTY_PROJECT_BOT_ROSTER,
      delegatedUnderParent: new Set(),
    });
    expect(roster.primary?.id).toBe("first");
    expect(roster.owners.map((thread) => thread.id)).toEqual(["second", "third"]);
    // Subagents live in their parent's Thread Details card, never in the roster or Hidden bots.
    expect(roster.hidden).toEqual([]);
  });

  it("honors a pinned primary and shelves bots the user hid", () => {
    const roster = resolveBotRoster({
      threads,
      environmentId,
      projectId,
      roster: {
        ...EMPTY_PROJECT_BOT_ROSTER,
        primaryThreadId: ThreadId.make("third"),
        hiddenThreadIds: [ThreadId.make("first")],
      },
      delegatedUnderParent: new Set(),
    });
    expect(roster.primary?.id).toBe("third");
    expect(roster.owners.map((thread) => thread.id)).toEqual(["second"]);
    expect(roster.hidden.map((thread) => thread.id)).toEqual(["first"]);
  });

  it("falls back when the pinned primary is gone, and leaves delegated tasks out entirely", () => {
    const roster = resolveBotRoster({
      threads,
      environmentId,
      projectId,
      roster: { ...EMPTY_PROJECT_BOT_ROSTER, primaryThreadId: ThreadId.make("deleted") },
      delegatedUnderParent: new Set([scopedThreadKey(scopeThreadRef(environmentId, second.id))]),
    });
    expect(roster.primary?.id).toBe("first");
    expect(roster.owners.map((thread) => thread.id)).toEqual(["third"]);
    expect(roster.hidden).toEqual([]);
  });
});

describe("botMessagePreview", () => {
  it("flattens Markdown into one line", () => {
    const thread = {
      ...first,
      source: {
        ...first.source,
        latestVisibleMessage: {
          ...({} as NonNullable<(typeof first.source)["latestVisibleMessage"]>),
          text: "## Done\n\nThe **bracket** fits [the rail](https://example.com).\n```ts\nx\n```",
        },
      },
    };
    expect(botMessagePreview(thread)).toBe("Done The bracket fits the rail.");
    expect(botMessagePreview(first)).toBeNull();
  });
});

describe("resolvePendingBotNames", () => {
  it("waits out a generated title, renames afterwards and settles once the name sticks", () => {
    const generating = {
      ...bot("generating", "2026-01-05T00:00:00.000Z", { title: "Fix the gimbal" }),
      titleRegeneration: { requestId: "r1", startedAt: "2026-01-05T00:00:01.000Z" },
    };
    const generated = bot("generated", "2026-01-05T00:00:00.000Z", { title: "Gimbal fixes" });
    const named = bot("named", "2026-01-05T00:00:00.000Z", { title: "Tilt servo" });
    expect(
      resolvePendingBotNames([generating, generated, named, first], {
        generating: "Pan motor",
        generated: "Pan motor",
        named: "Tilt servo ",
      }),
    ).toEqual([
      { kind: "rename", thread: generated, name: "Pan motor" },
      { kind: "settled", threadId: "named" },
    ]);
  });
});
