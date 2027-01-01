import type { Dispatch, SetStateAction } from "react";
import { formatInkError, inkFetch, inkJsonRequest } from "../inkApi";
import { useInkMarkupStore } from "../InkMarkupOverlay";
import { isLoadedSceneForProject, type LoadedViewportScene } from "../inkProjectsHome.logic";
import type { SceneBundle, ViewportHandle } from "../vendor/ink-viewport.js";
import { adoptAgentHighlight, syncPartOverrides } from "./overlayController";
import { ownCamera, withViewportScene, type CameraState } from "./stageFrame";
import { exactPathIndices, selectedIndices } from "../inkMeasure.logic";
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
  remap: ReturnType<typeof instanceRemap> | null,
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
  if (sel.match === "placement") {
    const instances = selectedIndices(viewport.player, [sel]);
    if (!instances.length) clearDeleted();
    else if (!sameIndices(currentSelected, instances)) viewport.selectInstances(instances);
    return;
  }
  // A free-text selection keeps the viewport's own search rules.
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
    // A different occurrence can now occupy the same index. If the count changed,
    // let the exact path lookup below handle a split or a single survivor.
    const instance = remap ? remap(sel.instance, true) : sel.instance;
    const exact =
      instance != null && paths[instance] === sel.part
        ? [instance]
        : exactPathIndices(paths, sel.part);
    if (exact.length === 1) {
      const nextIdx = exact[0]!;
      if (sel.instance !== nextIdx || sel.exact) {
        store.setSelectedPart({ part: sel.part, instance: nextIdx });
      } else if (sel.point) {
        // A later Shift-click must not measure from a point on the previous scene.
        store.setSelectedPart({ ...sel, point: null });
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
function instanceRemap(before: readonly string[], after: readonly string[]) {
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
  return (index: number | null | undefined, requireSameCount = false) => {
    if (index == null) return null;
    const path = before[index];
    if (path === undefined) return null;
    const matches = slots.get(path);
    if (requireSameCount && matches?.length !== seen.get(path)) return null;
    return matches?.[occurrence[index]!] ?? null;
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
  "hidden" | "selectedParts" | "measurePoints" | "measureAnchors" | "measured"
>;

/**
 * Follows hidden parts, a multi-selection and Measure's anchors by path to the model's next
 * revision. A part that is gone drops out; a measurement clears if either anchor's part is gone
 * or `moved`, since its world-space points no longer touch what they measured. Unchanged fields
 * keep their identity, so a reload that moved nothing re-renders nothing.
 */
function remapInspection(
  state: CarriedInspection,
  remap: ReturnType<typeof instanceRemap>,
  after: readonly string[],
  matches: (selection: InkSelectionSummary) => boolean,
  moved: (beforeIndex: number, afterIndex: number) => boolean,
): CarriedInspection {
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
          if (sel.exact ? !after.includes(sel.part) : !matches(sel)) return [];
          return [sel.point ? { ...sel, point: null } : sel];
        })
      : state.selectedParts;
  /** The anchors' instances now, or null where a measured part is gone or moved. */
  const follow = (anchors: readonly (number | null)[]) => {
    const next = anchors.map((anchor) => (anchor == null ? null : remap(anchor)));
    const lost = anchors.some((anchor, i) => {
      if (anchor == null) return false;
      const to = next[i];
      return to == null || moved(anchor, to);
    });
    return lost ? null : same(next, anchors) ? anchors : next;
  };
  const anchors = follow(state.measureAnchors);
  const measured = state.measured && follow(state.measured.anchors);
  return {
    hidden: same(hiddenNext, state.hidden) ? state.hidden : hiddenNext,
    selectedParts: same(selectedNext, state.selectedParts) ? state.selectedParts : selectedNext,
    measurePoints: anchors ? state.measurePoints : CLEARED_MEASURE.measurePoints,
    measureAnchors: anchors ?? CLEARED_MEASURE.measureAnchors,
    measured:
      state.measured && measured
        ? measured === state.measured.anchors
          ? state.measured
          : { ...state.measured, anchors: measured }
        : null,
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
    Partial<Pick<InkStageRefs, "flowLayerRef" | "jointOverridesRef">>;
  readonly projectRoot: string;
  readonly isDisposed: () => boolean;
  readonly setLoadingBundle: (loading: boolean) => void;
  readonly setLoadedScene: Dispatch<SetStateAction<LoadedViewportScene>>;
  readonly bumpSceneRevision: () => void;
  /** A scene reached the screen; `freshModel` is false for a rebuild of the file already shown. */
  readonly onSceneShown: (freshModel: boolean) => void;
  /** Another model takes the viewport: its camera is no one's yet. */
  readonly onNewModel: () => void;
  /** Whether the person has moved the camera since. */
  readonly cameraMoved: () => boolean;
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
  /** The connection was doubted at that time: a scene on its way is asked for on another, unless it still comes. */
  readonly askAgain: (doubtedAt: number) => void;
  /** Forgets which file is shown, so the next load frames its scene afresh. */
  readonly forgetFile: () => void;
  /** `viewport` is going: the next one shows the model it showed from where someone had put the camera. */
  readonly keepCamera: (viewport: ViewportHandle) => void;
}

/** How long a scene is asked for while no request gets out: a laptop just awake is a while reconnecting. */
const RECONNECTING_MS = 30_000;
/** A scene nothing more has come of for so long since its connection was doubted comes on another. */
const STILL_COMING_MS = 2_000;
/** A scene of which nothing came for this long is asked for again. */
const SILENT_MS = 10_000;

/** The engine names a scene once: a request for it that finds no connection is made again when there is one. */
async function onceConnected<T>(signal: AbortSignal, send: () => Promise<T>): Promise<T> {
  const until = performance.now() + RECONNECTING_MS;
  for (let waitMs = 125; ; waitMs = Math.min(waitMs * 2, 1000)) {
    try {
      return await send();
    } catch (error) {
      if (signal.aborted || performance.now() + waitMs > until) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    signal.throwIfAborted();
  }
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
  onNewModel,
  cameraMoved,
  onLoadFailed,
}: BundleLoaderInput): BundleLoader {
  const { viewportRef, activeTargetRef, loadedBundleKeyRef } = refs;
  let deltaBaseTrusted = false;
  /** Fetches the scene on its way. */
  let request: AbortController | null = null;
  /** When some of it last came. */
  let receivedAt = 0;
  /** The model last put on the viewport, though another scene of it may have overtaken it before it was `loadedFile`. */
  let drawn: {
    readonly viewport: ViewportHandle;
    readonly file: string | null;
    /** Its camera is this model's: till the load is over it may be the last one's, or none's. */
    placed: boolean;
  } | null = null;
  let kept: { readonly file: string | null; readonly camera: CameraState } | null = null;
  let loadedFile: string | null = null;
  let inFlightBundleKey: string | null = null;
  let inFlightBundlePromise: Promise<void> | null = null;
  /** What the next revision of its file waits for: a first scene from its download on, a later one as it goes up. */
  let goingUp: {
    readonly file: string;
    readonly done: Promise<void>;
    readonly controller: AbortController;
  } | null = null;
  let bundleAbort: AbortController | null = null;
  let lastShown: {
    readonly viewport: ViewportHandle;
    readonly paths: readonly string[];
    readonly manifest: SceneManifest | null;
    /** Another version of the app made it: nothing measured on it is on the next. */
    readonly older: boolean;
  } | null = null;
  let nextIsOlder = false;
  let nextIsPartial = false;

  // The engine mirrors the stage. Send one choice at a time so a late reply can't
  // undo a newer click or clear. Only the latest unsent choice still matters.
  let sending: { refused: (() => void) | undefined } | null = null;
  let queued: (() => void) | null = null;
  const postSelection: BundleLoader["postSelection"] = (part, hit, refused) => {
    if (isDisposed()) return;
    if (sending) {
      // A rebuild can replace the selection objects. Only a new choice supersedes this write.
      sending.refused = undefined;
      queued = () => postSelection(part, hit, refused);
      return;
    }
    sending = { refused };
    const body = { part, instance: null, point: null, ...hit };
    // A browser timeout would release the next pick while the proxy was still writing this one.
    void inkJsonRequest("/api/ink/select", body, activeTargetRef.current)
      .then(({ status }) => {
        if (status === 409 && !isDisposed()) sending?.refused?.();
      })
      .catch(() => undefined)
      .finally(() => {
        sending = null;
        const next = queued;
        queued = null;
        next?.();
      });
  };

  const cancel = () => {
    goingUp?.controller.abort();
    bundleAbort?.abort();
    bundleAbort = null;
    inFlightBundleKey = null;
    inFlightBundlePromise = null;
  };

  const showScene = (
    viewport: ViewportHandle,
    { bundleKey, file, project }: LoadedViewportScene,
    preserveCamera: boolean,
    older: boolean,
    partial: boolean,
  ) => {
    const record = shownScenes.get(viewport) ?? { shown: 0, lastFresh: 0 };
    record.shown += 1;
    const paths =
      typeof viewport.player?.getInstancePaths === "function"
        ? viewport.player.getInstancePaths()
        : null;
    const manifest =
      typeof viewport.player?.getManifest === "function" ? viewport.player.getManifest() : null;
    // The store's indices name instances of the last scene shown on this viewport, never one a
    // superseded or failed upload left behind.
    const previous = lastShown?.viewport === viewport ? lastShown : null;
    lastShown = paths ? { viewport, paths: [...paths], manifest, older } : null;
    const previousPaths = previous?.paths ?? null;
    const remap =
      preserveCamera && previousPaths && paths ? instanceRemap(previousPaths, paths) : null;
    if (!remap) record.lastFresh = record.shown;
    shownScenes.set(viewport, record);
    // A new revision of the same model keeps what the user hid, isolated and measured, by path, so
    // a measured gap stays measured while the agent edits it. Indices are remapped before the
    // overrides are recomposed below.
    const prior = useInkViewerStore.getState();
    const wasIsolated = prior.isolated;
    if (remap && paths) {
      const before = previous?.older ? null : (previous?.manifest ?? null);
      const next = remapInspection(
        prior,
        remap,
        paths,
        (part) =>
          typeof viewport.player?.matchParts === "function"
            ? selectedIndices(viewport.player, [part]).length > 0
            : paths.includes(part.part),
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
        next.measureAnchors !== prior.measureAnchors ||
        next.measured !== prior.measured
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
    // (It names every part from the start: one that is not ready has nothing in it.)
    const bare = partial && (manifest?.bodies?.every((body) => body.empty) ?? false);
    setLoadedScene({ bundleKey, file, project, partial, bare });
    // A reload may preserve old overrides or reorder indices. Recompose synchronously
    // before paint, including when a clear arrived while the bundle was downloading.
    adoptAgentHighlight(refs);
    if (refs.flowLayerRef && refs.jointOverridesRef && preserveCamera) {
      syncPartOverrides(refs as InkStageRefs);
    }
    bumpSceneRevision();
    const { selectedParts } = useInkViewerStore.getState();
    if (remap && prior.selectedParts.length > 1) {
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
      syncSelectionAfterLoad(viewport, preserveCamera, postSelection, remap);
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
    // A repeated preview event can wait here while a later revision finishes building.
    // Only a confirmation of this revision can take its preview label away.
    const partial = nextIsPartial;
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
        setLoadedScene({ bundleKey, file: fileKey, project: projectKey, partial });
      } else if (source === "state" && !partial) {
        // (What was up turned out to be all of it.)
        setLoadedScene((scene) =>
          scene.partial ? { ...scene, partial: false, bare: false } : scene,
        );
      }
      return;
    }
    if (goingUp?.file !== fileKey) goingUp?.controller.abort();
    if (bundleAbort !== goingUp?.controller) bundleAbort?.abort();
    const controller = new AbortController();
    bundleAbort = controller;
    inFlightBundleKey = bundleKey;
    const older = nextIsOlder;
    setLoadingBundle(true);
    const unwanted = () =>
      isDisposed() ||
      controller.signal.aborted ||
      viewportRef.current !== viewport ||
      !matchesExpectedProject();
    const superseded = () => unwanted() || inFlightBundleKey !== bundleKey;
    let dropped = superseded;
    const { promise, resolve } = Promise.withResolvers<void>();
    const up = fileKey === null ? null : { file: fileKey, done: promise, controller };

    const run = (async () => {
      try {
        const requestedInstance = parseBundleKey(bundleKey)?.instanceId ?? bundleKey;
        // Downloads can overlap, but a capture must see the upload and its scene identity together.
        const receive = async (base: number | null, signal: AbortSignal, heard: () => void) => {
          const response = await onceConnected(signal, () => {
            heard();
            return inkFetch(
              activeTargetRef.current,
              // The viewport keeps its motion tables across a delta that leaves them unchanged.
              base === null ? "/api/ink/bundle" : `/api/ink/bundle?base=${base}&keep_motion=1`,
              { cache: "no-store", signal },
            );
          });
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
          const bundle = response.body
            ? await viewport.receive(response.body, () => {
                receivedAt = Date.now();
                heard();
              })
            : await response.arrayBuffer();
          if (dropped()) {
            return;
          }
          const isDelta =
            bundle instanceof ArrayBuffer &&
            new TextDecoder().decode(new Uint8Array(bundle, 0, Math.min(4, bundle.byteLength))) ===
              "INKD";
          if (isDelta && base === null) throw new Error("Expected a full scene bundle");
          return {
            bundle,
            isDelta,
            scene: { bundleKey: actualBundleKey, file, project: projectKey },
            revision: Number.isFinite(revision) ? { revision } : {},
          };
        };
        const download = async (base: number | null) => {
          for (;;) {
            const asking = new AbortController();
            request = asking;
            receivedAt = 0;
            // (Its connection can die without a word: no later scene would come either, as each waits for it.)
            let silent: ReturnType<typeof setTimeout> | undefined;
            const heard = () => {
              clearTimeout(silent);
              if (request === asking) silent = setTimeout(() => asking.abort(), SILENT_MS);
            };
            try {
              return await receive(
                base,
                AbortSignal.any([controller.signal, asking.signal]),
                heard,
              );
            } catch (error) {
              if (controller.signal.aborted || !asking.signal.aborted) throw error;
            } finally {
              clearTimeout(silent);
              if (request === asking) request = null;
            }
          }
        };
        // Started before that is up, this would be the whole scene again: of one that comes while a slider is
        // held, many megabytes and a picture that stands still. After it, only what is new. (A model opening
        // was refined ten times while its first picture's shaders were made, up to 50 MB fetched each time.)
        if (goingUp && goingUp.file === fileKey) {
          await goingUp.done;
          if (superseded()) return;
        }
        const opening = fileKey !== null && loadedFile !== fileKey;
        const held = parseBundleKey(loadedBundleKeyRef.current);
        const base =
          deltaBaseTrusted && fileKey !== null && !opening && held?.instanceId === requestedInstance
            ? held.revision
            : null;
        // Its next revisions can come faster than one downloads: the first to arrive is drawn, and they patch it, all
        // that came meanwhile in one. (Each given up for the next, a model filling in stood still for a second.)
        if (up) goingUp = up;
        dropped = up ? unwanted : superseded;
        const first = await download(base);
        if (!first) return;
        // An incompatible delta and its full retry are one scene change. A queued
        // capture must never see the intermediate, unconfirmed scene.
        const upload = async () => {
          // Asked as the scene goes up, not as its download began: the one before may have been going up then.
          const isLoaded = (file: string | null) => file !== null && loadedFile === file;
          if (first.isDelta && isLoaded(first.scene.file)) {
            try {
              await viewport.load(first.bundle, { preserveCamera: true, ...first.revision });
              return { scene: first.scene, again: true };
            } catch {
              if (superseded()) return;
            }
          }
          const full = first.isDelta ? await download(null) : first;
          if (!full || dropped()) return;
          const { file } = full.scene;
          const again = isLoaded(file);
          if (!again) loadedFile = null;
          // A scene overtaken as it went up was on screen all the same: a view the person has moved stays.
          const drawnBefore = file !== null && drawn?.viewport === viewport && drawn.file === file;
          if (kept?.file !== file) kept = null;
          if (!again && !drawnBefore && !kept) onNewModel();
          const going = { viewport, file, placed: drawnBefore && drawn!.placed };
          drawn = going;
          await viewport.load(full.bundle, {
            preserveCamera: again || (drawnBefore && cameraMoved()),
            ...(kept ? { camera: kept.camera } : {}),
            ...full.revision,
          });
          going.placed = true;
          return { scene: full.scene, again };
        };
        await withViewportScene(viewport, async () => {
          if (dropped()) return;
          loadedBundleKeyRef.current = null;
          deltaBaseTrusted = false;
          goingUp = up;
          const loaded = await upload();
          // One that the next revision of its file overtook is up all the same, for that to patch.
          if (loaded && !unwanted()) {
            kept = null;
            showScene(viewport, loaded.scene, loaded.again, older, partial);
          }
        });
      } catch (error) {
        if (!superseded()) {
          onLoadFailed(formatInkError(error));
        }
      } finally {
        if (goingUp === up) goingUp = null;
        resolve();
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
    loadEngineScene: (state) => {
      nextIsOlder = state.older === true;
      nextIsPartial = state.refining === true;
      // The model itself, come to the very scene shown: what is measured on that is measured on it.
      if (
        !nextIsOlder &&
        lastShown?.older &&
        loadedBundleKeyRef.current === engineBundleKey(state)
      ) {
        lastShown = { ...lastShown, older: false };
      }
      return load(
        engineBundleKey(state),
        state.fileAbs ?? state.file ?? null,
        state.project ?? projectRoot,
        "state",
      );
    },
    cancel,
    askAgain: (doubtedAt) => {
      const asked = request;
      if (receivedAt < doubtedAt) return asked?.abort();
      // (What came since may have been read off a connection already dead.)
      const received = receivedAt;
      window.setTimeout(() => {
        if (request === asked && receivedAt === received) asked?.abort();
      }, STILL_COMING_MS);
    },
    distrustDelta: () => {
      deltaBaseTrusted = false;
    },
    keepCamera: (viewport) => {
      if (drawn?.viewport !== viewport || !drawn.placed) return;
      const camera = ownCamera(viewport);
      kept = camera && { file: drawn.file, camera };
    },
    forgetFile: () => {
      if (sending) sending.refused = undefined;
      queued = null;
      // (The newest goes on: the next load drops it, unless it is the very same.)
      if (goingUp?.controller !== bundleAbort) goingUp?.controller.abort();
      goingUp = null;
      loadedFile = null;
      lastShown = null;
    },
  };
}
