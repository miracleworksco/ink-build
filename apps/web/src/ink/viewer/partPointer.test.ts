import { describe, expect, it, vi } from "vite-plus/test";

import type { ViewportHandle } from "../vendor/ink-viewport.js";
import type { VisibleRows } from "../vendor/player/player";
import { placePointer, uniqueOccurrence } from "./partPointer";
import { applyCameraCommand } from "./viewportCamera";

const FRAME = { width: 800, height: 600, left: 100, right: 700, top: 80, bottom: 520 };

/** The renderer's CSS pixel centers at 2x with jitter [0.25, -0.25]. */
function scanline(
  runs: [number, number][],
  scene: [number, number] | null,
  row = 600,
  jitter: [number, number] = [0.25, -0.25],
): VisibleRows["rows"][number] {
  const x = (column: number) => (column + 0.5 + jitter[0]) / 2;
  return {
    y: (row + 0.5 + jitter[1]) / 2,
    complete: true,
    runs: runs.map(([a, b]) => [x(a), x(b)] as const),
    scene: scene && [x(scene[0]), x(scene[1])],
  };
}

const place = (...rows: VisibleRows["rows"]) => placePointer(FRAME, { pixel: [0.5, 0.5], rows });

describe("part pointer", () => {
  it("requires one occurrence, never a group, fuzzy match or repeated sibling", () => {
    const paths = ["rack/l/arm", "rack/r/arm", "rack/r/arm-10", "rack/r/arm-1"];
    expect(uniqueOccurrence(paths, "rack/l/arm")).toBe(0);
    expect(uniqueOccurrence(paths, " ARM-1 ")).toBe(3);
    for (const part of ["arm", "rack/r", "rm-10", "missing", "*", ""]) {
      expect(uniqueOccurrence(paths, part)).toBe(-1);
    }
    expect(uniqueOccurrence(["rack/pin", "rack/pin"], "rack/pin")).toBe(-1);
    expect(uniqueOccurrence(["rack/pin", "pin/holder"], "pin")).toBe(-1);
  });

  it("anchors to the visible surface in CSS pixels, preferring the unoccupied side", () => {
    expect(place(scanline([[600, 870]], [600, 870]))).toEqual({
      side: "right",
      x: 429.375,
      y: 300.125,
    });
    // The more spacious side has another body in it.
    expect(place(scanline([[600, 870]], [600, 1000]))).toEqual({
      side: "left",
      x: 306.375,
      y: 300.125,
    });
  });

  it("looks beyond the center row for a clear backdrop", () => {
    const center = scanline([[600, 870]], [400, 1200], 600, [0, 0]);
    const higher = scanline([[600, 870]], [600, 870], 470, [0, 0]);
    expect(place(center, higher)?.y).toBe(235.25);
  });

  it("never bridges a hole in a thin silhouette or points at a hidden instance", () => {
    expect(
      place(
        scanline(
          [
            [600, 600],
            [870, 870],
          ],
          [600, 870],
        ),
      )?.x,
    ).toBe(435.375);
    expect(place(scanline([], [600, 870]))).toBeNull();
    expect(place({ ...scanline([[600, 870]], [600, 870]), complete: false })).toBeNull();
    expect(place(scanline([[0, 80]], [0, 80]))).toBeNull();
    expect(place(scanline([[200, 1399]], [200, 1399]))).toBeNull();
    expect(place(scanline([], null))).toBeNull();
  });

  it("only indicates successful agent focus commands and leaves selection untouched", () => {
    const viewport = {
      focusPart: vi.fn((part: string) => part === "root/arm"),
      setView: vi.fn(),
      selectPart: vi.fn(),
    };
    const pointAt = vi.fn();
    const camera = { syncWhenSettled: vi.fn(), cancel: vi.fn() };
    for (const command of [
      { focus: "root/arm" },
      { focus: "missing" },
      { view: "top" },
      { focus: "root/arm", view: "front" },
      { focus: "missing", view: "left" },
    ] as const) {
      applyCameraCommand(
        viewport as unknown as ViewportHandle,
        { type: "camera_command", ...command },
        camera,
        pointAt,
      );
    }
    expect(pointAt.mock.calls).toEqual([["root/arm"], [null], [null], ["root/arm"], [null]]);
    expect(viewport.focusPart).toHaveBeenCalledWith("root/arm", true, "front");
    expect(viewport.setView.mock.calls).toEqual([
      ["top", true],
      ["left", true],
    ]);
    expect(viewport.selectPart).not.toHaveBeenCalled();
  });
});
