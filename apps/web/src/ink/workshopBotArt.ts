import type { WORKSHOP_MARKS } from "./workshopMarks";

/**
 * The Workshop crew, drawn with the 3D study's pen renderer: a small
 * software rasterizer that fills soft-shaded solids into a depth buffer, then inks every contour
 * where one part meets another. It draws into a plain pixel buffer, so it needs no GPU context and
 * never touches the model, its scene or its exports.
 */

export type WorkshopBotCharacter = (typeof WORKSHOP_MARKS)[number]["name"];
export type WorkshopBotSide = "left" | "right";

/** Edge of the square box the bot is fitted to, in CSS pixels. */
export const WORKSHOP_BOT_SIZE = 96;

type V3 = readonly [number, number, number];
type Rgb = readonly [number, number, number];
type Frame = (point: V3) => V3;

const TAU = Math.PI * 2;
const { abs, ceil, cos, floor, max, min, pow, round, sign, sin, sqrt } = Math;

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (v: V3, f: number): V3 => [v[0] * f, v[1] * f, v[2] * f];
const unit = (v: V3): V3 => mul(v, 1 / (Math.hypot(v[0], v[1], v[2]) || 1));
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const world: Frame = (p) => p;
const sp = (a: number, e: number) => sign(a) * pow(abs(a), e);

/** A child frame: offset, then roll about z, yaw about y and pitch about x, as in the study. */
function transform(
  parent: Frame,
  x: number,
  y: number,
  z: number,
  roll = 0,
  yaw = 0,
  pitch = 0,
): Frame {
  const c = cos(roll);
  const s = sin(roll);
  const u = cos(yaw);
  const v = sin(yaw);
  const j = cos(pitch);
  const k = sin(pitch);
  return ([X, Y, Z]) => {
    const b = Y * j + Z * k;
    const d = Z * j - Y * k;
    const a = X * u + d * v;
    return parent([x + a * c - b * s, y + b * c + a * s, z + d * u - X * v]);
  };
}

function parseColor(value: string): Rgb | null {
  const text = value.trim();
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(text)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;
    return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16)) as unknown as Rgb;
  }
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(text);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

const blend = (a: Rgb, b: Rgb, t: number): Rgb =>
  [0, 1, 2].map((i) => round(a[i]! + (b[i]! - a[i]!) * t)) as unknown as Rgb;

function luminance([r, g, b]: Rgb) {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(a: Rgb, b: Rgb) {
  const [hi, lo] = [luminance(a), luminance(b)].toSorted((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

interface Palette {
  readonly ink: Rgb;
  readonly paper: Rgb;
  readonly shade: Rgb;
  readonly accent: Rgb;
  readonly dark: boolean;
}

/** Shared by the stage and the pen contrast check. */
export function stageBackdropColor(resolvedTheme: string) {
  return resolvedTheme === "dark" ? "#101216" : "#f2f3f5";
}

/** Adjust accents to 3:1 contrast with the stage. Unrecognized colors use monochrome. */
export function workshopBotPalette(accent: string, dark: boolean): Palette {
  const ink = parseColor(dark ? "#eeeae3" : "#1b2122")!;
  const paper = parseColor(dark ? "#222528" : "#fffef8")!;
  const shade = parseColor(dark ? "#525357" : "#c6cccd")!;
  // Sidebar pens are CSS light-dark() pairs of hex values. Resolve the preview theme too.
  const pair = /^light-dark\(\s*(#[\da-f]+)\s*,\s*(#[\da-f]+)\s*\)$/i.exec(accent);
  const pen = pair?.[dark ? 2 : 1] ?? accent;
  let color = parseColor(pen) ?? ink;
  const backdrop = parseColor(stageBackdropColor(dark ? "dark" : "light"))!;
  const toward: Rgb = dark ? [255, 255, 255] : [0, 0, 0];
  for (let step = 0; step < 10 && contrast(color, backdrop) < 3; step++) {
    color = blend(color, toward, 0.15);
  }
  return { ink, paper, shade, accent: color, dark };
}

interface Material {
  readonly lit: Rgb;
  readonly shadow: Rgb;
  /** Flat pens skip the soft shading pass that rounds the ivory bodies. */
  readonly flat: boolean;
  readonly edge: Rgb | null;
}

/** Where a bot sits in its square box: the study's camera, then a fit around everything it does. */
interface Framing {
  readonly azimuth: number;
  /** Center and edge of the box in the camera plane, in study units. */
  readonly cx: number;
  readonly cy: number;
  readonly span: number;
}

const ELEVATION = 0.19;

/**
 * Camera angles are the study's turn for each bot. Each box is the union of every frame of the
 * gesture, made square with a small margin and no tighter than 136 study units, so the smallest
 * bots are not blown up past their siblings. The fit test fails if a pose leaves its box.
 */
const FRAMING: Record<WorkshopBotCharacter, Framing> = {
  Pivot: { azimuth: -0.3, cx: 11, cy: 4.5, span: 154 },
  Pulse: { azimuth: 0.48, cx: 16.8, cy: 1.5, span: 165.5 },
  Patch: { azimuth: 0.32, cx: 16, cy: 5.5, span: 180 },
  Hoist: { azimuth: 0.38, cx: 0.2, cy: -3.5, span: 136 },
  Pinch: { azimuth: 0.34, cx: 4.2, cy: 3, span: 136 },
  Scribe: { azimuth: 0.36, cx: 0.2, cy: -1.2, span: 136 },
  Nib: { azimuth: 0.23, cx: 2, cy: -4, span: 140 },
  Rover: { azimuth: 0.23, cx: 0, cy: -6, span: 136 },
  Loupe: { azimuth: 0.23, cx: 0, cy: -4, span: 148 },
  Zip: { azimuth: 0.23, cx: 2, cy: 0, span: 150 },
  Spool: { azimuth: 0.23, cx: 2, cy: 0, span: 150 },
  Vane: { azimuth: 0.23, cx: 2, cy: 6, span: 162 },
  Bit: { azimuth: 0.23, cx: 0, cy: -2, span: 150 },
  Hug: { azimuth: 0.23, cx: 0, cy: 4, span: 146 },
  Chip: { azimuth: 0.23, cx: 0, cy: -12, span: 156 },
  Snip: { azimuth: 0.23, cx: 0, cy: 0, span: 149 },
  Tick: { azimuth: 0.23, cx: 4, cy: 1, span: 154 },
  Tap: { azimuth: 0.23, cx: -6, cy: -4, span: 170 },
};

interface WorkshopBotDrawing {
  readonly character: WorkshopBotCharacter;
  readonly accent: string;
  readonly side: WorkshopBotSide;
  readonly dark: boolean;
  /** 0 is the bot before it moves, 1 the end of its gesture, where it then rests. */
  readonly gesture: number;
  /** Output edge in device pixels. */
  readonly pixels: number;
}

interface WorkshopBotImage {
  /** Straight-alpha RGBA, ready for `ImageData`. */
  readonly data: Uint8ClampedArray<ArrayBuffer>;
  readonly width: number;
  readonly height: number;
  /** Where the gesture ends, in output pixels. */
  readonly tip: readonly [number, number];
}

/** The study's gesture runs to the top of one cosine swing, which is where its bots hold. */
const GESTURE_PEAK = Math.PI / 1.78;

class PenRaster {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly depth: Float32Array;
  readonly bits: Uint16Array;
  readonly light: Float32Array;
  readonly materials: Material[] = [];
  readonly palette: Palette;
  readonly mirror: boolean;
  private readonly project: (point: V3) => V3;

  constructor(size: number, framing: Framing, palette: Palette, mirror: boolean) {
    this.width = size;
    this.height = size;
    this.palette = palette;
    this.mirror = mirror;
    this.scale = size / framing.span;
    const area = size * size;
    this.depth = new Float32Array(area).fill(-10000);
    this.bits = new Uint16Array(area);
    this.light = new Float32Array(area);
    this.materials.push({ lit: palette.ink, shadow: palette.ink, flat: true, edge: null });
    const pc = cos(ELEVATION);
    const ps = sin(ELEVATION);
    const ca = cos(framing.azimuth);
    const sa = sin(framing.azimuth);
    const scale = this.scale;
    const ox = size / 2 - framing.cx * scale;
    const oy = size / 2 - framing.cy * scale;
    this.project = ([x, y, z]) => {
      const dep = z * ca - x * sa;
      const sx = (x * ca + z * sa) * scale + ox;
      return [mirror ? size - sx : sx, (y * pc + dep * ps) * scale + oy, dep * pc - y * ps];
    };
  }

  lens(point: V3): V3 {
    return this.project(point);
  }

  mat(
    surface: "ivory" | "ink" | "accent" | "wash" | "soft" = "ivory",
    edge: "ink" | "accent" | null = "ink",
  ) {
    const { ink, paper, accent, shade, dark } = this.palette;
    const color =
      surface === "ink"
        ? ink
        : surface === "accent"
          ? accent
          : surface === "wash"
            ? blend(paper, accent, dark ? 0.3 : 0.22)
            : surface === "soft"
              ? blend(ink, paper, 0.36)
              : paper;
    const shadow =
      surface === "accent"
        ? blend(color, dark ? paper : ink, 0.22)
        : surface === "ink"
          ? color
          : blend(color, shade, surface === "wash" ? 0.55 : 0.82);
    this.materials.push({
      lit: color,
      shadow,
      flat: surface === "ink" || surface === "accent" || surface === "soft",
      edge: edge === "accent" ? accent : edge === "ink" ? ink : null,
    });
    return this.materials.length - 1;
  }

  tri(a: V3, b: V3, c: V3, k: number) {
    const { width: w, height: h, scale, depth, bits, light } = this;
    const [ax, ay, az] = a;
    const x1 = b[0] - ax;
    const y1 = b[1] - ay;
    const x2 = c[0] - ax;
    const y2 = c[1] - ay;
    const D = x1 * y2 - y1 * x2;
    if (abs(D) < 0.001) return;
    const x0 = max(0, ceil(min(ax, b[0], c[0])));
    const x3 = min(w - 1, floor(max(ax, b[0], c[0])));
    const y0 = max(0, ceil(min(ay, b[1], c[1])));
    const y3 = min(h - 1, floor(max(ay, b[1], c[1])));
    const dz1 = b[2] - az;
    const dz2 = c[2] - az;
    const nx = (y1 * dz2 - dz1 * y2) / scale;
    const ny = (dz1 * x2 - x1 * dz2) / scale;
    const nz = D / (scale * scale);
    const q = ((nx * 0.44 + ny * 0.74 - nz * 0.47) * sign(D)) / sqrt(nx * nx + ny * ny + nz * nz);
    const dx = y2 / D;
    const dy = -y1 / D;
    for (let y = y0; y <= y3; y++) {
      let a1 = ((x0 - ax) * y2 - (y - ay) * x2) / D;
      let a2 = ((y - ay) * x1 - (x0 - ax) * y1) / D;
      for (let x = x0, p = y * w + x; x <= x3; x++, p++, a1 += dx, a2 += dy) {
        if (a1 < -0.00001 || a2 < -0.00001 || a1 + a2 > 1.00001) continue;
        const z = az + a1 * dz1 + a2 * dz2;
        if (z > depth[p]!) {
          depth[p] = z;
          bits[p] = k;
          light[p] = q;
        }
      }
    }
  }

  surface(rows: V3[][], k: number) {
    const n = rows[0]!.length;
    for (let y = 1; y < rows.length; y++) {
      const u = rows[y - 1]!;
      const v = rows[y]!;
      for (let x = 0; x < n; x++) {
        const j = (x + 1) % n;
        this.tri(u[x]!, v[x]!, v[j]!, k);
        this.tri(v[j]!, u[j]!, u[x]!, k);
      }
    }
  }

  /** A superellipsoid: `e` squares the profile, `e2` the cross-section. */
  solid(
    F: Frame,
    x: number,
    y: number,
    z: number,
    X: number,
    Y: number,
    Z: number,
    e: number,
    k: number,
    e2 = e,
    n = 28,
  ) {
    const rows: V3[][] = [];
    const m = max(10, 2 * round(n * 0.34));
    for (let i = 0; i <= m; i++) {
      const phi = (i / m - 0.5) * Math.PI;
      const r = sp(cos(phi), e);
      const b = sp(sin(phi), e);
      const row: V3[] = [];
      for (let j = 0; j < n; j++) {
        const a = (j * TAU) / n;
        row.push(this.lens(F([x + X * r * sp(cos(a), e2), y + Y * b, z + Z * r * sp(sin(a), e2)])));
      }
      rows.push(row);
    }
    this.surface(rows, k);
  }

  sweep(F: Frame, points: readonly V3[], r: number | readonly number[], k: number, n = 10) {
    const rows: V3[][] = [];
    const pts = points.map(F);
    let last: V3 | undefined;
    for (let j = 0; j < pts.length; j++) {
      const tangent = unit(sub(pts[min(j + 1, pts.length - 1)]!, pts[max(0, j - 1)]!));
      const v = unit(cross(tangent, last ?? (abs(tangent[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1])));
      const u = unit(cross(v, tangent));
      last = u;
      const radius = typeof r === "number" ? r : r[j]!;
      const row: V3[] = [];
      for (let i = 0; i < n; i++) {
        const a = (TAU * i) / n;
        row.push(this.lens(add(pts[j]!, add(mul(u, radius * cos(a)), mul(v, radius * sin(a))))));
      }
      rows.push(row);
    }
    this.surface(rows, k);
    for (const end of [rows[0]!, rows.at(-1)!]) {
      for (let i = 2; i < n; i++) this.tri(end[0]!, end[i - 1]!, end[i]!, k);
    }
  }

  tube(F: Frame, a: V3, b: V3, r: number, k: number, n?: number) {
    this.sweep(F, [a, b], r, k, n);
  }

  ball(F: Frame, x: number, y: number, z: number, r: number, k: number) {
    this.solid(F, x, y, z, r, r, r, 1, k, 1, 14);
  }

  line(F: Frame, pts: readonly V3[], r: number, k: number) {
    this.sweep(F, pts, r, k);
    for (const p of pts) this.ball(F, p[0], p[1], p[2], r, k);
  }

  bez(F: Frame, pts: readonly V3[], r: number, k: number, n = 13) {
    const list: V3[] = [];
    for (let i = 0; i < pts.length - 1; i += 3) {
      for (let j = 0; j < n; j++) {
        const u = j / n;
        const v = 1 - u;
        list.push(
          [0, 1, 2].map(
            (q) =>
              pts[i]![q]! * v * v * v +
              3 * pts[i + 1]![q]! * v * v * u +
              3 * pts[i + 2]![q]! * u * u * v +
              pts[i + 3]![q]! * u * u * u,
          ) as unknown as V3,
        );
      }
    }
    list.push(pts.at(-1)!);
    this.sweep(F, list, r, k);
    for (const p of [pts[0]!, pts.at(-1)!]) this.ball(F, p[0], p[1], p[2], r, k);
  }

  extrude(
    F: Frame,
    points: readonly (readonly [number, number])[],
    z: number,
    d: number,
    k: number,
  ) {
    const A = points.map(([x, y]) => this.lens(F([x, y, z - d])));
    const B = points.map(([x, y]) => this.lens(F([x, y, z + d])));
    this.surface([A, B], k);
    for (let i = 2; i < A.length; i++) {
      this.tri(A[0]!, A[i - 1]!, A[i]!, k);
      this.tri(B[0]!, B[i - 1]!, B[i]!, k);
    }
  }

  /** Shade every surface and ink each contour `reach` pixels to either side of it. */
  paint(reach: number) {
    const { width: w, height: h, bits, depth, light, materials } = this;
    const out = new Uint8ClampedArray(w * h * 4);
    const R = reach;
    const N = R * w;
    for (let y = 0; y < h; y++) {
      for (let x = 0, p = y * w; x < w; x++, p++) {
        const b = bits[p]!;
        const inside = y >= R && y < h - R && x >= R && x < w - R;
        if (inside) {
          let o = b;
          if (bits[p + R] !== b || bits[p - R] !== b || bits[p + N] !== b || bits[p - N] !== b) {
            let far = depth[p]!;
            let near = far;
            for (const i of [p + R, p - R, p + N, p - N]) {
              const other = bits[i]!;
              if (
                other !== b &&
                (!b ||
                  !other ||
                  (materials[b]!.edge && materials[other]!.edge) ||
                  abs(depth[i]! - depth[p]!) > 5)
              ) {
                if (depth[i]! > near) {
                  o = other;
                  near = depth[i]!;
                }
                far = min(far, depth[i]!);
              }
            }
            const edge = materials[o]!.edge;
            if (near - far > 0.05 && edge && (!b || materials[b]!.edge || o !== b)) {
              out.set([edge[0], edge[1], edge[2], 255], p * 4);
              continue;
            }
          }
        }
        if (!b) continue;
        const m = materials[b]!;
        let q = light[p]!;
        if (!m.flat && y > 2 * R && y < h - 2 * R && x > 2 * R && x < w - 2 * R) {
          let sum = 2 * q;
          let count = 2;
          for (const n of [
            p - N,
            p + N,
            p - 2 * N,
            p + 2 * N,
            p - 2 * R,
            p + 2 * R,
            p - R,
            p + R,
          ]) {
            if (bits[n] === b) {
              sum += light[n]!;
              count++;
            }
          }
          q = sum / count;
        }
        const t = max(0, min(1, (q + 0.32) * 0.98));
        out.set(
          [
            m.lit[0] + (m.shadow[0] - m.lit[0]) * t,
            m.lit[1] + (m.shadow[1] - m.lit[1]) * t,
            m.lit[2] + (m.shadow[2] - m.lit[2]) * t,
            255,
          ],
          p * 4,
        );
      }
    }
    return out;
  }
}

/**
 * One bot at one moment of its gesture. Ported from the study's `build`, with the pointer target
 * replaced by a fixed reach toward the side the bot faces. Returns the gesture's end point.
 */
function build(r: PenRaster, character: WorkshopBotCharacter, gesture: number): V3 {
  const t = gesture * GESTURE_PEAK;
  const a = pow(0.5 - 0.5 * cos(t * 1.78), 1.34);
  const wiggle = sin(t * 1.78);
  const bob = 2.3 * sin(t * 2);
  const main = () => r.mat();
  const wash = () => r.mat("wash", "accent");
  const black = r.mat("ink", null);
  const pen = r.mat("accent", null);
  const white = r.mat("ivory", null);
  const face = r.mirror ? -1 : 1;

  function pin(F: Frame, x: number, y: number, z: number, radius: number, depth = 4) {
    r.tube(F, [x, y, z - depth], [x, y, z + depth], radius, main());
    r.tube(F, [x, y, z - depth - 0.5], [x, y, z + depth + 0.5], radius * 0.35, black);
  }

  const faceShapes: Record<WorkshopBotCharacter, readonly [number, number, number, number]> = {
    Pivot: [32, 22, 19, 0.76],
    Pulse: [34, 22, 5, 0.34],
    Patch: [38, 32, 6, 0.29],
    Hoist: [33, 27, 18, 0.82],
    Pinch: [43, 20, 17, 0.51],
    Scribe: [30, 22, 15, 0.79],
    Nib: [33, 27, 14, 0.78],
    Rover: [35, 20, 14, 0.42],
    Loupe: [35, 35, 8, 0.93],
    Zip: [34, 34, 16, 0.46],
    Spool: [26, 21, 6, 0.4],
    Vane: [35, 21, 16, 0.48],
    Bit: [31, 24, 14, 0.39],
    Hug: [27, 24, 11, 0.44],
    Chip: [57, 21, 16, 0.35],
    Snip: [26, 26, 11, 0.94],
    Tick: [29, 22, 10, 0.3],
    Tap: [32, 25, 17, 0.4],
  };

  /** Eyes, brows and smile laid on the face's curved front, glancing toward the target. */
  function eyes(F: Frame, x: number, y: number, gap: number, smile = true) {
    const [rx, ry, rz, e] = faceShapes[character];
    const n = 2 / e;
    const lift = character === "Pulse" ? 12 : character === "Patch" ? 7 : 0;
    const drop = character === "Pulse" ? -2 : 0;
    const onFace: Frame = ([u, v, d]) => {
      const bulge = max(0, 1 - pow(abs((x + u) / rx), n) - pow(abs((y + v - drop) / ry), n));
      return F([x + u, y + v, lift + rz * pow(bulge, 1 / n) + d]);
    };
    for (const s of [-1, 1]) {
      const u = s * gap * 0.5 + a * 1.2;
      const v = sin(t * 2.3) * 0.6;
      r.solid(onFace, u, v, 0.32, 3.05, 6.01, 1.14, 0.81, black, 1, 14);
      // The catch-light stays on the lamp's side when the bot is mirrored.
      r.ball(onFace, u - 0.68 * face, v - 2.35, 1.51, 0.9, white);
      r.bez(
        onFace,
        [
          [u - 3.1, -8.7, 0.45],
          [u - 1.9, -9.4 - 1.65 * a, 0.5],
          [u + 1, -9.6 - 1.6 * a, 0.5],
          [u + 3.4, -9.1, 0.45],
        ],
        0.8,
        black,
        5,
      );
    }
    if (smile) {
      r.bez(
        onFace,
        [
          [-3.5, 8, 1],
          [-1.8, 10.8 + 1.5 * a, 1],
          [1.7, 10 + 1.4 * a, 1],
          [3.4, 7.8, 1],
        ],
        0.94,
        black,
        8,
      );
    }
  }

  /** Three short pen strokes that flare from a tool tip as the gesture lands. */
  function radiate(tip: V3) {
    if (a <= 0.63) return;
    const reach = 6 + 6 * (a - 0.63);
    for (const angle of [-0.8, 0, 0.8]) {
      r.line(
        world,
        [
          [tip[0] + cos(angle) * reach, tip[1] + sin(angle) * reach, tip[2]],
          [tip[0] + cos(angle) * (reach + 5), tip[1] + sin(angle) * (reach + 5), tip[2]],
        ],
        1,
        pen,
      );
    }
  }

  function head(F: Frame, gap: number) {
    r.solid(F, 0, 0, 0, ...faceShapes[character], main());
    eyes(F, 0, -2, gap);
  }

  switch (character) {
    case "Pivot": {
      // A two-link arm whose second hinge is the pivot of the head.
      const F = transform(world, -27, 51, 0, 0, 0.12 * wiggle);
      r.sweep(
        F,
        [
          [0, 7, 0],
          [0, 3, 0],
          [0, -5, 0],
        ],
        [31, 31, 23],
        main(),
        28,
      );
      const arm = transform(F, 0, -6, 0, -0.49 + 0.32 * a, 0, 0);
      const elbow = transform(arm, 0, -53, 0, 1.56 - 0.24 * a);
      for (const s of [-1, 1]) {
        r.solid(transform(arm, 0, -26, 6 * s), 0, 0, 0, 6, 28, 3, 0.38, wash());
        r.solid(elbow, 0, -27, s * 6, 6, 30, 3, 0.36, wash());
      }
      pin(F, 0, -6, 0, 8, 11);
      pin(arm, 0, -53, 0, 8.8, 11);
      const J = transform(elbow, 0, -54, 0, -1.02 + 0.14 * a);
      pin(J, 0, 0, 0, 7.3, 15);
      const H = transform(J, 25, -3, 0, 0.07 + wiggle * 0.04, -0.04 + 0.08 * a);
      r.solid(H, 0, 0, 0, 32, 22, 19, 0.76, main(), 0.74);
      eyes(H, 2, -1, 18);
      r.sweep(
        H,
        [
          [27, 3, 4],
          [41, 6, 5],
        ],
        [5.2, 0.92],
        pen,
      );
      const tip = H([41, 6, 5]);
      radiate(tip);
      const B = transform(elbow, 0, -14, 1, -1.1);
      r.bez(
        B,
        [
          [0, 0, 0],
          [-21, -10, 7],
          [-13, -27, 7],
          [0, 0, 0],
          [1, -27, 5],
          [19, -15, 5],
          [0, 0, 0],
        ],
        1.65,
        black,
      );
      return tip;
    }
    case "Pulse": {
      // A pocket meter whose probe reaches out on a soft lead.
      const F = transform(
        world,
        -16,
        -6 + bob,
        0,
        -0.145 + 0.062 * wiggle + 0.1 * a,
        0.075 * sin(t * 1.3),
        -0.04 + 0.035 * wiggle,
      );
      r.solid(F, 0, 0, 0, 36, 41, 15, 0.33, main(), 0.38);
      r.solid(F, 0, 0, -8, 35.9, 40.4, 9.5, 0.33, main(), 0.38);
      r.solid(F, 0, -2, 12, 34, 22, 5, 0.34, main(), 0.32);
      eyes(F, 0, -3, 23);
      for (const s of [-1, 1]) {
        const x = s * 11;
        r.tube(F, [x, 29, 13], [x, 29, 17], 3.4, s === 1 ? pen : black);
        r.tube(F, [x, -39, 0], [x + 6, -54 + s, 1 + s * 6], 1.8, pen);
        r.tube(F, [x, 39, 0], [x, 45, 0], 3, black);
      }
      r.bez(
        world,
        [
          F([-11, 43, 0]),
          F([-22, 68, -10]),
          F([-62, 44, -7]),
          F([-52, 19, -2]),
          F([-48, 6, 0]),
          F([-36, 5, 0]),
          F([-34, 18, 0]),
        ],
        1.9,
        black,
      );
      const P = transform(
        world,
        46 + 11 * a + wiggle * 2,
        -1 + 5 * sin(t * 1.6) - 11 * a,
        6 + 6 * a,
        0.35 + 1.04 * a + 0.08 * wiggle,
        0.07,
        -0.14,
      );
      const root = P([0, 19, 0]);
      r.bez(
        world,
        [
          F([11, 43, 0]),
          F([26, 89, 14]),
          [65, 52, 26],
          [45, 33, 21],
          [25, 12, 19],
          [24, 65, -3],
          [39, 55, 1],
          [54, 48, 7],
          [root[0] - 8, root[1] + 17, root[2]],
          root,
        ],
        2.16,
        pen,
      );
      r.tube(P, [0, -14, 0], [0, 18, 0], 6, wash());
      r.tube(P, [0, -16, 0], [0, -12, 0], 9, main());
      r.sweep(
        P,
        [
          [0, -14, 0],
          [0, -22, 0],
          [0, -34, 0],
        ],
        [3.5, 2, 0.75],
        pen,
      );
      r.tube(P, [0, 13, 0], [0, 19, 0], 4.2, black);
      const tip = P([0, -34, 0]);
      radiate(tip);
      return tip;
    }
    case "Patch": {
      // A folded command line that steers a mouse cursor on its trailing lead.
      const F = transform(
        world,
        -7,
        -3 + bob,
        0,
        -0.09 + 0.06 * wiggle,
        0.13 * sin(t * 1.5),
        -0.1 + 0.08 * a,
      );
      r.solid(F, 0, 0, -4, 38, 32, 12, 0.29, main(), 0.32);
      r.solid(F, 0, 0, 7, 38.4, 32, 6, 0.29, main(), 0.32);
      r.line(
        F,
        [
          [-36, -18, 13],
          [36, -18, 13],
        ],
        1.35,
        black,
      );
      for (let j = 0; j < 2; j++) r.ball(F, (-27 + j * 7) * face, -24, 13, 1.95, pen);
      eyes(F, 0, -2, 21, false);
      // The prompt is text, so it keeps reading left to right when the bot is mirrored.
      r.line(
        F,
        [
          [-10 * face, 10, 13],
          [-3 * face, 14, 13],
          [-10 * face, 18, 13],
        ],
        1.44,
        pen,
      );
      r.line(
        F,
        [
          [2 * face, 18, 13],
          [13 * face, 18, 13],
        ],
        1.52,
        pen,
      );
      for (const s of [-1, 1]) {
        const U = transform(F, s * (44 + 2 * wiggle), 0, 1, s * 0.045 * sin(t * 2.4), s * 0.12);
        r.bez(
          U,
          [
            [0, -33, 0],
            [23 * s, -36, 1],
            [0, -6, 3],
            [22 * s, 0, 4],
            [2 * s, 4, 3],
            [23 * s, 36, 0],
            [0, 33, 0],
          ],
          2.35,
          pen,
        );
      }
      const C = transform(
        world,
        34 + 39 * a,
        35 - 54 * a + 3 * wiggle,
        24 + sin(t) * 6,
        -0.18 + 1.45 * a,
        0.14 * wiggle,
        0.07,
      );
      r.bez(
        world,
        [
          F([-17, 31, 1]),
          F([-35, 68, 5]),
          [42, 51, 8],
          [56, 44, 14],
          [69, 37, 18],
          C([13, 13, 1]),
          C([8, 8, 0]),
        ],
        1.8,
        black,
      );
      const cursor = wash();
      r.extrude(
        C,
        [
          [-12, -15],
          [15, -2],
          [4, 2],
          [-6, 15],
        ],
        0,
        2.4,
        cursor,
      );
      r.extrude(
        C,
        [
          [0, 1],
          [5, -1],
          [14, 12],
          [7, 16],
          [-2, 5],
        ],
        0,
        2.4,
        cursor,
      );
      const tip = C([-12, -15, 0]);
      radiate(tip);
      return tip;
    }
    case "Hoist": {
      // A sheave on its beam, lowering the hook through its travel.
      const F = transform(world, 0, -59, 0, 0, 0.06 * wiggle);
      r.solid(F, 0, 0, 0, 59, 3.8, 7, 0.25, main());
      const drop = 25 + 23 * (1 - a) + 1.8 * wiggle;
      const H = transform(F, 3 * wiggle, drop + 12, 0, 0.08 * wiggle, 0.1 * sin(t * 1.3));
      for (const s of [-1, 1]) {
        r.tube(world, F([s * 32, 3, 0]), H([s * 22, -12, 0]), 2.2, pen);
        r.tube(H, [s * 26, 0, 0], [s * 37, 0, 0], 9.8, main());
      }
      r.solid(H, 0, 0, 0, 33, 27, 18, 0.82, main());
      eyes(H, 0, -4, 18);
      r.tube(H, [0, 16, 14], [0, 16, 16], 4.3, r.mat("ivory", "accent"));
      r.tube(H, [0, 16, 16], [0, 16, 16.4], 4.3 * 0.42, pen);
      const Q = transform(H, 0, 25, 0, -0.13 * sin(t * 2), 0.34 * wiggle);
      r.tube(Q, [0, -3, 0], [0, 8, 0], 5, black);
      r.bez(
        Q,
        [
          [0, 6, 0],
          [2, 15, 0],
          [-8, 17, 0],
          [-8, 24, 0],
          [-8, 37, 0],
          [13, 36, 0],
          [14, 20, 0],
        ],
        3.35,
        pen,
      );
      return Q([2.6, 36.2, 0]);
    }
    case "Pinch": {
      // A gripper that settles its jaws on the two faces of a part.
      const F = transform(world, 0, -20 + bob, 0, -0.12 + 0.12 * a, 0.19 * wiggle);
      r.tube(F, [0, -32, 0], [0, -15, 0], 16, main(), 24);
      r.tube(F, [0, -26, 0], [0, -24, 0], 16.1, black, 24);
      r.solid(F, 0, 0, 0, 43, 20, 17, 0.51, main(), 0.61);
      eyes(F, 0, -1, 22);
      for (const s of [-1, 1]) {
        const J = transform(F, 27 * s, 18, 0, s * (-0.35 + 0.44 * a));
        const jaw = wash();
        r.extrude(
          J,
          [
            [-6, 0],
            [5, 0],
            [s * 11 + 7, 23],
            [s * 11 - 6, 23],
          ],
          0,
          7,
          jaw,
        );
        r.extrude(
          J,
          [
            [s * 11 - 6, 19],
            [s * 11 + 7, 22],
            [-s * 6 + 6, 44],
            [-s * 6 - 6, 39],
          ],
          0,
          7,
          jaw,
        );
        pin(J, 0, 0, 0, 7.7, 10);
        for (let row = 0; row < 2; row++) {
          r.tube(
            J,
            [s * (-8 + row * 3), 37 - row * 3, 7.15],
            [s * (-2 + row * 3), 41 - row * 3, 7.15],
            0.86,
            pen,
          );
        }
      }
      const held = 58 + 11 * (1 - a);
      r.solid(F, 0, held, 0, 12, 10, 11, 0.25, r.mat("wash", "ink"));
      return F([0, held + 10, 0]);
    }
    case "Scribe": {
      // A compass that keeps one foot on the pivot and sweeps a clearance with the other.
      const spread = 0.48;
      const dist = 6 + 90 * sin(spread);
      const bottom = 3 + 90 * cos(spread);
      const turn = 0.33 * wiggle;
      const F = transform(
        world,
        dist * (cos(turn) - 1),
        -22 + 80 - bottom,
        -dist * sin(turn),
        0,
        turn,
      );
      r.tube(F, [0, -34, 0], [0, -16, 0], 6.2, main());
      let tip: V3 = [0, 0, 0];
      for (const s of [-1, 1]) {
        const leg = transform(F, s * 6, 3, 0, -s * spread, 0, 0);
        r.sweep(
          leg,
          [
            [0, 0, 0],
            [0, 18, 0],
            [0, 74, 0],
            [0, 80, 0],
          ],
          [8, 7, 5, 2],
          s === 1 ? wash() : main(),
        );
        r.tube(leg, [0, 79, 0], [0, 90, 0], 1.35, s === 1 ? pen : black);
        if (s === 1) tip = leg([0, 90, 0]);
        if (s === -1) {
          for (let j = 0; j < 6; j++) {
            const y = 42 + j * 5;
            r.line(
              leg,
              [
                [-3, y, 5.8],
                [j % 2 ? 0 : 2, y, 5.8],
              ],
              0.79,
              black,
            );
          }
        }
      }
      const reach = 6 + 36 * Math.tan(spread);
      r.tube(F, [-reach - 5, 39, 0], [reach + 5, 39, 0], 1.6, black);
      r.tube(F, [0, 34, 0], [0, 44, 0], 3, black);
      r.solid(F, 0, 0, 0, 30, 22, 15, 0.79, main());
      eyes(F, 0, -2, 18);
      const arc: V3[] = [];
      for (let i = 0; i <= 33; i++) {
        const q = 0.33 + ((turn - 0.33) * i) / 33;
        arc.push([-dist + 2 * dist * cos(q), 58, -2 * dist * sin(q)]);
      }
      // The free foot lifts on the way out and draws only on the way back.
      if (gesture > 0.5 && turn < 0.329) r.sweep(world, arc, 1.1, pen);
      return tip;
    }
    case "Nib": {
      // The point stays on the ink trail as the pen rolls toward the indicated part.
      const end = 6 + 27 * a;
      const F = transform(world, end, 45, 0, -0.06 - 0.39 * a, -0.08);
      r.bez(
        world,
        [
          [-49, 46, 0],
          [-37, 46, 0],
          [-19, 22, 0],
          [-31, 24, 0],
          [-44, 26, 0],
          [-39, 51, 0],
          [-19, 51, 0],
          [-10, 51, 0],
          [end - 11, 50, 0],
          [end, 45, 0],
        ],
        2,
        pen,
      );
      r.solid(F, 0, -94, 0, 15, 8, 10, 0.4, pen);
      r.tube(F, [-6, -96, 10], [6, -96, 10], 1.35, white);
      r.extrude(
        F,
        [
          [0, 0],
          [-22, -25],
          [-17, -47],
          [17, -47],
          [22, -25],
        ],
        0,
        4,
        pen,
      );
      r.line(
        F,
        [
          [0, -23, 5],
          [0, -4, 5],
        ],
        1.45,
        white,
      );
      r.extrude(
        F,
        [
          [0, -29],
          [-5, -22],
          [5, -22],
        ],
        5,
        0.5,
        white,
      );
      r.ball(F, 0, -22, 5, 5, white);
      head(transform(F, 0, -64, 0), 19);
      r.ball(F, -26, -42, 12, 9, main());
      r.ball(F, 26 + 7 * wiggle, -42 - 23 * wiggle, 12, 9, main());
      return F([0, 0, 0]);
    }
    case "Rover": {
      const F = transform(world, -7 + 12 * a, 0, 0);
      r.solid(F, 0, 31, 0, 49, 16, 18, 0.52, wash());
      for (const s of [-1, 1]) {
        const axle = transform(F, s * 31, 31, 18, 1.3 * a);
        pin(axle, 0, 0, 0, 10);
        r.tube(axle, [0, -4, 5], [0, -8, 5], 1.6, pen);
        r.solid(F, s * 38, -6, 0, 6, 12, 9, 0.55, wash());
      }
      const H = transform(F, 0, -6 + wiggle, 0, -0.13 + 0.17 * a);
      const mast = transform(H, 18, -18, 0, 0.2 + 0.65 * a);
      r.tube(mast, [0, 0, 0], [0, -31, 0], 2.6, black);
      r.ball(mast, 0, -31, 0, 7, pen);
      head(H, 21);
      return mast([7, -31, 0]);
    }
    case "Loupe": {
      const F = transform(world, -41, 42, 0, 0.51 + 0.33 * a, 0.14 * wiggle);
      r.tube(F, [0, 0, 0], [0, -50, 0], 11, wash());
      r.tube(F, [0, -35, 0], [0, -42, 0], 12, main());
      const H = transform(F, 0, -78, 0, -0.61 - 0.08 * a);
      r.tube(H, [0, 0, -9], [0, 0, 1], 39, wash(), 40);
      head(H, 21);
      r.bez(
        H,
        [
          [-26, 0, 8],
          [-26, -10, 8],
          [-22, -17, 8],
          [-12, -23, 8],
        ],
        1.7,
        pen,
      );
      return H([37, 0, 0]);
    }
    case "Zip": {
      const F = transform(world, -28, -1, 0, -0.1 * wiggle);
      const end = 53 + 41 * a;
      r.solid(F, 0, -34, 0, 15, 7, 9, 0.4, wash());
      r.solid(F, end / 2, 25, 1, end / 2, 8, 3, 0.15, wash());
      for (let j = 0; j < 7; j++) {
        const x = end - j * 9 - 7;
        if (x > 32) r.tube(F, [x, 18, 4], [x, j % 2 ? 24 : 28, 4], 1.2, black);
      }
      r.solid(F, end, 25, 0, 3, 13, 7, 0.23, main());
      head(F, 21);
      r.bez(
        F,
        [
          [-18, 18, 16],
          [-13, 23, 16],
          [-4, 23, 16],
          [17, 23, 16],
        ],
        2,
        pen,
      );
      return F([end + 3, 25, 0]);
    }
    case "Spool": {
      const F = transform(world, -16, bob, 0, -0.17 + 0.16 * a);
      r.tube(F, [0, -34, 0], [0, 34, 0], 33, wash(), 32);
      for (const s of [-1, 1]) r.tube(F, [0, s * 33, 0], [0, s * 44, 0], 42, main(), 32);
      for (let y = -22; y <= 22; y += 11) r.tube(F, [0, y - 1, 0], [0, y + 1, 0], 33.5, pen, 32);
      head(transform(F, 0, 0, 31), 17);
      const end: V3 = [60 + 17 * a, 22 - 29 * a, 4];
      r.bez(
        F,
        [
          [29, 17, 6],
          [47, 18, 6],
          [38, 49, 6],
          [58, 45, 6],
          [77, 41, 6],
          [51 + 21 * a, 18 - 31 * a, 4],
          end,
        ],
        3,
        pen,
      );
      r.ball(F, ...end, 3, pen);
      return F(end);
    }
    case "Vane": {
      const F = transform(world, -6 + 11 * a, 7 - 12 * wiggle, 0, 0.06 + 0.07 * a);
      for (const s of [-1, 1]) {
        r.line(
          F,
          [
            [30 * s, 1, 0],
            [43 * s, -7, 0],
            [43 * s, -24, 0],
          ],
          3,
          pen,
        );
        const rotor = transform(F, s * 43, -24, 0, 0, s * gesture * TAU * 2);
        r.solid(rotor, 0, 0, 0, 26, 2.4, 7, 0.72, wash());
        r.ball(rotor, 0, 0, 0, 5, pen);
        r.line(
          F,
          [
            [s * 16, 15, 0],
            [s * 28, 38 - 5 * a, 0],
            [s * 38, 38 - 5 * a, 0],
          ],
          3,
          black,
        );
      }
      head(F, 21);
      return F([43, -7, 0]);
    }
    case "Bit": {
      const F = transform(world, -23 + 10 * a, -20, 0, -0.22 + 0.22 * a);
      const grip = transform(F, -7, 13, 0, 0.21);
      r.solid(grip, 0, 18, 0, 12, 24, 10, 0.3, wash());
      r.solid(grip, 0, 43, 0, 25, 9, 14, 0.3, main());
      r.solid(F, -32, 0, 0, 7, 15, 12, 0.45, wash());
      r.sweep(
        F,
        [
          [27, 0, 0],
          [42, 0, 0],
          [52, 0, 0],
        ],
        [17, 16, 8],
        wash(),
        20,
      );
      r.tube(F, [52, 0, 0], [79, 0, 0], 3.5, black);
      const flute: V3[] = [];
      for (let j = 0; j <= 36; j++) {
        const angle = TAU * (j / 12 + gesture * 2);
        flute.push([52 + (26 * j) / 36, 3.5 * cos(angle), 3.5 * sin(angle)]);
      }
      r.sweep(F, flute, 1.2, pen);
      head(F, 19);
      return F([79, 0, 0]);
    }
    case "Hug": {
      const F = transform(world, 0, -3, 0, 0.12 - 0.14 * a);
      r.line(
        F,
        [
          [38, -39, 0],
          [-25, -39, 0],
          [-31, -31, 0],
          [-31, 29, 0],
          [36, 29, 0],
        ],
        8,
        wash(),
      );
      r.solid(F, 32, -37, 0, 13, 7, 12, 0.23, main());
      r.solid(F, 32, 28, 0, 12, 11, 12, 0.26, main());
      const screw = transform(F, 32, 1 - 14 * a, 0, 0, TAU * gesture);
      r.tube(screw, [0, 0, 0], [0, 60, 0], 3.5, black);
      r.tube(screw, [0, -5, 0], [0, 2, 0], 12, wash(), 20);
      r.line(
        screw,
        [
          [-19, 60, 0],
          [19, 60, 0],
        ],
        3,
        pen,
      );
      head(transform(F, -30, -4, 6), 18);
      return F([44, -14 * a, 0]);
    }
    case "Chip": {
      const F = transform(world, -8 + 16 * a, 17, 0, -0.06);
      r.solid(F, 0, 22, 0, 59, 4, 14, 0.24, wash());
      r.bez(
        F,
        [
          [-40, -15, 0],
          [-18, -58, 0],
          [-58, -70, 0],
          [-45, -48, 0],
        ],
        8,
        wash(),
      );
      r.tube(F, [40, -17, 0], [40, -35, 0], 7, main());
      r.ball(F, 40, -36, 0, 12, wash());
      r.tube(F, [-3, -13, 0], [-22, -37, 0], 5, black);
      const curl = transform(F, 4, -17, 0, 0.15 * a);
      r.bez(
        curl,
        [
          [0, 0, 0],
          [2, -15, 0],
          [31, -38, 0],
          [8, -49, 0],
          [-12, -58, 0],
          [-21, -33, 0],
          [-6, -32, 0],
          [2, -31, 0],
          [4, -38, 0],
          [0, -39, 0],
        ],
        3,
        pen,
      );
      head(F, 21);
      return F([58, 22, 0]);
    }
    case "Snip": {
      const F = transform(world, 0, 0, 0, -0.41 - 0.25 * a);
      let end: V3 = [0, 0, 0];
      for (const s of [-1, 1]) {
        const blade = transform(F, 0, 0, s * 3, -s * (0.56 - 0.17 * a));
        const ring: V3[] = [];
        for (let j = 0; j <= 28; j++)
          ring.push([14 * cos((j * TAU) / 28), -48 + 14 * sin((j * TAU) / 28), 0]);
        r.sweep(blade, ring, 4.5, pen);
        r.tube(blade, [0, -34, 0], [0, 0, 0], 5, pen);
        r.extrude(
          blade,
          [
            [-9, 0],
            [9, 0],
            [7, 41],
            [0, 62],
            [-6, 40],
          ],
          0,
          2.8,
          main(),
        );
        if (s === 1) end = blade([0, 61, 0]);
      }
      head(transform(F, 0, 0, 10, 0.47), 17);
      return end;
    }
    case "Tick": {
      const F = transform(world, 0, -5, 0, -0.11 + 0.12 * a);
      r.solid(F, 0, 0, 0, 65, 7, 5, 0.18, wash());
      for (let x = -58; x < 61; x += 8) r.tube(F, [x, -6, 5], [x, 1, 5], 1, black);
      const slide = 13 + 25 * a;
      for (const [x, s] of [
        [56, 1],
        [slide, -1],
      ] as const) {
        r.extrude(
          F,
          [
            [x, -34],
            [x + 13 * s, -20],
            [x + 13 * s, 28],
            [x, 46],
          ],
          0,
          7,
          wash(),
        );
        r.tube(F, [x, 11, 7], [x, 43, 7], 1.6, black);
      }
      r.ball(F, slide - 39, 22, 7, 7, pen);
      head(transform(F, slide - 29, 0, 11), 18);
      return F([56, 45, 0]);
    }
    case "Tap": {
      const F = transform(world, -18, 51, 0, -0.02 + 0.4 * a - 0.25 * wiggle);
      r.solid(F, 0, -32, 0, 10, 34, 10, 0.37, wash());
      const H = transform(F, 0, -77, 0);
      for (const s of [-1, 1]) r.solid(H, 39 * s, 0, 0, 10, 23, 19, 0.33, wash());
      head(H, 20);
      return H([48, 0, 0]);
    }
  }
}

/**
 * Draw one frame. It renders at four times the box (or more) and box-filters down, so edges stay
 * soft. Contours are inked about 0.8 CSS px to each side of an edge, the study's weight: about
 * one fiftieth of the bot.
 */
export function drawWorkshopBot(drawing: WorkshopBotDrawing): WorkshopBotImage {
  const supersample = max(2, round((4 * WORKSHOP_BOT_SIZE) / drawing.pixels));
  const size = drawing.pixels * supersample;
  const reach = max(1, round((0.8 * size) / WORKSHOP_BOT_SIZE));
  const framing = FRAMING[drawing.character];
  const palette = workshopBotPalette(drawing.accent, drawing.dark);
  const raster = new PenRaster(size, framing, palette, drawing.side === "right");
  const tip = raster.lens(build(raster, drawing.character, max(0, min(1, drawing.gesture))));
  const full = raster.paint(reach);
  const out = drawing.pixels;
  const data = new Uint8ClampedArray(out * out * 4);
  for (let y = 0; y < out; y++) {
    for (let x = 0; x < out; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let alpha = 0;
      for (let j = 0; j < supersample; j++) {
        for (let i = 0; i < supersample; i++) {
          const p = ((y * supersample + j) * size + x * supersample + i) * 4;
          const weight = full[p + 3]!;
          r += full[p]! * weight;
          g += full[p + 1]! * weight;
          b += full[p + 2]! * weight;
          alpha += weight;
        }
      }
      if (alpha === 0) continue;
      const q = (y * out + x) * 4;
      data[q] = r / alpha;
      data[q + 1] = g / alpha;
      data[q + 2] = b / alpha;
      data[q + 3] = alpha / (supersample * supersample);
    }
  }
  return { data, width: out, height: out, tip: [tip[0] / supersample, tip[1] / supersample] };
}
