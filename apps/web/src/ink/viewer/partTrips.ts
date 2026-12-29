import { projectPoint, type Point } from "../inkMeasure.logic";
import { animateCamera } from "../inkStageFocus";
import { cameraBasis } from "../inkViewCube.logic";
import { affineBox, type ViewportHandle } from "../vendor/ink-viewport.js";
import { currentStageFrame, isCapturingSnapshot, type CameraState } from "./stageFrame";
import { playerFrame } from "./viewportPlayer";
import type { CameraPosePayload, InkStageRefs } from "./types";

/**
 * The view a part's detail flew away from, kept while the detail steps through placements or the
 * model rebuilds under it, and where that flight came to rest. Closing the detail flies back,
 * unless the person moved the camera since: the close-up only reads with the rest ghosted.
 */
export interface PartTrip {
  /** A null home means refit the assembly in the space available on return. */
  readonly home: CameraState | null;
  readonly paths: readonly string[];
  /** Show in 3D on one placement, rather than a highlight in the assembly. */
  readonly closeup: boolean;
  /** The model the home view belongs to; a rebuild keeps it, another model drops the trip. */
  readonly model: string | null;
  destination: CameraPosePayload;
  timer: number;
}

/** The trip under way on each stage. One no longer here never flies home. */
export const partTrips = new WeakMap<InkStageRefs, PartTrip>();

/** Move a covered highlight sideways into the clear lane. Leave an unobstructed view alone. */
export function revealPlacements(
  viewport: ViewportHandle,
  instances: readonly number[],
  camera: CameraState,
): boolean {
  const frame = currentStageFrame();
  const player = playerFrame(viewport.player);
  const { state } = player;
  if (!frame || !state || !player.flyTo || isCapturingSnapshot(viewport)) return false;
  const { left, right, width, height } = frame;
  if (left <= 0 && right >= width) return false;

  // Each corner constrains how far the camera may move along its right axis, in mm.
  // In perspective the same pan moves nearer corners farther across the screen.
  let min = -Infinity;
  let max = Infinity;
  for (const index of instances) {
    for (const i of state.drawnAs(index)) {
      if (state.overrides?.get(i)?.hidden) continue;
      const body = state.bundle.manifest.bodies[state.shown[state.instances[i]!.body]!]!;
      if (body.empty) continue;
      const [lo, hi] = affineBox(state.xf, 12 * i, body.bounds_lo, body.bounds_hi, 0);
      for (let k = 0; k < 8; k++) {
        const point: Point = [k & 1 ? hi[0] : lo[0], k & 2 ? hi[1] : lo[1], k & 4 ? hi[2] : lo[2]];
        const p = projectPoint(point, camera, width, height);
        if (!p) return viewport.player.focusInstances(instances, animateCamera());
        min = Math.max(min, (p.x - right) / p.scale);
        max = Math.min(max, (p.x - left) / p.scale);
      }
    }
  }
  if (min <= 0 && max >= 0) return false;
  if (min > max) return viewport.player.focusInstances(instances, animateCamera());
  const axis = cameraBasis(camera.yaw, camera.pitch).right;
  const shift = (min + max) / 2;
  const pan = (v: Point): Point => [
    v[0] + shift * axis[0],
    v[1] + shift * axis[1],
    v[2] + shift * axis[2],
  ];
  player.flyTo({ ...camera, eye: pan(camera.eye), center: pan(camera.center) }, animateCamera());
  return true;
}
