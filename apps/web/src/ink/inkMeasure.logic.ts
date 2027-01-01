import { resolvePart } from "./inkStageFocus";
import { cameraBasis } from "./inkViewCube.logic";
import type { PickResult, ViewportHandle } from "./vendor/ink-viewport.js";
import type { InkSelectionSummary } from "./viewer/types";

export type Point = PickResult["point"];
type Camera = ReturnType<ViewportHandle["player"]["getCameraState"]>;

export function distance(a: Point, b: Point) {
  const delta: Point = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  return { total: Math.hypot(...delta), delta };
}

/** Viewer precision without trailing zeros or negative zero. */
export function mm(value: number) {
  return Number(value.toFixed(3)) + " mm";
}

// Inverse of ink-viewport's pick ray: Z up, angles in degrees, 30° vertical field of view.
export function projectPoint(point: Point, camera: Camera, width: number, height: number) {
  const { right, up, toEye } = cameraBasis(camera.yaw, camera.pitch);
  const along = (axis: readonly [number, number, number]) =>
    (point[0] - camera.eye[0]) * axis[0] +
    (point[1] - camera.eye[1]) * axis[1] +
    (point[2] - camera.eye[2]) * axis[2];
  const depth = camera.orthographic ? distance(camera.eye, camera.center).total : -along(toEye);
  if (depth <= 0 || !width || !height) return null;
  const scale = height / (2 * Math.tan(Math.PI / 12) * depth);
  return {
    scale,
    x: width / 2 + scale * along(right),
    y: height / 2 - scale * along(up),
  };
}

export function selectHit(
  previous: readonly InkSelectionSummary[],
  hit: PickResult | null,
  extend: boolean,
): readonly InkSelectionSummary[] {
  if (!hit) return [];
  const picked = {
    part: hit.path,
    instance: hit.instance,
    point: hit.fromPreviousScene ? null : hit.point,
  };
  if (!extend) return [picked];
  const retained = previous.filter((part) => part.instance !== hit.instance);
  return retained.length === previous.length ? [...previous, picked] : retained;
}

/** All occurrences of an exact pick, excluding child paths and substring matches. */
export function exactPathIndices(paths: readonly string[], part: string): number[] {
  const indices: number[] = [];
  for (let i = 0; i < paths.length; i++) {
    if (paths[i] === part) indices.push(i);
  }
  return indices;
}

function partIndices(player: ViewportHandle["player"], part: InkSelectionSummary) {
  if (part.instance != null) return [part.instance];
  if (part.exact) return exactPathIndices(player.getInstancePaths(), part.part);
  if (part.match === "placement")
    return resolvePart(player, part.part, part.match)?.instances ?? [];
  return player.matchParts(part.part);
}

/** `parts` one instance at a time, so a whole part picked by name can lose one of its bodies. */
export function exactParts(
  player: ViewportHandle["player"],
  parts: readonly InkSelectionSummary[],
): readonly InkSelectionSummary[] {
  const paths = player.getInstancePaths();
  return parts.flatMap((part) =>
    part.instance == null
      ? partIndices(player, part).map((instance): InkSelectionSummary => ({
          part: paths[instance] ?? part.part,
          instance,
          point: null,
        }))
      : [part],
  );
}

export function selectedIndices(
  player: ViewportHandle["player"],
  parts: readonly InkSelectionSummary[],
) {
  return parts.flatMap((part) => partIndices(player, part));
}
