import type { InstanceMeta, SceneManifest } from '../bundle';
import type { PartOverride } from './scene';
export declare const NO_TREE = 4294967295;
/** The most instances a tree holds. */
export declare const MOST_PLACED: number;
export interface LeafBox {
    inst: number;
    clear: boolean;
    lo: [number, number, number];
    hi: [number, number, number];
}
/** The tables as built, and what a refit of their tree needs (`SceneState.refitTables`). */
export interface Tables {
    words: Uint32Array<ArrayBuffer>;
    floats: Float32Array<ArrayBuffer>;
    roots: [number, number];
    irecAt: number;
    looksAt: number;
    nodeCount: number;
    leafNodeOfInst: Int32Array;
    baseInternalSa: number;
}
/**
 * The depth a tree of bodies of at most `count` leaves is built to (`buildTables`), and so the room its walk
 * needs on the way back up (common.wgsl `Leaves`, `TREE_STACK`): a tree of n leaves is at most n deep, and a
 * balanced one 1 + log2(n); three more levels than that leave the area heuristic its choice of splits. At
 * least 4, at most the deepest tree's room (19).
 */
export declare function stackCapOf(count: number): number;
/** Instance `inst` is drawn in the clear tree: as an override (ghost, `clear`) says, where the sheets can draw them. */
export declare function clearOf(inst: {
    clear: boolean;
}, ov: PartOverride | undefined, allowClear: boolean): boolean;
/** The packed tables of `instances` (with the pieces of `m`'s belts: `Belts`) at `leaves` (`SceneState.rebuildInstances`), as `overrides` show them. */
export declare function packTables(m: SceneManifest, instances: readonly InstanceMeta[], leaves: LeafBox[], overrides: ReadonlyMap<number, PartOverride>, allowClear: boolean): Tables;
