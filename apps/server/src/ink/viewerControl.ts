/**
 * Agent control of Ink Build's live viewer. A command goes down the project's Ink event stream
 * stamped with the revision the engine serves; the tab showing that thread's model applies it
 * through the viewer's own state and replies at `/api/ink/viewer-control-reply`.
 */
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type {
  InkViewerControlCommand,
  InkViewerControlEvent,
  InkViewerControlReply,
  InkViewerControlResult,
  InkViewerDeclineReason,
} from "@t3tools/contracts/inkViewerControl";

import type { InkProjectEngineHandle } from "./engine/types.ts";
import { isRecord } from "./inkUtil.ts";

/** Longer than a tab's wait for a loading scene (4 s) plus a camera's first frame. */
const VIEWER_CONTROL_TIMEOUT_MS = 10_000;
/**
 * How long a command waits for an in-flight build before refusing. An agent's view call usually
 * lands right after its own edit; a refusal costs it a whole model round trip, far slower than this.
 */
const BUILD_WAIT_MS = 20_000;
const BUILD_POLL_MS = 250;

export type ViewerControlOutcome =
  | { readonly ok: true; readonly result: InkViewerControlResult }
  | { readonly ok: false; readonly message: string };

interface Pending {
  /** Tabs the command reached; unknown (infinite) until the publish returns. */
  listeners: number;
  readonly declines: { readonly reason: InkViewerDeclineReason; readonly detail?: string }[];
  readonly finish: (outcome: ViewerControlOutcome) => void;
}

const pending = new Map<string, Pending>();

/** The most useful refusal when every tab refused: a real problem with the call before a hidden tab. */
const DECLINE_ORDER: readonly InkViewerDeclineReason[] = [
  "invalid",
  "stale_model",
  "not_shown",
  "other_chat",
];

const DECLINE_ADVICE: Record<InkViewerDeclineReason, string> = {
  invalid: "The viewer could not apply that.",
  stale_model:
    "The viewer is not showing the model revision the engine serves; it may still be loading. Try again in a moment.",
  not_shown:
    "No Ink Build window is showing this model right now (hidden tab, covered by another page, or the user is annotating). Ask the user to bring the 3D viewer to the front.",
  other_chat:
    "Ink Build is showing another chat. The viewer follows the chat in front; ask the user to open this one.",
};

function declined(entry: Pending): ViewerControlOutcome {
  const best = [...entry.declines].sort(
    (a, b) => DECLINE_ORDER.indexOf(a.reason) - DECLINE_ORDER.indexOf(b.reason),
  )[0];
  if (!best) return { ok: false, message: "The viewer did not answer in time. Try again." };
  return {
    ok: false,
    message: best.detail
      ? `${best.detail} ${best.reason === "invalid" ? "" : DECLINE_ADVICE[best.reason]}`.trim()
      : DECLINE_ADVICE[best.reason],
  };
}

/** Records a tab's answer. False when no command waits for it (late, or never asked). */
export function settleViewerControlReply(body: unknown): boolean {
  if (!isRecord(body) || typeof body.request_id !== "string") return false;
  const entry = pending.get(body.request_id);
  if (!entry) return false;
  const reply = body as unknown as InkViewerControlReply;
  if (reply.ok === true && isRecord(reply.result)) {
    entry.finish({ ok: true, result: reply.result });
    return true;
  }
  if (reply.ok === false && DECLINE_ORDER.includes(reply.reason)) {
    entry.declines.push({
      reason: reply.reason,
      ...(typeof reply.detail === "string" ? { detail: reply.detail.slice(0, 500) } : {}),
    });
    if (entry.declines.length >= entry.listeners) entry.finish(declined(entry));
    return true;
  }
  return false;
}

function isBuilding(state: Record<string, unknown> | null): boolean {
  return isRecord(state?.build) && state.build.state === "building";
}

/** Why the engine's current scene cannot take a view command, or null when it can. */
function sceneRefusal(state: Record<string, unknown> | null, waitedMs: number): string | null {
  if (!state) return "Ink Build's engine is not answering for this project.";
  const build = isRecord(state.build) ? state.build.state : undefined;
  if (build === "building")
    return `The model is still building after ${Math.round(waitedMs / 1000)} s, so the viewer has nothing current to change. Try again once the build finishes.`;
  if (build === "failed")
    return "The model's last build failed, so the viewer has no current scene. Fix the build first.";
  if (build === "empty" || typeof state.bundleRevision !== "number")
    return "No model is open in the viewer. Open one with viewer_open first.";
  return null;
}

/** Re-reads the engine's `/state` until the build settles or `budgetMs` runs out. */
async function settledState(
  engine: InkProjectEngineHandle,
  state: Record<string, unknown> | null,
  budgetMs: number,
): Promise<Record<string, unknown> | null> {
  const deadline = performance.now() + budgetMs;
  while (isBuilding(state)) {
    const left = deadline - performance.now();
    if (left <= 0) break;
    // oxlint-disable-next-line effecttsgo/global-timers -- A short pause between /state polls.
    await new Promise((resolve) => setTimeout(resolve, Math.min(BUILD_POLL_MS, left)));
    state = await Effect.runPromise(
      engine.probeEngineJson("/state", Math.max(BUILD_POLL_MS, Math.min(2_000, left))),
    );
  }
  return state;
}

/**
 * Sends one command to the tabs watching `engine` and waits for the one showing `origin`'s model.
 * A build in flight is waited out (up to `buildWaitMs`) rather than refused.
 * Never acts on a stale scene: tabs showing another revision refuse.
 */
export async function sendViewerControl(
  engine: InkProjectEngineHandle,
  origin: string | null,
  command: InkViewerControlCommand,
  /** The engine's `/state` now, or null when it does not answer. */
  initialState: Record<string, unknown> | null,
  timeoutMs = VIEWER_CONTROL_TIMEOUT_MS,
  buildWaitMs = BUILD_WAIT_MS,
): Promise<ViewerControlOutcome> {
  const state = await settledState(engine, initialState, buildWaitMs);
  const refusal = sceneRefusal(state, buildWaitMs);
  if (refusal) return { ok: false, message: refusal };
  const event: InkViewerControlEvent = {
    type: "viewer_control",
    request_id: SecureRandom.uuidV4Unsafe(),
    origin,
    bundle_revision: state!.bundleRevision as number,
    instance_id: typeof state!.instanceId === "string" ? state!.instanceId : null,
    command,
  };
  return new Promise<ViewerControlOutcome>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const entry: Pending = {
      listeners: Number.POSITIVE_INFINITY,
      declines: [],
      finish: (outcome) => {
        if (pending.get(event.request_id) !== entry) return;
        pending.delete(event.request_id);
        clearTimeout(timer);
        resolve(outcome);
      },
    };
    const finish = entry.finish;
    // Register before publishing: a same-machine tab can answer within the same tick.
    pending.set(event.request_id, entry);
    // oxlint-disable-next-line effecttsgo/global-timers -- One deadline per pending reply, cleared when it settles.
    timer = setTimeout(() => finish(declined(entry)), timeoutMs);
    const listeners = engine.publishEvent(event as unknown as Record<string, unknown>);
    if (listeners === 0) {
      finish({
        ok: false,
        message:
          "No Ink Build window has this project's 3D viewer open. Ask the user to open the project in Ink Build.",
      });
      return;
    }
    entry.listeners = listeners;
    if (entry.declines.length >= listeners) finish(declined(entry));
  });
}
