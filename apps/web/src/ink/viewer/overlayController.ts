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
import {
  parseInkvAsync,
  type PartOverride,
  type SimOverlay,
  type ViewportHandle,
} from "../vendor/ink-viewport.js";
import { mergePartOverrides } from "./inkJoints.logic";
import {
  engineBundleKey,
  NO_OVERLAYS,
  NO_STUDIES,
  type InkEngineStateSummary,
  type InkStageRefs,
  type PartOverrideRecord,
} from "./types";
import { useInkViewerStore } from "./viewerStore";

const GHOST_HOUSING: PartOverrideRecord = { "*": { ghost: true } };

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

/**
 * Everything the map already says about instance `index`, merged in map order: `"*"`, every text
 * key the viewport matches to it (a joint posed by its sub-assembly's path, a fuzzy part query),
 * and its own index. An index entry replaces the text entries for that instance, so it must carry
 * them all.
 */
function overridesFor(
  merged: Map<string | number, PartOverride> | null,
  viewport: ViewportHandle,
  index: number,
  path: string,
  matches: Map<string, ReadonlySet<number>>,
): PartOverride {
  const base: PartOverride = {};
  if (!merged) return base;
  for (const [key, override] of merged) {
    if (typeof key === "number") {
      if (key === index) Object.assign(base, override);
      continue;
    }
    if (key !== "*" && key !== path) {
      let hit = matches.get(key);
      if (!hit) {
        hit = new Set(viewport.player.matchParts?.(key) ?? []);
        matches.set(key, hit);
      }
      if (!hit.has(index)) continue;
    }
    Object.assign(base, override);
  }
  return base;
}

/** A joint step, overlay change or inspection replaces the viewport's entire override map. */
export function syncPartOverrides(refs: InkStageRefs): void {
  const viewport = refs.viewportRef.current;
  if (!viewport) return;
  const state = useInkViewerStore.getState().engineState;
  const inspection =
    state && engineBundleKey(state) === refs.loadedBundleKeyRef.current ? state : undefined;
  let merged = mergePartOverrides(
    refs.visualOverridesRef.current,
    refs.jointOverridesRef.current,
    inspection,
    inspection?.ghosting || Object.keys(inspection?.partColors ?? {}).length
      ? viewport.player?.getInstancePaths?.()
      : undefined,
  );
  const { hidden, isolated, selectedParts } = useInkViewerStore.getState();
  const matches = new Map<string, ReadonlySet<number>>();
  if (hidden.length || isolated) {
    const paths = viewport.player.getInstancePaths();
    const selected = new Set(selectedIndices(viewport.player, selectedParts));
    const invisible = new Set(hidden);
    const affected = isolated ? paths.keys() : new Set(hidden);
    for (const index of affected) {
      const path = paths[index];
      if (path === undefined) continue;
      const base = overridesFor(merged, viewport, index, path, matches);
      const ghost = isolated && !selected.has(index);
      if (!invisible.has(index) && !ghost) continue;
      merged ??= new Map();
      if (ghost) base.ghost = true;
      if (invisible.has(index)) base.hidden = true;
      merged.set(index, base);
    }
  }
  // Explode moves parts with `offset`, which the viewport adds after a joint's `transform`, so a
  // posed joint stays posed and a hidden or ghosted part stays so, only further out.
  const offsets = shownExplodeOffsets(viewport);
  if (offsets) {
    const paths = viewport.player.getInstancePaths();
    merged ??= new Map();
    for (const [index, offset] of offsets) {
      const path = paths[index];
      if (path === undefined) continue;
      merged.set(index, { ...overridesFor(merged, viewport, index, path, matches), offset });
    }
  }
  if (merged) viewport.setPartOverrides(merged);
  else viewport.clearPartOverrides();
}

function setVisualOverrides(refs: InkStageRefs, visual: PartOverrideRecord | null): void {
  refs.visualOverridesRef.current = visual;
  syncPartOverrides(refs);
}

export function clearFlowVisuals(refs: InkStageRefs, viewport: ViewportHandle): void {
  if (!refs.flowVisualActiveRef.current) return;
  setVisualOverrides(refs, null);
  // The user's section cut, if one is open, takes the plane back.
  viewport.setSlicePlane(sectionCutPlane());
  refs.flowVisualActiveRef.current = false;
}

/** Pushes the active overlays again, so a flow overlay shown as a slice takes its own cut back. */
export function restoreFlowSlice(refs: InkStageRefs): void {
  refs.pushedOverlayKeyRef.current = null;
  void pushActiveOverlays(refs);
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
    clearFlowVisuals(refs, viewport);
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
    const effectiveMode = plane ? "slice" : "streamlines";
    if (plane) {
      setVisualOverrides(refs, null);
      // An open section cut keeps the plane; the flow's own cut comes back when it closes.
      viewport.setSlicePlane(sectionCutPlane() ?? plane);
    } else {
      viewport.setSlicePlane(sectionCutPlane());
      setVisualOverrides(refs, GHOST_HOUSING);
    }
    pushed = ready.map((overlay) =>
      overlay.id === fluidOverlay.id ? prepareFluidOverlayForMode(overlay, effectiveMode) : overlay,
    );
    refs.flowVisualActiveRef.current = true;
  } else {
    clearFlowVisuals(refs, viewport);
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
