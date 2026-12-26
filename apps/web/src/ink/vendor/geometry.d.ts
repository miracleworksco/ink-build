import type { GeoWrite } from './ops_reg64';
/** The most words Bank 0 holds on `device`. */
export declare function bank0Words(device: GPUDevice): number;
/** Bank 0's words of a scene's `geoBytes` (`geoSplit`), and the most it holds (`limitWords`). */
export declare function geoSplitOf(device: GPUDevice, geoBytes: number): {
    geoSplit: number;
    limitWords: number;
};
/** A geo buffer's size for `bytes` of words: a quarter more (at most 8 MiB) for deltas', within `limit`. */
export declare function geoRoom(bytes: number, limit: number): number;
/** `writes` made to `buf` in turn, a piece at a time, each once its bytes are `here`; false, the rest unwritten, once `stale`. */
export declare function writeGeo(device: GPUDevice, buf: GPUBuffer, writes: readonly GeoWrite[], stale: () => boolean, here?: (piece: Uint8Array) => Promise<void> | null): Promise<boolean>;
/** The first `bytes` of a scene's geometry as the GPU holds it: `split` words in Bank 0, the rest in `geo_hi`; null once `stale`, its buffers another's or gone. */
export declare function readGeo(device: GPUDevice, bank0: GPUBuffer, hi: GPUTexture | null, split: number, bytes: number, stale: () => boolean): Promise<Uint8Array<ArrayBuffer> | null>;
/** `geo_hi` holding `hi`, the words past Bank 0 (none: one empty texel); null once `stale`. */
export declare function makeGeoHi(device: GPUDevice, hi: Uint32Array | null, stale?: () => boolean): Promise<GPUTexture | null>;
/** Update whole texels, retaining the original geometry on either side of the moving words. */
export declare function writeGeoHi(device: GPUDevice, tex: GPUTexture, hi: Uint32Array, hiStart: number, update: Uint32Array): void;
