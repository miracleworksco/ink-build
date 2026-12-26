import type { Pass, Passes, VeilFill } from './shader_plan';
import type { GpuTimer } from './timer';
/**
 * The interpreter's first picture is left as it is this long for the compiled passes' to take its place, which most
 * models' do. Then it is sharpened as it is: a wired printer's compiled passes took 31 s of a new browser profile (2026-12).
 */
export declare const PREVIEW_HELD_MS = 1000;
/**
 * While a picture moves, a background shader that took longer than `READ_FREE_MS` to read is followed by three times the rest
 * of it without another: a browser reads one on the thread that sends its pictures, some 0.3 ms a thousand characters. A
 * wired printer's eight of 420,000, back to back, held its first second to 2 to 12 pictures of 4 ms each. Not where a
 * picture takes the GPU `READ_BESIDE_MS`: it waits for what they make. (Under it are a card's first, still at its idle clock.)
 * Nor where all are read in less: an M4 drew 47 in that second, and apart they only made the sharp picture later.
 */
export declare const READ_FREE_MS = 50;
export declare const READ_BESIDE_MS = 40;
/** How long nothing has moved when shaders are made that no picture waits for (`atRest`). */
export declare const AT_REST_MS = 1000;
/** A model turned by hand without a stop is shown its next version after this long all the same. */
export declare const LEFT_OLD_MS = 10000;
/** Samples a resting picture accumulates. */
export declare const REST_SAMPLES = 16;
/** A resting picture whose samples each take longer than this is too heavy to refine: it is left at its second, with no native tiles. */
export declare const TOO_HEAVY_MS = 500;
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
/** Boxes marched by the interpreter, more than which are drawn in bands from the first. */
export declare const BANDED_BOXES = 80000;
export declare const BAND_MS = 350;
export declare const WATCHDOG_BAND_MS = 600;
export declare const FIRST_FORMULA_ROUNDS = 3;
/** Bands whose unfinished/used stats a frame reads back (16 B/band). */
export declare const STAT_BANDS = 1024;
/** The most of `gbuf` read back at once to name the parts a view waits on (`findUndrawn`). */
export declare const UNDRAWN_READ_BYTES: number;
/** Moving frames the eye may run FORMULA_ROUNDS after one left pixels unfinished (`movingOverflowHold`). */
export declare const MOVING_OVERFLOW_HOLD = 30;
/** 2.3M px cap per pass (<= 74 MiB gbuf; settled 5K tiles into native hiResTex). */
export declare const MAX_INTERNAL_PIXELS = 2304000;
/** A band's rows, from the last frame's time a pixel (`pxMs`, 0: none yet) within `capRows` (`watchdog`: a band passed WATCHDOG_BAND_MS). */
export declare function bandRowsFor(pxMs: number, w: number, capRows: number, watchdog: boolean): number;
/** The rounds a band is drawn again with where rays were still on their way after `rounds`. */
export declare function moreRounds(rounds: number): number;
/**
 * The bands to draw again with `rounds`, twice those before at most, where the last took `rowMs` a row: each cut to take
 * about `BAND_MS`, as one submission too long resets a slow GPU. (A round walks past every box marched before it, so
 * twice the rounds are up to four times the work.)
 */
export declare function cutForRounds(bands: [number, number][], rowMs: number): [number, number][];
/**
 * What a resting frame's bands left (`left`: each band's [eyeUnfin, lampUnfin, eyeUsed, lampUsed],
 * the used words' top bit an fbox overflow, and one more than the rounds run where rays were still
 * on their way), drawn with `eyeRounds` and `lampRounds`: the bands finished's most rounds used; whether to run
 * more (`moreRounds`: each passes a box a ray at least, so they end; none helps a ray that was refused)
 * (`bumpEye`, `bumpLamp`); and the bands to draw again (`retry`): each unfinished one, halved where
 * fbox overflowed (`halves`), and without a bump only those halved, the rest `dropped`.
 */
export declare function checkBands(left: Uint32Array, bands: [number, number][], eyeRounds: number, lampRounds: number): {
    unfinished: number[];
    eyeUsed: number;
    lampUsed: number;
    bumpEye: boolean;
    bumpLamp: boolean;
    retry: [number, number][];
    halves: number[];
    dropped: [number, number][];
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
    private sheetsWrites;
    /** The frame's timed span began with its compute pass (`timeFrom`). */
    timed: boolean;
    constructor(timer: GpuTimer, fargs: GPUBuffer, fuse: boolean);
    /** The frame's next compute pass begins its timed span. */
    timeFrom(writes: GPUComputePassTimestampWrites): void;
    /** The next clear walls' passes (`sheets`) are a compute pass of their own, timed by `writes`. */
    timeSheets(writes: GPUComputePassTimestampWrites): void;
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
    /** A pass that plans (`plan`, one workgroup) then runs `p`, each in turn, over what it planned (the indirect arguments at `at`). */
    private planned;
    /**
     * The clear walls over the rows the eye's pass just drew: a group for each tile it listed, and no other. Then `left`, over
     * the pixels `p` left it. `blocks`: those are a pixel a block (`roundBlocks`), and the others are filled in from them.
     */
    sheets(enc: GPUCommandEncoder, plan: Pass | null, p: Pass, planLeft: Pass | null, left: Pass | null, blocks?: VeilFill | null): void;
    /** The painted pixels the shade left, with their paint (`plan_paint`: their groups). */
    shadePaint(enc: GPUCommandEncoder, planPaint: Pass, paint: Pass): void;
    /** Which cells of the parts in windows hold any of them now: `ask` over the top layer's `tops` blocks, then over what each layer left, `next` between. */
    live(enc: GPUCommandEncoder, { ask, next }: {
        ask: Pass[];
        next: Pass;
    }, tops: number): void;
    /**
     * The formulas' rounds after the eye's (or the lamp's) pass. `moving`: a moving picture drawn with its own eye
     * (`eyeFast`), whose later walks are in singles too (`eyeAgainFast`), as its lamp's parked quads' are (`lampAgainFast`).
     * `busy`: the rounds that lately had boxes to march; those past them are marched by one pass (`every`), not each group's: a browser
     * checks each indirect dispatch with a buffer and a dispatch of its own, empty or not (a printer's 83 a frame: 33 ms of an RTX 3080's, idle).
     */
    formulaRounds(enc: GPUCommandEncoder, passes: Passes, lamp: boolean, rounds: number, moving?: boolean, busy?: number): void;
}
