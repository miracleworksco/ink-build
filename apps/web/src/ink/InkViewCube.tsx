import { useGT } from "gt-react";
import { HouseIcon } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";

import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { INK_INSET_FOCUS_RING } from "./inkFocus";
import {
  cameraBasis,
  VIEW_CUBE_FACES,
  viewCubeFaceTransform,
  viewCubeHotspot,
  viewCubeTransform,
  type ViewCubeFace,
  type ViewCubeFaceName,
  type ViewCubeHotspot,
} from "./inkViewCube.logic";
import type { ViewportHandle } from "./vendor/ink-viewport.js";
import { InkMotionDock } from "./InkMotionDock";
import { InkCameraTools } from "./viewer/InkCameraTools";
import { currentStageFrame, subscribeStageFrame } from "./viewer/stageFrame";
import { useInkViewerStore } from "./viewer/viewerStore";
import type { InkStageActions } from "./viewer/types";

/** Cube edge in CSS pixels; the box around it fits the cube's widest silhouette. */
const EDGE = 54;
const BOX = 96;
const DEFAULT_VIEW = viewCubeTransform(-55, 30);
/** How far a press on the cube travels, in CSS pixels, before it turns the view instead of picking one. */
const DRAG_THRESHOLD_PX = 4;
/** Kept from the stage's right and top edges. */
const EDGE_GAP_PX = 16;
const TOP_GAP_PX = 12;
/** Kept under anything in the stage's top lane (the section cut, pills, banners) it would meet. */
const LANE_GAP_PX = 12;

/**
 * The cube's top-right corner: the stage's top-right, just under the top bar, dropping under the
 * top lane's controls if a narrow stage brings them across. A details popover is temporary, so it
 * covers the corner rather than moving the cube.
 */
function cubeCorner(root: HTMLElement): { right: number; top: number } {
  const doc = root.ownerDocument;
  const size = root.offsetWidth;
  const tools = root.querySelector<HTMLElement>("[data-ink-camera-tools]");
  const height = size + (tools?.offsetHeight ?? 0);
  const frame = currentStageFrame();
  const right = Math.max(
    (frame?.right ?? doc.documentElement.clientWidth) - EDGE_GAP_PX,
    (frame?.left ?? 0) + size + EDGE_GAP_PX,
  );
  let top = (frame?.top ?? 48) + TOP_GAP_PX;
  for (const item of doc.querySelectorAll<HTMLElement>("[data-ink-stage-top-lane] > *")) {
    const box = item.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    const overlapsX = box.right > right - size - LANE_GAP_PX && box.left < right;
    const overlapsY = box.bottom > top && box.top < top + height + LANE_GAP_PX;
    if (overlapsX && overlapsY) top = box.bottom + LANE_GAP_PX;
  }
  return { right: Math.round(right), top: Math.round(top) };
}
const CELLS = [-1, 0, 1] as const;
/** Frames the cube keeps watching after the last change before it sleeps (about 0.2 s). */
const SETTLE_FRAMES = 12;

type Player = ViewportHandle["player"];

/**
 * Calls `onDirty` whenever `player` marks itself dirty: every orbit, pan, zoom, flight, playback
 * frame and scene change goes through `markDirty`, so a cube woken by it never polls a resting
 * camera. Returns the undo; a later wrapper stacked on top keeps working, minus this cue.
 */
function onPlayerDirty(player: Player, onDirty: () => void): () => void {
  const original = player.markDirty;
  let active = true;
  const wrapped: Player["markDirty"] = function (this: Player, moving) {
    if (active) onDirty();
    return original.call(this, moving);
  };
  player.markDirty = wrapped;
  return () => {
    active = false;
    if (player.markDirty === wrapped) player.markDirty = original;
  };
}

/** What moves the cube's corner: the window and the top lane's controls. */
function layoutTargets(doc: Document): Element[] {
  const lane = doc.querySelector("[data-ink-stage-top-lane]");
  return [doc.documentElement, ...(lane ? [lane, ...lane.children] : [])];
}

/**
 * An Onshape-style view cube in the stage's top-right corner. It turns with the camera, flies to a
 * face, edge or corner when clicked, and orbits when dragged. Home, snapshots and Motion sit under
 * it.
 */
export function InkViewCube({
  viewportRef,
  onSetView,
  onOrbit,
  onResetView,
}: {
  readonly viewportRef: RefObject<ViewportHandle | null>;
  readonly onSetView: InkStageActions["setView"];
  readonly onOrbit: InkStageActions["noteOrbit"];
  readonly onResetView: () => void;
}) {
  const gt = useGT();
  const [hovered, setHovered] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  /** The primary press on the cube, the player it turns, and where it was last seen. */
  const press = useRef<{
    readonly id: number;
    readonly player: Player | null;
    x: number;
    y: number;
    dragging: boolean;
  } | null>(null);
  /** The last press was a drag, so the click the browser ends it with picks nothing. */
  const dragged = useRef(false);
  const lastPose = useRef("");
  const labels: Record<ViewCubeFaceName, string> = {
    front: gt({ context: "view cube face, short and uppercase in the UI" })`Front`,
    back: gt({ context: "view cube face, short and uppercase in the UI" })`Back`,
    left: gt({ context: "view cube face, short and uppercase in the UI" })`Left`,
    right: gt({ context: "view cube face, short and uppercase in the UI" })`Right`,
    top: gt({ context: "view cube face, short and uppercase in the UI" })`Top`,
    bottom: gt({ context: "view cube face, short and uppercase in the UI" })`Bottom`,
  };
  const viewLabels: Record<ViewCubeFaceName, string> = {
    front: gt({ context: "camera view of a 3D model" })`Front view`,
    back: gt({ context: "camera view of a 3D model" })`Back view`,
    left: gt({ context: "camera view of a 3D model" })`Left view`,
    right: gt({ context: "camera view of a 3D model" })`Right view`,
    top: gt({ context: "camera view of a 3D model" })`Top view`,
    bottom: gt({ context: "camera view of a 3D model" })`Bottom view`,
  };

  // Follows the camera while it moves, and the stage's corner as panels come and go; no React
  // render. Woken by the player's own dirty marks and by layout changes, it sleeps once both have
  // rested a few frames, so a resting scene runs no frame loop and reads no layout here.
  const followCamera = (cube: HTMLDivElement | null) => {
    const root = cube?.closest<HTMLElement>("[data-ink-view-cube]");
    if (!cube || !root) return;
    const doc = root.ownerDocument;
    const win = doc.defaultView ?? window;
    let frameId = 0;
    let idleFrames = 0;
    let placing = false;
    let corner = "";
    let disposed = false;
    let player: Player | null = null;
    let releasePlayer = () => {};
    let targets: Element[] = [];
    let stopResize = () => {};
    let laneRoot: Element | null = null;

    const wake = (layout: boolean) => {
      if (disposed) return;
      idleFrames = 0;
      if (layout) placing = true;
      if (!frameId) frameId = win.requestAnimationFrame(tick);
    };
    const wakeCamera = () => wake(false);
    const wakeLayout = () => wake(true);
    // The top lane's controls can change size, or swap in and out, without resizing the lane.
    const lane = new MutationObserver(wakeLayout);

    const watchPlayer = () => {
      const next = viewportRef.current?.player ?? null;
      if (next === player) return;
      releasePlayer();
      player = next;
      releasePlayer =
        next && typeof next.markDirty === "function" ? onPlayerDirty(next, wakeCamera) : () => {};
    };
    const watchLayout = () => {
      const next = layoutTargets(doc);
      if (next.length === targets.length && next.every((element, i) => element === targets[i]))
        return;
      stopResize();
      targets = next;
      stopResize = observeResize(targets, wakeLayout);
      const nextLane = doc.querySelector("[data-ink-stage-top-lane]");
      if (nextLane === laneRoot) return;
      lane.disconnect();
      laneRoot = nextLane;
      if (laneRoot) lane.observe(laneRoot, { childList: true, subtree: true, attributes: true });
    };

    /** Moves the cube to its corner; true when it moved. */
    const place = () => {
      const at = cubeCorner(root);
      const nextCorner = `${at.right} ${at.top}`;
      if (nextCorner === corner) return false;
      corner = nextCorner;
      root.style.right = `${doc.documentElement.clientWidth - at.right}px`;
      root.style.top = `${at.top}px`;
      return true;
    };

    /** Turns the cube to the camera; true when it turned. */
    const turn = () => {
      const camera = player?.getCameraState?.();
      if (!camera || !Number.isFinite(camera.yaw) || !Number.isFinite(camera.pitch)) return false;
      const pose = `${camera.yaw.toFixed(3)} ${camera.pitch.toFixed(3)}`;
      if (pose === lastPose.current) return false;
      lastPose.current = pose;
      // Apply the camera on each face. Rotating their common parent edge-on (e.g. Front)
      // makes Chromium skip every child during hit testing, even the visible face.
      cube.style.setProperty("--ink-cube-view", viewCubeTransform(camera.yaw, camera.pitch));
      cube.dataset.yaw = camera.yaw.toFixed(3);
      cube.dataset.pitch = camera.pitch.toFixed(3);
      // Only the faces turned toward the viewer take the keyboard and the screen reader.
      const { toEye } = cameraBasis(camera.yaw, camera.pitch);
      for (const face of VIEW_CUBE_FACES) {
        const button = cube.querySelector<HTMLElement>(
          `[data-ink-view-cube-face="${face.name}"] [data-ink-view-cube-hotspot="face"]`,
        );
        if (!button) continue;
        const facing =
          toEye[0] * face.normal[0] + toEye[1] * face.normal[1] + toEye[2] * face.normal[2] > 0.2;
        button.tabIndex = facing ? 0 : -1;
        button.ariaHidden = facing ? null : "true";
      }
      return true;
    };

    function tick() {
      frameId = 0;
      watchPlayer();
      let changed = turn();
      if (placing) {
        watchLayout();
        changed = place() || changed;
      }
      idleFrames = changed ? 0 : idleFrames + 1;
      if (idleFrames < SETTLE_FRAMES) frameId = win.requestAnimationFrame(tick);
      else placing = false;
    }

    // The top lane mounts on its own time, and the stage frame moves with panels. A viewer store
    // change can come with a new viewport to follow.
    const portals = new MutationObserver(wakeLayout);
    portals.observe(doc.body, { childList: true });
    const stopFrame = subscribeStageFrame(() => {
      place();
      wakeLayout();
    });
    const stopStore = useInkViewerStore.subscribe(wakeCamera);
    win.addEventListener("resize", wakeLayout);
    placing = true;
    tick();
    return () => {
      disposed = true;
      win.cancelAnimationFrame(frameId);
      win.removeEventListener("resize", wakeLayout);
      portals.disconnect();
      lane.disconnect();
      stopFrame();
      stopStore();
      stopResize();
      releasePlayer();
      lastPose.current = "";
    };
  };

  const endPress = () => {
    const ended = press.current;
    press.current = null;
    if (!ended?.dragging) return;
    setDragging(false);
    ended.player?.endDrag();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a drag cut short by the cube leaving the stage still lets go of the player
  useEffect(
    () => () => {
      const held = press.current;
      press.current = null;
      if (held?.dragging) held.player?.endDrag();
    },
    [],
  );
  const startPress = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary) return;
    // One pointer at a time: a touch during a mouse's press neither takes it over nor ends it.
    if (press.current && press.current.id !== event.pointerId) return;
    endPress();
    dragged.current = false;
    press.current = {
      id: event.pointerId,
      player: viewportRef.current?.player ?? null,
      x: event.clientX,
      y: event.clientY,
      dragging: false,
    };
    // The cube is small enough to leave in one move, so the press is followed from the start. What
    // was pressed takes the capture, so a click still lands on it.
    if (event.target instanceof Element) event.target.setPointerCapture(event.pointerId);
  };
  const movePress = (event: PointerEvent) => {
    const held = press.current;
    if (event.pointerId !== held?.id) return;
    // A context menu can swallow the release.
    if (!(event.buttons & 1)) {
      endPress();
      return;
    }
    const dx = event.clientX - held.x;
    const dy = event.clientY - held.y;
    if (!held.dragging && Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
    dragged.current = true;
    const player = viewportRef.current?.player ?? null;
    // A viewport that replaced the one grabbed was never this drag's to turn.
    if (player !== held.player) {
      endPress();
      return;
    }
    if (!held.dragging) {
      held.dragging = true;
      setHovered(null);
      setDragging(true);
    }
    held.x = event.clientX;
    held.y = event.clientY;
    onOrbit();
    player?.orbit(dx, dy);
  };
  const releasePress = (event: PointerEvent) => {
    if (event.pointerId === press.current?.id) endPress();
  };

  return (
    <div
      data-ink-view-cube=""
      role="group"
      aria-label={gt`View cube`}
      className="pointer-events-none fixed z-20 [-webkit-app-region:no-drag]"
      style={{ right: 16, top: 60, width: BOX, height: BOX }}
    >
      <InkCameraTools viewportRef={viewportRef} />
      <InkMotionDock />
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label={gt`Home view`}
            aria-keyshortcuts="H"
            data-ink-view-cube-home=""
            onClick={onResetView}
            className={cn(
              INK_INSET_FOCUS_RING,
              "surface-glass pointer-events-auto absolute top-full right-1/2 z-10 inline-flex size-7 cursor-pointer items-center justify-center rounded-lg rounded-r-none border border-r-0 border-border/60 text-foreground/80 shadow-xs transition-colors duration-150 ease-out hover:bg-foreground/5 hover:text-foreground [&_svg]:size-3.5",
            )}
          />
        }
        label={gt`Home view (${{ shortcut: "H" }})`}
        side="left"
      >
        <HouseIcon />
      </SharedTooltipTrigger>
      <div
        data-dragging={dragging ? "" : undefined}
        className={cn(
          "pointer-events-auto absolute inset-0 flex touch-none items-center justify-center select-none",
          dragging && "cursor-grabbing **:cursor-grabbing",
        )}
        onPointerDown={startPress}
        onPointerMove={movePress}
        onPointerUp={releasePress}
        onPointerCancel={releasePress}
        onLostPointerCapture={releasePress}
        onClickCapture={(event) => {
          // Enter and Space click with no press, so no detail, and still pick.
          if (dragged.current && event.detail > 0) event.stopPropagation();
        }}
      >
        <div
          ref={followCamera}
          data-ink-view-cube-body=""
          className="pointer-events-none absolute"
          onPointerLeave={() => setHovered(null)}
          style={{
            width: EDGE,
            height: EDGE,
            transformStyle: "preserve-3d",
          }}
        >
          {VIEW_CUBE_FACES.map((face) => (
            <CubeFace
              key={face.name}
              face={face}
              label={labels[face.name]}
              hovered={dragging ? null : hovered}
              onHover={setHovered}
              onPick={(hotspot) => onSetView(hotspot.view)}
              viewLabel={viewLabels[face.name]}
              cornerLabel={gt({ context: "camera view of a 3D model" })`Isometric view`}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function CubeFace({
  face,
  label,
  hovered,
  onHover,
  onPick,
  viewLabel,
  cornerLabel,
}: {
  readonly face: ViewCubeFace;
  readonly label: string;
  readonly hovered: string | null;
  readonly onHover: (key: string | null) => void;
  readonly onPick: (hotspot: ViewCubeHotspot) => void;
  readonly viewLabel: string;
  readonly cornerLabel: string;
}) {
  return (
    <div
      data-ink-view-cube-face={face.name}
      className="ink-view-cube-face absolute inset-0 grid overflow-hidden rounded-sm text-foreground/90"
      style={{
        transform: `var(--ink-cube-view, ${DEFAULT_VIEW}) ${viewCubeFaceTransform(face, EDGE / 2)}`,
      }}
    >
      {CELLS.map((row) =>
        CELLS.map((col) => {
          const hotspot = viewCubeHotspot(face, col, row);
          const isFace = hotspot.kind === "face";
          return (
            <button
              key={`${col},${row}`}
              type="button"
              // Faces facing the viewer take the keyboard (set as the cube turns); edges and
              // corners are pointer shortcuts.
              tabIndex={isFace ? undefined : -1}
              aria-hidden={isFace ? undefined : true}
              aria-label={isFace ? viewLabel : cornerLabel}
              data-ink-view-cube-hotspot={hotspot.kind}
              data-view-key={hotspot.key}
              data-hovered={hovered === hotspot.key ? "" : undefined}
              // Adjacent facets share a target. Clear only when leaving the cube,
              // and ignore cells moving under a stationary pointer during a snap.
              onPointerMove={(event) => {
                if (!event.buttons && hovered !== hotspot.key) onHover(hotspot.key);
              }}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible")) onHover(hotspot.key);
              }}
              onBlur={() => onHover(null)}
              onClick={() => {
                onHover(null);
                onPick(hotspot);
              }}
              className="ink-view-cube-hotspot pointer-events-auto flex min-h-0 min-w-0 cursor-pointer items-center justify-center outline-none"
            >
              {isFace ? (
                <span className="pointer-events-none text-3xs leading-none font-semibold tracking-wide uppercase select-none">
                  {label}
                </span>
              ) : null}
            </button>
          );
        }),
      )}
    </div>
  );
}
