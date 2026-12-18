import { RendererPlan } from './plan';
import type { FrameStats } from './types';
/** The GPU state of the scene a `WebGpuPlayer` holds, and each frame drawn from it (`step`). */
export declare class Renderer extends RendererPlan {
    /** The submitted picture's model time and when its draw began on the performance clock. */
    get presentedFrame(): Readonly<{
        time: number;
        startedAt: number;
    }> | null;
    /** Render one frame if needed; returns stats if a frame was rendered. */
    step(dtSec: number): Promise<FrameStats | null>;
    /**
     * A planned frame drawn: the floor's map where due, the bands traced (a resting frame's checked
     * and retried till nothing is left unfinished), the post passes and the blit; a moving frame
     * returned at its submit (`pendingWork`). False where the player changed meanwhile.
     */
    private drawFrame;
    /** After a frame: the moving scale fitted, or the resting picture's samples (or native tiles) moved on; its stats. */
    private endFrame;
}
