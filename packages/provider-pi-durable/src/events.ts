import type {
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderTurn,
} from "@t3tools/contracts/orchestrationV2";
import type { IdAllocatorV2Derive } from "@t3tools/provider-core/server/IdAllocator";
import type {
  ProviderAdapterEvent,
  ProviderAdapterTurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as DateTime from "effect/DateTime";
import type { Outcome, Progress } from "./job.ts";
import { driverKind as driver } from "./settings.ts";

export const nativeRef = (nativeId: string) => ({ driver, nativeId, strength: "strong" as const });

// Translate the small workspace event stream to ordinary Ink Build timeline
// items. Identities are scoped to an attempt, including on native recovery.
export function turnEvents(
  input: ProviderAdapterTurnInput,
  session: OrchestrationV2ProviderSession,
  derive: IdAllocatorV2Derive,
  send: (value: ProviderAdapterEvent) => void,
) {
  const { attemptId, threadId, runId, rootNodeId, runOrdinal, providerThread } = input;
  const providerThreadId = providerThread.id;
  const nativeTurnId = providerThreadId + ":" + attemptId;
  const providerTurnId = derive.providerTurn({ driver, nativeTurnId });
  const start = DateTime.nowUnsafe();
  const turn: OrchestrationV2ProviderTurn = {
    id: providerTurnId,
    providerThreadId,
    nodeId: rootNodeId,
    runAttemptId: attemptId,
    nativeTurnRef: { ...nativeRef(nativeTurnId), strength: "weak" },
    ...(providerThread.nativeThreadRef ? { nativeThreadRef: providerThread.nativeThreadRef } : {}),
    ordinal: input.providerTurnOrdinal,
    status: "running",
    startedAt: start,
    completedAt: null,
  };
  let ordinal = input.providerTurnOrdinal * 100;
  const items = new Map<string, { ordinal: number; startedAt: DateTime.Utc }>();
  let lastText = "";
  function update(status: OrchestrationV2ProviderTurn["status"]) {
    const updatedAt = DateTime.nowUnsafe();
    const running = status === "running";
    send({
      type: "provider_turn.updated",
      driver,
      threadId,
      providerTurn: { ...turn, status, completedAt: running ? null : updatedAt },
    });
    send({
      type: "provider_thread.updated",
      driver,
      providerThread: {
        ...providerThread,
        status: running ? "active" : "idle",
        updatedAt,
        firstRunOrdinal: providerThread.firstRunOrdinal ?? runOrdinal,
        lastRunOrdinal: runOrdinal,
      },
    });
    send({
      type: "provider_session.updated",
      driver,
      providerSession: {
        ...session,
        model: input.modelSelection.model,
        status: running ? "running" : "ready",
        updatedAt,
      },
    });
  }
  function progress(value: Progress, final = false) {
    if (value.type === "text") {
      if (!final && value.text === lastText) return;
      lastText = value.text;
    }
    const nativeItemId =
      nativeTurnId + ":" + (value.type === "tool" ? "tool:" + value.id : "reply");
    const key = { driver, nativeItemId };
    const updatedAt = DateTime.nowUnsafe();
    const slot = items.get(nativeItemId) ?? { ordinal: ++ordinal, startedAt: updatedAt };
    items.set(nativeItemId, slot);
    const done = final || (value.type === "tool" && value.result !== undefined);
    const completedAt = done ? updatedAt : null;
    const status =
      value.type === "tool" && value.failed ? "failed" : done ? "completed" : "running";
    const nodeId = derive.nodeFromProviderItem(key);
    const shared = {
      threadId,
      runId,
      providerThreadId,
      providerTurnId,
      status,
      nativeItemRef: nativeRef(nativeItemId),
      startedAt: slot.startedAt,
      completedAt,
    } as const;
    send({
      type: "node.updated",
      driver,
      node: {
        ...shared,
        id: nodeId,
        parentNodeId: rootNodeId,
        rootNodeId,
        countsForRun: false,
        kind: value.type === "tool" ? "tool_call" : "assistant_message",
        runtimeRequestId: null,
        checkpointScopeId: null,
      },
    });
    const base = {
      ...shared,
      id: derive.turnItemFromProviderItem(key),
      nodeId,
      parentItemId: null,
      ordinal: slot.ordinal,
      updatedAt,
    };
    if (value.type === "tool") {
      send({
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...base,
          type: "dynamic_tool",
          title: value.name,
          toolName: value.name,
          input: value.args,
          output: value.result,
        },
      });
    } else {
      const messageId = derive.messageFromProviderItem(key);
      send({
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...base,
          type: "assistant_message",
          title: null,
          messageId,
          text: value.text,
          streaming: !done,
        },
      });
      send({
        type: "message.updated",
        driver,
        message: {
          id: messageId,
          threadId,
          runId,
          nodeId,
          role: "assistant",
          text: value.text,
          attachments: [],
          streaming: !done,
          createdBy: "agent",
          creationSource: "provider",
          createdAt: slot.startedAt,
          updatedAt,
        },
      });
    }
  }
  return {
    providerTurnId,
    started: () => update("running"),
    progress,
    finish(outcome: Outcome) {
      if (outcome.status === "completed") progress({ type: "text", text: outcome.text }, true);
      else if (lastText) progress({ type: "text", text: lastText }, true);
      update(outcome.status);
      const terminal = {
        type: "turn.terminal",
        driver,
        providerThreadId,
        providerTurnId,
        runOrdinal,
        threadDisposition: "reusable",
      } as const;
      if (outcome.status === "failed") {
        send({
          ...terminal,
          status: "failed",
          failureItemOrdinal: ++ordinal,
          failure: makeProviderFailure({ message: outcome.message, retryable: false }),
        });
      } else {
        send({
          ...terminal,
          status: outcome.status,
          failure: null,
          ...(outcome.status === "interrupted" ? { reason: outcome.reason } : {}),
        });
      }
    },
  };
}
