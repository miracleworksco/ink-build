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
export declare class SpaceMouse {
    private hidDevices;
    private hidAxes;
    private hidButtonsPrev;
    private gpButtonsPrev;
    private queuedActions;
    private onDisconnect;
    private onWake;
    constructor(onWake?: () => void);
    /** Whether WebHID is available in this browser (Chrome/Edge/Arc/Brave on Linux & macOS). */
    static get hidSupported(): boolean;
    /** Whether a WebHID SpaceMouse is currently open. */
    get connected(): boolean;
    /** Prompt the user (one-time browser picker) to pair a 3Dconnexion SpaceMouse via WebHID. */
    connect(): Promise<boolean>;
    private autoReconnectHid;
    private attachHid;
    private handleHidReport;
    /** Poll current 6-DOF axes and drain any button actions pressed since last frame. */
    poll(): {
        axes: [number, number, number, number, number, number];
        actions: SpaceMouseAction[];
    };
    destroy(): void;
}
