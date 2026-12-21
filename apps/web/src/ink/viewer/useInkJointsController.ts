import { useEffect, useRef } from "react";

import { inkApiTarget, inkJsonRequest, type InkApiTarget } from "../inkApi";
import { isInkBuildReady } from "../inkEvidence.logic";
import { computeJointPartOverrides, parseJointsResponse } from "./inkJoints.logic";
import { parseParamsResponse } from "./inkParams.logic";
import { syncPartOverrides } from "./overlayController";
import { NO_JOINTS, type InkEngineStateSummary, type InkStageRefs } from "./types";
import { useInkViewerStore } from "./viewerStore";

/**
 * What the joints answer depends on: the built model's sources, or for an engine without a
 * fingerprint its bundle revision. Null while a model builds or failed, and "" with no engine
 * state at all (the joints still load once per scene).
 */
function builtSources(
  state: InkEngineStateSummary | null,
  engineBundleRevision: number | null,
): string | null {
  if (!state) return "";
  if (!isInkBuildReady(state)) return null;
  return state.sourceFingerprint
    ? `src:${state.sourceFingerprint}`
    : `rev:${engineBundleRevision ?? state.bundleRevision ?? ""}`;
}

/** A background tab stops frames; a drive resumes where it was instead of leaping ahead. */
const MAX_SPIN_FRAME_SECONDS = 0.1;

interface JointsControllerInput {
  readonly refs: InkStageRefs;
  readonly target: InkApiTarget | null;
  readonly sceneKey: string | null;
  /** Names the sources only for an engine that reports no `sourceFingerprint`. */
  readonly engineBundleRevision: number | null;
  /** Bumps on every scene load, which drops the viewport's overrides. */
  readonly sceneRevision: number;
}

/**
 * Per-joint controls: fetches the open model's joints, steps spinning drives each frame, and
 * mirrors the posed parts into the viewport alongside the flow overlays' ghosting.
 */
export function useInkJointsController({
  refs,
  target,
  sceneKey,
  engineBundleRevision,
  sceneRevision,
}: JointsControllerInput): void {
  const { jointOverridesRef } = refs;
  const environmentId = target?.environmentId ?? null;
  const projectId = target?.projectId ?? null;
  const anySpinning = useInkViewerStore((state) => Object.values(state.jointSpins).some(Boolean));

  // Null while the model builds: previews and mid-build revisions have no joints of their own.
  const sources = useInkViewerStore((state) =>
    builtSources(state.engineState, engineBundleRevision),
  );
  const fetched = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the open model's joint list from the active environment server once per built source fingerprint
  useEffect(() => {
    const jointsTarget = inkApiTarget(environmentId, projectId);
    const store = useInkViewerStore.getState();
    // Another model's joints never pose this one, even for the moment the fetch takes.
    if (store.jointsSceneKey !== sceneKey) {
      store.setJointsForScene(sceneKey, NO_JOINTS);
      fetched.current = null;
    }
    if (!sceneKey || sources === null) return;
    // Each fetch runs a full `ink check` on the server: once per edit, not per revision.
    const key = [environmentId, projectId, sceneKey, sources].join("\0");
    if (fetched.current === key) return;
    const controller = new AbortController();
    void inkJsonRequest("/api/ink/joints", undefined, jointsTarget, { signal: controller.signal })
      .then(({ ok, body }) => {
        if (controller.signal.aborted) return;
        if (ok) fetched.current = key;
        const joints = parseJointsResponse(ok ? body : null);
        // The same check names the geometry parameters with a slider.
        const params = parseParamsResponse(ok ? body : null);
        useInkViewerStore.getState().setJointsForScene(sceneKey, joints, params);
      })
      .catch(() => undefined);
    // A newer edit or model cancels this check, on the server too.
    return () => controller.abort();
  }, [environmentId, projectId, sceneKey, sources]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors joint poses into the imperative WebGPU viewport's part overrides
  useEffect(() => {
    const push = (joints = useInkViewerStore.getState()) => {
      const next = computeJointPartOverrides(
        joints.joints,
        joints.jointValues,
        joints.jointRotationLive,
      );
      // Nothing posed before or now: leave the viewport (and any flow ghosting) untouched.
      if (next.size === 0 && jointOverridesRef.current.size === 0) return;
      jointOverridesRef.current = next;
      syncPartOverrides(refs);
    };
    // Also on every scene load, which drops the viewport's overrides: the pose goes back on.
    push();
    return useInkViewerStore.subscribe((next, prev) => {
      // A pose set before the viewport booted is re-sent once it reports `transform` support.
      if (
        next.joints !== prev.joints ||
        next.jointValues !== prev.jointValues ||
        next.jointRotationLive !== prev.jointRotationLive
      )
        push(next);
    });
  }, [
    jointOverridesRef,
    refs,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A newly loaded scene needs the joint poses pushed again.
    sceneRevision,
  ]);

  // Drives advance only while one spins, so a still model costs no frames.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requestAnimationFrame loop advancing spinning joint drives
  useEffect(() => {
    if (!anySpinning) return;
    let frame = 0;
    let last: number | null = null;
    const tick = (now: number) => {
      const dt = last === null ? 0 : Math.min((now - last) / 1000, MAX_SPIN_FRAME_SECONDS);
      last = now;
      useInkViewerStore.getState().stepJointSpins(dt);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [anySpinning]);
}
