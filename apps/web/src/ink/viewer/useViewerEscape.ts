import { useEffect, useEffectEvent } from "react";

import { ESCAPE_LAYER_SELECTOR } from "../../components/chat/composerFocusRedirect";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { MODAL_LAYER, readsOwnKeys } from "../inkMotion.logic";
import { exitTopViewerMode } from "./viewerModes";
import { useInkViewerStore } from "./viewerStore";

/** Layers that dismiss themselves on Escape. A panel that does not (a page's file request) is none. */
const DISMISSED_LAYER = `${ESCAPE_LAYER_SELECTOR}, ${MODAL_LAYER}`;

/** Open panels over the viewer that leave the model usable, newest last. */
const panels: (() => void)[] = [];

/** While `open`, the viewer's Escape closes this panel before it leaves a mode, wherever focus is. */
export function useViewerPanel(open: boolean, close: () => void): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers an open panel with the viewer's one Escape listener for as long as it is mounted
  useEffect(() => {
    if (!open) return;
    panels.push(close);
    return () => void panels.splice(panels.indexOf(close), 1);
  }, [open, close]);
}

/** One step back: closes the newest panel, else leaves the top mode. False with nothing to leave. */
export function stepViewerBack(): boolean {
  const closePanel = panels.at(-1);
  if (!closePanel) return exitTopViewerMode();
  closePanel();
  return true;
}

/**
 * The open viewer's one Escape: one step back, else nothing. No plain Escape gets past the document
 * while the viewer is open, so none can close it or stop a running agent.
 */
export function useViewerEscape(enabled: boolean): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!enabled || event.key !== "Escape" || !useInkViewerStore.getState().open) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    // The chat's "stop" listens on the window. Whoever the key is for, it is never for that.
    event.stopPropagation();
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      readsOwnKeys(event.target) ||
      isTerminalFocused() ||
      document.querySelector(DISMISSED_LAYER)
    )
      return;
    event.preventDefault();
    // A held key leaves one mode, not all of them.
    if (event.repeat) return;
    stepViewerBack();
  });
  // On the document as the key bubbles: a field, menu or drawer that uses Escape has claimed it by
  // then, and the chat's "stop" waits one step further, on the window.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one document listener for the viewer's lifetime
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);
}
