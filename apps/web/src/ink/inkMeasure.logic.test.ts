import { describe, expect, it } from "vite-plus/test";
import { distance, mm, projectPoint, selectHit, type Point } from "./inkMeasure.logic";
describe("world picks", () => {
  const hit = { path: "root/bolt", instance: 0, point: [1, 2, 3] as Point };
  it("distinguishes repeated placements and toggles the exact occurrence", () => {
    const a = selectHit([], hit, false);
    const b = selectHit(a, { ...hit, instance: 1 }, true);
    expect(b).toHaveLength(2);
    expect(selectHit(b, hit, true).map((p) => p.instance)).toEqual([1]);
    expect(selectHit(b, null, true)).toEqual([]);
    expect(selectHit(a, { ...hit, fromPreviousScene: true }, false)[0]?.point).toBeNull();
  });
  it("uses signed deltas and rounds only the final display", () => {
    expect(distance([0, 1, 2], [3, -3, 14])).toEqual({ total: 13, delta: [3, -4, 12] });
    expect(mm(Math.sqrt(2))).toBe("1.414 mm");
  });
  it("projects to CSS pixels with the renderer's vertical field of view", () => {
    const camera = {
      eye: [10, 0, 0] as Point,
      center: [0, 0, 0] as Point,
      yaw: 0,
      pitch: 0,
      time: 0,
      radius: 10,
    };
    expect(projectPoint([0, 0, 0], camera, 800, 600)).toEqual({
      x: 400,
      y: 300,
      scale: 600 / (2 * Math.tan(Math.PI / 12) * 10),
    });
    expect(projectPoint([0, 0, 10 * Math.tan(Math.PI / 12)], camera, 800, 600)?.y).toBeCloseTo(0);
    const ortho = { ...camera, orthographic: true };
    expect(projectPoint([5, 1, 1], ortho, 800, 600)).toEqual(
      projectPoint([-5, 1, 1], ortho, 800, 600),
    );
    expect(projectPoint([0, 1, 1], ortho, 800, 600)).toEqual(
      projectPoint([0, 1, 1], camera, 800, 600),
    );
    expect(projectPoint([11, 0, 0], camera, 800, 600)).toBeNull();
  });
});
