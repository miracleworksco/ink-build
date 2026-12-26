import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import type { MessageResolver } from "../../i18n/messages";
import { inkJsonRequest } from "../inkApi";
import { shortPartName } from "../inkMarkup.logic";
import { selectedIndices } from "../inkMeasure.logic";
import { useInkMarkupStore } from "../inkMarkupStore";
import { activeOverlayIds } from "../inkOverlays.logic";
import { useInkSectionCutStore } from "../inkSectionCut";
import { useInkProcurementStore } from "../useInkProcurement";
import type { ViewportHandle } from "../vendor/ink-viewport.js";
import { agentHighlights, type OverrideLayers } from "./partOverrides";
import { NO_OVERLAYS, type InkSelectionSummary } from "./types";
import {
  CLEARED_MEASURE,
  selectLocalParamPreview,
  selectManualJointsActive,
  useInkViewerStore,
  type InkMeasurement,
} from "./viewerStore";

/** Every way the parts can be drawn differently is a mode, and so is every tool over the model. */
export type ViewerModeId = keyof OverrideLayers | "draw" | "measure" | "cut" | "selection";

export interface ViewerMode {
  /**
   * What the mode is on (a part's name, a count, or "" for none), or null while it is off. Always
   * read from the live state it describes, so the list can never drift from what is drawn.
   */
  readonly active: () => string | null;
  readonly label: (resolve: MessageResolver, on: string) => string;
  /** The one way out, whichever control asks. Undoes everything the mode did. */
  readonly exit: () => void;
  /** Whether Escape exits it. A state built up on purpose waits for its own ×. */
  readonly escape: boolean;
  /** Show all exits it: it hides, fades or cuts away part of the model. */
  readonly restoresAll?: boolean;
}

const viewer = useInkViewerStore.getState;
const on = (active: boolean) => (active ? "" : null);
const selectedNames = () =>
  viewer()
    .selectedParts.map((item) => shortPartName(item.part))
    .join(", ");

/** Measure on or off, as its button and the M key do: drawing stops, and the points start over. */
export function setInkMeasuring(measuring: boolean): void {
  if (measuring) useInkMarkupStore.getState().setActive(false);
  useInkViewerStore.setState({ measuring, ...CLEARED_MEASURE });
}

/** The points picked so far. Two are a measurement, which outlives the next one's first point. */
export function setMeasurement(picked: InkMeasurement): void {
  useInkViewerStore.setState({
    measurePoints: picked.points,
    measureAnchors: picked.anchors,
    ...(picked.points.length === 2 ? { measured: picked } : {}),
  });
}

/** Closes the part open in Parts. Its detail unmounts, which puts the model and camera back. */
export function closePartDetail(): void {
  useInkProcurementStore.getState().setPartKey(null);
}

/** Hides instances, and closes a detail that would be left showing a part no longer there. */
export function hideInstances(player: ViewportHandle["player"], instances: readonly number[]) {
  const { hidden, inspected } = viewer();
  const next = [...new Set([...hidden, ...instances])];
  useInkViewerStore.setState({ hidden: next });
  const left = player
    .getInstancePaths()
    .some((path, index) => inspected?.paths.includes(path) && !next.includes(index));
  if (inspected && !left) closePartDetail();
  return next;
}

/** Hides these parts. A selection that would be left naming one of them goes too. */
export function hideParts(
  player: ViewportHandle["player"] | undefined,
  parts: readonly InkSelectionSummary[],
): void {
  if (!player || parts.length === 0) return;
  const hidden = hideInstances(player, selectedIndices(player, parts));
  const { actions, selectedParts } = viewer();
  if (selectedIndices(player, selectedParts).some((index) => hidden.includes(index)))
    actions.clearSelection();
}

/** Fades everything but these parts, which become the selection. */
export function isolateParts(parts: readonly InkSelectionSummary[]): void {
  if (parts.length === 0) return;
  if (parts !== viewer().selectedParts) viewer().actions.selectParts(parts);
  useInkViewerStore.setState({ isolated: true });
}

/** Isolates the selection, or ends its isolation. */
export function toggleIsolation(): void {
  if (viewer().isolated) VIEWER_MODES.isolate.exit();
  else isolateParts(viewer().selectedParts);
}

/** The engine holds the agent's highlight, so the engine drops it; the view need not wait for that. */
function clearAgentHighlight(): void {
  const { activeTarget, agent } = viewer();
  useInkViewerStore.setState({ agent: null, agentClearing: agent });
  const undo = () => {
    // Only the current clear may put its highlight back. A newer clear, highlight or scene has
    // replaced it, and an engine that now reports none has nothing to put back.
    if (viewer().agentClearing === agent && agentHighlights(viewer().engineState))
      useInkViewerStore.setState({ agent, agentClearing: null });
  };
  void inkJsonRequest(
    "/api/ink/inspect",
    { ghost: false, keep: [], clear_colors: true },
    activeTarget,
  ).then(({ ok }) => {
    if (!ok) undo();
  }, undo);
}

/**
 * The viewer's modes, in the order Escape leaves them: the tool in hand first, then the narrowest
 * look at the model. Isolate comes before the part open in Parts because it is always the newer of
 * the two (opening another part ends isolation) and is the one drawn.
 */
export const VIEWER_MODES: Readonly<Record<ViewerModeId, ViewerMode>> = {
  draw: {
    active: () => on(useInkMarkupStore.getState().active),
    label: (resolve) => resolve(msg({ context: "viewer mode, marking up the model" })`Drawing`),
    exit: () => useInkMarkupStore.getState().setActive(false),
    escape: true,
  },
  measure: {
    active: () => on(viewer().measuring),
    label: (resolve) => resolve(msg("Measuring")),
    exit: () => setInkMeasuring(false),
    escape: true,
  },
  cut: {
    active: () => on(useInkSectionCutStore.getState().active),
    label: (resolve) => resolve(msg("Section cut")),
    exit: () => useInkSectionCutStore.getState().close(),
    escape: true,
    restoresAll: true,
  },
  isolate: {
    active: () => (viewer().isolated ? selectedNames() : null),
    label: (resolve, on) => resolve(msg`Isolated: ${{ part: on }}`),
    exit: () => useInkViewerStore.setState({ isolated: false }),
    escape: true,
    restoresAll: true,
  },
  inspect: {
    active: () => viewer().inspected?.name ?? null,
    label: (resolve, on) => resolve(msg`Showing ${{ part: on }}`),
    exit: closePartDetail,
    escape: true,
    restoresAll: true,
  },
  selection: {
    active: () => selectedNames() || null,
    label: (resolve, on) => resolve(msg`Selected: ${{ part: on }}`),
    exit: () => viewer().actions.clearSelection(),
    escape: true,
  },
  agent: {
    active: () => on(viewer().agent !== null),
    label: (resolve) => resolve(msg("Agent highlighting")),
    exit: clearAgentHighlight,
    escape: true,
    restoresAll: true,
  },
  explode: {
    active: () => on(viewer().explodeOpen),
    label: (resolve) => resolve(msg("Exploded view")),
    exit: () => viewer().closeExplode(),
    escape: true,
  },
  overlay: {
    active: () => {
      const { engineState, overlaySelection } = viewer();
      const overlays = engineState?.overlays ?? NO_OVERLAYS;
      const [id] = activeOverlayIds(overlays, overlaySelection);
      return overlays.find((overlay) => overlay.id === id)?.title ?? null;
    },
    label: (_resolve, on) => on,
    exit: () => viewer().actions.selectOverlay({ kind: "none" }),
    escape: false,
    restoresAll: true,
  },
  hidden: {
    active: () => (viewer().hidden.length ? String(viewer().hidden.length) : null),
    label: (resolve, on) => resolve(msg`${{ count: on }} hidden`),
    exit: () => useInkViewerStore.setState({ hidden: [] }),
    escape: false,
    restoresAll: true,
  },
  pose: {
    active: () =>
      selectManualJointsActive(viewer())
        ? "pose"
        : selectLocalParamPreview(viewer())
          ? "values"
          : null,
    label: (resolve, on) => resolve(on === "pose" ? msg("Preview pose") : msg("Preview values")),
    exit: () => {
      viewer().resetAllJoints();
      viewer().resetAllParams();
    },
    escape: false,
  },
};

const MODES = Object.entries(VIEWER_MODES) as [ViewerModeId, ViewerMode][];

/** What is on now, in Escape's order: each mode's id and what it is on. */
export function activeViewerModes(): readonly (readonly [ViewerModeId, string])[] {
  return MODES.flatMap(([id, mode]) => {
    const detail = mode.active();
    return detail === null ? [] : [[id, detail] as const];
  });
}

/** Leaves every mode that hides, fades or cuts away part of the model. */
export function showAllParts(): void {
  for (const [, mode] of MODES) if (mode.restoresAll && mode.active() !== null) mode.exit();
}

/** Leaves the top mode Escape may leave, and says whether there was one. */
export function exitTopViewerMode(): boolean {
  const top = MODES.find(([, mode]) => mode.escape && mode.active() !== null);
  top?.[1].exit();
  return top !== undefined;
}

const STORES = [useInkViewerStore, useInkMarkupStore, useInkSectionCutStore];
const subscribe = (changed: () => void) => {
  const stops = STORES.map((store) => store.subscribe(changed));
  return () => {
    for (const stop of stops) stop();
  };
};
// A string, so playback and drags, which change these stores every frame, re-render nothing.
const snapshot = () => JSON.stringify(activeViewerModes());

export function useActiveViewerModes(): ReturnType<typeof activeViewerModes> {
  return JSON.parse(useSyncExternalStore(subscribe, snapshot, snapshot)) as ReturnType<
    typeof activeViewerModes
  >;
}
