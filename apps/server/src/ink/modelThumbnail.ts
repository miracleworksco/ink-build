// oxlint-disable effecttsgo/node-builtin-import -- Runs `ink render` for model previews and keeps a PNG disk cache.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

import {
  canonicalizePath,
  existingPathInside,
  inkSourceFingerprint,
  isFile,
  makePngCache,
  BACKGROUND_RENDER_CONCURRENCY,
  buildInkBackgroundSubprocessEnv,
  rememberBounded,
  writeFileAtomic,
  type RunCli,
} from "./inkUtil.ts";

const deflateAsync = NodeUtil.promisify(NodeZlib.deflate);

/**
 * Whole-model previews for the Projects Home cards: `ink render --view iso`, reframed to a
 * 16:10 product shot (view caption removed, silhouette centered), cached in memory and on disk by
 * source content so a second visit to Home, or a `git pull` that only touches file times, renders
 * nothing. Each model also remembers its last good render, shown while an edit re-renders.
 */

/** Bump when the framing below changes so stale disk entries are ignored. */
const FRAME_VERSION = 4;
const RENDER_SIZE = 640;
/** Long: it gives way to all else (`background`), and frc-limestone takes an idle M4 82 s of two threads. */
const RENDER_TIMEOUT_MS = 10 * 60_000;
const MAX_MEMORY_ENTRIES = 96;
const MAX_LATEST_MEMORY_ENTRIES = 1024;
/** Home shows the newest projects first; prewarm about two screens of cards. */
const MAX_PREWARM_MODELS = 48;
/** A failed render is retried after this long, or as soon as the file changes. */
const FAILURE_RETRY_MS = 60_000;
/** One that ran out of time would again: retried each minute, a large model kept two cores busy all along. */
const TIMEOUT_RETRY_MS = 60 * 60_000;
const FRAME_ASPECT = 16 / 10;

// ── PNG framing ──────────────────────────────────────────────────────────────────────────────

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface RgbImage {
  readonly width: number;
  readonly height: number;
  /** Tightly packed RGB, row-major. */
  readonly pixels: Uint8Array;
}

/** Same shape as `RgbImage`, with tightly packed RGBA pixels. */
type RgbaImage = RgbImage;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Decodes an 8-bit, non-interlaced RGB or RGBA PNG (what `ink render` writes); null otherwise. */
export function decodePng(bytes: Uint8Array): RgbImage | null {
  if (bytes.byteLength < 8 || !PNG_SIGNATURE.every((value, index) => bytes[index] === value)) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Uint8Array[] = [];
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      const bitDepth = data[8];
      const colorType = data[9];
      const interlace = data[12];
      if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) return null;
      channels = colorType === 2 ? 3 : 4;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  if (width === 0 || height === 0 || channels === 0 || idat.length === 0) return null;
  let raw: Uint8Array;
  try {
    raw = new Uint8Array(NodeZlib.inflateSync(Buffer.concat(idat)));
  } catch {
    return null;
  }
  const stride = width * channels;
  if (raw.byteLength < height * (stride + 1)) return null;
  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[src + x]!;
      const left = x >= channels ? rows[dst + x - channels]! : 0;
      const up = y > 0 ? rows[dst - stride + x]! : 0;
      const upLeft = y > 0 && x >= channels ? rows[dst - stride + x - channels]! : 0;
      let out: number;
      switch (filter) {
        case 0:
          out = value;
          break;
        case 1:
          out = value + left;
          break;
        case 2:
          out = value + up;
          break;
        case 3:
          out = value + ((left + up) >> 1);
          break;
        case 4:
          out = value + paeth(left, up, upLeft);
          break;
        default:
          return null;
      }
      rows[dst + x] = out & 0xff;
    }
  }
  if (channels === 3) return { width, height, pixels: rows };
  // Flatten alpha over the render's own studio grey.
  const pixels = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    const alpha = rows[i * 4 + 3]! / 255;
    for (let c = 0; c < 3; c++) {
      pixels[i * 3 + c] = Math.round(rows[i * 4 + c]! * alpha + 245 * (1 - alpha));
    }
  }
  return { width, height, pixels };
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.byteLength);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.byteLength, crc32(out.subarray(4, 8 + data.byteLength)));
  return out;
}

/** Encodes RGB or RGBA pixels as a PNG (Sub filter on every row; flat backgrounds compress well). */
export async function encodePng(image: RgbImage, channels: 3 | 4 = 3): Promise<Uint8Array> {
  const { width, height, pixels } = image;
  const stride = width * channels;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const dst = y * (stride + 1);
    raw[dst] = 1;
    for (let x = 0; x < stride; x++) {
      const value = pixels[y * stride + x]!;
      const left = x >= channels ? pixels[y * stride + x - channels]! : 0;
      raw[dst + 1 + x] = (value - left) & 0xff;
    }
  }
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header[8] = 8;
  header[9] = channels === 3 ? 2 : 6;
  const compressed = await deflateAsync(raw, { level: 6 });
  return new Uint8Array(
    Buffer.concat([
      PNG_SIGNATURE,
      chunk("IHDR", header),
      chunk("IDAT", new Uint8Array(compressed)),
      chunk("IEND", new Uint8Array(0)),
    ]),
  );
}

/** `ink render` writes the view name (`ISO: FROM +X -Y +Z`) top-left in this grey. */
const CAPTION_GREY = 70;
const BACKGROUND_TOLERANCE = 6;

/**
 * Reframes an `ink render` panel as a product shot (16:10 unless `aspect` says otherwise): drops
 * the view caption, crops to the model's silhouette and centers it with even breathing room on
 * the render's own studio grey.
 */
export function frameModelRender(image: RgbImage, aspect = FRAME_ASPECT): RgbImage {
  const { width, height } = image;
  const pixels = Uint8Array.from(image.pixels);
  const at = (x: number, y: number) => (y * width + x) * 3;
  const bgIndex = at(width - 1, height - 1);
  const bg = [pixels[bgIndex]!, pixels[bgIndex + 1]!, pixels[bgIndex + 2]!] as const;

  // The caption sits at (4k, 4k) with k = size / 256 and 7k-tall glyphs.
  const k = Math.max(1, Math.floor(Math.min(width, height) / 256));
  const captionBottom = Math.min(height, 13 * k);
  for (let y = 0; y < captionBottom; y++) {
    for (let x = 0; x < width; x++) {
      const i = at(x, y);
      if (
        pixels[i] === CAPTION_GREY &&
        pixels[i + 1] === CAPTION_GREY &&
        pixels[i + 2] === CAPTION_GREY
      ) {
        pixels.set(bg, i);
      }
    }
  }

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = at(x, y);
      if (
        Math.abs(pixels[i]! - bg[0]) > BACKGROUND_TOLERANCE ||
        Math.abs(pixels[i + 1]! - bg[1]) > BACKGROUND_TOLERANCE ||
        Math.abs(pixels[i + 2]! - bg[2]) > BACKGROUND_TOLERANCE
      ) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { width, height, pixels };

  const contentW = maxX - minX + 1;
  const contentH = maxY - minY + 1;
  let frameW = Math.ceil(contentW * 1.2);
  let frameH = Math.ceil(contentH * 1.24);
  if (frameW / frameH < aspect) frameW = Math.ceil(frameH * aspect);
  else frameH = Math.ceil(frameW / aspect);
  const offsetX = Math.floor((frameW - contentW) / 2);
  const offsetY = Math.floor((frameH - contentH) / 2);

  const framed = new Uint8Array(frameW * frameH * 3);
  for (let i = 0; i < frameW * frameH; i++) framed.set(bg, i * 3);
  for (let y = 0; y < contentH; y++) {
    const src = at(minX, minY + y);
    framed.set(pixels.subarray(src, src + contentW * 3), ((offsetY + y) * frameW + offsetX) * 3);
  }
  return { width: frameW, height: frameH, pixels: framed };
}

/**
 * Flood-fills the uniform studio backdrop from the image border to transparent alpha and un-premultiplies
 * 1px anti-aliased edge fringes so the 3D render floats crisply over both light and dark card backgrounds.
 */
function keyRenderBackdrop(image: RgbImage): RgbaImage {
  const { width, height, pixels } = image;
  const count = width * height;
  const bgIdx = (count - 1) * 3;
  const bgR = pixels[bgIdx]!;
  const bgG = pixels[bgIdx + 1]!;
  const bgB = pixels[bgIdx + 2]!;
  const bgMask = new Uint8Array(count);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;

  const isBg = (idx: number): boolean => {
    const p = idx * 3;
    return (
      Math.abs(pixels[p]! - bgR) <= 10 &&
      Math.abs(pixels[p + 1]! - bgG) <= 10 &&
      Math.abs(pixels[p + 2]! - bgB) <= 10
    );
  };

  const pushIfBg = (x: number, y: number) => {
    const idx = y * width + x;
    if (bgMask[idx] || !isBg(idx)) return;
    bgMask[idx] = 1;
    queue[tail++] = idx;
  };

  for (let x = 0; x < width; x++) {
    pushIfBg(x, 0);
    pushIfBg(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    pushIfBg(0, y);
    pushIfBg(width - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++]!;
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) pushIfBg(x - 1, y);
    if (x + 1 < width) pushIfBg(x + 1, y);
    if (y > 0) pushIfBg(x, y - 1);
    if (y + 1 < height) pushIfBg(x, y + 1);
  }

  // Also knock out enclosed background cutouts (e.g. inside open extrusion frames like CoreXY)
  // that match the exact flat studio background colour.
  for (let idx = 0; idx < count; idx++) {
    if (bgMask[idx]) continue;
    const p = idx * 3;
    if (
      Math.abs(pixels[p]! - bgR) <= 4 &&
      Math.abs(pixels[p + 1]! - bgG) <= 4 &&
      Math.abs(pixels[p + 2]! - bgB) <= 4
    ) {
      bgMask[idx] = 1;
    }
  }

  const rgba = new Uint8Array(count * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const dst = idx * 4;
      if (bgMask[idx]) continue;
      const src = idx * 3;
      const r = pixels[src]!;
      const g = pixels[src + 1]!;
      const b = pixels[src + 2]!;

      const touchesBg =
        (x > 0 && bgMask[idx - 1] === 1) ||
        (x + 1 < width && bgMask[idx + 1] === 1) ||
        (y > 0 && bgMask[idx - width] === 1) ||
        (y + 1 < height && bgMask[idx + width] === 1);

      if (touchesBg) {
        const dist = Math.max(Math.abs(r - bgR), Math.abs(g - bgG), Math.abs(b - bgB));
        if (dist < 42) {
          const alpha = Math.max(0.18, Math.min(1, (dist - 8) / 34));
          const unmix = (c: number, bgC: number) =>
            Math.max(0, Math.min(255, Math.round((c - bgC * (1 - alpha)) / alpha)));
          rgba[dst] = unmix(r, bgR);
          rgba[dst + 1] = unmix(g, bgG);
          rgba[dst + 2] = unmix(b, bgB);
          rgba[dst + 3] = Math.round(alpha * 255);
          continue;
        }
      }

      rgba[dst] = r;
      rgba[dst + 1] = g;
      rgba[dst + 2] = b;
      rgba[dst + 3] = 255;
    }
  }
  return { width, height, pixels: rgba };
}

/** Frames an `ink render` PNG with a transparent backdrop without blocking the event loop on zlib. */
async function frameThumbnailPng(bytes: Uint8Array, aspect = FRAME_ASPECT): Promise<Uint8Array> {
  const decoded = decodePng(bytes);
  return decoded ? encodePng(keyRenderBackdrop(frameModelRender(decoded, aspect)), 4) : bytes;
}

/** A part's `ink render` framed square for its tile, like Home's cards: no caption, no backdrop. */
export const framePartRenderPng = (bytes: Uint8Array) => frameThumbnailPng(bytes, 1);

// ── Render + cache ───────────────────────────────────────────────────────────────────────────

/** An absolute, existing `.ink` file named without `..` segments; null otherwise. */
export function validateInkModelPath(raw: string, projectRoot?: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  if (!NodePath.isAbsolute(trimmed)) return null;
  if (trimmed.split(/[\\/]+/).includes("..")) return null;
  if (NodePath.extname(trimmed).toLowerCase() !== ".ink") return null;
  const path = NodePath.resolve(trimmed);
  const target = existingPathInside(projectRoot ?? NodePath.dirname(path), path);
  // An arbitrary HTTP path has no trusted project boundary to resolve a link against.
  if (!target || (!projectRoot && target !== path)) return null;
  return isFile(target) && NodePath.extname(target).toLowerCase() === ".ink" ? target : null;
}

export type ThumbnailLookup =
  | { readonly state: "ready"; readonly png: Uint8Array; readonly etag: string }
  /** The model's previous render while the current source renders (or can't right now). */
  | {
      readonly state: "stale";
      readonly png: Uint8Array;
      readonly etag: string;
      readonly rendering: boolean;
    }
  | { readonly state: "rendering" }
  | { readonly state: "unavailable" };

export interface ModelThumbnails {
  /**
   * Answers from memory or disk without waiting; a miss starts (or joins/promotes) an interactive
   * render and answers `stale` with the model's last render, or `rendering` when it has none.
   * `unavailable` for an invalid model, or a missing CLI or recent failure with nothing to show.
   */
  readonly lookup: (modelPath: string, inkCli: string | null) => ThumbnailLookup;
  /** PNG bytes once rendered, or null when the model is invalid, the CLI is missing or the render failed. */
  readonly render: (modelPath: string, inkCli: string | null) => Promise<Uint8Array | null>;
  /**
   * Queues low-priority, bounded background renders for the first models that are not cached yet
   * and returns at once; source checks run on later event-loop turns and yield to interactive lookups.
   */
  readonly prewarm: (
    modelPaths: readonly string[],
    inkCli: string | null,
    options?: { readonly prioritize?: boolean },
  ) => void;
  /**
   * Copies `sourceModelPath`'s last cached thumbnail pointer to `targetModelPath` when the target
   * has none yet (e.g. a newly copied starter example), so its card renders immediately while fresh.
   */
  readonly seedLatest: (targetModelPath: string, sourceModelPath: string) => void;
  /** Cancels queued work on shutdown without disrupting in-flight renders. */
  readonly dispose: () => void;
}

const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

type RenderPriority = "interactive" | "prewarm";

interface QueuedRender {
  readonly key: string;
  priority: RenderPriority;
  readonly start: (lane: RenderPriority) => void;
  readonly cancel: () => void;
}

export function makeModelThumbnails(options: {
  /** Ink Build's state folder; renders are kept under `cache/thumbnails`. */
  readonly baseDir: string;
  readonly runCli: RunCli;
  readonly now?: () => number;
  readonly maxConcurrent?: number;
  /** Cap on simultaneous background prewarm renders so boot warming never starves interactive work. */
  readonly prewarmMaxConcurrent?: number;
}): ModelThumbnails {
  const { runCli } = options;
  const now = options.now ?? Date.now;
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? BACKGROUND_RENDER_CONCURRENCY);
  const prewarmMaxConcurrent = Math.max(
    1,
    Math.min(maxConcurrent, options.prewarmMaxConcurrent ?? 1),
  );
  const cacheDir = NodePath.join(options.baseDir, "cache", "thumbnails");
  const cache = makePngCache(cacheDir, MAX_MEMORY_ENTRIES);
  /** Each model file's newest rendered cache key, mirrored to `latest/<sha256(canonicalFile)>`. */
  const latestKeys = new Map<string, string>();
  const latestFile = (file: string) => NodePath.join(cacheDir, "latest", sha256(file));
  /** When a failed render may be tried again, by cache key, so a broken model is not re-rendered on every poll. */
  const failures = new Map<string, number>();
  const inFlight = new Map<string, Promise<Uint8Array | null>>();

  const interactiveQueue: QueuedRender[] = [];
  const prewarmQueue: QueuedRender[] = [];
  const queuedByKey = new Map<string, QueuedRender>();
  let activeTotal = 0;
  let activePrewarm = 0;
  let disposed = false;

  const identify = (modelPath: string) => {
    const file = validateInkModelPath(modelPath, NodePath.dirname(modelPath));
    const fingerprint = file ? inkSourceFingerprint(file) : null;
    if (!file || !fingerprint) return null;
    return {
      file,
      canonicalFile: canonicalizePath(file),
      key: sha256(`${FRAME_VERSION}\0content\0${fingerprint.content}`),
      // Renders cached before content keys; adopted on first sight so upgrading re-renders nothing.
      legacyKey: sha256(`${FRAME_VERSION}\0${fingerprint.identity}`),
    };
  };
  type Model = NonNullable<ReturnType<typeof identify>>;

  const readLatestKeySingle = (file: string): string | null => {
    const known = latestKeys.get(file);
    if (known) return known;
    try {
      const key = NodeFS.readFileSync(latestFile(file), "utf8").trim();
      if (!/^[0-9a-f]{64}$/.test(key)) return null;
      rememberBounded(latestKeys, file, key, MAX_LATEST_MEMORY_ENTRIES);
      return key;
    } catch {
      return null;
    }
  };

  const readLatestKey = (file: string, canonicalFile: string): string | null =>
    readLatestKeySingle(canonicalFile) ??
    (canonicalFile !== file ? readLatestKeySingle(file) : null);

  const rememberLatest = (file: string, canonicalFile: string, key: string) => {
    const alreadyCanonical = latestKeys.get(canonicalFile) === key;
    if (canonicalFile !== file && latestKeys.get(file) !== key) {
      rememberBounded(latestKeys, file, key, MAX_LATEST_MEMORY_ENTRIES);
    }
    if (alreadyCanonical) return;
    rememberBounded(latestKeys, canonicalFile, key, MAX_LATEST_MEMORY_ENTRIES);
    try {
      writeFileAtomic(latestFile(canonicalFile), key);
    } catch {
      // A read-only cache only loses the stale fallback.
    }
  };

  const cached = (model: Model): Uint8Array | null => {
    let png = cache.get(model.key);
    if (!png) {
      png = cache.get(model.legacyKey);
      if (png) cache.set(model.key, png);
    }
    if (png) rememberLatest(model.file, model.canonicalFile, model.key);
    return png;
  };

  const previous = (model: Model) => {
    const key = readLatestKey(model.file, model.canonicalFile);
    const png = key && key !== model.key ? cache.get(key) : null;
    return png && key ? { key, png } : null;
  };

  const recentlyFailed = (key: string) => {
    const retryAt = failures.get(key);
    return retryAt !== undefined && now() < retryAt;
  };

  const prewarmPending = new Set<string>();
  let prewarmCli: string | null = null;
  let prewarmScheduled = false;

  const schedulePrewarm = () => {
    if (disposed || prewarmScheduled || prewarmPending.size === 0 || !prewarmCli) return;
    if (activePrewarm + prewarmQueue.length >= prewarmMaxConcurrent) return;
    prewarmScheduled = true;
    setImmediate(prewarmStep);
  };

  const drainScheduler = () => {
    while (activeTotal < maxConcurrent) {
      const interactive = interactiveQueue.shift();
      if (interactive) {
        queuedByKey.delete(interactive.key);
        activeTotal += 1;
        interactive.start("interactive");
        continue;
      }
      if (activePrewarm >= prewarmMaxConcurrent) break;
      const bg = prewarmQueue.shift();
      if (!bg) break;
      queuedByKey.delete(bg.key);
      activeTotal += 1;
      activePrewarm += 1;
      bg.start("prewarm");
    }
    schedulePrewarm();
  };

  const promoteToInteractive = (key: string) => {
    const queued = queuedByKey.get(key);
    if (!queued || queued.priority === "interactive") return;
    const index = prewarmQueue.indexOf(queued);
    if (index !== -1) prewarmQueue.splice(index, 1);
    queued.priority = "interactive";
    interactiveQueue.push(queued);
    drainScheduler();
  };

  const scheduleRender = (
    key: string,
    priority: RenderPriority,
    work: () => Promise<Uint8Array | null>,
  ): Promise<Uint8Array | null> =>
    new Promise<Uint8Array | null>((resolve) => {
      const entry: QueuedRender = {
        key,
        priority,
        start: (lane) => {
          void work()
            .then(resolve, () => resolve(null))
            .finally(() => {
              activeTotal -= 1;
              if (lane === "prewarm") activePrewarm -= 1;
              drainScheduler();
            });
        },
        cancel: () => resolve(null),
      };
      queuedByKey.set(key, entry);
      if (priority === "interactive") interactiveQueue.push(entry);
      else prewarmQueue.push(entry);
      drainScheduler();
    });

  const startRender = (model: Model, inkCli: string, priority: RenderPriority) => {
    if (disposed) return Promise.resolve(null);
    const { file, key } = model;
    const pending = inFlight.get(key);
    if (pending) {
      if (priority === "interactive") promoteToInteractive(key);
      return pending;
    }
    const work = scheduleRender(key, priority, async (): Promise<Uint8Array | null> => {
      const outPath = NodePath.join(
        NodeOS.tmpdir(),
        `ink-home-thumb-${NodeCrypto.randomBytes(8).toString("hex")}.png`,
      );
      try {
        const run = await runCli(
          inkCli,
          [
            "render",
            file,
            "--view",
            "iso",
            "--out",
            outPath,
            "--size",
            String(RENDER_SIZE),
            "--clean",
            "--compact",
          ],
          {
            cwd: NodePath.dirname(file),
            timeoutMs: RENDER_TIMEOUT_MS,
            env: buildInkBackgroundSubprocessEnv(),
            background: true,
          },
        );
        const rendered = run.code === 0 ? NodeFS.readFileSync(outPath) : null;
        if (!rendered || rendered.byteLength === 0) {
          const wait = run.timedOut ? TIMEOUT_RETRY_MS : FAILURE_RETRY_MS;
          rememberBounded(failures, key, now() + wait, MAX_LATEST_MEMORY_ENTRIES);
          return null;
        }
        const framed = await frameThumbnailPng(new Uint8Array(rendered));
        // A queued or slow renderer may have read a different edit. Do not
        // cache those bytes under the old key or roll back the latest preview.
        const current = identify(file);
        if (current?.key !== key) return null;
        failures.delete(key);
        cache.set(key, framed);
        rememberLatest(file, current.canonicalFile, key);
        return framed;
      } catch {
        rememberBounded(failures, key, now() + FAILURE_RETRY_MS, MAX_LATEST_MEMORY_ENTRIES);
        return null;
      } finally {
        NodeFS.rmSync(outPath, { force: true });
      }
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, work);
    return work;
  };

  const lookup = (modelPath: string, inkCli: string | null): ThumbnailLookup => {
    const model = identify(modelPath);
    if (!model) return { state: "unavailable" };
    const png = cached(model);
    if (png) return { state: "ready", png, etag: `"${model.key}"` };
    const rendering = !disposed && inkCli !== null && !recentlyFailed(model.key);
    if (rendering) void startRender(model, inkCli, "interactive");
    const last = previous(model);
    if (last) return { state: "stale", png: last.png, etag: `"${last.key}"`, rendering };
    return rendering ? { state: "rendering" } : { state: "unavailable" };
  };

  const prewarmStep = () => {
    prewarmScheduled = false;
    if (disposed || !prewarmCli) return;
    if (activePrewarm + prewarmQueue.length >= prewarmMaxConcurrent) return;
    const next = prewarmPending.values().next();
    if (next.done) return;
    prewarmPending.delete(next.value);
    try {
      const model = identify(next.value);
      if (model && !cached(model) && !recentlyFailed(model.key) && !inFlight.has(model.key)) {
        void startRender(model, prewarmCli, "prewarm");
      }
    } catch {
      // Prewarming is best effort; the card's own request retries.
    }
    schedulePrewarm();
  };

  const seedLatest = (targetModelPath: string, sourceModelPath: string) => {
    const targetFile = validateInkModelPath(targetModelPath, NodePath.dirname(targetModelPath));
    const sourceFile = validateInkModelPath(sourceModelPath, NodePath.dirname(sourceModelPath));
    if (!targetFile || !sourceFile) return;
    const targetCanonical = canonicalizePath(targetFile);
    if (readLatestKey(targetFile, targetCanonical)) return;
    const sourceModel = identify(sourceFile);
    let sourceKey: string | null = null;
    if (sourceModel && cached(sourceModel)) {
      sourceKey = sourceModel.key;
    } else {
      const sourceCanonical = canonicalizePath(sourceFile);
      const candidate = readLatestKey(sourceFile, sourceCanonical);
      if (candidate && cache.get(candidate)) sourceKey = candidate;
    }
    if (sourceKey) rememberLatest(targetFile, targetCanonical, sourceKey);
  };

  const dispose = () => {
    disposed = true;
    prewarmPending.clear();
    for (const entry of queuedByKey.values()) entry.cancel();
    queuedByKey.clear();
    prewarmQueue.length = 0;
    interactiveQueue.length = 0;
  };

  return {
    lookup,
    render: async (modelPath, inkCli) => {
      const model = identify(modelPath);
      if (!model) return null;
      const png = cached(model);
      if (png) return png;
      if (!inkCli || recentlyFailed(model.key)) return null;
      return startRender(model, inkCli, "interactive");
    },
    prewarm: (modelPaths, inkCli, prewarmOptions) => {
      if (disposed || !inkCli) return;
      prewarmCli = inkCli;
      const batch = modelPaths.slice(0, MAX_PREWARM_MODELS);
      if (prewarmOptions?.prioritize && prewarmPending.size > 0) {
        const rest = [...prewarmPending];
        prewarmPending.clear();
        for (const modelPath of batch) prewarmPending.add(modelPath);
        for (const modelPath of rest) prewarmPending.add(modelPath);
      } else {
        for (const modelPath of batch) prewarmPending.add(modelPath);
      }
      schedulePrewarm();
    },
    seedLatest,
    dispose,
  };
}
