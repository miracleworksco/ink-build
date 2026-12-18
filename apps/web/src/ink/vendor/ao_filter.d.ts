import type { FrameEncoder } from './frame';
import type { PipelineCache } from './pipelines';
export declare class AoFilters {
    private device;
    private pipes;
    /** On the frame's `gbuf` and `todo` (`bind`): none till the pipelines are made. */
    private groups;
    private uniform;
    private destroyed;
    constructor(device: GPUDevice);
    get made(): boolean;
    get bound(): boolean;
    /** The pipelines, made once (`onMade`: then, to bind them). */
    make(cache: PipelineCache, onMade: () => void): Promise<void>;
    /** The bind groups on the frame's buffers (none until the pipelines are made). */
    bind(gbuf: GPUBuffer | null, todo: GPUBuffer | null): void;
    /** The frame's buffers are made again: the groups are, with them (`bind`). */
    unbind(): void;
    /** The picture's size, `w` x `h`. */
    write(w: number, h: number): void;
    /** The filters over `w16` x `h8` workgroups: a moving picture's one pass (`fast`), else the two. */
    encode(fe: FrameEncoder, enc: GPUCommandEncoder, fast: boolean, w16: number, h8: number): void;
    destroy(): void;
}
