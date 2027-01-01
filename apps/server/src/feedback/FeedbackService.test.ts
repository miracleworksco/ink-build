import * as NodeCrypto from "@effect/platform-node/NodeCrypto";

import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type AgentFeedbackMode, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { sendInkFeedback } from "../ink/inkFeedback.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Settings from "../serverSettings.ts";
import {
  FEEDBACK_AWAITING_APPROVAL_NOTE,
  FeedbackInput,
  FeedbackStorageError,
} from "./FeedbackReport.ts";
import { listFeedbackReports } from "./FeedbackList.ts";
import * as Feedback from "./FeedbackService.ts";
import * as Store from "./FeedbackStore.ts";

// The scrubber skips values under three characters, so a short real login would not be redacted.
const username = vi.hoisted(() => "feedback-tester");
vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  return { ...os, userInfo: () => ({ ...os.userInfo(), username }) };
});

const threadId = ThreadId.make("thread:feedback");
const instanceId = ProviderInstanceId.make("work-codex");

const at = (ms: number) => DateTime.makeUnsafe(ms);
const run = (ordinal: number) =>
  ({
    id: RunId.make(`run:${ordinal}`),
    ordinal,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "gpt-5.5" },
    rootNodeId: `node:${ordinal}`,
    startedAt: at(ordinal * 60_000),
  }) as unknown as OrchestrationV2Run;
const runs = [1, 2, 3, 4, 5].map((ordinal) => run(ordinal));

const harness = Effect.gen(function* () {
  const mode = yield* Ref.make<AgentFeedbackMode>("auto");
  // As in the service: updates and snapshots share one lock, and a read outside the lock can
  // capture the settings and finish later. Arming `reading` makes the next read signal `begun`;
  // an unlocked read signals after capturing and returns what it captured only on `release`.
  const settingsLock = yield* Semaphore.make(1);
  const reading = yield* Ref.make<
    | { readonly begun: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }
    | undefined
  >(undefined);
  const readSettings = Ref.get(mode).pipe(
    Effect.map((mode) => ({ ...DEFAULT_SERVER_SETTINGS, inkFeedback: { mode } })),
  );
  const unlockedRead = Effect.gen(function* () {
    const captured = yield* readSettings;
    const armed = yield* Ref.getAndSet(reading, undefined);
    if (armed !== undefined) {
      yield* Deferred.succeed(armed.begun, undefined);
      yield* Deferred.await(armed.release);
    }
    return captured;
  });
  const snapshotBegins = Ref.getAndSet(reading, undefined).pipe(
    Effect.flatMap((armed) =>
      armed === undefined ? Effect.void : Deferred.succeed(armed.begun, undefined),
    ),
  );
  const runId = yield* Ref.make(RunId.make("run:1"));
  const events: unknown[] = [];
  const wire = { status: 204 };
  const delivery = Store.layerWithSender((report) =>
    sendInkFeedback(report, async (url, init) => {
      expect(url).toBe("https://inkbuild.com/api/v1/studio-feedback");
      expect(init?.credentials).toBe("omit");
      expect(init?.redirect).toBe("error");
      expect(init?.headers).toEqual({ "content-type": "application/json" });
      events.push(JSON.parse(String(init?.body)));
      if (wire.status === 0) throw new DOMException("Timed out", "TimeoutError");
      return new Response(null, { status: wire.status });
    }),
  );
  // Every feedback card the service records, in order.
  const cards = yield* Queue.unbounded<CardRecord>();
  // The cards as the thread stores them, each its latest record.
  const shown = yield* Ref.make(new Map<string, CardRecord>());
  // Faults and gates for card records, and a signal when an answer reads its card.
  const failRecords = yield* Ref.make(false);
  // Each gate holds the first record of its status until released.
  const recordGates = yield* Ref.make<
    ReadonlyArray<{
      readonly status: CardRecord["feedbackStatus"];
      readonly entered: Deferred.Deferred<void>;
      readonly release: Deferred.Deferred<void>;
    }>
  >([]);
  // The projection rows the store reads share the database, as in the server.
  const threads = Layer.unwrap(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const run of runs) {
        yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
          run_id: run.id,
          thread_id: threadId,
          ordinal: run.ordinal,
          provider: "codex",
          status: "running",
          requested_at: "2026-01-01T00:00:00.000Z",
          payload_json: "{}",
        })}`;
      }
      const project = (card: CardRecord) => sql`
        INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({
          turn_item_id: card.turnItemId,
          thread_id: threadId,
          run_id: card.runId,
          ordinal: 0,
          type: "feedback_request",
          status:
            card.feedbackStatus === "pending"
              ? "waiting"
              : card.feedbackStatus === "sent"
                ? "completed"
                : "cancelled",
          updated_at: "2026-01-01T00:00:00.000Z",
          payload_json: "{}",
        })}
        ON CONFLICT (turn_item_id) DO UPDATE SET status = excluded.status
        WHERE orchestration_v2_projection_turn_items.status = 'waiting'`;
      return Layer.mock(Threads.ThreadManagementService)({
        dispatch: (command) =>
          Effect.gen(function* () {
            const card = command as CardRecord;
            if (card.feedbackStatus !== "pending" && (yield* Ref.get(failRecords))) {
              return yield* new FeedbackStorageError({ cause: "The card record failed." });
            }
            const gate = (yield* Ref.get(recordGates)).find(
              (candidate) => candidate.status === card.feedbackStatus,
            );
            if (gate !== undefined) {
              yield* Ref.update(recordGates, (gates) => gates.filter((other) => other !== gate));
              yield* Deferred.succeed(gate.entered, undefined);
              yield* Deferred.await(gate.release);
            }
            yield* Ref.update(shown, (cards) => {
              const existing = cards.get(card.turnItemId);
              // A decided card stays decided, as the orchestrator keeps it.
              return existing === undefined || existing.feedbackStatus === "pending"
                ? new Map(cards).set(card.turnItemId, card)
                : cards;
            });
            yield* project(card).pipe(Effect.orDie);
            yield* Queue.offer(cards, card);
            return {};
          }) as never,
        getThreadRecords: (_threadId, fields, filter) =>
          Effect.gen(function* () {
            const wanted = fields as ReadonlyArray<string>;
            if (wanted.includes("turnItems"))
              expect(filter?.turnItemTypes).toEqual(["feedback_request"]);
            const selected =
              filter?.runIds === undefined
                ? filter?.latestRunLimit === undefined
                  ? runs
                  : runs.slice(-filter.latestRunLimit)
                : runs.filter((run) => filter.runIds?.includes(run.id));
            return {
              ...(wanted.includes("runs") ? { runs: selected } : {}),
              ...(wanted.includes("turnItems")
                ? {
                    turnItems: filter?.turnItemTypes?.includes("feedback_request")
                      ? [...(yield* Ref.get(shown)).values()].map(
                          ({ type: _record, commandId: _id, turnItemId, ...card }) => ({
                            ...card,
                            type: "feedback_request",
                            id: turnItemId,
                          }),
                        )
                      : [],
                  }
                : {}),
            };
          }) as never,
        getThreadShell: () =>
          Ref.get(runId).pipe(
            Effect.map((activeRunId) => ({
              ...liveThreadShell(threadId, { activeRunId }),
              modelSelection: { instanceId, model: "gpt-5.5" },
              branch: "acme/secret-launch",
              worktreePath: "/srv/checkouts/acme-app-7",
            })),
          ),
      });
    }),
  );
  const layer = Feedback.layer.pipe(
    Layer.provideMerge(delivery),
    Layer.provideMerge(
      Layer.mergeAll(
        threads,
        Layer.mock(Settings.ServerSettingsService)({
          getSettings: unlockedRead,
          withSettingsSnapshot: (use) =>
            snapshotBegins.pipe(
              Effect.andThen(settingsLock.withPermits(1)(readSettings.pipe(Effect.flatMap(use)))),
            ),
        }),
        Layer.mock(Projects.ProjectService)({
          getById: () =>
            Effect.succeedSome({
              title: "Acme Payments",
              workspaceRoot: "/srv/acme-app",
              repositoryIdentity: {
                canonicalKey: "github.com/acme/payments",
                locator: {
                  source: "git-remote",
                  remoteName: "origin",
                  remoteUrl: "git@github.com:acme/payments.git",
                },
              },
            } as unknown as Project),
        }),
        NodeCrypto.layerSecureRandom,
      ),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
  return {
    mode,
    settingsLock,
    reading,
    wire,
    delivery,
    runId,
    events,
    cards,
    shown,
    failRecords,
    recordGates,
    layer,
  };
});

type CardRecord = Extract<
  Parameters<Threads.ThreadManagementService["Service"]["dispatch"]>[0],
  { readonly type: "feedback_request.record" }
>;

const awaiting = { status: "awaiting_approval", note: FEEDBACK_AWAITING_APPROVAL_NOTE };

/** Shows a requested report's card, which the call returns from at once. */
const show = (cards: Queue.Queue<CardRecord>, report: FeedbackInput) =>
  Effect.gen(function* () {
    const feedback = yield* Feedback.FeedbackService;
    expect(yield* feedback.submit(report, fromThread)).toEqual(awaiting);
    const card = yield* Queue.take(cards);
    expect(card.feedbackStatus).toBe("pending");
    return card;
  });

const answer = (card: CardRecord, reply: "send" | "decline", includeConversation = false) =>
  Effect.gen(function* () {
    const store = yield* Store.FeedbackStore;
    yield* store.answer({
      threadId,
      turnItemId: card.turnItemId,
      answer: reply,
      includeConversation,
    });
  });

/** Shows a requested report, sends it, and returns the card as shown and the stored report. */
const approved = (
  cards: Queue.Queue<CardRecord>,
  report: FeedbackInput,
  includeConversation = false,
) =>
  Effect.gen(function* () {
    const card = yield* show(cards, report);
    yield* answer(card, "send", includeConversation);
    const closed = yield* Queue.take(cards);
    const [stored] = yield* listFeedbackReports;
    return { card, closed, stored: stored! };
  });

const input = {
  kind: "bug" as const,
  subject: "viewer" as const,
  expected: "Items for a completed thread.",
  actual: "No items.",
  workaround: "",
  userRequested: false,
};
const requested = { ...input, userRequested: true };
const fromThread = { source: "mcp" as const, threadId };

it.effect("a timeout or rate limit never marks the report sent or suppresses a later retry", () =>
  Effect.gen(function* () {
    const { wire, events, layer } = yield* harness;
    yield* Effect.gen(function* () {
      const feedback = yield* Feedback.FeedbackService;
      for (const status of [0, 429]) {
        wire.status = status;
        expect(yield* feedback.submit(input, fromThread)).toMatchObject({ sent: false });
      }
      wire.status = 204;
      expect(yield* feedback.submit(input, fromThread)).toMatchObject({ sent: true });
      expect(events).toHaveLength(3);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("stores nothing and fails when agent feedback is off", () =>
  Effect.gen(function* () {
    const { mode, events, layer } = yield* harness;
    yield* Ref.set(mode, "off");
    yield* Effect.gen(function* () {
      const feedback = yield* Feedback.FeedbackService;
      const error = yield* Effect.flip(feedback.submit(input, fromThread));
      expect(error._tag).toBe("FeedbackOffError");
      expect(error.message).toContain("Settings > Maintenance");
      expect((yield* Effect.flip(listFeedbackReports))._tag).toBe("FeedbackOffError");
    }).pipe(Effect.provide(layer));
    expect(events).toEqual([]);
  }),
);

it.effect("scrubs the caller's private values and sends only the event contract", () =>
  Effect.gen(function* () {
    const { wire, events, cards, layer } = yield* harness;
    yield* Effect.gen(function* () {
      const feedback = yield* Feedback.FeedbackService;
      wire.status = 503;
      const {
        stored: local,
        card,
        closed,
      } = yield* approved(
        cards,
        {
          kind: "other",
          subject: "viewer",
          expected: `Reading /srv/checkouts/acme-app-7 on acme/secret-launch as ${username}`,
          actual:
            "git@github.com:acme/payments.git in Acme Payments with sk-proj-abcdefghij1234567890",
          workaround: "x".repeat(400),
          userRequested: true,
        },
        true,
      );
      expect(local).toMatchObject({
        kind: "other",
        subject: "viewer" as const,
        expected: "Reading [redacted] on [redacted] as [redacted]",
        actual: "[redacted] in [redacted] with [redacted]",
        workaround: "x".repeat(300),
        userRequested: true,
        threadId,
        source: "mcp",
        sent: false,
      });
      expect(events).toEqual([
        {
          kind: "other",
          subject: "viewer",
          details: {
            expected: local.expected,
            actual: local.actual,
            workaround: local.workaround,
          },
        },
      ]);
      expect(local.trace).toBeNull();
      expect(closed).toMatchObject({ feedbackStatus: "cancelled", preview: card.preview });
      expect(closed.conversationTrace).toBeUndefined();

      wire.status = 204;
      const sent = yield* feedback.submit(
        { ...input, subject: "parts_motor", actual: "Private details" },
        fromThread,
      );
      expect(sent).toMatchObject({
        sent: true,
        expected: "",
        actual: "",
        workaround: "",
        trace: null,
      });
      expect(events[1]).toEqual({ kind: "bug", subject: "parts_motor" });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "reports each automatic category once per day across concurrent turns, only after receipt",
  () =>
    Effect.gen(function* () {
      const { runId, wire, events, layer } = yield* harness;
      yield* Effect.gen(function* () {
        const feedback = yield* Feedback.FeedbackService;
        const report = feedback
          .submit(input, fromThread)
          .pipe(Effect.map((r) => "sent" in r && r.sent));
        wire.status = 500;
        expect(yield* report).toBe(false);
        wire.status = 204;
        const pair = yield* Effect.all([report, report], { concurrency: "unbounded" });
        expect(pair.toSorted()).toEqual([false, true]);
        yield* Ref.set(runId, RunId.make("run:2"));
        expect(yield* report).toBe(false);
        expect(yield* feedback.submit({ ...input, kind: "confusing" }, fromThread)).toMatchObject({
          sent: true,
        });
        expect(events).toHaveLength(3);
        yield* TestClock.adjust("24 hours");
        expect(yield* report).toBe(true);
        expect(events).toHaveLength(4);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect(
  "allows 3 unprompted reports and 3 cards per turn, and 10 reports an hour outside a turn",
  () =>
    Effect.gen(function* () {
      const { mode, runId, events, cards, layer } = yield* harness;
      yield* Effect.gen(function* () {
        const feedback = yield* Feedback.FeedbackService;
        const limited = Effect.flip(feedback.submit(input, fromThread)).pipe(
          Effect.map((error) => error._tag),
        );
        const refused = (report: Partial<typeof input>, caller: Feedback.FeedbackCaller) =>
          Effect.flip(feedback.submit({ ...input, ...report }, caller)).pipe(
            Effect.map((error) => error.message),
          );
        // Only a thread can show the user a requested report to approve.
        expect(yield* refused({ userRequested: true }, { source: "cli" })).toBe(
          "A report the user asks for is shown to them for approval in their thread, and this call has no active thread turn, so nothing was sent.",
        );
        yield* Ref.set(mode, "on-request");
        expect(yield* refused({}, fromThread)).toBe(
          "Agent feedback is set to When I ask: send a report only when the user asks for one.",
        );
        expect(yield* refused({}, { source: "cli" })).toBe(
          "Agent feedback is set to When I ask: ask your agent in a thread to send it, so you can approve what is sent.",
        );
        yield* Ref.set(mode, "auto");
        expect(events).toEqual([]);
        yield* Effect.replicateEffect(feedback.submit(input, fromThread), 3, { discard: true });
        expect(yield* limited).toBe("FeedbackLimitError");
        // Cards count when shown, answered or not, and apart from unprompted reports.
        const [first] = yield* Effect.replicateEffect(show(cards, requested), 3);
        yield* answer(first!, "decline");
        expect(yield* refused({ userRequested: true }, fromThread)).toBe(
          "This turn already showed the user 3 agent feedback reports to approve; nothing was shown.",
        );
        // No cap per thread: each new turn has room again.
        for (const run of ["run:2", "run:3", "run:4", "run:5"]) {
          yield* Ref.set(runId, RunId.make(run));
          yield* Effect.replicateEffect(feedback.submit(input, fromThread), 3, { discard: true });
        }
        expect((yield* Effect.flip(feedback.submit(input, fromThread))).message).toBe(
          "This turn already sent 3 agent feedback reports; nothing was sent.",
        );
        // Outside a turn, such as `t3 feedback`, 10 an hour.
        const fromCli = { source: "cli" as const };
        yield* Effect.replicateEffect(feedback.submit(input, fromCli), 10, { discard: true });
        expect((yield* Effect.flip(feedback.submit(input, fromCli))).message).toBe(
          "This machine already sent 10 agent feedback reports outside a turn in the last hour; nothing was sent.",
        );
        yield* TestClock.adjust("1 hour");
        yield* feedback.submit(input, fromCli);
        expect(yield* listFeedbackReports).toHaveLength(26);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("never attaches the conversation even if an older client requests it", () =>
  Effect.gen(function* () {
    const { events, cards, layer } = yield* harness;
    yield* Effect.gen(function* () {
      const { card, stored, closed } = yield* approved(cards, requested, true);
      expect(card.preview.trace).toBeNull();
      expect(card.conversationTrace).toBeUndefined();
      expect(stored.trace).toBeNull();
      expect(closed.preview.trace).toBeNull();
      expect(events).toEqual([
        {
          kind: "bug",
          subject: "viewer",
          details: { expected: input.expected, actual: input.actual, workaround: "" },
        },
      ]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("returns as the card is shown, and stores and sends it only on Send, once", () =>
  Effect.gen(function* () {
    const { events, runId, cards, shown, layer } = yield* harness;
    yield* Effect.gen(function* () {
      const nothingKept = Effect.gen(function* () {
        expect(yield* listFeedbackReports).toEqual([]);
        expect(events).toEqual([]);
      });

      // Decline: nothing is stored or sent,.
      const declined = yield* show(cards, requested);
      expect(declined).toMatchObject({ runId: "run:1", nodeId: "node:1" });
      expect(declined.conversationTrace).toBeUndefined();
      yield* nothingKept;
      yield* answer(declined, "decline");
      const closed = yield* Queue.take(cards);
      expect(closed).toMatchObject({ feedbackStatus: "declined", preview: declined.preview });
      expect(closed.conversationTrace).toBeUndefined();
      yield* nothingKept;
      // A decided card takes no second answer.
      expect((yield* Effect.flip(answer(declined, "send", true))).reason).toBe("already_answered");
      yield* nothingKept;

      // Only the thread that asked answers, and only its feedback cards.
      const store = yield* Store.FeedbackStore;
      for (const [thread, turnItemId] of [
        [ThreadId.make("thread:fork"), declined.turnItemId],
        [threadId, TurnItemId.make("turn-item:assistant-message:1")],
      ] as const) {
        expect(
          (yield* Effect.flip(store.answer({ threadId: thread, turnItemId, answer: "send" })))
            .reason,
        ).toBe("not_found");
      }

      // Send: exactly the shown preview is stored and sent, marked as requested.
      const { card, closed: sentCard, stored } = yield* approved(cards, requested);
      expect(sentCard.feedbackStatus).toBe("sent");
      const { kind, subject, expected, actual, workaround } = card.preview;
      expect(stored).toMatchObject({ ...card.preview, sent: true, userRequested: true });
      expect(events).toEqual([{ kind, subject, details: { expected, actual, workaround } }]);

      // Two answers at once, from two clients or a double tap: exactly one takes effect.
      for (const [turn, replies] of [
        ["run:2", ["send", "send"]],
        ["run:3", ["send", "decline"]],
        ["run:4", ["decline", "send"]],
      ] as const) {
        yield* Ref.set(runId, RunId.make(turn));
        const raced = yield* show(cards, requested);
        const before = (yield* listFeedbackReports).length;
        const results = yield* Effect.all(
          replies.map((reply) => Effect.result(answer(raced, reply))),
          { concurrency: "unbounded" },
        );
        expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
        expect(results.find((result) => result._tag === "Failure")).toMatchObject({
          failure: { reason: "already_answered" },
        });
        const status = (yield* Ref.get(shown)).get(raced.turnItemId)?.feedbackStatus;
        expect((yield* listFeedbackReports).length - before).toBe(status === "sent" ? 1 : 0);
        yield* Queue.take(cards);
        expect(yield* Queue.size(cards)).toBe(0);
      }
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("Send works after the turn stopped, while a later turn runs, and after a restart", () =>
  Effect.gen(function* () {
    const { runId, events, cards, layer, delivery } = yield* harness;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const card = yield* show(cards, requested);
      // The user stopped the turn, and a later one is running.
      yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'interrupted'
        WHERE run_id = ${card.runId}`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({
        turn_item_id: "interrupt-request",
        thread_id: threadId,
        run_id: card.runId,
        ordinal: 1,
        type: "run_interrupt_request",
        status: "completed",
        updated_at: "2026-01-01T00:00:00.000Z",
        payload_json: "{}",
      })}`;
      yield* Ref.set(runId, RunId.make("run:2"));
      // A store started after the card was shown, as after a restart, answers from the card.
      yield* answer(card, "send", true).pipe(Effect.provide(delivery));
      expect((yield* Queue.take(cards)).feedbackStatus).toBe("sent");
      const [stored] = yield* listFeedbackReports;
      expect(stored).toMatchObject({ trace: null, sent: true });
      expect(events).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("Send refuses while Off and closes the card; When I ask and Automatic allow it", () =>
  Effect.gen(function* () {
    const { mode, events, cards, layer } = yield* harness;
    yield* Effect.gen(function* () {
      const off = yield* show(cards, requested);
      yield* Ref.set(mode, "off");
      expect((yield* Effect.flip(answer(off, "send", true))).reason).toBe("feedback_off");
      const closed = yield* Queue.take(cards);
      expect(closed.feedbackStatus).toBe("cancelled");
      expect(closed.conversationTrace).toBeUndefined();
      yield* Ref.set(mode, "auto");
      expect(yield* listFeedbackReports).toEqual([]);
      expect(events).toEqual([]);

      const onRequest = yield* show(cards, requested);
      yield* Ref.set(mode, "on-request");
      yield* answer(onRequest, "send");
      expect((yield* Queue.take(cards)).feedbackStatus).toBe("sent");
      expect(events).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  }),
);
