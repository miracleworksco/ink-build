import type { InstanceMeta, SceneManifest } from '../bundle';
import { Strand, type Taken } from './strands';
/** Every instance of a scene: those its manifest lists, a belt once, then the pieces drawn in place of each. */
export declare function withPieces(m: SceneManifest): InstanceMeta[];
/** The pieces of a scene's belts, placed. */
export declare class Belts {
    /** `withPieces`. */
    readonly instances: InstanceMeta[];
    private readonly listed;
    /** The listed instance each piece is part of. */
    private readonly of;
    private readonly pieces;
    private readonly belts;
    readonly strands: Strand[];
    /** By how much each piece of a strand turns from end to end (shader.wgsl `bent`); none where there is no strand. */
    readonly turns: Float32Array | null;
    /** The paths' frames now, 12 words each; and each as given, and the rigid group it rides (-1: none). */
    private readonly frames;
    private readonly given;
    /** `lines`: each belt's centre lines, of one that is a strand. */
    constructor(m: SceneManifest, lines?: ReadonlyArray<Float32Array | null>);
    private belt;
    /** The instance listed for drawn instance `i`: its own, or its belt's. */
    partOf(i: number): number;
    /** What listed instance `i` is drawn as: its pieces, or itself. */
    drawnAs(i: number): readonly number[];
    /** Whether instance `i` is only listed, for the pieces drawn in its place. */
    isStandIn(i: number): boolean;
    /** The pieces that ride a path, or move as a strand does. */
    riders(): Generator<number>;
    /** The strands at moment `t`, into `out`; whether there are any. `by`: what was done by hand to the parts one is on. */
    hang(t: number, out: Float32Array, by?: (s: Strand) => Taken | undefined): boolean;
    /** Each rider's placement into `out` (12 words an instance), the rigid groups' leaders at `leads` (12 words each). */
    place(leads: Float32Array, out: Float32Array): void;
    private placeBelt;
}
