import type { V3 } from './nav';
export declare function movingJitter(frame: number): [number, number];
/** A resting picture's sub-pixel jitter, sample by sample (matches viewer/draw.rs). */
export declare function restJitter(sample: number): [number, number];
/**
 * Subtle, grain-free studio area-light penumbra jitter across resting samples. Sample 1 uses the
 * exact key-light direction so frame 1 at rest matches moving frames with zero pop, then samples
 * 2..N softly feather shadow edges without speckle.
 */
export declare function softLightDir(base: V3, sample: number, coneRad?: number): V3;
