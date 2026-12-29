import { describe, expect, it } from "vite-plus/test";

import { hostedPromptLinkScheme, normalizeSearchText } from "./utils";

it("targets Ink Build for hosted prompts and threads on production Windows only", () => {
  expect(hostedPromptLinkScheme("Win32", false)).toBe("inkbuild");
  expect(hostedPromptLinkScheme("Win32", true)).toBe("t3code");
  expect(hostedPromptLinkScheme("MacIntel", false)).toBe("t3code");
  expect(hostedPromptLinkScheme("Linux x86_64", false)).toBe("t3code");
  expect(hostedPromptLinkScheme("iPhone", false)).toBe("t3code");
});

describe("normalizeSearchText", () => {
  it("folds ASCII and Unicode labels to the same comparable form", () => {
    expect(normalizeSearchText("  Open\tIn  Editor \n")).toBe("open in editor");
    expect(normalizeSearchText("  Café Ｒésumé ")).toBe("cafe resume");
    expect(normalizeSearchText("ΛΌΓΟΣ λόγος")).toBe("λογοσ λογοσ");
  });
});
