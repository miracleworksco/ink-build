import { describe, expect, it } from "vite-plus/test";

import { safeReturnPath } from "./inkAccount";

describe("safeReturnPath", () => {
  it("keeps same-origin paths, including desktop hash routes", () => {
    expect(safeReturnPath("/settings?tab=connect#section")).toBe("/settings?tab=connect#section");
    expect(safeReturnPath("/#/settings")).toBe("/#/settings");
  });

  it("falls back to the root for anything that could leave the origin", () => {
    for (const returnTo of [
      null,
      "",
      "https://evil.example/",
      "//evil.example/",
      "/\\evil.example/",
      "/\\/evil.example",
      "javascript:alert(1)",
      "settings",
    ]) {
      expect(safeReturnPath(returnTo)).toBe("/");
    }
  });
});
