import { SceneState, type Framing, type V3 } from '../nav';
import { type FrameEncoder } from '../frame';
import { type ResolvedQualityTier } from '../quality';
import type { VeilFill } from '../shader_plan';
import { RendererResources } from './resources';
import type { Frame } from './types';
/** The passes a frame is encoded with, from the GPU state (`RendererResources`). */
export declare abstract class RendererPasses extends RendererResources {
    /** The display composited again now, or after the frame being made. */
    protected recomposite(): void;
    /** The display's camera-dependent overlays over its first `tw` x `th`: a sim overlay's, and the arrows. */
    private drawOverlays;
    /** The last picture composited again (a selection, arrows or an overlay changed), and shown. */
    protected redrawCompositeOnly(): void;
    /**
     * A moving frame's counts, copied to `movingStatRead` (each band's [eyeUnfin, lampUnfin, eyeUsed, lampUsed];
     * `bands` null: a frame in one submission, both counts of unfinished pixels in the first), read once the GPU is done and never awaited by a frame, which `ran` so many rounds. None is copied in again till this one is read (`movingStatBusy`).
     */
    protected readMovingStats(bands: number | null, gen: number, ran: {
        eyeRounds: number;
        lampRounds: number;
    }): void;
    /** Next free ring slot for a pipelined resting sample's unfinished-pixel readback, or -1 if both are busy. */
    protected takeRestStatSlot(): number;
    /**
     * Unawaited unfinished-pixel check for a pipelined resting sample (2..16): in the rare event a
     * sub-pixel jitter hits an extra formula round or overflows `fbox`, bumps rounds / caps band rows
     * and restarts the settle cleanly (`shade.wgsl` never adds unfinished pixels into `sum`).
     */
    protected readRestStats(slot: number, gen: number, startEpoch: number, eyeRounds: number, lampRounds: number, rows: number): void;
    /**
     * What a moving frame's eye left: a real tear or box-pool overflow (at least 0.02% of pixels,
     * clamped to [64, 256] px, e.g. flying inside a belt where pixels wait on its formula) holds
     * eye rounds up to FORMULA_ROUNDS for MOVING_OVERFLOW_HOLD moving frames, whatever the quality's
     * cap; isolated grazing edge pixels (< 64 px) are filled cleanly by TSR without paying 8-round
     * dispatch overhead. Clean frames count down and restore the scene's settled round count.
     */
    private noteMovingStats;
    /**
     * A moving frame took `frameMs` at `renderedScale`, drawn at quality `tier`: the next moving
     * frame's scale (quality.ts `fitMovingScale`), and (`judge`, `auto`) its say in the quality.
     * `isGpuTime`: `frameMs` comes from hardware `timestamp-query`. `ghostLog`: the blocks its ghosts were traced in (null: no
     * say in them), `ghostPart` their part of its time: not measured (no `timestamp-query`), they stay as they are, a pixel each.
     */
    protected adaptMovingScale(frameMs: number, renderedScale: number, tier?: ResolvedQualityTier, judge?: boolean, isGpuTime?: boolean, ghostLog?: number | null, ghostPart?: number | null): void;
    /** Waits (under `step()`'s `inFlight` lock) till at most `keep` frames are on the GPU: false if the player changed or `idle()` is waiting. */
    protected waitFrames(keep: number): Promise<boolean>;
    protected applyFraming({ eye, yaw, pitch, center, radius }: Framing): void;
    /** The camera zoomed by `k` about `point`, its target with it. */
    protected zoomBy(point: V3, k: number): void;
    /** Looks up the surface under `zoomAt` in the picture drawn (`WebGpuPlayer`). */
    protected findZoomSurface(): void;
    /** Smooth wheel zoom and view flights, `dtSec` on: whether the camera moved. */
    protected glide(dtSec: number): boolean;
    /** The moments, tables and instances on the GPU brought up to the scene's (a time set, overrides changed). */
    protected syncScene(state: SceneState): void;
    /** Release pixel storage at a quarter of its area. Size for the canvas, independent of
     * moving scale, and any extra entries for ghost blocks in a narrow view. */
    protected fitPixelBuffers(f: Frame): void;
    /** Temporal guesses (reproj_seed.wgsl), encoded once before the first band's eye overwrites `gbuf`. */
    private encodeSeed;
    /** `left`'s unfinished count and, with formulas, the rounds used, copied into `stat` at byte `at` (and `at` + 8). */
    private copyStat;
    /** One band's `rows` traced: the eye, the clear walls, the lamp (`stat`: its 16-byte slot for the counts, or none; `told`: the eye's rounds used alone, for `readMovingStats`). */
    protected traceBand(f: Frame, enc: GPUCommandEncoder, rows: number, stat: number | null, told?: boolean): void;
    /** The clear walls' pass, where there are any: overrides' looks (`blocks`: a pixel a block of those traced), else the moving or resting sheets. */
    protected encodeSheets(fe: FrameEncoder, enc: GPUCommandEncoder, moving: boolean, blocks?: VeilFill | null): void;
    /** The display composited again, if asked for while generation `gen`'s frame was being made. */
    protected compositeIfPending(gen: number): void;
    /** After the bands: AO, the shade, a scalar overlay, the composite (into the TSR target, or a native tile), and the overlays. */
    protected post(f: Frame, enc: GPUCommandEncoder): void;
    /**
     * Pass 7: the picture blitted to the canvas (`endTs`: the frame's timed span ends with it). False,
     * nothing drawn, for a native tile but the last: the settled picture stays shown, then the whole
     * native one is swapped in at once.
     */
    protected present(f: Frame, enc: GPUCommandEncoder, endTs?: GPURenderPassTimestampWrites): boolean;
    /** `round` (`packRound`) for `rows` rows from `y0` of `frame`. */
    protected writeRound(frame: Frame, y0: number, rows: number): void;
}
