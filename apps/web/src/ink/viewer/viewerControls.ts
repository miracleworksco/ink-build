// Replies go to the agent that asked, never to the user: they stay in English like other agent text.
/* oxlint-disable t3code/no-untranslated-copy */
import type {
  InkMeasureBasis,
  InkMeasureEnd,
  InkMeasurement,
  InkViewerControlCommand,
  InkViewerControlEvent,
  InkViewerControlReply,
  InkViewerControlResult,
  InkViewerControlState,
  InkVec3,
} from "@t3tools/contracts";

import { inkJsonRequest, type InkApiTarget } from "../inkApi";
import { selectedIndices } from "../inkMeasure.logic";
import { clampExplode } from "../inkExplode.logic";
import { useInkMarkupStore } from "../inkMarkupStore";
import { useInkSectionCutStore, type SceneBox, type SectionAxis } from "../inkSectionCut";
import { focusQueryCandidates } from "../inkStageFocus";
import type { ViewportHandle } from "../vendor/ink-viewport.js";
import { engineBundleKey, type InkSelectionSummary, type InkStageRefs } from "./types";
import { readExplodeInstances } from "./useInkExplodeController";
import { CLEARED_MEASURE, useInkViewerStore } from "./viewerStore";
import { readSectionBounds } from "./viewportCamera";

/** A reply before its request id: each variant keeps its own fields. */
type Reply = InkViewerControlReply extends infer R
  ? R extends unknown
    ? Omit<R, "request_id">
    : never
  : never;
type Box = readonly [InkVec3, InkVec3];

/** How long a command waits for the scene it names to finish loading in this tab. */
const SCENE_CATCH_UP_MS = 4_000;
const AXES = ["x", "y", "z"] as const;

export function isViewerControlEvent(value: unknown): value is InkViewerControlEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Partial<InkViewerControlEvent>;
  return (
    event.type === "viewer_control" &&
    typeof event.request_id === "string" &&
    typeof event.bundle_revision === "number" &&
    typeof event.command === "object" &&
    event.command !== null
  );
}

export interface ViewerControlContext {
  readonly refs: InkStageRefs;
  /** The thread this stage shows, the scene key on screen, and whether a page covers it. */
  readonly shown: () => {
    readonly key: string | null;
    readonly threadId: string | null;
    readonly covered: boolean;
  };
  readonly isDisposed: () => boolean;
  /** How long to wait for the named scene to land here; tests shorten it. */
  readonly catchUpMs?: number;
}

const round = (value: number) => Math.round(value * 1000) / 1000;
const roundPoint = (point: readonly number[]): InkVec3 => [
  round(point[0]!),
  round(point[1]!),
  round(point[2]!),
];

function sceneProblem(event: InkViewerControlEvent, ctx: ViewerControlContext): Reply | null {
  const shown = ctx.shown();
  if (event.origin && event.origin !== shown.threadId)
    return {
      ok: false,
      reason: "other_chat",
      detail: "This Ink Build window is not showing that chat.",
    };
  const key = `${event.instance_id ?? "default"}:${event.bundle_revision}`;
  const { engineState } = useInkViewerStore.getState();
  if (!engineState || engineBundleKey(engineState) !== key)
    return {
      ok: false,
      reason: "stale_model",
      detail: `The viewer shows revision ${engineState?.bundleRevision ?? "none"}, not ${event.bundle_revision}.`,
    };
  if (ctx.refs.loadedBundleKeyRef.current !== key || shown.key !== key)
    return { ok: false, reason: "not_shown", detail: "That revision is still loading." };
  if (document.hidden || shown.covered)
    return {
      ok: false,
      reason: "not_shown",
      detail: "The 3D viewer is hidden behind another page.",
    };
  if (useInkMarkupStore.getState().active)
    return { ok: false, reason: "not_shown", detail: "The user is annotating the 3D view." };
  return null;
}

/** Waits a moment for a scene the server already sees to land here, then reports what blocks. */
async function sceneReady(event: InkViewerControlEvent, ctx: ViewerControlContext) {
  const deadline = performance.now() + (ctx.catchUpMs ?? SCENE_CATCH_UP_MS);
  let problem = sceneProblem(event, ctx);
  while (
    problem &&
    problem.ok === false &&
    problem.reason !== "other_chat" &&
    performance.now() < deadline &&
    !ctx.isDisposed()
  ) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    problem = sceneProblem(event, ctx);
  }
  return problem;
}

/** Each name's instances on screen, through the same lookups Show in 3D uses. */
function resolveParts(viewport: ViewportHandle, queries: readonly string[]) {
  const paths = viewport.player.getInstancePaths();
  const found: InkSelectionSummary[] = [];
  const unmatched: string[] = [];
  const seen = new Set<number>();
  for (const query of queries) {
    let matches: number[] = [];
    for (const candidate of focusQueryCandidates(query)) {
      if (candidate === "*") continue;
      matches = viewport.player.matchParts(candidate);
      if (matches.length) break;
    }
    if (!matches.length) unmatched.push(query);
    for (const index of matches) {
      if (seen.has(index) || paths[index] === undefined) continue;
      seen.add(index);
      found.push({ part: paths[index], instance: index, point: null });
    }
  }
  return { found, unmatched };
}

function sectionState(): InkViewerControlState["sectionCut"] {
  const cut = useInkSectionCutStore.getState();
  const lo = cut.bounds?.[0][cut.axis];
  const hi = cut.bounds?.[1][cut.axis];
  const position = cut.active ? cut.position : null;
  const range = lo !== undefined && hi !== undefined ? ([round(lo), round(hi)] as const) : null;
  return {
    active: cut.active,
    axis: AXES[cut.axis],
    positionMm: position === null ? null : round(position),
    offsetMm: position === null || !range ? null : round(position - (lo! + hi!) / 2),
    normalized:
      position === null || !range || hi === lo ? null : round((position - lo!) / (hi! - lo!)),
    flipped: cut.flipped,
    rangeMm: cut.active ? range : null,
  };
}

function viewerControlState(refs: InkStageRefs): InkViewerControlState {
  const viewer = useInkViewerStore.getState();
  const paths = refs.viewportRef.current?.player.getInstancePaths() ?? [];
  return {
    bundleRevision: viewer.engineState?.bundleRevision ?? 0,
    explode: { open: viewer.explodeOpen, factor: round(viewer.explode) },
    sectionCut: sectionState(),
    selected: viewer.selectedParts.map((part) => part.part),
    isolated: viewer.isolated,
    hidden: viewer.hidden.flatMap((index) => (paths[index] === undefined ? [] : [paths[index]])),
    measuring: viewer.measuring,
  };
}

function invalid(detail: string): Reply {
  return { ok: false, reason: "invalid", detail };
}

function applySectionCut(
  command: Extract<InkViewerControlCommand, { kind: "section_cut" }>,
  viewport: ViewportHandle,
): string | null {
  const cut = useInkSectionCutStore;
  if (command.clear) {
    cut.getState().close();
    return null;
  }
  const axis = command.axis ? (AXES.indexOf(command.axis) as SectionAxis) : cut.getState().axis;
  if (!cut.getState().active) cut.setState({ active: true, axis, position: null });
  else cut.getState().setAxis(axis);
  // The stage places a fresh cut on the model's mid-plane as the store changes. Without it
  // (no stage mounted yet) the box comes from the viewport here.
  let state = cut.getState();
  if (state.position === null || !state.bounds) {
    const bounds = readSectionBounds(viewport);
    if (!bounds) return "The model has no box to cut across yet.";
    state.place(bounds as SceneBox, null);
    state = cut.getState();
  }
  const bounds = state.bounds!;
  const lo = bounds[0][axis]!;
  const hi = bounds[1][axis]!;
  if (command.normalized !== undefined)
    state.setPosition(lo + Math.min(1, Math.max(0, command.normalized)) * (hi - lo));
  else if (command.offsetMm !== undefined) state.setPosition((lo + hi) / 2 + command.offsetMm);
  if (command.flipped !== undefined) cut.setState({ flipped: command.flipped });
  return null;
}

function unionBox(boxes: readonly Box[]): Box | null {
  if (!boxes.length) return null;
  const lo = [...boxes[0]![0]];
  const hi = [...boxes[0]![1]];
  for (const [boxLo, boxHi] of boxes) {
    for (let axis = 0; axis < 3; axis++) {
      lo[axis] = Math.min(lo[axis]!, boxLo[axis]!);
      hi[axis] = Math.max(hi[axis]!, boxHi[axis]!);
    }
  }
  return [lo as unknown as InkVec3, hi as unknown as InkVec3];
}

const boxCenter = (box: Box): InkVec3 => [
  (box[0][0] + box[1][0]) / 2,
  (box[0][1] + box[1][1]) / 2,
  (box[0][2] + box[1][2]) / 2,
];

/** The closest pair of points between two boxes; where they overlap on an axis, its middle. */
function boxGap(a: Box, b: Box): readonly [InkVec3, InkVec3] {
  const from: number[] = [];
  const to: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const [aLo, aHi, bLo, bHi] = [a[0][axis]!, a[1][axis]!, b[0][axis]!, b[1][axis]!];
    let at: readonly [number, number];
    if (aHi < bLo) at = [aHi, bLo];
    else if (bHi < aLo) at = [aLo, bHi];
    else {
      const middle = (Math.max(aLo, bLo) + Math.min(aHi, bHi)) / 2;
      at = [middle, middle];
    }
    from.push(at[0]);
    to.push(at[1]);
  }
  return [from as unknown as InkVec3, to as unknown as InkVec3];
}

const clampToBox = (point: InkVec3, box: Box): InkVec3 =>
  [0, 1, 2].map((axis) =>
    Math.min(Math.max(point[axis]!, box[0][axis]!), box[1][axis]!),
  ) as unknown as InkVec3;

interface ResolvedEnd {
  readonly label: string | null;
  readonly box: Box | null;
  readonly point: InkVec3 | null;
  readonly anchor: number | null;
}

function resolveEnd(
  end: InkMeasureEnd | undefined,
  viewport: ViewportHandle,
  boxes: ReturnType<typeof readExplodeInstances>,
): ResolvedEnd | string {
  if (!end || (end.part === undefined && end.pointMm === undefined))
    return "Give both ends of the measurement: a part or a point.";
  if (end.pointMm) {
    if (end.pointMm.length !== 3 || !end.pointMm.every(Number.isFinite))
      return "A point needs three finite millimetre coordinates.";
    return { label: null, box: null, point: end.pointMm, anchor: null };
  }
  const { found, unmatched } = resolveParts(viewport, [end.part!]);
  if (unmatched.length || !boxes) return `No part on screen matches "${end.part}".`;
  const box = unionBox(
    found.flatMap((part) => {
      const instance = boxes[part.instance!];
      return instance && instance.lo.every(Number.isFinite)
        ? [[instance.lo, instance.hi] as Box]
        : [];
    }),
  );
  if (!box) return `"${end.part}" has no drawn shape to measure.`;
  return {
    label: found.length === 1 ? found[0]!.part : end.part!,
    box,
    point: null,
    // A pin rides with one instance; a name matching several measures their combined box.
    anchor: found.length === 1 ? (found[0]!.instance ?? null) : null,
  };
}

function measure(
  command: Extract<InkViewerControlCommand, { kind: "measure" }>,
  viewport: ViewportHandle,
): InkMeasurement | string | null {
  if (command.clear) {
    useInkViewerStore.setState({ measuring: false, ...CLEARED_MEASURE });
    return null;
  }
  const boxes = readExplodeInstances(viewport);
  const from = resolveEnd(command.from, viewport, boxes);
  if (typeof from === "string") return from;
  const to = resolveEnd(command.to, viewport, boxes);
  if (typeof to === "string") return to;
  const asked: InkMeasureBasis = command.basis ?? "center";
  let a: InkVec3;
  let b: InkVec3;
  let basis: InkMeasurement["basis"];
  let note: string;
  if (from.point && to.point) {
    [a, b] = [from.point, to.point];
    basis = "points";
    note = "Between the two points given, in model millimetres.";
  } else if (asked === "gap") {
    basis = "gap";
    if (from.box && to.box) [a, b] = boxGap(from.box, to.box);
    else if (from.box) [a, b] = [clampToBox(to.point!, from.box), to.point!];
    else [a, b] = [from.point!, clampToBox(from.point!, to.box!)];
    note =
      "Between the parts' axis-aligned bounding boxes as assembled at the current pose: an estimate and a lower bound on the true clearance, 0 where the boxes overlap. Run an Ink clearance check for the exact value.";
  } else {
    basis = "center";
    a = from.point ?? boxCenter(from.box!);
    b = to.point ?? boxCenter(to.box!);
    note =
      "Between the centers of the parts' bounding boxes as assembled at the current pose, not their closest surfaces.";
  }
  useInkMarkupStore.getState().setActive(false);
  useInkViewerStore.setState({
    measuring: true,
    // Unrounded, so the readout and the returned distance round the same number.
    measurePoints: [
      [a[0], a[1], a[2]],
      [b[0], b[1], b[2]],
    ],
    measureAnchors: [from.anchor, to.anchor],
  });
  const delta = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  return {
    distanceMm: round(Math.hypot(delta[0]!, delta[1]!, delta[2]!)),
    dxMm: round(delta[0]!),
    dyMm: round(delta[1]!),
    dzMm: round(delta[2]!),
    from: { part: from.label, pointMm: roundPoint(a) },
    to: { part: to.label, pointMm: roundPoint(b) },
    basis,
    note,
  };
}

function applyParts(
  command: Extract<InkViewerControlCommand, { kind: "parts" }>,
  viewport: ViewportHandle,
): Reply | { readonly unmatched: readonly string[] } {
  const viewer = useInkViewerStore.getState();
  const queries = command.parts ?? [];
  const { found, unmatched } = resolveParts(viewport, queries);
  const needsParts =
    command.action === "select" || command.action === "hide" || command.action === "show";
  if (needsParts && !queries.length)
    return invalid(`"${command.action}" needs the parts to act on.`);
  if (queries.length && !found.length)
    return invalid(`No part on screen matches ${unmatched.map((name) => `"${name}"`).join(", ")}.`);
  const named = new Set(found.map((part) => part.instance!));
  // Asking to see parts shows them: a hidden part would stay invisible, and isolating only hidden
  // parts would ghost the whole model.
  const reveal = () => {
    if (viewer.hidden.some((index) => named.has(index)))
      useInkViewerStore.setState({ hidden: viewer.hidden.filter((index) => !named.has(index)) });
  };
  switch (command.action) {
    case "select":
      reveal();
      viewer.actions.selectParts(found);
      useInkViewerStore.setState({ isolated: false });
      break;
    case "isolate":
      if (found.length) {
        reveal();
        viewer.actions.selectParts(found);
      } else if (!viewer.selectedParts.length)
        return invalid("Name the parts to isolate, or select some first.");
      useInkViewerStore.setState({ isolated: true });
      break;
    case "hide": {
      const hiddenNow = new Set([...viewer.hidden, ...named]);
      useInkViewerStore.setState({ hidden: [...hiddenNow] });
      // As the pill's Hide does, a part with nothing left on screen leaves the selection; an
      // emptied selection ends isolation.
      const kept = viewer.selectedParts.filter((part) =>
        selectedIndices(viewport.player, [part]).some((index) => !hiddenNow.has(index)),
      );
      if (kept.length !== viewer.selectedParts.length) viewer.actions.selectParts(kept);
      break;
    }
    case "show":
      reveal();
      break;
    case "show_all":
      useInkViewerStore.setState({ hidden: [], isolated: false });
      break;
    case "clear_selection":
      viewer.actions.clearSelection();
      break;
  }
  return { unmatched };
}

/** Applies one command to the scene on screen, through the same state as the viewer's own controls. */
function applyViewerControl(command: InkViewerControlCommand, refs: InkStageRefs): Reply {
  const viewport = refs.viewportRef.current;
  if (!viewport) return { ok: false, reason: "not_shown", detail: "No 3D viewer is running." };
  const viewer = useInkViewerStore.getState();
  let extra: Omit<InkViewerControlResult, "state"> = {};
  switch (command.kind) {
    case "explode": {
      if (!Number.isFinite(command.factor))
        return invalid("`factor` must be a number from 0 to 1.");
      const factor = clampExplode(command.factor);
      if (factor > 0) viewer.setExplode(factor);
      else viewer.closeExplode();
      break;
    }
    case "section_cut": {
      const problem = applySectionCut(command, viewport);
      if (problem) return invalid(problem);
      break;
    }
    case "measure": {
      const measurement = measure(command, viewport);
      if (typeof measurement === "string") return invalid(measurement);
      if (measurement) extra = { measurement };
      break;
    }
    case "parts": {
      const outcome = applyParts(command, viewport);
      if ("ok" in outcome) return outcome;
      if (outcome.unmatched.length) extra = { unmatched: outcome.unmatched };
      break;
    }
    case "view":
      if (command.view === "home") viewer.actions.resetView();
      else if (command.view === "selection") viewer.actions.frameSelection();
      else viewer.actions.setView(command.view);
      break;
    default:
      return invalid("Unknown viewer control.");
  }
  return { ok: true, result: { state: viewerControlState(refs), ...extra } };
}

/**
 * Answers one agent command: waits briefly for the scene it names, reveals this chat's own stage
 * as a bot's camera move does, applies it, and replies once.
 */
export async function answerViewerControl(
  event: InkViewerControlEvent,
  ctx: ViewerControlContext,
  target: InkApiTarget | null,
): Promise<void> {
  const problem = await sceneReady(event, ctx);
  let reply: Reply;
  // A stage closing mid-wait still answers, so the agent hears at once rather than at the deadline.
  if (ctx.isDisposed()) reply = { ok: false, reason: "not_shown", detail: "The 3D viewer closed." };
  else if (problem) reply = problem;
  else {
    const viewer = useInkViewerStore.getState();
    if (!viewer.open && event.origin) viewer.setOpen(true);
    reply = useInkViewerStore.getState().open
      ? applyViewerControl(event.command, ctx.refs)
      : { ok: false, reason: "not_shown", detail: "The 3D viewer is closed." };
  }
  await inkJsonRequest(
    "/api/ink/viewer-control-reply",
    { request_id: event.request_id, ...reply },
    target,
  ).catch(() => undefined);
}
