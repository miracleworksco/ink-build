// oxlint-disable effecttsgo/node-builtin-import -- Private per-conversation SQLite files, never project paths.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { TextGenerationError } from "@t3tools/contracts/git";
import {
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import { IdAllocatorV2 } from "@t3tools/provider-core/server/IdAllocator";
import * as Adapter from "@t3tools/provider-core/server/ProviderAdapter";
import { ProviderHost } from "@t3tools/provider-core/server/ProviderHost";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import { buildServerProvider } from "@t3tools/provider-core/server/snapshotProbe";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { capabilities } from "./capabilities.ts";
import { nativeRef, turnEvents } from "./events.ts";
import type { Job, Outcome, Workspace } from "./job.ts";
import {
  isConversationUnavailable,
  driverKind as driver,
  PiDurableSettings,
  slug,
} from "./settings.ts";

const label = "Pi Durable";
const unsupported = (operation: string) =>
  Effect.fail(
    new TextGenerationError({ operation, detail: "This workspace only runs design requests." }),
  );
const textGeneration: ProviderTextGeneration = {
  generateThreadTitle: ({ message }) =>
    Effect.succeed({ title: message.trim().split("\n")[0]?.slice(0, 72) || "Design" }),
  generateBranchName: () => unsupported("generateBranchName"),
  generateCommitMessage: () => unsupported("generateCommitMessage"),
  generatePrContent: () => unsupported("generatePrContent"),
  generateReviewGuide: () => unsupported("generateReviewGuide"),
  generateTranscriptionPostProcessing: () => unsupported("generateTranscriptionPostProcessing"),
};

const problem = (detail: string) => new Adapter.ProviderAdapterProtocolError({ driver, detail });
const unavailable = () => Effect.fail(problem("This workspace does not support that operation"));
const owners = new Set<string>();

export function makePiDurableDriver(
  workspace: (cwd: string) => Workspace,
): ProviderDriver<PiDurableSettings, ProviderHost | IdAllocatorV2> {
  return {
    driverKind: driver,
    metadata: { displayName: label, hasDefaultInstance: false, supportsMultipleInstances: false },
    configSchema: PiDurableSettings,
    defaultConfig: () => ({ enabled: false, models: [] }),
    create: Effect.fn("PiDurable.create")(function* ({
      instanceId,
      displayName,
      accentColor,
      enabled,
      config,
    }) {
      const host = yield* ProviderHost;
      const { derive } = yield* IdAllocatorV2;
      const dir = NodePath.join(host.paths.stateDir, "pi-durable");
      const catalog = new Map(config.models.map((m) => [slug(m), m]));
      if (
        String(instanceId) !== String(driver) ||
        !catalog.size ||
        config.models.some((m) => m.context <= m.output)
      )
        return yield* new ProviderDriverError({
          driver,
          instanceId,
          detail: "Use the workspace's model configuration.",
        });
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: driver,
        instanceId,
      });
      const snapshot = Effect.succeed(
        withInstanceIdentity({
          instanceId,
          driverKind: driver,
          displayName,
          accentColor,
          continuationGroupKey: continuationIdentity.continuationKey,
        })(
          buildServerProvider({
            driver,
            enabled,
            checkedAt: DateTime.formatIso(yield* DateTime.now),
            presentation: {
              displayName: label,
              showInteractionModeToggle: false,
              supportedRuntimeModes: ["full-access"],
              supportsConversationRollback: false,
            },
            probe: {
              installed: true,
              version: "1.12.0",
              status: "ready",
              auth: { status: "authenticated", label: "Workspace" },
            },
            models: config.models.map((model) => ({
              slug: slug(model),
              name: model.name,
              isCustom: false,
              capabilities: null,
            })),
          }),
        ),
      );

      const orchestrationAdapter = Adapter.ProviderAdapter.of({
        instanceId,
        driver,
        getCapabilities: Effect.fn("PiDurable.getCapabilities")(() => Effect.succeed(capabilities)),
        planSelectionTransition: Effect.fn("PiDurable.planSelectionTransition")(() =>
          Effect.succeed(turnScopedSelectionTransition()),
        ),
        openSession: Effect.fn("PiDurable.openSession")(function* (input) {
          const { providerSessionId, runtimePolicy } = input;
          const { cwd } = runtimePolicy;
          if (
            !enabled ||
            !config.enabled ||
            !cwd ||
            runtimePolicy.interactionMode === "plan" ||
            runtimePolicy.runtimeMode !== "full-access" ||
            (runtimePolicy.maxRuntimeMode && runtimePolicy.maxRuntimeMode !== "full-access")
          )
            return yield* problem(
              "Pi Durable requires a private design workspace in full access mode",
            );
          const scope = yield* Effect.scope;
          const now = yield* DateTime.now;
          const session: OrchestrationV2ProviderSession = {
            id: providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: input.modelSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          };
          const events = yield* Queue.unbounded<Adapter.ProviderAdapterEvent>();
          const send = (event: Adapter.ProviderAdapterEvent) => {
            Queue.offerUnsafe(events, event);
          };
          let active: { id: string; job: Job; file: string } | undefined;
          yield* Effect.addFinalizer(() =>
            Effect.promise(async () => {
              // Session retirement or server shutdown is not a user Stop.
              if (active) {
                const { job, file } = active;
                active = undefined;
                try {
                  await job.close();
                } finally {
                  owners.delete(file);
                }
              }
            }),
          );
          const saved = (thread: OrchestrationV2ProviderThread) => {
            const id = thread.nativeThreadRef?.nativeId;
            if (
              thread.driver !== driver ||
              thread.nativeThreadRef?.driver !== driver ||
              thread.providerInstanceId !== instanceId ||
              thread.appThreadId !== input.threadId ||
              !id ||
              !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
            )
              return null;
            const path = NodePath.join(dir, id + ".sqlite");
            const stat = NodeFS.lstatSync(path, { throwIfNoEntry: false });
            return stat?.isFile() && stat.nlink === 1 ? path : null;
          };
          const resume = (thread: OrchestrationV2ProviderThread) =>
            Effect.suspend(() =>
              saved(thread)
                ? Effect.succeed({
                    ...thread,
                    providerSessionId,
                    status: "idle" as const,
                    updatedAt: DateTime.nowUnsafe(),
                  })
                : Effect.fail(
                    problem(
                      "The saved conversation is unavailable. Restore the workspace before resuming",
                    ),
                  ),
            );
          const startTurn = Effect.fn("PiDurable.startTurn")(function* (
            turn: Adapter.ProviderAdapterTurnInput,
          ) {
            const { message, modelSelection, providerThread } = turn;
            const refused = (detail: string) =>
              new Adapter.ProviderAdapterTurnStartError({
                driver,
                threadId: turn.threadId,
                runId: turn.runId,
                providerThreadId: providerThread.id,
                refusedBeforePrompt: true,
                cause: problem(detail),
              });
            const model = catalog.get(modelSelection.model);
            const file = saved(providerThread);
            if (
              !model ||
              !file ||
              turn.threadId !== input.threadId ||
              modelSelection.instanceId !== instanceId ||
              turn.runtimePolicy.cwd !== cwd ||
              turn.runtimePolicy.runtimeMode !== "full-access" ||
              turn.runtimePolicy.interactionMode === "plan"
            )
              return yield* refused(
                "Use the registered project, runtime mode and model for this request",
              );
            if (message.attachments.length)
              return yield* refused("Pi Durable currently accepts text and project files only");
            const project = yield* Effect.try({
              try: () => workspace(cwd),
              catch: () =>
                refused("Open a project in this private workspace before starting a design."),
            });
            if (active || owners.has(file))
              return yield* refused("Another turn is active in this conversation");
            const timeline = turnEvents(turn, session, derive, send);
            owners.add(file);
            const job = yield* (turn.onPromptOffer ?? Effect.void).pipe(
              Effect.andThen(
                Effect.tryPromise({
                  try: async () => {
                    const { openJob } = await import("./job.ts");
                    return openJob({
                      file,
                      thread: turn.threadId,
                      cwd,
                      model,
                      workspace: project,
                      runId: turn.runId,
                      messageId: message.messageId,
                      input: message.text,
                      resume: turn.resume === true,
                      requireHistory: turn.nativeThreadHasTurns === true,
                      restartOf:
                        turn.restartAncestors ??
                        (turn.restartContinuationOfRunId
                          ? [turn.restartContinuationOfRunId]
                          : undefined),
                      progress: timeline.progress,
                    });
                  },
                  catch: (error) =>
                    isConversationUnavailable(error)
                      ? refused(error.message)
                      : problem("Could not open the saved workspace request"),
                }),
              ),
              Effect.onError(() =>
                Effect.sync(() => {
                  owners.delete(file);
                }),
              ),
            );
            active = { id: timeline.providerTurnId, job, file };
            timeline.started();
            const run = Effect.promise(async () => {
              let outcome: Outcome;
              try {
                outcome = await job.wait();
              } catch {
                outcome = {
                  status: "failed",
                  message:
                    "The workspace could not finish this request. Review the project before resuming.",
                };
              }
              if (active?.job !== job) return;
              try {
                await job.close();
              } catch {
                outcome = {
                  status: "failed",
                  message:
                    "Could not close the saved conversation. Review the project before continuing.",
                };
              }
              if (active?.job !== job) return;
              active = undefined;
              owners.delete(file);
              timeline.finish(outcome);
            });
            yield* Effect.forkIn(Effect.interruptible(run), scope);
          });
          const runtime: Adapter.ProviderAdapterSessionRuntime = {
            instanceId,
            driver,
            providerSessionId,
            providerSession: session,
            canResumeAfterRestart: true,
            durableTurnAdmission: true,
            events: Stream.fromQueue(events),
            getModelContextWindow: (selection) => catalog.get(selection.model)?.context,
            ensureThread: Effect.fn("PiDurable.ensureThread")(function* (request) {
              const prior = request.existingProviderThread;
              if (prior?.nativeThreadRef && !request.forceNewNativeThread)
                return yield* resume(prior);
              const nativeThreadId = NodeCrypto.randomUUID();
              yield* Effect.try({
                try: () => {
                  NodeFS.mkdirSync(dir, { mode: 0o700, recursive: true });
                  NodeFS.writeFileSync(NodePath.join(dir, nativeThreadId + ".sqlite"), "", {
                    flag: "wx",
                    mode: 0o600,
                    flush: true,
                  });
                  // Persist the directory entries before Ink records this native ID.
                  for (const folder of [dir, host.paths.stateDir]) {
                    const fd = NodeFS.openSync(folder, NodeFS.constants.O_RDONLY);
                    try {
                      NodeFS.fsyncSync(fd);
                    } finally {
                      NodeFS.closeSync(fd);
                    }
                  }
                },
                catch: () => problem("Could not create a private conversation file"),
              });
              const createdAt = yield* DateTime.now;
              return {
                id: prior?.id ?? derive.providerThread({ driver, nativeThreadId }),
                driver,
                providerInstanceId: instanceId,
                providerSessionId,
                appThreadId: request.threadId,
                ownerNodeId: null,
                nativeThreadRef: nativeRef(nativeThreadId),
                nativeConversationHeadRef: null,
                status: "idle" as const,
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                pendingBackgroundTasks: [],
                createdAt,
                updatedAt: createdAt,
              };
            }),
            resumeThread: ({ providerThread }) => resume(providerThread),
            startTurn: (turn) => Effect.uninterruptible(startTurn(turn)),
            resumeTurn: (turn) => Effect.uninterruptible(startTurn(Adapter.resumeTurnInput(turn))),
            interruptTurn: ({ providerTurnId }) =>
              Effect.tryPromise({
                try: async () => {
                  if (active?.id === providerTurnId) await active.job.stop();
                },
                catch: () => problem("Could not stop the workspace request"),
              }),
            steerTurn: ({ providerThread }) =>
              Effect.fail(
                new Adapter.ProviderAdapterSteerRunUnsupportedError({
                  driver,
                  providerThreadId: providerThread.id,
                }),
              ),
            respondToRuntimeRequest: unavailable,
            readThreadSnapshot: unavailable,
            rollbackThread: unavailable,
            forkThread: unavailable,
          };
          return runtime;
        }),
      });
      return {
        driverKind: driver,
        instanceId,
        enabled,
        displayName,
        accentColor,
        continuationIdentity,
        orchestrationAdapter,
        textGeneration,
        snapshot: {
          getSnapshot: snapshot,
          refresh: snapshot,
          streamChanges: Stream.empty,
          resolveMaintenance: () =>
            Effect.succeed(
              makeManualOnlyProviderMaintenanceCapabilities({
                provider: driver,
                packageName: null,
              }),
            ),
          applyUsageLimits: () => Effect.void,
        },
      };
    }),
  };
}
