import { SceneState } from '../nav';
import { RendererPasses } from './passes';
import { type Frame } from './types';
/** A frame planned before any of it is encoded (`Renderer`, draw.ts, draws it). */
export declare abstract class RendererPlan extends RendererPasses {
    /**
     * A frame's decisions, before anything of it is encoded: its sizes and targets, its camera and
     * jitter, the uniforms its passes read (written), its formulas' rounds and its LOD.
     */
    protected planFrame(state: SceneState, isMoving: boolean, stepMovingScale: number): Frame;
}
