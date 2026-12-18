import { cameraPoseMoved } from "../inkMarkup.logic";
import { WORKSHOP_BOT_SIZE as BOT_SIZE } from "../workshopBotArt";
import type { WebGpuPlayer } from "../vendor/ink-viewport.js";
import type { VisibleRows } from "../vendor/player/player";
import { playerFrame } from "./viewportPlayer";
import { currentStageFrame, type InkStageFrame } from "./stageFrame";

export interface PartPointer {
  readonly x: number;
  readonly y: number;
  readonly side: "left" | "right";
}

export const LEADER = 32;
const ROW_SPACING = 16;
const ROW_COUNT = 17;

/** Step inward on solid pixels, without crossing a hole or the gap between occurrences. */
export function placePointer(frame: InkStageFrame, picture: VisibleRows): PartPointer | null {
  // Unfinished rays prove neither an open backdrop nor a clear approach to the part.
  if (picture.rows.some((row) => !row.complete)) return null;
  const [pixel] = picture.pixel;
  const edges = picture.rows.map(({ y, runs, scene }) => {
    const first = runs[0];
    const last = runs.at(-1);
    const left = first?.[0] ?? Infinity;
    const right = last?.[1] ?? -Infinity;
    const inset =
      first && last
        ? Math.min(
            Math.round(6 / pixel),
            Math.round((first[1] - left) / pixel),
            Math.round((right - last[0]) / pixel),
            Math.floor(Math.round((right - left) / pixel) / 2),
          ) * pixel
        : 0;
    return {
      y,
      left,
      right,
      inset,
      sceneLeft: scene?.[0] ?? Infinity,
      sceneRight: scene?.[1] ?? -Infinity,
    };
  });
  const margin = BOT_SIZE / 2 + 8;
  const mid = (frame.top + frame.bottom) / 2;
  edges.sort((a, b) => Math.abs(a.y - mid) - Math.abs(b.y - mid));
  let fallback: PartPointer | null = null;
  for (const { y, left, right, inset } of edges) {
    if (left > right || y < frame.top + margin || y > frame.bottom - margin) continue;
    // Keep the entire character outside the part's silhouette, even on a sloping edge.
    const nearby = edges.filter((edge) => Math.abs(edge.y - y) <= margin);
    const sides =
      left - frame.left >= frame.right - right
        ? (["left", "right"] as const)
        : (["right", "left"] as const);
    for (const side of sides) {
      const x = side === "left" ? left + inset : right - inset;
      const edge = side === "left" ? x - LEADER : x + LEADER;
      const room = side === "left" ? edge - frame.left : frame.right - edge;
      if (room < BOT_SIZE + 8 || x < frame.left + 8 || x > frame.right - 8) continue;
      // Prefer an empty backdrop even if it means pointing a little above or below center.
      if (nearby.every((row) => (side === "left" ? row.sceneLeft > edge : row.sceneRight < edge)))
        return { x, y, side };
      if (
        !fallback &&
        nearby.every((row) => (side === "left" ? row.left > edge : row.right < edge))
      )
        fallback = { x, y, side };
    }
  }
  return fallback;
}

async function readPart(
  player: ReturnType<typeof playerFrame>,
  frame: InkStageFrame,
  instance: number,
) {
  const center = (frame.top + frame.bottom) / 2;
  const rows = Array.from(
    { length: ROW_COUNT },
    (_, i) => center + (i - (ROW_COUNT - 1) / 2) * ROW_SPACING,
  );
  const picture = await player.visibleRows(instance, rows);
  return picture && placePointer(frame, picture);
}

/** Focus accepts fuzzy queries and groups. Only indicate an unambiguous occurrence. */
export function uniqueOccurrence(paths: readonly string[], query: string) {
  const part = query.trim().toLowerCase();
  if (!part || part === "*") return -1;
  let match = -1;
  for (const [index, path] of paths.entries()) {
    const name = path.toLowerCase();
    if (name.startsWith(`${part}/`)) return -1;
    if (name !== part && !name.endsWith(`/${part}`)) continue;
    if (match !== -1) return -1;
    match = index;
  }
  return match;
}

/** Only the accepted focus owns this short-lived gesture. No work while the stage is idle. */
export function pointAtPart(
  source: WebGpuPlayer,
  part: string,
  show: (pointer: PartPointer | null) => void,
) {
  const player = playerFrame(source);
  const frame = currentStageFrame();
  const { state, canvas, fly, time } = player;
  if (!frame || !state || !canvas || !Number.isFinite(player.pickEpoch)) return;
  const instance = uniqueOccurrence(player.getInstancePaths?.() ?? [], part);
  if (instance < 0) return;
  const { eye, center } = fly?.to ?? player.getCameraState();
  const destination = { eye, target: center };
  let frameId = 0;
  let epoch: number | undefined;
  let stopped = false;
  let until = performance.now() + 1200;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frameId);
    canvas.removeEventListener("pointerdown", stop);
    canvas.removeEventListener("wheel", stop);
    document.removeEventListener("visibilitychange", stop);
    show(null);
  };
  const current = () =>
    !stopped &&
    performance.now() < until &&
    !document.hidden &&
    currentStageFrame() === frame &&
    player.state === state &&
    !player.playing &&
    player.time === time &&
    (!player.fly || player.fly === fly) &&
    (epoch === undefined || epoch === player.pickEpoch);
  const watch = () => {
    if (!current()) return stop();
    frameId = requestAnimationFrame(watch);
    // A pending glass pass can still change which surface is in front.
    if (
      epoch !== undefined ||
      player.fly ||
      player.inFlight ||
      player.sheetsOverrideLoading ||
      !(player.restSample > 0)
    )
      return;
    // An orbit or SpaceMouse can interrupt the flight without a canvas event.
    const pose = player.getCameraState();
    if (cameraPoseMoved(destination, { eye: pose.eye, target: pose.center })) return stop();
    epoch = player.pickEpoch;
    void readPart(player, frame, instance).then((pointer) => {
      if (stopped) return;
      if (!pointer || !current()) return stop();
      until = performance.now() + 2200;
      show(pointer);
    }, stop);
  };
  canvas.addEventListener("pointerdown", stop, { passive: true });
  canvas.addEventListener("wheel", stop, { passive: true });
  document.addEventListener("visibilitychange", stop);
  frameId = requestAnimationFrame(watch);
  return stop;
}
