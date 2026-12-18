export declare class GpuTimer {
    private device;
    frameQuerySet: GPUQuerySet | null;
    frameResolveBuf: GPUBuffer | null;
    frameReadBufs: [GPUBuffer, GPUBuffer] | null;
    private frameBusy;
    private frameSlot;
    /** Profiling (`profilePasses`): each pass its own, timed (none fused), its label in `slots`. */
    profiling: boolean;
    private profileBusy;
    private slots;
    private querySet;
    private resolveBuf;
    private readBuf;
    constructor(device: GPUDevice);
    /** The ring's slot a frame is timed in, the ring moved on; -1 where the frames cannot be timed or the slot is still read. */
    takeFrameSlot(): number;
    /** A frame's span in `slot`: from the start of its compute pass to the end of its blit. */
    frameBegin(slot: number): GPUComputePassTimestampWrites;
    frameEnd(slot: number): GPURenderPassTimestampWrites;
    /** `slot`'s pair copied for reading (`readFrameMs`). */
    resolveFrame(enc: GPUCommandEncoder, slot: number): void;
    /** `slot`'s frame's GPU milliseconds once the GPU is done, without blocking a submit. */
    readFrameMs(slot: number): Promise<number | null>;
    /** A compute pass of its own (`label`), timed while profiling (up to 32 passes). */
    passDesc(label: string): GPUComputePassDescriptor;
    /**
     * Each pass `draw` encodes timed, after `settle` (the frames already on the GPU done, none of
     * them timed): its GPU milliseconds by label, and their total (none without `timestamp-query`).
     */
    profile(settle: () => Promise<void>, draw: () => Promise<void>): Promise<Record<string, number>>;
    private measure;
    destroy(): void;
}
