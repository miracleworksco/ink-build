import { describe, expect, it } from "vite-plus/test";

import {
  assembledPoint,
  clampExplode,
  displayedPoint,
  easeExplode,
  explodeVectors,
  formatExplode,
  type ExplodeInstance,
  type Vec3,
} from "./inkExplode.logic";

const box = (path: string, center: Vec3, half = 5): ExplodeInstance => ({
  path,
  lo: [center[0] - half, center[1] - half, center[2] - half],
  hi: [center[0] + half, center[1] + half, center[2] + half],
});

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: Vec3) => Math.hypot(...a);

describe("explodeVectors", () => {
  it("keeps the motor and its deck aligned despite an off-axis accessory", () => {
    const plate = (path: string, z: number): ExplodeInstance => ({
      path,
      lo: [-20, -20, z - 2],
      hi: [20, 20, z + 2],
    });
    const parts = [
      plate("base", 0),
      plate("deck", 10),
      plate("motor/stator", 20),
      plate("motor/rotor", 25),
      box("accessory", [0, 40, 20]),
    ];
    const moves = explodeVectors(parts);
    for (const move of moves.slice(0, 4)) expect(move.slice(0, 2)).toEqual([0, 0]);
    expect(moves[3]![2]).toBeGreaterThan(moves[2]![2]);
    expect(moves[2]![2]).toBeGreaterThan(moves[1]![2]);
    expect(moves[4]![1]).toBeGreaterThan(0);
    expect(explodeVectors([...parts].reverse()).reverse()).toEqual(moves);
  });

  it("moves parts straight out from the model's center", () => {
    const parts = [
      box("root/base", [0, 0, 0]),
      box("root/left", [-40, 0, 0]),
      box("root/right", [40, 0, 0]),
      box("root/top", [0, 0, 30]),
    ];
    const [base, left, right, top] = explodeVectors(parts);
    const center: Vec3 = [0, 0, 15]; // the box of all four: z from -5 to 35, x and y symmetric
    expect(left![0]).toBeLessThan(0);
    expect(right![0]).toBeGreaterThan(0);
    expect(top![2]).toBeGreaterThan(0);
    // Every move points away from the center along the line through the part's own center.
    for (const [i, vector] of [left, right, top].entries()) {
      const out: Vec3 = [
        parts[i + 1]!.lo[0] + 5 - center[0],
        parts[i + 1]!.lo[1] + 5 - center[1],
        parts[i + 1]!.lo[2] + 5 - center[2],
      ];
      expect(dot(vector!, out) / (length(vector!) * length(out))).toBeCloseTo(1, 6);
    }
    // The base sits below the center, so it drops as the top rises.
    expect(base![2]).toBeLessThan(0);
    expect(base![0]).toBeCloseTo(0, 9);
  });

  it("is deterministic and ignores instance order for each part's own move", () => {
    const parts = [
      box("root/a", [10, 0, 0]),
      box("root/b", [-10, 5, 0]),
      box("root/c", [0, -8, 6]),
    ];
    const first = explodeVectors(parts);
    expect(explodeVectors(parts)).toEqual(first);
    const reversed = explodeVectors([...parts].reverse()).reverse();
    for (const [i, vector] of first.entries()) {
      for (const axis of [0, 1, 2]) expect(reversed[i]![axis]).toBeCloseTo(vector[axis]!, 9);
    }
  });

  it("moves a sub-assembly's bodies together and spreads its parts less than the sub-assemblies", () => {
    const parts = [
      box("root/frame/rail", [0, 0, 0], 20),
      box("root/stage/carriage", [0, 0, 40]),
      box("root/stage/motor/housing", [30, 0, 40]),
      box("root/stage/motor/rotor", [34, 0, 40], 2),
    ];
    const [rail, carriage, housing, rotor] = explodeVectors(parts);
    // A catalog product's bodies (housing, rotor) never come apart from each other.
    expect(rotor).toEqual(housing);
    // The stage leaves the frame upward; inside it, the motor and carriage spread sideways.
    expect(carriage![2]).toBeGreaterThan(0);
    expect(housing![2]).toBeGreaterThan(0);
    expect(rail![2]).toBeLessThan(0);
    expect(housing![0] - carriage![0]).toBeGreaterThan(0);
  });

  it("strips a prefix every part shares, so a model that is one sub-assembly still spreads", () => {
    const [a, b] = explodeVectors([
      box("root/arm/upper", [0, 0, 20]),
      box("root/arm/lower", [0, 0, -20]),
    ]);
    expect(a![2]).toBeGreaterThan(0);
    expect(b![2]).toBeLessThan(0);
  });

  it("separates bodies drawn several times under one path", () => {
    const [first, second] = explodeVectors([
      box("root/bolt", [-10, 0, 0], 1),
      box("root/bolt", [10, 0, 0], 1),
    ]);
    expect(first![0]).toBeLessThan(0);
    expect(second![0]).toBeGreaterThan(0);
  });

  it("leaves a lone part, an empty scene and unusable boxes where they are", () => {
    expect(explodeVectors([])).toEqual([]);
    expect(explodeVectors([box("root/only", [3, 4, 5])])).toEqual([[0, 0, 0]]);
    const broken: ExplodeInstance = { path: "root/empty", lo: [Number.NaN, 0, 0], hi: [1, 1, 1] };
    const vectors = explodeVectors([broken, box("root/a", [10, 0, 0]), box("root/b", [-10, 0, 0])]);
    expect(vectors[0]).toEqual([0, 0, 0]);
    expect(vectors[1]![0]).toBeGreaterThan(0);
  });

  it("keeps a full explosion within about the model's own size, so it stays on screen", () => {
    const parts = [
      box("root/a", [100, 0, 0]),
      box("root/b", [-100, 0, 0]),
      box("root/c", [0, 0, 0]),
    ];
    const radius = Math.hypot(210, 10, 10) / 2;
    for (const vector of explodeVectors(parts)) expect(length(vector)).toBeLessThan(1.1 * radius);
  });
});

describe("explode helpers", () => {
  it("clamps and formats the amount", () => {
    expect(clampExplode(-1)).toBe(0);
    expect(clampExplode(2)).toBe(1);
    expect(clampExplode(Number.NaN)).toBe(0);
    expect(formatExplode(0.6)).toBe("60%");
    expect(formatExplode(0.004)).toBe("0%");
  });

  it("eases from one amount to another and lands exactly", () => {
    expect(easeExplode(0, 0.6, 0)).toBe(0);
    expect(easeExplode(0, 0.6, 1)).toBe(0.6);
    expect(easeExplode(0, 0.6, 0.5)).toBeGreaterThan(0.3);
    expect(easeExplode(0.6, 0, 2)).toBe(0);
  });

  it("moves points between their exploded and assembled places", () => {
    const offset: Vec3 = [5, -2, 1];
    const shown = displayedPoint([1, 2, 3], offset);
    expect(shown).toEqual([6, 0, 4]);
    expect(assembledPoint(shown, offset)).toEqual([1, 2, 3]);
    expect(assembledPoint([1, 2, 3], null)).toEqual([1, 2, 3]);
  });
});
