import { SceneState, type Framing, type Pose, type V3 } from '../nav';
import { StudioEnv } from '../studio';
import { GroundShade } from '../ground';
import { DisplayTargets, type DisplaySources } from '../display';
import { AoFilters } from '../ao_filter';
import { ArrowOverlay } from '../arrows';
import { SimOverlayGpu } from '../overlay_gpu';
import { PipelineCache } from '../pipelines';
import { AutoQuality, type QualityTier, type ResolvedQualityTier } from '../quality';
import { type Pass, type PassJob, type Passes } from '../shader_plan';
import { GpuTimer } from '../timer';
import type { SlicePlane, ZoomAnchor } from './types';
/** The GPU state of the scene a `WebGpuPlayer` holds (`Renderer`, draw.ts, draws each frame from it). */
export declare abstract class RendererResources {
    readonly device: GPUDevice;
    readonly context: GPUCanvasContext;
    readonly format: GPUTextureFormat;
    readonly fused: boolean;
    readonly studio: StudioEnv;
    protected canvas: HTMLCanvasElement;
    protected state: SceneState | null;
    /** The scene and camera pose most recently traced into `gbuf` (so `pick()` stays exact across deltas). */
    protected gbufState: SceneState | null;
    protected gbufPose: Pose | null;
    protected hasFormulas: boolean;
    protected roots: [number, number];
    protected irecAt: number;
    protected looksAt: number;
    protected pipes: PipelineCache;
    protected camBuf: GPUBuffer;
    protected layBuf: GPUBuffer;
    protected litBuf: GPUBuffer;
    protected roundBuf: GPUBuffer;
    protected flayBuf: GPUBuffer;
    protected geoBuf: GPUBuffer | null;
    protected geoHiTex: GPUTexture | null;
    protected geoHiView: GPUTextureView | null;
    protected geoSplit: number;
    protected geoHiWords: Uint32Array | null;
    protected tablesBuf: GPUBuffer | null;
    protected tablesCapBytes: number;
    protected instBuf: GPUBuffer | null;
    protected selectedBuf: GPUBuffer | null;
    protected selectedWords: Uint32Array<ArrayBuffer>;
    protected selectedCount: number;
    protected selectedSet: Set<number>;
    protected overridesDirty: boolean;
    protected motionDirty: boolean;
    /** The timeline moved the moving instances since the tables were last refit (`setTime`). */
    protected timeMotionDirty: boolean;
    /** Bumped whenever an override's `transform`/`offset` alone changes (the history is carried across it). */
    protected overrideTransformVersion: number;
    /** Instances whose override placement changed since the tables were last refit. */
    protected dirtyOverrideInsts: Set<number>;
    protected pendingMoments: Uint32Array<ArrayBuffer> | null;
    protected pendingComposite: boolean;
    protected gbuf: GPUBuffer | null;
    protected veilBuf: GPUBuffer | null;
    protected imageBuf: GPUBuffer | null;
    protected todoBuf: GPUBuffer | null;
    protected leftBuf: GPUBuffer | null;
    protected fmemBuf: GPUBuffer | null;
    protected fatomBuf: GPUBuffer | null;
    protected fargsBuf: GPUBuffer;
    protected roomPixels: number;
    protected fcap: number;
    protected passes: Passes;
    /** The formulas' groups the walk bins its boxes by (`FormulaPasses.directBin`), written at the end of `fmem`. */
    protected directLut: {
        groups: number;
        count: number;
        words: Uint32Array<ArrayBuffer>;
    } | null;
    /** Where in `fmem` (words) the group bytes begin: the two words after them say how many and where. */
    private fmemLutAt;
    /** The eye's passes are made with LOD proxies (common.wgsl `USE_LOD`): `setLod` away from 'auto' wants them. */
    protected eyeLod: boolean;
    /** The floor's ambient shade (ground.ts): its map, and whether a part has moved since it was made. */
    protected ground: GroundShade;
    protected groundDirty: boolean;
    /** AO's passes and filters, made the first time AO is on for a scene (`ensureAo`): the generation they are made for. */
    private aoLoadingGen;
    protected aoJobs: {
        ao: PassJob;
        aoFast: PassJob;
        shade: PassJob;
        shadePaint: PassJob | null;
    } | null;
    protected aoFilters: AoFilters;
    protected seedPipe: GPUComputePipeline;
    protected seedCamBuf: GPUBuffer;
    protected seedTex: {
        size: [number, number];
        tex: GPUTexture;
        view: GPUTextureView;
    } | null;
    protected seedGroup: GPUBindGroup | null;
    protected seedFrom: {
        eye: V3;
        f0: V3;
        cam: ArrayBuffer;
        root: number;
        time: number;
        preset: number;
    } | null;
    protected seedsLive: boolean;
    protected display: DisplayTargets;
    protected nativeHiRes: boolean;
    protected lowPowerMode: 'auto' | boolean;
    protected quality: QualityTier;
    protected resolvedQuality: ResolvedQualityTier;
    protected onQualityChange: ((info: {
        tier: QualityTier;
        resolved: ResolvedQualityTier;
    }) => void) | null;
    protected auto: AutoQuality;
    protected spikeHeld: boolean;
    protected hiResTiles: Array<{
        x0: number;
        y0: number;
        w: number;
        h: number;
    }>;
    protected hiResTileIdx: number;
    protected hiResValid: boolean;
    protected hiResGbufDirty: boolean;
    /** Per instance, how it moved since the history (nav.ts `rigidMotion`): written only when parts moved. */
    protected motionBuf: GPUBuffer;
    protected motionWords: Float32Array<ArrayBuffer>;
    /** Where the instances were in the history's frame (a model whose parts move); null: not known. */
    protected prevXf: Float32Array | null;
    protected arrows: ArrowOverlay;
    protected simOverlay: SimOverlayGpu;
    protected slicePlane: SlicePlane | null;
    pose: Pose;
    center: V3;
    radius: number;
    presetIndex: number;
    selectedInst: number;
    playing: boolean;
    autoLoop: boolean;
    time: number;
    protected dirty: boolean;
    protected dirtyEpoch: number;
    /** A stationary hit survives changes to lighting alone. */
    protected pickEpoch: number;
    protected lastMoveAt: number;
    private lastNonDragAt;
    protected restSample: number;
    protected movingScale: number;
    /** AO as `setAo` asked (null: as the quality draws it, `QUALITY[..].ao`). */
    protected aoOverride: boolean | null;
    protected lodMode: number | 'auto';
    protected lastLodRad: number;
    protected renderW: number;
    protected renderH: number;
    protected dispW: number;
    protected dispH: number;
    protected movingFrame: number;
    protected lastJitter: [number, number];
    protected orthographic: boolean;
    protected lastOrthoDistance: number;
    protected lastRenderPose: Pose | null;
    protected lastRenderAspect: number;
    protected histIdx: number;
    protected histValid: boolean;
    protected prevCam: {
        eye: V3;
        r: V3;
        u: V3;
        f0: V3;
        scale: number;
        aspect: number;
        dstW: number;
        dstH: number;
        time: number;
        startedAt: number;
        preset: number;
        xfVersion: number;
    } | null;
    protected shaderCompileMs: number;
    protected uploadMs: number;
    protected lastFrameMs: number;
    /** Latest pipelined resting sample's measured duration (ms; GPU timestamp when available), cleared on move. */
    protected lastRestMs: number | null;
    protected inFlight: boolean;
    /** Number of callers awaiting `idle()` (e.g. background shader swap); pauses new frames so swaps never starve. */
    protected idlePending: number;
    private inFlightWaiters;
    private idleDoneWaiters;
    protected bgCompileActive: number;
    /** Begins the scene's background compiles, which wait for its first picture (`loadBundle`); null once begun. */
    protected afterFirstPicture: (() => void) | null;
    /** The `pickEpoch` the scene's last resting picture (or its first of any kind) was drawn for; -1: none yet (`step`). */
    protected previewEpoch: number;
    /** The interpreter's picture stays as shown while the compiled passes are made (`loadBundle`): `step` draws what `markDirty` asks alone. */
    protected previewHeld: boolean;
    private bgCompileWaiters;
    protected pendingWork: Promise<void>[];
    protected restStatPending: Promise<void>[];
    protected lastGpuDoneAt: number;
    protected pickPending: boolean;
    protected smoothMs: number;
    protected generation: number;
    protected destroyed: boolean;
    protected bgUpgrading: boolean;
    protected usingInterp: boolean;
    protected rowsPerBand: number;
    protected pacedBands: boolean;
    protected bandPxMs: number;
    protected watchdogBand: boolean;
    protected eyeRounds: number;
    protected lampRounds: number;
    protected movingEyeRounds: number;
    protected movingLampRounds: number;
    /** Moving frames' GPU time (`timestamp-query`), and each pass's when profiling. */
    protected timer: GpuTimer;
    protected lastGpuFrameMs: number | null;
    /**
     * Moving frames left in which the eye may run up to FORMULA_ROUNDS: set where a moving frame's
     * eye left pixels unfinished or overflowed its boxes' room (read back unawaited, `movingStatRead`),
     * counted down by clean ones. (Flying inside a belt every pixel waits on its formula.)
     */
    protected movingOverflowHold: number;
    /** A moving frame's counts, read back without a wait: none copied in while one is mapped. */
    protected movingStatRead: GPUBuffer;
    protected movingStatBusy: boolean;
    /** 2-slot ring for unawaited unfinished-pixel checks on pipelined resting samples (2..16). */
    protected restStatRead: [GPUBuffer, GPUBuffer];
    protected restStatBusy: [boolean, boolean];
    protected restStatSlot: number;
    protected overflowBandRows: number;
    /** Per-view minimum formula rounds held across a restarted settle after async rest unfinished-pixel recovery. */
    protected restEyeFloor: number;
    protected restLampFloor: number;
    protected statBuf: GPUBuffer;
    protected statRead: GPUBuffer;
    protected zoomLeft: number;
    /** What the zoom under way keeps still; null: the target. */
    protected zoomAt: ZoomAnchor | null;
    protected fly: {
        from: Framing;
        to: Framing;
        t: number;
    } | null;
    protected constructor(canvas: HTMLCanvasElement, device: GPUDevice, context: GPUCanvasContext, format: GPUTextureFormat, fused: boolean, studio: StudioEnv, dispPipe: GPUComputePipeline, blitPipe: GPURenderPipeline, seedPipe: GPUComputePipeline, pipes: PipelineCache | Map<string, GPUShaderModule>);
    /** Clears `inFlight` and wakes any microtask waiters immediately (zero setTimeout polling lag). */
    protected endInFlight(): void;
    /** Wakes any callers waiting on `idlePending === 0` (e.g. `capturePng` or `destroy`). */
    protected wakeIdleDone(): void;
    /** Waits until no `idle()` drain is pending so explicit renders like `capturePng` don't get skipped. */
    protected waitNoIdlePending(): Promise<void>;
    /** The scene's first picture is on the screen (once `drawn`, where it is still on the GPU), or none is waited for: its background compiles begin. */
    protected firstPictureShown(drawn?: Promise<unknown>): void;
    /** Caps concurrent background pipeline compiles at `COMPILE_BATCH` even across superseding `loadBundle` calls. */
    protected runInCompileBatch<T>(fn: () => Promise<T>): Promise<T>;
    /** Drains all in-flight GPU work and holds the frame gate (`idlePending`) until `fn` finishes. */
    protected runIdle<T>(fn: () => Promise<T> | T): Promise<T>;
    /** Waits till no frame is being made and all in-flight GPU work has drained (pausing new frames so swaps never starve). */
    protected idle(): Promise<void>;
    /** The player was destroyed, or moved on from generation `gen` (another scene loaded). */
    protected stale(gen: number): boolean;
    /** Waits till no frame is being made (event-driven microtask wakeup, no timer polling). */
    protected notInFlight(): Promise<void>;
    /** A storage buffer the CPU writes (`extra`: more usages). */
    protected storageBuf(label: string, size: number, extra?: number): GPUBuffer;
    /** The history and the temporal guesses forgotten (another scene, or its geometry changed). */
    protected forgetHistory(): void;
    /**
     * AO's passes for the scene shown (the shade's with AO, the AO rays at rest and moving) and its
     * filters, made the first time AO is on for it: until then, and until they are made, no AO is drawn.
     */
    protected ensureAo(): void;
    /** Maximum internal render pixels that fit every storage buffer within device limits. */
    protected maxRenderPixels(): number;
    protected ensureFrameBuffers(pixels: number): void;
    /**
     * The two words that end `fmem` (lit/formula_walk.wgsl `f_direct_bin`): how many formulas its group bytes
     * tell, 0 till their groups' shaders march (`directBin`: the interpreter's one shader is offered every box),
     * and where the bytes begin.
     */
    protected writeLutCount(): void;
    private bufferEntry;
    /** Per band (4 u32): [eyeUnfin, lampUnfin, eyeUsed|overflow, lampUsed|overflow]. */
    protected readStats(bands: number): Promise<Uint32Array>;
    /** The first `bytes` of `buf` (MAP_READ), once the GPU is done with them. */
    protected mapWords(buf: GPUBuffer, bytes: number): Promise<Uint32Array>;
    protected bindPass(p: Pass): void;
    protected rebindAll(): void;
    /** Where the tables' trees, instance records and looks begin. */
    protected useTables(tables: {
        roots: [number, number];
        irecAt: number;
        looksAt: number;
    }): void;
    protected uploadTables(tables: {
        words: Uint32Array<ArrayBuffer>;
        roots: [number, number];
        irecAt: number;
        looksAt: number;
    }): void;
    /** The temporal body guesses texture (binding 32), grown to `w` x `h`: whether made again. */
    protected ensureSeedTexture(w: number, h: number): boolean;
    private seedView;
    /** The frame's buffers the composite reads. */
    protected displaySources(): DisplaySources;
    /** The canvas's aspect. */
    protected aspect(): number;
    /** Start again at a whole frame, even if only its overlays changed. */
    protected restartSamples(): void;
    /** Release the pointer's grace period without cutting short a scrub, zoom or resize. */
    endDrag(): void;
    markDirty(moving?: boolean | 'drag'): void;
    /** Redraw even if a frame is in flight. A light becoming ready cannot move a surface. */
    protected invalidateShading(): void;
    /** Draw moving pictures at `next` from now; false where already. */
    protected resolveQuality(next: ResolvedQualityTier): boolean;
    /** AO is drawn: as `setAo` asked, else as the quality draws it. */
    protected get aoEnabled(): boolean;
    /** RCAS strength for a picture drawn `srcW` x `srcH` and shown on the canvas (quality.ts `rcasOf`). */
    protected rcasFor(srcW: number, srcH: number): number;
    protected uploadMoments(moments: Uint32Array<ArrayBuffer> | null): void;
    setTime(t: number): void;
    /** Waits for the in-flight frames on the GPU till at most `keep` remain (and async rest checks when draining to 0). */
    protected flushPendingWork(keep?: number): Promise<void>;
    /** Destroys `res` once the moving frames on the GPU are done with it. */
    protected retire(res: {
        destroy(): void;
    } | null | undefined): void;
}
