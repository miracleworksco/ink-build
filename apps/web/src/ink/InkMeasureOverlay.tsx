import { useGT } from "gt-react";
import { CheckIcon, CopyIcon, RulerIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, type RefObject } from "react";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { isMacPlatform } from "../lib/utils";
import { ViewerToolButton } from "./viewer/ViewerToolbar";
import { distance, mm, projectPoint, selectedIndices, type Point } from "./inkMeasure.logic";
import { subscribePartLayers, syncPartOverrides } from "./viewer/overlayController";
import { setInkMeasuring, setMeasurement } from "./viewer/viewerModes";
import { useToolCollapsed } from "./viewer/viewerTools";
import type { InkStageRefs } from "./viewer/types";
import { CLEARED_MEASURE, useInkViewerStore } from "./viewer/viewerStore";
import { explodeOffsetOf, shownExplodeFactor } from "./viewer/explodeState";
import { assembledPoint, displayedPoint } from "./inkExplode.logic";
import { parseBundleKey, sceneCarriesInspection, shownSceneCount } from "./viewer/viewportBundles";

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

const Deltas = ({ delta }: { delta: Point }) =>
  delta.map((value, i) => (
    <span key={"XYZ"[i]} className="whitespace-nowrap">
      Δ{"XYZ"[i]} {mm(value)}
    </span>
  ));

/** The last measurement, kept beside the model once Measure is left. */
export function InkMeasuredChip({ points: [a, b] }: { points: readonly Point[] }) {
  const gt = useGT();
  if (!a || !b) return null;
  const { total, delta } = distance(a, b);
  return (
    <div
      data-ink-measured=""
      role="group"
      aria-label={gt`Last measurement`}
      className="surface-glass pointer-events-auto flex max-w-full items-center gap-1.5 rounded-2xl border border-border/60 py-0.5 pr-0.5 pl-2.5 text-xs tabular-nums shadow-sm"
    >
      <RulerIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
        <strong className="font-semibold whitespace-nowrap">{mm(total)}</strong>
        <Deltas delta={delta} />
      </div>
      <div className="flex items-center">
        <CopyDistance label={mm(total)} />
        <ViewerToolButton
          aria-label={gt`Dismiss measurement`}
          side="top"
          onClick={() => useInkViewerStore.setState({ measured: null })}
        >
          <XIcon />
        </ViewerToolButton>
      </div>
    </div>
  );
}

export function InkMeasureReadout({ points }: { points: readonly Point[] }) {
  const gt = useGT();
  const [a, b] = points;
  const measuring = useInkViewerStore((state) => state.measuring);
  const collapsed = useToolCollapsed();
  if ((!a && !measuring) || collapsed("measure")) return null;
  const result = a && b ? distance(a, b) : null;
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
            <Deltas delta={result.delta} />
          </div>
        </>
      ) : (
        <span role="status">{a ? gt`Pick second point` : gt`Pick first point`}</span>
      )}
      <div className="flex items-center">
        {result ? <CopyDistance key={result.total} label={mm(result.total)} /> : null}
        <ViewerToolButton
          aria-label={gt`Stop measuring (${{ shortcut: "Esc" }})`}
          onClick={() => setInkMeasuring(false)}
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

/** How many frames a click waits for a picture the viewer can read, such as the end of a flight. */
const BUSY_FRAMES = 12;

// The embedded viewer selects on pointerup, before its callback, and drops modifier
// keys. Give it the original down only once a drag starts, leaving clicks to our
// serialized pick queue. Orbit, Shift-pan, wheel and camera sync stay with the viewer. A right-click
// is held the same way: dragged it pans, else it opens the menu.
function bindInkPicking(
  canvas: HTMLCanvasElement,
  refs: InkStageRefs,
  held: RefObject<PointerEvent | null>,
) {
  const get = useInkViewerStore.getState;
  const viewport = refs.viewportRef.current;
  if (!viewport) return;
  let replaying = false,
    disposed = false;
  let queue = Promise.resolve();
  const restore = (previous: readonly number[], parts: ReturnType<typeof get>["selectedParts"]) => {
    const current = get().selectedParts;
    viewport.selectInstances(
      parts === current ? previous : selectedIndices(viewport.player, current),
    );
  };
  /** What is under the pointer, or undefined where the picture never held still long enough to say. */
  const look = async ({ clientX, clientY }: PointerEvent) => {
    for (let frame = 0; !disposed && frame <= BUSY_FRAMES; frame++) {
      const hit = await viewport.pick(clientX, clientY).catch(() => undefined);
      if (hit !== "busy") return hit;
      await new Promise(requestAnimationFrame);
    }
    return undefined;
  };
  const opensMenu = (event: PointerEvent) =>
    event.button === 2 ||
    (event.button === 0 && event.ctrlKey && isMacPlatform(navigator.platform));
  const start = (event: PointerEvent) => {
    if (replaying) return;
    // Keys pressed next are for the model, not for whatever had focus before.
    canvas.focus({ preventScroll: true });
    if ((event.button !== 0 && event.button !== 2) || !event.isPrimary) return;
    event.stopImmediatePropagation();
    held.current = event;
    canvas.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    const down = held.current;
    if (down && down.pointerId === event.pointerId) {
      // (Let go of where nothing here heard it.)
      if (event.buttons === 0) {
        held.current = null;
        return;
      }
      if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) <= 3) return;
      held.current = null;
      replaying = true;
      try {
        canvas.dispatchEvent(down);
      } finally {
        replaying = false;
      }
    }
  };
  const openMenu = (event: PointerEvent) => {
    const key = refs.loadedBundleKeyRef.current;
    queue = queue.then(async () => {
      if (disposed) return;
      const selected = viewport.player.getSelectedInstances();
      const current = get().selectedParts;
      const hit = await look(event);
      if (refs.viewportRef.current !== viewport || key !== refs.loadedBundleKeyRef.current) return;
      // Looking lights what it finds. The menu lights its own parts, and leaves the selection be.
      restore(selected, current);
      // The stored instances are the loaded bundle's. A scene landing now would make them others.
      const revision = parseBundleKey(key)?.revision ?? null;
      if (disposed || hit === undefined || viewport.bundleRevision !== revision) return;
      const parts = get().selectedParts;
      const inSelection =
        hit && selectedIndices(viewport.player, parts).includes(hit.instance) ? parts : null;
      useInkViewerStore.setState({
        canvasMenu: {
          revision,
          x: event.clientX,
          y: event.clientY,
          parts: hit
            ? (inSelection ?? [{ part: hit.path, instance: hit.instance, point: null }])
            : [],
        },
      });
    });
  };
  const end = (event: PointerEvent) => {
    const down = held.current;
    if (down?.pointerId !== event.pointerId) return;
    const asksMenu = opensMenu(down);
    held.current = null;
    if (event.type !== "pointerup") return;
    if (asksMenu) {
      openMenu(event);
      return;
    }
    const measuring = get().measuring;
    const key = refs.loadedBundleKeyRef.current;
    queue = queue.then(async () => {
      if (disposed) return;
      const selected = viewport.player.getSelectedInstances();
      const current = get().selectedParts;
      const points = get().measurePoints;
      const anchors = get().measureAnchors;
      const hit = await look(event);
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
          setMeasurement(
            points.length === 1
              ? { points: [...points, point], anchors: [anchors[0] ?? null, anchor] }
              : { points: [point], anchors: [anchor] },
          );
        }
      } else get().actions.pickPart(hit, event.shiftKey);
    });
  };
  // The clicks before it already picked the part.
  const frame = (event: MouseEvent) => {
    if (event.shiftKey || get().measuring) return;
    queue = queue.then(() => {
      if (!disposed && get().selectedPart) get().actions.frameSelection();
    });
  };
  canvas.addEventListener("dblclick", frame);
  canvas.addEventListener("pointerdown", start, true);
  canvas.addEventListener("pointermove", move, true);
  canvas.addEventListener("pointerup", end, true);
  canvas.addEventListener("pointercancel", end, true);
  return () => {
    disposed = true;
    canvas.removeEventListener("dblclick", frame);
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
  // The press a drag may yet come of. A scene that lands meanwhile leaves it be: an opening model's come several a second.
  const held = useRef<PointerEvent | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- index-based overrides belong to one loaded scene, or follow it by path to the same model's next revision
  useLayoutEffect(() => {
    const stop = subscribePartLayers(refs);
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
        measured: null,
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
      held.current = null;
      if (useInkViewerStore.getState().measuring) setInkMeasuring(false);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const unbind = bindInkPicking(canvas, refs, held);
    return () => {
      unbind?.();
      // The menu is about the scene and the stage it was opened on.
      useInkViewerStore.setState({ canvasMenu: null });
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- discard pending picks on each scene replacement
  }, [canvasRef, refs, enabled, revision, markup, threadId]);
}
