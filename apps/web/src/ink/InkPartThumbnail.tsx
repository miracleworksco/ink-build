import { useState, useSyncExternalStore } from "react";

import { cn } from "../lib/utils";
import { resolveInkAssetUrl } from "./inkApi";
import { PART_GLYPH_PATH, PART_GLYPH_SIZE, type PartKind } from "./inkPartThumbnailArt";
import { useInkProcurementStore } from "./useInkProcurement";

/** Bounds both session memories below, so a long session browsing catalogs can't grow them forever. */
const MAX_REMEMBERED_PICTURES = 500;

/** Ink renders fail while the engine boots or restarts (503s), so they get another try after this. */
export const INK_PICTURE_RETRY_MS = 15_000;

/** Pictures already decoded this session, so switching layouts or opening detail skips the fade. */
const loadedPictures = new Set<string>();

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
}: {
  readonly kind: PartKind;
  readonly src?: string | null;
  readonly className?: string;
}) {
  const { imgRef, url, loaded, onLoad, onError } = usePartPicture(src, 96);
  const showPicture = url !== null && loaded;
  return (
    <span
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
          ref={imgRef}
          src={url}
          alt=""
          loading="lazy"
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
