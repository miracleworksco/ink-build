export declare class PipelineCache {
    private device;
    /** Shader modules by code: passes of one text (its entries) share one. */
    private modules;
    private base;
    private pipelines;
    private compiled;
    /** Each code met since `made`, and its `textId`. */
    private ids;
    private warmPaused;
    /** Done when the last module asked for in turn is read (`computeInTurn`). */
    private reading;
    /** How long the next waits after one that took `tookMs` to read (`READ_FREE_MS`): asked again while it waits. */
    readGap: (_tookMs: number) => number;
    private warmWaiters;
    /** Pause speculative `warmBase` launches while a scene load or first picture is in flight. */
    pauseWarm(): void;
    /** Resume speculative `warmBase` launches once foreground scene compilation and first draw finish. */
    resumeWarm(): void;
    private waitUnpaused;
    private key;
    /** Pipelines asked for together are all made: their code, and the modules made of it, let go of. (One still to come makes its own again.) */
    made(): void;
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
    }[], ready?: () => Promise<unknown>): Promise<void>;
    /** A compute pipeline, made once for its entry and code. */
    compute(label: string, entry: string, code: string): Promise<GPUComputePipeline>;
    /**
     * `compute` in the background, its code read only after what was asked so before it. A browser reads a module's
     * code on the thread that also draws: a load's background passes handed over at once held the picture till all were
     * read. In turn, a frame waits for one.
     */
    computeInTurn(label: string, entry: string, code: string): Promise<GPUComputePipeline>;
    clear(): void;
}
