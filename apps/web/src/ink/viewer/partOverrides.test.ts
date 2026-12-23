import { describe, expect, it } from "vite-plus/test";

import { composePartOverrides, type OverrideLayers } from "./partOverrides";

const PLAIN: OverrideLayers = {
  overlay: false,
  pose: new Map(),
  agent: null,
  inspect: null,
  isolate: null,
  hidden: [],
  explode: null,
};
/** The layers over a scene of `paths`, which here match a text key exactly. */
const compose = (paths: readonly string[], layers: Partial<OverrideLayers>) =>
  composePartOverrides(
    { ...PLAIN, ...layers },
    {
      getInstancePaths: () => [...paths],
      matchParts: (query) => paths.flatMap((path, i) => (path === query ? [i] : [])),
    },
  );

describe("composePartOverrides", () => {
  it("never fades the whole model between two layers, or around a part that is hidden", () => {
    const paths = ["frame", "motor", "screw"];
    const solid = (layers: Partial<OverrideLayers>) => {
      const map = compose(paths, layers);
      return paths.filter((_, i) => !(map?.get(i) ?? map?.get("*"))?.ghost);
    };
    // The user's own look wins over a flow and the agent, and the newer look over the older.
    expect(solid({ inspect: [1], isolate: [0] })).toEqual(["frame"]);
    expect(solid({ inspect: [1], overlay: true })).toEqual(["motor"]);
    expect(solid({ isolate: [1], agent: { ghosting: true, keepParts: ["frame"] } })).toEqual([
      "motor",
    ]);
    // Nothing left to look at, so nothing fades around it.
    expect(solid({ inspect: [1], hidden: [1] })).toEqual(paths);
    expect(solid({ hidden: [0], agent: { ghosting: true, keepParts: ["frame"] } })).toEqual(paths);
    expect(compose(paths, { inspect: [1], hidden: [2] })?.get(2)).toEqual({
      ghost: true,
      hidden: true,
    });
  });
});
