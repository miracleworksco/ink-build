import type { ViewPresetName } from "./vendor/ink-viewport.js";

type V3 = readonly [number, number, number];

/**
 * The viewer's camera frame for a yaw and pitch in degrees, as `ink-viewport` builds it: Z is up,
 * the eye sits along `toEye` from the target, and the camera never rolls.
 */
export function cameraBasis(yaw: number, pitch: number): { right: V3; up: V3; toEye: V3 } {
  const y = (yaw * Math.PI) / 180;
  const p = (pitch * Math.PI) / 180;
  const toEye: V3 = [Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), Math.sin(p)];
  const right: V3 = [-Math.sin(y), Math.cos(y), 0];
  // up = right × forward, with forward = -toEye.
  const up: V3 = [
    -(right[1] * toEye[2] - right[2] * toEye[1]),
    -(right[2] * toEye[0] - right[0] * toEye[2]),
    -(right[0] * toEye[1] - right[1] * toEye[0]),
  ];
  return { right, up, toEye };
}

const fmt = (value: number) => (Math.abs(value) < 1e-9 ? "0" : value.toFixed(6));

/**
 * The CSS transform that turns a cube built in world axes (x, y, z = world X, Y, Z) to face the
 * screen the way the model does: world vectors land on screen right, screen down and toward the
 * viewer. CSS `matrix3d` takes columns, so each world axis contributes one column.
 */
export function viewCubeTransform(yaw: number, pitch: number): string {
  const { right, up, toEye } = cameraBasis(yaw, pitch);
  const columns = [0, 1, 2].map((axis) => [right[axis]!, -up[axis]!, toEye[axis]!, 0]);
  return `matrix3d(${[...columns.flat(), 0, 0, 0, 1].map(fmt).join(",")})`;
}

export type ViewCubeFaceName = "front" | "back" | "left" | "right" | "top" | "bottom";

export interface ViewCubeFace {
  readonly name: ViewCubeFaceName;
  /** Outward normal, in world axes. */
  readonly normal: V3;
  /** The world directions the face's text runs along (right) and down, seen head-on in its preset. */
  readonly across: V3;
  readonly down: V3;
}

/**
 * Each face drawn the way its `VIEW_PRESETS` view shows it: Front looks from −Y with X to the right
 * and Z up; Top looks down Z with X right and +Y up the screen; Bottom looks up Z with +Y down it.
 */
export const VIEW_CUBE_FACES: readonly ViewCubeFace[] = [
  { name: "front", normal: [0, -1, 0], across: [1, 0, 0], down: [0, 0, -1] },
  { name: "right", normal: [1, 0, 0], across: [0, 1, 0], down: [0, 0, -1] },
  { name: "back", normal: [0, 1, 0], across: [-1, 0, 0], down: [0, 0, -1] },
  { name: "left", normal: [-1, 0, 0], across: [0, -1, 0], down: [0, 0, -1] },
  { name: "top", normal: [0, 0, 1], across: [1, 0, 0], down: [0, -1, 0] },
  { name: "bottom", normal: [0, 0, -1], across: [1, 0, 0], down: [0, 1, 0] },
];

/** Places a face of a cube of half-size `half` px: its own x, y and z become across, down and out. */
export function viewCubeFaceTransform(face: ViewCubeFace, half: number): string {
  const { across, down, normal } = face;
  const values = [
    ...across,
    0,
    ...down,
    0,
    ...normal,
    0,
    normal[0] * half,
    normal[1] * half,
    normal[2] * half,
    1,
  ];
  return `matrix3d(${values.map(fmt).join(",")})`;
}

/** A face, edge or corner of the cube, as the view direction it looks from. */
export interface ViewCubeHotspot {
  /** Same for every facet of one edge or corner, so they highlight together. */
  readonly key: string;
  readonly kind: "face" | "edge" | "corner";
  /** A preset for faces (the viewer's own, exact); a yaw and pitch for edges and corners. */
  readonly view: ViewPresetName | { readonly yaw: number; readonly pitch: number };
}

const sign = (value: number) => (value > 1e-9 ? 1 : value < -1e-9 ? -1 : 0);

/**
 * The hotspot in cell (`col`, `row`) of a face's 3×3 grid, each −1, 0 or 1 across and down: the
 * middle is the face, the sides its edges, the corners the cube's corners.
 */
export function viewCubeHotspot(face: ViewCubeFace, col: -1 | 0 | 1, row: -1 | 0 | 1) {
  const direction = [0, 1, 2].map(
    (axis) => face.normal[axis]! + col * face.across[axis]! + row * face.down[axis]!,
  ) as unknown as V3;
  const key = direction.map(sign).join(",");
  if (col === 0 && row === 0) {
    return { key, kind: "face", view: face.name } satisfies ViewCubeHotspot;
  }
  const length = Math.hypot(...direction);
  const pitch = (Math.asin(direction[2] / length) * 180) / Math.PI;
  const flat = Math.hypot(direction[0], direction[1]);
  // Straight above or below the target has no yaw of its own; keep the presets' facing front.
  const yaw = flat > 1e-9 ? (Math.atan2(direction[1], direction[0]) * 180) / Math.PI : -90;
  return {
    key,
    kind: col !== 0 && row !== 0 ? "corner" : "edge",
    view: { yaw: round(yaw), pitch: round(pitch) },
  } satisfies ViewCubeHotspot;
}

const round = (value: number) => Math.round(value * 1e4) / 1e4;
