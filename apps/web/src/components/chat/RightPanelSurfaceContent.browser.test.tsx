import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { makeBomReport, makeBuyItem, seedProcurementStore } from "../../ink/testHelpers";
import { useInkProcurementStore } from "../../ink/useInkProcurement";
import type { RightPanelSurface } from "../../rightPanelStore";
import { RightPanelSurfaceContent } from "./RightPanelSurfaceContent";

it("drops unfinished part pictures when leaving Parts for a tab that still has to load", async () => {
  const yoke = makeBuyItem({
    id: "yoke",
    name: "Yoke",
    thumbnail_url: "/api/ink/part-thumbnail/yoke.png",
  });
  using _store = seedProcurementStore({
    setState: (state) => useInkProcurementStore.setState(state),
    report: makeBomReport({
      buy_by_vendor: [
        {
          vendor: "McMaster-Carr",
          matched_vendor: true,
          line_count: 1,
          total_quantity: 1,
          priced_subtotal_usd: 0,
          order_subtotal_usd: 0,
          priced_lines: 0,
          unpriced_lines: 1,
          items: [yoke],
        },
      ],
    }),
    stubGlobal,
  });
  const props = {
    visible: true,
    files: { projectName: null },
    threadRef: {
      environmentId: EnvironmentId.make("workshop"),
      threadId: ThreadId.make("thread"),
    },
  } as Parameters<typeof RightPanelSurfaceContent>[0];
  // Enqueue the offscreen row without waiting for intersection. Native lazy loading
  // keeps the picture unfinished while we switch tabs.
  using _observer = stubGlobal("IntersectionObserver", undefined);
  function Panel() {
    const [kind, setKind] = useState<"parts" | "printers">("parts");
    return (
      <div style={{ paddingTop: 20_000 }}>
        <button type="button" onClick={() => setKind(kind === "parts" ? "printers" : "parts")}>
          Switch tab
        </button>
        <RightPanelSurfaceContent
          {...props}
          surface={{ id: kind, kind } as RightPanelSurface}
          surfaces={[{ id: kind, kind } as RightPanelSurface]}
          activeSurfaceId={kind}
        />
      </div>
    );
  }
  await using screen = await render(<Panel />);
  const toggle = screen.getByRole("button", { name: "Switch tab" }).element() as HTMLButtonElement;
  const pendingPicture = () =>
    vi.waitFor(() => {
      const image = screen.container.querySelector("img");
      expect(image).not.toBeNull();
      expect(image!.getAttribute("src")).toBe(yoke.thumbnail_url);
      expect(image!.complete).toBe(false);
      return image!;
    });
  const image = await pendingPicture();

  // Check the first commit before the Printers import can resolve and replace hidden rows.
  flushSync(() => toggle.click());
  expect(image.isConnected).toBe(false);
  await Promise.resolve(); // Detached images clear their sources in a microtask.
  expect(image.getAttribute("src")).toBeNull();

  toggle.click();
  expect(await pendingPicture()).not.toBe(image);
});
