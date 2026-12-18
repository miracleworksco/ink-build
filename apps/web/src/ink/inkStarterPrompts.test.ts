import { describe, expect, it } from "vite-plus/test";

import { getInkStarterPrompts, shouldShowInkStarterPrompts } from "./inkStarterPrompts";

describe("inkStarterPrompts", () => {
  it("provides concise hardware build examples for empty projects", () => {
    const prompts = getInkStarterPrompts();
    expect(prompts.map((entry) => entry.label)).toEqual([
      "Robot mechanism",
      "Custom enclosure",
      "Desktop organizer",
      "Mechanical keyboard",
    ]);
    for (const entry of prompts) {
      expect(entry.prompt.length).toBeGreaterThan(20);
    }
  });

  it("shows starter chips only once a resolved Ink Build project has settled as blank", () => {
    expect(
      shouldShowInkStarterPrompts({
        enabled: true,
        hasResolvedProject: true,
        isScratchDraft: false,
        settledEmptyProject: true,
      }),
    ).toBe(true);
    expect(
      shouldShowInkStarterPrompts({
        enabled: true,
        hasResolvedProject: true,
        isScratchDraft: false,
        settledEmptyProject: false,
      }),
    ).toBe(false);
    expect(
      shouldShowInkStarterPrompts({
        enabled: true,
        hasResolvedProject: true,
        isScratchDraft: true,
        settledEmptyProject: true,
      }),
    ).toBe(false);
    expect(
      shouldShowInkStarterPrompts({
        enabled: false,
        hasResolvedProject: true,
        isScratchDraft: false,
        settledEmptyProject: true,
      }),
    ).toBe(false);
  });
});
