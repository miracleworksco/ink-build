import { selectedIndices } from "../inkMeasure.logic";
import { shownExplodeOffsets } from "./explodeState";
import { msg } from "gt-react";
import { useEffect } from "react";

import { m } from "../../i18n/messages";
import {
  formatInkError,
  inkApiTarget,
  inkFetch,
  inkJsonRequest,
  sameInkApiTarget,
  type InkApiTarget,
} from "../inkApi";
import {
  activeOverlayIds,
  computeAutoSlicePlane,
  defaultFlowPresentation,
  isFlowOverlay,
  overlaySignature,
  prepareFluidOverlayForMode,
  type InkOverlaySummary,
  type InkStudyDescriptor,
} from "../inkOverlays.logic";
import { sectionCutPlane } from "../inkSectionCut";
import { parseInkvAsync, type SimOverlay } from "../vendor/ink-viewport.js";
import { agentHighlights, agentKeep, composePartOverrides } from "./partOverrides";
import {
  engineBundleKey,
  NO_OVERLAYS,
  NO_STUDIES,
  NO_WIRES,
  type FlowLayer,
  type InkEngineStateSummary,
  type InkStageRefs,
} from "./types";
import { useInkViewerStore, type ViewerState } from "./viewerStore";

/** The studies of the open model (none while the list is for another file). */
export function useInkModelStudies(fileAbs: string | null): readonly InkStudyDescriptor[] {
  return useInkViewerStore((state) =>
    fileAbs && state.availableStudies.fileAbs === fileAbs
      ? state.availableStudies.studies
      : NO_STUDIES,
  );
}

interface OverlayAnswer {
  readonly overlay?: InkOverlaySummary;
  readonly jobId?: string;
  readonly error?: string;
}

export type OverlayResult =
  | { readonly ok: true; readonly overlay: InkOverlaySummary }
  | { readonly ok: true; readonly acceptedJobId: string }
  | { readonly ok: false; readonly status: number; readonly error: string };

/** POSTs to an overlay bridge route: immediate summary (`200`), async job (`202`), or `{ error }`. */
export async function requestOverlay(
  target: InkApiTarget | null,
  url: string,
  body: Record<string, unknown> = {},
): Promise<OverlayResult> {
  try {
    const response = await inkJsonRequest(url, body, target, { timeoutMs: 210_000 });
    const answer = response.body as OverlayAnswer | null;
    if (response.status === 202 && typeof answer?.jobId === "string" && answer.jobId) {
      return { ok: true, acceptedJobId: answer.jobId };
    }
    if (response.ok && answer?.overlay) return { ok: true, overlay: answer.overlay };
    return {
      ok: false,
      status: response.status,
      error: answer?.error ?? m(msg`Overlay request failed (${{ status: response.status }})`),
    };
  } catch (error) {
    return { ok: false, status: 0, error: formatInkError(error) };
  }
}

/** Shows a summary the bridge just returned before the engine's SSE state catches up. */
export function mergeOverlaySummary(summary: InkOverlaySummary) {
  const store = useInkViewerStore.getState();
  const state = store.engineState;
  if (!state) return;
  const overlays = state.overlays ?? NO_OVERLAYS;
  const next = overlays.some((overlay) => overlay.id === summary.id)
    ? overlays.map((overlay) => (overlay.id === summary.id ? summary : overlay))
    : [...overlays, summary];
  store.setEngineState({ ...state, overlays: next });
}

/** One decoded `.inkv` per server, project and overlay payload. */
function overlayCacheKey(target: InkApiTarget | null, summary: InkOverlaySummary): string {
  return `${target?.environmentId ?? ""}|${target?.projectId ?? ""}|${overlaySignature(summary)}`;
}

/** Fetches and decodes an overlay's `.inkv` once per target and payload signature. */
function decodeOverlay(
  refs: InkStageRefs,
  target: InkApiTarget | null,
  summary: InkOverlaySummary,
): Promise<SimOverlay | null> {
  const key = overlayCacheKey(target, summary);
  const cache = refs.decodedOverlaysRef.current;
  const cached = cache.get(key);
  if (cached) return cached;
  const pending: Promise<SimOverlay | null> = inkFetch(
    target,
    `/api/ink/overlay/${encodeURIComponent(summary.id)}`,
    { cache: "no-store" },
  )
    .then(async (response) => {
      if (!response.ok) throw new Error(`Failed to load overlay (${response.status})`);
      return parseInkvAsync(await response.arrayBuffer());
    })
    .catch(() => {
      // Pruning may have replaced this decode with a newer one for the same key; keep that.
      if (cache.get(key) === pending) cache.delete(key);
      return null;
    });
  cache.set(key, pending);
  return pending;
}

/**
 * Drops decodes of overlays the engine no longer lists on this target, so a re-added one refetches.
 * Returns true when anything was evicted and clears the pushed-key cache so same-chunk re-additions
 * still upload the fresh payload.
 */
export function pruneDecodedOverlays(
  refs: InkStageRefs,
  target: InkApiTarget | null,
  overlays: readonly InkOverlaySummary[],
): boolean {
  const live = new Set(overlays.map((summary) => overlayCacheKey(target, summary)));
  let pruned = false;
  for (const key of refs.decodedOverlaysRef.current.keys()) {
    if (!live.has(key)) {
      refs.decodedOverlaysRef.current.delete(key);
      pruned = true;
    }
  }
  if (pruned) refs.pushedOverlayKeyRef.current = null;
  return pruned;
}

const describes = (refs: Pick<InkStageRefs, "loadedBundleKeyRef">, state: InkEngineStateSummary) =>
  engineBundleKey(state) === refs.loadedBundleKeyRef.current;

/** Takes the agent's highlight for the scene now on screen, as a scene lands on it. */
export function adoptAgentHighlight(refs: Pick<InkStageRefs, "loadedBundleKeyRef">): void {
  const { engineState } = useInkViewerStore.getState();
  const shown = engineState && describes(refs, engineState) && agentHighlights(engineState);
  useInkViewerStore.setState({ agent: shown ? engineState : null, agentClearing: null });
}

const agentKey = (state: InkEngineStateSummary) =>
  JSON.stringify([agentKeep(state), state.partColors ?? {}]);

/**
 * Follows the engine's highlight for the scene on screen. A frame about a scene still loading
 * waits for it to land, and one that says nothing new leaves a clear in progress alone.
 */
function followAgentHighlight(refs: InkStageRefs, now: ViewerState, before: ViewerState): void {
  const { engineState } = now;
  if (engineState === before.engineState || !engineState || !describes(refs, engineState)) return;
  const last = before.engineState;
  if (last && describes(refs, last) && agentKey(last) === agentKey(engineState)) return;
  adoptAgentHighlight(refs);
}

/** Redraws the parts whenever a layer kept in the store changes. */
export function subscribePartLayers(refs: InkStageRefs): () => void {
  return useInkViewerStore.subscribe((now, before) => {
    followAgentHighlight(refs, now, before);
    if (
      (now.hidden !== before.hidden && now.hidden.length + before.hidden.length > 0) ||
      now.isolated !== before.isolated ||
      (now.isolated && now.selectedParts !== before.selectedParts) ||
      now.agent !== before.agent
    )
      syncPartOverrides(refs);
  });
}

/** Draws every layer on the live viewport. The only writer of its part overrides. */
export function syncPartOverrides(refs: InkStageRefs): void {
  const viewport = refs.viewportRef.current;
  if (!viewport) return;
  const { agent, hidden, inspected, isolated, selectedParts } = useInkViewerStore.getState();
  const { player } = viewport;
  const overrides = composePartOverrides(
    {
      overlay: refs.flowLayerRef.current?.seeThrough ?? false,
      pose: refs.jointOverridesRef.current,
      agent,
      inspect:
        inspected &&
        player.getInstancePaths().flatMap((path, i) => (inspected.paths.includes(path) ? [i] : [])),
      isolate: isolated ? selectedIndices(player, selectedParts) : null,
      hidden,
      explode: shownExplodeOffsets(viewport),
    },
    player,
    "shell",
  );
  if (overrides) viewport.setPartOverrides(overrides);
  else viewport.clearPartOverrides();
  // (A viewport of before it could carry them has no word for it.)
  useInkViewerStore.getState().setCarriedWires(player?.carriedWires?.() ?? NO_WIRES);
}

/**
 * Cuts the live viewport along the user's section cut, else a flow's own slice. The only writer of
 * its slice plane, except a capture that borrows the view.
 */
export function syncSlicePlane(refs: Pick<InkStageRefs, "viewportRef" | "flowLayerRef">): void {
  refs.viewportRef.current?.setSlicePlane(
    sectionCutPlane() ?? refs.flowLayerRef.current?.slice ?? null,
  );
}

/** What a shown flow does to the model, or null once it is gone. */
export function setFlowLayer(refs: InkStageRefs, layer: FlowLayer | null): void {
  if (refs.flowLayerRef.current === layer) return;
  refs.flowLayerRef.current = layer;
  syncPartOverrides(refs);
  syncSlicePlane(refs);
}

/** Pushes the active overlays to the viewport, skipping a push that would change nothing. */
export async function pushActiveOverlays(refs: InkStageRefs): Promise<void> {
  const target = refs.activeTargetRef.current;
  pruneDecodedOverlays(refs, target, useInkViewerStore.getState().engineState?.overlays ?? []);
  const viewport = refs.viewportRef.current;
  const sceneKey = refs.loadedBundleKeyRef.current;
  if (!viewport || !sceneKey) return;
  const generation = ++refs.overlayPushGenerationRef.current;
  const readActive = () => {
    const store = useInkViewerStore.getState();
    const current = store.engineState?.overlays ?? NO_OVERLAYS;
    const summaries = activeOverlayIds(current, store.overlaySelection).flatMap((id) => {
      const summary = current.find((overlay) => overlay.id === id);
      return summary ? [summary] : [];
    });
    const flowModes = summaries.map((summary) =>
      isFlowOverlay(summary)
        ? `${summary.id}=${store.flowPresentationByOverlay[summary.id] ?? defaultFlowPresentation(summary)}`
        : "",
    );
    return {
      current,
      summaries,
      flowPresentationByOverlay: store.flowPresentationByOverlay,
      key: `${refs.loadedBundleKeyRef.current}|${summaries.map(overlaySignature).join("\n")}|${flowModes.join(",")}`,
    };
  };
  const { summaries, flowPresentationByOverlay, key } = readActive();
  if (refs.pushedOverlayKeyRef.current === key) return;
  if (summaries.length === 0) {
    viewport.clearSimOverlays();
    setFlowLayer(refs, null);
    refs.pushedOverlayKeyRef.current = key;
    return;
  }
  const decoded = await Promise.all(
    summaries.map((summary) => decodeOverlay(refs, target, summary)),
  );
  const latest = readActive();
  pruneDecodedOverlays(refs, refs.activeTargetRef.current, latest.current);
  // A newer push, scene, project, selection or overlay list superseded this one.
  if (
    generation !== refs.overlayPushGenerationRef.current ||
    refs.viewportRef.current !== viewport ||
    !sameInkApiTarget(target, refs.activeTargetRef.current) ||
    latest.key !== key
  ) {
    return;
  }
  // Shallow copies: the decoded payloads stay cached and shared across pushes, so never mutate them.
  const ready = decoded.flatMap((overlay) => (overlay ? [{ ...overlay, visible: true }] : []));
  let pushed: SimOverlay[] = ready;
  // Fluid overlays need translucent housing (streamlines) or a pure section cut-plane to reveal interior flow.
  const fluidOverlay = ready.find((overlay) => Boolean(overlay.scalar?.fluid));
  if (fluidOverlay) {
    const summary = summaries.find((s) => s.id === fluidOverlay.id);
    const mode =
      flowPresentationByOverlay[fluidOverlay.id] ??
      (summary ? defaultFlowPresentation(summary) : "streamlines");
    const plane = mode === "slice" ? computeAutoSlicePlane(fluidOverlay.scalar?.volume) : null;
    pushed = ready.map((overlay) =>
      overlay.id === fluidOverlay.id
        ? prepareFluidOverlayForMode(overlay, plane ? "slice" : "streamlines")
        : overlay,
    );
    setFlowLayer(refs, { seeThrough: !plane, slice: plane });
  } else {
    setFlowLayer(refs, null);
  }
  // The switcher may show an overlay its producer left hidden.
  viewport.setSimOverlays(pushed);
  refs.pushedOverlayKeyRef.current = key;
}

/** Keeps the viewport's overlays in step with the engine's list, the switcher and the scene. */
export function useInkOverlayPush(refs: InkStageRefs, sceneRevision: number): void {
  const overlays = useInkViewerStore((state) => state.engineState?.overlays ?? NO_OVERLAYS);
  const overlaySelection = useInkViewerStore((state) => state.overlaySelection);
  const flowPresentationByOverlay = useInkViewerStore((state) => state.flowPresentationByOverlay);
  const activeOverlayKey = activeOverlayIds(overlays, overlaySelection)
    .map((id) => {
      const summary = overlays.find((overlay) => overlay.id === id);
      if (!summary) return id;
      const mode = isFlowOverlay(summary)
        ? (flowPresentationByOverlay[summary.id] ?? defaultFlowPresentation(summary))
        : "";
      return `${overlaySignature(summary)}@${mode}`;
    })
    .join("\n");
  const overlayListKey = overlays.map(overlaySignature).join("\n");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- imperative WebGPU overlay upload; decoded payloads are cached by signature
  useEffect(() => {
    void pushActiveOverlays(refs);
  }, [
    refs,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A changed overlay payload or selection, or a newly loaded scene, re-pushes what the viewport shows; any change to the overlay list, shown or not, prunes decodes it no longer lists.
    activeOverlayKey,
    overlayListKey,
    sceneRevision,
  ]);
}

/** The studies the loaded model declares, imports included; a model without them shows no switcher. */
export function useInkAvailableStudiesSync(
  target: InkApiTarget | null,
  engineFileAbs: string | null,
  engineBundleRevision: number | null,
  engineStudies: InkEngineStateSummary["studies"],
): void {
  const studiesKey = Array.isArray(engineStudies)
    ? engineStudies
        .flatMap((entry) =>
          entry !== null &&
          typeof entry === "object" &&
          typeof entry.kind === "string" &&
          typeof entry.name === "string"
            ? [`${entry.kind}:${entry.name}`]
            : [],
        )
        .join("\n")
    : "";
  const environmentId = target?.environmentId ?? null;
  const projectId = target?.projectId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the open model's study list from the active environment server per bundle revision
  useEffect(() => {
    if (!engineFileAbs) return;
    const controller = new AbortController();
    const studyTarget = inkApiTarget(environmentId, projectId);
    void inkJsonRequest("/api/ink/overlays/available", undefined, studyTarget, {
      signal: controller.signal,
    })
      .then(({ ok, body }) => {
        const studies = ok ? body?.studies : null;
        if (controller.signal.aborted || !Array.isArray(studies)) return;
        useInkViewerStore
          .getState()
          .setAvailableStudies(engineFileAbs, studies as readonly InkStudyDescriptor[]);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [
    environmentId,
    projectId,
    engineFileAbs,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- An edit to the open file, or the engine finishing a load, can add or remove studies.
    engineBundleRevision,
    studiesKey,
  ]);
}
