import type { V3 } from './nav';
import type { PipelineCache } from './pipelines';
export interface OverlayArrow {
    /** World-space tail position in mm. */
    from: V3;
    /** World-space tip position in mm. */
    to: V3;
    /** Optional sRGB color in [0..1] (default amber [1.0, 0.55, 0.12]). */
    color?: [number, number, number];
    /** Optional shaft radius in mm (auto-scaled if omitted). */
    radius?: number;
    /** Optional head length in mm (auto-scaled if omitted). */
    headLength?: number;
    /** Optional head radius in mm (auto-scaled if omitted). */
    headRadius?: number;
}
/** The camera the arrows are drawn from: the picture's (`srcW` x `srcH`, jittered by `jx`, `jy`) into `display-out`. */
export interface ArrowView {
    eye: V3;
    r: V3;
    u: V3;
    f0: V3;
    lensScale: number;
    aspect: number;
    srcW: number;
    srcH: number;
    jx: number;
    jy: number;
}
/** The arrows asked for that can be drawn: finite, longer than 0.1 µm, their colours clamped to [0, 1]. */
export declare function cleanArrows(arrows: readonly OverlayArrow[]): OverlayArrow[];
export declare class ArrowOverlay {
    private device;
    private cache;
    /** Destroys a resource once the frames on the GPU are done with it. */
    private retire;
    /** The caller's arrows (`cleanArrows`), and those drawn: theirs and a sim overlay's vectors (`combine`). */
    explicit: OverlayArrow[];
    all: OverlayArrow[];
    private pipes;
    private loading;
    private destroyed;
    private layout;
    private compLayout;
    private compGroup;
    private viewBuf;
    private meshBuf;
    private instBuf;
    private instCap;
    /** On the frame's `gbuf`: made again after it is (`unbind`). */
    private group;
    private depthTex;
    private msaaTex;
    private resolveTex;
    private size;
    constructor(device: GPUDevice, cache: PipelineCache,
    /** Destroys a resource once the frames on the GPU are done with it. */
    retire: (res: {
        destroy(): void;
    } | null | undefined) => void);
    /** The arrows drawn: the caller's and `vectors`; their pipelines begun where there are any (`onReady` once made). */
    combine(vectors: readonly OverlayArrow[], onReady: () => void): void;
    /** The `gbuf` was made again: its bind group is, at the next draw. */
    unbind(): void;
    /** The arrows' 4x MSAA depth, colour, and composite pipelines (arrows.wgsl), made with the first arrows shown. */
    private ensurePipes;
    /** The arrows drawn into the first `tw` x `th` of `dispTex` (`dispTexSize` its texture's) from `v`, depth-tested against `gbuf`. */
    encode(enc: GPUCommandEncoder, dispTex: GPUTexture, dispTexSize: [number, number], gbuf: GPUBuffer, tw: number, th: number, v: ArrowView, orthoDistance?: number): void;
    destroy(): void;
}
