// Stores agent feedback reports and shows the cards of requested ones. A card is answered from
// what it recorded, so it stays answerable after its turn ends and after a restart.
import {
  type AgentFeedbackAnswerInput,
  type AgentFeedbackPreview,
  type AgentFeedbackRequestStatus,
  AgentFeedbackRequestError,
  INK_FEEDBACK_CARD_PREFIX,
} from "@t3tools/contracts/agentFeedback";
import {
  CommandId,
  TurnItemId,
  type NodeId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { AgentFeedbackMode } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { sendInkFeedback } from "../ink/inkFeedback.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../serverSettings.ts";
import {
  FeedbackLimitError,
  FeedbackNotRequestedError,
  MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR,
  MAX_REPORTS_PER_TURN,
  REPEAT_REPORT_WINDOW_HOURS,
  FeedbackOffError,
  type FeedbackReport,
  FeedbackStorageError,
  type FeedbackSource,
} from "./FeedbackReport.ts";

/** A requested report waiting for the user's answer, shown in its run. */
export interface FeedbackCard {
  readonly reportId: string;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly nodeId: NodeId;
  readonly preview: AgentFeedbackPreview;
}

export interface UnpromptedReport {
  readonly id: string;
  readonly preview: AgentFeedbackPreview;
  readonly source: FeedbackSource;
  readonly threadId: ThreadId | null;
  readonly runId: RunId | null;
}

export class FeedbackStore extends Context.Service<
  FeedbackStore,
  {
    /** Stores and sends a report nobody has to approve. */
    readonly store: (
      report: UnpromptedReport,
    ) => Effect.Effect<
      FeedbackReport,
      FeedbackLimitError | FeedbackOffError | FeedbackNotRequestedError | FeedbackStorageError
    >;
    /** Shows a requested report's card. Nothing is stored or sent until the user answers it. */
    readonly showCard: (
      card: FeedbackCard,
    ) => Effect.Effect<void, FeedbackLimitError | FeedbackStorageError>;
    /** Send stores and sends what the card shows; either answer closes it, once. */
    readonly answer: (
      input: AgentFeedbackAnswerInput,
    ) => Effect.Effect<void, AgentFeedbackRequestError>;
  }
>()("t3/feedback/FeedbackStore") {}

const storageError = (cause: unknown) => new FeedbackStorageError({ cause });

/** The mode rule: nothing while Off, and only approved reports while When I ask. */
export const allowedBy = (
  mode: AgentFeedbackMode,
  userRequested: boolean,
  source: FeedbackSource,
): Effect.Effect<void, FeedbackOffError | FeedbackNotRequestedError> =>
  mode === "off"
    ? Effect.fail(new FeedbackOffError({}))
    : mode === "on-request" && !userRequested
      ? Effect.fail(new FeedbackNotRequestedError({ source }))
      : Effect.void;

const make = Effect.fn("FeedbackStore.make")(function* (send: typeof sendInkFeedback) {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* Threads.ThreadManagementService;
  const settings = yield* Settings.ServerSettingsService;
  // Serialize automatic reports through receipt so two clients cannot both send the same category.
  const lock = yield* Semaphore.make(1);
  // Serializes answers, each from its claim through settling its card. Order: answers, settings,
  // SQL. Nothing that holds the settings lock or `lock` takes this one.
  const answering = yield* Semaphore.make(1);

  const record = (card: FeedbackCard, feedbackStatus: AgentFeedbackRequestStatus) =>
    threads
      .dispatch({
        type: "feedback_request.record",
        commandId: CommandId.make(`feedback-request:${card.reportId}:${feedbackStatus}`),
        threadId: card.threadId,
        runId: card.runId,
        nodeId: card.nodeId,
        turnItemId: TurnItemId.make(`${INK_FEEDBACK_CARD_PREFIX}${card.reportId}`),
        preview: card.preview,
        feedbackStatus,
      })
      .pipe(Effect.mapError(storageError));

  /** The unprompted report the next one would pass the limit of, or undefined. */
  const overLimit = Effect.fn("FeedbackStore.overLimit")(function* (runId: RunId | null) {
    if (runId !== null) {
      const [row] = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM agent_feedback
        WHERE run_id = ${runId} AND user_requested = 0`;
      return (row?.count ?? 0) >= MAX_REPORTS_PER_TURN ? ("turn" as const) : undefined;
    }
    const since = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { hours: 1 }));
    const [row] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM agent_feedback
      WHERE run_id IS NULL AND created_at > ${since}`;
    return (row?.count ?? 0) >= MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR ? ("hour" as const) : undefined;
  });

  /** Whether this machine already sent an unprompted report of this problem in the window. */
  const alreadySent = Effect.fn("FeedbackStore.alreadySent")(function* (
    subject: string,
    kind: FeedbackReport["kind"],
  ) {
    const since = DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { hours: REPEAT_REPORT_WINDOW_HOURS }),
    );
    const [row] = yield* sql<{ readonly found: number }>`
      SELECT 1 AS found FROM agent_feedback
      WHERE subject = ${subject} AND kind = ${kind}
        AND user_requested = 0 AND sent = 1 AND created_at > ${since}
      LIMIT 1`;
    return row !== undefined;
  });

  /**
   * Inserts a report under the settings lock, so a switch to Off is wholly before or after it: a
   * read cannot return the mode an update is replacing. An unprompted report holds `lock` for its limit; a requested one is called under `answering`. Answers whether to send it:
   * false for an unprompted repeat, which is stored as not sent.
   */
  const insert = Effect.fn("FeedbackStore.insert")(function* (
    report: Omit<FeedbackReport, "sent">,
    runId: RunId | null,
  ) {
    const write = (mode: AgentFeedbackMode) =>
      sql.withTransaction(
        Effect.gen(function* () {
          if (!report.userRequested) {
            const limited = yield* overLimit(runId);
            if (limited !== undefined) return yield* new FeedbackLimitError({ scope: limited });
          }
          // Last before the insert: the mode can change while a card waits.
          yield* allowedBy(mode, report.userRequested, report.source);
          const send = report.userRequested || !(yield* alreadySent(report.subject, report.kind));
          yield* sql`INSERT INTO agent_feedback ${sql.insert({
            id: report.id,
            thread_id: report.threadId,
            run_id: runId,
            created_at: report.createdAt,
            kind: report.kind,
            subject: report.subject,
            expected: report.expected,
            actual: report.actual,
            workaround: report.workaround,
            user_requested: report.userRequested ? 1 : 0,
            trace: null,
            source: report.source,
            sent: 0,
          })}`;
          return send;
        }),
      );
    return yield* settings
      .withSettingsSnapshot(({ inkFeedback: { mode } }) => write(mode))
      .pipe(
        Effect.mapError((error) =>
          error._tag === "FeedbackLimitError" ||
          error._tag === "FeedbackOffError" ||
          error._tag === "FeedbackNotRequestedError"
            ? error
            : storageError(error),
        ),
      );
  });

  // A crash, timeout, or rejected report never counts as a receipt.
  const deliver = Effect.fn("FeedbackStore.deliver")(function* (
    report: Omit<FeedbackReport, "sent">,
  ) {
    const sent = yield* Effect.tryPromise({ try: () => send(report), catch: () => false }).pipe(
      Effect.orElseSucceed(() => false),
    );
    if (sent) {
      yield* sql`UPDATE agent_feedback SET sent = 1 WHERE id = ${report.id}`.pipe(
        Effect.mapError(storageError),
      );
    }
    return sent;
  });

  const store = Effect.fn("FeedbackStore.store")(function* ({
    preview,
    id,
    source,
    threadId,
    runId,
  }: UnpromptedReport) {
    const report = {
      ...preview,
      userRequested: false,
      source,
      id,
      threadId,
      createdAt: DateTime.formatIso(yield* DateTime.now),
    };
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const eligible = yield* insert(report, runId);
        return { ...report, sent: eligible && (yield* deliver(report)) };
      }),
    );
  });

  const showCard = Effect.fn("FeedbackStore.showCard")(function* (card: FeedbackCard) {
    yield* lock.withPermit(
      Effect.gen(function* () {
        const [shown] = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${card.threadId} AND run_id = ${card.runId}
            AND type = 'feedback_request'`.pipe(Effect.mapError(storageError));
        if ((shown?.count ?? 0) >= MAX_REPORTS_PER_TURN) {
          return yield* new FeedbackLimitError({ scope: "cards" });
        }
        yield* record(card, "pending");
      }),
    );
  });

  const answer = Effect.fn("FeedbackStore.answer")(function* (input: AgentFeedbackAnswerInput) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.thread_id": input.threadId,
      "agent_feedback.answer": input.answer,
    });
    const fail = (reason: AgentFeedbackRequestError["reason"]) =>
      Effect.fail(new AgentFeedbackRequestError({ reason }));
    const recordFailed = (cause: unknown) =>
      new AgentFeedbackRequestError({ reason: "record_failed", cause });
    const { turnItems } = yield* threads
      .getThreadRecords(input.threadId, ["turnItems"], {
        turnItemTypes: ["feedback_request"],
        messageRoles: [],
      })
      .pipe(
        Effect.mapError((cause) => new AgentFeedbackRequestError({ reason: "load_failed", cause })),
      );
    const item = turnItems.find((candidate) => candidate.id === input.turnItemId);
    // A fork lists the cards it inherited; only the thread that asked answers one.
    if (
      item?.type !== "feedback_request" ||
      item.threadId !== input.threadId ||
      item.runId === null ||
      item.nodeId === null ||
      !item.id.startsWith(INK_FEEDBACK_CARD_PREFIX)
    ) {
      return yield* fail("not_found");
    }
    if (item.feedbackStatus !== "pending") return yield* fail("already_answered");
    const card = {
      reportId: item.id.slice(INK_FEEDBACK_CARD_PREFIX.length),
      threadId: input.threadId,
      runId: item.runId,
      nodeId: item.nodeId,
    };
    const settle = (status: AgentFeedbackRequestStatus) =>
      record({ ...card, preview: { ...item.preview, trace: null } }, status);

    // One answer at a time, from the claim through settling the card, so no other answer can
    // settle it differently in between.
    yield* answering
      .withPermit(
        Effect.gen(function* () {
          const [waiting] = yield* sql<{ readonly waiting: number }>`
            SELECT 1 AS waiting FROM orchestration_v2_projection_turn_items
            WHERE turn_item_id = ${item.id} AND status = 'waiting'`;
          if (waiting === undefined) return yield* fail("already_answered");
          // Recover an interrupted settlement from the acknowledged delivery status.
          const [stored] = yield* sql<{ readonly sent: number }>`
            SELECT sent FROM agent_feedback WHERE id = ${card.reportId}`;
          if (stored !== undefined) return yield* settle(stored.sent === 1 ? "sent" : "cancelled");
          if (input.answer === "decline") return yield* settle("declined");

          const report = {
            ...item.preview,
            trace: null,
            userRequested: true,
            source: "mcp" as const,
            id: card.reportId,
            threadId: input.threadId,
            createdAt: DateTime.formatIso(yield* DateTime.now),
          };
          const off = yield* insert(report, card.runId).pipe(
            Effect.as(false),
            Effect.catchTags({ FeedbackOffError: () => Effect.succeed(true) }),
          );
          if (off) {
            yield* settle("cancelled");
            return yield* fail("feedback_off");
          }
          const sent = yield* deliver(report);
          yield* settle(sent ? "sent" : "cancelled");
        }),
      )
      .pipe(
        Effect.catchTags({
          // A failed record leaves the card open; the next answer settles it from the report.
          FeedbackStorageError: (error) => Effect.fail(recordFailed(error)),
          SqlError: (error) => Effect.fail(recordFailed(error)),
          // A requested report is never over a limit or refused by When I ask.
          FeedbackLimitError: Effect.die,
          FeedbackNotRequestedError: Effect.die,
        }),
      );
  });

  return FeedbackStore.of({ store, showCard, answer });
});

export const layerWithSender = (send: typeof sendInkFeedback) =>
  Layer.effect(FeedbackStore, make(send));
export const layer = layerWithSender(sendInkFeedback);
