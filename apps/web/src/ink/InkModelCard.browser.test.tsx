import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type { ComponentProps } from "react";

import "../index.css";

import { applyThemePalette } from "../themePalette";
import { refreshTheme } from "../hooks/useTheme";
import { textContrast } from "../../test/contrast";
import { render, stubGlobal } from "../../test/render";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadDetailsCard } from "../components/chat/ThreadDetailsCard";
import { PopoverCreateHandle } from "../components/ui/popover";
import { useRightPanelStore } from "../rightPanelStore";
import { InkStageFrameProbe } from "./viewer/stageFrame";
import { ornamentState } from "./fixtures/nameOrnament";
import { toastManager } from "../components/ui/toast";
import type {
  InkRequirementItem,
  InkRequirementsReport,
  InkRequirementsState,
} from "./inkEvidence.logic";
import { InkModelDetailsSections, type InkCheckSummary } from "./InkModelCard";
import { inkCheckKey } from "./inkOverlays.logic";
import { InkExportControl, InkExportList } from "./InkExportMenu";
import { decodeExportOptions, decodeExportResult } from "./inkExport.logic";
import { useInkExportStore } from "./useInkExport";
import { modelMass } from "./inkMass";
import { useInkViewerStore } from "./viewer/viewerStore";

const tooltipText = () =>
  document.querySelector('[data-slot="tooltip-popup"][data-open]')?.textContent;

const PASS: InkCheckSummary = { name: "Clearance", status: "pass", detail: "" };
const FAIL: InkCheckSummary = {
  name: "Interference",
  status: "fail",
  detail: "screw intersects the bearing",
  part: "root/gimbal/yoke/pivot-screw-0",
};
const THIN_WALL: InkCheckSummary = {
  name: "Model warning",
  status: "warn",
  detail: "thin wall near the pivot",
  part: "root/gimbal/yoke",
};
const OVERHANG: InkCheckSummary = {
  name: "Overhang",
  status: "warn",
  detail: "58° unsupported",
  part: "root/gimbal/base",
};

function Card(props: Partial<ComponentProps<typeof InkModelDetailsSections>>) {
  return (
    <div style={{ width: "17.5rem" }}>
      <InkModelDetailsSections modelName={null} checks={[]} mass={null} {...props} />
    </div>
  );
}

describe("model card checks", () => {
  it("keeps findings above one count of unfinished requirements and offers a full run", async () => {
    const onRunRequirements = vi.fn();
    await using screen = await render(
      <Card
        checks={[PASS, OVERHANG, FAIL]}
        checksState="ready"
        checksMeta={{ stopped: true, unfinishedRequirements: 1, notChecked: [] }}
        declaredRequirements={[
          { name: "gap", claim: "(disjoint a b)", own: true },
          { name: "rating", claim: "(within-ratings root)", own: true },
        ]}
        onRunRequirements={onRunRequirements}
      />,
    );
    await screen.getByRole("button", { name: /1 failed · 1 warning/ }).click();
    await expect.element(screen.getByText("Overhang · 58° unsupported")).toBeVisible();
    const unfinished = screen.getByText(
      /Time ran out. 1 requirement unfinished. 1 requirement not run/,
    );
    await expect.element(unfinished).toBeVisible();
    const row = unfinished.element().closest("[data-ink-requirements]")!.getBoundingClientRect();
    expect(unfinished.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(row.bottom);
    await screen.getByRole("button", { name: "Run all in this file" }).click();
    expect(onRunRequirements).toHaveBeenCalledOnce();
    await screen.rerender(<Card checksState="pending" onRunRequirements={onRunRequirements} />);
    expect(screen.container.textContent).not.toContain("unfinished");
    expect(screen.container.textContent).not.toContain("Run all");
  });

  it("explains a timed out model check without treating it as a design warning", async () => {
    await using screen = await render(
      <Card
        modelName="plate.ink"
        checks={[{ id: "check-timeout", name: "Model check", status: "warn", detail: "timeout" }]}
        checksState="failed"
        onAskBot={vi.fn()}
      />,
    );
    await expect.element(screen.getByText("Model checks timed out")).toBeVisible();
    await expect.element(screen.getByText(/No results came back in two minutes/)).toBeVisible();
    expect(page.getByText("1 warning").elements()).toHaveLength(0);
    await screen.getByRole("button", { name: "Ask bot to run check" }).click();
    expect(useInkViewerStore.getState().pendingChatPrompt?.text).toBe(
      "Run ink check on plate.ink and report the results. Do not edit the design.",
    );
    await screen.rerender(<Card modelName="plate.ink" checksState="pending" onAskBot={vi.fn()} />);
    expect(screen.container.textContent).not.toContain("No results came back");
    expect(screen.container.textContent).not.toContain("Ask bot to run check");
  });

  it("opens the list without moving the camera and focuses any problem directly, worst first", async () => {
    const onFocusCheck = vi.fn();
    await using screen = await render(
      <Card checks={[PASS, OVERHANG, FAIL, THIN_WALL]} onFocusCheck={onFocusCheck} />,
    );
    const row = screen.getByRole("button", { name: /1 failed · 2 warnings/ });
    await expect.element(row).toHaveAttribute("aria-expanded", "false");
    expect(screen.container.textContent).not.toContain(FAIL.detail);
    await row.click();
    expect(onFocusCheck).not.toHaveBeenCalled();
    const buttons = screen.getByRole("button", { name: /Show in 3D/ }).elements();
    expect(buttons).toHaveLength(3);
    for (const [i, check] of [FAIL, OVERHANG, THIN_WALL].entries()) {
      expect(screen.container.textContent).toContain(check.detail);
      (buttons[i] as HTMLButtonElement).click();
      expect(onFocusCheck).toHaveBeenLastCalledWith(check);
    }
    await row.click();
    expect(screen.container.textContent).not.toContain(FAIL.detail);
  });

  it("offers to rerun an interrupted check without asking for design edits or a jump to nowhere", async () => {
    const onFocusCheck = vi.fn();
    const onAskBot = vi.fn();
    const interrupted = {
      name: "Model check",
      status: "warn",
      detail: "The model changed during the check. Run it again on the latest version.",
    };
    await using screen = await render(
      <Card
        activeModelPath="/work/gimbal.ink"
        checks={[FAIL, interrupted]}
        checksState="failed"
        onFocusCheck={onFocusCheck}
        onAskBot={onAskBot}
      />,
    );
    await screen.getByRole("button", { name: /Model checks didn't finish/ }).click();
    expect(screen.container.textContent).toContain(interrupted.detail);
    expect(screen.container.textContent).toContain(FAIL.detail);
    const jumps = screen.getByRole("button", { name: /Show in 3D/ });
    expect(jumps.elements()).toHaveLength(1);
    await jumps.click();
    expect(onFocusCheck).toHaveBeenCalledWith(FAIL);
    expect(screen.getByRole("button", { name: "Ask bot", exact: true }).query()).toBeNull();
    await screen.getByRole("button", { name: "Ask bot to run check" }).click();
    expect(useInkViewerStore.getState().pendingChatPrompt?.text).toBe(
      "Run ink check on /work/gimbal.ink and report the results. Do not edit the design.",
    );
    expect(onAskBot).not.toHaveBeenCalled();
  });

  it("keeps a narrow check summary inside its button above the findings", async () => {
    await using screen = await render(
      <div style={{ width: 196 }}>
        <InkModelDetailsSections
          modelName={null}
          checks={[FAIL, OVERHANG, THIN_WALL]}
          mass={null}
          onAskBot={vi.fn()}
        />
      </div>,
    );
    const toggle = screen.getByRole("button", { name: /1 failed · 2 warnings/ });
    await toggle.click();
    const label = screen.getByText("1 failed · 2 warnings").element().getBoundingClientRect();
    const bounds = toggle.element().getBoundingClientRect();
    expect(label.top).toBeGreaterThanOrEqual(bounds.top);
    expect(label.bottom).toBeLessThanOrEqual(bounds.bottom);
    expect(bounds.bottom).toBeLessThanOrEqual(
      screen.getByRole("list").element().getBoundingClientRect().top,
    );
  });

  it("collapses again when a model or its warning changes, even without a 3D action", async () => {
    const card = (modelName: string, check: InkCheckSummary) => (
      <Card modelName={modelName} checks={[check]} />
    );
    await using screen = await render(card("arm", OVERHANG));
    const row = screen.getByRole("button", { name: "1 warning" });
    expect(screen.container.textContent).not.toContain(OVERHANG.detail);
    await row.click();
    await expect.element(screen.getByText(/58° unsupported/)).toBeVisible();
    await screen.rerender(card("wrist", OVERHANG));
    await expect.element(row).toHaveAttribute("aria-expanded", "false");
    await row.click();
    await screen.rerender(card("wrist", THIN_WALL));
    await expect.element(row).toHaveAttribute("aria-expanded", "false");
  });

  it.each([
    [
      "body 'motor_mount' is not proven bounded. Intersect it with a shape containing it, e.g. (max f (box ...))",
      "Its full size is unknown.",
    ],
    [
      "body 'motor_mount': interval bounds of its field are 70x wider than its variation on 35% of its surface. Usual causes: smooth blends (try (redistance f)), atan2 or mod wraps",
      "Checks and mesh exports may take longer.",
    ],
  ])("explains the warning without the kernel's example code: %s", async (detail, explanation) => {
    await using screen = await render(
      <Card
        checks={[
          {
            name: "Body motor_mount",
            status: "warn",
            detail,
          },
        ]}
      />,
    );
    await screen.getByRole("button", { name: "1 warning" }).click();
    expect(screen.container.textContent).toContain(explanation);
    expect(screen.container.textContent).not.toMatch(/max f|redistance|atan2/);
  });

  it("keeps runtime diagnostics out of the counts, warning text and focus actions", async () => {
    const diagnostics = [
      { ...THIN_WALL, id: "stderr", detail: "missing executable" },
      { ...THIN_WALL, name: "Ink check diagnostics", detail: "/home/me/settings" },
      { ...THIN_WALL, detail: "ink: plugin /home/me/tool.json left out: not built" },
    ];
    await using screen = await render(
      <Card checks={[...diagnostics, PASS]} checksState="ready" onAskBot={vi.fn()} />,
    );
    await expect.element(screen.getByText("1/1")).toBeVisible();
    expect(screen.container.textContent).not.toMatch(/warning|Ask bot|home|executable/);
    await screen.rerender(<Card checks={diagnostics} checksState="ready" />);
    expect(screen.container.textContent).not.toMatch(
      /warning|Ask bot|home|executable|didn't finish/,
    );
    await screen.rerender(<Card checks={diagnostics} checksState="failed" />);
    await expect.element(screen.getByText("Model checks didn't finish")).toBeVisible();
  });

  it("explains one warning in ordinary words and reserves the original report for the agent", async () => {
    const onAskBot = vi.fn();
    const detail =
      "C:\\My Project\\plate.ink:42:7: body 'motor_mount': wall_thickness = 0.6 mm < 1 mm (require min_wall)\n/home/me/private.ink:7: near `pivot_pin`";
    const check = { ...THIN_WALL, name: "Body motor_mount", detail };
    await using screen = await render(
      <Card checks={[check]} onAskBot={onAskBot} onFocusCheck={vi.fn()} />,
    );
    const row = screen.getByRole("button", { name: "1 warning" });
    await expect.element(row).toHaveAttribute("aria-expanded", "false");
    expect(screen.container.textContent).not.toContain("0.6 mm");
    await row.click();
    expect(screen.container.textContent).toMatch(/motor mount/i);
    expect(screen.container.textContent).toContain("0.6 mm");
    expect(screen.container.textContent).toContain("1 mm");
    expect(screen.container.textContent).not.toMatch(/home|Project|\.ink|require|[\x60_<>\\=()]/);
    await screen.getByRole("button", { name: "Ask bot" }).click();
    expect(onAskBot.mock.calls[0]?.[0]).toContain(detail);
  });

  it("hands the bot each problem's severity, name, part, and detail, worst first", async () => {
    const onAskBot = vi.fn();
    await using screen = await render(
      <Card
        checks={[PASS, OVERHANG, FAIL, THIN_WALL]}
        onFocusCheck={() => undefined}
        onAskBot={onAskBot}
      />,
    );
    await screen.getByRole("button", { name: "Ask bot" }).click();
    expect(onAskBot).toHaveBeenCalledWith(
      [
        "Fix these model check problems, worst first, then rebuild and confirm they pass:",
        "- Fail: Interference (root/gimbal/yoke/pivot-screw-0): screw intersects the bearing",
        "- Warn: Overhang (root/gimbal/base): 58° unsupported",
        "- Warn: Model warning (root/gimbal/yoke): thin wall near the pivot",
      ].join("\n"),
    );
  });

  it("keeps all details in the repair prompt even for long reports", async () => {
    const onAskBot = vi.fn();
    const many = Array.from({ length: 11 }, (_, index) => ({
      name: `Clearance ${index + 1}`,
      status: "fail",
      detail: "x".repeat(1000),
    }));
    await using screen = await render(
      <Card checks={many} onFocusCheck={() => undefined} onAskBot={onAskBot} />,
    );
    await screen.getByRole("button", { name: "Ask bot" }).click();
    const prompt = onAskBot.mock.calls[0]?.[0] as string;
    const lines = prompt.split("\n");
    expect(lines.filter((line) => line.startsWith("- Fail:"))).toHaveLength(many.length);
    expect(prompt).toContain(many.at(-1)!.detail);
  });

  it("marks running checks and a pending jump with a spinner, never a pulse", async () => {
    await using screen = await render(
      <Card
        checks={[{ name: "Clearance", status: "running", detail: "" }]}
        onFocusCheck={() => undefined}
      />,
    );
    await expect.element(screen.getByText("Checking model…")).toBeVisible();
    expect(screen.container.querySelector('[role="status"]')).not.toBeNull();

    await screen.rerender(
      <Card
        checks={[FAIL, OVERHANG]}
        busyOverlayKey={`check:${inkCheckKey(OVERHANG)}`}
        onFocusCheck={() => undefined}
      />,
    );
    await expect
      .element(screen.getByRole("button", { name: /1 failed · 1 warning/ }))
      .toHaveAttribute("aria-busy", "true");
    expect(screen.container.querySelector('[class*="animate-pulse"]')).toBeNull();
  });
});

describe("model card freshness", () => {
  const summary = () => document.querySelector<HTMLElement>("[data-ink-checks-summary]");

  it("says the model is building, not checking, until exact geometry is done", async () => {
    await using screen = await render(<Card checks={[]} checksState="pending" modelBuilding />);
    await expect.element(screen.getByText("Building model…")).toBeVisible();
    expect(page.getByText("Checking model…").elements()).toHaveLength(0);
    expect(summary()?.dataset.inkChecksSummary).toBe("idle");

    // A failure already found is still shown over the building label.
    await screen.rerender(<Card checks={[FAIL]} checksState="pending" modelBuilding />);
    await expect.element(screen.getByText("1 check failed")).toBeVisible();

    await screen.rerender(<Card checks={[]} checksState="pending" />);
    await expect.element(screen.getByText("Checking model…")).toBeVisible();
  });

  it("never reads as passing while the engine is still checking the shown scene", async () => {
    await using screen = await render(<Card checks={[]} checksState="pending" />);
    await expect.element(screen.getByText("Checking model…")).toBeVisible();
    expect(summary()?.dataset.inkChecksSummary).toBe("idle");

    await screen.rerender(<Card checks={[PASS, PASS]} checksState="pending" />);
    await expect.element(screen.getByText("Checking model…")).toBeVisible();
    expect(summary()?.dataset.inkChecksSummary).not.toBe("pass");
    expect(page.getByText(/checks pass/).elements()).toHaveLength(0);
    expect(screen.container.querySelector(".text-success, .text-success-foreground")).toBeNull();

    // Problems already found for this scene are real, so they show while the rest run.
    for (const [checks, label] of [
      [[PASS, THIN_WALL], "1 warning"],
      [[PASS, FAIL], "1 check failed"],
    ] as const) {
      await screen.rerender(<Card checks={checks} checksState="pending" />);
      await expect.element(screen.getByText(label)).toBeVisible();
      await expect.element(screen.getByText("Checking…")).toBeVisible();
      await screen.rerender(<Card checks={checks} checksState="ready" />);
      await expect.element(screen.getByText(label)).toBeVisible();
      expect(screen.getByText("Checking…").query()).toBeNull();
    }
  });

  it("never approves a design the quick checks alone looked at, and says so without a hover", async () => {
    // The engine's answer for two blocks that overlap by 2 mm. It was the same once they were clear.
    await using screen = await render(
      <Card
        checks={[
          {
            id: "require:wide-enough",
            name: "wide-enough",
            status: "pass",
            detail: "proven\n(value pitch >= 5)",
          },
        ]}
        checksState="ready"
        checksMeta={{ stopped: false, notChecked: [] }}
        declaredRequirements={[{ name: "wide-enough", claim: "(value pitch >= 5)", own: true }]}
      />,
    );
    await expect.element(screen.getByText("Quick checks pass")).toBeVisible();
    await expect.element(screen.getByText(/Not a full proof/)).toBeVisible();
    expect(page.getByText("All checks pass").elements()).toHaveLength(0);
    expect(summary()?.dataset.inkChecksSummary).toBe("scoped");
    expect(screen.container.querySelector(".text-success, .text-success-foreground")).toBeNull();
    expect(textContrast(summary()!.querySelector("svg")!)).toBeGreaterThanOrEqual(4.5);
    expect(summary()!.scrollWidth).toBeLessThanOrEqual(summary()!.clientWidth);
    const trigger = summary()?.querySelector<HTMLElement>('[tabindex="0"]');
    expect(trigger).not.toBeNull();
    await userEvent.tab();
    expect(document.activeElement).toBe(trigger);
    await expect.element(page.getByText(/do not settle collisions/)).toBeVisible();
  });

  it("passes the model only once every kind of check reports a pass", async () => {
    await using screen = await render(
      <Card
        checks={[PASS, PASS]}
        checksState="ready"
        checksMeta={{
          stopped: false,
          notChecked: [],
          coverageLine: "passed: clearance, contacts, attachments, manufacturing, sourcing",
        }}
      />,
    );
    await expect.element(screen.getByText("Model checks pass")).toBeVisible();
    await expect.element(screen.getByText("2/2")).toBeVisible();
    expect(summary()?.dataset.inkChecksSummary).toBe("pass");
    expect(page.getByText("Not a full proof").elements()).toHaveLength(0);
  });

  it("says when the checks did not finish instead of passing what ran or showing a synthetic warning", async () => {
    await using screen = await render(<Card checks={[PASS]} checksState="failed" />);
    await expect.element(screen.getByText("Model checks didn't finish")).toBeVisible();
    expect(summary()?.dataset.inkChecksSummary).toBe("idle");
    expect(page.getByText(/checks pass/).elements()).toHaveLength(0);

    // Real engine failure payload emits a synthetic warning alongside `checksState: "failed"`.
    await screen.rerender(
      <Card
        checks={[
          { name: "checks", status: "warn", detail: "ink check exited with code 1" },
          { name: "Model check", status: "warn", detail: "ink check could not run: timed out" },
        ]}
        checksState="failed"
        onFocusCheck={() => undefined}
      />,
    );
    await expect.element(screen.getByText("Model checks didn't finish")).toBeVisible();
    expect(page.getByText("1 warning").elements()).toHaveLength(0);
    expect(screen.container.querySelector("[aria-expanded]")).toBeNull();
  });

  it("keeps an older engine that reports no freshness working as before", async () => {
    await using screen = await render(<Card checks={[PASS]} />);
    await expect.element(screen.getByText("Quick checks pass")).toBeVisible();
    expect(summary()?.dataset.inkChecksSummary).toBe("scoped");
    expect(summary()?.dataset.inkChecksState).toBeUndefined();
    await screen.rerender(<Card checks={[]} />);
    expect(summary()).toBeNull();
    await screen.rerender(
      <Card modelName="Gimbal" checks={[]} mass={modelMass({ total_g: 1250 })} />,
    );
    await expect.element(screen.getByText("1.25 kg")).toBeVisible();
  });

  it("reads the engine's partial weight without mistaking it for a total", async () => {
    const mass = { ...ornamentState.mass, parts: 2, weighed_g: 10.125 };
    await using screen = await render(<Card modelName="Ornament" mass={modelMass(mass)} />);
    await expect.element(screen.getByText("10.125 g · 1 unweighed")).toBeVisible();
  });

  it("keeps empty and skipped results neutral even alongside a pass", async () => {
    await using screen = await render(<Card checks={[]} checksState="ready" />);
    await expect.element(screen.getByText("No checks reported")).toBeVisible();
    await screen.rerender(
      <Card checks={[PASS, { name: "Fit", status: "skipped", detail: "" }]} checksState="ready" />,
    );
    await expect.element(screen.getByText("Partial")).toBeVisible();
    await screen.getByRole("button", { name: /Quick checks/ }).click();
    await expect.element(screen.getByText("Fit")).toBeVisible();
    await expect.element(screen.getByText("1/2")).toBeVisible();
    expect(summary()?.dataset.inkChecksSummary).toBe("scoped");
  });
});

describe("model card across edits", () => {
  const summary = () => document.querySelector<HTMLElement>("[data-ink-checks-summary]");
  const A = { modelName: "Gimbal", activeModelPath: "/work/gimbal/gimbal.ink" } as const;

  it("withdraws a pass on save, even across a second edit before checks finish", async () => {
    await using screen = await render(<Card {...A} checks={[PASS]} checksState="ready" />);
    await expect.element(screen.getByText("Quick checks pass")).toBeVisible();

    for (const modelBuilding of [true, false, true, false]) {
      await screen.rerender(
        <Card
          {...A}
          checks={[]}
          checksState={modelBuilding ? "unavailable" : "pending"}
          modelBuilding={modelBuilding}
        />,
      );
      expect(summary()?.textContent).toBe(modelBuilding ? "Building model…" : "Checking model…");
      expect(summary()?.dataset.inkChecksSummary).toBe("idle");
      expect(summary()?.querySelector(".text-success-foreground")).toBeNull();
    }

    const actions = { onAskBot: vi.fn(), onFocusCheck: vi.fn() };
    await screen.rerender(<Card {...A} {...actions} checks={[FAIL]} checksState="ready" />);
    await screen.getByRole("button", { name: /1 check failed/ }).click();
    await expect.element(screen.getByRole("button", { name: "Ask bot" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Show in 3D/ })).toBeVisible();

    await screen.rerender(<Card {...A} {...actions} checks={[]} checksState="pending" />);
    await expect.element(screen.getByText("Last run")).toBeVisible();
    expect(page.getByRole("button", { name: /Ask bot|Show in 3D/ }).elements()).toHaveLength(0);
  });

  it("keeps the last checks, dimmed, while an edit rebuilds and re-checks the same model", async () => {
    await using screen = await render(<Card {...A} checks={[PASS, FAIL]} checksState="ready" />);
    await expect.element(screen.getByText("1 check failed")).toBeVisible();
    expect(summary()?.dataset.inkChecksRechecking).toBeUndefined();

    // The save: the engine rebuilds, sending no checks while it does.
    await screen.rerender(<Card {...A} checks={[]} checksState="unavailable" modelBuilding />);
    await expect.element(screen.getByText("1 check failed")).toBeVisible();
    await expect.element(screen.getByText("Checking…")).toBeVisible();
    expect(summary()?.dataset.inkChecksRechecking).toBe("true");
    expect(summary()?.getAttribute("aria-busy")).toBe("true");
    expect(getComputedStyle(summary()!).opacity).toBe("0.6");

    // Exact geometry is done; the checks run.
    await screen.rerender(<Card {...A} checks={[]} checksState="pending" />);
    await expect.element(screen.getByText("1 check failed")).toBeVisible();
    await expect.element(screen.getByText("Checking…")).toBeVisible();

    // A problem this revision has already found shows at once, over the last answer.
    await screen.rerender(<Card {...A} checks={[OVERHANG]} checksState="pending" />);
    await expect.element(screen.getByText("1 warning")).toBeVisible();
    expect(summary()?.dataset.inkChecksRechecking).toBeUndefined();

    // Save again before the requirements finish. Only the latest warning can carry over.
    await screen.rerender(<Card {...A} checks={[]} checksState="unavailable" modelBuilding />);
    expect(summary()?.textContent).toContain("1 warning");
    expect(summary()?.dataset.inkChecksRechecking).toBe("true");

    // Even an empty quick report supersedes the old warning, without claiming a pass.
    await screen.rerender(
      <Card
        {...A}
        checks={[]}
        checksState="pending"
        checksMeta={{ stopped: false, notChecked: [] }}
      />,
    );
    expect(summary()?.textContent).toBe("Checking model…");
    expect(summary()?.dataset.inkChecksSummary).toBe("idle");

    // The new answer replaces them.
    await screen.rerender(<Card {...A} checks={[PASS, PASS]} checksState="ready" />);
    await expect.element(screen.getByText("Quick checks pass")).toBeVisible();
    expect(summary()?.dataset.inkChecksRechecking).toBeUndefined();
    expect(page.getByText("1 check failed").elements()).toHaveLength(0);
  });

  it("keeps unanswered requirements dimmed through the quick report but not a second save", async () => {
    const failed = { ...FAIL, id: "require:fit" };
    await using screen = await render(
      <Card {...A} checks={[OVERHANG, failed]} checksState="ready" />,
    );
    await screen.rerender(
      <Card
        {...A}
        checks={[]}
        checksState="pending"
        checksMeta={{ stopped: false, notChecked: [] }}
      />,
    );
    expect(summary()?.textContent).toContain("1 check failed");
    expect(summary()?.textContent).not.toContain("warning");
    expect(summary()?.dataset.inkChecksRechecking).toBe("true");
    await screen.rerender(<Card {...A} checks={[]} checksState="unavailable" modelBuilding />);
    expect(summary()?.textContent).toBe("Building model…");
  });

  it("starts clean on another model or project, and drops the checks when the rebuild fails", async () => {
    const viewer = useInkViewerStore.getState();
    using _cleared = { [Symbol.dispose]: () => viewer.clearScene() };
    await using screen = await render(<Card {...A} checks={[FAIL]} checksState="ready" />);
    await expect.element(screen.getByText("1 check failed")).toBeVisible();
    await screen.rerender(
      <Card
        modelName="Arm"
        activeModelPath="/work/gimbal/arm.ink"
        checks={[]}
        checksState="unavailable"
        modelBuilding
      />,
    );
    await expect.poll(summary).toBeNull();

    // Another project with the same path: the store's scene says whose model it is.
    viewer.setEngineState({
      project: "/work/gimbal",
      fileAbs: A.activeModelPath,
      bundleRevision: 1,
    });
    await screen.rerender(<Card {...A} checks={[FAIL]} checksState="ready" />);
    await expect.element(screen.getByText("1 check failed")).toBeVisible();
    viewer.setEngineState({ project: "/work/copy", fileAbs: A.activeModelPath, bundleRevision: 1 });
    await screen.rerender(<Card {...A} checks={[]} checksState="pending" modelBuilding />);
    await expect.element(screen.getByText("Building model…")).toBeVisible();
    expect(page.getByText("1 check failed").elements()).toHaveLength(0);

    // A failed rebuild has no checks; the next rebuild has nothing old to show.
    await screen.rerender(<Card {...A} checks={[FAIL]} checksState="ready" />);
    await expect.element(screen.getByText("1 check failed")).toBeVisible();
    await screen.rerender(<Card {...A} checks={[]} checksState="unavailable" />);
    await expect.poll(summary).toBeNull();
    await screen.rerender(<Card {...A} checks={[]} checksState="unavailable" modelBuilding />);
    expect(summary()).toBeNull();
  });

  it("dims the last weight while the model is being weighed again", async () => {
    using _restore = {
      [Symbol.dispose]: () => useInkViewerStore.setState({ displayMassStale: false }),
    };
    const mass = modelMass({ total_g: 1250 });
    await using screen = await render(<Card {...A} mass={mass} />);
    expect(document.querySelector("[data-ink-mass-stale]")).toBeNull();
    useInkViewerStore.setState({ displayMassStale: true });
    await expect.element(screen.getByText("1.25 kg")).toBeVisible();
    const weight = document.querySelector<HTMLElement>("[data-ink-mass-stale]");
    expect(weight && getComputedStyle(weight).opacity).toBe("0.6");
  });
});

async function openOverlays() {
  expect(page.getByRole("toolbar", { name: "Overlays" }).query()).toBeNull();
  await page.getByText("Verification and simulation", { exact: true }).click();
  await expect.element(page.getByRole("toolbar", { name: "Overlays" })).toBeVisible();
}

describe("model card overlays", () => {
  const STUDIES = [
    { name: "heat", kind: "thermal", label: "Motor heat" },
    { name: "load", kind: "stress", label: "Arm load" },
  ] as const;
  const rows = () => [
    ...document.querySelectorAll<HTMLButtonElement>('[role="toolbar"] [data-overlay-row]'),
  ];
  const tabStops = () => rows().filter((row) => row.tabIndex === 0);

  it("is one tab stop whose arrows move between rows without starting a solve", async () => {
    const onSelectOverlay = vi.fn();
    await using screen = await render(<Card studies={STUDIES} onSelectOverlay={onSelectOverlay} />);
    await openOverlays();
    await expect.element(screen.getByRole("toolbar", { name: "Overlays" })).toBeVisible();
    const [none, heat, load] = rows();
    expect(rows()).toHaveLength(3);
    expect(tabStops()).toEqual([none]);
    expect(none).toHaveAttribute("aria-pressed", "true");
    expect(heat).toHaveAttribute("aria-pressed", "false");

    none!.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(heat);
    expect(tabStops()).toEqual([heat]);
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(none);
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(load);
    await userEvent.keyboard("{Home}");
    expect(document.activeElement).toBe(none);
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(load);
    expect(onSelectOverlay).not.toHaveBeenCalled();

    await userEvent.keyboard("{Enter}");
    expect(onSelectOverlay).toHaveBeenCalledWith({ kind: "study", name: "load" });
    expect(screen.container.querySelector('[class*="animate-pulse"]')).toBeNull();
  });

  it("keeps exactly one tab stop with several overlays shown, and arrows reach their findings", async () => {
    const witness = (id: string) => ({
      id,
      label: `clash ${id}`,
      severity: "error" as const,
      parts: ["root/arm"],
      radius_mm: 2,
      geometry: { kind: "point" as const, at_mm: [0, 0, 0] as [number, number, number] },
      camera_focus: { target_mm: [0, 0, 0] as [number, number, number], radius_mm: 4 },
    });
    const verify = {
      id: "verify:report",
      title: "Checks",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
      witnesses: [witness("a"), witness("b")],
    };
    const thermal = {
      id: "sim:heat:temperature",
      title: "Temperature",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
    };
    await using _screen = await render(
      <Card
        overlays={[verify, thermal]}
        studies={STUDIES}
        activeOverlayIds={[verify.id, thermal.id]}
        onSelectOverlay={() => undefined}
        onFocusWitness={() => undefined}
      />,
    );
    await openOverlays();
    const pressed = rows().filter((row) => row.getAttribute("aria-pressed") === "true");
    expect(pressed).toHaveLength(2);
    expect(tabStops()).toEqual([pressed[0]]);

    pressed[0]!.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("clash a");
    expect(tabStops()).toHaveLength(1);
  });

  it("keeps focus on a study's row when its solve replaces it with the overlay", async () => {
    const onSelectOverlay = vi.fn();
    await using screen = await render(<Card studies={STUDIES} onSelectOverlay={onSelectOverlay} />);
    await openOverlays();
    rows()[1]!.focus();
    await userEvent.keyboard("{Enter}");
    expect(onSelectOverlay).toHaveBeenCalledWith({ kind: "study", name: "heat" });

    await screen.rerender(
      <Card studies={STUDIES} busyOverlayKey="study:heat" onSelectOverlay={onSelectOverlay} />,
    );
    await expect.element(screen.getByText("Solving…")).toBeVisible();
    expect(document.activeElement).toBe(rows()[1]);

    const solved = {
      id: "sim:heat:temperature",
      title: "Temperature",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
    };
    await screen.rerender(
      <Card
        overlays={[solved]}
        studies={STUDIES}
        activeOverlayIds={[solved.id]}
        onSelectOverlay={onSelectOverlay}
      />,
    );
    const heatRow = document.querySelector<HTMLElement>(
      '[data-overlay-row="overlay:sim:heat:temperature"]',
    );
    expect(heatRow).toHaveAttribute("aria-pressed", "true");
    expect(document.activeElement).toBe(heatRow);
    expect(tabStops()).toEqual([heatRow]);
  });

  it("turns a shown stress or flow overlay off from its own row, and shows the next one", async () => {
    const onSelectOverlay = vi.fn();
    const stress = {
      id: "sim:load:von-mises",
      title: "Von Mises stress",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
      scalar: { units: "MPa", min: 0, max: 12.4, colormap: "turbo" as const, opacity: 1 },
    };
    const flow = {
      id: "flow:duct:velocity",
      title: "Velocity",
      visible: true,
      vectorCount: 0,
      polylineCount: 4,
      scalar: { units: "mm/s", min: 0, max: 240, colormap: "viridis" as const, opacity: 1 },
    };
    const studies = [
      { name: "load", kind: "stress", label: "Stress" },
      { name: "duct", kind: "flow", label: "Flow · duct" },
    ] as const;
    const card = (active: string | null) => (
      <Card
        overlays={[stress, flow]}
        studies={studies}
        activeOverlayIds={active ? [active] : []}
        onSelectOverlay={onSelectOverlay}
        onSetFlowPresentation={() => undefined}
      />
    );
    await using screen = await render(card(stress.id));
    await openOverlays();
    const stressRow = screen.getByRole("button", { name: /Stress/ });
    await expect.element(stressRow).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByText("0–12 MPa")).toBeVisible();
    await stressRow.click();
    expect(onSelectOverlay).toHaveBeenLastCalledWith({ kind: "none" });

    // Off: no readout and no flow controls linger.
    await screen.rerender(card(null));
    await expect.element(stressRow).toHaveAttribute("aria-pressed", "false");
    expect(screen.container.textContent).not.toContain("MPa");
    expect(screen.container.querySelector('[role="group"]')).toBeNull();
    await stressRow.click();
    expect(onSelectOverlay).toHaveBeenLastCalledWith({ kind: "overlay", id: stress.id });

    await screen.rerender(card(flow.id));
    await expect.element(screen.getByRole("group", { name: "Flow view" })).toBeVisible();
    await screen.getByRole("button", { name: /duct · Velocity/ }).click();
    expect(onSelectOverlay).toHaveBeenLastCalledWith({ kind: "none" });
    await screen.rerender(card(null));
    expect(screen.container.querySelector('[role="group"]')).toBeNull();
  });

  it("keeps one tab stop when two overlays share the same study", async () => {
    const temp = {
      id: "sim:heat:temperature",
      title: "Temperature",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
    };
    const flux = {
      id: "sim:heat:flux",
      title: "Heat flux",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
    };
    await using _screen = await render(
      <Card
        overlays={[temp, flux]}
        studies={STUDIES}
        activeOverlayIds={[temp.id, flux.id]}
        onSelectOverlay={() => undefined}
      />,
    );
    await openOverlays();
    expect(tabStops()).toHaveLength(1);
  });
});

describe("model card model picker", () => {
  it("wraps the active model name with and without a picker", async () => {
    const name = "OutboardGearboxMountingPlateLeftHandAssemblyRevisionC";
    await using screen = await render(<Card modelName={name} />);
    const checkName = () => {
      const label = screen.getByText(name).element();
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
      expect(label.getBoundingClientRect().height).toBeGreaterThan(
        parseFloat(getComputedStyle(label).lineHeight),
      );
    };
    checkName();
    await screen.rerender(
      <Card modelName={name} catalog={[{ name, path: "/proj/mount.ink" }]} onOpenModel={vi.fn()} />,
    );
    checkName();
  });

  it("tells same-named models apart by folder and keeps unique names plain", async () => {
    const onOpenModel = vi.fn();
    await using screen = await render(
      <Card
        modelName="frame"
        activeModelPath="/proj/base/frame.ink"
        catalog={[
          { name: "gimbal", path: "/proj/gimbal.ink" },
          { name: "frame", path: "/proj/arm/frame.ink" },
          { name: "frame", path: "/proj/base/frame.ink" },
          { name: "bracket", path: "/proj/a/mount/bracket.ink" },
          { name: "bracket", path: "/proj/b/mount/bracket.ink" },
        ]}
        onOpenModel={onOpenModel}
      />,
    );
    await screen.getByRole("button", { name: "Frame" }).click();
    const items = page.getByRole("menuitem");
    await expect.element(items.first()).toBeVisible();
    expect(
      items.elements().map((item) => item.querySelector(".sr-only")?.textContent ?? ""),
    ).toEqual(["", "arm", "base", "a/mount", "b/mount"]);

    await page.getByRole("menuitem", { name: "Frame arm" }).click();
    expect(onOpenModel).toHaveBeenCalledWith("/proj/arm/frame.ink");
  });

  it("keeps the end of long folder hints that differ only there", async () => {
    const folder = "left-hand-gripper-fixture-assembly-revision";
    await using screen = await render(
      <Card
        modelName={null}
        catalog={[
          { name: "frame", path: `/proj/${folder}-a/frame.ink` },
          { name: "frame", path: `/proj/${folder}-b/frame.ink` },
        ]}
        onOpenModel={() => undefined}
      />,
    );
    await screen.getByRole("button", { name: "Choose a model" }).click();
    await expect.element(page.getByRole("menuitem").first()).toBeVisible();
    const tails = [...document.querySelectorAll<HTMLElement>("[data-ink-model-folder-tail]")];
    expect(tails.map((tail) => tail.textContent)).toEqual(["sion-a", "sion-b"]);
    for (const tail of tails) {
      const row = tail.closest("[role='menuitem']")!.getBoundingClientRect();
      const shown = tail.getBoundingClientRect();
      expect(shown.width).toBeGreaterThan(0);
      expect(shown.right).toBeLessThanOrEqual(row.right);
    }
    // The full folder still names each row for assistive tech, even when clipped on screen.
    await expect
      .element(page.getByRole("menuitem", { name: `Frame ${folder}-b` }))
      .toBeInTheDocument();
  });

  it("scrolls a long list of models inside the menu instead of running off screen", async () => {
    const catalog = Array.from({ length: 30 }, (_, index) => ({
      name: `part-${String(index + 1).padStart(2, "0")}`,
      path: `/proj/part-${index + 1}.ink`,
    }));
    await using screen = await render(
      <Card modelName={null} catalog={catalog} onOpenModel={() => undefined} />,
    );
    await screen.getByRole("button", { name: "Choose a model" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Part 01" })).toBeVisible();
    const popup = document.querySelector<HTMLElement>("[data-slot='menu-popup']");
    const list = popup?.firstElementChild as HTMLElement | null | undefined;
    expect(popup?.getBoundingClientRect().height).toBeLessThanOrEqual(20 * 16 + 1);
    expect(list?.scrollHeight).toBeGreaterThan(list?.clientHeight ?? Infinity);
    const last = page.getByRole("menuitem", { name: "Part 30" });
    last.element().scrollIntoView({ block: "nearest" });
    await expect.element(last).toBeInViewport();
  });
});

describe("model card export", () => {
  const REFUSAL =
    "root/parts/ice-details: a cell index must be clamped to whole-number bounds. Place the copies with pattern-linear, or export mesh via `ink mesh`.";
  const OPTIONS = {
    modelName: "Gimbal",
    hasModel: true,
    printer: null,
    options: [
      {
        id: "step",
        label: "Certified STEP",
        format: ".step",
        detail: "Analytic CAD exchange",
        available: true,
        recommended: false,
        printerName: null,
        unavailableHint: null,
      },
    ],
    artifacts: [],
  };

  it("keeps the recommended format, detail and saved check legible on the row tint", async () => {
    const value = decodeExportOptions({
      ...OPTIONS,
      options: [{ ...OPTIONS.options[0], recommended: true }],
    })!;
    const result = decodeExportResult({
      ok: true,
      kind: "step",
      files: [
        { name: "part.step", downloadUrl: "/api/ink/export/file?id=step", openInline: false },
      ],
    })!;
    await using screen = await render(
      <div className="bg-popover text-popover-foreground">
        <InkExportList
          state={{ status: "ready", value }}
          runs={{ step: { status: "done", result } }}
          onRun={vi.fn()}
          onFix={vi.fn()}
          onReload={vi.fn()}
        />
      </div>,
    );
    const row = screen.container.querySelector("[data-recommended]")!;
    using _theme = { [Symbol.dispose]: () => refreshTheme() };
    for (const mode of ["light", "dark"] as const) {
      document.documentElement.classList.toggle("dark", mode === "dark");
      applyThemePalette("ink:orange", mode);
      for (const element of [
        row.querySelector("svg")!,
        screen.getByText(".step").element(),
        screen.getByText("Analytic CAD exchange").element(),
      ]) {
        expect(textContrast(element), mode).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps project sheets available while retrying after installing Ink", async () => {
    const artifacts = [
      { id: "wires", kind: "wiring-sheet", label: "Wiring", url: "/api/ink/export/file?id=wires" },
    ];
    const installed = Promise.withResolvers<Response>();
    using _server = stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ ...OPTIONS, options: [], artifacts }))
        .mockReturnValue(installed.promise),
    );
    const prior = useInkExportStore.getState();
    await using screen = await render(<InkExportControl />);
    try {
      await screen.getByRole("button", { name: "Export…" }).click();
      await expect.element(page.getByText("Exports need the ink CLI.")).toBeVisible();
      await page.getByRole("button", { name: "Try again" }).click();
      await expect.element(page.getByRole("link", { name: "Wiring" })).toBeVisible();
      installed.resolve(Response.json({ ...OPTIONS, artifacts }));
      await expect.element(page.getByRole("button", { name: /Certified STEP/ })).toBeVisible();
      expect(page.getByText("Exports need the ink CLI.").query()).toBeNull();
    } finally {
      useInkExportStore.setState(prior);
    }
  });

  it("keeps a growing export menu on screen when a result arrives", async () => {
    const [width, height] = [innerWidth, innerHeight];
    await page.viewport(1280, 800);
    using _server = stubGlobal("fetch", () => Promise.resolve(Response.json(OPTIONS)));
    const prior = useInkExportStore.getState();
    await using screen = await render(
      <div style={{ position: "fixed", right: 16, top: "75%", width: 260 }}>
        <InkExportControl />
      </div>,
    );
    try {
      await screen.getByRole("button", { name: "Export…" }).click();
      await expect.element(page.getByRole("button", { name: /Certified STEP/ })).toBeVisible();
      const menu = page.getByRole("dialog", { name: "Export" }).element();
      expect(getComputedStyle(menu).backdropFilter).toBe("none");
      await Promise.all(menu.getAnimations().map((animation) => animation.finished));
      const result = decodeExportResult({
        ok: true,
        kind: "step",
        files: [{ name: "kit.step", downloadUrl: "/api/ink/export/file?id=kit" }],
        warnings: ["Long diagnostic. ".repeat(50)],
      })!;
      useInkExportStore.setState({ runs: { step: { status: "done", result } } });
      await expect.element(page.getByRole("list", { name: "Export warnings" })).toBeVisible();
      await vi.waitFor(() =>
        expect(menu.getBoundingClientRect().bottom).toBeLessThanOrEqual(innerHeight),
      );
    } finally {
      useInkExportStore.setState(prior);
      await page.viewport(width, height);
    }
  });

  it("shows scale, callouts, missing hole labels and four drawing files in a narrow menu", async () => {
    const options = decodeExportOptions({
      ...OPTIONS,
      options: [
        {
          ...OPTIONS.options[0],
          id: "drawing",
          label: "Annotated drawing",
          format: ".pdf / .png / .svg / .dxf",
          drawingDpi: 300,
          detail: "DXF for reference only",
        },
      ],
    })!;
    const result = decodeExportResult({
      ok: true,
      kind: "drawing",
      drawing: {
        sheet: "A3",
        projection: "third",
        scale: "2:1",
        callouts: ["top · 4× Ø5.5 THRU", "front · 8 × 22"],
        uncalledHoles: ["tap-A"],
        bends: [
          { start_mm: [30, 0], end_mm: [50, 40], angle_deg: -67.5, inside_radius_mm: 2.25 },
          { start_mm: [40, 30], end_mm: [0, 50], angle_deg: 67.5, inside_radius_mm: 2.25 },
        ],
      },
      files: ["pdf", "png", "svg", "dxf"].map((ext) => ({
        name: "tray." + ext,
        openInline: ext === "svg" || ext === "pdf",
        downloadUrl: "/api/ink/export/file?id=" + ext,
      })),
    })!;
    const onRun = vi.fn();
    await using screen = await render(
      <div style={{ width: 298 }} data-testid="menu">
        <InkExportList
          state={{ status: "ready", value: options }}
          runs={{ drawing: { status: "done", result } }}
          onRun={onRun}
          onFix={vi.fn()}
          onReload={vi.fn()}
        />
      </div>,
    );
    const menu = screen.getByTestId("menu").element();
    await screen.getByRole("button", { name: "PDF" }).click();
    expect(onRun).toHaveBeenLastCalledWith("drawing", { projection: "third", format: "pdf" });
    await screen.getByRole("combobox", { name: "Projection" }).selectOptions("first");
    await screen.getByRole("button", { name: "PNG · 300 dpi" }).click();
    expect(onRun).toHaveBeenLastCalledWith("drawing", { projection: "first", format: "png" });
    // The previous files still say which projection they used.
    await expect.element(screen.getByText("A3 · 2:1 · Third angle")).toBeVisible();
    await expect.element(screen.getByText("Missing hole callouts · tap-A")).toBeVisible();
    await screen.getByText("Bend table").click();
    const rows = screen.getByRole("table").element().querySelectorAll("tbody tr");
    expect(Array.from(rows, (row) => Array.from(row.children, (cell) => cell.textContent))).toEqual(
      [
        ["30, 0 → 50, 40", "67.5° down", "2.25"],
        ["40, 30 → 0, 50", "67.5° up", "2.25"],
      ],
    );
    await screen.getByText("Drawing callouts").click();
    await expect.element(screen.getByText("top · 4× Ø5.5 THRU")).toBeVisible();
    expect(menu.scrollWidth).toBeLessThanOrEqual(menu.clientWidth);
    for (const [ext, name] of Object.entries({
      pdf: "Open PDF",
      png: "Download PNG",
      svg: "Open SVG",
      dxf: "Reference DXF",
    })) {
      const link = screen.getByRole("link", { name }).element() as HTMLAnchorElement;
      expect(link.href).toContain("/api/ink/export/file?id=" + ext);
      if (ext === "svg" || ext === "pdf") expect(link.target).toBe("_blank");
      else expect(link.download).toBe("tray." + ext);
      expect(link.getBoundingClientRect().right).toBeLessThanOrEqual(
        menu.getBoundingClientRect().right,
      );
    }
  });

  it("shows the second export's warning below a long first result in a short menu", async () => {
    const options = decodeExportOptions({
      ...OPTIONS,
      options: ["3mf", "stl"].map((id) => ({ ...OPTIONS.options[0], id, label: id })),
    })!;
    const saved = (kind: string) => ({
      status: "done" as const,
      result: decodeExportResult({
        ok: true,
        files: [{ name: `kit.${kind}`, downloadUrl: "/api/ink/export/file?id=kit" }],
        kind,
        warnings: ["Long diagnostic. ".repeat(40)],
        missingParts: [`kit/${kind}/rib`],
      })!,
    });
    await using screen = await render(
      <div style={{ width: 298, height: 320, overflowY: "auto" }} data-testid="menu">
        <InkExportList
          state={{ status: "ready", value: options }}
          runs={{ "3mf": saved("3mf"), stl: saved("stl") }}
          onRun={vi.fn()}
          onFix={vi.fn()}
          onReload={vi.fn()}
        />
      </div>,
    );
    const menu = screen.getByTestId("menu").element();
    const advice = screen.getByText(/missing kit\/stl\/rib/).element();
    await vi.waitFor(() => {
      const { top, bottom } = menu.getBoundingClientRect();
      expect(advice.getBoundingClientRect().top).toBeGreaterThanOrEqual(top);
      expect(advice.getBoundingClientRect().bottom).toBeLessThanOrEqual(bottom);
    });

    // One arrow step must leave room for the line that straddled the old bottom edge.
    const first = screen.getByRole("list", { name: "Export warnings" }).first().element();
    const previousTop = advice.getBoundingClientRect().top;
    (screen.getByRole("link", { name: "Download" }).first().element() as HTMLElement).focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(first);
    const scrolled = new Promise((resolve) =>
      first.addEventListener("scrollend", resolve, { once: true }),
    );
    await userEvent.keyboard("{ArrowDown}");
    await scrolled;
    expect(advice.getBoundingClientRect().top).toBe(previousTop);
    expect(first.scrollTop).toBeGreaterThan(0);
    expect(first.clientHeight - first.scrollTop).toBeGreaterThanOrEqual(
      parseFloat(getComputedStyle(first).lineHeight),
    );
    await userEvent.tab();
    expect(advice.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      menu.getBoundingClientRect().bottom,
    );
  });

  /**
   * Renders the card against a fake export server that answers the options and holds each run
   * until the test settles it, then starts a STEP export from the popover.
   */
  async function startStepExport() {
    const runs: Array<(status: number, body: unknown) => void> = [];
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const server = stubGlobal("fetch", (input: RequestInfo | URL) =>
      String(input).includes("/api/ink/export/options")
        ? Promise.resolve(json(200, OPTIONS))
        : new Promise<Response>((resolve) => {
            runs.push((status, body) => resolve(json(status, body)));
          }),
    );
    useInkExportStore.setState({ revision: 7, runs: {} });
    const screen = await render(<Card modelName="Gimbal" />);
    const session = {
      runs,
      async [Symbol.asyncDispose]() {
        await screen[Symbol.asyncDispose]();
        server[Symbol.dispose]();
        useInkExportStore.setState({ revision: null, runs: {}, options: { status: "idle" } });
        useInkViewerStore.setState({ pendingChatPrompt: null });
      },
    };
    await screen.getByRole("button", { name: "Export…" }).click();
    await page.getByRole("button", { name: /Certified STEP/ }).click();
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    return session;
  }

  /** Clicks a toast's action button the way the toast would. */
  function clickToastAction(options: Parameters<typeof toastManager.add>[0] | undefined) {
    const onClick = options?.actionProps?.onClick as (() => void) | undefined;
    expect(onClick).toBeTypeOf("function");
    onClick?.();
  }

  it("shows a refusal's reason in the popover and hands it to the bot instead of retrying", async () => {
    await using session = await startStepExport();
    const { runs } = session;
    runs[0]!(502, { error: REFUSAL, refused: true });

    await expect.element(page.getByText(/a cell index must be clamped/)).toBeVisible();
    expect(page.getByRole("button", { name: "Retry" }).elements()).toHaveLength(0);
    await page.getByRole("button", { name: "Ask bot to fix" }).click();

    const prompt = useInkViewerStore.getState().pendingChatPrompt?.text ?? "";
    expect(prompt).toContain("The Certified STEP (.step) export of Gimbal was refused: ");
    expect(prompt).toContain(REFUSAL);
    await expect.element(page.getByRole("dialog", { name: "Export" })).not.toBeInTheDocument();
  });

  it("toasts a refusal's short reason with Ask bot to fix, for the model it failed on only", async () => {
    using addToast = vi.spyOn(toastManager, "add");
    using closeToast = vi.spyOn(toastManager, "close");
    await using session = await startStepExport();
    const { runs } = session;
    await userEvent.keyboard("{Escape}");
    runs[0]!(502, { error: REFUSAL, refused: true });

    await vi.waitFor(() => expect(addToast).toHaveBeenCalled());
    const toast = addToast.mock.calls[0]![0];
    expect(toast).toMatchObject({
      type: "error",
      title: "Certified STEP export failed",
      description: "root/parts/ice-details: a cell index must be clamped to whole-number bounds",
      actionProps: { children: "Ask bot to fix" },
    });
    clickToastAction(toast);
    expect(useInkViewerStore.getState().pendingChatPrompt?.text).toContain(REFUSAL);
    expect(runs).toHaveLength(1);

    // Another revision dismisses a stale toast, and its action no longer reaches the bot.
    useInkViewerStore.setState({ pendingChatPrompt: null });
    addToast.mockClear();
    await page.getByRole("button", { name: "Export…" }).click();
    await page.getByRole("button", { name: /Certified STEP/ }).click();
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    await userEvent.keyboard("{Escape}");
    runs[1]!(502, { error: REFUSAL, refused: true });
    await vi.waitFor(() => expect(addToast).toHaveBeenCalled());
    const toastId = addToast.mock.results[0]?.value;
    useInkExportStore.getState().setRevision(8);
    expect(closeToast).toHaveBeenCalledWith(toastId);
    clickToastAction(addToast.mock.calls[0]?.[0]);
    expect(useInkViewerStore.getState().pendingChatPrompt).toBeNull();
  });

  it("toasts a crash with its short reason and a Retry that exports again", async () => {
    using addToast = vi.spyOn(toastManager, "add");
    await using session = await startStepExport();
    const { runs } = session;
    await userEvent.keyboard("{Escape}");
    runs[0]!(502, { error: "Export timed out" });

    await vi.waitFor(() => expect(addToast).toHaveBeenCalled());
    const toast = addToast.mock.calls[0]![0];
    expect(toast).toMatchObject({
      description: "Export timed out",
      actionProps: { children: "Retry" },
    });
    clickToastAction(toast);
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(useInkViewerStore.getState().pendingChatPrompt).toBeNull();
  });

  it("announces an export saved while the same model was shown again, never a superseded one", async () => {
    using addToast = vi.spyOn(toastManager, "add");
    const saved = {
      ok: true,
      kind: "step",
      relativeDir: "exports",
      summary: "Certified STEP · 9 KB",
      files: [{ name: "gimbal.step", downloadUrl: "/api/ink/export/file?id=gimbal" }],
    };
    const show = (bundleRevision: number, sourceFingerprint: string, target = "base") =>
      useInkViewerStore.getState().setEngineState({
        fileAbs: "/work/gimbal.ink",
        target,
        build: { state: "ok" },
        bundleRevision,
        sourceFingerprint,
      });
    show(7, "first");
    try {
      await using session = await startStepExport();
      const { runs } = session;
      // An edit lands before the export answers: its file is not the model on screen.
      show(8, "edited");
      runs[0]!(200, saved);
      await page.getByRole("button", { name: /Certified STEP/ }).click();
      await vi.waitFor(() => expect(runs).toHaveLength(2));
      // A different target in the same source file has the same fingerprint.
      show(9, "edited", "motor");
      runs[1]!(200, { ...saved, summary: "Base only" });
      await page.getByRole("button", { name: /Certified STEP/ }).click();
      await vi.waitFor(() => expect(runs).toHaveLength(3));
      // Returning and retrying can join the same export on the server.
      useInkViewerStore.getState().setEngineState({ fileAbs: "/work/other.ink" });
      show(10, "edited", "motor");
      await page.getByRole("button", { name: /Certified STEP/ }).click();
      await vi.waitFor(() => expect(runs).toHaveLength(4));
      runs[2]!(200, { ...saved, summary: "Before retry" });
      // Reopening again without retrying should still announce the latest save.
      show(11, "edited", "motor");
      runs[3]!(200, saved);

      await vi.waitFor(() =>
        expect(addToast).toHaveBeenCalledWith(
          expect.objectContaining({
            description: "gimbal.step · Certified STEP · 9 KB in exports",
          }),
        ),
      );
      expect(addToast).toHaveBeenCalledOnce();
      expect(addToast.mock.calls[0]![0]).toMatchObject({
        type: "success",
        title: "Certified STEP saved",
      });
    } finally {
      useInkViewerStore.getState().setEngineState(null);
    }
  });

  it("names the active scoped model in Ask bot even while options for the previous model are still refreshing", async () => {
    const runs: Array<(status: number, body: unknown) => void> = [];
    const optionsReplies: Array<(status: number, body: unknown) => void> = [];
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    using _server = stubGlobal("fetch", (input: RequestInfo | URL) =>
      String(input).includes("/api/ink/export/options")
        ? new Promise<Response>((resolve) => {
            optionsReplies.push((status, body) => resolve(json(status, body)));
          })
        : new Promise<Response>((resolve) => {
            runs.push((status, body) => resolve(json(status, body)));
          }),
    );

    useInkViewerStore.setState({
      engineState: {
        instanceId: "inst-1",
        modelName: "Gimbal",
        file: "gimbal.ink",
        fileAbs: "/proj/gimbal.ink",
        bundleRevision: 1,
      },
    });
    useInkExportStore.setState({ revision: 1, runs: {}, options: { status: "idle" } });

    try {
      await using screen = await render(<Card modelName="Gimbal" />);
      await screen.getByRole("button", { name: "Export…" }).click();
      await vi.waitFor(() => expect(optionsReplies).toHaveLength(1));
      optionsReplies[0]!(200, OPTIONS);
      await expect.element(page.getByRole("button", { name: /Certified STEP/ })).toBeVisible();

      // Close Export, switch to Turret, and reopen while Turret's options refresh is still in flight.
      await userEvent.keyboard("{Escape}");
      useInkViewerStore.setState({
        engineState: {
          instanceId: "inst-1",
          modelName: "Turret",
          target: "base/plate",
          file: "turret.ink",
          fileAbs: "/proj/turret.ink",
          bundleRevision: 2,
        },
      });
      await screen.getByRole("button", { name: "Export…" }).click();
      await vi.waitFor(() => expect(optionsReplies).toHaveLength(2));
      await expect
        .element(page.getByRole("heading", { name: "Fabrication · base/plate" }))
        .toBeVisible();
      await page.getByRole("button", { name: /Certified STEP/ }).click();
      await vi.waitFor(() => expect(runs).toHaveLength(1));
      runs[0]!(502, { error: REFUSAL, refused: true });

      await page.getByRole("button", { name: "Ask bot to fix" }).click();
      const prompt = useInkViewerStore.getState().pendingChatPrompt?.text ?? "";
      expect(prompt).toContain(
        "The Certified STEP (.step) export of Turret · base/plate was refused:",
      );
      expect(prompt).not.toContain("of Gimbal");
    } finally {
      useInkExportStore.setState({ revision: null, runs: {}, options: { status: "idle" } });
      useInkViewerStore.setState({ engineState: null, pendingChatPrompt: null });
    }
  });

  it("keeps a refusal and Ask bot visible when a pending options refresh fails in either order, and shortens deep paths in toasts", async () => {
    using addToast = vi.spyOn(toastManager, "add");
    const deepRefusal =
      "root/chassis/drive/left/gearbox/stage2/carrier/planet/pin/retainer/clip/ice-details: a cell index must be clamped to whole-number bounds. Place the copies with pattern-linear.";
    const runs: Array<(status: number, body: unknown) => void> = [];
    const optionsReplies: Array<(status: number, body: unknown) => void> = [];
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    using _server = stubGlobal("fetch", (input: RequestInfo | URL) =>
      String(input).includes("/api/ink/export/options")
        ? new Promise<Response>((resolve) => {
            optionsReplies.push((status, body) => resolve(json(status, body)));
          })
        : new Promise<Response>((resolve) => {
            runs.push((status, body) => resolve(json(status, body)));
          }),
    );

    useInkViewerStore.setState({
      engineState: {
        instanceId: "inst-1",
        modelName: "Gimbal",
        file: "gimbal.ink",
        fileAbs: "/proj/gimbal.ink",
        bundleRevision: 7,
      },
    });
    useInkExportStore.setState({ revision: 7, runs: {}, options: { status: "idle" } });
    try {
      await using screen = await render(<Card modelName="Gimbal" />);
      await screen.getByRole("button", { name: "Export…" }).click();
      await vi.waitFor(() => expect(optionsReplies).toHaveLength(1));
      optionsReplies[0]!(200, OPTIONS);
      await page.getByRole("button", { name: /Certified STEP/ }).click();
      await vi.waitFor(() => expect(runs).toHaveLength(1));

      // Order 1: 503 arrives BEFORE refusal settles in the open popover -> refusal still shows inline with Ask bot.
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("dialog", { name: "Export" })).not.toBeInTheDocument();
      await screen.getByRole("button", { name: /Export/ }).click();
      await vi.waitFor(() => expect(optionsReplies).toHaveLength(2));
      optionsReplies[1]!(503, { error: "engine busy" });
      await expect.element(page.getByText("Couldn't load exports")).toBeVisible();

      runs[0]!(502, { error: deepRefusal, refused: true });
      await expect.element(page.getByText(/a cell index must be clamped/)).toBeVisible();
      await page.getByRole("button", { name: "Ask bot to fix" }).click();
      expect(useInkViewerStore.getState().pendingChatPrompt?.text).toContain(
        "The Certified STEP (.step) export of Gimbal was refused:",
      );
      expect(useInkViewerStore.getState().pendingChatPrompt?.text).toContain(deepRefusal);

      // Order 2: refusal settles FIRST in the open popover, THEN 503 arrives -> refusal stays visible.
      useInkViewerStore.setState({ pendingChatPrompt: null });
      await screen.getByRole("button", { name: "Export…" }).click();
      await vi.waitFor(() => expect(optionsReplies).toHaveLength(3));
      optionsReplies[2]!(200, OPTIONS);
      await page.getByRole("button", { name: /Certified STEP/ }).click();
      await vi.waitFor(() => expect(runs).toHaveLength(2));
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("dialog", { name: "Export" })).not.toBeInTheDocument();
      await screen.getByRole("button", { name: /Export/ }).click();
      await vi.waitFor(() => expect(optionsReplies).toHaveLength(4));

      runs[1]!(502, { error: deepRefusal, refused: true });
      await expect.element(page.getByText(/a cell index must be clamped/)).toBeVisible();
      optionsReplies[3]!(503, { error: "engine busy" });
      await expect.element(page.getByText("Couldn't load exports")).toBeVisible();
      await expect.element(page.getByText(/a cell index must be clamped/)).toBeVisible();
      await expect.element(page.getByRole("button", { name: "Ask bot to fix" })).toBeVisible();

      // When the popover is closed before a deep-path refusal settles, the toast shortens the path
      // (and a colon-less 30-segment path stays fast with zero backtracking).
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("dialog", { name: "Export" })).not.toBeInTheDocument();
      await screen.getByRole("button", { name: "Export…" }).click();
      await vi.waitFor(() => expect(optionsReplies).toHaveLength(5));
      optionsReplies[4]!(200, OPTIONS);
      await page.getByRole("button", { name: /Certified STEP/ }).click();
      await vi.waitFor(() => expect(runs).toHaveLength(3));
      await userEvent.keyboard("{Escape}");
      runs[2]!(502, { error: deepRefusal, refused: true });
      await vi.waitFor(() => expect(addToast).toHaveBeenCalled());
      const toast = addToast.mock.calls[0]![0];
      expect(toast).toMatchObject({
        type: "error",
        title: "Certified STEP export failed",
        description: "…/ice-details: a cell index must be clamped to whole-number bounds",
        actionProps: { children: "Ask bot to fix" },
      });
      clickToastAction(toast);
      expect(useInkViewerStore.getState().pendingChatPrompt?.text).toContain(deepRefusal);
    } finally {
      useInkExportStore.setState({ revision: null, runs: {}, options: { status: "idle" } });
      useInkViewerStore.setState({ engineState: null, pendingChatPrompt: null });
    }
  });
});

const requirement = (
  overrides: Partial<InkRequirementItem> & { readonly name: string },
): InkRequirementItem => ({
  verdict: "yes",
  strength: "proven",
  covers: {},
  accuracy: 0.05,
  paramSpans: {},
  headline: null,
  detail: null,
  leftOut: [],
  witness: null,
  atWitnessParts: [],
  depth: null,
  source: null,
  ...overrides,
});

const answered = (overrides: Partial<InkRequirementsReport>): InkRequirementsState => ({
  modelKey: "scene",
  status: "ready",
  error: null,
  report: {
    allYes: true,
    allProven: true,
    stopped: false,
    counts: {},
    yesAtOneValue: [],
    importedNotRun: 0,
    notCheckedHere: [],
    paramSpans: {},
    tSpan: null,
    requirements: [],
    ...overrides,
  },
});

const OUT = { out: [0, 1] } as const;
const LONG_SCREW = requirement({
  name: "long-screw-into-block",
  verdict: "no",
  covers: { out: "every value" },
  paramSpans: OUT,
  witness: [3.295, 0.317, 7.097],
  atWitnessParts: ["built/block"],
  depth: 1.175,
});
/** `ink require` on build-order.ink: four yes, one proven no. */
const BUILD_ORDER = answered({
  allYes: false,
  allProven: false,
  counts: { yes: 4, no: 1 },
  paramSpans: OUT,
  requirements: [
    requirement({ name: "block" }),
    requirement({ name: "short-screw", strength: "proven to its accuracy", paramSpans: OUT }),
    requirement({ name: "short-screw-into-block", paramSpans: OUT }),
    requirement({ name: "long-screw", strength: "proven to its accuracy", paramSpans: OUT }),
    LONG_SCREW,
  ],
});
/** corexy.ink: two motor ratings estimated at t = 0 only, placement unchecked. */
const COREXY = answered({
  allYes: false,
  allProven: false,
  counts: { yes: 3 },
  yesAtOneValue: ["xy-motorA-within-ratings", "xy-motorB-within-ratings"],
  importedNotRun: 172,
  notCheckedHere: [
    "PLACEMENT NOT CHECKED: a requirement answers for the parts as they are joined in the file, not for where they sit.",
  ],
  requirements: [
    requirement({ name: "load-path-motorA" }),
    ...["A", "B"].map((motor) =>
      requirement({
        name: `xy-motor${motor}-within-ratings`,
        strength: "estimated",
        covers: { t: "one value" },
        accuracy: null,
        leftOut: ["a mass that did not settle: root/xy/beltA"],
      }),
    ),
  ],
});
const DECLARED = [
  { name: "block", claim: "(disjoint a b)", own: true },
  { name: "long-screw", claim: "(disjoint c d)", own: true },
];

describe("model card evidence", () => {
  it.each([700, 1280])("keeps expanded checks above the composer at %i × 740", async (width) => {
    const prior = [innerWidth, innerHeight] as const;
    await page.viewport(width, 740);
    const threadRef = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("model-checks"),
    };
    const anchor = document.createElement("div");
    anchor.style.cssText = "position:fixed;inset:0 0 auto;height:52px";
    document.body.append(anchor);
    useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", true);
    try {
      await using screen = await render(
        <div className="fixed inset-x-0 bottom-0 top-[52px]">
          <InkStageFrameProbe bottomOffsetPx={140} />
          <ThreadDetailsCard
            anchor={{ current: anchor }}
            threadRef={threadRef}
            handle={PopoverCreateHandle()}
            contentKey="checks"
          >
            {() => (
              <>
                <div style={{ height: 275 }} />
                <Card
                  checks={Array.from({ length: 39 }, () => PASS)}
                  checksState="ready"
                  checksMeta={{
                    stopped: false,
                    notChecked: [],
                    coverageLine:
                      "passed: manufacturing | not run: clearance, contacts, attachments, sourcing",
                  }}
                  declaredRequirements={DECLARED}
                  onRunRequirements={vi.fn()}
                />
                <button type="button">Verify</button>
              </>
            )}
          </ThreadDetailsCard>
          <div data-chat-composer-overlay="true" className="absolute inset-x-0 bottom-0 h-[132px]">
            <button type="button" className="absolute bottom-7 right-24">
              Open provider settings
            </button>
          </div>
        </div>,
      );
      const checks = page.getByRole("button", { name: /Quick checks/ });
      await expect
        .element(checks.getByText("Passed 39 · Not run 4", { exact: true }))
        .toBeVisible();
      for (const text of ["Quick checks", "Passed 39 · Not run 4"]) {
        const label = checks.getByText(text, { exact: true }).element();
        expect(label.scrollWidth, text).toBeLessThanOrEqual(label.clientWidth);
      }
      await checks.click();
      await expect.element(checks).toHaveAttribute("aria-expanded", "true");
      const card = checks.element().closest("[data-thread-details-card]")!;
      expect(card.textContent?.match(/2 requirements not run/g)).toHaveLength(1);
      const composer = screen.container.querySelector("[data-chat-composer-overlay]")!;
      expect(card.getBoundingClientRect().bottom).toBeLessThan(
        composer.getBoundingClientRect().top,
      );
      const viewport = card.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
      expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
      await page.getByRole("button", { name: "Verify" }).click();
      expect(viewport.scrollTop).toBeGreaterThan(0);
      await screen.getByRole("button", { name: "Open provider settings" }).click();
    } finally {
      useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", false);
      anchor.remove();
      await page.viewport(...prior);
    }
  });

  it("keeps Run available for requirements introduced by another case", async () => {
    const props = {
      checks: [{ ...PASS, id: "require:fits-0" }],
      checksState: "ready",
      declaredRequirements: [{ name: "fits-0", claim: "(value 0 < 1)", own: true }],
      checksMeta: { hasCases: true, stopped: false, notChecked: [] },
      onRunRequirements: vi.fn(),
    } as const;
    await using screen = await render(<Card {...props} />);
    await expect.element(screen.getByText("Requirements incomplete")).toBeVisible();
    await screen.getByRole("button", { name: "Run", exact: true }).click();
    expect(props.onRunRequirements).toHaveBeenCalledOnce();
    const fail = requirement({
      name: "fits-1",
      verdict: "no",
      witnessT: null,
      detail: "case n = 2",
    });
    await screen.rerender(
      <Card
        {...props}
        requirements={answered({ allYes: false, allProven: false, requirements: [fail] })}
      />,
    );
    await expect.element(screen.getByText("1 requirement failed")).toBeVisible();
    expect(screen.container.textContent).toContain("case n = 2");
  });

  it("keeps static evidence and omits jumps outside the displayed motion", async () => {
    const onFocusRequirement = vi.fn();
    const gap = requirement({
      name: "gap",
      verdict: "no",
      strength: "estimated",
      detail: "separation ≤ 0.1 mm",
      atWitnessParts: ["root/post", "root/tip"],
    });
    const card = (row: InkRequirementItem) => (
      <Card
        motionRange={[0, 1]}
        onFocusRequirement={onFocusRequirement}
        requirements={answered({ allYes: false, allProven: false, requirements: [row] })}
      />
    );
    await using screen = await render(card(gap));
    expect(screen.container.textContent).toContain("separation ≤ 0.1 mm");
    expect(screen.container.textContent).toContain("1 estimate");
    await screen.getByRole("button", { name: /1 requirement failed/ }).click();
    expect(onFocusRequirement).toHaveBeenCalledWith(gap);
    await screen.rerender(card({ ...gap, witnessT: 2 }));
    expect(screen.getByRole("button", { name: /1 requirement failed/ }).query()).toBeNull();
  });

  it("counts automatic answers once and offers a jump only for the displayed motion", async () => {
    const failed = {
      ...FAIL,
      id: "require:block",
      name: "block",
      detail: "t = 0.453125, root/post and root/tip",
      witnessT: 0.453125,
    };
    const alternate = { ...FAIL, id: "require:long-screw", detail: "case pitch = 2" };
    const onFocusCheck = vi.fn();
    const props = {
      checks: [PASS, failed, alternate],
      declaredRequirements: DECLARED,
      motionRange: [0, 1] as const,
      onFocusCheck,
      onRunRequirements: vi.fn(),
      checksState: "ready",
    } as const;
    await using screen = await render(<Card {...props} />);
    expect(screen.container.querySelector("[data-ink-requirements]")).toBeNull();
    await screen.getByRole("button", { name: /2 checks failed/ }).click();
    expect(screen.container.textContent).toContain(failed.detail);
    await screen.getByRole("button", { name: /Show in 3D/ }).click();
    expect(onFocusCheck).toHaveBeenCalledWith(failed);
    expect(props.onRunRequirements).not.toHaveBeenCalled();
    await screen.rerender(
      <Card
        {...props}
        requirements={answered({
          requirements: [
            requirement({
              name: "block",
              verdict: "no",
              detail: failed.detail,
              witnessT: failed.witnessT,
            }),
          ],
        })}
      />,
    );
    await expect.element(screen.getByText("1 check failed")).toBeVisible();
    await expect.element(screen.getByText("1 requirement failed")).toBeVisible();
    const stationary = {
      ...FAIL,
      id: "require:block",
      witnessPair: ["root/post", "root/tip"],
    } as const;
    await screen.rerender(<Card {...props} checks={[stationary]} motionRange={null} />);
    await screen.getByRole("button", { name: /1 check failed/ }).click();
    await screen.getByRole("button", { name: /Show in 3D/ }).click();
    expect(onFocusCheck).toHaveBeenLastCalledWith(stationary);
  });

  it("keeps clean quick checks neutral while declared requirements are not run, and runs them only on ask", async () => {
    const onRunRequirements = vi.fn();
    await using screen = await render(
      <Card
        checks={[PASS]}
        checksState="ready"
        declaredRequirements={DECLARED}
        onRunRequirements={onRunRequirements}
      />,
    );
    await expect.element(screen.getByText("Quick checks pass")).toBeVisible();
    expect(
      screen.container
        .querySelector("[data-ink-checks-summary]")
        ?.getAttribute("data-ink-checks-summary"),
    ).toBe("scoped");
    expect(screen.getByText("Model checks pass").query()).toBeNull();
    await expect.element(screen.getByText("2 requirements not run")).toBeVisible();
    expect(onRunRequirements).not.toHaveBeenCalled();

    await screen.getByRole("button", { name: "Run", exact: true }).click();
    expect(onRunRequirements).toHaveBeenCalledTimes(1);

    await screen.rerender(
      <Card
        checks={[PASS]}
        checksState="ready"
        declaredRequirements={DECLARED}
        requirements={{ modelKey: "scene", status: "running", report: null, error: null }}
      />,
    );
    await expect.element(screen.getByText("Running requirements…")).toBeVisible();
  });

  it("says when quick checks stopped early or skipped a kind of check", async () => {
    await using screen = await render(
      <Card
        checks={[PASS]}
        checksState="ready"
        checksMeta={{ stopped: true, notChecked: ["interference"], notCheckedNote: null }}
      />,
    );
    await expect.element(screen.getByText("Partial")).toBeVisible();
    expect(screen.container.textContent).not.toMatch(/Stopped early|interference/i);
    expect(screen.container.querySelector(".text-success, .text-success-foreground")).toBeNull();
    await screen.getByRole("button", { name: /Quick checks/ }).click();
    await expect.element(screen.getByText("Stopped early")).toBeVisible();
    await expect.element(screen.getByText("Interference")).toBeVisible();
  });

  it("keeps 71 warnings on one row and explains coverage on hover and expansion", async () => {
    await using screen = await render(
      <Card
        checks={Array.from({ length: 71 }, () => THIN_WALL)}
        checksState="ready"
        checksMeta={{
          stopped: true,
          notChecked: ["clearance"],
          coverageLine:
            "passed: manufacturing | not run: clearance, contacts, attachments, sourcing",
        }}
        onAskBot={vi.fn()}
      />,
    );
    const row = screen.getByRole("button", { name: /71 warnings/ });
    await expect.element(row.getByText("Partial")).toBeVisible();
    expect(screen.container.textContent).not.toMatch(
      /Stopped early|not run|manufacturing|clearance/i,
    );
    const label = screen.getByText("71 warnings").element();
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    await userEvent.hover(row);
    await vi.waitFor(() => expect(tooltipText()).toContain("PassedManufacturing"));
    expect(tooltipText()).toContain("Not runClearance, Contacts, Attachments, Sourcing");
    await row.click();
    await expect.element(screen.getByText("Stopped early")).toBeVisible();
    await expect.element(screen.getByText("Manufacturing")).toBeVisible();
    await expect
      .element(screen.getByText("Clearance, Contacts, Attachments, Sourcing"))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("|");
    expect(screen.container.querySelectorAll("[data-ink-checks-list] li")).toHaveLength(71);
    await row.click();
    expect(screen.container.textContent).not.toContain("Manufacturing");
  });

  it("does not present a failed coverage group as a pass even without individual findings", async () => {
    await using screen = await render(
      <Card
        checks={[PASS]}
        checksState="ready"
        checksMeta={{
          stopped: false,
          notChecked: [],
          coverageLine: "passed: clearance, contacts | failed: manufacturing",
        }}
      />,
    );
    expect(screen.container.querySelector(".text-success, .text-success-foreground")).toBeNull();
    await screen.getByRole("button", { name: /Checks failed/ }).click();
    await expect.element(screen.getByText("Manufacturing")).toBeVisible();
  });

  it("exposes Run on older engines without declaredRequirements, and omits Run for imported-only models", async () => {
    const onRunRequirements = vi.fn();
    await using screen = await render(
      <Card
        modelName="build-order"
        checks={[PASS]}
        checksState="ready"
        onRunRequirements={onRunRequirements}
        onSelectOverlay={vi.fn()}
      />,
    );
    await expect.element(screen.getByText("Requirements not run")).toBeVisible();
    const runBtn = screen.getByRole("button", { name: "Run", exact: true });
    await openOverlays();
    const verifyBtn = screen.getByRole("button", { name: "Run Verify", exact: true });
    expect(runBtn.element().className).toContain("forced-colors:focus-visible:outline-solid");
    expect(verifyBtn.element().className).toContain("forced-colors:focus-visible:outline-solid");
    await runBtn.click();
    expect(onRunRequirements).toHaveBeenCalledTimes(1);

    await screen.rerender(
      <Card
        checks={[PASS]}
        checksState="ready"
        declaredRequirements={[
          { name: "lib-a", claim: "(> a 0)", own: false },
          { name: "lib-b", claim: "(> b 0)", own: false },
        ]}
        onRunRequirements={onRunRequirements}
      />,
    );
    await expect.element(screen.getByText("2 imported requirements not run")).toBeVisible();
    expect(screen.getByRole("button", { name: "Run", exact: true }).query()).toBeNull();
    await expect.element(screen.getByText("Quick checks pass")).toBeVisible();
  });

  it("names a failed requirement and flies to its witness on click, keeping quick checks scoped", async () => {
    const onFocusRequirement = vi.fn();
    await using screen = await render(
      <Card
        checks={[PASS]}
        checksState="ready"
        declaredRequirements={DECLARED}
        requirements={BUILD_ORDER}
        onFocusRequirement={onFocusRequirement}
      />,
    );
    await expect.element(screen.getByText("Quick checks pass")).toBeVisible();
    expect(screen.getByText("Model checks pass").query()).toBeNull();
    const row = screen.getByRole("button", { name: /1 requirement failed/ });
    expect(row.element().textContent).toBe("1 requirement failed4/5 yes");
    await expect
      .element(screen.container.querySelector<HTMLElement>("[data-ink-requirements-detail]"))
      .toHaveTextContent("long screw into block · out 0–1 · at 3.3, 0.3, 7.1 mm · block");

    await userEvent.hover(row);
    await vi.waitFor(() =>
      expect(tooltipText()).toBe(
        "long screw into block · Show in 3Dout 0–1at 3.3, 0.3, 7.1 mmblock",
      ),
    );
    await row.click();
    expect(onFocusRequirement).toHaveBeenCalledWith(LONG_SCREW);
  });

  it("keeps stopped scope on partial failures and hides Show in 3D when the failure has no 3D target", async () => {
    const onFocusRequirement = vi.fn();
    const partialFail = answered({
      allYes: false,
      allProven: false,
      stopped: true,
      counts: { yes: 5, no: 1, stopped: 5 },
      requirements: [
        ...Array.from({ length: 5 }, (_, i) => requirement({ name: `ok-${i}` })),
        requirement({
          name: "mass-limit",
          verdict: "no",
          witness: null,
          atWitnessParts: [],
          detail: "exceeds 3 kg",
        }),
        ...Array.from({ length: 5 }, (_, i) =>
          requirement({ name: `stopped-${i}`, verdict: "stopped", strength: null, accuracy: null }),
        ),
      ],
    });
    await using screen = await render(
      <Card
        checks={[PASS]}
        checksState="ready"
        requirements={partialFail}
        onFocusRequirement={onFocusRequirement}
      />,
    );
    await expect.element(screen.getByText("1 requirement failed · stopped early")).toBeVisible();
    expect(screen.getByRole("button", { name: /requirement failed/ }).query()).toBeNull();
    await expect
      .element(screen.container.querySelector<HTMLElement>("[data-ink-requirements-detail]"))
      .toHaveTextContent("mass limit · exceeds 3 kg");
    expect(screen.container.textContent).not.toContain("Unanswered:");
    await userEvent.hover(screen.getByText("1 requirement failed · stopped early"));
    await vi.waitFor(() => expect(tooltipText()).toContain("Unanswered: stopped 0, stopped 1"));
  });

  it("keeps non-spatial failures inspectable alongside spatial failures while Show in 3D targets only eligible ones", async () => {
    const onFocusRequirement = vi.fn();
    const numericFail = requirement({
      name: "torque-margin",
      verdict: "no",
      paramSpans: { k: [1, 3] },
      witness: null,
      atWitnessParts: [],
      detail: "(value k > 2)",
    });
    const mixedFail = answered({
      allYes: false,
      allProven: false,
      counts: { yes: 2, no: 2 },
      requirements: [
        requirement({ name: "ok-1" }),
        requirement({ name: "ok-2" }),
        LONG_SCREW,
        numericFail,
      ],
    });
    await using screen = await render(
      <Card
        checks={[PASS]}
        checksState="ready"
        requirements={mixedFail}
        onFocusRequirement={onFocusRequirement}
      />,
    );
    const row = screen.getByRole("button", { name: /2 requirements failed/ });
    const details = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-ink-requirements-detail]"),
    ).map((el) => el.textContent);
    expect(details).toEqual([
      "long screw into block · out 0–1 · at 3.3, 0.3, 7.1 mm · block",
      "torque margin · k 1–3 · k above 2",
    ]);
    await userEvent.hover(row);
    await vi.waitFor(() => expect(tooltipText()).toContain("torque margin · k 1–3 · k above 2"));
    await row.click();
    expect(onFocusRequirement).toHaveBeenCalledTimes(1);
    expect(onFocusRequirement).toHaveBeenLastCalledWith(LONG_SCREW);
  });

  it("never shows estimates at one pose as a green pass and keeps quick checks neutral", async () => {
    await using screen = await render(
      <Card
        checks={[PASS]}
        checksState="ready"
        declaredRequirements={DECLARED}
        requirements={COREXY}
      />,
    );
    await expect.element(screen.getByText("Quick checks pass")).toBeVisible();
    expect(screen.getByText("Model checks pass").query()).toBeNull();
    const row = screen.container.querySelector("[data-ink-requirements]");
    expect(row?.getAttribute("data-ink-requirements")).toBe("scoped");
    await expect
      .element(screen.getByText("2 estimates at 1 pose · placement not checked"))
      .toBeVisible();
    expect(screen.getByText("All requirements proven").query()).toBeNull();
    expect(
      screen.container.querySelector(
        "[data-ink-requirements] :is(.text-success, .text-success-foreground)",
      ),
    ).toBeNull();
    expect(screen.container.textContent).not.toContain("xy motor A");
    await userEvent.hover(screen.getByText("2 estimates at 1 pose · placement not checked"));
    await vi.waitFor(() =>
      expect(tooltipText()).toContain(
        "Estimated: xy motor A within ratings, xy motor B within ratings",
      ),
    );
    expect(tooltipText()).toContain("Left out: a mass that did not settle: belt A");
    expect(tooltipText()).toContain("where they sit");
  });

  it("reads green only for a run that proved every requirement, with its span and unitless accuracy", async () => {
    await using screen = await render(
      <Card
        checks={[PASS]}
        checksState="ready"
        requirements={answered({
          counts: { yes: 2 },
          paramSpans: OUT,
          requirements: [
            requirement({ name: "a" }),
            requirement({ name: "b", strength: "proven to its accuracy", paramSpans: OUT }),
          ],
        })}
      />,
    );
    await expect.element(screen.getByText("All requirements proven")).toBeVisible();
    await expect
      .element(screen.container.querySelector<HTMLElement>("[data-ink-requirements-detail]"))
      .toHaveTextContent("out 0–1 · ±0.05");

    // The run answered the only quick check, so its row and the caveat on it are gone.
    const only = { ...PASS, id: "require:a", name: "a" };
    const proven = answered({ counts: { yes: 1 }, requirements: [requirement({ name: "a" })] });
    await screen.rerender(<Card checks={[only]} checksState="ready" requirements={proven} />);
    await expect.element(screen.getByText("All requirements proven")).toBeVisible();
    expect(screen.getByText("Quick checks pass").query()).toBeNull();
    await expect.element(screen.getByText("Not a full proof")).toBeVisible();
  });

  it("offers None while the first Verify report is pending", async () => {
    const onSelectOverlay = vi.fn();
    await using screen = await render(
      <Card modelName="Ornament" busyOverlayKey="verify" onSelectOverlay={onSelectOverlay} />,
    );
    await openOverlays();
    await screen.getByRole("button", { name: "None", exact: true }).click();
    expect(onSelectOverlay).toHaveBeenCalledWith({ kind: "none" });
  });

  it("keeps a loaded Verify report distinct from the quick checks, and offers to run one", async () => {
    const onSelectOverlay = vi.fn();
    const verify = {
      id: "verify:report",
      title: "Checks",
      visible: true,
      vectorCount: 0,
      polylineCount: 0,
      witnesses: [
        {
          id: "w1",
          label: "clash",
          severity: "error" as const,
          geometry: { kind: "point" as const, at_mm: [0, 0, 0] as [number, number, number] },
          radius_mm: 1,
        },
      ],
    };
    await using screen = await render(
      <Card
        modelName="Ornament"
        checks={[PASS]}
        checksState="ready"
        onSelectOverlay={onSelectOverlay}
      />,
    );
    await openOverlays();
    expect(screen.getByText("No 3D Verify report").query()).toBeNull();
    const toolbar = screen.getByRole("toolbar", { name: "Overlays" });
    expect(toolbar.getByRole("button").elements()).toHaveLength(1);
    await screen.getByRole("button", { name: "Run Verify" }).click();
    expect(onSelectOverlay).toHaveBeenLastCalledWith({ kind: "verify" });

    await screen.rerender(
      <Card
        checks={[PASS]}
        checksState="ready"
        modelName="Ornament"
        onSelectOverlay={onSelectOverlay}
        overlays={[verify]}
      />,
    );
    expect(screen.getByRole("button", { name: "Run Verify" }).query()).toBeNull();
    const loaded = toolbar.getByRole("button", { name: "Verify 1 witness" });
    expect(document.activeElement).toBe(loaded.element());
    await loaded.click();
    await screen.rerender(
      <Card
        checks={[PASS]}
        checksState="ready"
        onSelectOverlay={onSelectOverlay}
        density="essential"
        overlays={[
          { ...verify, title: "Clearance not verified · 1 undecided pair", witnesses: [] },
        ]}
      />,
    );
    expect(screen.getByText("0 witnesses").query()).not.toBeNull();
    expect(screen.getByText("Clearance not verified · 1 undecided pair").query()).not.toBeNull();
    expect(onSelectOverlay).toHaveBeenLastCalledWith({ kind: "overlay", id: "verify:report" });
    await expect.element(screen.getByText("Quick checks pass")).toBeVisible();
  });

  it.each(["manualJointPoseActive", "previewingValues"] as const)(
    "shows saved checks and Verify only after resetting %s",
    async (preview) => {
      const card = (active: boolean) => (
        <Card
          modelName="Gimbal"
          mass={modelMass({ total_g: 1250 })}
          checks={[PASS]}
          checksState="ready"
          onRunRequirements={vi.fn()}
          onSelectOverlay={vi.fn()}
          {...{ [preview]: active }}
        />
      );
      await using screen = await render(card(false));
      const note = screen.getByText("Reset the preview to check the saved model.");
      expect(note.query()).toBeNull();
      const mass = screen.getByText("1.25 kg");
      await expect.element(mass).toBeVisible();
      const run = screen.getByRole("button", { name: "Run", exact: true });
      await expect.element(run).toBeVisible();
      await screen.rerender(card(true));
      await expect.element(note).toBeVisible();
      if (preview === "previewingValues") expect(mass.query()).toBeNull();
      else await expect.element(mass).toBeVisible();
      expect(screen.container.querySelector("[data-ink-checks-summary]")).toBeNull();
      expect(run.query()).toBeNull();
      expect(screen.getByText("Verification and simulation").query()).toBeNull();
      await screen.rerender(card(false));
      expect(note.query()).toBeNull();
      await expect.element(run).toBeVisible();
      await openOverlays();
      await expect.element(screen.getByRole("button", { name: "Run Verify" })).toBeVisible();
    },
  );
});
