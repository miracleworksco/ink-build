import { RendererPlan } from './plan';
import { type FrameStats } from './types';
/** The GPU state of the scene a `WebGpuPlayer` holds, and each frame drawn from it (`step`). */
export declare class Renderer extends RendererPlan {
    /** The submitted picture's model time and when its draw began on the performance clock. */
    get presentedFrame(): Readonly<{
        time: number;
        startedAt: number;
    }> | null;
    protected animating(): boolean;
    /**
     * Waits till nothing has moved for a while, for work that would hold up a picture that moves: a browser reads a shader
     * on the thread that draws, and a driver makes it on every core it finds. False once `gone`.
     */
    atRest(gone: () => boolean, since?: () => number): Promise<boolean>;
    /**
     * `atRest`, and nothing more of the model come in for as long, nor its first picture: for shaders no picture waits for. A printer's own normals, 728,000
     * characters begun while its parts came in, held one of its pictures 340 ms on an RTX 3080.
     */
    allIn(gone: () => boolean): Promise<boolean>;
    /** The picture moves by itself, or the user moved it just now: the next is drawn as a moving one. */
    protected inMotion(): boolean;
    /** Whether a viewport has more pictures to draw, including refinement after a move. */
    needsFrame(moving?: boolean): boolean;
    /** Render one frame if needed; returns stats if a frame was rendered. */
    step(dtSec: number): Promise<FrameStats | null>;
    /**
     * A planned frame drawn: the floor's map where due, the bands traced (a resting frame's checked
     * and retried till nothing is left unfinished), the post passes and the blit; a moving frame
     * returned at its submit (`pendingWork`). False where the player changed meanwhile.
     */
    private drawFrame;
    /** Sample `sample` of the resting picture took `ms`. */
    private noteRest;
    /** After a frame: the moving scale fitted, or the resting picture's samples (or native tiles) moved on; its stats. */
    private endFrame;
}
