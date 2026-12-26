import type { WebGpuPlayer } from "../vendor/ink-viewport.js";

// Snapshot restoration and pointer placement need the current frame and in-flight
// camera, which the public handle doesn't expose. Keep that dependency in one place.
type PlayerFrame = {
  readonly fly: WebGpuPlayer["fly"];
  readonly zoomLeft: WebGpuPlayer["zoomLeft"];
  readonly state: WebGpuPlayer["state"];
  readonly gbufState: WebGpuPlayer["gbufState"];
  readonly dirty: WebGpuPlayer["dirty"];
  readonly passes: WebGpuPlayer["passes"];
  readonly pickEpoch: WebGpuPlayer["pickEpoch"];
  readonly canvas: WebGpuPlayer["canvas"];
  readonly restSample: WebGpuPlayer["restSample"];
  readonly sheetsOverrideLoading: WebGpuPlayer["sheetsOverrideLoading"];
  readonly inFlight: WebGpuPlayer["inFlight"];
} & Pick<
  WebGpuPlayer,
  "playing" | "time" | "getCameraState" | "getInstancePaths" | "visibleRows"
> & {
    flyTo?: (target: NonNullable<WebGpuPlayer["fly"]>["to"], animate: boolean) => void;
  };

export function playerFrame(player: WebGpuPlayer): PlayerFrame {
  return player as unknown as PlayerFrame;
}
