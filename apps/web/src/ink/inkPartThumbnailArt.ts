/**
 * Line-art glyphs by part type, for a part that has no picture of its own yet. Each is one path
 * on a 28-unit grid, stroked at a single weight in `currentColor` and never filled. Straight
 * edges sit on half units so they land on whole pixels when the glyph is drawn at 28px.
 */

export type PartKind =
  | "motor"
  | "fastener"
  | "bearing"
  | "bushing"
  | "spring"
  | "grommet"
  | "sheet"
  | "print"
  | "extrusion"
  | "electronics"
  | "part";

export const PART_GLYPH_SIZE = 28;

export const PART_GLYPH_PATH: Record<PartKind, string> = {
  // Side view: can, end cap, shaft boss and shaft.
  motor: "M4.5 7.5h13v13h-13zM7.5 7.5v13M17.5 10.5h2v7h-2M19.5 12.5h4v3h-4",
  // Side view: socket head, shank and three thread marks.
  fastener: "M4.5 8.5h6v11h-6zM10.5 11.5h13v5h-13M15.5 11.5v5M18.5 11.5v5M21.5 11.5v5",
  // Front view: outer race, bore and six balls.
  bearing:
    "M4.5 14a9.5 9.5 0 1 0 19 0a9.5 9.5 0 1 0 -19 0M10.5 14a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0M19 14a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0M15.75 19.63a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0M9.25 19.63a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0M6 14a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0M9.25 8.37a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0M15.75 8.37a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0",
  // A sleeve seen from one end: near face, bore and the far rim.
  bushing:
    "M5 14a4 7.5 0 1 0 8 0a4 7.5 0 1 0 -8 0M7 14a2 3.75 0 1 0 4 0a2 3.75 0 1 0 -4 0M9 6.5h10a4 7.5 0 0 1 0 15h-10",
  // Side view: a compression spring between its two ground ends.
  spring: "M8 5.5h12l-12 3.4l12 3.4l-12 3.4l12 3.4l-12 3.4h12",
  // Side view: two flanges, the waist the panel sits in, and the hole through it.
  grommet: "M4.5 7.5h19v4h-3v5h3v4h-19v-4h3v-5h-3zM11.5 7.5v13M16.5 7.5v13",
  // A flat plate with a centre bore and four mounting holes.
  sheet:
    "M6.5 6.5h15a2 2 0 0 1 2 2v11a2 2 0 0 1 -2 2h-15a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2zM10.5 14a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0M7 10.5a1.25 1.25 0 1 0 2.5 0a1.25 1.25 0 1 0 -2.5 0M18.5 10.5a1.25 1.25 0 1 0 2.5 0a1.25 1.25 0 1 0 -2.5 0M7 17.5a1.25 1.25 0 1 0 2.5 0a1.25 1.25 0 1 0 -2.5 0M18.5 17.5a1.25 1.25 0 1 0 2.5 0a1.25 1.25 0 1 0 -2.5 0",
  // Layers going down under a nozzle.
  print: "M11.5 4.5h5l-2.5 3.5zM6.5 11.5h15v11h-15zM6.5 15.5h15M6.5 19.5h15",
  // End view of a T-slot profile.
  extrusion:
    "M4.5 4.5h7v3h5v-3h7v7h-3v5h3v7h-7v-3h-5v3h-7v-7h3v-5h-3zM12 14a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
  // A chip and its pins.
  electronics:
    "M8.5 8.5h11v11h-11zM11.5 8.5v-4M16.5 8.5v-4M11.5 19.5v4M16.5 19.5v4M8.5 11.5h-4M8.5 16.5h-4M19.5 11.5h4M19.5 16.5h4M11.5 11.5h5v5h-5z",
  // A plain block, drawn isometric.
  part: "M14 4.5l8.5 4.75v9.5l-8.5 4.75l-8.5 -4.75v-9.5zM5.5 9.25l8.5 4.75l8.5 -4.75M14 14v9.5",
};
