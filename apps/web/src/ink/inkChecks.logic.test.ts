import { expect, it } from "vite-plus/test";
import { readInkCoverage } from "./inkEvidence.logic";
import { checkText, summarizeChecks } from "./inkChecks.logic";

it("keeps the measurement, unit and limit while removing source locations and expressions", () => {
  expect(
    checkText("Wall too thin in panel.ink:7: 1/4 mm. Speed <= 30 mm/s, density >= 1 g/cm³."),
  ).toBe("Wall too thin 1/4 mm. Speed ≤ 30 mm/s, density ≥ 1 g/cm³.");
  expect(
    checkText(
      "At /home/me/Ink Projects/plate.ink:11:4: thin_wall near `pivot_pin` (subtract a (min 0 g))",
    ),
  ).toBe("thin wall near pivot pin");
  expect(checkText("Ink could not read arm-mount.ink.")).toBe("Ink could not read arm-mount.ink.");
  expect(checkText("Make the turn gentler (docs/IR.md, Paths)")).toBe("Make the turn gentler");
  expect(
    checkText(
      "Division by zero at 3 of 8 sample points (e.g. at [0,1,2]). An undefined case gives 0. Guard it, e.g. divide by (max d 1e-9)",
    ),
  ).toBe("Division by zero at 3 of 8 sample points.");
  expect(checkText("Ink Verify found a gap of 2 mm. `ink check --load`")).toBe(
    "Ink Verify found a gap of 2 mm.",
  );
});

it("never hides a failed command behind a passing design check", () => {
  expect(
    summarizeChecks(
      [
        { name: "clearance", status: "pass", detail: "" },
        { name: "checks", status: "fail", detail: "ink check exited with code 1" },
      ],
      "ready",
    ),
  ).toMatchObject({ tone: "fail", fail: 1, total: 2 });
});

it("counts unrun groups separately from individual results and incomplete groups", () => {
  const coverage = readInkCoverage({
    manufacturing: { state: "passed" },
    clearance: { state: "incomplete" },
  });
  expect(
    summarizeChecks([{ name: "Fit", status: "pass", detail: "" }], "ready", coverage),
  ).toMatchObject({
    pass: 1,
    total: 1,
    notRunGroups: 3,
    incomplete: true,
    tone: "idle",
  });
});
