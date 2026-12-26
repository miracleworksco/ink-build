/**
 * Rewrite the `opb == 254` boolean DAG at `off` of `ops` (a copy, never a caller's bundle) in place
 * as `opb == 253` (64-register-allocated 3-byte steps: `[(kind<<6)|dst, a, b]`), so WGSL compiles
 * `inside()` with two scalar `u32`s and zero local-memory spill. False, `ops` part rewritten,
 * where the DAG needs more than 64 live registers or does not fit before `end`.
 */
export declare function rewriteOpsBlobReg64(ops: Uint8Array, off: number, end: number): boolean;
/** A copy of geo bytes to write at byte `at`. */
export interface GeoWrite {
    at: number;
    bytes: Uint8Array<ArrayBuffer>;
}
/** Every byte of `base` written once: `over`'s, in turn and apart, in its own bytes' place. */
export declare function writesOver(base: Uint8Array<ArrayBuffer>, over: readonly GeoWrite[]): GeoWrite[];
/**
 * The `254` DAGs at byte offsets `offs` from `opsStart` (scene.rs `patch_ops`) rewritten in place in
 * `bytes`, a copy of geo from byte `from` (`rewriteOpsBlobReg64`; one already `253` is left).
 */
export declare function rewritePatchOpsReg64(bytes: Uint8Array, from: number, opsStart: number, offs: readonly number[]): boolean;
/**
 * Copies of the geo sections holding `opb == 254` boolean DAGs (`geo[metaOps..treeAt]`, the ops
 * table's, and those a patch appended, `patchOps`), each rewritten as `253`
 * (`rewriteOpsBlobReg64`), for upload without mutating the caller's `SceneBundle` buffer.
 * `ok` iff every DAG fits in <= 64 live registers and within Bank 0.
 */
export declare function buildOpsReg64(geoBytes: Uint8Array, metaOps: number, treeAt: number, bank0Bytes: number, patchOps?: readonly number[]): {
    ok: boolean;
    writes: GeoWrite[];
};
