import { type FitInsets, type V3 } from '../nav';
import { type SpaceMouseAction, type ViewPresetName } from '../spacemouse';
import { Renderer } from '../renderer';
/** The camera the user drives (`Renderer` glides it each frame: `glide`). */
export declare abstract class PlayerCamera extends Renderer {
    private capRotate;
    private capActive;
    private lastView;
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
    setView(preset: ViewPresetName | {
        yaw: number;
        pitch: number;
    }, animate?: boolean): void;
    getCameraState(): {
        orthographic?: boolean;
        eye: V3;
        center: V3;
        yaw: number;
        pitch: number;
        radius: number;
        time: number;
    };
    restoreCameraState(saved: {
        eye: V3;
        center: V3;
        yaw: number;
        pitch: number;
        radius: number;
        time: number;
    }): void;
    setCameraPose(eye: V3, target: V3, animate?: boolean): void;
    focusInstances(indices: readonly number[], animate?: boolean, view?: ViewPresetName): boolean;
    orbit(dx: number, dy: number, pivot?: V3): void;
    pan(dx: number, dy: number): void;
    zoom(notches: number): void;
    /** Whether the SpaceMouse cap is currently deflecting the camera. */
    get isSpaceMouseMoving(): boolean;
    /** Apply 3Dconnexion SpaceMouse 6-DOF axes & button actions (mirrors nav.rs `cap_step`). */
    applySpaceMouse(axes: readonly number[], actions: readonly SpaceMouseAction[], dtSec: number): boolean;
}
