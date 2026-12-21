import { useEffect, useRef, useState, type MouseEvent } from "react";

import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { toastManager } from "../components/ui/toast";
import { useGT } from "gt-react";
import { readLocalApi } from "../localApi";

const COPIED_MS = 1200;

/** One copied key at a time; its control shows a check for 1.2s. */
export function useCopied() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears the pending "Copied" reset timer on unmount.
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  const gt = useGT();
  const copy = (key: string, text: string, after?: () => void) => {
    void writeTextToClipboard(text)
      .then((written) => {
        if (!written) throw new Error("Clipboard unavailable");
        after?.();
        setCopied(key);
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(null), COPIED_MS);
      })
      .catch(() =>
        toastManager.add({
          type: "error",
          title: gt`Couldn’t copy. Allow clipboard access and retry.`,
        }),
      );
  };
  return { copied, copy };
}

/** Only web pages leave the app: a `javascript:`, `file:` or app-scheme link never opens. */
function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** Opens an external vendor URL in the desktop system browser or a new browser tab. */
export function openExternalUrl(url: string) {
  if (!isWebUrl(url)) return;
  if (window.desktopBridge) void readLocalApi()?.shell.openExternal(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

/** Click handler for a vendor `<a>`: the desktop app hands the URL to the system browser. */
export function openVendorLink(url: string) {
  return (event: MouseEvent) => {
    if (!window.desktopBridge) return;
    event.preventDefault();
    openExternalUrl(url);
  };
}

export function downloadText(filename: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Saves a same-origin file the server serves, under its own name, without leaving the page. */
export function downloadUrl(url: string, filename: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.click();
}
