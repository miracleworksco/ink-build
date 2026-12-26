import { SceneState } from '../nav';
import { RendererPasses } from './passes';
import { type Frame } from './types';
/** A frame planned before any of it is encoded (`Renderer`, draw.ts, draws it). */
export declare abstract class RendererPlan extends RendererPasses {
    private uploadedEye;
    private scatter;
    /** On a new scene or delta the instance buffer, its contents or its active length may have changed. */
    protected resetEye(): void;
    protected prepareEye(state: SceneState): void;
    private writeEye;
    /** The pixels a picture at scale 1 is drawn of, at most: fewer moving, where an interpreter draws it in bands. */
    protected mostPixels(moving: boolean): number;
    /**
     * A frame's decisions, before anything of it is encoded: its sizes and targets, its camera and
     * jitter, the uniforms its passes read (written), its formulas' rounds and its LOD.
     */
    protected planFrame(state: SceneState, isMoving: boolean, stepMovingScale: number): Frame;
}
