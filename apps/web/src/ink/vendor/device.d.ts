/** A high-performance adapter's device, within the W3C baseline of 8 storage buffers a stage, and `canvas`'s context on it. */
export declare function openDevice(canvas: HTMLCanvasElement): Promise<{
    device: GPUDevice;
    context: GPUCanvasContext;
    format: GPUTextureFormat;
}>;
/** Whether `fma` on `device` is truly fused (one rounding): the shaders take its `//F:` lines where it is, else `//D:`. */
export declare function probeFma(device: GPUDevice): Promise<boolean>;
