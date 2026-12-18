import type { Pass, Passes } from './shader_plan';
import type { GpuTimer } from './timer';
/** Samples a resting picture accumulates. */
export declare const REST_SAMPLES = 16;
/**
 * The instances a model needs for its resting samples to walk the picture before's hit and
 * blocker first (reproj_seed.wgsl): a 1,155-body robot's rest 5-13% sooner; under 400 (a CoreXY
 * gantry, a PC test bench) the guesses cost what they save.
 */
export declare const REST_SEED_INSTANCES = 1000;
/** A picture this soon after the last move is still a moving one. */
export declare const SETTLE_DELAY_MS = 110;
/**
 * Moving frames on the GPU at once. With one, each frame waited for the last to be reported done
 * before it was sent (the GPU idle meanwhile: a 1,155-body robot, RTX 3080, 8.6 ms of GPU work a frame
 * at 42 frames a second); with two, the GPU is fed while the browser reports, a frame later at most.
 */
export declare const MOVING_IN_FLIGHT = 2;
/**
 * Resting samples faster than this (ms) pipeline 2-in-flight like moving frames to hide Dawn/rAF
 * round-trip stalls; heavier frames stay at 1-in-flight so pointer drags never queue behind two.
 */
export declare const REST_PIPELINE_MAX_MS = 40;
/** Background pipelines compiled at once across loads (two dozen large ones at once spike driver memory). */
export declare const COMPILE_BATCH = 8;
export declare const BAND_MS = 350;
export declare const WATCHDOG_BAND_MS = 600;
export declare const FIRST_FORMULA_ROUNDS = 3;
/** Bands whose unfinished/used stats a frame reads back (16 B/band). */
export declare const STAT_BANDS = 1024;
/** Moving frames the eye may run FORMULA_ROUNDS after one left pixels unfinished (`movingOverflowHold`). */
export declare const MOVING_OVERFLOW_HOLD = 30;
/** 2.3M px cap per pass (<= 74 MiB gbuf; settled 5K tiles into native hiResTex). */
export declare const MAX_INTERNAL_PIXELS = 2304000;
/** A band's rows, from the last frame's time a pixel (`pxMs`, 0: none yet) within `capRows` (`watchdog`: a band passed WATCHDOG_BAND_MS). */
export declare function bandRowsFor(pxMs: number, w: number, capRows: number, watchdog: boolean): number;
/**
 * What a resting frame's bands left (`left`: each band's [eyeUnfin, lampUnfin, eyeUsed, lampUsed],
 * the used words' top bit an fbox overflow), its eye and lamp short of FORMULA_ROUNDS where
 * `eyeShort`, `lampShort`: the bands finished's most rounds used; whether to run every round
 * (`bumpEye`, `bumpLamp`); and the bands to draw again (`retry`): each unfinished one, halved where
 * fbox overflowed (`halves`), and without a bump only those halved, the rest `dropped`.
 */
export declare function checkBands(left: Uint32Array, bands: [number, number][], eyeShort: boolean, lampShort: boolean): {
    unfinished: number[];
    eyeUsed: number;
    lampUsed: number;
    bumpEye: boolean;
    bumpLamp: boolean;
    retry: [number, number][];
    halves: number[];
    dropped: boolean;
};
/**
 * A frame's compute work in one compute pass (`fuse`): Dawn pays a pass's begin and end, and Vulkan a
 * barrier over everything, for each of a frame's ten passes and three `clearBuffer`s; within a pass each
 * dispatch is a usage scope of its own, so what one writes the next reads (and `seedTex`, written by the
 * seed's and read by the eye's, may share one). Ended before anything that is no dispatch (a copy, a
 * render pass, an overlay's passes, `finish`) and begun again after. Unfused (a pick, profiling), each
 * dispatch's pass is its own, timed while profiling (`GpuTimer.passDesc`).
 */
export declare class FrameEncoder {
    private timer;
    private fargs;
    readonly fuse: boolean;
    private cp;
    private tsWrites;
    /** The frame's timed span began with its compute pass (`timeFrom`). */
    timed: boolean;
    constructor(timer: GpuTimer, fargs: GPUBuffer, fuse: boolean);
    /** The frame's next compute pass begins its timed span. */
    timeFrom(writes: GPUComputePassTimestampWrites): void;
    /** The frame's compute pass, begun if need be; none unfused. */
    private cpOf;
    /** The frame's compute pass ended (before a copy, a render pass, `finish`). */
    end(): void;
    finish(enc: GPUCommandEncoder): GPUCommandBuffer;
    /** One dispatch's pass: the frame's, else one of its own, ended by `done`. */
    begin(enc: GPUCommandEncoder, label: string): GPUComputePassEncoder;
    done(cp: GPUComputePassEncoder): void;
    /** `p` over `gx` x `gy` workgroups. */
    pass(enc: GPUCommandEncoder, p: Pass, gx: number, gy: number, label?: string): void;
    /** A clear: a dispatch in the frame's pass, else `clearBuffer` (`left`'s and, with formulas, theirs; theirs; the painted pixels' count). */
    clear(enc: GPUCommandEncoder, passes: Passes, which: 'frame' | 'fatom' | 'painted', left: GPUBuffer, fatom: GPUBuffer | null): void;
    /** A pass that plans (`plan`, one workgroup) then runs `p` over what it planned (the indirect arguments at `at`). */
    private planned;
    /** The clear walls over the rows the eye's pass just drew: a group for each tile it listed, and no other. */
    sheets(enc: GPUCommandEncoder, passes: Passes, p: Pass, paintPass: Pass | null): void;
    /** The painted pixels the shade left, with their paint (`plan_paint`: their groups). */
    shadePaint(enc: GPUCommandEncoder, planPaint: Pass, paint: Pass): void;
    /**
     * The formulas' rounds after the eye's (or the lamp's) pass. `moving`: a moving picture drawn with its own eye
     * (`eyeFast`), whose later walks are in singles too (`eyeAgainFast`), as its lamp's parked quads' are (`lampAgainFast`).
     */
    formulaRounds(enc: GPUCommandEncoder, passes: Passes, lamp: boolean, rounds: number, moving?: boolean): void;
}
