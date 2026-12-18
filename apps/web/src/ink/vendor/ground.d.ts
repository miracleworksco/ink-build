export declare class GroundShade {
    private device;
    /**
     * The map: what `ground_cast` writes (each texel's slab, binding 31) and, when `bake` is done,
     * what the shade reads (the floor's shade there, 0 to 1, binding 30). One texture for both: the
     * slabs are no use once gathered.
     */
    readonly mapView: GPUTextureView;
    /** The map's place on the floor (binding 33; lit/ground.wgsl `Ground`). */
    readonly placeBuf: GPUBuffer;
    private hits;
    private eye;
    private radius;
    private mapTex;
    /** The gather's shade, before it is smoothed back into the map. */
    private roughTex;
    private pipes;
    /** Done when `bake` can run: its later passes are made off the caller's thread. */
    readonly whenReady: Promise<void>;
    constructor(device: GPUDevice);
    /** A delta may add motion without rebuilding the pass. Bind one record until playback needs the map. */
    stationaryHits(playback: boolean): GPUBuffer;
    forgetHits(): void;
    /** Hide any previous scene's floor map until the new scene's `ground_cast` bakes. */
    clear(): void;
    /**
     * The map laid over a model of bounds `lo`..`hi` (mm): the model's footprint and, each way
     * beyond it, as far as its shade reaches (about its height, held between a quarter of the
     * footprint and all of it).
     */
    place(lo: readonly number[], hi: readonly number[], eye: readonly number[], radius: number): void;
    /** The map made again: `cast` is the scene's `ground_cast`, bound. */
    bake(enc: GPUCommandEncoder, cast: {
        pipeline: GPUComputePipeline;
        group: GPUBindGroup | null;
    }): void;
    destroy(): void;
}
