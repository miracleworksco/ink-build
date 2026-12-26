import { useEffect } from "react";

import { inkApiTarget, inkJsonRequest, type InkApiTarget, type InkJsonAnswer } from "../inkApi";
import {
  engineParamValues,
  paramsRequestBody,
  paramSweeps,
  paramValueOf,
  sameParamValues,
} from "./inkParams.logic";
import type { InkEngineStateSummary, InkStageRefs } from "./types";
import { useInkViewerStore } from "./viewerStore";
import { driveViewportTime } from "./viewportTime";

/** How long a rebuilt parameter's value holds before the engine builds it. */
const PARAM_REBUILD_DEBOUNCE_MS = 120;

interface ParamsControllerInput {
  readonly refs: Pick<InkStageRefs, "viewportRef" | "loadedBundleKeyRef">;
  readonly target: InkApiTarget | null;
}

/**
 * The sweep one grab asked the engine for, and how it stands: `asked` until the engine answers,
 * `armed` once it draws (or `pending` while it still parses), `refused` when it will not sweep
 * it, `lost` when the engine dropped it (a save, another tab's values) while still held.
 */
interface Arm {
  readonly name: string;
  readonly lo: number;
  readonly hi: number;
  status: "asked" | "armed" | "pending" | "refused" | "lost";
  /** The engine's revision when it answered: only a later report can say the sweep is gone. */
  answered: { readonly instanceId: string; readonly revision: number } | null;
}

/** A tab's own id: random, and available where `crypto.randomUUID` is not (plain http). */
function newTabId(): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** The engine, document and target a write is made against, as the state on screen names them. */
function documentOf(state: InkEngineStateSummary | null) {
  if (!state?.instanceId) return {};
  return {
    expect: {
      instanceId: state.instanceId,
      ...(state.fileAbs ? { file: state.fileAbs } : {}),
      target: state.target ?? null,
    },
  };
}

/** One engine document: answers and reports about another are not this one's. */
function documentKey(state: Pick<InkEngineStateSummary, "instanceId" | "fileAbs" | "target">) {
  return [state.instanceId, state.fileAbs, state.target ?? null].join("\0");
}

function asState(body: Record<string, unknown> | null): InkEngineStateSummary | null {
  return body && typeof body.instanceId === "string" && typeof body.revision === "number"
    ? (body as InkEngineStateSummary)
    : null;
}

/** Whether `state` shows the sweep `arm` asked this tab for. */
function holdsSweep(state: InkEngineStateSummary | null, arm: Arm, tab: string): boolean {
  const sweep = state?.sweep;
  return (
    sweep != null &&
    sweep.name === arm.name &&
    sweep.lo === arm.lo &&
    sweep.hi === arm.hi &&
    (sweep.owner == null || sweep.owner === tab)
  );
}

/**
 * Previews geometry parameters on the engine: a held `sweep` slider moves its armed timeline, a
 * `rebuild` one sends values once they hold. Each write carries its tab's order and the model it
 * was made against, so a late one is refused. Idle, the engine's newest report wins.
 */
export function useInkParamsController({ refs, target }: ParamsControllerInput): void {
  const environmentId = target?.environmentId ?? null;
  const projectId = target?.projectId ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends previewed parameter values to the engine and moves the imperative viewport's clock along a swept parameter
  useEffect(() => {
    const apiTarget = inkApiTarget(environmentId, projectId);
    const store = useInkViewerStore.getState;
    const tab = newTabId();
    let seq = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight: AbortController | null = null;
    /** Writes this tab has out; the engine's report waits until they answer. */
    let pending = 0;
    /** The newest state an answer or report carried, for this engine's document. */
    let newest: InkEngineStateSummary | null = null;
    /** Whether a write since the last success failed to reach the engine. */
    let failed = false;
    let arm: Arm | null = null;
    /** Whether the engine heard a value since the slider was grabbed. */
    let sentSinceGrab = false;

    const writer = () => {
      seq += 1;
      return { writer: { tab, seq } };
    };
    /** Keeps the newer of `state` and what was kept, per engine document. */
    const offer = (state: InkEngineStateSummary | null) => {
      if (!state) return;
      const current = store().engineState;
      // Answers and reports about another engine or document are not this one's.
      if (current && documentKey(current) !== documentKey(state)) return;
      if (
        !newest ||
        documentKey(newest) !== documentKey(state) ||
        (state.revision ?? 0) >= (newest.revision ?? 0)
      )
        newest = state;
    };

    /** Once nothing is on its way, the newest state wins: values refused, another tab's, a restart. */
    const reconcile = () => {
      const { paramDrag, engineState } = store();
      if (paramDrag || pending > 0 || timer !== null) return;
      offer(engineState);
      const state = newest;
      if (!state || !engineState || documentKey(state) !== documentKey(engineState)) return;
      store().adoptEngineParams(engineParamValues(state), state.droppedParams ?? []);
      store().noteParamsWrite(failed);
    };

    const track = (request: Promise<InkJsonAnswer>) => {
      pending += 1;
      void request
        .then(
          ({ ok, status, body }) => {
            offer(asState(body));
            // A late write (409 `stale`) was the engine keeping a later one: nothing failed.
            if (ok || status === 409 || status === 202) failed = false;
            else failed = true;
          },
          (error: unknown) => {
            if (!(error instanceof DOMException && error.name === "AbortError")) failed = true;
          },
        )
        .finally(() => {
          pending -= 1;
          if (pending === 0) reconcile();
        });
    };
    const clearTimer = () => {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
    };

    const sendValues = (settle: boolean) => {
      clearTimer();
      sentSinceGrab = true;
      inFlight?.abort();
      const controller = new AbortController();
      inFlight = controller;
      const { params, paramValues, engineState } = store();
      track(
        inkJsonRequest(
          "/api/ink/params",
          {
            ...paramsRequestBody(params, paramValues, settle),
            ...writer(),
            ...documentOf(engineState),
          },
          apiTarget,
          { signal: controller.signal },
        ).finally(() => {
          if (inFlight === controller) inFlight = null;
        }),
      );
    };
    // Mid-drag values build loosely once they hold; a key step stands as it is.
    const schedule = (settle: boolean) => {
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        sendValues(settle);
      }, PARAM_REBUILD_DEBOUNCE_MS);
    };
    const disarm = () => {
      clearTimer();
      track(
        inkJsonRequest(
          "/api/ink/params/sweep",
          { ...writer(), ...documentOf(store().engineState) },
          apiTarget,
          { method: "DELETE" },
        ),
      );
    };

    /** The held slider's moves since the grab build like any rebuild: its sweep is gone. */
    const rebuildHeld = (asked: Arm) => {
      const { paramDrag, paramValues } = store();
      if (
        arm === asked &&
        paramDrag?.name === asked.name &&
        !sameParamValues(paramValues, paramDrag.from)
      )
        schedule(false);
    };

    const armSweep = (name: string) => {
      const { params, paramValues, paramsRebuildOnly, motion, engineState } = store();
      const param = params.find((candidate) => candidate.name === name);
      if (!param || !paramSweeps(param, engineState?.liveParams) || paramsRebuildOnly[name])
        return false;
      const [lo, hi] = param.limits;
      const asked: Arm = { name, lo, hi, status: "asked", answered: null };
      arm = asked;
      const { values, units } = paramsRequestBody(params, paramValues, false);
      // Every value rides with the grab, and the routine's time where the grab paused it: a key
      // step or a pause still on its way can then neither end the sweep nor move its clock.
      const request = inkJsonRequest(
        "/api/ink/params/sweep",
        {
          name,
          lo,
          hi,
          value: paramValueOf(param, paramValues),
          values,
          ...(units ? { units } : {}),
          ...(motion.span ? { heldT: motion.time } : {}),
          ...writer(),
          ...documentOf(engineState),
        },
        apiTarget,
      );
      track(request);
      void request.then(
        ({ status, body }) => {
          if (arm !== asked) return;
          const answer = asState(body);
          if (answer?.instanceId && typeof answer.revision === "number")
            asked.answered = { instanceId: answer.instanceId, revision: answer.revision };
          // An engine from before `arm` answered 200 only once its sweep drew.
          if (
            status === 200 &&
            (body?.arm === undefined || (body.arm === "accepted" && holdsSweep(answer, asked, tab)))
          ) {
            asked.status = "armed";
            return;
          }
          // Still parsing: the state stream says whether it draws or is refused.
          if (status === 202 && body?.arm === "pending") {
            asked.status = "pending";
            return;
          }
          asked.status = "refused";
          // The kernel will not sweep it (read at load, by a solve): it rebuilds from now on.
          if (status === 409 && body?.fallback === "rebuild") store().markParamRebuildOnly(name);
          rebuildHeld(asked);
        },
        () => {
          if (arm !== asked) return;
          asked.status = "refused";
          rebuildHeld(asked);
        },
      );
      return true;
    };

    /** True while the held slider's moves belong to its sweep: asked for, pending or armed. */
    const sweepingNow = () => {
      const held = store().paramDrag;
      return (
        held !== null &&
        arm?.name === held.name &&
        (arm.status === "asked" || arm.status === "pending" || arm.status === "armed")
      );
    };

    /** Forgets every write and gesture of a scene no longer on screen. */
    const leaveScene = () => {
      clearTimer();
      inFlight?.abort();
      inFlight = null;
      arm = null;
      sentSinceGrab = false;
      newest = null;
      failed = false;
    };

    const unsubscribe = useInkViewerStore.subscribe((next, prev) => {
      if (next.jointsSceneKey !== prev.jointsSceneKey) leaveScene();
      if (next.paramDrag && next.paramDrag.gesture !== prev.paramDrag?.gesture) {
        arm = null;
        sentSinceGrab = false;
        // A key step still waiting rides with the grab's arm; a rebuild-only slider sends it.
        if (armSweep(next.paramDrag.name)) clearTimer();
      }
      if (next.paramValues !== prev.paramValues) {
        // A scene drawn along a swept parameter follows its slider every frame.
        const viewport = refs.viewportRef.current;
        if (viewport) driveViewportTime(viewport, refs.loadedBundleKeyRef.current);
      }
      // Only the user's own moves are sent: a new scene's values and the engine's are not.
      if (
        next.paramsMoveSeq !== prev.paramsMoveSeq &&
        next.paramsCommitSeq === prev.paramsCommitSeq &&
        !sweepingNow()
      )
        schedule(next.paramDrag === null);
      if (next.paramsCommitSeq !== prev.paramsCommitSeq) {
        const released = prev.paramDrag;
        const asked = arm;
        arm = null;
        if (released && !sentSinceGrab && sameParamValues(next.paramValues, released.from)) {
          // Let go where it was grabbed: the timeline goes back, nothing rebuilds.
          clearTimer();
          if (asked && asked.status !== "refused" && asked.status !== "lost") disarm();
          if (pending === 0) reconcile();
          return;
        }
        sendValues(true);
      }
      if (!next.paramDrag && prev.paramDrag && next.paramsCommitSeq === prev.paramsCommitSeq) {
        // The drag ended without a release (its parameter left the scene): nothing stands.
        arm = null;
        if (pending === 0) reconcile();
      }
    });

    const unsubscribeEngine = useInkViewerStore.subscribe((next, prev) => {
      const state = next.engineState;
      if (state === prev.engineState && next.params === prev.params) return;
      if (state && prev.engineState && state.instanceId !== prev.engineState.instanceId) {
        // A restarted engine counts its revisions afresh: nothing of the last one's applies.
        newest = null;
      }
      offer(state);
      const asked = arm;
      // Held while the engine drops the sweep (a save, another tab's values, a late refusal):
      // its moves rebuild from now on, from the latest value.
      const since = asked?.answered;
      if (
        asked &&
        state &&
        (asked.status === "armed" || asked.status === "pending") &&
        pending === 0 &&
        since &&
        (state.instanceId !== since.instanceId || (state.revision ?? 0) > since.revision) &&
        !holdsSweep(state, asked, tab)
      ) {
        asked.status = "lost";
        rebuildHeld(asked);
      } else if (
        asked?.status === "pending" &&
        holdsSweep(state, asked, tab) &&
        state?.shownSweep
      ) {
        asked.status = "armed";
      }
      reconcile();
    });

    return () => {
      unsubscribe();
      unsubscribeEngine();
      clearTimer();
      inFlight?.abort();
      // Leaving mid-sweep hands the engine its timeline back, if this tab's sweep still holds it.
      if (arm && arm.status !== "refused" && arm.status !== "lost") {
        void inkJsonRequest(
          "/api/ink/params/sweep",
          { ...writer(), ...documentOf(store().engineState) },
          apiTarget,
          { method: "DELETE" },
        ).catch(() => undefined);
      }
    };
  }, [environmentId, projectId, refs]);
}
