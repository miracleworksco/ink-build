import type { Vec3 } from "../inkExplode.logic";
import type { ViewportHandle } from "../vendor/ink-viewport.js";

/**
 * The explosion a viewport is drawing right now: each instance's full offset and the eased factor
 * on screen. Kept per viewport so a replaced viewport never inherits another scene's offsets.
 */
interface ShownExplosion {
  readonly vectors: readonly Vec3[];
  readonly factor: number;
  /** The scene revision the vectors index; another scene's instances are not these. */
  readonly revision: number | null;
}

const shown = new WeakMap<ViewportHandle, ShownExplosion>();

/** The explosion drawn on `viewport`, only while it still shows the scene it was worked out for. */
function current(viewport: ViewportHandle | null | undefined): ShownExplosion | undefined {
  const explosion = viewport ? shown.get(viewport) : undefined;
  return explosion && explosion.revision === (viewport!.bundleRevision ?? null)
    ? explosion
    : undefined;
}

export function setShownExplosion(viewport: ViewportHandle, explosion: ShownExplosion | null) {
  if (explosion && explosion.factor > 0) shown.set(viewport, explosion);
  else shown.delete(viewport);
}

/** The eased factor on screen, 0 when assembled. */
export function shownExplodeFactor(viewport: ViewportHandle | null | undefined): number {
  return current(viewport)?.factor ?? 0;
}

/** How far instance `index` is drawn from where it sits assembled, or null when it is not moved. */
export function explodeOffsetOf(
  viewport: ViewportHandle | null | undefined,
  index: number | null | undefined,
): Vec3 | null {
  if (index == null) return null;
  const explosion = current(viewport);
  const vector = explosion?.vectors[index];
  if (!explosion || !vector || (vector[0] === 0 && vector[1] === 0 && vector[2] === 0)) return null;
  const { factor } = explosion;
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor];
}

/** Every moved instance's offset now, for the override map. */
export function shownExplodeOffsets(
  viewport: ViewportHandle | null | undefined,
): ReadonlyMap<number, [number, number, number]> | null {
  const explosion = current(viewport);
  if (!explosion) return null;
  const offsets = new Map<number, [number, number, number]>();
  const { factor, vectors } = explosion;
  for (const [index, vector] of vectors.entries()) {
    if (vector[0] === 0 && vector[1] === 0 && vector[2] === 0) continue;
    offsets.set(index, [vector[0] * factor, vector[1] * factor, vector[2] * factor]);
  }
  return offsets.size ? offsets : null;
}
