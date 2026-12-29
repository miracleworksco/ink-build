import { gunzip, parseBundle, parseBundleAsync, parseBundleOrDelta, parseBundleOrDeltaAsync, parseDelta, parseDeltaAsync, readBundleAsync, readBundleOrDeltaAsync, type PendingBundle, type SceneBundle, type SceneDelta } from './bundle';
import { affineBox, composeXf, type FitInsets, type PartOverride } from './nav';
import { WebGpuPlayer, type FrameStats, type LoadBundleOptions, type PartOverrideMap, type PickResult, type SlicePlane } from './player';
import { type OverlayArrow } from './arrows';
import { normalizeQualityTier, type LegacyQualityTier, type QualityTier, type ResolvedQualityTier } from './quality';
import { colormapSrgb, niceTicks, normalizeScalar, parseInkvAsync, type Colormap, type FocusTarget, type PolylineOverlay, type ScalarFieldOverlay, type ScalarVolume, type SimOverlay, type VectorOverlay, type WitnessGeometry, type WitnessOverlay, type WitnessSeverity } from './overlay';
import { isSpaceMouseHidDevice, SpaceMouse, VENDOR_3DCONNEXION, VENDOR_LOGITECH, type HidDeviceDescriptor, type ViewPresetName } from './spacemouse';
import { STUDIO_PRESETS } from './studio';
export { affineBox, composeXf, gunzip, parseBundle, parseBundleAsync, parseBundleOrDelta, parseBundleOrDeltaAsync, parseDelta, parseDeltaAsync, readBundleAsync, readBundleOrDeltaAsync, WebGpuPlayer, normalizeQualityTier, SpaceMouse, isSpaceMouseHidDevice, VENDOR_3DCONNEXION, VENDOR_LOGITECH, STUDIO_PRESETS, parseInkvAsync, colormapSrgb, niceTicks, normalizeScalar, };
export type { PendingBundle, SceneBundle, SceneDelta, FrameStats, PickResult, QualityTier, LegacyQualityTier, ResolvedQualityTier, ViewPresetName, HidDeviceDescriptor, FitInsets, PartOverride, PartOverrideMap, SlicePlane, OverlayArrow, LoadBundleOptions, Colormap, FocusTarget, PolylineOverlay, ScalarFieldOverlay, ScalarVolume, SimOverlay, VectorOverlay, WitnessGeometry, WitnessOverlay, WitnessSeverity, };
export type StudioPresetName = 'lightbox' | 'dark' | 'workshop';
export interface ViewportOptions {
    /** Initial studio lighting preset (index or name). Default: 'lightbox'. */
    studio?: number | StudioPresetName;
    /** Maximum devicePixelRatio cap (default 2). */
    maxDpr?: number;
    /** Bind default keyboard shortcuts (H/F home, S studio, Space play, M connect SpaceMouse). Default: true. */
    keyboard?: boolean;
    /** Advance host animation before each frame, even while a previous step or capture is in progress. */
    onFrame?: FrameRequestCallback;
    /** Opt into stopping the clock after the picture settles. A change to the player wakes it. */
    canSleep?: () => boolean;
    /** Called whenever a user clicks a part (or null on background). */
    onPick?: (hit: PickResult | null) => void;
    /** Called when studio preset changes (useful for syncing host theme). */
    onStudioChange?: (preset: {
        index: number;
        name: string;
        dark: boolean;
    }) => void;
    /** Optional normalized viewport insets [0..0.45] reserved for host HUD chrome during fit/home framing. */
    fitInsets?: FitInsets;
    /** Enable progressive native-resolution (e.g. 5K) tiled crisp snap-back when settled. Default: true. */
    nativeHiRes?: boolean;
    /** Weak-GPU / low-power interactive shading mode ('auto' | true | false). Default: 'auto'. */
    lowPowerMode?: 'auto' | boolean;
    /**
     * How the picture spends the GPU, cheapest first: 'performance' (studio light, no cast shadows,
     * one glass layer), 'standard' (cast shadows, every glass layer, 4K-class motion detail),
     * 'studio' (full-resolution moving shadows and ray-traced AO), or 'auto' to step among them by
     * measured frame time (from 'performance'). Each draws the same effects moving and at rest:
     * stopping only sharpens. The old names 'low' and 'light', 'medium', 'high' and 'balanced', and
     * 'ultra' are taken as 'performance', 'standard' and 'studio' (`normalizeQualityTier`). Default: 'auto'.
     */
    quality?: QualityTier | LegacyQualityTier;
    /** Called whenever the quality, or the one 'auto' resolved to, changes. */
    onQualityChange?: (info: {
        tier: QualityTier;
        resolved: ResolvedQualityTier;
    }) => void;
    /** Called when SpaceMouse input starts/ends moving the camera or triggers a view button. */
    onSpaceMouseInput?: (phase: 'move' | 'end' | 'action') => void;
    /** Called on uncaptured WebGPU validation errors or device loss. */
    onError?: (message: string) => void;
    /** Called with the paths of the parts that could not be drawn whole in the view at rest, and with none once a view is whole. */
    onUndrawn?: (paths: string[]) => void;
}
export interface SnapshotCaptureOptions {
    view?: ViewPresetName;
    camera?: {
        eye: [number, number, number];
        target: [number, number, number];
    };
    focus?: string;
    slice?: SlicePlane;
    t?: number;
    /** Isolate only parts matching these paths/subsystems (hiding all other parts during capture). */
    only?: string[];
    /** Hide parts matching these paths/subsystems during capture. */
    hide?: string[];
    /** Alternate scene bundle (e.g. from `/snapshot-bundle/{id}` for `target`) rendered without disturbing the open scene. */
    bundle?: string | ArrayBuffer | SceneBundle;
    width?: number;
    height?: number;
}
export interface SnapshotCaptureResult {
    pngBase64: string;
    width: number;
    height: number;
}
export interface ViewportHandle {
    readonly player: WebGpuPlayer;
    readonly spaceMouse: SpaceMouse;
    /** `PartOverride.transform` (an SE(3) delta left-multiplied onto a part's placement) is honored. */
    readonly supportsTransformOverrides: true;
    /**
     * Load a bundle, or apply a delta (`INKD`) from the scene shown, plain or gzipped (a bundle's
     * passes compiling while its payload inflates). A URL's response's `x-ink-bundle-revision` is
     * its revision (`bundleRevision`); a delta that does not apply is fetched again without the
     * URL's `base`, as the whole bundle.
     */
    load(source: string | ArrayBuffer | SceneBundle | PendingBundle | SceneDelta, options?: LoadBundleOptions): Promise<void>;
    /** What a response's body sends, to be loaded (`receiveBundle`): `heard` is called as each piece of it comes. */
    receive(body: ReadableStream<Uint8Array>, heard?: () => void): Promise<ArrayBuffer | PendingBundle>;
    /** The revision of the scene shown, if known: ask for `?base=<it>` to be sent a delta. */
    readonly bundleRevision: number | null;
    setStudio(preset: number | StudioPresetName): void;
    cycleStudio(): void;
    setView(preset: ViewPresetName | {
        yaw: number;
        pitch: number;
    }, animate?: boolean): void;
    setCameraPose(eye: [number, number, number], target: [number, number, number], animate?: boolean): void;
    focusPart(query: string, animate?: boolean, view?: ViewPresetName): boolean;
    selectPart(query: string | null): number[];
    selectInstance(index: number | null): void;
    selectInstances(indices: readonly number[]): void;
    setPartOverrides(overrides: PartOverrideMap): void;
    clearPartOverrides(): void;
    setSlicePlane(plane: SlicePlane | null): void;
    setArrows(arrows: readonly OverlayArrow[]): void;
    clearArrows(): void;
    setSimOverlays(overlays: readonly SimOverlay[]): void;
    clearSimOverlays(): void;
    focusWitness(overlayId: string, witnessId: string, animate?: boolean): boolean;
    /** Configure hierarchical LOD proxy threshold in pixels ('auto' or explicit px; 0 disables). */
    setLod(mode: number | 'auto'): void;
    /** Enable or disable progressive native-resolution (5K) tiled crisp snap-back when settled. */
    setNativeHiRes(enabled: boolean): void;
    /** Configure weak-GPU / low-power interactive shading mode ('auto' | true | false). */
    setLowPowerMode(mode: 'auto' | boolean): void;
    /** Set how the picture spends the GPU ('auto' | 'performance' | 'standard' | 'studio'; an old name as its new one). */
    setQuality(tier: QualityTier | LegacyQualityTier): void;
    /** The quality asked for. */
    getQuality(): QualityTier;
    /** The quality pictures are drawn at now ('auto' resolved). */
    getResolvedQuality(): ResolvedQualityTier;
    /** Update normalized viewport insets reserved for host HUD chrome during fit/home framing. */
    setFitInsets(insets: FitInsets): void;
    resetHome(animate?: boolean): void;
    setTime(seconds: number): void;
    setPlaying(playing: boolean): void;
    /** Selects the part at a point of the page: null over empty space, 'busy' where the picture could not be read. */
    pick(clientX: number, clientY: number): Promise<PickResult | 'busy' | null>;
    /** Scrolling pans, as two fingers on a trackpad ask, and a pinch (or Ctrl and the wheel) zooms. Off until asked. */
    setScrollPans(enabled: boolean): void;
    captureSnapshot(options?: SnapshotCaptureOptions): Promise<SnapshotCaptureResult>;
    /** Prompt browser WebHID picker to pair a 3Dconnexion SpaceMouse (macOS & Linux). */
    connectSpaceMouse(): Promise<boolean>;
    destroy(): void;
}
/** Makes the next viewport's device and shaders ahead (`WebGpuPlayer.prepare`). */
export declare function prepareViewport(): Promise<void>;
export declare function createViewport(canvas: HTMLCanvasElement, options?: ViewportOptions): Promise<ViewportHandle>;
