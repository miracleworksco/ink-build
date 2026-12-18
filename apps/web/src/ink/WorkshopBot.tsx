import { useId, useLayoutEffect, useRef } from "react";

import { useRenderedAppearance } from "../hooks/useTheme";
import {
  drawWorkshopBot,
  workshopBotPalette,
  WORKSHOP_BOT_SIZE,
  type WorkshopBotCharacter,
  type WorkshopBotSide,
} from "./workshopBotArt";

export { WORKSHOP_BOT_SIZE } from "./workshopBotArt";

/** How long the bot moves after it mounts. It then holds the gesture's last pose and never redraws. */
export const WORKSHOP_BOT_GESTURE_MS = 1000;

/** The study's own frame pacing: smooth enough for a one-second move, half the main-thread work of 60 fps. */
const FRAME_MS = 33;

interface WorkshopBotProps {
  readonly character: WorkshopBotCharacter;
  readonly accent: string;
  /** Where the bot sits relative to what it points at: a bot on the left faces and reaches right. */
  readonly side: WorkshopBotSide;
  /** Skip the gesture and draw its resting pose at once. */
  readonly reducedMotion: boolean;
  /** Distance from the facing edge of the box to the indicated pixel. */
  readonly leader: number;
}

/**
 * One workshop bot in a transparent 96 px box. It makes one short gesture toward `side`'s target
 * when it mounts, then rests; remount it (for example with a new `key`) to gesture again. Theme,
 * accent and side changes redraw the current pose without replaying the move.
 */
export function WorkshopBot({ character, accent, side, reducedMotion, leader }: WorkshopBotProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lineId = useId();
  const line = useRef<SVGLineElement>(null);
  const startedAt = useRef<number | null>(null);
  const dark = useRenderedAppearance() === "dark";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paints the canvas, an external surface React does not draw
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const pixels = Math.round(
      WORKSHOP_BOT_SIZE * Math.min(2, Math.max(1, window.devicePixelRatio || 1)),
    );
    if (canvas.width !== pixels) {
      canvas.width = pixels;
      canvas.height = pixels;
    }
    if (reducedMotion) startedAt.current = Number.NEGATIVE_INFINITY;
    let frame = 0;
    let drawnAt = Number.NEGATIVE_INFINITY;
    const step = (now: number) => {
      if (startedAt.current === null) startedAt.current = now;
      const gesture = Math.min(1, (now - startedAt.current) / WORKSHOP_BOT_GESTURE_MS);
      if (gesture === 1 || now - drawnAt >= FRAME_MS) {
        drawnAt = now;
        const image = drawWorkshopBot({ character, accent, side, dark, gesture, pixels });
        // Use the tool projection from this very frame, including the mirrored poses.
        if (line.current) {
          line.current.setAttribute("x1", String((image.tip[0] * WORKSHOP_BOT_SIZE) / pixels));
          line.current.setAttribute("y1", String((image.tip[1] * WORKSHOP_BOT_SIZE) / pixels));
        }
        context.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
      }
      if (gesture < 1) frame = requestAnimationFrame(step);
    };
    step(performance.now());
    return () => cancelAnimationFrame(frame);
  }, [character, accent, side, dark, reducedMotion]);

  const target = side === "left" ? WORKSHOP_BOT_SIZE + leader : -leader;
  const mid = WORKSHOP_BOT_SIZE / 2;
  return (
    <>
      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0 overflow-visible"
        width={WORKSHOP_BOT_SIZE}
        height={WORKSHOP_BOT_SIZE}
        style={{ color: `rgb(${workshopBotPalette(accent, dark).accent.join(" ")})` }}
      >
        <defs>
          <line id={lineId} ref={line} x2={target} y2={mid} />
        </defs>
        <use href={`#${lineId}`} stroke="var(--background)" strokeWidth={3.5} />
        <use href={`#${lineId}`} stroke="currentColor" strokeWidth={1.5} />
        <circle
          cx={target}
          cy={mid}
          r={3.5}
          fill="currentColor"
          stroke="var(--background)"
          strokeWidth={1.5}
        />
      </svg>
      <canvas
        ref={canvasRef}
        aria-hidden
        data-workshop-bot={character}
        className="pointer-events-none relative shrink-0"
        style={{ width: WORKSHOP_BOT_SIZE, height: WORKSHOP_BOT_SIZE }}
      />
    </>
  );
}
