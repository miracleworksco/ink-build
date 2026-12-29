export type SpaceMouseAction = {
    kind: 'fit';
} | {
    kind: 'view';
    yaw: number;
    pitch: number;
} | {
    kind: 'lockRotation';
};
export declare const VIEW_PRESETS: {
    readonly iso: readonly [-55, 30];
    readonly front: readonly [-90, 0];
    readonly back: readonly [90, 0];
    readonly left: readonly [180, 0];
    readonly right: readonly [0, 0];
    readonly top: readonly [-90, 88.8];
    readonly bottom: readonly [-90, -88.8];
};
export type ViewPresetName = keyof typeof VIEW_PRESETS;
export declare function mapSpaceMouseButton(code: number): SpaceMouseAction | null;
export declare const CAP: {
    readonly slide: 5;
    readonly zoom: 4;
    readonly turn: 7;
    readonly power: 1.5;
    readonly dead: 0.05;
    readonly maxDt: 0.05;
};
export declare function capSpeeds(axes: readonly number[], rotate: boolean): [number, number, number, number, number, number];
export declare const VENDOR_3DCONNEXION = 9583;
export declare const VENDOR_LOGITECH = 1133;
export interface HidDeviceDescriptor {
    readonly vendorId: number;
    readonly productId?: number;
    readonly productName?: string;
    /** Electron's label for the device (WebHID calls it `productName`); wins when both are set. */
    readonly name?: string;
    readonly collections?: readonly {
        readonly usagePage?: number;
        readonly usage?: number;
    }[];
}
/**
 * Whether a HID device is a 3Dconnexion 6-DOF SpaceMouse (never a 2D CadMouse or regular Logitech
 * mouse). The one table for the browser and the desktop app's zero-click WebHID grant; the native
 * reader's copy is `viewport/src/viewer/spacemouse/mod.rs`, held equal by `test/spacemouse.test.ts`.
 */
export declare function isSpaceMouseHidDevice(device: HidDeviceDescriptor): boolean;
export declare class SpaceMouse {
    private hidDevices;
    private hidAxes;
    private hidButtonsPrev;
    private externalActive;
    private externalAxes;
    private gpButtonsPrev;
    private queuedActions;
    private onConnect;
    private onDisconnect;
    private onWake;
    /** Destroyed: a device or listener an await brings back after it is let go, not taken. */
    private destroyed;
    private readonly handleWindowBlur;
    private readonly handleVisibilityChange;
    constructor(onWake?: () => void);
    /** Whether WebHID is available in this browser (Chrome/Edge/Arc/Brave/Electron). */
    static get hidSupported(): boolean;
    /** Whether a SpaceMouse is currently connected via either the native desktop bridge or WebHID. */
    get connected(): boolean;
    /** Whether the native desktop bridge is currently active (muting WebHID & Gamepad polling). */
    get nativeActive(): boolean;
    /**
     * Enable or disable the authoritative native desktop bridge source.
     * When active, WebHID and Gamepad API inputs are ignored so motion is never double-applied.
     * The desktop host keeps this on across window blur while its native helper lives, so a
     * backgrounded window never falls back to browser HID input.
     */
    setExternalActive(active: boolean): void;
    /** Inject a 6-DOF frame and 1-based button presses from the native desktop SpaceMouse bridge. */
    pushExternalInput(axes: readonly number[], buttonCodes?: readonly number[]): void;
    /** Zero held axes immediately (e.g. on window blur or tab hide so a held cap never drifts). */
    zeroAllAxes(): void;
    /** Prompt the user (one-time browser picker) to pair a 3Dconnexion SpaceMouse via WebHID. */
    connect(): Promise<boolean>;
    private autoReconnectHid;
    private attachHid;
    private handleHidReport;
    /** Poll current 6-DOF axes and drain any button actions pressed since last frame. */
    poll(): {
        axes: [number, number, number, number, number, number];
        actions: SpaceMouseAction[];
        gamepad?: true;
    };
    destroy(): void;
}
