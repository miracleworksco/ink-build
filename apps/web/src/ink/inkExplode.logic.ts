/**
 * Exploded view: how far each placed part moves apart, worked out from the paths and boxes of the
 * scene on screen. Sub-assemblies move out from the model's center as units, then their own parts
 * spread a little within them, so a motor's bodies or a carriage's bolts stay together and read as
 * one thing. Nothing is random: the same scene always explodes the same way.
 */

export type Vec3 = readonly [number, number, number];
type MutableVec3 = [number, number, number];

/** One drawn instance: its path in the assembly and its world box with nothing moved apart. */
export interface ExplodeInstance {
  readonly path: string;
  readonly lo: Vec3;
  readonly hi: Vec3;
}

/** Where a toggled-on explosion lands, as a fraction of the full spread. */
export const EXPLODE_DEFAULT = 0.6;
/** A sub-assembly moves this many times its center's distance from the model's center. */
const GROUP_SPREAD = 0.45;
/** A part moves this many times its center's distance from its sub-assembly's center. */
const PART_SPREAD = 0.6;
/** Every unit that moves at all also moves this share of its parent's radius, so near ones part too. */
const GROUP_FLOOR = 0.16;
const PART_FLOOR = 0.1;

/** The factor as the slider and the agent see it: a fraction in [0, 1], never NaN. */
export function clampExplode(factor: number): number {
  if (!Number.isFinite(factor)) return 0;
  return Math.min(1, Math.max(0, factor));
}

export function formatExplode(factor: number): string {
  return `${Math.round(clampExplode(factor) * 100)}%`;
}

interface Box {
  lo: MutableVec3;
  hi: MutableVec3;
}

function validBox(instance: ExplodeInstance): boolean {
  return [0, 1, 2].every(
    (axis) =>
      Number.isFinite(instance.lo[axis]) &&
      Number.isFinite(instance.hi[axis]) &&
      instance.lo[axis]! <= instance.hi[axis]!,
  );
}

function grow(box: Box | undefined, instance: ExplodeInstance): Box {
  if (!box) return { lo: [...instance.lo], hi: [...instance.hi] };
  for (let axis = 0; axis < 3; axis++) {
    box.lo[axis] = Math.min(box.lo[axis]!, instance.lo[axis]!);
    box.hi[axis] = Math.max(box.hi[axis]!, instance.hi[axis]!);
  }
  return box;
}

const center = (box: Box): MutableVec3 => [
  (box.lo[0] + box.hi[0]) / 2,
  (box.lo[1] + box.hi[1]) / 2,
  (box.lo[2] + box.hi[2]) / 2,
];

const radius = (box: Box) =>
  Math.hypot(box.hi[0] - box.lo[0], box.hi[1] - box.lo[1], box.hi[2] - box.lo[2]) / 2;

/** `from → to` scaled by `spread`, plus `floor` along the same direction; zero when they coincide. */
function push(from: Vec3, to: Vec3, spread: number, floor: number, tiny: number): MutableVec3 {
  const d: MutableVec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const length = Math.hypot(...d);
  if (!(length > tiny)) return [0, 0, 0];
  const scale = spread + floor / length;
  return [d[0] * scale, d[1] * scale, d[2] * scale];
}

/** An off-center accessory can send a stack of aligned plates sideways. Keep the
 * axial component of each move when three distinct levels share a centerline and
 * a short axis. The geometry alone cannot establish a disassembly order. */
function alignStacks(groups: Map<string, Box>, moves: Map<string, MutableVec3>, tiny: number) {
  const stacks = new Map<
    string,
    { u: number; v: number; levels: Set<number>; moves: MutableVec3[] }
  >();
  for (const [key, box] of groups) {
    const size = box.hi.map((v, i) => v - box.lo[i]!);
    const axis = size.indexOf(Math.min(...size));
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    if (size[axis]! * 1.5 > Math.min(size[u]!, size[v]!) || size[axis]! <= tiny) continue;
    const c = center(box).map((x) => Math.round(x / tiny));
    const id = `${axis}/${c[u]}/${c[v]}`;
    let stack = stacks.get(id);
    if (!stack) {
      stack = { u, v, levels: new Set(), moves: [] };
      stacks.set(id, stack);
    }
    stack.levels.add(c[axis]!);
    stack.moves.push(moves.get(key)!);
  }
  for (const { u, v, levels, moves: stackMoves } of stacks.values()) {
    if (levels.size < 3) continue;
    for (const move of stackMoves) {
      move[u] = 0;
      move[v] = 0;
    }
  }
}

/**
 * Each instance's offset at a full explosion (factor 1), in the same order; multiply by the factor
 * shown. The grouping strips the path prefix every part shares (`root/`, or the one sub-assembly
 * the model is), then treats the next segment as a sub-assembly and the one after as a part of it.
 * Anything deeper (a catalog product's bodies, a sub-sub-assembly) moves with that part.
 */
export function explodeVectors(instances: readonly ExplodeInstance[]): Vec3[] {
  const zero: Vec3 = [0, 0, 0];
  const usable = instances.map(validBox);
  const segments = instances.map((instance) => instance.path.split("/").filter(Boolean));
  const parents = segments.filter((_, i) => usable[i]).map((parts) => parts.slice(0, -1));
  if (parents.length < 2) return instances.map(() => zero);
  let shared = Math.min(...parents.map((parts) => parts.length));
  for (let depth = 0; depth < shared; depth++) {
    const name = parents[0]![depth];
    if (parents.some((parts) => parts[depth] !== name)) {
      shared = depth;
      break;
    }
  }

  // Bodies drawn more than once under one path (`bolt` ×4) are separate units of their own.
  const seen = new Map<string, number>();
  const repeats = new Set<string>();
  for (const [i, instance] of instances.entries()) {
    if (!usable[i]) continue;
    const count = (seen.get(instance.path) ?? 0) + 1;
    seen.set(instance.path, count);
    if (count > 1) repeats.add(instance.path);
  }
  const occurrence = new Map<string, number>();
  const keys = instances.map((instance, i) => {
    const parts = segments[i]!;
    let own = "";
    if (repeats.has(instance.path)) {
      const nth = (occurrence.get(instance.path) ?? 0) + 1;
      occurrence.set(instance.path, nth);
      own = `#${nth}`;
    }
    const unit = (depth: number) =>
      parts.length <= depth ? parts.join("/") + own : parts.slice(0, depth).join("/");
    return { group: unit(shared + 1), part: unit(shared + 2) };
  });

  let all: Box | undefined;
  const groups = new Map<string, Box>();
  const units = new Map<string, Box>();
  for (const [i, instance] of instances.entries()) {
    if (!usable[i]) continue;
    const { group, part } = keys[i]!;
    all = grow(all, instance);
    groups.set(group, grow(groups.get(group), instance));
    units.set(part, grow(units.get(part), instance));
  }
  if (!all || groups.size + units.size <= 2) return instances.map(() => zero);
  const modelCenter = center(all);
  const modelRadius = radius(all);
  const tiny = Math.max(1e-6, modelRadius * 1e-4);
  const groupMove = new Map<string, MutableVec3>();
  for (const [key, box] of groups)
    groupMove.set(
      key,
      push(modelCenter, center(box), GROUP_SPREAD, GROUP_FLOOR * modelRadius, tiny),
    );
  alignStacks(groups, groupMove, tiny);
  const unitMove = new Map<string, MutableVec3>();
  for (const [i] of instances.entries()) {
    if (!usable[i]) continue;
    const { group, part } = keys[i]!;
    if (unitMove.has(part)) continue;
    const parent = groups.get(group)!;
    unitMove.set(
      part,
      part === group
        ? [0, 0, 0]
        : push(
            center(parent),
            center(units.get(part)!),
            PART_SPREAD,
            PART_FLOOR * radius(parent),
            tiny,
          ),
    );
  }
  return instances.map((_, i) => {
    if (!usable[i]) return zero;
    const { group, part } = keys[i]!;
    const a = groupMove.get(group)!;
    const b = unitMove.get(part)!;
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  });
}

/** Ease toward a new factor: quick to start, gentle to land (cubic out). */
export function easeExplode(from: number, to: number, progress: number): number {
  const t = Math.min(1, Math.max(0, progress));
  return from + (to - from) * (1 - (1 - t) ** 3);
}

/** Moves a world point on an exploded instance back to where it sits assembled. */
export function assembledPoint(point: Vec3, offset: Vec3 | null | undefined): MutableVec3 {
  return offset
    ? [point[0] - offset[0], point[1] - offset[1], point[2] - offset[2]]
    : [point[0], point[1], point[2]];
}

/** Where an assembled point is drawn now, carried by its instance's offset. */
export function displayedPoint(point: Vec3, offset: Vec3 | null | undefined): MutableVec3 {
  return offset
    ? [point[0] + offset[0], point[1] + offset[1], point[2] + offset[2]]
    : [point[0], point[1], point[2]];
}
