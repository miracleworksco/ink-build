import type { BodyPlacing, SceneBundle } from '../bundle';
import type { V3 } from './pose';
import { type LeafBox } from './tables';
export declare const INST_WORDS = 44;
/** Where an `Inst`'s low parts of its map (`s0..s2`) start, in words. */
export declare const INST_S = 24;
export interface PartOverride {
    /** Override base sRGB color in [0..1]. */
    color?: [number, number, number];
    /** Blend a highlight sRGB color onto the part: [r, g, b, strength (0..1)]. */
    highlight?: [number, number, number, number];
    /** Dim/mute factor in [0..1] (0 = unchanged, 1 = muted neutral context). */
    dim?: number;
    /** Render part as translucent X-ray ghost using the existing GPU veil/sheets pass. */
    ghost?: boolean;
    /** Explicit translucency in [0..1] (>= 0.3 moves part into clear sheets pass). */
    clear?: number;
    /** Omit part from TLAS completely (0 ray cost). */
    hidden?: boolean;
    /** World-space translation offset [dx, dy, dz] in mm (for exploded / step animation). */
    offset?: [number, number, number];
    /**
     * World-space rigid transform delta (12-float row-major 3x4 SE(3) matrix):
     * `[r00, r01, r02, tx,  r10, r11, r12, ty,  r20, r21, r22, tz]`.
     * Left-multiplied onto the part's world transform (`world' = transform * baseWorld`); `offset`,
     * when also given, is added to the result's translation. Ignored unless all 12 entries are finite.
     */
    transform?: Float32Array | readonly number[];
}
/** A copy of `ov` whose `transform` (12 singles) and `offset` are its own. */
export declare function cloneOverride(ov: PartOverride): PartOverride;
/** What `SceneState.setOverrides` changed: whether the tables must be rebuilt, and whose placements moved. */
export interface OverrideDiff {
    /** Some instance's `hidden`/`ghost`/`clear`/`color`/`highlight`/`dim` changed (or no tables yet). */
    structural: boolean;
    /** Instances whose `transform` or `offset` was added, changed, or removed (each once). */
    dirtyTransformInsts: number[];
}
export declare class SceneState {
    readonly bundle: SceneBundle;
    /** Un-offset transforms (bundle initial poses + time-evaluated motion). */
    readonly baseXf: Float32Array;
    /** Effective transforms (`transform * baseXf + offset` per part override). */
    readonly xf: Float32Array;
    readonly shown: Uint32Array;
    readonly instWords: Uint32Array<ArrayBuffer>;
    readonly instFloats: Float32Array<ArrayBuffer>;
    readonly toBody: Float64Array;
    readonly overrides: Map<number, PartOverride>;
    /** True when the active sheets pipeline supports formulas (or the model has no formulas). */
    allowClearOverrides: boolean;
    private movingInsts;
    private placedAt;
    private lastTables;
    private readonly momentAt;
    private leadScratch;
    constructor(bundle: SceneBundle);
    /**
     * Replace every override (each cloned, so a caller reusing its arrays cannot change what is
     * stored): what changed, so a placement-only change can skip rebuilding the tables.
     */
    setOverrides(entries: Iterable<[number, PartOverride]>): OverrideDiff;
    clearOverrides(): OverrideDiff;
    /** True when an active override moves its part (`transform` or `offset`). */
    hasTransformOverrides(): boolean;
    /** True when an active override changes how its part looks or whether it is drawn (anything but `transform`/`offset`). */
    hasAppearanceOverrides(): boolean;
    private placedCount;
    private appearanceCount;
    private diffOverrides;
    private deformingCache;
    private formulaInstsCache;
    private sweptBoundsCache;
    /**
     * True when `eye` is inside or immediately adjacent to any deforming / formula-marched body's
     * world AABB (e.g. flying into or inside a timing belt). Runs in O(K) over formula instances
     * directly against the live refit TLAS leaf AABBs (~1 us).
     */
    eyeNearFormulaBody(eye: V3): boolean;
    /** Playback can advance body windows even without a motion table. */
    get motionSpan(): [number, number] | null;
    /**
     * World-space manifest bounds expanded by nine playback samples.
     * Cached per scene and restores the state's transforms cleanly after sampling.
     */
    sweptBounds(): [V3, V3];
    /** `sweptBounds`, and wherever the overrides (an explosion, a posed joint) draw a part past them. */
    drawnBounds(): [V3, V3];
    private growByInstances;
    /** `growByInstances` at nine moments of the playback, the state's transforms put back after. */
    private growBySweep;
    /**
     * Per instance, 1 where its body's shape changes with time (`deforming_bodies`, the windows of
     * `moving_parts`); null where the bundle cannot say (an older one with moment words), so no
     * instance's history is carried rigidly across moments.
     */
    deformingInstances(): Uint8Array | null;
    /** Set time t (seconds); returns moment words to upload to prg[moment_at..], or null. */
    setTime(t: number): {
        moments: Uint32Array<ArrayBuffer> | null;
        moved: boolean;
    };
    /** Fast incremental update for only moving/window-swapped instances (zero allocations, skips static parts). */
    private updateMovingInstances;
    /** Re-place only `indices` (their overrides' `transform`/`offset` changed): `xf`, `toBody` and their `Inst` words. */
    updateDirtyInstances(indices: ArrayLike<number>): void;
    /**
     * Instance `i`'s effective placement `xf = transform * baseXf (+ offset)` (composed in f64), its
     * inverse `toBody` (f64), and its `Inst` words: the inverse over the unit split hi/lo, then the
     * shown body's tree, anchor, corner and unit. (shader.wgsl turns normals by `m0..m2` transposed,
     * exact for any invertible placement once `toBody = inv(xf)`.)
     */
    private applyInstanceTransform;
    /**
     * Fast O(N) bottom-up TLAS BVH refit for animation frames (zero allocations).
     * Refits the leaves of the timeline's moving instances (unless `includeMoving` is false) and of
     * `extraInsts` (parts whose override placement changed); falls back to a full SAH `buildTables()`
     * only if no cached topology exists or the refit bloated the internal nodes' area by > 1.85x.
     */
    refitTables(extraInsts?: ArrayLike<number>, opts?: {
        includeMoving?: boolean;
    }): {
        words: Uint32Array<ArrayBuffer>;
        roots: [number, number];
        irecAt: number;
        looksAt: number;
        tlasWordLen: number;
        full: boolean;
    };
    rebuildInstances(): LeafBox[];
    /** Double-precision eye-to-body split (mirrors Scene::set_eye). */
    setEye(eye: V3): void;
    /** Build packed tables buffer: [tlas (solid + clear) | irec | looks]. */
    buildTables(leaves: LeafBox[]): {
        words: Uint32Array<ArrayBuffer>;
        roots: [number, number];
        irecAt: number;
        looksAt: number;
    };
}
/**
 * `lo`/`hi` grown by the 8 corners of body `b`'s box placed by `xf[off..+12]` (none where it is
 * missing or empty).
 */
export declare function growByCorners(xf: ArrayLike<number>, off: number, b: BodyPlacing | undefined, lo: V3, hi: V3): void;
