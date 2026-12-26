import type { BeltMeta } from '../bundle';
/** How the parts at a strand's two ends were moved by hand (3x4 each), none where one was not. */
export type Taken = readonly [ArrayLike<number> | null, ArrayLike<number> | null];
export declare class Strand {
    readonly at: number;
    readonly rods: number;
    private readonly meta;
    private readonly given;
    /** Its centre line now, a place more than it has rods. */
    private readonly line;
    private readonly chords;
    /** `at`: its rods are the drawn instances from there on. `given`: its centre line at each of its moments. */
    constructor(at: number, rods: number, meta: NonNullable<BeltMeta['strand']>, given: Float32Array);
    /** The centre line at moment `t`, between the two it is given at. */
    private settle;
    /** Taken along by what was done by hand to the parts its ends are on (3x4, none: nothing): each place with both, by how
     * near either end it is. So it keeps its shape where both were moved as one. */
    private carry;
    /** Each rod at moment `t` into `out` (12 words an instance), and by how much it turns from end to end into `turns`. */
    place(t: number, out: Float32Array, turns: Float32Array, by?: Taken): void;
    /** The parts its two ends are on, by path. */
    get on(): readonly [string, string] | null;
    /** Whether it moves along the timeline. */
    get moves(): boolean;
}
