import { type PendingBundle, type SceneBundle, type SceneDelta, type SceneManifest } from '../bundle';
import type { CameraState } from './camera';
import { PlayerParts } from './parts';
export interface LoadBundleOptions {
    /** Preserve the current camera pose, center, and radius (ideal for progressive preview -> exact swaps). */
    preserveCamera?: boolean;
    /** Where the camera starts, instead of at a fit of the whole model, when there is none to preserve: a lost device's view. */
    camera?: CameraState;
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
    /** The scene's moment words as it was loaded: the GPU's are those of the moment shown. */
    private firstMoments;
    protected hasLoadedOnce: boolean;
    protected rootGpuError: string | null;
    private bgCompile;
    /** Begins the library's other shaders, for scenes to come: once the first scene has all its own, whose first picture they held up. */
    protected warmLibrary: (() => void) | null;
    /**
     * The scene's background passes made and put to use (a moving picture's own, the compiled
     * formulas'). They wait for the scene's first picture (`afterFirstPicture`); a caller that asks
     * for them may draw none, so asking begins them.
     */
    get compileReady(): Promise<void>;
    abstract handleUncapturedGpuError(msg: string): void;
    /** The late passes this quality's picture uses, in use (begun by the asking); refused where one could not be made. */
    protected latesUsed(): Promise<void>;
    /**
     * Show a bundle; one still inflating (`readBundleAsync`) has its passes compiled from its
     * manifest meanwhile (`prewarm`), its payload awaited where its buffers are written.
     */
    loadBundle(source: SceneBundle | PendingBundle, options?: LoadBundleOptions): Promise<void>;
    /**
     * A scene's packed geometry [prg | tree | surf], at `geo_offset` of its payload, begun on its way to the GPU: Bank 0's words
     * (geometry.ts), all there once `low` says so. Before there is a scene to draw or move. Null once another load is begun.
     */
    private sendGeometry;
    /**
     * The compiled formulas' normals made and put to use, each read while the picture is at rest: most of a model's
     * shaders' text, and nothing is drawn while a browser reads one.
     */
    private makeNormals;
    /** `PipelineCache.readGap`, by the GPU's own time: a picture's from its submit holds what the reading kept it waiting. (No load's: it would keep that one's shaders' text.) */
    private readonly readGap;
    /** A scene's moving scale till a picture of it has told what it costs. */
    private firstMovingScale;
    private planShaders;
    private latesOf;
    /**
     * The passes a manifest's scene likely takes (`shaderPlan`), and (`begin`) a start on compiling the first picture's, before its
     * payload is read: its ops in 64 registers where they are in Bank 0, its clear instances the manifest's.
     */
    private prewarm;
    /** The revision of the scene shown (`LoadBundleOptions.revision`, or a delta's), if known. */
    get bundleRevision(): number | null;
    /**
     * The scene shown as a bundle that loads it again (after a capture of another, or for other passes), with its revision:
     * its geometry read back from the GPU, which alone holds it.
     */
    readLoadedBundle(): Promise<{
        bundle: SceneBundle;
        revision: number | null;
    } | null>;
    /** What the scene shown says of its parts. */
    getManifest(): SceneManifest | null;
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
