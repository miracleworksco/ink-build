/**
 * How the picture spends the GPU, cheapest first: `performance` (studio light, no cast shadows,
 * one glass layer), `standard` (cast shadows, every glass layer), `studio` (full-resolution moving
 * shadows and AO). `auto` steps among the three by measured moving frame time. Each draws the same
 * optical effects moving and at rest (stopping only sharpens).
 */
export type ResolvedQualityTier = 'performance' | 'standard' | 'studio';
export type QualityTier = 'auto' | ResolvedQualityTier;
/** The names qualities had before the three (`normalizeQualityTier`), each taken as its new one. */
export type LegacyQualityTier = 'low' | 'light' | 'medium' | 'high' | 'balanced' | 'ultra';
/** A quality's name (or an old one's), else null. */
export declare function parseQualityTier(v: string): QualityTier | null;
/** A stored or asked-for quality as one of today's: an old name as its new, anything else `auto`. */
export declare function normalizeQualityTier(tier: string | null | undefined): QualityTier;
/**
 * What a quality draws, moving and at rest alike (each effect is on in both or in neither, so a
 * picture that stops only sharpens: progressive AA and native tiles), and how a moving one sizes.
 */
export interface QualitySpec {
    /** Least and most eye formula rounds a moving picture runs; between, what the scene last used. */
    rounds: [number, number];
    /** The same of the lamp's (its parts drawn from their formula shadowed while moving, too). */
    lampRounds: [number, number];
    /** movingScale's floor, and below it `emergencyFloor` while the smoothed frame takes over `emergencyMs`. */
    floor: number;
    emergencyFloor: number;
    emergencyMs: number;
    /** The frame time movingScale is fitted to, and the time past which it shrinks. */
    fitMs: number;
    slowMs: number;
    /** The most pixels of the display's TSR target (`display-out`, its history): what motion resolves to. */
    displayPixels: number;
    /** RCAS sharpening (blit.wgsl) of a picture scaled up 1.5x or more. */
    rcas: number;
    /** The lamp's cast shadows (the lamp pass), else the studio's light unshadowed (the floor keeps its contact shadow). */
    shadows: boolean;
    /** Full-resolution per-pixel cast shadows while moving (`studio`), else 2x2 quad shadows. */
    fullResShadows: boolean;
    /** Each clear body's front face alone, the nearest two (lit/sheets.wgsl `one_layer`). */
    oneLayerGlass: boolean;
    /** Ray-traced ambient occlusion (`setAo` overrides it). */
    ao: boolean;
}
export declare const QUALITY: Readonly<Record<ResolvedQualityTier, Readonly<QualitySpec>>>;
/** Where `auto` starts: 60 frames a second on an everyday GPU at once, stepping up where there is room; no AO to compile. */
export declare const AUTO_START: ResolvedQualityTier;
/**
 * `auto` below `performance`, on a GPU too weak for it (`AutoQuality.judge`): after AUTO_DOWN_FRAMES
 * moving frames at `performance`'s floor still over `ms`, the moving scale may go as low as
 * `floor` (a quarter of the pixels at its emergency floor's); once the scale climbs back to
 * SURVIVAL_EXIT_SCALE, it is `performance` again. (Fewer pixels of motion besides would not hold:
 * the passes are drawn at least that many, and a cap on them would make leaving it a jump in cost.)
 */
export declare const AUTO_SURVIVAL: {
    readonly ms: 22;
    readonly floor: 0.2;
};
/** `auto`'s count of moving frames asking for each move (`AUTO_UP`, `AUTO_DOWN`, AUTO_SURVIVAL). */
export declare class AutoQuality {
    up: number;
    down: number;
    hold: number;
    /** (At `performance`: moving frames in a row at its floor and still slow; and whether it is drawn below it.) */
    survive: number;
    survival: boolean;
    /** A new quality drawn: its moves counted afresh (a move down's hold kept). */
    restart(): void;
    /** One moving frame's say, at `tier`, by the scale `s` and smoothed time `ms` it left: the quality to move to, if any. */
    judge(tier: ResolvedQualityTier, s: number, ms: number): ResolvedQualityTier | null;
}
/** A moving scale and the smoothed frame time it is fitted by (`fitMovingScale`). */
export interface MovingFit {
    scale: number;
    smoothMs: number;
    /** The last moving frame was a spike. */
    spikeHeld: boolean;
}
/**
 * A moving frame took `frameMs` at `renderedScale`, drawn at `q`: the fit after it (`at` before).
 * `isGpuTime`: `frameMs` is hardware `timestamp-query` time (pure GPU compute ms, without Dawn or
 * driver IPC latency); `survival`: drawn below `performance` (AUTO_SURVIVAL). `judged`: the
 * frame was not an isolated spike, and so has its say in the quality.
 */
export declare function fitMovingScale(q: QualitySpec, at: MovingFit, frameMs: number, renderedScale: number, isGpuTime: boolean, survival: boolean): MovingFit & {
    judged: boolean;
};
/**
 * RCAS strength for a picture drawn `srcW` x `srcH` and shown on a `cw` x `ch` canvas: none where it
 * is not scaled up (a native tile, a resting picture as large as the canvas), `q`'s from 1.5x up.
 */
export declare function rcasOf(q: QualitySpec, cw: number, ch: number, srcW: number, srcH: number): number;
