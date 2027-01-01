import * as NodeOS from "node:os";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Settings from "../serverSettings.ts";
import {
  FEEDBACK_AWAITING_APPROVAL_NOTE,
  type FeedbackAwaitingApproval,
  type FeedbackInput,
  type FeedbackLimitError,
  type FeedbackNotRequestedError,
  type FeedbackOffError,
  type FeedbackReport,
  type FeedbackSource,
  FeedbackStorageError,
} from "./FeedbackReport.ts";
import * as Store from "./FeedbackStore.ts";
import { scrubFeedback } from "@t3tools/shared/telemetryScrub";

/** A requested report needs a thread with an active turn to show the user its card. */
export class FeedbackApprovalError extends Schema.TaggedError<FeedbackApprovalError>()(
  "FeedbackApprovalError",
  {},
) {
  override get message() {
    return "A report the user asks for is shown to them for approval in their thread, and this call has no active thread turn, so nothing was sent.";
  }
}

export interface FeedbackCaller {
  readonly source: FeedbackSource;
  readonly threadId?: ThreadId;
}

export class FeedbackService extends Context.Service<
  FeedbackService,
  {
    /**
     * Sends an unprompted report at once. A requested one is shown to the user in a card and
     * returns at once; it is stored and sent only if they choose Send.
     */
    readonly submit: (
      input: FeedbackInput,
      caller: FeedbackCaller,
    ) => Effect.Effect<
      FeedbackReport | FeedbackAwaitingApproval,
      | FeedbackOffError
      | FeedbackNotRequestedError
      | FeedbackApprovalError
      | FeedbackLimitError
      | FeedbackStorageError
    >;
  }
>()("t3/feedback/FeedbackService") {}

const storageError = (cause: unknown) => new FeedbackStorageError({ cause });

const make = Effect.gen(function* () {
  const threads = yield* Threads.ThreadManagementService;
  const projects = yield* Projects.ProjectService;
  const settings = yield* Settings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const store = yield* Store.FeedbackStore;

  const submit = Effect.fn("FeedbackService.submit")(function* (
    input: FeedbackInput,
    caller: FeedbackCaller,
  ) {
    const { inkFeedback } = yield* settings.getSettings.pipe(Effect.mapError(storageError));
    // Early, so a refused report shows no card; storing applies the rule again under the lock.
    yield* Store.allowedBy(inkFeedback.mode, input.userRequested, caller.source);
    if (input.userRequested && caller.threadId === undefined) {
      return yield* new FeedbackApprovalError({});
    }

    const thread =
      caller.threadId === undefined
        ? undefined
        : ((yield* threads.getThreadShell(caller.threadId).pipe(Effect.mapError(storageError))) ??
          undefined);
    const id = yield* random.uuidV7();
    const runId = thread?.activeRunId ?? null;
    const { kind, subject } = input;
    if (!input.userRequested) {
      return yield* store.store({
        id,
        preview: { kind, subject, expected: "", actual: "", workaround: "", trace: null },
        source: caller.source,
        threadId: caller.threadId ?? null,
        runId,
      });
    }
    const project =
      thread === undefined
        ? undefined
        : Option.getOrUndefined(
            yield* projects.getById(thread.projectId).pipe(Effect.mapError(storageError)),
          );
    const repository = project?.repositoryIdentity ?? undefined;
    const sensitive = [
      caller.threadId ?? "",
      thread?.projectId ?? "",
      NodeOS.homedir(),
      NodeOS.userInfo().username,
      NodeOS.hostname(),
      thread?.worktreePath ?? "",
      thread?.branch ?? "",
      project?.workspaceRoot ?? "",
      project?.title ?? "",
      repository?.locator.remoteUrl ?? "",
      repository?.origin?.remoteUrl ?? "",
      repository?.webUrl ?? "",
      repository?.canonicalKey ?? "",
      repository?.owner !== undefined && repository.name !== undefined
        ? `${repository.owner}/${repository.name}`
        : "",
    ];
    const fields = {
      kind: input.kind,
      subject,
      expected: scrubFeedback(input.expected, sensitive),
      actual: scrubFeedback(input.actual, sensitive),
      workaround: scrubFeedback(input.workaround, sensitive),
    };
    const threadId = caller.threadId!;
    const run =
      runId === null
        ? undefined
        : (yield* threads
            .getThreadRecords(threadId, ["runs"], { runIds: [runId] })
            .pipe(Effect.mapError(storageError))).runs.find((candidate) => candidate.id === runId);
    if (run === undefined || run.rootNodeId === null) return yield* new FeedbackApprovalError({});
    yield* store.showCard({
      reportId: id,
      threadId,
      runId: run.id,
      nodeId: run.rootNodeId,
      preview: { ...fields, trace: null },
    });
    return { status: "awaiting_approval", note: FEEDBACK_AWAITING_APPROVAL_NOTE } as const;
  });

  return FeedbackService.of({ submit });
});

export const layer = Layer.effect(FeedbackService, make);
