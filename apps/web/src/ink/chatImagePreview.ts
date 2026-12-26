import { isLoopbackHost } from "@t3tools/shared/preview";

// Keep the attachment URL intact for the lightbox and downloads. On loopback the
// original arrives faster than the server could resize it.
export function chatImagePreview(src: string, frame: "tile" | "tall" | "wide" | "single") {
  const url = URL.parse(src, globalThis.location?.href);
  if (!url || isLoopbackHost(url.hostname) || !/^https?:$/.test(url.protocol)) return src;
  if (!/\/api\/(?:assets\/|guest\/attachment$)/.test(url.pathname)) return src;
  const density = globalThis.devicePixelRatio > 2 ? 3 : 2;
  return src + (url.search ? "&" : "?") + "inkPreview=" + frame + density;
}

export function chatGridPreview(src: string, collageSize: number, index: number) {
  if (collageSize <= 3) return chatImagePreview(src, "tall");
  const spansRow = collageSize % 2 === 1 && index === collageSize - 1;
  return chatImagePreview(src, spansRow ? "wide" : "tile");
}
