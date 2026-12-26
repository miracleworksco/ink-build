// oxlint-disable effecttsgo/global-timers -- CPU work and its deadline run outside the Effect runtime.
import * as NodeWorkerThreads from "node:worker_threads";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { openMediaFile, mediaFileRevision } from "../assets/MediaFile.ts";
import { rememberBounded } from "./inkUtil.ts";

// CSS pixels in TimelineUserMessageRow. Preserve aspect ratio even for cropped tiles.
// A lone image is height-limited. The wide final tile of an odd grid spans both columns.
const frames = {
  tile: [160, 96],
  tall: [192, 192],
  wide: [320, 96],
  single: [0, 192],
} as const;

// Playwright is already staged beside the server on every platform. Keep its codec
// imports in this worker so packaging needs no extra entry point or native libraries.
const source = `
const { parentPort, workerData } = require("node:worker_threads");
const { crc32, inflateSync } = require("node:zlib");
try {
  const load = require("node:module").createRequire(workerData);
  const { PNG } = load("playwright-core/lib/utilsBundle");
  const { iso, utils } = load("playwright-core/lib/coreBundle");
  // Load WASM now. Only a failure during setup should disable previews process-wide.
  if (!PNG.sync.read || !iso.scaleImageToSize || !utils.decodeWebp) throw Error("Missing codec");
  utils.encodeWebp({width: 1, height: 1, data: Buffer.alloc(4)});
  parentPort.on("message", input => {
    try { parentPort.postMessage(preview(input, PNG, iso, utils)); }
    catch { parentPort.postMessage(null); }
  });
} catch {
  parentPort.postMessage("unavailable");
}

// V8 heap limits exclude native buffers. Only decode plain RGB(A) data with
// exactly the measured header. No second frame, interlacing or unknown chunks.
function pngProfile(b) {
  if (b.readBigUInt64BE() !== 0x89504e470d0a1a0an || b[24] !== 8 || ![2,6].includes(b[25]) ||
      b[26] || b[27] || b[28]) return false;
  let data = false, profile = null;
  const seen = new Set();
  for (let i = 8, count = 0; i + 12 <= b.length && count++ < 1024;) {
    const n = b.readUInt32BE(i), end = i + 8 + n, type = b.toString("latin1", i+4, i+8);
    if (end+4 > b.length || crc32(b.subarray(i+4,end)) !== b.readUInt32BE(end)) return false;
    if (i === 8) {
      if (type !== "IHDR" || n !== 13) return false;
    } else if (type === "IDAT") data = true;
    else if (type === "IEND") return data && !n && end+4 === b.length ? profile : false;
    else {
      if (data || seen.has(type)) return false;
      seen.add(type);
      const body = b.subarray(i+8,end);
      if (type === "iCCP" && !seen.has("sRGB")) {
        const zero = body.indexOf(0);
        if (zero < 1 || zero > 79 || body[zero+1] !== 0) return false;
        profile = inflateSync(body.subarray(zero+2), {maxOutputLength: 65536});
        if (profile.length < 128 || profile.readUInt32BE() !== profile.length ||
            profile.toString("latin1",36,40) !== "acsp") return false;
      } else if (!(type === "sRGB" && n === 1 && body[0] <= 3 && !profile ||
                   type === "gAMA" && n === 4 && body.readUInt32BE() === 45455 ||
                   type === "pHYs" && n === 9 && body[8] <= 1)) return false;
    }
    i = end+4;
  }
  return false;
}

// Extended WebP stores the original ICC profile before the encoded VP8 frame.
function withProfile(webp, profile, width, height) {
  const header = Buffer.alloc(38);
  header.write("RIFF");
  header.write("WEBPVP8X", 8);
  header.writeUInt32LE(10, 16);
  header[20] = 0x20;
  header.writeUIntLE(width-1, 24, 3);
  header.writeUIntLE(height-1, 27, 3);
  header.write("ICCP", 30);
  header.writeUInt32LE(profile.length, 34);
  const bytes = Buffer.concat([header, profile, Buffer.alloc(profile.length % 2), webp.subarray(12)]);
  bytes.writeUInt32LE(bytes.length-8, 4);
  return bytes;
}

function preview({ buffer, width, height }, PNG, iso, utils) {
  const bytes = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let image, profile;
  if (bytes[0] === 137) {
    profile = pngProfile(bytes);
    if (profile === false) return null;
    image = PNG.sync.read(bytes);
  } else {
    // One simple WebP frame, no separate canvas dimensions or metadata.
    const n = bytes.readUInt32LE(16);
    if (bytes.toString("latin1",0,4) !== "RIFF" || bytes.readUInt32LE(4)+8 !== bytes.length ||
        !["WEBPVP8 ", "WEBPVP8L"].includes(bytes.toString("latin1",8,16)) ||
        n+20+(n%2) !== bytes.length) return null;
    image = utils.decodeWebp(bytes);
  }
  for (let i = 3; i < image.data.length; i += 4) if (image.data[i] !== 255) return null;
  // Halve in stages so small labels and thin edges survive large reductions.
  while (image.width >= 2 * width && image.height >= 2 * height) {
    image = iso.scaleImageToSize(image, {width: image.width / 2, height: image.height / 2});
  }
  let result = utils.encodeWebp(iso.scaleImageToSize(image, { width, height }), { quality: 92 });
  if (profile) result = withProfile(result, profile, width, height);
  return result.length < bytes.length ? result : null;
}
`;

// Only the browser caches results. No derivative on disk, no retention after removal,
// and only one decode in memory even when a long conversation opens at once.
const permits = Semaphore.makeUnsafe(1);
const failures = new Map<string, true>();
let unavailable = false;
let idle: NodeWorkerThreads.Worker | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;

function scale(buffer: Uint8Array, width: number, height: number) {
  return new Promise<Uint8Array | null | "unavailable">((resolve) => {
    const worker =
      idle ??
      new NodeWorkerThreads.Worker(source, {
        eval: true,
        workerData: import.meta.url,
      });
    clearTimeout(expiry);
    idle = undefined;
    const failed = () => {
      worker.removeAllListeners("message");
      clearTimeout(timer);
      void worker.terminate();
      resolve(null);
    };
    const timer = setTimeout(failed, 1500);
    worker.once("error", failed);
    worker.once("message", (bytes: Uint8Array | null | "unavailable") => {
      clearTimeout(timer);
      if (bytes === "unavailable") {
        void worker.terminate();
        resolve(bytes);
        return;
      }
      worker.off("error", failed);
      worker.unref();
      idle = worker;
      expiry = setTimeout(() => {
        idle = undefined;
        void worker.terminate();
      }, 10_000).unref();
      resolve(bytes);
    });
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- local worker thread.
    worker.postMessage({ buffer, width, height });
  });
}

/** Called only after the existing attachment route has authorized this exact file. */
export const chatImagePreview = Effect.fn("ink.chatImagePreview")(function* (
  path: string,
  variant: string | null,
) {
  const match = /^(tile|tall|wide|single)([23])$/.exec(variant ?? "");
  if (unavailable || !match || !/\.(png|webp)$/i.test(path)) return null;
  const [w, h] = frames[match[1] as keyof typeof frames];
  return yield* Effect.gen(function* () {
    const file = yield* openMediaFile(path);
    if (!file || file.info.size < 32_768n || file.info.size > 10_485_760n) return null;
    const key = mediaFileRevision(file.info);
    if (failures.has(key)) return null;
    const header = Buffer.alloc(33);
    const read = (buf: Buffer) =>
      Effect.promise(() =>
        file.handle.read(buf, 0, buf.length, 0).then(
          (r) => r.bytesRead === buf.length,
          () => false,
        ),
      );
    if (!(yield* read(header))) return null;
    const dim = readImageDimensions(header);
    if (!dim || dim.width * dim.height > 6_000_000) return null;
    const ratio = Number(match[2]) * Math.max(w / dim.width, h / dim.height);
    if (ratio >= 1) return null;

    // Bound queue time separately from active work. Only the permit holder reads the full file.
    yield* permits.takeScoped(1).pipe(Effect.timeout("1250 millis"));
    if (unavailable || failures.has(key)) return null;
    const input = Buffer.alloc(Number(file.info.size));
    if (!(yield* read(input)) || !header.equals(input.subarray(0, header.length))) return null;
    const result = yield* Effect.promise(() =>
      scale(input, Math.ceil(dim.width * ratio), Math.ceil(dim.height * ratio)).catch(() => null),
    ).pipe(Effect.uninterruptible);
    if (result === "unavailable") {
      unavailable = true;
      yield* Effect.logWarning("Chat image codecs unavailable. Serving originals.");
      return null;
    }
    if (!result) rememberBounded(failures, key, true, 128);
    return result;
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => null),
  );
});
