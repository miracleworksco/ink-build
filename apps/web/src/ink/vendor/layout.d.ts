import type { SceneManifest } from './bundle';
import type { V3 } from './nav';
import type { Frame } from './renderer/types';
export declare const LOOKS_FLAG = 1;
export declare const SHADOW_FLAG = 2;
export declare const GROUND_FLAG = 4;
export declare const QUICK_FLAG = 256;
export declare const CLEAR_FLAG = 512;
export declare const AO_FLAG: number;
/** A pixel's `gbuf` and `veil` entries (`readHit`). */
export declare const GBUF_BYTES = 32;
export declare const VEIL_BYTES = 32;
export declare const LEFT_BYTES: number;
/** The word of `left` that counts unfinished pixels (common.wgsl), and the painted ones (`PAINTED`). */
export declare const LEFT_UNFINISHED = 13;
export declare const LEFT_PAINTED = 15;
export declare const FORMULA_CTL_WORDS: number;
export declare const FORMULA_CTL_BYTES: number;
/** The word of `fatom` with the rounds a band used, its top bit an overflow (`F_USED`). */
export declare const FORMULA_USED = 10;
export declare const FORMULA_ARGS_BYTES: number;
export declare const FORMULA_ROUNDS = 8;
export declare const F_WALK_ARGS = 0;
export declare const F_MARCH_ARGS = 16;
export declare const F_SETTLE_ARGS = 48;
/** The clear walls' tiles over a band's rows (lit/plan_sheets.wgsl; frame.rs `F_SHEETS_ARGS`). */
export declare const F_SHEETS_ARGS = 64;
/** The painted pixels the shade left to `shade_paint` (lit/plan_sheets.wgsl `plan_paint`; frame.rs `F_PAINT_ARGS`). */
export declare const F_PAINT_ARGS = 80;
/** A binned march's (frame.rs `F_BIN_ARGS`, `F_GROUP_ARGS`): a thread a box, then group g's march at F_GROUP_ARGS + 16 g. */
export declare const F_BIN_ARGS = 96;
export declare const F_GROUP_ARGS = 112;
/** Group g's normals at F_NORM_ARGS + 16 g: a thread a waiting slot, none where its group kept no box (lit/formula_walk.wgsl `F_NORM_ARGS`). */
export declare const F_NORM_ARGS: number;
/**
 * A moving picture's switches in `round.spare.x` (lit/common.wgsl; bit 0 is the formula walk's
 * parity): its eye's formula crossings closed to 2 µm (cross_sampling.wgsl `cross_fast`), and its
 * clear walls in one layer (lit/sheets.wgsl `one_layer`).
 */
export declare const ROUND_FAST_CROSS = 1073741824;
export declare const ROUND_ONE_LAYER = 2147483648;
/** The most bytes one binding of `device` may hold. */
export declare function bindLimit(device: GPUDevice): number;
/** `cam` (80 bytes): the eye, its right, up and (jittered) forward, the lens, and the pixels drawn. */
export declare function packCam(eye: V3, r: V3, u: V3, f: V3, lensScale: number, aspect: number, w: number, h: number, orthoDistance?: number): ArrayBuffer;
/** `round` (48 bytes): the rows `[y0, y0 + rows)` a band draws, its switches (`ROUND_*`) and LOD radius. */
export declare function packRound(y0: number, rows: number, frame?: Frame): ArrayBuffer;
/** `lay` (48 bytes): where the scene's sections are in `geo` and the tables, and `sum` in `image`. */
export declare function packLay(m: SceneManifest, irecAt: number, looksAt: number, sumAt: number, preset: number, geoSplit: number): ArrayBuffer;
/** `lit` (96 bytes): the studio's light, the scene's floor and size, the frame's flags, roots and sample, and the slice plane. */
export declare function packLit(l: {
    sun: V3;
    sunE: number;
    sky: readonly number[];
    exposure: number;
    floorZ: number;
    center: V3;
    radius: number;
    flags: number;
    roots: readonly [number, number];
    sample: number;
    /** The slice plane's normal and the eye's height over it, or none. */
    slice: {
        normal: V3;
        h: number;
    } | null;
}): ArrayBuffer;
/**
 * The formulas' scratch for `alloc` pixels within `maxBind`: `fmem`'s sections (words), its
 * pixels' and boxes' room, and where a direct bin's group bytes go (`lut`: its groups and words).
 */
export declare function formulaScratch(alloc: number, maxBind: number, lut: {
    groups: number;
    words: {
        length: number;
    };
} | null): {
    cap: number;
    layout: {
        jobAt: number;
        listAt: number;
        carryAt: number;
        boxAt: number;
        binAt: number;
        lutAt: number;
        bytes: number;
    };
    fatomBytes: number;
    /** `flay`: the scratch's room and sections. */
    flay: Uint32Array<ArrayBuffer>;
};
/**
 * What a pixel's `gbuf` and `veil` entries (read back together) say was hit: the nearest instance
 * and its distance, the solid's or the veil's nearer; null where the pixel is unfinished. A part
 * faded to a ghost (`ghosted`) is seen through to the solid behind it, and hit only before none; one
 * whose own material is clear is hit as any other.
 */
export declare function readHit(raw: ArrayBuffer, ghosted: Ghosted): {
    inst: number;
    t: number;
} | null;
/** Whether an instance is shown as a ghost by an override. */
export type Ghosted = (inst: number) => boolean;
/**
 * Rows of `w` pixels read back as each row's `gbuf` entries then its `veil` entries: per row, the
 * runs of columns `[first, last]` that pick `instance` and the first and last known hits on any
 * part. An unfinished pixel ends a run and marks the row incomplete.
 */
export declare function rowRuns(raw: ArrayBuffer, w: number, rows: number, instance: number, ghosted: Ghosted): Array<{
    runs: Array<[number, number]>;
    scene: [number, number] | null;
    complete: boolean;
}>;
