import type { SceneManifest } from './bundle';
/** A compiled pass and its bind group (null till bound: `Renderer.bindPass`). */
export interface Pass {
    label?: string;
    pipeline: GPUComputePipeline;
    bindings: number[];
    group: GPUBindGroup | null;
}
/** A pass to compile (`shaderPlan`). */
export interface PassJob {
    label: string;
    entry: string;
    code: string;
    bindings: number[];
}
/** What of a scene's payload its passes' code depends on (`shaderPlan`). */
export interface PlanFlags {
    useGeoHi: boolean;
    opsReg64: boolean;
    hasClear: boolean;
}
export type ShaderPlan = ReturnType<typeof shaderPlan>;
export declare function sameFlags(a: PlanFlags, b: PlanFlags): boolean;
export interface FormulaPasses {
    eyeAgain: Pass;
    /** Null till made (`lateJobs`), as `Passes.lamp` is. */
    lampAgain: Pass | null;
    planMarch: Pass;
    planWalk: Pass;
    leaveEye: Pass;
    leaveLamp: Pass;
    planBin: Pass;
    planGroups: Pass;
    /** Before a march of boxes the walk binned by group as it parked them (`directBin`): `fplan_direct`. */
    planDirect: Pass;
    marches: Pass[];
    /** Where several groups' shaders march, each its group's boxes alone: the passes binning them (`fbin_count`, `fbin_scatter`). */
    bin: [Pass, Pass] | null;
    /**
     * The walk bins its boxes by group as it parks them (2 to F_DIRECT_GROUPS groups' shaders, their formulas'
     * groups at the end of `fmem`: lit/formula_walk.wgsl `f_direct_bin`): no `fbin_*` passes, no `bin`.
     */
    directBin: boolean;
    settle: Pass;
    normals: Pass[];
    /** Each moment, before its first eye: which cells of the parts in windows hold any of them (lit/formula_live.wgsl), each pass asking of its own shapes, and the one between their layers; null till made. */
    live?: {
        ask: Pass[];
        next: Pass;
    } | null;
    /** Where the compiled groups took the interpreter's place: its march and normals of every formula, for a round that finds next to nothing (`formulaRounds`). */
    every?: [Pass, Pass];
    /** Same group indices and bins, with a sampled march for the interpreter's group. */
    moving?: {
        marches: Pass[];
        normals: Pass[];
    };
}
/** lit/veil_fill.wgsl's passes: the traced blocks' groups, every tile's, the traced pixels put by, and the rest filled in. */
export interface VeilFill<P = Pass> {
    planCoarse: P;
    planFill: P;
    gather: P;
    fill: P;
}
export declare const veilFillJobs: VeilFill<PassJob>;
/** A scene's passes (`WebGpuPlayer.loadBundle`): each null till made (a moving picture's after the first picture, AO's when it is on). */
export interface Passes {
    eye: Pass | null;
    /** A moving picture's eye: its rays in singles (`FAST_F32`), never a resting picture's or a pick's. */
    eyeFast: Pass | null;
    /** A moving picture's later walks of the eye among the formulas' rounds (`eye_again`, `FAST_F32`), as `eyeFast`. */
    eyeAgainFast: Pass | null;
    /** The lamp's later walks of a moving picture's parked quads, in singles as `lampFast` is. */
    lampAgainFast: Pass | null;
    /**
     * A frame's clears as dispatches in its one compute pass (shaders.ts `CLEAR_WGSL`): `left`'s and the formulas'
     * counters, `left`'s alone, the formulas' alone, the painted pixels' count.
     */
    clears: {
        frame: Pass;
        left: Pass;
        fatom: Pass;
        painted: Pass | null;
    } | null;
    /** The clear walls (`sheets_tiled`: a group a tile the eye's pass listed), a resting picture's and a moving one's. */
    sheets: Pass | null;
    sheetsPaint: Pass | null;
    sheetsFast: Pass | null;
    sheetsFastPaint: Pass | null;
    /** The clear walls where an override changes a part's look (`sheetsOverrideJobs`, made when first asked for), at rest and moving. */
    sheetsOverride: Pass | null;
    sheetsOverrideFast: Pass | null;
    /** The pixels those left where a box of a part drawn from its formula was met (`sheets_left`): a model with formulas alone. */
    sheetsOverrideLeft: Pass | null;
    sheetsOverrideLeftFast: Pass | null;
    /** Their groups' plan: their own, as `planPaint` is the scene's, which its load sets when it is done. */
    planOverrideLeft: Pass | null;
    /** A moving picture's ghosts traced a pixel a block, and the rest filled in from those (`veilFillJobs`): made after `sheetsOverrideFast`. */
    veilFill: VeilFill | null;
    /** Between the eye's pass and the clear walls': the tiles to draw (`plan_sheets`). */
    planSheets: Pass | null;
    lamp: Pass | null;
    lampFast: Pass | null;
    ao: Pass | null;
    aoFast: Pass | null;
    /** The floor's map's rays (ground.ts), made after the first picture. */
    ground: Pass | null;
    /** The shade without AO and with. */
    shade: [Pass, Pass | null] | null;
    /**
     * A scene with paint: its painted pixels, which the shade leaves (shade.wgsl `//Y:`), drawn with
     * their paint 32 a group (`shade_paint`, without AO and with), after `plan_paint` plans the groups.
     */
    shadePaint: [Pass, Pass | null] | null;
    planPaint: Pass | null;
    formula: FormulaPasses | null;
}
export declare function noPasses(): Passes;
/** Every pass made, each once (to bind them all again: `Renderer.rebindAll`). */
export declare function allPasses(p: Passes): Pass[];
export declare function baseShaders(fused: boolean): {
    single: {
        jobs: PassJob[];
        scene: (flag: boolean) => {
            eye: PassJob;
            lamp: (flag: boolean) => PassJob;
            eyeAgain: PassJob | null;
            lampAgain: PassJob | null;
            small: {
                eyeFast: PassJob;
                lampFast: PassJob;
                eyeAgainFast: PassJob | null;
                lampAgainFast: PassJob | null;
            };
            compact: {
                eyeFast: PassJob;
                lampFast: PassJob;
                eyeAgainFast: PassJob | null;
                lampAgainFast: PassJob | null;
            };
            full: {
                eyeFast: PassJob;
                lampFast: PassJob;
                eyeAgainFast: PassJob | null;
                lampAgainFast: PassJob | null;
            };
        };
        sheets: (flag: boolean) => (flag: boolean) => PassJob;
        thin: (flag: boolean) => (flag: boolean) => (flag: boolean) => PassJob;
        shade: (flag: boolean) => (flag: boolean) => PassJob;
        planSheets: PassJob;
        planPaint: PassJob;
        ground: PassJob;
        ao: PassJob;
        aoFast: (flag: boolean) => PassJob;
        march: PassJob;
        walk: PassJob;
        leaveEye: PassJob;
        leaveLamp: PassJob;
        bin: PassJob;
        groups: PassJob;
        direct: PassJob;
    };
    wide: {
        jobs: PassJob[];
        scene: (flag: boolean) => {
            eye: PassJob;
            lamp: (flag: boolean) => PassJob;
            eyeAgain: PassJob | null;
            lampAgain: PassJob | null;
            small: {
                eyeFast: PassJob;
                lampFast: PassJob;
                eyeAgainFast: PassJob | null;
                lampAgainFast: PassJob | null;
            };
            compact: {
                eyeFast: PassJob;
                lampFast: PassJob;
                eyeAgainFast: PassJob | null;
                lampAgainFast: PassJob | null;
            };
            full: {
                eyeFast: PassJob;
                lampFast: PassJob;
                eyeAgainFast: PassJob | null;
                lampAgainFast: PassJob | null;
            };
        };
        sheets: (flag: boolean) => (flag: boolean) => PassJob;
        thin: (flag: boolean) => (flag: boolean) => (flag: boolean) => PassJob;
        shade: (flag: boolean) => (flag: boolean) => PassJob;
        planSheets: PassJob;
        planPaint: PassJob;
        ground: PassJob;
        ao: PassJob;
        aoFast: (flag: boolean) => PassJob;
        march: PassJob;
        walk: PassJob;
        leaveEye: PassJob;
        leaveLamp: PassJob;
        bin: PassJob;
        groups: PassJob;
        direct: PassJob;
    };
    jobs: PassJob[];
};
/**
 * The passes a scene's manifest takes, compiled (`loadBundle`) or begun before its payload is
 * read (`prewarm`): with its geometry past Bank 0 (`useGeoHi`), its ops in 64 registers
 * (`buildOpsReg64`) and clear instances (`hasClear`). `lodSet`: `setLod` asked for a size, so the
 * eye's passes take LOD proxies whatever the scene. `made`: whether a pass is made already.
 */
export declare function shaderPlan(m: SceneManifest, { useGeoHi, opsReg64, hasClear }: PlanFlags, fused: boolean, lodSet: boolean, sharedPaint?: boolean, made?: (j: PassJob) => boolean): {
    jobs: PassJob[];
    moving: {
        eyeFast: PassJob;
        lampFast: PassJob;
        eyeAgainFast: PassJob | null;
        lampAgainFast: PassJob | null;
        sheetsFast: PassJob | null;
        sheetsFastPaint: PassJob | null;
    };
    aoJobs: {
        ao: PassJob;
        aoFast: PassJob;
        shade: PassJob;
        shadePaint: PassJob | null;
    };
    groundJob: PassJob;
    liveJobs: PassJob[] | null;
    nGroups: number;
    formulaBase: number;
    paintAt: number | null;
    sheetsPaintAt: number | null;
    planPaintAt: number | null;
    sheetsOverrideJobs: {
        rest: {
            tiles: PassJob;
            left: PassJob | null;
        };
        fast: {
            tiles: PassJob;
            left: PassJob | null;
        };
        planLeft: PassJob;
    };
    eyeLod: boolean;
    parked: boolean;
    settleText: string | null;
    deferCompiled: boolean;
    first: [string, string] | null;
    fastTexts: string[] | null;
    fastSettle: string | null;
    fastBins: string | null;
    directLut: {
        groups: number;
        count: number;
        words: Uint32Array<ArrayBuffer>;
    } | null;
    initialBins: string | null;
    initialDirect: boolean;
    hybridCode: string | null;
    movingHybrid: string | null;
    baseSpec: {
        geoHi: boolean;
        bounded: boolean;
        opsReg64: boolean;
    };
    withGeoHi: (bindings: number[]) => number[];
    sheetsSupportsFormulas: boolean;
    usingInterp: boolean;
};
/**
 * What a first picture is drawn with on nearly every machine, whatever its model, the most waited for first: made ahead,
 * a model waits for none of them. (Its formulas' own shaders take the interpreter's place as they are made. Not the
 * lamp's, `lateJobs`: a large scene turns at half the pictures a second with them till its moving ones are made.)
 */
export declare function firstShaders(fused: boolean, sharedPaint: boolean): PassJob[];
/**
 * Which of `plan.jobs` a first picture is right without, by their place among them: what finishes the clear walls that
 * hold paint or formulas (till then in one plain face: `ROUND_ALL_HERE`), and the lamp's where the quality casts no
 * shadows. Beside the others they held it back: a printer's own took an RTX 3080 9 s.
 */
export declare function lateJobs({ sheetsPaintAt, parked, settleText, formulaBase }: ShaderPlan, shadows: boolean): number[];
/** The formulas' passes made of a plan's first jobs (`compiled`, in `plan.jobs`' order; null: late), or none. */
export declare function formulaPassesOf(plan: ShaderPlan, compiled: (Pass | null)[]): FormulaPasses | null;
/** The marches of `bendingFirst`, each reading every box: the interpreter's scene has its boxes in no groups. */
export declare function firstJobs({ first, baseSpec, withGeoHi }: ShaderPlan, fused: boolean): PassJob[];
/**
 * Where a scene first draws its formulas with the interpreter (`deferCompiled`): the compiled groups'
 * passes, made in the background (`WebGpuPlayer.loadBundle`) to take its place (`upgradeFormula`). Not their
 * normals, two thirds of the text: the interpreter's do, to 3e-5 the same, till there is time for them (`normalJobs`).
 */
export declare function upgradeJobs(plan: ShaderPlan, fused: boolean): PassJob[] | null;
/** A moving picture's own passes, null where the scene has none of one. */
export declare function movingJobs({ moving: m }: ShaderPlan): (PassJob | null)[];
/** `f` drawing with the compiled groups' passes (`made`, in `upgradeJobs`' order). */
export declare function upgradeFormula(f: FormulaPasses, plan: ShaderPlan, made: Pass[]): void;
/**
 * The compiled groups' own normals, for `upgradeNormals`: 3 ms a frame of a machine's cables quicker than the
 * interpreter's. (Each made when asked for: a machine's are 7 million characters together.)
 */
export declare function normalJobs(plan: ShaderPlan, fused: boolean): Generator<PassJob, void, void>;
/** `f`'s normals from the compiled groups' passes (`made`, in `normalJobs`' order). */
export declare function upgradeNormals(f: FormulaPasses, plan: ShaderPlan, made: Pass[]): void;
/** Something drawn is marched by a formula: not a belt drawn as its pieces, whose own is in the bundle for older players. */
export declare function hasFormulasOf(m: SceneManifest): boolean;
/**
 * What a scene's passes are made for that its manifest's changing fields can change
 * (`WebGpuPlayer.applyDelta`): `overrides`, whether its clear walls take overrides of formula parts.
 */
export declare function passFlagsOf(m: SceneManifest, hasClear: boolean, overrides: boolean): string;
