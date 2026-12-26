import { type FitInsets, type Framing, type V3 } from '../nav';
import { type SpaceMouseAction, type ViewPresetName } from '../spacemouse';
import { Renderer, type ZoomAnchor } from '../renderer';
export interface CameraState {
    orthographic?: boolean;
    eye: V3;
    center: V3;
    yaw: number;
    pitch: number;
    radius: number;
    time: number;
    /** It shows the whole model as fitted, or was on its way there (`showsWhole`). */
    whole?: boolean;
}
/** The camera the user drives (`Renderer` glides it each frame: `glide`). */
export declare abstract class PlayerCamera extends Renderer {
    /** In close-ups, keep the surface just zoomed into still when the next orbit starts. */
    orbitZoomSurface: boolean;
    private capRotate;
    private capActive;
    private lastView;
    /** The whole model as last fitted. */
    protected whole?: Framing;
    protected fitInsets: FitInsets;
    setOrthographic(enabled: boolean): void;
    getFitInsets(): FitInsets;
    setFitInsets(insets: FitInsets): void;
    resetHome(animate?: boolean): void;
    /** The camera's glides (a wheel zoom, a flight) stopped. */
    protected stopGlide(): void;
    /** The camera to `to`: flown there (`animate`), else at once. */
    private flyTo;
    private presetAngles;
    fitView(home?: boolean, animate?: boolean, view?: ViewPresetName): void;
    /** Whether the camera is at the last fit of the whole model, or on its way there: anywhere else is someone's own view. */
    showsWhole(): boolean;
    setView(preset: ViewPresetName | {
        yaw: number;
        pitch: number;
    }, animate?: boolean): void;
    getCameraState(): CameraState;
    protected placeCamera(at: CameraState): void;
    restoreCameraState(saved: CameraState): void;
    setCameraPose(eye: V3, target: V3, animate?: boolean): void;
    focusInstances(indices: readonly number[], animate?: boolean, view?: ViewPresetName): boolean;
    /** Whether the surface zoomed onto is still where it was read: not reloaded, moved, reshaped, hidden or cut anew since. */
    private zoomSurfaceStays;
    orbit(dx: number, dy: number, pivot?: V3): void;
    pan(dx: number, dy: number): void;
    /**
     * Zooms in by `notches` of a wheel (out, negative), gliding there, about what the picture shows
     * at the pointer (`clientX`, `clientY`), which stays under it; with no pointer, about the target.
     */
    zoom(notches: number, clientX?: number, clientY?: number): void;
    /**
     * `zoomAt` for a zoom at the pointer: the gesture's own while it lasts, so zooming never jumps
     * between parts; else a point of the target's depth, till the surface there is read back
     * (`findZoomSurface`). Any depth holds the pixel still, so neither the wait nor the change shows.
     */
    private aimZoom;
    /** The zoom under way kept about the surface `depth` ahead of the eye under its pointer. */
    protected zoomOnto(at: ZoomAnchor, depth: number): void;
    /** Whether the SpaceMouse cap is currently deflecting the camera. */
    get isSpaceMouseMoving(): boolean;
    /** Apply 3Dconnexion SpaceMouse 6-DOF axes & button actions (mirrors nav.rs `cap_step`). */
    applySpaceMouse(axes: readonly number[], actions: readonly SpaceMouseAction[], dtSec: number): boolean;
}
