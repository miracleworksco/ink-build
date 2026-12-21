import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { InkModelOverlaysSection } from "./InkModelOverlaysSection";

it("keeps the full location visible and clickable in a narrow overlay panel", async () => {
  const label = "Mounting bracket and support rail collide at (12.25, −6.50, 43.00) mm";
  const onFocusWitness = vi.fn();
  await using screen = await render(
    <div style={{ width: 278 }}>
      <InkModelOverlaysSection
        modelOpen
        studies={[]}
        overlays={[
          {
            id: "verify:report",
            title: "Checks",
            visible: true,
            vectorCount: 0,
            polylineCount: 0,
            witnesses: [
              {
                id: "mount",
                label,
                severity: "error",
                geometry: { kind: "point", at_mm: [12.25, -6.5, 43] },
                radius_mm: 1,
              },
            ],
          },
        ]}
        activeOverlayIds={["verify:report"]}
        busyOverlayKey={null}
        flowPresentationByOverlay={{}}
        onSelectOverlay={vi.fn()}
        onFocusWitness={onFocusWitness}
      />
    </div>,
  );

  const location = screen.getByText(label).element();
  expect(location.scrollWidth).toBeLessThanOrEqual(location.clientWidth);
  expect(location.scrollHeight).toBeLessThanOrEqual(location.clientHeight);
  await screen.getByRole("button", { name: label }).click();
  expect(onFocusWitness).toHaveBeenCalledWith("verify:report", "mount");
});

it("wraps the range below a flow label and keeps both presentation controls reachable", async () => {
  const flow = {
    id: "flow:duct:velocity",
    title: "Velocity",
    visible: true,
    vectorCount: 0,
    polylineCount: 0,
    scalar: { min: 0, max: 24567, units: "mm/s", colormap: "viridis", opacity: 1 },
  } as const;
  await using screen = await render(
    <div data-testid="drawer" style={{ width: 224 }}>
      <InkModelOverlaysSection
        modelOpen
        studies={[{ name: "duct", kind: "flow", label: "Flow · Outlet" }]}
        overlays={[flow]}
        activeOverlayIds={[flow.id]}
        busyOverlayKey={null}
        flowPresentationByOverlay={{}}
        onSelectOverlay={vi.fn()}
        onSetFlowPresentation={vi.fn()}
      />
    </div>,
  );
  const label = screen.getByText("Outlet · Velocity").element();
  const range = screen.getByText("0–24567 mm/s").element();
  expect(range.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    label.getBoundingClientRect().bottom,
  );
  const row = label.closest("button")!;
  (screen.getByTestId("drawer").element() as HTMLElement).style.width = "178px";
  const group = screen.getByRole("group", { name: "Flow view" }).element();
  expect(group.lastElementChild!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    group.firstElementChild!.getBoundingClientRect().bottom,
  );
  row.focus();
  for (const name of ["Streamlines", "Cut plane"]) {
    await userEvent.tab();
    const action = screen.getByRole("button", { name });
    await expect.element(action).toHaveFocus();
    expect(getComputedStyle(action.element()).boxShadow).toContain("2px inset");
    expect(action.element().scrollWidth).toBeLessThanOrEqual(action.element().clientWidth);
  }
});
