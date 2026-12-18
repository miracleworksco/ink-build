/**
 * 3D redline markup: geometry, rendering and agent context for marks drawn over the live stage.
 *
 * Mirrors the desktop app's `ink-app-core/src/markup.rs` so a mark means the same thing in both:
 * points are height-normalized and centered on the viewport, which keeps them locked to the 3D
 * projection across DPR and width changes (the camera's vertical field of view is what is fixed).
 */

export type MarkupTool = "draw" | "arrow";
export type MarkupPoint = readonly [number, number];
export type MarkupVec3 = readonly [number, number, number];

export interface MarkupStroke {
  readonly tool: MarkupTool;
  readonly points: readonly MarkupPoint[];
}

export interface MarkupCameraPose {
  readonly eye: MarkupVec3;
  readonly target: MarkupVec3;
}

/** A part found under a stroke, with the 3D point the pick landed on when known. */
export interface MarkupHit {
  readonly part: string;
  readonly point?: MarkupVec3 | null;
}

export const MAX_STROKES = 32;
export const MAX_POINTS_PER_STROKE = 256;
export const MAX_TOTAL_POINTS = 1024;
const MIN_STEP = 0.008;
export const MAX_HITS_PER_STROKE = 5;
const MAX_PICK_SAMPLES = 5;
const MIN_ARROW_LEN = 0.015;
const ARROW_HEAD_LEN = 0.018;
const MAX_SUMMARY_PARTS = 6;
const MAX_COORD_ABS = 100;
const MAX_LABEL_CHARS = 160;

export const MARKUP_INK_COLOR = "rgba(240, 82, 72, 0.96)";
export const MARKUP_HALO_COLOR = "rgba(12, 13, 15, 0.45)";

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

/** Viewport pixel to markup coordinates, or null for a degenerate size or non-finite point. */
export function toMarkupCoord(
  x: number,
  y: number,
  width: number,
  height: number,
): MarkupPoint | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !(width > 0) || !(height > 0)) return null;
  const nx = (x - 0.5 * width) / height;
  const ny = (y - 0.5 * height) / height;
  if (Math.abs(nx) > MAX_COORD_ABS || Math.abs(ny) > MAX_COORD_ABS) return null;
  return [nx, ny];
}

export function fromMarkupCoord(pt: MarkupPoint, width: number, height: number): [number, number] {
  return [0.5 * width + pt[0] * height, 0.5 * height + pt[1] * height];
}

const MAX_OUTPUT_LONG_EDGE = 1280;

export function strokeWidthPx(height: number): number {
  return clamp(height * 0.0058, 3.2, 7.5);
}

/** Scales a captured frame so its long edge never exceeds `maxLongEdge`, keeping draft storage small. */
export function fitMarkupOutputSize(
  width: number,
  height: number,
  maxLongEdge = MAX_OUTPUT_LONG_EDGE,
): readonly [number, number] {
  if (!(width > 0) || !(height > 0)) return [1, 1];
  const longEdge = Math.max(width, height);
  if (longEdge <= maxLongEdge) return [Math.round(width), Math.round(height)];
  const scale = maxLongEdge / longEdge;
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

/** The two arrowhead wing tips in markup coordinates, or null when the arrow is too short. */
export function arrowWingsNorm(
  start: MarkupPoint,
  end: MarkupPoint,
): readonly [MarkupPoint, MarkupPoint] | null {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const len = Math.hypot(dx, dy);
  if (!Number.isFinite(len) || len < MIN_ARROW_LEN) return null;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const head = Math.min(ARROW_HEAD_LEN, len * 0.45);
  const back = head * 0.88;
  const spread = head * 0.47;
  const baseX = end[0] - ux * back;
  const baseY = end[1] - uy * back;
  return [
    [baseX + px * spread, baseY + py * spread],
    [baseX - px * spread, baseY - py * spread],
  ];
}

/**
 * Adds a pointer sample to a stroke being drawn, in place. Freehand drops samples closer than
 * `MIN_STEP` and stops at `MAX_POINTS_PER_STROKE`; an arrow keeps its start and moves its tip.
 */
export function extendMarkupStroke(
  tool: MarkupTool,
  points: MarkupPoint[],
  pt: MarkupPoint,
): boolean {
  if (tool === "arrow") {
    if (points.length <= 1) points.push(pt);
    else points[points.length - 1] = pt;
    return true;
  }
  if (points.length >= MAX_POINTS_PER_STROKE) return false;
  const last = points.at(-1);
  if (last && Math.hypot(pt[0] - last[0], pt[1] - last[1]) < MIN_STEP) return false;
  points.push(pt);
  return true;
}

/** Appends a finished stroke, evicting the oldest ones past the stroke and point budgets. */
export function commitMarkupStroke(
  strokes: readonly MarkupStroke[],
  stroke: MarkupStroke,
): readonly MarkupStroke[] {
  if (stroke.points.length === 0) return strokes;
  const next = [...strokes];
  let total = next.reduce((sum, s) => sum + s.points.length, 0);
  while (
    next.length >= MAX_STROKES ||
    (next.length > 0 && total + stroke.points.length > MAX_TOTAL_POINTS)
  ) {
    total -= next.shift()!.points.length;
  }
  next.push(stroke);
  return next;
}

function pointInPolygon(pt: MarkupPoint, poly: readonly MarkupPoint[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Viewport pixels to pick for the parts a stroke points at, most telling first: an arrow's tip
 * (with a small cross around it), a closed loop's center, then points spread along the stroke.
 */
export function samplePickCoords(
  stroke: MarkupStroke,
  width: number,
  height: number,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (stroke.points.length === 0 || !(width > 0) || !(height > 0)) return out;
  const push = ([x, y]: [number, number]) => {
    if (out.length < MAX_PICK_SAMPLES && x >= 0 && x < width && y >= 0 && y < height) {
      out.push([x, y]);
    }
  };
  const pushCross = (center: [number, number], r: number) => {
    push(center);
    for (const [ox, oy] of [
      [r, 0],
      [-r, 0],
      [0, r],
      [0, -r],
    ] as const) {
      push([center[0] + ox, center[1] + oy]);
    }
  };
  const first = stroke.points[0]!;
  const last = stroke.points.at(-1)!;
  if (stroke.tool === "arrow") {
    const target = stroke.points.length >= 2 && arrowWingsNorm(first, last) ? last : first;
    pushCross(fromMarkupCoord(target, width, height), clamp(height * 0.008, 4, 10));
    return out;
  }
  if (stroke.points.length === 1) {
    pushCross(fromMarkupCoord(first, width, height), clamp(height * 0.006, 3, 8));
    return out;
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of stroke.points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const diag = Math.hypot(maxX - minX, maxY - minY);
  const endGap = Math.hypot(last[0] - first[0], last[1] - first[1]);
  if (stroke.points.length >= 4 && diag > 0.035 && endGap <= diag * 0.45) {
    const center: MarkupPoint = [0.5 * (minX + maxX), 0.5 * (minY + maxY)];
    if (pointInPolygon(center, stroke.points)) push(fromMarkupCoord(center, width, height));
  }
  const n = stroke.points.length;
  const samples = Math.min(n, MAX_PICK_SAMPLES - out.length);
  for (let i = 0; i < samples; i++) {
    const idx = samples <= 1 ? 0 : Math.floor((i * (n - 1)) / (samples - 1));
    push(fromMarkupCoord(stroke.points[idx]!, width, height));
  }
  return out;
}

/** The slice of `CanvasRenderingContext2D` the renderer draws with. */
export type MarkupCanvasContext = Pick<
  CanvasRenderingContext2D,
  | "save"
  | "restore"
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "quadraticCurveTo"
  | "arc"
  | "stroke"
  | "fill"
  | "strokeStyle"
  | "fillStyle"
  | "lineWidth"
  | "lineCap"
  | "lineJoin"
>;

function traceStroke(
  ctx: MarkupCanvasContext,
  stroke: MarkupStroke,
  width: number,
  height: number,
): boolean {
  const pts = stroke.points.map((pt) => fromMarkupCoord(pt, width, height));
  if (pts.length < 2) return false;
  ctx.beginPath();
  if (stroke.tool === "arrow") {
    const start = pts[0]!;
    const end = pts.at(-1)!;
    ctx.moveTo(start[0], start[1]);
    ctx.lineTo(end[0], end[1]);
    const wings = arrowWingsNorm(stroke.points[0]!, stroke.points.at(-1)!);
    if (wings) {
      const [a, b] = wings.map((pt) => fromMarkupCoord(pt, width, height));
      ctx.moveTo(a![0], a![1]);
      ctx.lineTo(end[0], end[1]);
      ctx.lineTo(b![0], b![1]);
    }
    return true;
  }
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  // Quadratic midpoint smoothing: each sample is a control point between its neighbours' midpoints.
  for (let i = 1; i < pts.length - 1; i++) {
    const [cx, cy] = pts[i]!;
    const [nx, ny] = pts[i + 1]!;
    ctx.quadraticCurveTo(cx, cy, (cx + nx) / 2, (cy + ny) / 2);
  }
  const end = pts.at(-1)!;
  ctx.lineTo(end[0], end[1]);
  return true;
}

/**
 * Draws strokes over a `width` x `height` image: a soft dark halo first so the red reads on both
 * light and dark backgrounds, then the crisp signal-red ink.
 */
export function renderMarkupStrokes(
  ctx: MarkupCanvasContext,
  strokes: readonly MarkupStroke[],
  width: number,
  height: number,
): void {
  if (strokes.length === 0 || !(width > 0) || !(height > 0)) return;
  const sw = strokeWidthPx(height);
  const haloWidth = sw + clamp(sw * 0.9, 2.2, 5.0);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const [color, lineWidth] of [
    [MARKUP_HALO_COLOR, haloWidth],
    [MARKUP_INK_COLOR, sw],
  ] as const) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lineWidth;
    for (const stroke of strokes) {
      if (traceStroke(ctx, stroke, width, height)) {
        ctx.stroke();
      } else if (stroke.points.length === 1) {
        const [x, y] = fromMarkupCoord(stroke.points[0]!, width, height);
        ctx.beginPath();
        ctx.arc(x, y, sw * 0.85 + (lineWidth - sw) / 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

/** Strips control characters, brackets and quotes so a label cannot break the context line. */
export function sanitizeMarkupLabel(label: string): string {
  let out = "";
  for (const ch of label) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) out += " ";
    else if (!"[]{}\"'`<>".includes(ch)) out += ch;
  }
  out = out.replace(/\s+/g, " ").trim();
  return out.length > MAX_LABEL_CHARS ? `${out.slice(0, MAX_LABEL_CHARS - 1)}…` : out;
}

/** One decimal, no trailing zeros, never "-0" (matches the desktop's `fmt_mm`). */
export function formatMarkupMm(value: number): string {
  if (!Number.isFinite(value)) return "?";
  const text = value.toFixed(1).replace(/\.0$/, "");
  return text === "-0" ? "0" : text;
}

const formatVec = (v: MarkupVec3) => `(${v.map(formatMarkupMm).join(", ")})`;

/** "2 marks (1 freehand, 1 arrow)", "1 freehand mark", "3 arrows". */
function describeMarkupStrokes(strokes: readonly MarkupStroke[]): string {
  const n = strokes.length;
  const arrows = strokes.filter((s) => s.tool === "arrow").length;
  const freehand = n - arrows;
  if (arrows === 0) return freehand === 1 ? "1 freehand mark" : `${freehand} freehand marks`;
  if (freehand === 0) return arrows === 1 ? "1 arrow" : `${arrows} arrows`;
  return `${n} marks (${freehand} freehand, ${arrows} ${arrows === 1 ? "arrow" : "arrows"})`;
}

/** Parts hit by any stroke, first occurrence wins, de-duplicated by path. */
function uniqueMarkupHits(hitsByStroke: readonly (readonly MarkupHit[])[]): MarkupHit[] {
  const seen = new Set<string>();
  const out: MarkupHit[] = [];
  for (const hits of hitsByStroke) {
    for (const hit of hits) {
      if (seen.has(hit.part)) continue;
      seen.add(hit.part);
      out.push(hit);
    }
  }
  return out;
}

/**
 * The compact line that tells the agent what the attached image shows, e.g.
 * `[3D Markup attached: 2 marks (1 freehand, 1 arrow) over "root/yoke" at (1, 2, 3) mm; selected
 * "root/yoke"; camera eye (120, -180, 95) -> target (0, 0, 20)]`. Absent clauses are omitted.
 */
export function buildMarkupContextLine(input: {
  readonly strokes: readonly MarkupStroke[];
  readonly hitsByStroke?: readonly (readonly MarkupHit[])[];
  readonly selectedPart?: string | null;
  readonly camera?: MarkupCameraPose | null;
}): string | null {
  if (input.strokes.length === 0) return null;
  const clauses = [describeMarkupStrokes(input.strokes)];
  const hits = uniqueMarkupHits(input.hitsByStroke ?? []);
  const hitPartSet = new Set<string>();
  const parts = hits
    .map((hit) => {
      const label = sanitizeMarkupLabel(hit.part);
      if (!label) return null;
      hitPartSet.add(label);
      return hit.point ? `"${label}" at ${formatVec(hit.point)} mm` : `"${label}"`;
    })
    .filter((label): label is string => label !== null)
    .slice(0, MAX_SUMMARY_PARTS);
  if (parts.length > 0) clauses[0] = `${clauses[0]} over ${parts.join(", ")}`;
  const selected = input.selectedPart ? sanitizeMarkupLabel(input.selectedPart) : "";
  const tail: string[] = [];
  if (selected && !hitPartSet.has(selected)) tail.push(`selected "${selected}"`);
  if (input.camera) {
    tail.push(
      `camera eye ${formatVec(input.camera.eye)} -> target ${formatVec(input.camera.target)}`,
    );
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- agent spatial context
  return `[3D Markup attached: ${[clauses[0], ...tail].join("; ")}]`;
}

/** Clean, human-readable PNG filename for an attached 3D markup, e.g. `3d-markup-2-marks-yoke.png`. */
export function formatMarkupFileName(input: {
  readonly strokes: readonly MarkupStroke[];
  readonly hitsByStroke?: readonly (readonly MarkupHit[])[];
  readonly selectedPart?: string | null;
}): string {
  const n = input.strokes.length;
  const countSlug = n === 1 ? "1-mark" : `${n}-marks`;
  const primaryPart =
    uniqueMarkupHits(input.hitsByStroke ?? [])[0]?.part ?? input.selectedPart ?? null;
  const partSlug = primaryPart
    ? shortPartName(primaryPart)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 32)
    : "";
  return partSlug ? `3d-markup-${countSlug}-${partSlug}.png` : `3d-markup-${countSlug}.png`;
}

/** True when the camera moved enough that marks no longer sit over what they were drawn on. */
export function cameraPoseMoved(a: MarkupCameraPose, b: MarkupCameraPose): boolean {
  const scale = Math.max(
    1,
    Math.hypot(a.eye[0] - a.target[0], a.eye[1] - a.target[1], a.eye[2] - a.target[2]),
  );
  const tolerance = 1e-3 * scale;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(a.eye[i]! - b.eye[i]!) > tolerance) return true;
    if (Math.abs(a.target[i]! - b.target[i]!) > tolerance) return true;
  }
  return false;
}

/** A slash command must stay first in the prompt, so no spatial context goes in front of it. */
function startsWithCommand(prompt: string): boolean {
  return prompt.trimStart().startsWith("/");
}

/** The prompt with `line` on its own first line, unless it is already there or would break a command. */
export function withSpatialContext(prompt: string, line: string): string {
  if (prompt.includes(line) || startsWithCommand(prompt)) return prompt;
  const body = prompt.replace(/^\s+/, "");
  return body.length > 0 ? `${line}\n${body}` : line;
}

/**
 * The prompt prefixed with the part picked in 3D, so "this" has a referent; null when there is
 * nothing to say (empty prompt, a command, or the part is already named).
 */
export function promptWithSelectedPart(prompt: string, part: string): string | null {
  const label = sanitizeMarkupLabel(part);
  if (!label || prompt.trim().length === 0 || startsWithCommand(prompt)) return null;
  if (prompt.includes(part) || prompt.includes(label) || prompt.includes("[Selected in 3D:")) {
    return null;
  }
  return withSpatialContext(prompt, `[Selected in 3D: part "${label}"]`);
}

/** The last path segment of a part path, for a compact label (the full path goes in a tooltip). */
export function shortPartName(part: string): string {
  const segments = part.split("/").filter((segment) => segment.length > 0);
  return segments.at(-1) ?? part;
}
