export declare class PipelineCache {
    private device;
    /** Shader modules by code: passes of one text (its entries) share one. */
    private modules;
    private base;
    private pipelines;
    private compiled;
    private warmPaused;
    private warmWaiters;
    /** Pause speculative `warmBase` launches while a scene load or first picture is in flight. */
    pauseWarm(): void;
    /** Resume speculative `warmBase` launches once foreground scene compilation and first draw finish. */
    resumeWarm(): void;
    private waitUnpaused;
    /** A cache hit can still be compiling. Only a finished pipeline can skip the preview. */
    ready(entry: string, code: string): boolean;
    constructor(device: GPUDevice,
    /** Shader modules by code: passes of one text (its entries) share one. */
    modules?: Map<string, GPUShaderModule>);
    /** `code`'s shader module, made once while kept. */
    module(label: string, code: string): GPUShaderModule;
    /** Reserve the library outside the formula LRU. Start one job so a load can immediately
     * submit its first picture, then leave half the compile slots free for scene work. */
    warmBase(jobs: readonly {
        label: string;
        entry: string;
        code: string;
    }[]): Promise<void>;
    /** A compute pipeline, made once for its entry and code. */
    compute(label: string, entry: string, code: string): Promise<GPUComputePipeline>;
    clear(): void;
}
