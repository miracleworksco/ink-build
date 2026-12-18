import { describe, expect, it } from "vite-plus/test";

import {
  cameraBasis,
  VIEW_CUBE_FACES,
  viewCubeHotspot,
  viewCubeTransform,
  type ViewCubeFaceName,
} from "./inkViewCube.logic";
// The vendored viewer's own preset table, read from its source so an engine sync that moves a
// preset fails here instead of quietly turning the cube's faces wrong.
import viewportSource from "./vendor/ink-viewport.js?raw";

function viewPresets(): Record<string, readonly [number, number]> {
  const table = /\{\s*iso:\s*\[[^}]*\}/.exec(viewportSource)?.[0] ?? "";
  const presets: Record<string, readonly [number, number]> = {};
  for (const match of table.matchAll(/(\w+):\s*\[(-?[\d.]+),\s*(-?[\d.]+)\]/g)) {
    presets[match[1]!] = [Number(match[2]), Number(match[3])];
  }
  return presets;
}

const near = (actual: readonly number[], expected: readonly number[], digits = 1) =>
  expected.forEach((value, index) => expect(actual[index]).toBeCloseTo(value, digits));

/** A world vector through the cube's CSS transform: screen right, screen down, toward the viewer. */
function project(transform: string, vector: readonly number[]): number[] {
  const m = /matrix3d\(([^)]*)\)/.exec(transform)![1]!.split(",").map(Number);
  return [0, 1, 2].map(
    (row) => m[row]! * vector[0]! + m[4 + row]! * vector[1]! + m[8 + row]! * vector[2]!,
  );
}

describe("view cube", () => {
  const presets = viewPresets();

  it("reads every face's preset from the vendored viewer", () => {
    for (const face of VIEW_CUBE_FACES) expect(presets[face.name]).toBeDefined();
    expect(presets.iso).toEqual([-55, 30]);
  });

  it("shows each face head-on, upright and unmirrored in its own preset view", () => {
    for (const face of VIEW_CUBE_FACES) {
      const [yaw, pitch] = presets[face.name]!;
      const { right, up, toEye } = cameraBasis(yaw, pitch);
      // Top and Bottom stop 1.2° short of straight on, as the viewer's do.
      near(toEye, face.normal);
      near(right, face.across);
      near(
        up.map((value) => -value),
        face.down,
      );
      const transform = viewCubeTransform(yaw, pitch);
      near(project(transform, face.across), [1, 0, 0]);
      near(project(transform, face.down), [0, 1, 0]);
      near(project(transform, face.normal), [0, 0, 1]);
    }
  });

  it("turns the way the model does from the home view: Front left, Right right, Top up", () => {
    const [yaw, pitch] = presets.iso!;
    const transform = viewCubeTransform(yaw, pitch);
    const center = (name: ViewCubeFaceName) =>
      project(transform, VIEW_CUBE_FACES.find((face) => face.name === name)!.normal);
    const front = center("front");
    const right = center("right");
    const top = center("top");
    // Facing the viewer (positive z) are exactly Front, Right and Top.
    for (const face of VIEW_CUBE_FACES) {
      expect(center(face.name)[2]! > 0).toBe(["front", "right", "top"].includes(face.name));
    }
    expect(front[0]).toBeLessThan(right[0]!);
    expect(top[1]).toBeLessThan(front[1]!);
    expect(top[1]).toBeLessThan(right[1]!);
  });

  it("orbits the cube the way an orbit turns the camera", () => {
    // Yawing the camera toward +X (the right) brings the Right face to the front.
    const before = project(viewCubeTransform(-90, 0), [1, 0, 0]);
    const after = project(viewCubeTransform(-45, 0), [1, 0, 0]);
    expect(after[2]).toBeGreaterThan(before[2]!);
    expect(after[0]).toBeLessThan(before[0]!);
    // Pitching up shows more of the Top.
    expect(project(viewCubeTransform(-90, 40), [0, 0, 1])[2]).toBeGreaterThan(
      project(viewCubeTransform(-90, 10), [0, 0, 1])[2]!,
    );
  });

  it("maps faces to presets and edges and corners to the views between them", () => {
    const top = VIEW_CUBE_FACES.find((face) => face.name === "top")!;
    const front = VIEW_CUBE_FACES.find((face) => face.name === "front")!;
    expect(viewCubeHotspot(top, 0, 0)).toMatchObject({ kind: "face", view: "top" });
    // The top face's lower edge is the front edge, seen from 45° above the front.
    expect(viewCubeHotspot(top, 0, 1)).toMatchObject({
      kind: "edge",
      view: { yaw: -90, pitch: 45 },
    });
    // Front's top-right corner is the classic isometric corner, from +X −Y +Z.
    const corner = viewCubeHotspot(front, 1, -1);
    expect(corner.kind).toBe("corner");
    expect(corner.view).toEqual({ yaw: -45, pitch: 35.2644 });
    // Every facet of one corner shares its key, so they highlight together.
    const right = VIEW_CUBE_FACES.find((face) => face.name === "right")!;
    expect(viewCubeHotspot(right, -1, -1).key).toBe(corner.key);
    expect(viewCubeHotspot(top, 1, 1).key).toBe(corner.key);
    // And each hotspot looks from the direction it sits on: the view's eye is along its key.
    for (const face of VIEW_CUBE_FACES) {
      for (const col of [-1, 0, 1] as const) {
        for (const row of [-1, 0, 1] as const) {
          const hotspot = viewCubeHotspot(face, col, row);
          const [yaw, pitch] =
            typeof hotspot.view === "string"
              ? presets[hotspot.view]!
              : [hotspot.view.yaw, hotspot.view.pitch];
          const { toEye } = cameraBasis(yaw, pitch);
          const direction = hotspot.key.split(",").map(Number);
          const length = Math.hypot(...direction);
          near(
            toEye,
            direction.map((value) => value / length),
          );
        }
      }
    }
  });
});
