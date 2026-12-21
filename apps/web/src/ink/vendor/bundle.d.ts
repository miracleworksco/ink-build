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
    bodies: BodyPlacing[];
    shown: number[];
    instances: InstanceMeta[];
    looks: number[][];
    moving_parts: MovingPartMeta[];
    /** Bodies whose shape or paint changes with time (shapes.rs `Moving::deforming`); absent (older bundles): unknown. */
    deforming_bodies?: number[];
    time_span: [number, number] | null;
    motion: MotionMeta | null;
    geo_offset: number;
    geo_bytes: number;
    /** Ops blobs (`254`) a patch appended after `surf`, as byte offsets from `meta_ops * 4` (scene.rs `patch_ops`). */
    patch_ops_offsets?: number[];
}
/** What a patch may change (bundle.rs `changing`): replaces those fields of the manifest it applies to. */
export type ChangingManifest = Pick<SceneManifest, 'name' | 'lo' | 'hi' | 'cell' | 'clear_needs_formulas' | 'clear_has_formulas' | 'bodies' | 'shown' | 'instances' | 'looks' | 'moving_parts' | 'deforming_bodies' | 'time_span' | 'motion' | 'geo_bytes'>;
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
}
export interface SceneBundle extends Motion {
    manifest: SceneManifest;
    buffer: ArrayBuffer;
    binOffset: number;
}
/**
 * A bundle whose manifest is read and whose payload may still be inflating (`readBundleAsync`):
 * `WebGpuPlayer.loadBundle` compiles its passes meanwhile.
 */
export interface PendingBundle {
    manifest: SceneManifest;
    bundle: Promise<SceneBundle>;
}
export interface SceneDelta extends Motion {
    manifest: DeltaManifest;
    /** The words to write at geo word `base_geo_words` (empty when `unchanged`). */
    patch: Uint8Array<ArrayBuffer>;
}
/**
 * The most one gzip inflates to: 256 MiB, WebGPU's baseline `maxBufferSize`. The largest real
 * models inflate to far less (2026-12: desktop-cnc's payload 76 MiB, the DIN cabinet's 41 MiB),
 * while a small hostile file could inflate past what a tab can hold.
 */
export declare const GUNZIP_MOST: number;
/**
 * `bytes` inflated (RFC 1952 gzip, one member), by the platform's `DecompressionStream`, into
 * a buffer of the size the gzip's trailer gives; refused, its stream cancelled, as soon as it
 * inflates past `GUNZIP_MOST`.
 */
export declare function gunzip(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>>;
export declare function checkGeometry(manifest: SceneManifest, binLen: number): void;
/** A plain bundle (`INKB` version 2); a gzipped one: `parseBundleAsync`. */
export declare function parseBundle(buffer: ArrayBuffer): SceneBundle;
/** A bundle, plain or gzipped, its manifest read and its payload still inflating. */
export declare function readBundleAsync(buffer: ArrayBuffer): Promise<PendingBundle>;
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
