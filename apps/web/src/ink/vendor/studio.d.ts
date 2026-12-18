export interface StudioPreset {
    id: number;
    name: string;
    dark: boolean;
    sunAz: number;
    sunEl: number;
    sunE: number;
    exposure: number;
    skyDiffuse: [number, number, number];
    floorBase: [number, number, number];
}
export declare const STUDIO_PRESETS: StudioPreset[];
export declare class StudioEnv {
    readonly texture: GPUTexture;
    readonly view: GPUTextureView;
    readonly sampler: GPUSampler;
    private pipeline;
    private uniformBuf;
    private paramStride;
    private constructor();
    static create(device: GPUDevice, presetIndex?: number): Promise<StudioEnv>;
    rebuild(device: GPUDevice, presetIndex: number): void;
}
