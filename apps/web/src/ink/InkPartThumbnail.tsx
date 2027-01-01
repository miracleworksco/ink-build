import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { cancelDetachedImage } from "../components/media/cancelDetachedImage";
import { useStableCallback } from "../hooks/useStableCallback";
import { observeIntersection } from "../lib/observeIntersection";
import { cn } from "../lib/utils";
import { resolveInkAssetUrl } from "./inkApi";
import { PART_GLYPH_PATH, PART_GLYPH_SIZE, type PartKind } from "./inkPartThumbnailArt";
import { planStateOf, useInkProcurementStore } from "./useInkProcurement";

/** Bounds both session memories below, so a long session browsing catalogs can't grow them forever. */
const MAX_REMEMBERED_PICTURES = 500;

/** Ink renders fail while the engine boots or restarts (503s), so they get another try after this. */
export const INK_PICTURE_RETRY_MS = 15_000;

/** Pictures already decoded this session, so switching layouts or opening detail skips the fade. */
const loadedPictures = new Set<string>();

// The server draws two parts at once. Sending the whole list ahead of it can tie
// up every HTTP/1 connection, even for an edit or a new parts list.
const waiting = new Set<() => void>();
let drawing = 0;

function drawNext() {
  const next = waiting.values().next().value;
  if (!next || drawing >= 2) return;
  waiting.delete(next);
  drawing += 1;
  next();
}

/** Queue only visible pictures. Let started renders finish on scroll, but stop on edit or exit. */
function useRowRender(pending: string | null) {
  const [requested, setRequested] = useState<string | null>(null);
  const tile = useRef<HTMLSpanElement>(null);
  const started = useRef(false);
  const packet = useInkProcurementStore((store) =>
    pending ? planStateOf(store.plan)?.packet : undefined,
  );
  const release = useStableCallback(() => {
    if (!started.current) return;
    started.current = false;
    drawing -= 1;
    setRequested(null);
    drawNext();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The shared render slot belongs to the picture, even across pricing updates.
  useEffect(() => {
    if (pending) return release;
  }, [pending, release]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only a visible row can acquire a render slot.
  useEffect(() => {
    const node = tile.current;
    if (!node || !pending) return;
    const start = () => {
      started.current = true;
      setRequested(pending);
    };
    const enter = () => {
      if (started.current) return;
      waiting.add(start);
      drawNext();
    };
    if (typeof IntersectionObserver === "undefined") enter();
    // A new order moves vendors with warnings to the top. Recheck the first
    // intersection after that move, then let ordinary scrolling finish active work.
    let first = packet !== undefined;
    const stop = observeIntersection(node, (entry) => {
      if (entry.isIntersecting) enter();
      else {
        waiting.delete(start);
        if (first) release();
      }
      first = false;
    });
    return () => {
      stop();
      waiting.delete(start);
    };
  }, [pending, packet, release]);
  return { tile, ready: pending === null || requested === pending };
}

/** Adds `url` as the newest entry, dropping the oldest once the set is full. */
function remember(pictures: Set<string>, url: string) {
  pictures.delete(url);
  pictures.add(url);
  if (pictures.size > MAX_REMEMBERED_PICTURES) {
    const oldest = pictures.values().next().value;
    if (oldest !== undefined) pictures.delete(oldest);
  }
}

/**
 * Pictures that failed to load, so no view offers them again: a vendor photo for the session, an
 * Ink render until its one retry timer fires and wakes every card showing it.
 */
const failedPictures = new Map<string, number | null>();
const failureListeners = new Set<() => void>();

function subscribeFailures(listener: () => void) {
  failureListeners.add(listener);
  return () => failureListeners.delete(listener);
}

function forgetFailure(url: string) {
  const timer = failedPictures.get(url);
  if (timer != null) window.clearTimeout(timer);
  failedPictures.delete(url);
}

function markFailed(url: string, retry: boolean) {
  forgetFailure(url);
  const timer = retry
    ? window.setTimeout(() => {
        failedPictures.delete(url);
        for (const listener of failureListeners) listener();
      }, INK_PICTURE_RETRY_MS)
    : null;
  failedPictures.set(url, timer);
  if (failedPictures.size > MAX_REMEMBERED_PICTURES) {
    const oldest = failedPictures.keys().next().value;
    if (oldest !== undefined) forgetFailure(oldest);
  }
  for (const listener of failureListeners) listener();
}

/** Asks Shopify's image CDN for the exact rendered width; leaves all other URLs untouched. */
function sizedPictureUrl(src: string | null | undefined, width?: number): string | null {
  if (!src) return null;
  if (!width || !/^https?:\/\//i.test(src)) return src;
  try {
    const parsed = new URL(src);
    const isShopify =
      parsed.hostname === "cdn.shopify.com" ||
      parsed.hostname.endsWith(".cdn.shopify.com") ||
      parsed.pathname.includes("/cdn/shop/");
    if (!isShopify) return src;
    parsed.searchParams.set("width", String(width));
    return parsed.toString();
  } catch {
    return src;
  }
}

/**
 * A part's own picture (an Ink 3D render, a vendor product photo) for as long as it can be shown:
 * `url` is null when the part has none, or once it has failed to load.
 */
export function usePartPicture(src: string | null | undefined, width?: number) {
  const environmentId = useInkProcurementStore((store) => store.target?.environmentId ?? null);
  const resolvedSrc = src?.startsWith("/api/ink/") ? resolveInkAssetUrl(environmentId, src) : src;
  const sized = sizedPictureUrl(resolvedSrc, width);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(() =>
    sized && loadedPictures.has(sized) ? sized : null,
  );
  const isFailed = () => sized !== null && failedPictures.has(sized);
  const failed = useSyncExternalStore(subscribeFailures, isFailed, isFailed);

  const url = sized && !failed ? sized : null;
  const loaded = url !== null && (loadedUrl === url || loadedPictures.has(url));

  const imgRef = (node: HTMLImageElement | null) => {
    if (!node || !url) return;
    if (node.complete && node.naturalWidth > 0 && loadedUrl !== url) {
      remember(loadedPictures, url);
      setLoadedUrl(url);
    }
    // Each Ink render loads the whole design, so a row that has gone must not keep its place in line.
    return src?.startsWith("/api/ink/") ? cancelDetachedImage(node) : undefined;
  };

  return {
    url,
    loaded,
    imgRef,
    onLoad: () => {
      if (!url) return;
      remember(loadedPictures, url);
      setLoadedUrl(url);
    },
    onError: () => {
      if (!url) return;
      markFailed(url, src?.startsWith("/api/ink/") === true);
    },
  };
}

function PartGlyph({ kind }: { readonly kind: PartKind }) {
  return (
    <svg
      viewBox={`0 0 ${PART_GLYPH_SIZE} ${PART_GLYPH_SIZE}`}
      width={PART_GLYPH_SIZE}
      height={PART_GLYPH_SIZE}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PART_GLYPH_PATH[kind]} />
    </svg>
  );
}

/**
 * A part's small picture on a soft tile: starts with its line-art glyph and cross-fades to the
 * real photo or Ink 3D render once decoded. The multiply blend dissolves white photo backgrounds.
 */
export function InkPartThumbnail({
  kind,
  src,
  className,
  inList,
}: {
  readonly kind: PartKind;
  readonly src?: string | null;
  readonly className?: string;
  readonly inList?: boolean;
}) {
  const { imgRef, url: picture, loaded, onLoad, onError } = usePartPicture(src, 96);
  const outdated = useInkProcurementStore((store) => store.partsOutdated);
  // A decoded picture can be reused immediately, even in a detail opened on a retired list.
  const pending = !loaded && src?.startsWith("/api/ink/") ? picture : null;
  const paused = pending !== null && outdated;
  const queued = inList && !paused ? pending : null;
  const { tile, ready } = useRowRender(queued);
  const url = ready && !paused ? picture : null;
  const showPicture = url !== null && loaded;
  return (
    <span
      ref={tile}
      aria-hidden
      className={cn(
        "relative flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-lg ring-1 ring-inset ring-black/5 dark:ring-white/10",
        showPicture
          ? "ink-part-photo-tile p-1"
          : "bg-foreground/5 text-foreground/75 dark:bg-foreground/10",
        className,
      )}
    >
      {!showPicture ? <PartGlyph kind={kind} /> : null}
      {url ? (
        <img
          key={url}
          ref={imgRef}
          src={url}
          alt=""
          // We already checked visibility. A second lazy-load check after scrolling can strand the slot.
          loading={queued && typeof IntersectionObserver !== "undefined" ? "eager" : "lazy"}
          decoding="async"
          draggable={false}
          className={cn(
            "absolute inset-0 size-full object-contain p-1 mix-blend-multiply transition-opacity duration-150",
            loaded ? "opacity-100" : "opacity-0",
          )}
          onLoad={onLoad}
          onError={onError}
        />
      ) : null}
    </span>
  );
}
