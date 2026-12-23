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
    lampAgain: Pass;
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
    /** Same group indices and bins, with a sampled march for the interpreter's group. */
    moving?: {
        marches: Pass[];
        normals: Pass[];
    };
}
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
    /** The clear walls where an override changes a part's look (`sheetsOverrideJob`, made when first asked for). */
    sheetsOverride: Pass | null;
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
 * eye's passes take LOD proxies whatever the scene.
 */
export declare function shaderPlan(m: SceneManifest, { useGeoHi, opsReg64, hasClear }: PlanFlags, fused: boolean, lodSet: boolean, sharedPaint?: boolean): {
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
    nGroups: number;
    formulaBase: number;
    paintAt: number | null;
    sheetsPaintAt: number | null;
    sheetsOverrideJob: PassJob | null;
    eyeLod: boolean;
    parked: boolean;
    settleText: string | null;
    deferCompiled: boolean;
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
/** The formulas' passes made of a plan's first jobs (`compiled`, in `plan.jobs`' order), or none. */
export declare function formulaPassesOf(plan: ShaderPlan, compiled: Pass[]): FormulaPasses | null;
/**
 * Where a scene first draws its formulas with the interpreter (`deferCompiled`): the compiled groups'
 * passes, made in the background (`WebGpuPlayer.loadBundle`) to take its place (`upgradeFormula`).
 */
export declare function upgradeJobs(plan: ShaderPlan, fused: boolean): PassJob[] | null;
/** `f` drawing with the compiled groups' passes (`made`, in `upgradeJobs`' order). */
export declare function upgradeFormula(f: FormulaPasses, plan: ShaderPlan, made: Pass[]): void;
/**
 * What a scene's passes are made for that its manifest's changing fields can change
 * (`WebGpuPlayer.applyDelta`): `overrides`, whether its clear walls take overrides of formula parts.
 */
export declare function passFlagsOf(m: SceneManifest, hasClear: boolean, overrides: boolean): string;
