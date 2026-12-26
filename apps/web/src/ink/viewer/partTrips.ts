import type { CameraPosePayload, InkStageRefs } from "./types";

/**
 * The view a part's detail flew away from, kept while the detail steps through placements or the
 * model rebuilds under it, and where that flight came to rest. Closing the detail flies back,
 * unless the person moved the camera since: the close-up only reads with the rest ghosted.
 */
export interface PartTrip {
  readonly home: CameraPosePayload;
  /** Home is the whole model, however much room there is for it by then. */
  readonly whole: boolean;
  /** The model the home view belongs to; a rebuild keeps it, another model drops the trip. */
  readonly model: string | null;
  landed: CameraPosePayload | null;
  timer: number;
}

/** The trip under way on each stage. One no longer here never flies home. */
export const partTrips = new WeakMap<InkStageRefs, PartTrip>();
