export type V3 = [number, number, number];
/** The nearest a zoom brings the eye to the point it zooms on, mm (nav.rs `NEAR`). */
export declare const NEAR = 2;
/** The furthest a zoom takes the eye from the scene's middle, in its radii (a fit beside wide insets needs most of it). */
export declare const FAR_RADII = 16;
export interface Pose {
    eye: V3;
    yaw: number;
    pitch: number;
}
export declare function poseAxes(p: Pose): [V3, V3, V3];
export interface FitInsets {
    /** Normalized top inset in [0..0.45] reserved for host HUD chrome. */
    readonly top?: number;
    /** Normalized bottom inset in [0..0.45] reserved for host HUD chrome. */
    readonly bottom?: number;
    /** Normalized left inset in [0..0.45] reserved for host HUD chrome. */
    readonly left?: number;
    /** Normalized right inset in [0..0.45] reserved for host HUD chrome. */
    readonly right?: number;
}
export declare function fitPose(lo: V3, hi: V3, aspect: number, yaw?: number, pitch?: number, insets?: FitInsets): {
    pose: Pose;
    center: V3;
    radius: number;
};
export declare function turnedPose(p: Pose, pivot: V3, dyaw: number, dpitch: number): Pose;
export declare function orbitPose(p: Pose, pivot: V3, dx: number, dy: number): Pose;
export declare function panPose(p: Pose, depth: number, h: number, dx: number, dy: number): Pose;
/**
 * The eye and its target both scaled by `k` about `point`, which keeps its place in the picture,
 * in perspective and in parallel, as the target does its own.
 */
export declare function zoomAbout(p: Pose, center: V3, point: V3, k: number, middle: V3, far: number): {
    pose: Pose;
    center: V3;
};
/** How far ahead of the eye `point` is, along the view. */
export declare function depthOf(p: Pose, point: V3): number;
/** The point `depth` ahead of the eye shown at `u`, `v` of the picture (0..1 from its top left). */
export declare function pointAtDepth(p: Pose, u: number, v: number, aspect: number, depth: number, orthoDistance?: number): V3;
export interface Framing extends Pose {
    center: V3;
    radius: number;
}
export declare function towardPose(from: Framing, to: Framing, s: number): Framing;
export declare function viewPoseAt(p: Pose, pivot: V3, yaw: number, pitch: number): Pose;
export declare function pixelRay(p: Pose, x: number, y: number, w: number, h: number, aspect?: number): V3;
/** Reconstruct the point at a G-buffer depth, including the sample jitter in x/y. */
export declare function pixelHit(p: Pose, x: number, y: number, w: number, h: number, aspect: number, t: number, orthoDistance: number): V3;
export declare function getLensScale(): number;
