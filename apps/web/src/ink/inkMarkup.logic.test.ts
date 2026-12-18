import { afterEach, describe, expect, it } from "vite-plus/test";
import { useInkMarkupStore } from "./InkMarkupOverlay";

import {
  MAX_POINTS_PER_STROKE,
  MAX_STROKES,
  MAX_TOTAL_POINTS,
  MARKUP_HALO_COLOR,
  MARKUP_INK_COLOR,
  arrowWingsNorm,
  buildMarkupContextLine,
  cameraPoseMoved,
  commitMarkupStroke,
  extendMarkupStroke,
  fitMarkupOutputSize,
  formatMarkupFileName,
  formatMarkupMm,
  fromMarkupCoord,
  promptWithSelectedPart,
  renderMarkupStrokes,
  samplePickCoords,
  sanitizeMarkupLabel,
  shortPartName,
  strokeWidthPx,
  toMarkupCoord,
  withSpatialContext,
  type MarkupCanvasContext,
  type MarkupPoint,
  type MarkupStroke,
} from "./inkMarkup.logic";

const at = (x: number, y: number, w = 800, h = 600): MarkupPoint => toMarkupCoord(x, y, w, h)!;

describe("markup coordinates", () => {
  it("stay locked to the projection across width and DPR changes (desktop parity)", () => {
    const pt = toMarkupCoord(620, 350, 1000, 800)!;
    const [x, y] = fromMarkupCoord(pt, 1460, 800);
    expect(x).toBeCloseTo(850, 4);
    expect(y).toBeCloseTo(350, 4);
    const [sx, sy] = fromMarkupCoord(pt, 730, 400);
    expect(sx).toBeCloseTo(425, 4);
    expect(sy).toBeCloseTo(175, 4);
  });

  it("rejects non-finite, extreme and zero-size input", () => {
    expect(toMarkupCoord(Number.NaN, 10, 800, 600)).toBeNull();
    expect(toMarkupCoord(10, Number.POSITIVE_INFINITY, 800, 600)).toBeNull();
    expect(toMarkupCoord(1e9, 10, 800, 600)).toBeNull();
    expect(toMarkupCoord(10, 10, 0, 600)).toBeNull();
    expect(toMarkupCoord(10, 10, 800, 0)).toBeNull();
  });

  it("scales stroke width with height inside its clamp", () => {
    expect(strokeWidthPx(100)).toBe(3.2);
    expect(strokeWidthPx(1000)).toBeCloseTo(5.8, 6);
    expect(strokeWidthPx(5000)).toBe(7.5);
  });

  it("caps output dimensions to the max long edge while preserving aspect ratio", () => {
    expect(fitMarkupOutputSize(1930, 1193)).toEqual([1280, 791]);
    expect(fitMarkupOutputSize(800, 600)).toEqual([800, 600]);
    expect(fitMarkupOutputSize(600, 2000, 1000)).toEqual([300, 1000]);
  });
});

describe("stroke building", () => {
  it("drops freehand samples closer than the minimum step and caps points", () => {
    const points: MarkupPoint[] = [[0, 0]];
    expect(extendMarkupStroke("draw", points, [0.001, 0])).toBe(false);
    expect(extendMarkupStroke("draw", points, [0.01, 0])).toBe(true);
    expect(points).toHaveLength(2);
    const full: MarkupPoint[] = Array.from({ length: MAX_POINTS_PER_STROKE }, (_, i) => [i, 0]);
    expect(extendMarkupStroke("draw", full, [9999, 0])).toBe(false);
  });

  it("keeps an arrow to its start and a moving tip", () => {
    const points: MarkupPoint[] = [[0, 0]];
    extendMarkupStroke("arrow", points, [0.1, 0]);
    extendMarkupStroke("arrow", points, [0.2, 0.1]);
    expect(points).toEqual([
      [0, 0],
      [0.2, 0.1],
    ]);
  });

  it("evicts the oldest strokes past the stroke and point budgets", () => {
    let strokes: readonly MarkupStroke[] = [];
    for (let i = 0; i < MAX_STROKES + 3; i++) {
      strokes = commitMarkupStroke(strokes, { tool: "draw", points: [[i, 0]] });
    }
    expect(strokes).toHaveLength(MAX_STROKES);
    expect(strokes[0]!.points[0]![0]).toBe(3);

    const big = (tag: number): MarkupStroke => ({
      tool: "draw",
      points: Array.from({ length: 256 }, (_, i) => [tag, i] as const),
    });
    let heavy: readonly MarkupStroke[] = [];
    for (let i = 0; i < 5; i++) heavy = commitMarkupStroke(heavy, big(i));
    expect(heavy.reduce((n, s) => n + s.points.length, 0)).toBeLessThanOrEqual(MAX_TOTAL_POINTS);
    expect(heavy.map((s) => s.points[0]![0])).toEqual([1, 2, 3, 4]);
    expect(commitMarkupStroke(heavy, { tool: "draw", points: [] })).toBe(heavy);
  });

  it("gives arrows V wings only past the minimum length", () => {
    expect(arrowWingsNorm([0, 0], [0.01, 0])).toBeNull();
    const wings = arrowWingsNorm([0, 0], [0.2, 0])!;
    expect(wings[0][0]).toBeLessThan(0.2);
    expect(wings[0][1]).toBeCloseTo(-wings[1][1], 9);
    expect(Math.abs(wings[0][1])).toBeGreaterThan(0);
  });
});

describe("pick sampling", () => {
  it("samples a closed loop's center first", () => {
    const loop: MarkupStroke = {
      tool: "draw",
      points: [at(460, 300), at(400, 360), at(340, 300), at(400, 240), at(455, 295)],
    };
    const coords = samplePickCoords(loop, 800, 600);
    expect(coords[0]![0]).toBeCloseTo(400, -1);
    expect(coords[0]![1]).toBeCloseTo(300, -1);
    expect(coords.length).toBeLessThanOrEqual(5);
  });

  it("does not sample the center of a concave loop that lies outside it", () => {
    const concave: MarkupStroke = {
      tool: "draw",
      points: [at(200, 200), at(200, 400), at(400, 400), at(400, 380), at(220, 380), at(220, 220)],
    };
    const coords = samplePickCoords(concave, 800, 600);
    expect(coords.some(([x, y]) => Math.abs(x - 300) < 2 && Math.abs(y - 300) < 2)).toBe(false);
  });

  it("samples an arrow's tip first, with a cross around it", () => {
    const arrow: MarkupStroke = { tool: "arrow", points: [at(100, 100), at(500, 300)] };
    const coords = samplePickCoords(arrow, 800, 600);
    expect(coords[0]![0]).toBeCloseTo(500, 3);
    expect(coords[0]![1]).toBeCloseTo(300, 3);
    expect(coords).toHaveLength(5);
  });

  it("spreads samples along an open line and skips off-canvas points", () => {
    const line: MarkupStroke = {
      tool: "draw",
      points: Array.from({ length: 20 }, (_, i) => at(i * 50, 300)),
    };
    const coords = samplePickCoords(line, 800, 600);
    expect(coords.length).toBeGreaterThan(0);
    expect(coords.every(([x]) => x >= 0 && x < 800)).toBe(true);
    expect(coords[0]![0]).toBeCloseTo(0, 3);
  });
});

function recordingContext() {
  const calls: string[] = [];
  const styles: Array<{ stroke: unknown; width: number }> = [];
  const ctx = {
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
    beginPath: () => calls.push("beginPath"),
    moveTo: () => calls.push("moveTo"),
    lineTo: () => calls.push("lineTo"),
    quadraticCurveTo: () => calls.push("quad"),
    arc: () => calls.push("arc"),
    fill: () => calls.push("fill"),
    stroke: () => {
      calls.push("stroke");
      styles.push({ stroke: ctx.strokeStyle, width: ctx.lineWidth });
    },
  } as unknown as MarkupCanvasContext;
  return { ctx, calls, styles };
}

describe("renderMarkupStrokes", () => {
  it("draws a dark halo pass, then crisp red ink, with round caps", () => {
    const { ctx, calls, styles } = recordingContext();
    const strokes: MarkupStroke[] = [
      { tool: "draw", points: [at(100, 100), at(150, 120), at(200, 100), at(250, 140)] },
      { tool: "arrow", points: [at(300, 300), at(500, 300)] },
      { tool: "draw", points: [at(600, 500)] },
    ];
    renderMarkupStrokes(ctx, strokes, 800, 600);
    expect(styles.map((s) => s.stroke)).toEqual([
      MARKUP_HALO_COLOR,
      MARKUP_HALO_COLOR,
      MARKUP_INK_COLOR,
      MARKUP_INK_COLOR,
    ]);
    expect(styles[0]!.width).toBeGreaterThan(styles[2]!.width);
    expect(styles[2]!.width).toBeCloseTo(strokeWidthPx(600), 6);
    expect(calls.filter((c) => c === "quad")).toHaveLength(4);
    expect(calls.filter((c) => c === "arc")).toHaveLength(2);
    expect(ctx.lineCap).toBe("round");
    expect(ctx.lineJoin).toBe("round");
  });

  it("draws nothing without strokes or size", () => {
    const { ctx, calls } = recordingContext();
    renderMarkupStrokes(ctx, [], 800, 600);
    renderMarkupStrokes(ctx, [{ tool: "draw", points: [[0, 0]] }], 0, 600);
    expect(calls).toEqual([]);
  });
});

describe("agent context", () => {
  it("builds a compact line with kinds, parts, selection and camera (deduping selected part)", () => {
    const line = buildMarkupContextLine({
      strokes: [
        { tool: "draw", points: [[0, 0]] },
        { tool: "arrow", points: [[0, 0]] },
      ],
      hitsByStroke: [
        [{ part: "root/gimbal/yoke", point: [1.25, -0.04, 30] }],
        [{ part: "root/gimbal/yoke" }, { part: 'root/"evil"]\n' }],
      ],
      selectedPart: "root/gimbal/yoke",
      camera: { eye: [120, -180.04, 95.55], target: [0, 0, 20] },
    });
    expect(line).toBe(
      '[3D Markup attached: 2 marks (1 freehand, 1 arrow) over "root/gimbal/yoke" at (1.3, 0, 30) mm, "root/evil"; camera eye (120, -180, 95.5) -> target (0, 0, 20)]',
    );
    const withDistinctSelection = buildMarkupContextLine({
      strokes: [{ tool: "draw", points: [[0, 0]] }],
      hitsByStroke: [[{ part: "root/gimbal/yoke" }]],
      selectedPart: "root/gimbal/motor",
    });
    expect(withDistinctSelection).toBe(
      '[3D Markup attached: 1 freehand mark over "root/gimbal/yoke"; selected "root/gimbal/motor"]',
    );
  });

  it("formats concise readable markup filenames", () => {
    expect(
      formatMarkupFileName({
        strokes: [
          { tool: "draw", points: [[0, 0]] },
          { tool: "arrow", points: [[0, 0]] },
        ],
        hitsByStroke: [[{ part: "root/gimbal/yoke" }]],
      }),
    ).toBe("3d-markup-2-marks-yoke.png");
    expect(formatMarkupFileName({ strokes: [{ tool: "draw", points: [[0, 0]] }] })).toBe(
      "3d-markup-1-mark.png",
    );
  });

  it("omits absent clauses and returns null without strokes", () => {
    expect(buildMarkupContextLine({ strokes: [] })).toBeNull();
    expect(buildMarkupContextLine({ strokes: [{ tool: "arrow", points: [[0, 0]] }] })).toBe(
      "[3D Markup attached: 1 arrow]",
    );
    expect(
      buildMarkupContextLine({
        strokes: [
          { tool: "draw", points: [[0, 0]] },
          { tool: "draw", points: [[0, 0]] },
        ],
      }),
    ).toBe("[3D Markup attached: 2 freehand marks]");
  });

  it("sanitizes labels and formats millimetres like the desktop", () => {
    expect(sanitizeMarkupLabel('  a\u0000b [c] "d" `e`  ')).toBe("a b c d e");
    expect(sanitizeMarkupLabel("x".repeat(400))).toHaveLength(160);
    expect(formatMarkupMm(-0.04)).toBe("0");
    expect(formatMarkupMm(12)).toBe("12");
    expect(formatMarkupMm(12.34)).toBe("12.3");
  });

  it("prepends spatial context once, and never in front of a command", () => {
    expect(withSpatialContext("why is this loose?", "[ctx]")).toBe("[ctx]\nwhy is this loose?");
    expect(withSpatialContext("", "[ctx]")).toBe("[ctx]");
    expect(withSpatialContext("[ctx]\nhi", "[ctx]")).toBe("[ctx]\nhi");
    expect(withSpatialContext("/side check", "[ctx]")).toBe("/side check");
  });

  it("names the selected part only when the prompt does not already", () => {
    expect(promptWithSelectedPart("make this thicker", "root/arm")).toBe(
      '[Selected in 3D: part "root/arm"]\nmake this thicker',
    );
    expect(promptWithSelectedPart("make `root/arm` thicker", "root/arm")).toBeNull();
    expect(promptWithSelectedPart("   ", "root/arm")).toBeNull();
    expect(promptWithSelectedPart("/compact", "root/arm")).toBeNull();
    expect(promptWithSelectedPart('[Selected in 3D: part "x"]\nhi', "root/arm")).toBeNull();
  });

  it("shortens part paths to their last segment", () => {
    expect(shortPartName("root/gimbal/yoke")).toBe("yoke");
    expect(shortPartName("yoke")).toBe("yoke");
    expect(shortPartName("root/gimbal/")).toBe("gimbal");
  });
});

describe("cameraPoseMoved", () => {
  const pose = { eye: [120, -180, 95], target: [0, 0, 20] } as const;
  it("ignores float noise and catches real moves", () => {
    expect(cameraPoseMoved(pose, { eye: [120.00001, -180, 95], target: [0, 0, 20] })).toBe(false);
    expect(cameraPoseMoved(pose, { eye: [121, -180, 95], target: [0, 0, 20] })).toBe(true);
    expect(cameraPoseMoved(pose, { eye: [120, -180, 95], target: [0, 1, 20] })).toBe(true);
  });
});

describe("useInkMarkupStore lifecycle", () => {
  afterEach(() => {
    useInkMarkupStore.setState({
      active: false,
      tool: "draw",
      strokes: [],
      history: [],
      future: [],
      anchorPose: null,
      stageSource: () => null,
      compositing: false,
      attachToComposer: null,
    });
  });

  it("keeps unattached marks when exiting drawing mode and drops them on real camera orbit", () => {
    const store = useInkMarkupStore.getState();
    const initialPose = { eye: [120, -180, 95] as const, target: [0, 0, 20] as const };
    store.setActive(true);
    store.addStroke(
      {
        tool: "draw",
        points: [
          [0, 0],
          [0.1, 0.1],
        ],
      },
      initialPose,
    );
    store.setActive(false);

    expect(useInkMarkupStore.getState().active).toBe(false);
    expect(useInkMarkupStore.getState().strokes).toHaveLength(1);

    // Sub-threshold noise keeps marks intact; real orbit clears stale marks.
    store.noteCameraPose({ eye: [120.00001, -180, 95], target: [0, 0, 20] });
    expect(useInkMarkupStore.getState().strokes).toHaveLength(1);
    store.noteCameraPose({ eye: [140, -160, 95], target: [0, 0, 20] });
    expect(useInkMarkupStore.getState().strokes).toHaveLength(0);
  });

  it("undoes a clear until the camera moves away from the marks", () => {
    const store = useInkMarkupStore.getState();
    const pose = { eye: [120, -180, 95] as const, target: [0, 0, 20] as const };
    const line: MarkupStroke = {
      tool: "draw",
      points: [
        [0, 0],
        [0.1, 0.1],
      ],
    };
    store.addStroke(line, pose);
    store.addStroke({ ...line, tool: "arrow" }, pose);
    store.clearStrokes();
    expect(useInkMarkupStore.getState().strokes).toHaveLength(0);

    store.undo();
    expect(useInkMarkupStore.getState().strokes.map(({ tool }) => tool)).toEqual(["draw", "arrow"]);
    store.undo();
    store.undo();
    expect(useInkMarkupStore.getState()).toMatchObject({
      strokes: [],
      history: [],
      anchorPose: pose,
    });
    store.redo();
    expect(useInkMarkupStore.getState().strokes).toEqual([line]);
    store.addStroke(line, pose);
    store.redo();
    expect(useInkMarkupStore.getState().strokes).toEqual([line, line]);
    store.undo();
    store.undo();
    store.noteCameraPose({ eye: [140, -160, 95], target: [0, 0, 20] });
    store.redo();
    expect(useInkMarkupStore.getState().strokes).toHaveLength(0);

    store.addStroke(line, pose);
    store.clearStrokes();
    store.noteCameraPose({ eye: [140, -160, 95], target: [0, 0, 20] });
    store.undo();
    expect(useInkMarkupStore.getState()).toMatchObject({
      strokes: [],
      history: [],
      anchorPose: null,
    });

    // Draw in a new view before its camera probe arrives.
    const moved = { eye: [140, -160, 95] as const, target: [0, 0, 20] as const };
    store.addStroke(line, pose);
    store.undo();
    store.addStroke(line, moved);
    store.noteCameraPose(moved);
    expect(useInkMarkupStore.getState().strokes).toEqual([line]);
    store.reset();

    // An orbit the settle probe has not reported yet still keeps cleared marks from coming back.
    let eye = [120, -180, 95];
    const viewport = { player: { getCameraState: () => ({ eye, center: [0, 0, 20] }) } };
    store.setStageSource(() => ({ viewport, canvas: null }) as never);
    store.addStroke(line, pose);
    store.clearStrokes();
    eye = [140, -160, 95];
    store.undo();
    expect(useInkMarkupStore.getState()).toMatchObject({ strokes: [], history: [] });
  });
});
