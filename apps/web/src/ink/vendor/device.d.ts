/** A high-performance adapter's device, within the W3C baseline of 8 storage buffers a stage. */
export declare function openDevice(): Promise<GPUDevice>;
/** Whether paints' registers are the group's on `device`: private ones, dynamically indexed, spill on Radeon. */
export declare function sharesPaint(device: GPUDevice): boolean;
/** Whether `fma` on `device` is truly fused (one rounding): the shaders take its `//F:` lines where it is, else `//D:`. */
export declare function probeFma(device: GPUDevice): Promise<boolean>;
