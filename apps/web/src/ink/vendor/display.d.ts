import type { V3 } from './nav';
import type { PipelineCache } from './pipelines';
/** blit.wgsl's `Blit`: the active sub-rect's UV scale and safe edge, a texel, the RCAS strength. */
export declare const BLIT_UNIFORM_BYTES = 32;
/** The composite's pipeline (display.wgsl) and the blit's to a `format` canvas (blit.wgsl), each begun when called. */
export declare function displayPipelines(device: GPUDevice, cache: PipelineCache, format: GPUTextureFormat): {
    composite: () => Promise<GPUComputePipeline>;
    blit: () => Promise<GPURenderPipeline>;
};
/** A native tile: its pixels of the canvas, and the rect drawn for them (`ox`, `oy`, `tw` x `th`, with its gutter). */
export interface HiResTile {
    x0: number;
    y0: number;
    w: number;
    h: number;
    ox: number;
    oy: number;
    tw: number;
    th: number;
    last: boolean;
}
/** A `cw` x `ch` canvas cut into tiles of at most `maxRenderPx` pixels with their gutters, in rows. */
export declare function planHiResTiles(cw: number, ch: number, maxRenderPx: number): Array<{
    x0: number;
    y0: number;
    w: number;
    h: number;
}>;
/** Tile `t` of a `cw` x `ch` canvas with its gutter (`last`: the picture's last). */
export declare function hiResTileOf(t: {
    x0: number;
    y0: number;
    w: number;
    h: number;
}, cw: number, ch: number, last: boolean): HiResTile;
/** The frame's buffers the composite reads (`display.wgsl`): null till made. */
export interface DisplaySources {
    imageBuf: GPUBuffer | null;
    gbuf: GPUBuffer | null;
    veilBuf: GPUBuffer | null;
    selectedBuf: GPUBuffer | null;
    motionBuf: GPUBuffer;
}
/** A camera as the composite reprojects by: its eye, axes and lens. */
export interface DisplayCam {
    eye: V3;
    r: V3;
    u: V3;
    f0: V3;
    scale: number;
    aspect: number;
}
/** What one composite draws (`DisplayTargets.writeDisplay`): display.wgsl's `Disp`. */
export interface DisplayFrame {
    /** The picture drawn, and the target's rect it is composited into. */
    srcW: number;
    srcH: number;
    dstW: number;
    dstH: number;
    /** display.wgsl's `FLAG_*`. */
    flags: number;
    selectedInst: number;
    selectedCount: number;
    cam: DisplayCam;
    /** The history's camera (null: none, the frame's own). */
    prev: DisplayCam | null;
    floorZ: number;
    sceneEps: number;
    jx: number;
    jy: number;
    /** The target texture's size. */
    texW: number;
    texH: number;
    /** `sum`'s offset in `image` (lit/shade.wgsl `//W:`). */
    sumAt: number;
    /** A native tile's origin and gutter, packed 16 + 16 bits. */
    tile0?: number;
    tile1?: number;
}
export declare class DisplayTargets {
    private device;
    private context;
    /** display.wgsl's `composite` (compute, 0 storage writes in a fragment) and blit.wgsl's render pipeline. */
    readonly dispPipe: GPUComputePipeline;
    readonly blitPipe: GPURenderPipeline;
    /** Destroys a resource once the frames on the GPU are done with it. */
    private retire;
    dispTex: GPUTexture | null;
    histTex: [GPUTexture, GPUTexture] | null;
    /** What surface each history texel holds (display.wgsl `pack_meta`): `r32uint`, 4 B/px, read and written in turn. */
    histMeta: [GPUTexture, GPUTexture] | null;
    dispTexSize: [number, number];
    /** The composite reading history 0 (writing 1), and the reverse. */
    dispGroups: [GPUBindGroup, GPUBindGroup] | null;
    blitGroup: GPUBindGroup | null;
    /** The blit of each history texture (display.wgsl): a picture with nothing over it is shown from its history. */
    histBlitGroups: [GPUBindGroup, GPUBindGroup] | null;
    /** The texture the canvas was last drawn from (a snapshot reads it back). */
    shownTex: GPUTexture | null;
    hiResTex: GPUTexture | null;
    hiResTexSize: [number, number];
    hiResBlitGroup: GPUBindGroup | null;
    hiResDispGroup: GPUBindGroup | null;
    readonly dispUniform: GPUBuffer;
    readonly blitUniform: GPUBuffer;
    private blitSamp;
    constructor(device: GPUDevice, context: GPUCanvasContext,
    /** display.wgsl's `composite` (compute, 0 storage writes in a fragment) and blit.wgsl's render pipeline. */
    dispPipe: GPUComputePipeline, blitPipe: GPURenderPipeline,
    /** Destroys a resource once the frames on the GPU are done with it. */
    retire: (res: {
        destroy(): void;
    } | null | undefined) => void);
    /** The composite's groups on the frame's buffers are made again at the next frame (`all`: and the blit's, nothing shown). */
    unbind(all?: boolean): void;
    /** The native tiles' target, dropped (`retire`). */
    dropHiRes(): void;
    /** Every target dropped, so no picture of a scene before bleeds into the next. */
    drop(): void;
    /**
     * The TSR target and its history, grown (never shrunk, within `capPx` pixels) to hold `w` x `h`,
     * its groups on `src`: the rect drawn, within `maxTextureDimension2D`. `resized`: made again, the history lost.
     */
    ensure(w: number, h: number, capPx: number, src: DisplaySources): {
        size: [number, number];
        resized: boolean;
    };
    /** The native tiles' `cw` x `ch` target and its groups: false where it cannot be made (yet). */
    ensureHiRes(cw: number, ch: number, src: DisplaySources): boolean;
    /** The composite (display.wgsl) into `out`, reading the history `histRead` and its meta, writing the others. */
    private dispGroupOf;
    blitGroupOf(view: GPUTextureView): GPUBindGroup;
    /**
     * The blit's uniform (blit.wgsl `Blit`): `bw` x `bh` of a `texW` x `texH` texture to the canvas,
     * RCAS-sharpened by `rcas`.
     */
    writeBlit(bw: number, bh: number, texW: number, texH: number, rcas: number): void;
    /** The composite's uniform (display.wgsl `Disp`) for `d`. */
    writeDisplay(d: DisplayFrame): void;
    /** The blit to the canvas from `group`'s texture (`label`, `timestampWrites`: as the frame's pass is timed). */
    present(enc: GPUCommandEncoder, group: GPUBindGroup, label?: string, timestampWrites?: GPURenderPassTimestampWrites): void;
    /**
     * The picture last shown (`shownTex`, else `display-out`), its first `srcW` x `srcH`, as a PNG:
     * Each requested side is clamped to 64–2048 px. With one side specified, preserve
     * the aspect ratio down to a single pixel on the other side.
     */
    snapshot(srcW: number, srcH: number, options?: {
        width?: number;
        height?: number;
    }): Promise<{
        pngBase64: string;
        width: number;
        height: number;
    }>;
    destroy(): void;
}
export declare function snapshotSize(srcW: number, srcH: number, options?: {
    width?: number;
    height?: number;
}): {
    width: number;
    height: number;
};
