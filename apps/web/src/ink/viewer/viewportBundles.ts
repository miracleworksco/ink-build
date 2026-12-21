import { formatInkError, inkFetch, inkJsonRequest } from "../inkApi";
import { useInkMarkupStore } from "../InkMarkupOverlay";
import { isLoadedSceneForProject, type LoadedViewportScene } from "../inkProjectsHome.logic";
import type { SceneBundle, ViewportHandle } from "../vendor/ink-viewport.js";
import { syncPartOverrides } from "./overlayController";
import { withViewportScene } from "./stageFrame";
import { selectedIndices } from "../inkMeasure.logic";
import {
  engineBundleKey,
  type InkEngineStateSummary,
  type InkSelectionSummary,
  type InkStageRefs,
} from "./types";
import { CLEARED_MEASURE, useInkViewerStore } from "./viewerStore";
import { driveViewportTime } from "./viewportTime";

export function parseBundleKey(
  key: string | null,
): { readonly instanceId: string; readonly revision: number } | null {
  if (!key) return null;
  const sep = key.lastIndexOf(":");
  if (sep < 0) return null;
  const rawRev = key.slice(sep + 1);
  if (rawRev === "") return null;
  const revision = Number(rawRev);
  if (!Number.isFinite(revision)) return null;
  return { instanceId: key.slice(0, sep), revision };
}

function sameIndices(a: readonly number[] | undefined, b: readonly number[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Follows picked parts by path across live reloads and clears removed or prior-model selections. */
function syncSelectionAfterLoad(
  viewport: ViewportHandle,
  preserveCamera: boolean,
  postSelection: BundleLoader["postSelection"],
) {
  const store = useInkViewerStore.getState();
  const sel = store.selectedPart;
  const currentSelected =
    typeof viewport.player?.getSelectedInstances === "function"
      ? viewport.player.getSelectedInstances()
      : undefined;
  const clearDeleted = () => {
    store.setSelectedPart(null);
    if (!currentSelected || currentSelected.length > 0) viewport.selectPart(null);
    postSelection(null);
  };
  if (!preserveCamera || !sel) {
    if (sel !== null) store.setSelectedPart(null);
    if (!currentSelected || currentSelected.length > 0) viewport.selectPart(null);
    return;
  }
  // Query selections (`instance` absent/null without `exact`, e.g. Show in 3D on a subsystem) stay
  // prefix-matched so a reload never narrows a subsystem selection down to one child.
  if (typeof sel.instance !== "number" && !sel.exact) {
    const matches = viewport.selectPart(sel.part);
    if (matches.length === 0) clearDeleted();
    return;
  }
  const paths =
    typeof viewport.player?.getInstancePaths === "function"
      ? viewport.player.getInstancePaths()
      : null;
  if (paths) {
    if (typeof sel.instance === "number" && paths[sel.instance] === sel.part) {
      if (!sameIndices(currentSelected, [sel.instance])) viewport.selectInstance(sel.instance);
      return;
    }
    const exact: number[] = [];
    for (let i = 0; i < paths.length; i++) {
      if (paths[i] === sel.part) exact.push(i);
    }
    if (exact.length === 1) {
      const nextIdx = exact[0]!;
      if (sel.instance !== nextIdx || sel.exact) {
        store.setSelectedPart({ part: sel.part, instance: nextIdx });
      }
      if (!sameIndices(currentSelected, exact)) viewport.selectInstance(nextIdx);
      return;
    }
    if (exact.length > 1) {
      if (sel.instance !== null || !sel.exact) {
        store.setSelectedPart({ part: sel.part, instance: null, exact: true });
      }
      if (!sameIndices(currentSelected, exact)) {
        if (typeof viewport.selectInstances === "function") viewport.selectInstances(exact);
        else viewport.selectPart(sel.part);
      }
      return;
    }
    clearDeleted();
    return;
  }
  const matches = viewport.selectPart(sel.part);
  if (matches.length === 0) {
    clearDeleted();
  } else if (matches.length === 1 && (sel.instance !== matches[0] || sel.exact)) {
    store.setSelectedPart({ part: sel.part, instance: matches[0]! });
  }
}

/** Which instance of `after` each instance of `before` became: the same path's same occurrence. */
function instanceRemap(
  before: readonly string[],
  after: readonly string[],
): (index: number | null | undefined) => number | null {
  const slots = new Map<string, number[]>();
  after.forEach((path, i) => {
    const list = slots.get(path);
    if (list) list.push(i);
    else slots.set(path, [i]);
  });
  const occurrence: number[] = [];
  const seen = new Map<string, number>();
  for (const path of before) {
    const n = seen.get(path) ?? 0;
    occurrence.push(n);
    seen.set(path, n + 1);
  }
  return (index) => {
    if (index == null) return null;
    const path = before[index];
    if (path === undefined) return null;
    return slots.get(path)?.[occurrence[index]!] ?? null;
  };
}

type SceneManifest = SceneBundle["manifest"];

/** Where instance `index` sits and how big it is: its placement and its body's bounds. */
function instancePlacement(manifest: SceneManifest, index: number): string | null {
  const instance = manifest.instances[index];
  if (!instance) return null;
  const body = manifest.bodies[instance.body];
  return JSON.stringify([instance.xf, body?.bounds_lo ?? null, body?.bounds_hi ?? null]);
}

type CarriedInspection = Pick<
  ReturnType<typeof useInkViewerStore.getState>,
  "hidden" | "selectedParts" | "measurePoints" | "measureAnchors"
>;

/**
 * Follows hidden parts, a multi-selection and Measure's anchors by path to the model's next
 * revision. A part that is gone drops out; a measurement clears if either anchor's part is gone
 * or `moved`, since its world-space points no longer touch what they measured. Unchanged fields
 * keep their identity, so a reload that moved nothing re-renders nothing.
 */
function remapInspection(
  state: CarriedInspection,
  before: readonly string[],
  after: readonly string[],
  matches: (query: string) => boolean,
  moved: (beforeIndex: number, afterIndex: number) => boolean,
): CarriedInspection {
  const remap = instanceRemap(before, after);
  const same = <T>(a: readonly T[], b: readonly T[]) =>
    a.length === b.length && a.every((value, i) => value === b[i]);

  const hiddenNext = state.hidden.flatMap((index) => {
    const next = remap(index);
    return next === null ? [] : [next];
  });
  const selectedNext =
    state.selectedParts.length > 1
      ? state.selectedParts.flatMap((sel): InkSelectionSummary[] => {
          if (typeof sel.instance === "number") {
            const next = remap(sel.instance);
            if (next === null) return [];
            return next === sel.instance && !sel.point
              ? [sel]
              : [{ ...sel, instance: next, point: null }];
          }
          if (sel.exact ? !after.includes(sel.part) : !matches(sel.part)) return [];
          return [sel.point ? { ...sel, point: null } : sel];
        })
      : state.selectedParts;
  const anchorsNext = state.measureAnchors.map((anchor) => (anchor == null ? null : remap(anchor)));
  const anchorLost = state.measureAnchors.some((anchor, i) => {
    if (anchor == null) return false;
    const next = anchorsNext[i];
    return next == null || moved(anchor, next);
  });
  return {
    hidden: same(hiddenNext, state.hidden) ? state.hidden : hiddenNext,
    selectedParts: same(selectedNext, state.selectedParts) ? state.selectedParts : selectedNext,
    measurePoints: anchorLost ? CLEARED_MEASURE.measurePoints : state.measurePoints,
    measureAnchors: anchorLost
      ? CLEARED_MEASURE.measureAnchors
      : same(anchorsNext, state.measureAnchors)
        ? state.measureAnchors
        : anchorsNext,
  };
}

/**
 * How many scenes each viewport has shown, and the last one that was another model's. Measure's
 * per-scene reset skips a reload that carried the inspection over (`sceneCarriesInspection`).
 */
const shownScenes = new WeakMap<ViewportHandle, { shown: number; lastFresh: number }>();

/** The count of scenes `viewport` has shown, to compare against later (`sceneCarriesInspection`). */
export function shownSceneCount(viewport: ViewportHandle | null): number {
  return viewport ? (shownScenes.get(viewport)?.shown ?? 0) : 0;
}

/**
 * True when `viewport` has shown a newer scene since `since`, and every one of them was a reload
 * of the same model that carried hidden parts, selection and Measure over by path.
 */
export function sceneCarriesInspection(viewport: ViewportHandle | null, since: number): boolean {
  const record = viewport ? shownScenes.get(viewport) : undefined;
  return record !== undefined && record.shown > since && record.lastFresh <= since;
}

interface BundleLoaderInput {
  readonly refs: Pick<InkStageRefs, "viewportRef" | "activeTargetRef" | "loadedBundleKeyRef"> &
    Partial<Pick<InkStageRefs, "visualOverridesRef" | "jointOverridesRef">>;
  readonly projectRoot: string;
  readonly isDisposed: () => boolean;
  readonly setLoadingBundle: (loading: boolean) => void;
  readonly setLoadedScene: (scene: LoadedViewportScene) => void;
  readonly bumpSceneRevision: () => void;
  /** A scene reached the screen; `freshModel` is false for a rebuild of the file already shown. */
  readonly onSceneShown: (freshModel: boolean) => void;
  /** A scene failed to download or decode; `detail` is the raw error, kept out of the headline. */
  readonly onLoadFailed: (detail: string) => void;
}

export interface BundleLoader {
  readonly postSelection: (
    part: string | null,
    hit?: Record<string, unknown>,
    refused?: () => void,
  ) => void;
  /** Loads the engine's scene `bundleKey` unless it is already shown or loading. */
  readonly load: (
    bundleKey: string,
    fileKey: string | null,
    projectKey: string | null,
  ) => Promise<void>;
  readonly loadEngineScene: (state: InkEngineStateSummary) => Promise<void>;
  readonly cancel: () => void;
  /**
   * A revision names a scene only within one engine run, so after the event stream drops (an
   * engine restart) the next load is the whole bundle.
   */
  readonly distrustDelta: () => void;
  /** Forgets which file is shown, so the next load frames its scene afresh. */
  readonly forgetFile: () => void;
}

/** Scene bundles and INKD deltas for one stage session, one load in flight at a time. */
export function createBundleLoader({
  refs,
  projectRoot,
  isDisposed,
  setLoadingBundle,
  setLoadedScene,
  bumpSceneRevision,
  onSceneShown,
  onLoadFailed,
}: BundleLoaderInput): BundleLoader {
  const { viewportRef, activeTargetRef, loadedBundleKeyRef } = refs;
  let deltaBaseTrusted = false;
  let loadedFile: string | null = null;
  let inFlightBundleKey: string | null = null;
  let inFlightBundlePromise: Promise<void> | null = null;
  let bundleAbort: AbortController | null = null;
  let lastShown: {
    readonly viewport: ViewportHandle;
    readonly paths: readonly string[];
    readonly manifest: SceneManifest | null;
  } | null = null;

  // The engine mirrors the stage. Send one choice at a time so a late reply can't
  // undo a newer click or clear. Only the latest unsent choice still matters.
  let sending = false;
  let queued: (() => void) | null = null;
  const postSelection: BundleLoader["postSelection"] = (part, hit, refused) => {
    if (isDisposed()) return;
    if (sending) {
      queued = () => postSelection(part, hit, refused);
      return;
    }
    sending = true;
    const body = { part, instance: null, point: null, ...hit };
    // A browser timeout would release the next pick while the proxy was still writing this one.
    void inkJsonRequest("/api/ink/select", body, activeTargetRef.current)
      .then(({ status }) => {
        if (status === 409 && !isDisposed()) refused?.();
      })
      .catch(() => undefined)
      .finally(() => {
        sending = false;
        const next = queued;
        queued = null;
        next?.();
      });
  };

  const cancel = () => {
    bundleAbort?.abort();
    bundleAbort = null;
    inFlightBundleKey = null;
    inFlightBundlePromise = null;
  };

  const showScene = (
    viewport: ViewportHandle,
    { bundleKey, file, project }: LoadedViewportScene,
    preserveCamera: boolean,
  ) => {
    const record = shownScenes.get(viewport) ?? { shown: 0, lastFresh: 0 };
    record.shown += 1;
    const paths =
      typeof viewport.player?.getInstancePaths === "function"
        ? viewport.player.getInstancePaths()
        : null;
    const manifest =
      typeof viewport.player?.getLoadedBundle === "function"
        ? (viewport.player.getLoadedBundle()?.bundle.manifest ?? null)
        : null;
    // The store's indices name instances of the last scene shown on this viewport, never one a
    // superseded or failed upload left behind.
    const previous = lastShown?.viewport === viewport ? lastShown : null;
    lastShown = paths ? { viewport, paths: [...paths], manifest } : null;
    const previousPaths = previous?.paths ?? null;
    const carry = preserveCamera && previousPaths !== null && paths !== null;
    if (!carry) record.lastFresh = record.shown;
    shownScenes.set(viewport, record);
    // A new revision of the same model keeps what the user hid, isolated and measured, by path, so
    // a measured gap stays measured while the agent edits it. Indices are remapped before the
    // overrides are recomposed below.
    const prior = useInkViewerStore.getState();
    const wasIsolated = prior.isolated;
    if (carry) {
      const before = previous?.manifest ?? null;
      const next = remapInspection(
        prior,
        previousPaths,
        paths,
        (query) =>
          typeof viewport.player?.matchParts === "function"
            ? viewport.player.matchParts(query).length > 0
            : paths.includes(query),
        // Without both manifests nothing says the part stayed put, so its measurement goes.
        (from, to) =>
          !before ||
          !manifest ||
          instancePlacement(before, from) !== instancePlacement(manifest, to),
      );
      if (
        next.hidden !== prior.hidden ||
        next.selectedParts !== prior.selectedParts ||
        next.measurePoints !== prior.measurePoints ||
        next.measureAnchors !== prior.measureAnchors
      ) {
        useInkViewerStore.setState(next);
      }
    }
    onSceneShown(!preserveCamera);
    if (!preserveCamera) {
      // Marks drawn over another model (or its retry and undo toasts) never carry over.
      useInkMarkupStore.getState().reset();
    }
    deltaBaseTrusted = true;
    loadedBundleKeyRef.current = bundleKey;
    loadedFile = file;
    setLoadedScene({ bundleKey, file, project });
    // A reload may preserve old overrides or reorder indices. Recompose synchronously
    // before paint, including when a clear arrived while the bundle was downloading.
    const viewer = useInkViewerStore.getState();
    const latestState = viewer.engineState;
    if (
      refs.visualOverridesRef &&
      refs.jointOverridesRef &&
      (preserveCamera ||
        latestState?.ghosting ||
        Object.keys(latestState?.partColors ?? {}).length > 0)
    ) {
      syncPartOverrides(refs as InkStageRefs);
    }
    bumpSceneRevision();
    const { selectedParts } = useInkViewerStore.getState();
    if (carry && prior.selectedParts.length > 1) {
      // A multi-selection follows its parts as a whole; its primary is its last pick.
      const primary = selectedParts.at(-1) ?? null;
      if (primary && primary.part !== prior.selectedPart?.part) postSelection(primary.part);
      useInkViewerStore.setState({
        selectedPart: primary,
        isolated: wasIsolated && primary !== null,
      });
      if (primary) {
        if (typeof viewport.selectInstances === "function")
          viewport.selectInstances(selectedIndices(viewport.player, selectedParts));
        else viewport.selectPart(primary.part);
      } else {
        viewport.selectPart(null);
        postSelection(null);
      }
    } else {
      syncSelectionAfterLoad(viewport, preserveCamera, postSelection);
      // Following the primary pick to its new index must not end isolation.
      const after = useInkViewerStore.getState();
      if (carry && wasIsolated && after.selectedPart && !after.isolated) {
        useInkViewerStore.setState({ isolated: true });
      }
    }
    // The player starts a scene it did not hold at the routine's start. Nothing else moves it to
    // a playhead that has not changed: a model first seen mid-routine, a scene lost to a capture.
    // A scene drawn with a parameter swept as its timeline starts at that parameter's value.
    driveViewportTime(viewport, bundleKey);
  };

  const load = async (
    bundleKey: string,
    fileKey: string | null,
    projectKey: string | null,
    source: "state" | "snapshot" = "snapshot",
  ) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const matchesExpectedProject = () =>
      isLoadedSceneForProject({ bundleKey, file: fileKey, project: projectKey }, projectRoot);
    if (!matchesExpectedProject()) {
      return;
    }
    if (inFlightBundleKey === bundleKey && inFlightBundlePromise) {
      await inFlightBundlePromise;
      if (
        isDisposed() ||
        viewportRef.current !== viewport ||
        loadedBundleKeyRef.current !== bundleKey
      )
        return;
    }
    if (loadedBundleKeyRef.current === bundleKey) {
      // A minimum-revision snapshot can arrive before the event identifying its file.
      if (source === "state" && !loadedFile && fileKey) {
        loadedFile = fileKey;
        setLoadedScene({ bundleKey, file: fileKey, project: projectKey });
      }
      return;
    }
    bundleAbort?.abort();
    const controller = new AbortController();
    bundleAbort = controller;
    inFlightBundleKey = bundleKey;
    const sameFile = Boolean(fileKey && loadedFile === fileKey);
    setLoadingBundle(true);
    const superseded = () =>
      isDisposed() ||
      controller.signal.aborted ||
      inFlightBundleKey !== bundleKey ||
      viewportRef.current !== viewport ||
      !matchesExpectedProject();

    const run = (async () => {
      try {
        const requestedInstance = parseBundleKey(bundleKey)?.instanceId ?? bundleKey;
        // Downloads can overlap, but a capture must see the upload and its scene identity together.
        const download = async (base: number | null) => {
          const response = await inkFetch(
            activeTargetRef.current,
            // The viewport keeps its motion tables across a delta that leaves them unchanged.
            base === null ? "/api/ink/bundle" : `/api/ink/bundle?base=${base}&keep_motion=1`,
            { cache: "no-store", signal: controller.signal },
          );
          if (!response.ok) {
            throw new Error(`Failed to load scene bundle (${response.status})`);
          }
          const rawHeaderRev = response.headers.get("x-ink-bundle-revision");
          const headerRev =
            rawHeaderRev !== null && rawHeaderRev.trim() !== "" ? Number(rawHeaderRev) : Number.NaN;
          const liveEngineState = useInkViewerStore.getState().engineState;
          const fallbackRev = liveEngineState?.bundleRevision;
          const revision = Number.isFinite(headerRev)
            ? headerRev
            : typeof fallbackRev === "number" && Number.isFinite(fallbackRev)
              ? fallbackRev
              : Number.NaN;
          const headerInstance = response.headers.get("x-ink-engine-instance")?.trim() || null;
          const instancePrefix = headerInstance ?? liveEngineState?.instanceId ?? requestedInstance;
          const actualBundleKey = Number.isFinite(revision)
            ? `${instancePrefix}:${revision}`
            : `${instancePrefix}:unknown`;
          // /bundle serves the latest build. A state event only names the file for its
          // own revision. Let the matching event load a newer scene with its own identity.
          if (source === "state" && actualBundleKey !== bundleKey) return;
          const file = actualBundleKey === bundleKey ? fileKey : null;
          const preserveCamera = sameFile && file !== null;
          const buffer = await response.arrayBuffer();
          if (superseded()) {
            return;
          }
          const isDelta =
            new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength))) ===
            "INKD";
          if (isDelta && base === null) throw new Error("Expected a full scene bundle");
          return {
            buffer,
            isDelta,
            scene: { bundleKey: actualBundleKey, file, project: projectKey },
            options: { preserveCamera, ...(Number.isFinite(revision) ? { revision } : {}) },
          };
        };
        const base =
          deltaBaseTrusted && sameFile
            ? parseBundleKey(loadedBundleKeyRef.current)?.revision
            : null;
        const first = await download(base ?? null);
        if (!first) return;
        // An incompatible delta and its full retry are one scene change. A queued
        // capture must never see the intermediate, unconfirmed scene.
        const upload = async () => {
          if (first.isDelta && first.options.preserveCamera) {
            try {
              await viewport.load(first.buffer, first.options);
              return first;
            } catch {
              if (superseded()) return;
            }
          }
          const full = first.isDelta ? await download(null) : first;
          if (!full || superseded()) return;
          if (!full.options.preserveCamera) loadedFile = null;
          await viewport.load(full.buffer, full.options);
          return full;
        };
        await withViewportScene(viewport, async () => {
          if (superseded()) return;
          loadedBundleKeyRef.current = null;
          deltaBaseTrusted = false;
          const loaded = await upload();
          if (loaded && !superseded())
            showScene(viewport, loaded.scene, loaded.options.preserveCamera);
        });
      } catch (error) {
        if (!controller.signal.aborted && !isDisposed()) {
          onLoadFailed(formatInkError(error));
        }
      } finally {
        if (bundleAbort === controller) {
          bundleAbort = null;
          inFlightBundleKey = null;
          inFlightBundlePromise = null;
          if (!isDisposed()) setLoadingBundle(false);
        }
      }
    })();
    inFlightBundlePromise = run;
    await run;
  };

  return {
    load,
    postSelection,
    loadEngineScene: (state) =>
      load(
        engineBundleKey(state),
        state.fileAbs ?? state.file ?? null,
        state.project ?? projectRoot,
        "state",
      ),
    cancel,
    distrustDelta: () => {
      deltaBaseTrusted = false;
    },
    forgetFile: () => {
      queued = null;
      loadedFile = null;
      lastShown = null;
    },
  };
}
