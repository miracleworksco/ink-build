import { type PendingBundle, type SceneBundle, type SceneDelta } from '../bundle';
import { PlayerParts } from './parts';
export interface LoadBundleOptions {
    /** Preserve the current camera pose, center, and radius (ideal for progressive preview -> exact swaps). */
    preserveCamera?: boolean;
    /** The bundle's revision (ink-engine `x-ink-bundle-revision`): a delta from it may follow (`applyDelta`). */
    revision?: number;
}
/** Bundles and deltas loaded into the player. */
export declare abstract class PlayerScene extends PlayerParts {
    /** `geoBuf`'s size: room past the scene's words for a delta's (`applyDelta`). */
    private geoCapBytes;
    private opsReg64;
    /** What the passes were made for that a delta may change (`passFlagsOf`): another, and a delta is refused. */
    private passFlags;
    private revision;
    private hasLoadedOnce;
    protected rootGpuError: string | null;
    private bgCompile;
    /**
     * The scene's background passes made and put to use (a moving picture's own, the compiled
     * formulas'). They wait for the scene's first picture (`afterFirstPicture`); a caller that asks
     * for them may draw none, so asking begins them.
     */
    get compileReady(): Promise<void>;
    /**
     * Show a bundle; one still inflating (`readBundleAsync`) has its passes compiled from its
     * manifest meanwhile (`prewarm`), its payload awaited where its buffers are written.
     */
    loadBundle(source: SceneBundle | PendingBundle, options?: LoadBundleOptions): Promise<void>;
    private planShaders;
    /**
     * Begin compiling the passes a manifest's scene likely takes (`shaderPlan`) before its payload
     * is read: its ops in 64 registers where they are in Bank 0, its clear instances the manifest's.
     */
    private prewarm;
    /** The revision of the scene shown (`LoadBundleOptions.revision`, or a delta's), if known. */
    get bundleRevision(): number | null;
    /** Snapshot of the currently loaded bundle and revision (for temporary target-isolated captures). */
    getLoadedBundle(): {
        bundle: SceneBundle;
        revision: number | null;
    } | null;
    getInstanceCount(): number;
    getInstancePaths(): string[];
    /**
     * Apply a delta (`parseDelta`) from the scene shown, keeping every pipeline, the camera, the
     * selection and the overrides: its words written after the geometry's, its instances, looks and
     * motion in place of theirs. False, the scene as it was, where the delta is not from the
     * revision shown, or needs other passes or more room than Bank 0 has: then load the bundle.
     */
    applyDelta(delta: SceneDelta): Promise<boolean>;
}
