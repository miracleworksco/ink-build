import type { InterpConfig } from './bundle';
export declare function cut(text: string, on: string[]): string;
/**
 * `code` with only the module-scope declarations its entry points (`@compute`, `@vertex`,
 * `@fragment`) reach, each as written: a pass that shares `shader.wgsl`'s bindings and structs
 * but not its walk (the formulas' plan, the shade) leaves the walk's 1,300 lines out. A name
 * read anywhere in a kept declaration keeps that declaration, so what is cut is never read. (A struct's
 * members' names are not reads: `struct Meta { sky: u32 }` and `meta.sky` keep no `fn sky`.)
 * With `entry`, that entry point alone.
 */
export declare function liveWgsl(code: string, entry?: string): string;
export interface ShaderSpec {
    geoHi?: boolean;
    bounded?: boolean;
    needNormal?: boolean;
    /** The eye's passes: a box's hit's normal put off to the walk's end (shader.wgsl `finish_normal`; frame.rs `Switches::defer_normal`). */
    deferNormal?: boolean;
    eyeRay?: boolean;
    seamWalls?: boolean;
    canCap?: boolean;
    opsReg64?: boolean;
    /** A moving picture's rays in singles alone (shader.wgsl `FAST_F32`): never a resting picture's. */
    fastF32?: boolean;
    sheetsFaces?: number;
    /** The faces the clear walls keep (sheets.wgsl `SHEETS_KEEP`): 16, moving and at rest alike. */
    sheetsKeep?: number;
    /** A pass that may be given a proxy's size (common.wgsl `USE_LOD`; frame.rs `Switches::no_lod`). */
    useLod?: boolean;
    /** Some clear body's look may be dull (sheets.wgsl `CLEAR_DULL`). */
    clearDull?: boolean;
    /** Threads per workgroup for `begin_group`/`end_group` (`GROUP_SIZE`, 64 by default). */
    groupSize?: number;
    /** Room for a walk's way back up its tree of bodies (common.wgsl `Leaves`): the deepest tree it walks, less one. */
    treeStack?: number;
    /** Room for a walk's way back up a body's tree of blocks (shader.wgsl `BRICK_DEPTH`): the deepest body it walks (at most 8). */
    brickDepth?: number;
}
/** Between the eye's pass and the clear walls': the tiles to draw (lit/plan_sheets.wgsl; frame.rs `PLAN_SHEETS`). */
export declare const PLAN_SHEETS_WGSL: string;
/**
 * `code` with its walk's stack in the group's memory (common.wgsl `STACK_SHARED`), unless the formulas'
 * registers take that memory (interp.wgsl `fw`, 16 KiB of WebGPU's least 16 KiB): then each thread's own.
 */
export declare function placeStack(code: string): string;
/** With `mine`, the interpreter marches those formulas alone (interp.rs `wgsl_mine`), beside compiled groups. */
export declare function buildInterpWgsl(cfg: InterpConfig, mine?: number[]): string;
/**
 * The interpreter's text for `shade_paint` (interp.rs `Text::shade_paint`): its groups of 32
 * (shade.wgsl), the wide file only where a paint needs it, the paints' registers and spill slots,
 * their grids only where one reads one. (A bundle from before these were written: every register,
 * the formulas' slots, grids.)
 */
export declare function buildShadePaintInterpWgsl(cfg: InterpConfig, sharedPaint?: boolean): string;
/** With `entry`, that entry point alone and what it reaches (`liveWgsl`): its bindings are `bindingsOf` the text. */
export declare function buildLitChanging(fused: boolean, own: string, changing: string | null, extraMarks?: string[], spec?: ShaderSpec, entry?: string): string;
/**
 * The clear walls' pass (frame.rs `lit_sheets`): a resting picture's or a moving one's (`//M:`, in
 * singles; as many faces as at rest, so stopping shows no layer moving did not). `marches`: some clear or ghosted body is drawn from formulas
 * `changing` marches (`//X:`); else `changing` is at most a clear part's paint.
 */
export declare function buildLitSheets(fused: boolean, changing: string | null, moving: boolean, marches: boolean, spec?: ShaderSpec, leavePaint?: boolean, entry?: string): string;
/**
 * Shade pass only calls `changing_paint` (never `crossSampling`), keeping register pressure low.
 * `grain`: some look has a grain (looks.rs `Finish`), so the `//B:` lines are in (they read `insts`, binding 2).
 * `leavePaint`: a shade without paint (`paint` null) that leaves each painted pixel to `shade_paint`
 * (shade.wgsl `//Y:`), whose code is this with the paint: `shade_paint` alone.
 */
export declare function buildLitShade(fused: boolean, paint: string | null, withAo: boolean, spec?: ShaderSpec, grain?: boolean, leavePaint?: boolean): string;
/** Floor shadows use fitted surfaces and the boxes enclosing formula surfaces (frame.rs `ground_text`). */
export declare function buildLitGround(fused: boolean, spec?: ShaderSpec): string;
/** The bindings a pass's code declares (after `liveWgsl`: those its entry point reaches, which a bind group must give). */
export declare function bindingsOf(code: string): number[];
/**
 * `own` (the eye's or the lamp's), its boxes left to the formulas' passes; with none, those passes' plan
 * (`fplan_*`, `fleave_*`). With `entry`, that entry point alone (`liveWgsl`). `extraMarks`: `own`'s lines
 * of a moving picture's pass parked too (the lamp's quads: `['//M:', '//QM:']`; frame.rs never builds them).
 */
export declare function buildLitParked(fused: boolean, own: string, spec?: ShaderSpec, entry?: string, extraMarks?: string[]): string;
/**
 * A formula march's text (frame.rs `lit_formula_march_group`); `group`: its shader's group in a march
 * binned by group (its boxes alone, lit/formula_march.wgsl `F_GROUP`), else every box offered.
 */
export declare function buildLitFormulaMarch(fused: boolean, changing: string, stage?: number, spec?: ShaderSpec, group?: number | null): string;
/** The most groups' shaders a march bins its boxes among (frame.rs `F_MAX_GROUPS`). */
export declare const F_MAX_GROUPS = 32;
/**
 * The formulas a march shader's text marks its own (shapes.rs `Moving::text`, interp.rs `wgsl_mine`:
 * its `changing_mine`): null where it marks every one.
 */
export declare function formulaMineIds(code: string): number[] | null;
/**
 * The group whose shader marches each formula a march's shaders mark theirs (shapes.rs
 * `formula_group_wgsl`): null where binning cannot tell the groups apart (one shader, more than
 * F_MAX_GROUPS, a formula two mark or one marks every formula, too many for one switch).
 */
export declare function formulaGroupWgsl(mines: (number[] | null)[]): string | null;
/** The most groups' shaders a walk bins its boxes among as it parks them (lit/formula_walk.wgsl `f_direct_bin`); past it, `fbin_*`. */
export declare const F_DIRECT_GROUPS = 8;
/**
 * What a walk bins its boxes by as it parks them (lit/formula_walk.wgsl `f_group_lut`): a byte a formula, its
 * group (0xff: none), four a word, and how many formulas they tell. Null where binning cannot tell the groups
 * apart (`formulaGroupWgsl`), they are more than F_DIRECT_GROUPS, or they mark no formula.
 */
export declare function formulaGroupLut(mines: (number[] | null)[]): {
    groups: number;
    count: number;
    words: Uint32Array<ArrayBuffer>;
} | null;
/**
 * A frame's clears as dispatches (the player's one compute pass a frame: a `clearBuffer` would end it):
 * `left`'s counters (frame.rs `LEFT_BYTES`) and the formulas' (`fctl` and the groups', frame.rs
 * `FORMULA_CTL_BYTES`) with `clear_frame`, `left`'s alone with `clear_left`, the formulas' alone with
 * `clear_fatom`, and the painted pixels' count (common.wgsl `PAINTED`) with `clear_painted`.
 */
export declare const CLEAR_WGSL = "@group(0) @binding(42) var<storage, read_write> left: array<atomic<u32>>;\n@group(0) @binding(52) var<storage, read_write> fatom: array<atomic<u32>>;\nconst LEFT_WORDS: u32 = 80u;\nconst CTL_WORDS: u32 = 112u;\nfn clear_left_words(lane: u32) {\n  for (var i = lane; i < LEFT_WORDS; i += 64u) {\n    atomicStore(&left[i], 0u);\n  }\n}\nfn clear_fatom_words(lane: u32) {\n  for (var i = lane; i < CTL_WORDS; i += 64u) {\n    atomicStore(&fatom[i], 0u);\n  }\n}\n@compute @workgroup_size(64)\nfn clear_frame(@builtin(local_invocation_index) lane: u32) {\n  clear_left_words(lane);\n  clear_fatom_words(lane);\n}\n@compute @workgroup_size(64)\nfn clear_left(@builtin(local_invocation_index) lane: u32) {\n  clear_left_words(lane);\n}\n@compute @workgroup_size(64)\nfn clear_fatom(@builtin(local_invocation_index) lane: u32) {\n  clear_fatom_words(lane);\n}\n@compute @workgroup_size(1)\nfn clear_painted() {\n  atomicStore(&left[15u], 0u);\n}\n";
/** The binning of a march's boxes by group (frame.rs `lit_formula_bin_with`): `entry` alone, `groups` `formulaGroupWgsl`'s. */
export declare function buildLitFormulaBin(fused: boolean, groups: string, entry: 'fbin_count' | 'fbin_scatter', spec?: ShaderSpec): string;
/**
 * The eye's pass as drawn (frame.rs `eye_text`): with the moving picture's body guesses
 * (`//P:`, binding 32), written first by `REPROJ_SEED_WGSL` (lit/pre.rs). `RAW_PASSES.eye`,
 * without them, is the formula pass's `eye_again`. Marked pure so a bundle that uses no shader
 * (the desktop app's SpaceMouse device check) drops them.
 */
export declare const EYE_WITH_SEEDS: string;
export declare const LAMP_WITH_SEEDS: string;
export declare const REPROJ_SEED_WGSL: string;
export declare const RAW_PASSES: {
    eye: string;
    sheets: string;
    lamp: string;
    ao: string;
    shade: string;
};
