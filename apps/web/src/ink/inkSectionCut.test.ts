import { afterEach, describe, expect, it } from "vite-plus/test";

import { mm } from "./inkMeasure.logic";
import {
  formatSectionOffset,
  sectionCutPlane,
  sectionSliderStep,
  useInkSectionCutStore,
  type SceneBox,
} from "./inkSectionCut";

const BOX: SceneBox = [
  [-20, 0, 10],
  [340, 162, 62],
];

afterEach(() => {
  useInkSectionCutStore.getState().close();
  useInkSectionCutStore.setState({ axis: 1 });
});

describe("section cut", () => {
  it("opens on the model's mid-plane, keeping the half away from the camera", () => {
    const store = useInkSectionCutStore.getState;
    store().toggle();
    // Waits for the stage to place it.
    expect(sectionCutPlane()).toBeNull();
    // The home view's camera sits at −Y, so the cut keeps +Y and its face looks back at the camera.
    store().place(BOX, [0.47, -0.67, 0.5]);
    expect(sectionCutPlane()).toEqual({ origin: [0, 81, 0], normal: [0, 1, 0] });
    store().flip();
    expect(sectionCutPlane()?.normal).toEqual([0, -1, 0]);
  });

  it("re-places on an axis change, clamps to the box and closes cleanly", () => {
    const store = useInkSectionCutStore.getState;
    store().toggle();
    store().place(BOX, [0.47, -0.67, 0.5]);
    store().setAxis(0);
    expect(store().position).toBeNull();
    // The camera sits at +X now, so the cut keeps −X.
    store().place(BOX, [0.47, -0.67, 0.5]);
    expect(sectionCutPlane()).toEqual({ origin: [160, 0, 0], normal: [-1, 0, 0] });
    store().setPosition(1000);
    expect(store().position).toBe(340);
    // A rebuilt, smaller model pulls the cut back inside.
    store().refit([
      [-20, 0, 10],
      [200, 162, 62],
    ]);
    expect(store().position).toBe(200);
    // It goes back where it was put once the box grows again, never past that.
    store().refit([
      [-20, 0, 10],
      [900, 162, 62],
    ]);
    expect(store().position).toBe(340);
    store().toggle();
    expect(store().active).toBe(false);
    expect(sectionCutPlane()).toBeNull();
  });

  it("resets a flipped cut on the chosen axis using the current camera", () => {
    const store = useInkSectionCutStore.getState;
    store().toggle();
    store().setAxis(2);
    store().place(BOX, [0, 0, 1]);
    store().setPosition(10.125);
    store().flip();
    store().reset();
    expect(sectionCutPlane()).toBeNull();
    store().place(BOX, [0, 0, 1]);
    expect(sectionCutPlane()).toEqual({ origin: [0, 0, 36], normal: [0, 0, -1] });
  });

  it("shows world millimetres without floating point noise", () => {
    expect(mm(-3.125)).toBe("-3.125 mm");
    expect(mm(0.1 + 0.2)).toBe("0.3 mm");
    expect(mm(-0.00001)).toBe("0 mm");
  });

  it("reads the offset from the mid-plane in millimetres", () => {
    expect(formatSectionOffset(81, BOX, 1)).toBe("0.0 mm");
    expect(formatSectionOffset(93.46, BOX, 1)).toBe("+12.5 mm");
    expect(formatSectionOffset(30, BOX, 2)).toBe("−6.0 mm");
    expect(sectionSliderStep(BOX, 0)).toBe(0.9);
    expect(
      sectionSliderStep(
        [
          [0, 0, 0],
          [1, 1, 1],
        ],
        0,
      ),
    ).toBe(0.01);
  });
});
