import { expect, it, vi } from "vite-plus/test";

import { chatImagePreview } from "./chatImagePreview";

it("preserves guest and signed URLs and skips local images", () => {
  vi.stubGlobal("location", new URL("https://ink.test/chat"));
  try {
    const guest = "/api/guest/attachment?share=abc&id=def";
    const signed = "https://host.test/api/assets/token/file.png";
    vi.stubGlobal("devicePixelRatio", 3);
    expect(chatImagePreview(guest, "tile")).toBe(guest + "&inkPreview=tile3");
    vi.stubGlobal("devicePixelRatio", 2);
    expect(chatImagePreview(signed, "single")).toBe(signed + "?inkPreview=single2");
    for (const src of ["blob:https://ink.test/abc", "http://127.0.0.1:3000/api/assets/token/img"]) {
      expect(chatImagePreview(src, "tile")).toBe(src);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
