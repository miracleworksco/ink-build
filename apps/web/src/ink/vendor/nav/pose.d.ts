export type V3 = [number, number, number];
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
export declare function zoomFactorPose(p: Pose, pivot: V3, k: number, radius: number): Pose;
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
