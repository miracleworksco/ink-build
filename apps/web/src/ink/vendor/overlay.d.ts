export type Colormap = 'viridis' | 'inferno' | 'coolwarm' | 'turbo';
export type WitnessSeverity = 'error' | 'warning' | 'info';
export interface ScalarVolume {
    origin_mm: [number, number, number];
    step_mm: [number, number, number];
    dims: [number, number, number];
    values: Float32Array | number[];
}
export interface ScalarFieldOverlay {
    units: string;
    min: number;
    max: number;
    center?: number | null;
    colormap: Colormap;
    opacity?: number;
    volume?: ScalarVolume | null;
    part_values?: Record<string, number>;
    part_filter?: string[];
    fluid?: boolean;
}
export interface VectorOverlay {
    origin_mm: [number, number, number];
    vector_mm: [number, number, number];
    color: [number, number, number];
}
export interface PolylineOverlay {
    points_mm: [number, number, number][];
    values?: number[];
    colormap?: Colormap;
    min?: number;
    max?: number;
    color?: [number, number, number];
    radius_mm?: number;
    directed?: boolean;
    animated?: boolean;
}
export type WitnessGeometry = {
    kind: 'point';
    at_mm: [number, number, number];
} | {
    kind: 'segment';
    a_mm: [number, number, number];
    b_mm: [number, number, number];
};
export interface FocusTarget {
    target_mm: [number, number, number];
    radius_mm: number;
    direction?: [number, number, number] | null;
}
export interface WitnessOverlay {
    id: string;
    label: string;
    detail?: string;
    severity: WitnessSeverity;
    geometry: WitnessGeometry;
    radius_mm: number;
    parts?: string[];
    camera_focus?: FocusTarget | null;
}
export interface SimOverlay {
    id: string;
    title: string;
    visible?: boolean;
    scalar?: ScalarFieldOverlay | null;
    vectors?: VectorOverlay[];
    polylines?: PolylineOverlay[];
    witnesses?: WitnessOverlay[];
}
export declare function colormapId(c: Colormap): number;
export declare function severityId(s: WitnessSeverity): number;
export declare function severitySrgb(s: WitnessSeverity): [number, number, number];
export declare function effectiveCenter(s: ScalarFieldOverlay): number;
export declare function normalizeScalar(v: number, min: number, max: number, colormap: Colormap, center: number): number;
export declare function colormapSrgb(colormap: Colormap, t: number): [number, number, number];
export declare function formatTick(value: number, decimals: number): string;
export declare function niceTicks(min: number, max: number, colormap: Colormap, center: number, targetCount?: number): {
    t: number;
    label: string;
}[];
/**
 * A cut plane written as the native viewer's `--slice` takes it, `OX,OY,OZ:NX,NY,NZ` (mm, the normal
 * toward the half kept); null where the text is not six finite numbers or the normal is zero.
 */
export declare function parseSlice(text: string | null): {
    origin: [number, number, number];
    normal: [number, number, number];
} | null;
/** Decode a portable `.inkv` binary container (or JSON fallback) into a `SimOverlay`. */
export declare function parseInkvAsync(buf: ArrayBuffer): Promise<SimOverlay>;
/** Generate a CSS linear-gradient string (top = max, bottom = min) for the minimal colorbar. */
export declare function colormapCssGradient(colormap: Colormap): string;
