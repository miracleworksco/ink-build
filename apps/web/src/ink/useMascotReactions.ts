import { useEffect, type RefObject } from "react";

// Listen on the stage so the artwork stays pointer-transparent over controls.
export function useMascotReactions(stage: RefObject<HTMLDivElement | null>, disabled: boolean) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to pointer input only while the current panel is at rest
  useEffect(() => {
    const root = stage.current;
    if (!root || disabled) return;
    const eyes = [
      ...root.querySelectorAll<SVGGElement>("[data-actor] [data-eyes], [data-pen-eyes]"),
    ];
    let frame = 0;

    function track(point: DOMPoint) {
      // Measure in the unshifted face coordinates so tilted bots look in the
      // right direction and blinking never changes the target.
      const positions = eyes.map((pair) => {
        const face = pair.closest<SVGGElement>("[data-gaze]");
        if (!face?.checkVisibility({ visibilityProperty: true })) return "";
        const matrix = face.getScreenCTM();
        if (!matrix) return "";
        const { x, y } = point.matrixTransform(matrix.inverse());
        const distance = Math.max(65, Math.hypot(x, y));
        return `${(3 * x) / distance}px ${(2 * y) / distance}px`;
      });
      eyes.forEach((pair, index) => {
        pair.style.translate = positions[index]!;
      });
    }

    function move(event: PointerEvent) {
      if (event.pointerType === "touch") return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => track(new DOMPoint(event.clientX, event.clientY)));
    }
    function reset() {
      cancelAnimationFrame(frame);
      for (const pair of eyes) pair.style.removeProperty("translate");
    }
    root.addEventListener("pointermove", move);
    root.addEventListener("pointerleave", reset);
    root.addEventListener("pointercancel", reset);
    window.addEventListener("blur", reset);
    return () => {
      reset();
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerleave", reset);
      root.removeEventListener("pointercancel", reset);
      window.removeEventListener("blur", reset);
    };
  }, [stage, disabled]);
}
