import { describe, expect, it, vi } from "vite-plus/test";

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

describe("desktop AuthKit", () => {
  it.each(["sign-in", "sign-up"] as const)("sends %s back to Ink Build", async (screenHint) => {
    const openExternal = vi.fn(async (_url: string) => true);
    vi.stubEnv("VITE_INK_WORKOS_AUTHKIT_DOMAIN", "https://auth.ink.build");
    vi.stubEnv("VITE_INK_WORKOS_CLIENT_ID", "client_test");
    vi.stubGlobal("window", {
      desktopBridge: { openExternal },
      addEventListener: vi.fn(),
      localStorage: { getItem: () => null, setItem: vi.fn() },
      location: { protocol: "t3code:", origin: "t3code://app" },
    });
    try {
      vi.resetModules();
      const { startInkSignIn } = await import("./inkAccount");
      await startInkSignIn("/", { screenHint });
      const url = openExternal.mock.calls[0]![0];
      expect(url).toContain("redirect_uri=inkbuild%3A%2F%2Fapp%2Fauth%2Fcallback");
      expect(new URL(url).searchParams.get("screen_hint")).toBe(screenHint);
      window.location.protocol = "t3code-dev:";
      await startInkSignIn("/", { screenHint });
      expect(openExternal.mock.calls[1]![0]).toContain(
        "redirect_uri=inkbuild-dev%3A%2F%2Fapp%2Fauth%2Fcallback",
      );
      openExternal.mockResolvedValueOnce(false);
      await expect(startInkSignIn("/", { screenHint })).rejects.toThrow(
        "Could not open the sign-in page",
      );
      vi.mocked(window.localStorage.setItem).mockImplementationOnce(() => {
        throw new Error("quota");
      });
      await expect(startInkSignIn("/", { screenHint })).rejects.toThrow("local storage");
      expect(openExternal).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
