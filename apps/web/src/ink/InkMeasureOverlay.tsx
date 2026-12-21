import { useGT } from "gt-react";
import { CheckIcon, CopyIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { ViewerToolButton } from "./viewer/ViewerToolbar";
import { distance, mm, projectPoint, selectedIndices, type Point } from "./inkMeasure.logic";
import { viewerKeyBlocked } from "./inkMotion.logic";
import { useInkSectionCutStore } from "./inkSectionCut";
import { syncPartOverrides } from "./viewer/overlayController";
import type { InkStageRefs } from "./viewer/types";
import { CLEARED_MEASURE, useInkViewerStore } from "./viewer/viewerStore";
import { explodeOffsetOf, shownExplodeFactor } from "./viewer/explodeState";
import { assembledPoint, displayedPoint } from "./inkExplode.logic";
import { playerFrame } from "./viewer/viewportPlayer";
import { sceneCarriesInspection, shownSceneCount } from "./viewer/viewportBundles";

function CopyDistance({ label }: { label: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied, copyFailed } = useCopyToClipboard();
  const hint = isCopied ? gt`Copied` : copyFailed ? gt`Copy failed` : gt`Copy ${{ label }}`;
  return (
    <ViewerToolButton aria-label={hint} onClick={() => copyToClipboard(label)}>
      {isCopied ? (
        <CheckIcon className="text-success" />
      ) : copyFailed ? (
        <TriangleAlertIcon className="text-destructive" />
      ) : (
        <CopyIcon />
      )}
    </ViewerToolButton>
  );
}

export function InkMeasureReadout({ points }: { points: readonly Point[] }) {
  const gt = useGT();
  const [a, b] = points;
  const measuring = useInkViewerStore((state) => state.measuring);
  if (!a && !measuring) return null;
  const result = a && b ? distance(a, b) : null;
  const clearLabel = a ? gt`Clear measurement` : gt`Stop measuring (${{ shortcut: "M" }})`;
  return (
    <div
      data-ink-measure-readout=""
      className="surface-glass pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-xl border border-border/60 py-1 pr-1 pl-3 text-xs tabular-nums shadow-sm @max-[14rem]/hud:gap-x-1 @max-[14rem]/hud:pl-2"
    >
      {result ? (
        <>
          <span role="status" className="whitespace-nowrap text-sm font-semibold">
            {mm(result.total)}
          </span>
          <div className="flex flex-wrap justify-center gap-x-3 gap-y-1 text-foreground/85 @max-[33rem]/hud:order-last @max-[33rem]/hud:w-full @max-[33rem]/hud:pr-2 @max-[33rem]/hud:pb-1">
            {result.delta.map((value, i) => (
              <span key={"XYZ"[i]} className="whitespace-nowrap">
                Δ{"XYZ"[i]} {mm(value)}
              </span>
            ))}
          </div>
        </>
      ) : (
        <span role="status">{a ? gt`Pick second point` : gt`Pick first point`}</span>
      )}
      <div className="flex items-center">
        {result ? <CopyDistance key={result.total} label={mm(result.total)} /> : null}
        <ViewerToolButton
          aria-label={clearLabel}
          onClick={() =>
            useInkViewerStore.setState(
              a ? CLEARED_MEASURE : { measuring: false, ...CLEARED_MEASURE },
            )
          }
        >
          <XIcon />
        </ViewerToolButton>
      </div>
    </div>
  );
}

export function InkMeasureOverlay({
  points,
  anchors = [],
  viewportRef,
}: {
  points: readonly Point[];
  /** The instance each point rides with while the view is exploded. */
  anchors?: readonly (number | null)[];
  viewportRef: InkStageRefs["viewportRef"];
}) {
  const svg = useRef<SVGSVGElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- project the GPU camera directly into the SVG without React renders during orbit
  useLayoutEffect(() => {
    const root = svg.current;
    if (!root || !points.length) return;
    const line = root.querySelector("line")!;
    const pins = root.querySelectorAll("circle");
    let frame = 0;
    let previous = "";
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const viewport = viewportRef.current;
      const camera = viewport?.player.getCameraState();
      if (!camera) return;
      const w = root.clientWidth,
        h = root.clientHeight;
      const exploded = shownExplodeFactor(viewport);
      const pose = [
        w,
        h,
        ...camera.eye,
        camera.yaw,
        camera.pitch,
        camera.orthographic,
        exploded,
      ].join(" ");
      if (previous === pose) return;
      previous = pose;
      const [a, b] = points.map((point, i) => {
        const shown = displayedPoint(point, explodeOffsetOf(viewport, anchors[i]));
        const p = projectPoint(shown, camera, w, h);
        const pin = pins[i]!;
        pin.style.visibility = p ? "visible" : "hidden";
        if (p) {
          pin.setAttribute("cx", String(p.x));
          pin.setAttribute("cy", String(p.y));
        }
        return p;
      });
      line.style.visibility = a && b ? "visible" : "hidden";
      if (a && b) {
        line.setAttribute("x1", String(a.x));
        line.setAttribute("y1", String(a.y));
        line.setAttribute("x2", String(b.x));
        line.setAttribute("y2", String(b.y));
      }
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [points, anchors, viewportRef]);
  return (
    <svg
      ref={svg}
      aria-hidden="true"
      data-ink-measure-overlay=""
      className="pointer-events-none absolute inset-0 size-full text-info drop-shadow-sm drop-shadow-background"
    >
      <line stroke="currentColor" strokeWidth="2" />
      {points.map((_, i) => (
        <circle
          key={i === 0 ? "a" : "b"}
          r="4.5"
          fill="currentColor"
          stroke="var(--background)"
          strokeWidth="2"
        />
      ))}
    </svg>
  );
}

// The embedded viewer selects on pointerup, before its callback, and drops modifier
// keys. Give it the original down only once a drag starts, leaving clicks to our
// serialized pick queue. Orbit, Shift-pan, wheel and camera sync stay with the viewer.
function bindInkPicking(canvas: HTMLCanvasElement, refs: InkStageRefs) {
  const get = useInkViewerStore.getState;
  const viewport = refs.viewportRef.current;
  if (!viewport) return;
  let down: PointerEvent | null = null;
  let replaying = false,
    disposed = false;
  let queue = Promise.resolve();
  const restore = (previous: readonly number[], parts: ReturnType<typeof get>["selectedParts"]) => {
    const current = get().selectedParts;
    viewport.selectInstances(
      parts === current ? previous : selectedIndices(viewport.player, current),
    );
  };
  const start = (event: PointerEvent) => {
    if (replaying) return;
    if (event.button !== 0 || !event.isPrimary) return;
    event.stopImmediatePropagation();
    down = event;
    canvas.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    if (down && down.pointerId === event.pointerId) {
      if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) <= 3) return;
      const original = down;
      down = null;
      replaying = true;
      try {
        canvas.dispatchEvent(original);
      } finally {
        replaying = false;
      }
    }
  };
  const end = (event: PointerEvent) => {
    if (down?.pointerId !== event.pointerId) return;
    down = null;
    if (event.type !== "pointerup" || event.button !== 0) return;
    const measuring = get().measuring;
    const key = refs.loadedBundleKeyRef.current;
    queue = queue.then(async () => {
      if (disposed) return;
      const selected = viewport.player.getSelectedInstances();
      const current = get().selectedParts;
      const points = get().measurePoints;
      const anchors = get().measureAnchors;
      const read = () => viewport.pick(event.clientX, event.clientY).catch(() => undefined);
      let hit = await read();
      if (hit === null && !disposed && playerFrame(viewport.player).inFlight) {
        await new Promise(requestAnimationFrame);
        if (!disposed) hit = await read();
      }
      if (refs.viewportRef.current !== viewport || key !== refs.loadedBundleKeyRef.current) return;
      if (
        measuring ||
        disposed ||
        get().measuring !== measuring ||
        current !== get().selectedParts ||
        hit === undefined
      ) {
        restore(selected, current);
        if (
          measuring &&
          !disposed &&
          get().measuring &&
          get().measurePoints === points &&
          hit &&
          !hit.fromPreviousScene
        ) {
          // Distances are between parts as assembled: undo the explosion at the picked part.
          const point = assembledPoint(hit.point, explodeOffsetOf(viewport, hit.instance));
          const anchor = hit.instance ?? null;
          useInkViewerStore.setState(
            points.length === 1
              ? { measurePoints: [...points, point], measureAnchors: [anchors[0] ?? null, anchor] }
              : { measurePoints: [point], measureAnchors: [anchor] },
          );
        }
      } else get().actions.pickPart(hit, event.shiftKey);
    });
  };
  canvas.addEventListener("pointerdown", start, true);
  canvas.addEventListener("pointermove", move, true);
  canvas.addEventListener("pointerup", end, true);
  canvas.addEventListener("pointercancel", end, true);
  return () => {
    disposed = true;
    canvas.removeEventListener("pointerdown", start, true);
    canvas.removeEventListener("pointermove", move, true);
    canvas.removeEventListener("pointerup", end, true);
    canvas.removeEventListener("pointercancel", end, true);
  };
}

export function useInkPicking(
  refs: InkStageRefs,
  canvasRef: RefObject<HTMLCanvasElement | null>,
  enabled: boolean,
  revision: number,
  markup: boolean,
  threadId: string | null = null,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- index-based overrides belong to one loaded scene, or follow it by path to the same model's next revision
  useLayoutEffect(() => {
    const stop = useInkViewerStore.subscribe((state, prev) => {
      if (
        (state.hidden !== prev.hidden && (state.hidden.length > 0 || prev.hidden.length > 0)) ||
        state.isolated !== prev.isolated ||
        (state.isolated && state.selectedParts !== prev.selectedParts)
      )
        syncPartOverrides(refs);
    });
    const viewport = refs.viewportRef.current;
    const shownAtMount = shownSceneCount(viewport);
    return () => {
      stop();
      // A newer revision of the same model already carried the inspection over by path.
      if (sceneCarriesInspection(viewport, shownAtMount)) return;
      const state = useInkViewerStore.getState();
      const selectedPart = state.selectedPart?.point
        ? { ...state.selectedPart, point: null }
        : state.selectedPart;
      useInkViewerStore.setState({
        measuring: false,
        ...CLEARED_MEASURE,
        hidden: [],
        isolated: false,
        selectedPart,
        selectedParts: selectedPart ? [selectedPart] : [],
      });
      // The new scene was drawn with the old hidden and isolated parts; the subscription above is
      // gone, so show them again here or they stay invisible while the store says otherwise.
      if (state.hidden.length > 0 || state.isolated) syncPartOverrides(refs);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- detach index-based overrides when a new bundle replaces the same viewport
  }, [refs, revision]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register canvas gestures only while the stage owns pointer input
  useLayoutEffect(() => {
    if (!enabled || markup) {
      if (useInkViewerStore.getState().measuring)
        useInkViewerStore.setState({ measuring: false, ...CLEARED_MEASURE });
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    return bindInkPicking(canvas, refs);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- discard pending picks on each scene replacement
  }, [canvasRef, refs, enabled, revision, markup, threadId]);
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (!enabled || markup) return;
    if (
      event.key !== "Escape" ||
      viewerKeyBlocked(event) ||
      document.querySelector("[data-ink-joint-list]")
    )
      return;
    // Escape steps back one layer at a time, the most transient first: the active tool, then
    // isolation and the selection, then the exploded view. Only after that does the stage close.
    const state = useInkViewerStore.getState();
    const cut = useInkSectionCutStore.getState();
    if (state.measuring) useInkViewerStore.setState({ measuring: false, ...CLEARED_MEASURE });
    else if (cut.active) cut.close();
    else if (state.isolated) useInkViewerStore.setState({ isolated: false });
    else if (state.selectedPart) state.actions.clearSelection();
    else if (state.explodeOpen) state.closeExplode();
    else return;
    event.preventDefault();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- claim Escape before the motion controller can close the stage
  useLayoutEffect(() => {
    const escape = (event: KeyboardEvent) => onEscape(event);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
    };
  }, []);
}
