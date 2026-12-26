import { type PartOverride, type SceneState, type OverrideDiff } from '../nav';
import { type SlicePlane } from '../renderer';
import type { ScalarFieldOverlay, SimOverlay } from '../overlay';
import { type OverlayArrow } from '../arrows';
import { type ShaderPlan } from '../shader_plan';
import type { ViewPresetName } from '../spacemouse';
import { PlayerCamera } from './camera';
export type PartOverrideMap = Record<string, PartOverride> | Map<number | string, PartOverride>;
export type OverrideEntry = {
    exactPath?: string;
    query?: string;
    index?: number;
    override: PartOverride;
};
type Occurrence = {
    path: string;
    ordinal: number;
};
/** Keep the same occurrence of a repeated path across edits, in selection order. */
export declare function occurrences(state: SceneState, indices: readonly number[]): Occurrence[];
/** What the user asks of the parts shown. */
export declare abstract class PlayerParts extends PlayerCamera {
    protected savedSelection: Occurrence[];
    protected pendingSelectedQuery: string | null;
    protected pendingSelectedIndices: number[] | null;
    protected lastOverrideEntries: OverrideEntry[] | null;
    protected sheetsOverrideJobs: ShaderPlan['sheetsOverrideJobs'] | null;
    protected sheetsOverrideLoading: boolean;
    protected onScalarOverlayChange?: (active: {
        title: string;
        scalar: ScalarFieldOverlay;
    } | null) => void;
    getSlicePlane(): SlicePlane | null;
    getPartOverridesSnapshot(): OverrideEntry[] | null;
    restorePartOverridesSnapshot(entries: OverrideEntry[] | null): void;
    /** Missing occurrences drop out, even if another instance has the same path. */
    protected resolveOccurrences(selected: readonly Occurrence[]): number[];
    /** `indices` (each a valid instance, once) added to the selection's set and bits. */
    private addSelected;
    /** A selection buffer sized for the new scene. */
    protected initSelection(indices: readonly number[]): void;
    matchParts(query: string): number[];
    getSelectedInstances(): number[];
    selectInstances(indices: readonly number[]): void;
    selectInstance(index: number | null): void;
    selectPart(query: string | null): number[];
    protected restoreOverrides(entries: OverrideEntry[]): OverrideDiff;
    private applyOverrideMapToState;
    /** The overridden looks' passes made: the resting one, then a moving picture's own, which draws with the resting one till it is. */
    protected ensureSheetsOverride(): void;
    setPartOverrides(overrides: PartOverrideMap): void;
    /** The wires drawn between parts moved by hand apart from each other, by path: carried along with them, a guess. */
    carriedWires(): string[];
    clearPartOverrides(): void;
    /**
     * After the state's overrides changed: where only placements (`transform`/`offset`) did and the
     * tables are on the GPU, the parts are re-placed now (so `focusInstances` and the like see them)
     * and their leaves refit next frame, the history carried by their rigid motion; else the tables
     * are rebuilt and the history dropped.
     */
    private overridesChanged;
    /** Solids cut through show their material on the plane; the floor is not cut. Kept through reloads. */
    setSlicePlane(plane: SlicePlane | null): void;
    setArrows(arrows: readonly OverlayArrow[]): void;
    clearArrows(): void;
    /** The arrows drawn: the caller's and the sim overlays' vectors (their pipelines made with the first). */
    private combineArrows;
    private syncCombinedArrows;
    setOnScalarOverlayChange(cb: (active: {
        title: string;
        scalar: ScalarFieldOverlay;
    } | null) => void): void;
    setSimOverlays(overlays: readonly SimOverlay[]): void;
    clearSimOverlays(): void;
    getSimOverlays(): readonly SimOverlay[];
    focusWitness(overlayId: string, witnessId: string, animate?: boolean): boolean;
    focusPart(query: string, animate?: boolean, view?: ViewPresetName): boolean;
}
export {};
