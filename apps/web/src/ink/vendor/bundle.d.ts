export interface BodyPlacing {
    n: [number, number, number, number];
    anchor: [number, number, number, number];
    lo: [number, number, number];
    unit: [number, number, number];
    root: number;
    depth: number;
    la: number;
    empty: boolean;
    bounds_lo: [number, number, number];
    bounds_hi: [number, number, number];
}
export interface InstanceMeta {
    path: string;
    body: number;
    look: number;
    clear: boolean;
    xf: number[];
}
export interface MovingPartMeta {
    body: number;
    bodies: number[];
    /** Its whole formula in `compiled_ranges`, which says at each moment which of the window's cells hold any of it; null or absent: not known. */
    ranged?: number | null;
}
export interface InterpConfig {
    wide: boolean;
    slots: number;
    slope_slots: number;
    paint_wide?: boolean;
    /** The paints' narrow programs' registers, their spill slots, whether one reads a grid (interp.rs `Text`; absent in older bundles). */
    paint_regs?: number;
    paint_slots?: number;
    paint_grids?: boolean;
}
/** Formulas the interpreter marches beside the compiled groups (shapes.rs `Moving::interpreted`). */
export interface HybridConfig {
    /** Optional sampled implementation of precisely these ids for moving frames. */
    moving?: string | null;
    ids: number[];
    wide: boolean;
    slots: number;
    slope_slots: number;
}
export interface MotionMeta {
    /** Native scalar opcodes followed by operand indices (op 0 takes a literal). */
    moment_program?: {
        steps: number[][];
        outputs: number[];
    };
    times: number[];
    moving_instances: number[];
    xf_offset: number;
    moments_offset: number;
    moment_words: number;
    rigid_groups?: number[][];
    group_xf_offset?: number;
    member_rel_offset?: number;
}
/** A belt or chain drawn as its pieces (bundle.rs `belts`): `members` are each `[slot in shown, ...where]`. */
export interface BeltMeta {
    /** The instance listed for it, never drawn itself. */
    stands_for: number;
    /** What its pieces ride (train.rs `Train`); absent, each stands still where its 12 words say. */
    path?: {
        /** The first of its `frames`: one a path piece, an open path's end, then the shift. */
        first: number;
        /** A run `[]`, or a wrap `[radius, mm of path a radian, way round]`. */
        segs: number[][];
        stretch: number[];
        closed: boolean;
    };
    /** A wire that hangs, in place of a path: its members are the rods it is drawn as (nav/strands.ts). */
    strand?: {
        radius: number;
        /** The moments its centre line is given at; none: it stays as it is given once. */
        times: number[];
        /** Where in the payload that is: `members + 1` places of 3 f32 for each moment. */
        offset: number;
        /** The parts its two ends are on, by path. */
        on?: [string, string] | null;
    };
    members: number[][];
}
export interface BeltsMeta {
    /** Where each frame of their paths is, or where it is from the rigid group it rides. */
    frames: Array<{
        xf: number[];
        group?: number | null;
    }>;
    belts: BeltMeta[];
    /** Whether anything drawn is marched by a formula: the belts these stand for may be, in what an older player draws. */
    formulas: boolean;
}
export interface SceneManifest {
    name: string;
    lo: [number, number, number];
    hi: [number, number, number];
    cell: number;
    meta_aidx: number;
    meta_ops: number;
    prg_len: number;
    tree_at: number;
    surf_at: number;
    moment_at: number;
    moment_words: number;
    grids_at: number;
    fence_at: number;
    has_moving: boolean;
    clear_needs_formulas?: boolean;
    /** A clear body is drawn from formulas (its refused boxes, a part's windows), not its paint alone; absent (older bundles): `clear_needs_formulas`. */
    clear_has_formulas?: boolean;
    marched: number;
    interp: InterpConfig | null;
    compiled_groups?: string[];
    hybrid?: HybridConfig | null;
    compiled_empty?: string | null;
    compiled_paint?: string | null;
    /** The ranges of the formulas `moving_parts` names (`ranged`): lit/formula_live.wgsl. */
    compiled_ranges?: string | null;
    bodies: BodyPlacing[];
    shown: number[];
    instances: InstanceMeta[];
    looks: number[][];
    moving_parts: MovingPartMeta[];
    /** Bodies whose shape or paint changes with time (shapes.rs `Moving::deforming`); absent (older bundles): unknown. */
    deforming_bodies?: number[];
    time_span: [number, number] | null;
    motion: MotionMeta | null;
    /** Belts and chains drawn as their pieces (nav/belts.ts). */
    belts?: BeltsMeta;
    geo_offset: number;
    geo_bytes: number;
    /** Ops blobs (`254`) a patch appended after `surf`, as byte offsets from `meta_ops * 4` (scene.rs `patch_ops`). */
    patch_ops_offsets?: number[];
}
/** What a patch may change (bundle.rs `changing`): replaces those fields of the manifest it applies to. */
export type ChangingManifest = Pick<SceneManifest, 'name' | 'lo' | 'hi' | 'cell' | 'clear_needs_formulas' | 'clear_has_formulas' | 'bodies' | 'shown' | 'instances' | 'looks' | 'moving_parts' | 'deforming_bodies' | 'time_span' | 'motion' | 'belts' | 'geo_bytes'>;
/** A delta (bundle.rs `encode_delta`) from the scene a client holds as `base_revision`. */
export interface DeltaManifest extends ChangingManifest {
    /** The base revision owns the motion arrays. This delta still replaces their metadata. */
    motion_kept?: boolean;
    base_revision: number;
    revision: number;
    geo_mode: 'unchanged' | 'append';
    /** The geo word the patch's words start at: the scene's words before, all kept. */
    base_geo_words: number;
    patch_geo_offset: number;
    patch_geo_bytes: number;
    patch_ops_offsets: number[];
}
interface Motion {
    motionXf: Float32Array | null;
    motionGroupXf: Float32Array | null;
    motionMemberRel: Float32Array | null;
    motionMoments: Uint32Array | null;
    /** For each of the manifest's belts, the centre lines of one that is a strand (`BeltMeta.strand`). */
    strands: Array<Float32Array | null>;
}
export interface SceneBundle extends Motion {
    manifest: SceneManifest;
    buffer: ArrayBuffer;
    binOffset: number;
}
/** `b` without its geometry, for once the GPU has it (a wired printer's is 308 MB): its motion's tables copied out of the buffer they are in. */
export declare function withoutGeometry(b: SceneBundle): SceneBundle;
/**
 * A bundle whose manifest is read and whose payload may still be inflating (`readBundleAsync`):
 * `WebGpuPlayer.loadBundle` compiles its passes meanwhile.
 */
export interface PendingBundle {
    manifest: SceneManifest;
    bundle: Promise<SceneBundle>;
    /** One still being sent (`receiveBundle`): its bytes go to the GPU as they come. */
    arriving?: ArrivingPayload;
}
/** A payload, or one being sent: at `binOffset` of `buffer`, `binLen` bytes, the first `end` bytes of `buffer` there once `upTo(end)` is done. */
export interface ArrivingPayload {
    buffer: ArrayBuffer;
    binOffset: number;
    binLen: number;
    /** Refused where the sending ends before that; left out where all of it is here. */
    upTo?(end: number): Promise<void>;
}
export interface SceneDelta extends Motion {
    manifest: DeltaManifest;
    /** The words to write at geo word `base_geo_words` (empty when `unchanged`). */
    patch: Uint8Array<ArrayBuffer>;
}
/**
 * The most a small gzip inflates to, 256 MiB: past it a hostile file of a few hundred KB would take what a tab can hold.
 * One of a real model's size may be more (`gunzipMost`): a wired printer's 182 MB hold 334 (2026-12).
 */
export declare const GUNZIP_MOST: number;
/** The most a gzip of `n` bytes inflates to: `GUNZIP_MOST`, or 8 times itself where that is more, up to 1 GiB. */
export declare function gunzipMost(n: number): number;
/**
 * `bytes` inflated (RFC 1952 gzip, one member), by the platform's `DecompressionStream`, into
 * a buffer of the size the gzip's trailer gives; refused, its stream cancelled, as soon as it
 * inflates past `gunzipMost`.
 */
export declare function gunzip(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>>;
export declare function checkGeometry(manifest: SceneManifest, binLen: number): void;
/** A plain bundle (`INKB` version 2); a gzipped one: `parseBundleAsync`. */
export declare function parseBundle(buffer: ArrayBuffer): SceneBundle;
/** A bundle, plain or gzipped, its manifest read and its payload still inflating. */
export declare function readBundleAsync(buffer: ArrayBuffer): Promise<PendingBundle>;
/**
 * What `body` sends: a plain bundle once its manifest is here, its payload still on its way; anything else (a delta, a
 * gzipped bundle) whole. An engine on this machine sends a printer's 194 MB in a sixth of a second, in which its
 * passes are planned and most of it is handed to the GPU.
 */
export declare function receiveBundle(body: ReadableStream<Uint8Array>, heard?: () => void): Promise<ArrayBuffer | PendingBundle>;
/** A bundle, plain or gzipped. */
export declare function parseBundleAsync(buffer: ArrayBuffer): Promise<SceneBundle>;
/** A plain delta (`INKD` version 1); a gzipped one: `parseDeltaAsync`. */
export declare function parseDelta(buffer: ArrayBuffer): SceneDelta;
/** A delta, plain or gzipped. */
export declare function parseDeltaAsync(buffer: ArrayBuffer): Promise<SceneDelta>;
/** A plain bundle or delta, by its magic. */
export declare function parseBundleOrDelta(buffer: ArrayBuffer): {
    kind: 'full';
    bundle: SceneBundle;
} | {
    kind: 'delta';
    delta: SceneDelta;
};
/** A bundle (its payload maybe still inflating: `readBundleAsync`) or a delta, plain or gzipped. */
export declare function readBundleOrDeltaAsync(buffer: ArrayBuffer): Promise<{
    kind: 'full';
    bundle: PendingBundle;
} | {
    kind: 'delta';
    delta: SceneDelta;
}>;
/** A bundle or a delta, plain or gzipped, by its magic. */
export declare function parseBundleOrDeltaAsync(buffer: ArrayBuffer): Promise<{
    kind: 'full';
    bundle: SceneBundle;
} | {
    kind: 'delta';
    delta: SceneDelta;
}>;
/** Opt into the local engine's plain frames and, for deltas, reuse of motion tables.
 * Leave remote, signed and static asset URLs alone. Explicit query options win. */
export declare function engineBundleUrl(source: string, base?: string): string;
export {};
