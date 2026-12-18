/** The most words Bank 0 holds on `device`. */
export declare function bank0Words(device: GPUDevice): number;
/** Bank 0's words of a scene's `geoBytes` (`geoSplit`), and the most it holds (`limitWords`). */
export declare function geoSplitOf(device: GPUDevice, geoBytes: number): {
    geoSplit: number;
    limitWords: number;
};
/** A geo buffer's size for `bytes` of words: a quarter more (at most 8 MiB) for deltas', within `limit`. */
export declare function geoRoom(bytes: number, limit: number): number;
/** `geo_hi` holding `hi`, the words past Bank 0 (none: one empty texel). */
export declare function makeGeoHi(device: GPUDevice, hi: Uint32Array | null): GPUTexture;
/** Update whole texels, retaining the original geometry on either side of the moving words. */
export declare function writeGeoHi(device: GPUDevice, tex: GPUTexture, hi: Uint32Array, hiStart: number, update: Uint32Array): void;
