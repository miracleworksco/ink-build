// oxlint-disable shadcn/no-raw-colors -- Printer finishes, glass and chamber light are part of the illustration.
import { useId, useState } from "react";
import { cn } from "../../lib/utils";
import type { Printer } from "./useInkPrinters";
import a1 from "./assets/a1.png";
import a1Mini from "./assets/a1-mini.png";
import h2c from "./assets/h2c.png";
import h2d from "./assets/h2d.png";
import h2s from "./assets/h2s.png";
import h3c from "./assets/h3c.png";
import p1p from "./assets/p1p.png";
import p1s from "./assets/p1s.png";
import p2s from "./assets/p2s.png";
import x1 from "./assets/x1.png";
import x1c from "./assets/x1c.png";
import x1e from "./assets/x1e.png";
import x2d from "./assets/x2d.png";

/** Bambu Lab's own transparent product renders, from its slicer printer profiles (180 px). */
const photos: Partial<Record<Printer["model"], string>> = {
  X1C: x1c,
  X1: x1,
  X1E: x1e,
  P1S: p1s,
  P1P: p1p,
  P2S: p2s,
  A1: a1,
  "A1 Mini": a1Mini,
  H2D: h2d,
  H2C: h2c,
  H2S: h2s,
  H3C: h3c,
  X2D: x2d,
};

/** Body finishes: X-series carbon, P-series graphite, H-series and A-series silver. */
const finishes = {
  carbon: { face: ["#41464d", "#16191c"], side: ["#2c3036", "#0f1113"], top: "#565c64" },
  graphite: { face: ["#5d636b", "#2a2e33"], side: ["#40454b", "#1b1e21"], top: "#6e747c" },
  silver: { face: ["#fdfdfd", "#cdd2d6"], side: ["#c2c7cb", "#8e959b"], top: "#eceef0" },
} as const;
type Finish = keyof typeof finishes;

interface Shape {
  /** Front face. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Depth: how far the back corners sit right and up of the front ones. */
  dx: number;
  dy: number;
}
const standard: Shape = { x: 14, y: 22, w: 58, h: 66, dx: 18, dy: -11 };
const wide: Shape = { x: 7, y: 26, w: 74, h: 62, dx: 16, dy: -10 };

/** A quadrilateral pulled toward its centre, for lids and panels set inside a frame. */
function inset(points: [number, number][], by: number) {
  const cx = points.reduce((sum, [x]) => sum + x, 0) / points.length;
  const cy = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
  return "M" + points.map(([x, y]) => `${x + (cx - x) * by} ${y + (cy - y) * by}`).join("L") + "Z";
}

function Toolhead({
  x,
  y,
  active,
  light,
}: {
  x: number;
  y: number;
  active: boolean;
  light: boolean;
}) {
  return (
    <g>
      <rect
        x={x - 5.5}
        y={y - 5}
        width="11"
        height="11"
        rx="2"
        fill={light ? "#dfe3e6" : "#2b3035"}
      />
      <rect
        x={x - 5.5}
        y={y - 5}
        width="11"
        height="2.2"
        rx="1.1"
        fill={light ? "#fff" : "#4a5057"}
      />
      <circle cx={x} cy={y + 0.8} r="3" fill={light ? "#7d868d" : "#14171a"} />
      <circle cx={x} cy={y + 0.8} r="1.2" fill={light ? "#c4cacf" : "#3b4248"} />
      <path d={`M${x - 1.6} ${y + 6}h3.2l-1.6 2.6z`} fill="#c9a46a" />
      {active && <circle cx={x} cy={y + 9} r="1.6" fill="#ff9a3c" opacity=".85" />}
    </g>
  );
}

/** Gantry, toolheads, bed and (while printing) a part taking shape. */
function Chamber({
  x,
  y,
  w,
  h,
  active,
  dual,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  active: boolean;
  dual: boolean;
}) {
  const rail = y + h * 0.3;
  const bed = y + h * 0.8;
  const head = x + w * (dual ? 0.38 : 0.44);
  return (
    <g>
      <path
        d={`M${x + 3} ${y + 2}V${bed}M${x + w - 3} ${y + 2}V${bed}`}
        stroke="#59626a"
        strokeWidth=".9"
      />
      <rect x={x + 1.5} y={rail - 1.2} width={w - 3} height="2.4" rx="1" fill="#8b959c" />
      <path d={`M${x + 2} ${rail - 0.8}H${x + w - 2}`} stroke="#cdd4d8" strokeWidth=".5" />
      <path
        d={`M${x + 6} ${bed}H${x + w - 6}L${x + w - 2} ${bed + 4.5}H${x + 2}Z`}
        fill="#b09062"
      />
      <path d={`M${x + 2} ${bed + 4.5}H${x + w - 2}`} stroke="#0a0c0e" strokeWidth="1.8" />
      {active && (
        <path
          d={`M${head - 4} ${bed + 2.5}V${bed - 2}q4 -3 8 0V${bed + 2.5}Z`}
          fill="#4f9df7"
          opacity=".9"
        />
      )}
      <Toolhead x={head} y={rail + 2} active={active} light />
      {dual && <Toolhead x={head + 13} y={rail + 2} active={false} light />}
    </g>
  );
}

function Enclosed({
  id,
  finish,
  shape,
  active,
  dual = false,
  glassLid = true,
  screen,
}: {
  id: string;
  finish: Finish;
  shape: Shape;
  active: boolean;
  dual?: boolean;
  glassLid?: boolean;
  screen: "wide" | "small" | "right";
}) {
  const { x, y, w, h, dx, dy } = shape;
  const right = x + w;
  const bottom = y + h;
  const light = finish === "silver";
  const top: [number, number][] = [
    [x, y],
    [x + dx, y + dy],
    [right + dx, y + dy],
    [right, y],
  ];
  const door = { x: x + 3.5, y: y + 9, w: w - 7, h: h - 13 };
  const screenX = screen === "right" ? right - 21 : x + 4;
  return (
    <g>
      <path
        d={`M${right} ${y}L${right + dx} ${y + dy}V${bottom + dy}L${right} ${bottom}Z`}
        fill={`url(#${id}side)`}
      />
      <path
        d={`M${right + 3} ${y + 6}L${right + dx - 3} ${y + dy + 6}`}
        stroke={light ? "#fff" : "#fff"}
        strokeOpacity={light ? 0.5 : 0.08}
      />
      <path d={"M" + top.map((p) => p.join(" ")).join("L") + "Z"} fill={finishes[finish].top} />
      {glassLid && (
        <path
          d={inset(top, 0.2)}
          fill={`url(#${id}glass)`}
          stroke="#0b0d0f"
          strokeOpacity=".5"
          strokeWidth=".5"
        />
      )}
      <rect x={x} y={y} width={w} height={h} rx="2.5" fill={`url(#${id}face)`} />
      <rect x={door.x} y={door.y} width={door.w} height={door.h} rx="1.5" fill="#0d1114" />
      <g clipPath={`url(#${id}door)`}>
        <rect x={door.x} y={door.y} width={door.w} height={door.h} fill={`url(#${id}wall)`} />
        {active && (
          <rect x={door.x} y={door.y} width={door.w} height={door.h} fill={`url(#${id}lamp)`} />
        )}
        <Chamber {...door} active={active} dual={dual} />
        <path
          d={`M${door.x} ${door.y + door.h * 0.62}L${door.x + door.w * 0.62} ${door.y}H${door.x + door.w * 0.86}L${door.x} ${door.y + door.h * 0.92}Z`}
          fill="#fff"
          opacity=".07"
        />
      </g>
      <rect
        x={door.x}
        y={door.y}
        width={door.w}
        height={door.h}
        rx="1.5"
        fill="none"
        stroke="#06080a"
        strokeOpacity=".7"
        strokeWidth=".8"
      />
      <rect
        x={right - 6.2}
        y={y + h * 0.42}
        width="1.6"
        height="14"
        rx=".8"
        fill={light ? "#9aa2a8" : "#6c737b"}
      />
      {screen === "small" ? (
        <g>
          <rect x={screenX} y={y + 2.4} width="10" height="4.6" rx=".9" fill="#090c0e" />
          <circle cx={screenX + 13} cy={y + 4.7} r=".9" fill="#7a828a" />
          <circle cx={screenX + 16} cy={y + 4.7} r=".9" fill="#7a828a" />
          <path d={`M${screenX + 1.6} ${y + 4.7}h5`} stroke="#6fe0b0" strokeWidth=".9" />
        </g>
      ) : (
        <g>
          <rect
            x={screenX}
            y={y + 1.8}
            width="17"
            height="5.6"
            rx="1"
            fill="#080a0c"
            stroke={light ? "#9aa2a8" : "#000"}
            strokeWidth=".4"
          />
          <path
            d={`M${screenX + 2} ${y + 3.8}h7M${screenX + 2} ${y + 5.5}h4`}
            stroke="#7fe3b8"
            strokeWidth=".8"
          />
          <rect x={screenX + 11.5} y={y + 3.2} width="3.5" height="2.8" rx=".5" fill="#3a8fea" />
        </g>
      )}
      <path
        d={`M${x + 1.5} ${y + 0.3}H${right - 1.5}L${right + dx - 1} ${y + dy + 0.3}`}
        fill="none"
        stroke="#fff"
        strokeOpacity={light ? 1 : 0.22}
        strokeWidth=".6"
      />
      <path
        d={`M${x + 4} ${bottom}h8M${right - 12} ${bottom}h8`}
        stroke="#111416"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </g>
  );
}

/** P1P: the same CoreXY frame with no panels, so its gantry and bed sit in the open. */
function OpenFrame({ id, active }: { id: string; active: boolean }) {
  const { x, y, w, h, dx, dy } = standard;
  const right = x + w;
  const bottom = y + h;
  const post = "#3a3f45";
  return (
    <g>
      <path
        d={`M${x + dx} ${y + dy}H${right + dx}V${bottom + dy - 10}H${x + dx}Z`}
        fill="#000"
        opacity=".06"
      />
      <path
        d={`M${x + dx + 1} ${y + dy}V${bottom + dy - 9}M${right + dx - 1} ${y + dy}V${bottom + dy}`}
        stroke="#4a5057"
        strokeWidth="2.4"
      />
      <path
        d={`M${x} ${y}L${x + dx} ${y + dy}H${right + dx}L${right} ${y}`}
        fill="none"
        stroke="#575d65"
        strokeWidth="2.6"
        strokeLinejoin="round"
      />
      <path
        d={`M${right} ${bottom}L${right + dx} ${bottom + dy}V${bottom + dy - 12}L${right} ${bottom - 12}Z`}
        fill={`url(#${id}side)`}
      />
      <Chamber x={x + 3} y={y + 4} w={w - 6} h={h - 14} active={active} dual={false} />
      <rect x={x} y={bottom - 12} width={w} height="12" rx="1.5" fill={`url(#${id}face)`} />
      <rect x={x + 4} y={bottom - 8.5} width="10" height="4.6" rx=".9" fill="#090c0e" />
      <path d={`M${x + 5.6} ${bottom - 6.2}h5`} stroke="#6fe0b0" strokeWidth=".9" />
      <path
        d={`M${x + 1.5} ${y}V${bottom - 12}M${right - 1.5} ${y}V${bottom - 12}M${x} ${y + 1.4}H${right}`}
        stroke={post}
        strokeWidth="3"
      />
      <path
        d={`M${x + 0.8} ${y}V${bottom - 12}M${x} ${y + 0.6}H${right}`}
        stroke="#fff"
        strokeOpacity=".2"
        strokeWidth=".6"
      />
      <path
        d={`M${x + 4} ${bottom}h8M${right - 12} ${bottom}h8`}
        stroke="#111416"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </g>
  );
}

/** Voron: a black extrusion cube joined by red printed corners, our own drawing of the style. */
function Voron({ id, active }: { id: string; active: boolean }) {
  const { x, y, w, h, dx, dy } = standard;
  const right = x + w;
  const bottom = y + h;
  return (
    <g>
      <Enclosed id={id} finish="carbon" shape={standard} active={active} screen="small" />
      <path
        d={`M${x + 1.4} ${y + 9}V${y + 1.4}H${x + 9}M${right - 9} ${y + 1.4}H${right - 1.4}V${y + 9}M${x + 1.4} ${bottom - 9}V${bottom - 1.4}H${x + 9}M${right - 9} ${bottom - 1.4}H${right - 1.4}V${bottom - 9}M${right + dx - 7} ${y + dy + 1}H${right + dx - 1}V${y + dy + 7}`}
        fill="none"
        stroke="#e03c31"
        strokeWidth="2.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </g>
  );
}

/** A1 and A1 mini: bed slingers with an arch (A1) or a single column (mini). */
function BedSlinger({ id, mini, active }: { id: string; mini: boolean; active: boolean }) {
  const head = mini ? 42 : 46;
  return (
    <g strokeLinejoin="round">
      <path
        d={`M${head + 4} 34Q${head + 6} 6 ${mini ? 80 : 84} 14`}
        fill="none"
        stroke="#9aa3aa"
        strokeWidth="1.3"
      />
      {mini ? (
        <g>
          <rect x="70" y="12" width="7" height="66" rx="1.5" fill={`url(#${id}face)`} />
          <path d="M77 13L81 10.5V75.5L77 78Z" fill={`url(#${id}side)`} />
          <rect x="69" y="10" width="9" height="4" rx="1.5" fill="#2a2e33" />
        </g>
      ) : (
        <g>
          <path d="M20 78V15H80V78" fill="none" stroke="#7c858c" strokeWidth="8" />
          <path d="M19 78V14H79V78" fill="none" stroke={`url(#${id}face)`} strokeWidth="6.5" />
          <path d="M16 11H82" stroke="#2a2e33" strokeWidth="3" strokeLinecap="round" />
        </g>
      )}
      <rect x={mini ? 16 : 12} y="38" width={mini ? 56 : 72} height="4.4" rx="1.4" fill="#454b52" />
      <path d={`M${mini ? 17 : 13} 38.8H${mini ? 71 : 83}`} stroke="#c7ced3" strokeWidth=".7" />
      <path d="M10 74L28 63H86L94 74V86L80 91H11Z" fill={`url(#${id}face)`} />
      <path d="M11 81H80L94 75V86L80 91H11Z" fill="#202429" />
      <path d="M10 74L27 61H84L70 74Z" fill="#b09062" />
      <path d="M10 74H70L84 61" fill="none" stroke="#14171a" strokeWidth="1.6" />
      {active && <path d={`M${head - 6} 69V63q5 -4 10 0V69Z`} fill="#4f9df7" opacity=".9" />}
      <Toolhead x={head} y={44} active={active} light />
      <rect
        x="72"
        y="68"
        width="19"
        height="12"
        rx="2.4"
        fill="#16191c"
        stroke="#aeb6bc"
        strokeWidth="1.2"
      />
      <path d="M75.5 72h8m-8 3h5" stroke="#6fe0b0" strokeWidth=".9" />
    </g>
  );
}

/** Prusa MINI: one Z tower on the left, an arm out over the bed, and Prusa's orange plastics. */
function PrusaMini({ id, active }: { id: string; active: boolean }) {
  const orange = "#fa6831";
  return (
    <g strokeLinejoin="round">
      <path
        d="M24 22C30 4 52 8 55 36"
        fill="none"
        stroke="#d6dade"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <rect x="18" y="14" width="9" height="66" rx="1.5" fill={`url(#${id}face)`} />
      <path d="M27 14L31 11.5V77L27 80Z" fill={`url(#${id}side)`} />
      <rect x="16.5" y="10" width="13" height="7" rx="1.8" fill={orange} />
      <path d="M28 40.5H90M28 45H90" stroke="#b9c1c7" strokeWidth="1.5" />
      <rect x="15.5" y="36" width="15" height="13" rx="2" fill={orange} />
      <rect x="87" y="37.5" width="7" height="10" rx="1.8" fill={orange} />
      <path d="M32 70L42 61H92L86 70Z" fill="#c9a24b" />
      <path d="M32 70H86L92 61" fill="none" stroke="#14171a" strokeWidth="1.6" />
      <path d="M12 80H34V74H88V86L83 91H12Z" fill={`url(#${id}face)`} />
      <rect x="60" y="77" width="26" height="12" rx="2" fill={orange} />
      <rect x="63" y="79" width="14" height="8" rx="1" fill="#10181d" />
      <path d="M65 81.5h8m-8 2.6h5" stroke="#9fd8ff" strokeWidth=".9" />
      <circle cx="81.5" cy="83" r="2.2" fill="#2a2e33" />
      {active && <path d="M50 66V60q5 -4 10 0V66Z" fill="#4f9df7" opacity=".9" />}
      <Toolhead x={55} y={42} active={active} light={false} />
    </g>
  );
}

/**
 * A printer's product photo where Ink Build has one, with a warm chamber glow while printing. Falls
 * back to the drawn illustration.
 */
export function InkPrinterArt({
  model,
  active = false,
  className = "size-14",
}: {
  model: Printer["model"];
  active?: boolean;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const src = photos[model];
  if (!src || broken) return <Illustration model={model} active={active} className={className} />;
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      draggable={false}
      decoding="async"
      data-model={model}
      onError={() => setBroken(true)}
      className={cn(
        "object-contain select-none",
        active ? "drop-shadow-md drop-shadow-amber-400/50" : "drop-shadow-sm",
        className,
      )}
    />
  );
}

/**
 * Printers as three-quarter product illustrations: carbon, graphite or silver bodies,
 * glass doors and lids, a lit chamber with a part on the bed while printing.
 */
function Illustration({
  model,
  active = false,
  className = "size-14",
}: {
  model: Printer["model"];
  active?: boolean;
  className?: string;
}) {
  const id = "ink-printer" + useId().replace(/[^\w-]/g, "");
  const broad = model.startsWith("H") || model === "X2D";
  // Voron's frames are black extrusion.
  const finish: Finish =
    model.startsWith("X") || model.startsWith("Voron")
      ? "carbon"
      : model.startsWith("P") || model === "Klipper"
        ? "graphite"
        : "silver";
  const { face, side } = finishes[finish];
  return (
    <svg viewBox="0 0 108 100" className={className} aria-hidden>
      <defs>
        <linearGradient id={id + "face"} x1="0" y1="0" x2=".35" y2="1">
          <stop stopColor={face[0]} />
          <stop offset="1" stopColor={face[1]} />
        </linearGradient>
        <linearGradient id={id + "side"} x2=".2" y2="1">
          <stop stopColor={side[0]} />
          <stop offset="1" stopColor={side[1]} />
        </linearGradient>
        <linearGradient id={id + "wall"} x2="0" y2="1">
          <stop stopColor="#273037" />
          <stop offset="1" stopColor="#0c0f12" />
        </linearGradient>
        <linearGradient id={id + "glass"} x2="1" y2="1">
          <stop stopColor="#5d6d77" stopOpacity=".9" />
          <stop offset=".55" stopColor="#1d262c" stopOpacity=".95" />
          <stop offset="1" stopColor="#0d1215" />
        </linearGradient>
        <radialGradient id={id + "lamp"} cx=".5" cy="0" r="1">
          <stop stopColor="#fff4dc" stopOpacity=".55" />
          <stop offset=".7" stopColor="#ffe9c2" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id + "shadow"}>
          <stop stopOpacity=".32" />
          <stop offset="1" stopOpacity="0" />
        </radialGradient>
        <clipPath id={id + "door"}>
          {broad ? (
            <rect
              x={wide.x + 3.5}
              y={wide.y + 9}
              width={wide.w - 7}
              height={wide.h - 13}
              rx="1.5"
            />
          ) : (
            <rect
              x={standard.x + 3.5}
              y={standard.y + 9}
              width={standard.w - 7}
              height={standard.h - 13}
              rx="1.5"
            />
          )}
        </clipPath>
      </defs>
      <ellipse cx="54" cy="91" rx="50" ry="6" fill={`url(#${id}shadow)`} />
      {model === "A1" || model === "A1 Mini" ? (
        <BedSlinger id={id} mini={model === "A1 Mini"} active={active} />
      ) : model === "Prusa MINI" ? (
        <PrusaMini id={id} active={active} />
      ) : model === "Prusa MK4S" ? (
        <BedSlinger id={id} mini={false} active={active} />
      ) : model === "P1P" || model === "Klipper" ? (
        <OpenFrame id={id} active={active} />
      ) : model.startsWith("Voron") ? (
        <Voron id={id} active={active} />
      ) : broad ? (
        <Enclosed id={id} finish={finish} shape={wide} active={active} dual screen="right" />
      ) : (
        <Enclosed
          id={id}
          finish={finish}
          shape={standard}
          active={active}
          screen={model.startsWith("X1") ? "wide" : "small"}
        />
      )}
    </svg>
  );
}
