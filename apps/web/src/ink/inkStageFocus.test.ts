import { describe, expect, it, vi } from "vite-plus/test";

import { focusQueryCandidates, showPartInStage } from "./inkStageFocus";

/** Mirrors the runtime: `selectPart` answers matched indices (`[]` on a miss, which is truthy). */
function fakeViewport(knows: readonly string[]) {
  const calls: string[] = [];
  return {
    calls,
    selectPart: (query: string | null) => {
      calls.push(`select:${String(query)}`);
      return typeof query === "string" && knows.includes(query) ? [0] : [];
    },
    focusPart: (query: string, animate?: boolean) => {
      calls.push(`focus:${query}:${String(animate)}`);
      return knows.includes(query);
    },
  };
}

describe("showPartInStage", () => {
  it("reveals the stage, frames the part smoothly, highlights it and records the selection", () => {
    const viewport = fakeViewport(["root/arm/screw-0"]);
    const reveal = vi.fn();
    const select = vi.fn();
    expect(showPartInStage("root/arm/screw-0", viewport, true, { reveal, select })).toBe("shown");
    expect(reveal).toHaveBeenCalledOnce();
    expect(viewport.calls).toEqual(["focus:root/arm/screw-0:true", "select:root/arm/screw-0"]);
    expect(select).toHaveBeenCalledWith("root/arm/screw-0");
  });

  it("falls back from grouped BOM shorthand like /(stator rotor) to the parent sub-assembly", () => {
    expect(focusQueryCandidates("root/gimbal/yoke/tilt/(stator rotor)")).toEqual([
      "root/gimbal/yoke/tilt/(stator rotor)",
      "root/gimbal/yoke/tilt",
      "root/gimbal/yoke/tilt/stator",
    ]);
    const viewport = fakeViewport(["root/gimbal/yoke/tilt"]);
    const select = vi.fn();
    expect(
      showPartInStage("root/gimbal/yoke/tilt/(stator rotor)", viewport, true, {
        reveal: () => undefined,
        select,
      }),
    ).toBe("shown");
    expect(select).toHaveBeenCalledWith("root/gimbal/yoke/tilt");
  });

  it("says a loaded scene is missing the part, and keeps the current highlight", () => {
    const viewport = fakeViewport([]);
    const select = vi.fn();
    expect(showPartInStage("root/gone", viewport, true, { reveal: () => undefined, select })).toBe(
      "missing",
    );
    expect(select).not.toHaveBeenCalled();
    // selectPart on a miss would clear what the user already had highlighted.
    expect(viewport.calls.some((call) => call.startsWith("select:"))).toBe(false);
  });

  it("records no hit when framing worked but the selection came back empty", () => {
    const select = vi.fn();
    const viewport = {
      focusPart: () => true,
      selectPart: (): number[] => [],
    };
    expect(showPartInStage("root/arm", viewport, true, { reveal: () => undefined, select })).toBe(
      "missing",
    );
    expect(select).not.toHaveBeenCalled();
  });

  it("stays pending, still revealing the stage, before the viewport or its scene is ready", () => {
    const reveal = vi.fn();
    const hooks = { reveal, select: () => undefined };
    expect(showPartInStage("root/a", null, true, hooks)).toBe("pending");
    const viewport = fakeViewport(["root/a"]);
    expect(showPartInStage("root/a", viewport, false, hooks)).toBe("pending");
    expect(viewport.calls).toEqual([]);
    expect(reveal).toHaveBeenCalledTimes(2);
  });
});
