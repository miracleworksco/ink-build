import type { BodyPlacing, InstanceMeta, SceneBundle } from '../bundle';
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
    /** Assembly inspection only needs the nearest translucent context layers. */
    shellContext?: boolean;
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
/** `LivePart` (lit/formula_live.wgsl). */
export declare const LIVE_PART_WORDS = 4;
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
    /** The rigid groups' leaders now, 12 words each. */
    private readonly leads;
    private readonly belts;
    /**
     * The parts in windows whose cells are asked at each moment which hold any of them (lit/formula_live.wgsl): each its slot
     * among the bodies, an instance of it, its formula and the place of its first cell, of all their cells' and blocks'
     * (`places`). `cells`: the cells alone; `room`: the words all of it takes.
     */
    readonly live: {
        parts: {
            body: number;
            inst: number;
            formula: number;
            at: number;
        }[];
        places: number;
        cells: number;
        room: number;
    };
    private readonly liveAt;
    /** Every instance drawn: those the manifest lists, then the pieces of its belts (`Belts`). Indices here are of these. */
    readonly instances: readonly InstanceMeta[];
    constructor(bundle: SceneBundle);
    /**
     * Replace every override (each cloned, so a caller reusing its arrays cannot change what is
     * stored): what changed, so a placement-only change can skip rebuilding the tables. Of listed
     * instances: a belt's is its every piece's.
     */
    setOverrides(entries: Iterable<[number, PartOverride]>): OverrideDiff;
    /** The listed instance drawn instance `i` is of: a belt's, for a tooth. */
    partOf(i: number): number;
    /** What listed instance `i` is drawn as: itself, or a belt's pieces. */
    drawnAs(i: number): readonly number[];
    clearOverrides(): OverrideDiff;
    /** What an override's `transform` does to the part at `path`, a port or frame of one, or to all of an assembly there. */
    private movedByHand;
    /** Each path asked of, and its listed instance, -1 where there is none. */
    private readonly listedAt;
    /** (One moved by hand itself, with all it is on, goes as any part does.) */
    private readonly taken;
    /** The wires whose ends' parts were moved by hand apart from each other, by path: carried along with them, a guess. */
    carriedWires(): string[];
    /** The strands placed anew where what they are on was moved by hand: their drawn instances. */
    private carryStrands;
    /** True when an active override moves its part (`transform` or `offset`). */
    hasTransformOverrides(): boolean;
    /** True when an active override changes how its part looks or whether it is drawn (anything but `transform`/`offset`). */
    hasAppearanceOverrides(): boolean;
    shellContext: boolean;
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
    /** The two scene tree roots already bound the visible solid and transparent parts at this pose. */
    visibleBounds(): [V3, V3] | null;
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
    private liveParts;
    /** `live`'s parts in the windows shown now (`LivePart`), and the blocks of 64 a side they are asked from. */
    liveNow(): {
        words: Uint32Array<ArrayBuffer>;
        tops: number;
    };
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
    /**
     * Some part is shown a ghost, and nothing clear is much of what is shown as it is: a moving picture may trace what is clear
     * as coarsely as the ghosts (quality.ts `GhostGrain`), which a motor's lamp may be and a window looked at may not
     * (viewer/draw/modes.rs `ghosts_alone_clear`). Of the last tables built.
     */
    ghostsAloneClear: boolean;
    private seeGhosts;
    rebuildInstances(): LeafBox[];
    /** Split in double precision into Inst, or just the three high/low pairs for eye_update.wgsl. */
    setEye(eye: V3, packed?: Float32Array): void;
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
