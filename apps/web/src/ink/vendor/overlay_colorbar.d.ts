import { type ScalarFieldOverlay } from './overlay';
export declare class ColorbarHud {
    private root;
    private host;
    constructor(canvas: HTMLCanvasElement);
    update(active: {
        title: string;
        scalar: ScalarFieldOverlay;
    } | null, dark: boolean): void;
    remove(): void;
}
