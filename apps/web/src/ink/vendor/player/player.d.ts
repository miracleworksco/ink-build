import { type V3 } from '../nav';
import { PlayerScene } from './load';
import { type LegacyQualityTier, type QualityTier, type ResolvedQualityTier } from '../quality';
export interface PickResult {
    instance: number;
    path: string;
    point: V3;
    /** The path still exists after an edit, but the point belongs to the previous picture. */
    fromPreviousScene?: true;
}
/** Visible intervals on the canvas, measured in CSS pixels to each pixel center. */
export interface VisibleRows {
    /** One picture pixel's width and height in CSS pixels: the precision of every x and y here. */
    readonly pixel: readonly [number, number];
    /**
     * Each row read, top to bottom: its centre `y`; the `runs` of pixels showing the instance
     * there, each its first and last pixel's centre `x`; and the first and last pixels showing any
     * part (`scene`), or null. In CSS pixels from the canvas's top left.
     */
    readonly rows: ReadonlyArray<{
        readonly y: number;
        /** False if any ray is unfinished. Only a complete empty row proves absence. */
        readonly complete: boolean;
        readonly runs: ReadonlyArray<readonly [number, number]>;
        readonly scene: readonly [number, number] | null;
    }>;
}
/** A WebGPU viewport of an Ink scene: loads bundles and deltas, and does what the user asks of the picture. */
export declare class WebGpuPlayer extends PlayerScene {
    /** This player moves parts by `PartOverride.transform` (SE(3) deltas), refitting rather than rebuilding. */
    readonly supportsTransformOverrides: true;
    private onErrorCb?;
    private onUndrawnCb?;
    private undrawn;
    /**
     * Makes ahead what the next player draws with, so its model is all it waits for: called where one is likely to be
     * opened. The browser keeps what it makes of a shader, so later ones take little.
     */
    static prepare(): Promise<void>;
    static create(canvas: HTMLCanvasElement, options?: {
        onError?: (message: string) => void;
        onUndrawn?: (paths: string[]) => void;
    }): Promise<WebGpuPlayer>;
    protected setUndrawn(instances: number[]): void;
    /**
     * Surfaces the first root WebGPU error for the current scene without letting cascading
     * secondary `"is invalid due to a previous error"` messages overwrite it.
     */
    handleUncapturedGpuError(msg: string): void;
    /** Enable or disable progressive native-resolution (e.g. 5K) tiled crisp snap-back when settled. */
    setNativeHiRes(enabled: boolean): void;
    getNativeHiRes(): boolean;
    /** Configure weak-GPU / low-power interactive shading budget ('auto' | true | false). */
    setLowPowerMode(mode: 'auto' | boolean): void;
    getLowPowerMode(): 'auto' | boolean;
    /**
     * How the picture spends the GPU (`QUALITY`): `auto` (from AUTO_START) steps among
     * `performance`, `standard` and `studio` by measured moving frame time (and below `performance`
     * where even that is slow: AUTO_SURVIVAL); any other is held. An old name (`low`, `light`,
     * `medium`, `high`, `balanced`, `ultra`) is taken as its new one; an unknown one throws.
     */
    setQuality(asked: QualityTier | LegacyQualityTier): void;
    getQuality(): QualityTier;
    getResolvedQuality(): ResolvedQualityTier;
    /** Told of each change of quality, asked for or `auto`'s own. */
    setOnQualityChange(cb: ((info: {
        tier: QualityTier;
        resolved: ResolvedQualityTier;
    }) => void) | null): void;
    /** Re-present the retained picture and copy it before WebGPU releases the
     * canvas texture. This includes the final sharpening at full device size,
     * without stopping playback or changing the camera for an inspection. */
    captureCanvasPng(): Promise<Blob>;
    capturePng(options?: {
        width?: number;
        height?: number;
    }): Promise<{
        pngBase64: string;
        width: number;
        height: number;
    }>;
    /** AO on or off whatever the quality (null: as the quality draws it, only `studio`). */
    setAo(enabled: boolean | null): void;
    /** Configure hierarchical LOD proxy threshold in pixels ('auto' or explicit px; 0 disables LOD). */
    setLod(mode: number | 'auto'): void;
    private reloadForLod;
    getLod(): number | 'auto';
    setStudio(index: number): string;
    cycleStudio(): string;
    destroy(): void;
    /** Never mistake a refining picture for empty space, or wait across a move or reload. */
    private finishRestFrame;
    /**
     * Waits for the frame being drawn, for a click on what it shows: false where the view or the scene
     * changed meanwhile. A model playing under a still camera is clicked as any other.
     */
    private finishClickedFrame;
    /**
     * Which pixels would pick this occurrence, without changing selection. Sample up to 64
     * canvas-relative CSS rows in the resting view. A tile or proxy needs an exact row trace.
     * Null for a busy or stale picture. Only known hits contribute to the intervals.
     */
    visibleRows(instance: number, asked: readonly number[]): Promise<VisibleRows | null>;
    /** The G-buffer does not hold the full frame's exact hits: LOD proxies drew it, or a native tile was drawn over it. */
    private gbufInexact;
    /** A row of the full frame can be traced again (`retraceRow`). */
    private canRetrace;
    /** `cam` back to the full frame's (`w` x `h` through jitter `jx`, `jy`), where a native tile's sub-frustum was. */
    private writeFrameCam;
    /** Room for one row of `w` pixels' `gbuf` and `veil` entries (`retraceRow`). */
    private rowBackup;
    /**
     * Encodes row `row` (of `w` pixels) traced again exactly, without LOD proxies, at the camera on
     * `cam`, into `gbuf` and `veil`, the row as drawn kept in `backup` first (`restoreRow` puts it back).
     * Submit before encoding another: it writes `round`.
     */
    private retraceRow;
    /** Puts back the row `retraceRow` kept in `backup`. */
    private restoreRow;
    /**
     * What the picture last drawn shows at `u`, `v` (0..1 from its top left): the instance (-1: none),
     * which of its pieces is `drawn` there, and the point of it, of the scene `state`; null where unfinished or the player changed.
     * `exact` traces the row again where LOD proxies drew it; one a native tile was drawn over always
     * is. All it encodes is submitted before it first waits, so frames may be drawn meanwhile.
     */
    private readPicture;
    /**
     * The part shown at a point of the page, selected: null over empty space, 'busy' where the picture
     * could not be read (it is moving, unfinished, or another pick has it), which says nothing of either.
     */
    pick(clientX: number, clientY: number): Promise<PickResult | 'busy' | null>;
    /**
     * Reads how far the surface under a zoom's pointer is, for the zoom to be about it. The glide does
     * not wait, nor is a frame held. (Called where no frame is being encoded: at an event, or as `step` begins.)
     */
    protected findZoomSurface(): void;
    /**
     * Profile one frame's per-pass GPU compute times (ms) using WebGPU `timestamp-query`. At rest,
     * `fresh` draws its first sample; else the sample after the last one drawn (its guesses from that).
     */
    profilePasses(moving: boolean, forcedScale?: number, fresh?: boolean): Promise<Record<string, number>>;
    /** The next `step` draws: a moving frame (an orbit), else a resting one from its first sample (`fresh`) or the next. */
    private forceFrame;
    /** Benchmark helper: run N forced frames at specified scale & moving/rest mode. */
    benchmark(frames: number, moving: boolean, forcedScale?: number): Promise<{
        avgMs: number;
        minMs: number;
        maxMs: number;
        p50Ms: number;
        fps: number;
        width: number;
        height: number;
        shaderCompileMs: number;
        uploadMs: number;
    }>;
}
