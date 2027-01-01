// oxlint-disable effecttsgo/node-builtin-import -- Generate a unique receipt inside Pi’s async request hook.
import * as NodeCrypto from "node:crypto";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  createRegistry,
  defineDoc,
  defineExtension,
  defineTool,
  GenerationTask,
  Harness,
  hook,
  type LiveState,
  type SubmissionId,
} from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";

import { workspaceModels } from "./models.ts";
import { ConversationUnavailable, slug, type WorkspaceModel } from "./settings.ts";

export interface WorkspaceTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: object;
  // Only offer operations that can safely run again with the same intent.
  readonly execute: (
    args: unknown,
    invocation: {
      readonly signal: AbortSignal | undefined;
      readonly remember: (name: string, value: string) => Promise<string>;
    },
  ) => Promise<unknown>;
}

export interface Workspace {
  readonly instructions: string;
  readonly tools: readonly WorkspaceTool[];
}

export type Progress =
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; args: unknown; result?: string; failed?: boolean };

interface Request {
  readonly file: string;
  readonly thread: string;
  readonly cwd: string;
  readonly model: WorkspaceModel;
  readonly workspace: Workspace;
  readonly runId: string;
  readonly messageId: string;
  readonly input: string;
  readonly resume: boolean;
  readonly restartOf: readonly string[] | undefined;
  readonly requireHistory?: boolean;
  readonly progress: (update: Progress) => void;
}

// Commit Ink's ownership and Pi's admission together. A server restart creates
// a new Ink run, but must only reattach to the submission its predecessor owned.
const Owner = defineDoc<{
  thread: string;
  cwd: string;
  run: string;
  model: string;
  message: string;
  submission: SubmissionId | null;
}>({
  kind: "ink.owner",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ thread: "", cwd: "", run: "", model: "", message: "", submission: null }),
  checkpointWhen: () => true,
});

function registryFor({ workspace, progress, runId }: Request, authorized: WeakSet<object>) {
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "workspace",
      hooks: [
        hook(GenerationTask, {
          async beforeProviderRequest({ payload }, api, ctx) {
            // Pi marks a crashed request interrupted, but a graceful close
            // leaves it pending. Commit a send receipt *before* any I/O. Each
            // tool round or explicit Continue gets a new generation task.
            const owner = await api.snapshot(Owner, api.conversationId, ctx);
            const receipt = NodeCrypto.randomUUID();
            if (
              payload &&
              typeof payload === "object" &&
              owner?.run === runId &&
              (await api.memo("ink.sent", receipt, ctx)) === receipt
            )
              authorized.add(payload);
            return undefined;
          },
        }),
      ],
      tools: workspace.tools.map(({ name, description, parameters, execute }) =>
        defineTool({
          name,
          description,
          parameters,
          replay: "safe",
          // Never give the model a revision together with silently shortened
          // source. Check the encoded result before Pi truncates it.
          outputLimits: { maxBytes: 512 * 1024 },
          async execute(args, api, ctx) {
            // Aborting a previous submission wakes Pi's scheduler. It must
            // never run an abandoned write or show it under the new prompt.
            const owner = await api.snapshot(Owner, api.conversationId, ctx);
            ctx.abortSignal?.throwIfAborted();
            if (owner?.run !== runId) throw new Error("This tool belongs to an earlier request.");
            const event = { type: "tool" as const, id: api.callId, name, args };
            progress(event);
            let text: string;
            let isError = false;
            try {
              text = JSON.stringify(
                await execute(args, {
                  signal: ctx.abortSignal,
                  remember: (key, value) => api.memo(key, value, ctx),
                }),
              );
              if (Buffer.byteLength(text) > 512 * 1024)
                throw new Error("The workspace result is too large to read in full.");
            } catch (error) {
              if (ctx.abortSignal?.aborted) throw error;
              isError = true;
              text =
                error instanceof Error
                  ? error.message.slice(0, 3000)
                  : "The workspace tool failed.";
            }
            ctx.abortSignal?.throwIfAborted();
            progress({ ...event, result: text, failed: isError });
            return { output: [{ type: "text", text }], isError };
          },
        }),
      ),
    }),
  );
  return registry;
}

export type Outcome =
  | { status: "completed"; text: string }
  | { status: "interrupted"; reason: string }
  | { status: "failed"; message: string };

export const interruptedMessage =
  "The model connection ended before the answer was saved. The request may have been billed. Check your work and usage, then choose Resume to continue.";

// Opening and reading a harness is passive. Admission and wait enable
// scheduling. Both the SDK and the harness must have retries disabled.
export async function openJob(request: Request) {
  const { models, reasoning, authorized } = workspaceModels(request.model);
  // The library defaults to NORMAL. Persist the WAL before sending a
  // billable request, including across a loss of power on the host.
  const db = await openNodeSqliteDatabase(request.file);
  try {
    await db.exec("PRAGMA synchronous = FULL");
  } catch (cause) {
    await db.close();
    throw cause;
  }
  const harness = await Harness.open(
    await SqliteStorage.open(db),
    {
      models,
      registry: registryFor(request, authorized),
      settings: {
        stream: { transport: "sse", maxRetries: 0, timeoutMs: 300_000 },
        retry: { enabled: false, maxRetries: 0 },
        compaction: { enabled: false },
        toolExecution: "sequential",
      },
    },
    context,
  );
  let stopping: Promise<unknown> | undefined;
  let closing: Promise<void> | undefined;
  // Abort settles the answer before it finishes draining the tool queue.
  // Closing during that drain would reject the user's Stop with SessionClosed.
  const close = () =>
    (closing ??= (async () => {
      if (stopping) await stopping.catch(() => undefined);
      await harness.close(context);
    })());
  try {
    const root = await harness.root(context);
    const owner = await harness.snapshot(Owner, root.id, context);
    if (owner?.submission && (owner.thread !== request.thread || owner.cwd !== request.cwd))
      throw new ConversationUnavailable({
        message: "This conversation belongs to another workspace.",
      });
    if ((request.requireHistory || request.resume) && !owner?.submission)
      throw new ConversationUnavailable({
        message: "The saved conversation is incomplete. Restore the workspace first.",
      });
    const restart = request.restartOf !== undefined;
    const repeated = owner?.message === request.messageId;
    if (
      restart &&
      (!owner?.submission ||
        (!request.restartOf.includes(owner.run) && owner.run !== request.runId))
    )
      throw new ConversationUnavailable({
        message: "No matching saved request. Check the project before continuing.",
      });
    const previous = owner?.submission && (await harness.submission(owner.submission, context));
    if (owner?.submission && !previous)
      throw new ConversationUnavailable({ message: "The saved request is unavailable." });
    const state = previous && (await previous.status(context));
    const pending = state?.status === "placed" || state?.status === "queued";
    const reattach = restart || repeated || (request.resume && pending);
    if (reattach && owner?.model !== slug(request.model))
      throw new ConversationUnavailable({
        message: "Restore the original workspace model before continuing.",
      });
    if (!reattach) {
      // A stopped server may leave a live task when the user disabled automatic
      // continuation. A new message must never start that old task behind it.
      if (pending) await root.abort(context);
      await root.configure(
        {
          instructions: request.workspace.instructions,
          maxTurns: 32,
          model: { provider: request.model.provider, modelId: request.model.id },
          thinkingLevel: reasoning ? "medium" : "off",
        },
        context,
      );
    }
    const submissionId = await root.commit(async (tx) => {
      const current = await tx.doc(Owner, root.id);
      if (reattach && current.submission) {
        current.run = request.runId;
        if (!restart) current.message = request.messageId;
        return current.submission;
      }
      const requestId = request.messageId;
      const id = await root.admit(
        tx,
        // Pi treats even a truncated or blank assistant message as answered.
        // Only unanswered submissions can use a native continue.
        request.resume && state?.status !== "done"
          ? { type: "continue", requestId }
          : {
              type: "input",
              content: request.resume ? "Continue the unfinished answer." : request.input,
              whenBusy: "reject",
              requestId,
            },
      );
      Object.assign(current, {
        thread: request.thread,
        cwd: request.cwd,
        run: request.runId,
        model: slug(request.model),
        submission: id,
        message: request.messageId,
      });
      return id;
    }, context);
    const submission = await harness.submission(submissionId, context);
    if (!submission) throw new Error("Could not find the saved request.");
    return {
      close,
      async stop() {
        if (!closing) await (stopping ??= root.abort(context));
      },
      async wait(): Promise<Outcome> {
        const watch = await root.watch(context, { min: 1, max: 2 });
        watch.start(async (call) => {
          if (call.kind !== "value") return;
          const live = call.value.docs["pi.live"] as LiveState | undefined;
          const partial = live?.generation?.message?.content;
          if (!partial || partial.some((c) => c.type === "toolCall")) return;
          const text = partial.map((c) => (c.type === "text" ? c.text : "")).join("");
          if (text) request.progress({ type: "text", text });
        });
        try {
          const result = await submission.wait(context);
          if (result.status === "unanswered") {
            if (result.reason === "aborted") return { status: "interrupted", reason: "Stopped." };
            if (result.reason === "turn_limit")
              return {
                status: "interrupted",
                reason:
                  "The agent reached its tool limit. Review the work and choose Resume to keep going.",
              };
            if (
              request.model.provider !== "ink-private" &&
              result.reason === "model_error" &&
              typeof result.detail === "string"
            ) {
              if (result.detail.includes("Workspace model budget exhausted"))
                return {
                  status: "interrupted",
                  reason:
                    "The workspace model budget is exhausted. Check with the operator before resuming.",
                };
              if (result.detail.includes("No generation was started"))
                return {
                  status: "interrupted",
                  reason:
                    "The workspace could not count the input. No generation started. Check the model connection before resuming.",
                };
            }
            if (
              result.reason === "model_error" &&
              typeof result.detail === "string" &&
              /context (?:length|window|limit)|too many (?:input )?tokens|prompt is too long|context_length_exceeded/i.test(
                result.detail,
              )
            )
              return {
                status: "failed",
                message: "This conversation is full. Start a new chat in this project to continue.",
              };
            if (result.reason === "interrupted" || result.reason === "model_error")
              return { status: "interrupted", reason: interruptedMessage };
            return { status: "failed", message: "Pi Durable stopped (" + result.reason + ")." };
          }
          if (result.type === "write") throw new Error("A request was expected.");
          const entry = await root.commit((tx) => tx.entry(AssistantEntry, result.answer), context);
          const message = entry?.model?.[0];
          if (message?.role !== "assistant") throw new Error("Could not read the saved reply.");
          const text = message.content.map((c) => (c.type === "text" ? c.text : "")).join("");
          if (!text.trim() || message.stopReason !== "stop")
            return {
              status: "interrupted",
              reason:
                "The model stopped before finishing its answer. Review the work before resuming.",
            };
          return { status: "completed", text };
        } finally {
          await watch.stop();
        }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export type Job = Awaited<ReturnType<typeof openJob>>;
