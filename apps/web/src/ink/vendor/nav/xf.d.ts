import type { V3 } from './pose';
/** 3x4 row-major inverse in f64, written into `out[outOff..+12]`. */
export declare function invertXfInto(x: ArrayLike<number>, off: number, out: Float64Array, outOff: number): void;
/**
 * `out = d * b` for row-major 3x4 rigid (or affine) transforms, in f64: `R = R_d R_b`,
 * `t = R_d t_b + t_d`. Reads `d[dOff..+12]`, `b[bOff..+12]`; `out` may alias neither.
 */
export declare function composeXfInto(d: ArrayLike<number>, dOff: number, b: ArrayLike<number>, bOff: number, out: {
    [k: number]: number;
}, outOff: number): void;
/** `d * b` as a new 12-float array (f64): see `composeXfInto`. */
export declare function composeXf(d: ArrayLike<number>, b: ArrayLike<number>): Float64Array;
/**
 * Arvo's exact AABB of the local box `[lo, hi]` under the 3x4 transform `x[off..+12]`, padded by
 * `pad`: world lo into `out[outOff..+3]`, world hi into `out[outOff+4..+7]` (a tree node's layout).
 */
export declare function affineBoxInto(x: ArrayLike<number>, off: number, lo: ArrayLike<number>, hi: ArrayLike<number>, pad: number, out: {
    [k: number]: number;
}, outOff: number): void;
/** World `[lo, hi]` of the local box `[lo, hi]` under `x[off..+12]` (Arvo, exact), padded by `pad` (1e-3). */
export declare function affineBox(x: ArrayLike<number>, off: number, lo: ArrayLike<number>, hi: ArrayLike<number>, pad?: number): [V3, V3];
/** `rigidMotion`'s word for an instance that does not move rigidly (display.wgsl reads `|w| > 1e30` so). */
export declare const NOT_RIGID = 1e+35;
/**
 * Per instance, rows `[M | t]` (12 floats) into `out`: a point it shows now relative to `eyeNow`
 * carried to where it was relative to `eyeBefore`, `M = R_before R_now^-1`,
 * `t = M (eyeNow - t_now) + (t_before - eyeBefore)`, in f64 so far eyes lose nothing (mirrors
 * shade.rs `rigid_motion`). An unmoved instance is exactly `[I | eyeNow - eyeBefore]`; one whose
 * body changes shape with time (`deforming`), or whose placement cannot be undone, is `NOT_RIGID`.
 */
export declare function rigidMotion(before: ArrayLike<number>, now: ArrayLike<number>, deforming: ArrayLike<number> | null, eyeBefore: V3, eyeNow: V3, out: Float32Array): void;
export declare function blendXf(a: ArrayLike<number>, aOff: number, b: ArrayLike<number>, bOff: number, s: number, out: Float32Array, outOff: number): void;
