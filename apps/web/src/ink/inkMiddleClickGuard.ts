import { useEffect } from "react";

function findClosestElement(target: EventTarget | null, selector: string): Element | null {
  if (target instanceof Element) {
    return target.closest(selector);
  }
  if (target instanceof Node && target.parentElement) {
    return target.parentElement.closest(selector);
  }
  return null;
}

/** True when `target` is inside an anchor link that supports intentional middle-click open-in-tab. */
function isMiddleClickLinkTarget(target: EventTarget | null): boolean {
  return findClosestElement(target, "a[href]") !== null;
}

/** True when `target` is inside a right-panel tab that closes on middle-click `auxclick`. */
function isMiddleClickTabCloseTarget(target: EventTarget | null): boolean {
  return findClosestElement(target, "[data-active-tab]") !== null;
}

/**
 * Suppresses Chromium Linux middle-click PRIMARY paste and autoscroll app-wide while leaving
 * 3D viewer pointer drags, intentional `<a href>` middle-clicks, and tab close `auxclick` intact.
 */
export function installMiddleClickPasteGuard(targetWindow: Window = window): () => void {
  let pressedOnLink = false;

  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 1) return;
    pressedOnLink = isMiddleClickLinkTarget(event.target);
    if (pressedOnLink) return;
    event.preventDefault();
  };

  const onMouseUp = (event: MouseEvent) => {
    if (event.button !== 1) return;
    const preserveLink = pressedOnLink && isMiddleClickLinkTarget(event.target);
    if (preserveLink) return;
    event.preventDefault();
  };

  const onAuxClick = (event: MouseEvent) => {
    if (event.button !== 1) return;
    const preserveLink = pressedOnLink && isMiddleClickLinkTarget(event.target);
    pressedOnLink = false;
    if (preserveLink || isMiddleClickTabCloseTarget(event.target)) return;
    event.preventDefault();
  };

  const onBlur = () => {
    pressedOnLink = false;
  };

  targetWindow.addEventListener("mousedown", onMouseDown, true);
  targetWindow.addEventListener("mouseup", onMouseUp, true);
  targetWindow.addEventListener("auxclick", onAuxClick, true);
  targetWindow.addEventListener("blur", onBlur);

  return () => {
    targetWindow.removeEventListener("mousedown", onMouseDown, true);
    targetWindow.removeEventListener("mouseup", onMouseUp, true);
    targetWindow.removeEventListener("auxclick", onAuxClick, true);
    targetWindow.removeEventListener("blur", onBlur);
  };
}

export function useMiddleClickPasteGuard(enabled: boolean): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs app-wide capture listener to suppress Linux middle-click PRIMARY paste
  useEffect(() => {
    if (!enabled) return;
    return installMiddleClickPasteGuard(window);
  }, [enabled]);
}
