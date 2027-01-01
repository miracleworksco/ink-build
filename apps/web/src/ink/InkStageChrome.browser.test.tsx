import { RegistryContext } from "@effect/atom-react";
import {
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
  isMacPlatform,
} from "@t3tools/shared/keybindings";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { KeybindingRule } from "@t3tools/contracts/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { ornamentState } from "./fixtures/nameOrnament";
import { primaryServerKeybindingsAtom } from "../state/server";
import { toastManager } from "../components/ui/toast";
import { InkExportControl } from "./InkExportMenu";
import { InkModelDetailsSections } from "./InkModelCard";
import { InkMarkupControls } from "./InkMarkupOverlay";
import { useInkMarkupStore } from "./inkMarkupStore";
import { useInkSectionCutStore } from "./inkSectionCut";
import { installMiddleClickPasteGuard } from "./inkMiddleClickGuard";
import { InkModelLoadingBar } from "./InkModelLoadingBar";
import { InkPartsSurface } from "./InkPartsSurface";
import { InkSelectionPill } from "./InkSelectionPill";
import { InkStepFiles } from "./InkStepFiles";
import { InkMotionSection } from "./InkMotionSection";
import { makeBomReport } from "./testHelpers";
import { useInkProcurementStore } from "./useInkProcurement";
import { exportOptionsOf, useInkExportStore } from "./useInkExport";
import type { ViewportHandle } from "./vendor/ink-viewport.js";
import { InkCanvasMenu } from "./viewer/InkCanvasMenu";
import { InkChatShadeToggle, useInkThreadDetailsSection } from "./viewer/InkStageChrome";
import { makeTestStage } from "./viewer/stageTestHelpers";
import { NOOP_ACTIONS, type InkEngineStateSummary, type InkStageRefs } from "./viewer/types";
import { useInkMotionController } from "./viewer/useInkMotionController";
import { useInkViewerStore } from "./viewer/viewerStore";

const EXPORT_OPTIONS = {
  modelName: "Gimbal",
  hasModel: true,
  printer: { id: "x2d", name: "Bambu Lab X2D", machine: "bambu", model: "X2D", summary: null },
  options: [
    {
      id: "gcode-3mf",
      label: "3D Print (X2D)",
      format: ".gcode.3mf",
      detail: "Bambu Lab X2D",
      available: true,
      recommended: true,
      printerName: "Bambu Lab X2D",
      unavailableHint: null,
    },
  ],
  artifacts: [
    {
      id: "a1",
      kind: "wiring-sheet",
      label: "Breadboard wiring sheet",
      filename: "gimbal-wiring.html",
      url: "/api/ink/export/artifact?id=a1",
    },
  ],
};

const EXPORT_RUN = {
  ok: true,
  kind: "gcode-3mf",
  relativeDir: "exports",
  dir: "/work/exports",
  summary: "X2D print file · 2.1 MB",
  files: [
    {
      name: "gimbal.gcode.3mf",
      relativePath: "exports/gimbal.gcode.3mf",
      absPath: "/work/exports/gimbal.gcode.3mf",
      sizeBytes: 2_202_009,
      contentType: "model/3mf",
      downloadUrl: "/api/ink/export/file?id=f1",
      openInline: false,
    },
  ],
  primaryDownloadUrl: "/api/ink/export/file?id=f1",
};

function dispatchMouse(
  target: EventTarget,
  type: "mousedown" | "mouseup" | "auxclick",
  button = 1,
): MouseEvent {
  const event = new MouseEvent(type, { button, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

/** Enough of a playing viewport for the stage's keyboard and playhead. */
const STAGE_REFS = {
  viewportRef: {
    current: {
      setTime: () => undefined,
      setPlaying: () => undefined,
      player: { time: 0, presentedFrame: null, getManifest: () => ({ motion: [0, 4] }) },
    } as unknown as ViewportHandle,
  },
  loadedBundleKeyRef: { current: null },
  motionFrameRef: { current: null },
  playbackReplyRef: { current: null },
  motionStopsRef: { current: null },
} as unknown as InkStageRefs;

/** The stage's keyboard over an open stage with a moving model on screen. */
function StageKeys({ active = true }: { active?: boolean }) {
  useInkMotionController({
    refs: STAGE_REFS,
    covered: false,
    stageActive: active,
    canvasVisible: active,
    markupActive: false,
    motionSceneKey: "routine",
    visibleMotionSpan: [0, 4],
  });
  return null;
}

function stubExportRequests(options = EXPORT_OPTIONS) {
  const pending: Array<(response: Response) => void> = [];
  const server = stubGlobal("fetch", (url: string) => {
    if (url === "/api/ink/export/options") return Promise.resolve(Response.json(options));
    if (url === "/api/ink/export/run")
      return new Promise<Response>((resolve) => pending.push(resolve));
    return Promise.resolve(new Response(null, { status: 404 }));
  });
  return {
    ...server,
    pending,
    finish(response = Response.json(EXPORT_RUN)) {
      const resolve = pending.shift();
      if (!resolve) throw new Error("No export request is pending.");
      resolve(response);
    },
  };
}

/** T3's Thread Details card composing Ink's model sections from the engine's state. */
function ModelDetails() {
  const section = useInkThreadDetailsSection("/work/gimbal");
  return section ? <InkModelDetailsSections {...section.props} /> : null;
}

describe("Ink Build viewer chrome", () => {
  it("shows studies from this project's scene and drops them on a failed edit", async () => {
    using _server = stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    const viewer = useInkViewerStore.getState();
    const scene = {
      project: "/work/gimbal",
      fileAbs: "/work/gimbal/gimbal.ink",
      bundleRevision: 4,
      studies: [{ name: "hang", kind: "stress" }],
    };
    viewer.setEngineState(scene);
    try {
      await using screen = await render(<ModelDetails />);
      await screen.getByText("Verification and simulation", { exact: true }).click();
      const stress = screen.getByText("Stress", { exact: true });
      await expect.element(stress).toBeVisible();
      viewer.setEngineState({ ...scene, studies: [], build: { state: "failed" } });
      await expect.element(stress).not.toBeInTheDocument();
      viewer.setEngineState(scene);
      await expect.element(stress).toBeVisible();
      viewer.setEngineState({ ...scene, project: "/work/other" });
      await expect.element(stress).not.toBeInTheDocument();
    } finally {
      viewer.clearScene();
    }
  });

  it("offers Retry when a save interrupts requirements without a scene change", async () => {
    const viewer = useInkViewerStore.getState();
    const scene = {
      project: "/work/gimbal",
      fileAbs: "/work/gimbal/gimbal.ink",
      bundleRevision: 4,
      declaredRequirements: [{ name: "gap", claim: "(disjoint a b)", own: true }],
    };
    const timeout = "Ink source verification timed out after 15 seconds.";
    const run = vi
      .fn(async () => Response.json({ error: timeout }, { status: 504 }))
      .mockResolvedValueOnce(Response.json({ error: "The model changed." }, { status: 409 }));
    using _server = stubGlobal("fetch", async (url: string) =>
      url.endsWith("/checks/require") ? run() : new Response(null, { status: 503 }),
    );
    viewer.setActions(makeTestStage(null, null).actions);
    viewer.setEngineState(scene);
    try {
      await using screen = await render(<ModelDetails />);
      await screen.getByRole("button", { name: "Run", exact: true }).click();
      const error = screen.getByText("Requirements didn't finish");
      await expect.element(error).toBeVisible();
      await screen.getByRole("button", { name: "Retry" }).click();
      await error.hover();
      await expect.element(page.getByText(timeout)).toBeVisible();
      viewer.setEngineState({ ...scene, bundleRevision: 5 });
      await expect.element(screen.getByText("1 requirement not run")).toBeVisible();
    } finally {
      viewer.setActions(viewer.actions);
      viewer.clearScene();
    }
  });

  it("checks motion only on demand and drops the result on a failed edit", async () => {
    const viewer = useInkViewerStore.getState();
    const scene = {
      project: "/work/gimbal",
      fileAbs: "/work/gimbal/gimbal.ink",
      modelName: "Gimbal",
      bundleRevision: 4,
      timeSpan: [0, 1] as const,
    };
    const motion = vi.fn(async () =>
      Response.json({
        scene,
        report: {
          verdict: "failed",
          span: [0, 1],
          time: 0.5,
          pair: ["shuttle", "obstacle"],
        },
      }),
    );
    using _server = stubGlobal("fetch", async (url: string) =>
      url.endsWith("/checks/motion") ? motion() : new Response(null, { status: 503 }),
    );
    viewer.setEngineState(scene);
    try {
      await using screen = await render(<ModelDetails />);
      const run = screen.getByRole("button", { name: "Check motion" });
      await expect.element(run).toBeVisible();
      expect(motion).not.toHaveBeenCalled();
      motion.mockResolvedValueOnce(
        Response.json({ error: "Motion check timed out." }, { status: 504 }),
      );
      await run.click();
      await expect.element(screen.getByText("Motion check timed out.")).toBeVisible();
      await run.click();
      await expect.element(screen.getByText("Motion clash")).toBeVisible();
      await expect.element(screen.getByText(/shuttle ↔ obstacle · ≈ 0.5 s/)).toBeVisible();
      viewer.setEngineState({ ...scene, t: 0.6 });
      expect(motion).toHaveBeenCalledTimes(2);
      viewer.setEngineState({ ...scene, build: { state: "failed" } });
      await expect.element(screen.getByText("Motion clash")).not.toBeInTheDocument();
      viewer.setEngineState(scene);
      await expect.element(run).toBeVisible();
      expect(screen.getByText("Motion clash").query()).toBeNull();
    } finally {
      viewer.setEngineState(null);
    }
  });

  it("offers a project's STEP files in place of the suggestions, and says when Ink cannot open one", async () => {
    let names: string[] = [];
    let converts = false;
    using _ = stubGlobal("fetch", async (_url: RequestInfo | URL, init?: RequestInit) =>
      init?.method !== "POST"
        ? Response.json({ names })
        : converts
          ? Response.json({ file: "/work/box/box.ink" })
          : Response.json({ error: "no match" }, { status: 422 }),
    );
    const onOpenModel = vi.fn();
    const stage = <InkStepFiles onOpenModel={onOpenModel}>Suggestions</InkStepFiles>;
    {
      await using empty = await render(stage);
      await expect.element(empty.getByText("Suggestions")).toBeVisible();
    }
    names = ["box.step"];
    await using screen = await render(stage);
    const open = screen.getByRole("button", { name: "Open box.step" });
    await open.click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Ink can't turn box.step into an editable model by itself. Ask the bot to work from it.",
      );
    expect(screen.getByText("Suggestions").query()).toBeNull();
    expect(onOpenModel).not.toHaveBeenCalled();
    converts = true;
    await open.click();
    await vi.waitFor(() => expect(onOpenModel).toHaveBeenCalledWith("/work/box/box.ink"));
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("distinguishes an empty Parts panel from a model still loading", async () => {
    const viewer = useInkViewerStore.getState();
    const empty = { project: "/work/gimbal", fileAbs: null, catalog: [], bundleRevision: 0 };
    await using screen = await render(<InkPartsSurface />);
    try {
      viewer.setEngineState(empty);
      await expect.element(screen.getByText("No models yet")).toBeVisible();
      const catalog = [{ name: "Gimbal", path: "/work/gimbal/gimbal.ink" }];
      viewer.setEngineState({ ...empty, catalog });
      await expect.element(screen.getByText("Choose a model")).toBeVisible();
      viewer.setEngineState({ ...empty, catalog, build: { state: "building" } });
      await expect.element(screen.getByText("Choose a model")).not.toBeInTheDocument();
    } finally {
      viewer.setEngineState(null);
    }
  });

  it("leaves the order alone until Parts opens, even when a part is selected or the model changes", async () => {
    const bomReport = makeBomReport({
      print_3d: [
        {
          id: "foot",
          line_id: "base-plate",
          name: "Base plate",
          instance_paths: ["root/Base"],
          quantity: 1,
          material: "PETG",
          material_inferred: false,
          envelope_mm: [10, 20, 30],
          estimation_assumptions: "",
          classification_reason: "",
        },
        {
          id: "arm",
          line_id: "swing-arm",
          name: "Swing arm",
          instance_paths: ["root/Arm"],
          quantity: 1,
          material: "PETG",
          material_inferred: false,
          envelope_mm: [10, 20, 30],
          estimation_assumptions: "",
          classification_reason: "",
        },
      ],
    });
    const pendingBoms: Array<() => void> = [];
    const bom = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          pendingBoms.push(() => resolve(Response.json({ report: bomReport })));
        }),
    );
    const shop = vi.fn(() => Response.json({}));
    const plan = vi.fn(() => Response.json({ packet: null }));
    using _server = stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url.includes("/bom")
          ? bom()
          : Promise.resolve(
              url.includes("/shop-profile")
                ? shop()
                : url.includes("/buy/plan")
                  ? plan()
                  : new Response("{}", { status: 503 }),
            ),
      ),
    );
    const viewer = useInkViewerStore.getState();
    const scene = {
      project: "/work/gimbal",
      fileAbs: "/work/gimbal/gimbal.ink",
      bundleRevision: 2,
    };
    const canvasRef = { current: null };
    const envId = EnvironmentId.make("local");
    const StageWithParts = ({ showParts }: { readonly showParts: boolean }) => (
      <>
        <ModelDetails />
        <InkSelectionPill
          environmentId={envId}
          threadId="thread"
          viewportRef={STAGE_REFS.viewportRef}
        />
        <InkCanvasMenu
          environmentId={envId}
          threadId="thread"
          viewportRef={STAGE_REFS.viewportRef}
          canvasRef={canvasRef}
        />
        {showParts ? <InkPartsSurface /> : null}
      </>
    );
    viewer.setEngineState(scene);
    try {
      using _timers = fakeTimers();
      await using panel = await render(<StageWithParts showParts={false} />);
      await vi.advanceTimersByTimeAsync(500);
      expect(bom).not.toHaveBeenCalled();

      // Selecting or right-clicking a part with Parts closed must not run BOM, shop or plan.
      await act(() => viewer.setSelectedPart({ part: "root/Base", instance: 0 }));
      await vi.advanceTimersByTimeAsync(500);
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(500);
      await act(() =>
        useInkViewerStore.setState({
          canvasMenu: { parts: [{ part: "root/Base", instance: 0 }], x: 10, y: 10, revision: 2 },
        }),
      );
      await vi.advanceTimersByTimeAsync(500);
      expect(bom).not.toHaveBeenCalled();
      expect(shop).not.toHaveBeenCalled();
      expect(plan).not.toHaveBeenCalled();

      // Right-click "Open in Parts" works before the list loads, and changing selection while
      // loading redirects the waiting Inspect request to the newly picked part.
      await page.getByRole("menuitem", { name: "Open in Parts" }).click();
      expect(useInkProcurementStore.getState().partKey).toBe("root/Base");
      await panel.rerender(<StageWithParts showParts />);
      await vi.advanceTimersByTimeAsync(500);
      expect(bom).toHaveBeenCalledOnce();
      await act(() => viewer.setSelectedPart({ part: "root/Arm", instance: 1 }));
      expect(useInkProcurementStore.getState().partKey).toBe("root/Arm");
      // An edit to the same model mid-load preserves the waiting Inspect target.
      await act(() =>
        viewer.setEngineState({ ...scene, bundleRevision: 3, build: { state: "building" } }),
      );
      await vi.advanceTimersByTimeAsync(500);
      expect(useInkProcurementStore.getState().partKey).toBe("root/Arm");
      await act(() =>
        viewer.setEngineState({ ...scene, bundleRevision: 3, build: { state: "ok" } }),
      );
      await vi.advanceTimersByTimeAsync(500);
      expect(bom).toHaveBeenCalledTimes(2);
      pendingBoms.shift()?.();
      pendingBoms.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
      await expect.element(panel.getByRole("heading", { name: "Swing arm" })).toBeVisible();
      // Re-indexing the selected part during a reload (while inspected is null) must not jump an
      // open detail to the selected part.
      await act(() => {
        useInkViewerStore.setState({ inspected: null });
        viewer.setSelectedPart({ part: "root/Base", instance: 9 });
      });
      await expect.element(panel.getByRole("heading", { name: "Swing arm" })).toBeVisible();
      await panel.getByRole("button", { name: "Parts" }).click();
      await expect
        .element(panel.getByRole("button", { name: "Details for Swing arm" }))
        .toHaveFocus();

      // Once the order is loaded, a non-orderable part offers no Inspect action.
      await act(() => viewer.setSelectedPart({ part: "root/NotInBom", instance: 2 }));
      expect(panel.getByRole("button", { name: "Inspect" }).query()).toBeNull();

      // Closing Parts keeps the order idle across focus and model edits.
      await panel.rerender(<StageWithParts showParts={false} />);
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(500);
      expect(bom).toHaveBeenCalledTimes(2);
      await act(() => viewer.setEngineState({ ...scene, bundleRevision: 4 }));
      await vi.advanceTimersByTimeAsync(500);
      expect(bom).toHaveBeenCalledTimes(2);

      // Re-indexing an already-selected part while waiting on a right-clicked Open in Parts must
      // not replace the waiting target, and clearing selection cancels a waiting Inspect.
      await act(() =>
        viewer.setEngineState({
          ...scene,
          fileAbs: "/work/gimbal/other.ink",
          bundleRevision: 1,
        }),
      );
      await act(() => viewer.setSelectedPart({ part: "root/Base", instance: 0 }));
      await act(() =>
        useInkViewerStore.setState({
          canvasMenu: { parts: [{ part: "root/Arm", instance: 1 }], x: 10, y: 10, revision: 1 },
        }),
      );
      await page.getByRole("menuitem", { name: "Open in Parts" }).click();
      await panel.rerender(<StageWithParts showParts />);
      await vi.advanceTimersByTimeAsync(500);
      await act(() => viewer.setSelectedPart({ part: "root/Base", instance: 7 }));
      expect(useInkProcurementStore.getState().partKey).toBe("root/Arm");
      await act(() => viewer.setSelectedPart(null));
      expect(useInkProcurementStore.getState().partKey).toBeNull();
      pendingBoms.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
      await expect
        .element(panel.getByRole("button", { name: "Details for Base plate" }))
        .toBeVisible();

      // Inspecting a non-orderable part before the list loads settles cleanly to the full list.
      await panel.rerender(<StageWithParts showParts={false} />);
      await act(() =>
        viewer.setEngineState({
          ...scene,
          fileAbs: "/work/gimbal/third.ink",
          bundleRevision: 1,
        }),
      );
      await act(() => viewer.setSelectedPart({ part: "root/NotInBom", instance: 2 }));
      await panel.getByRole("button", { name: "Inspect" }).click();
      await panel.rerender(<StageWithParts showParts />);
      await vi.advanceTimersByTimeAsync(500);
      pendingBoms.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
      await expect.poll(() => useInkProcurementStore.getState().partKey).toBeNull();
      await expect
        .element(panel.getByRole("button", { name: "Details for Base plate" }))
        .toBeVisible();
    } finally {
      useInkViewerStore.setState({ canvasMenu: null });
      viewer.setSelectedPart(null);
      viewer.setEngineState(null);
      useInkProcurementStore.getState().setRevision(null);
    }
  });

  it("drops the old Parts order on model switches, edits and failed rebuilds", async () => {
    const report = makeBomReport({
      unclassified: [
        { id: "bracket", name: "Bracket", quantity: 1, envelope_mm: [1, 2, 3], reason: "custom" },
      ],
    });
    const bom = vi.fn(() => Response.json({ report }));
    using _server = stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve(url.includes("/bom") ? bom() : new Response("{}", { status: 503 })),
      ),
    );
    const viewer = useInkViewerStore.getState();
    const parts = useInkProcurementStore.getState;
    const scene = {
      project: "/work/gimbal",
      fileAbs: "/work/gimbal/gimbal.ink",
      bundleRevision: 2,
    };
    const other = { ...scene, fileAbs: "/work/gimbal/other.ink" };
    viewer.setEngineState(scene);
    try {
      await using panel = await render(
        <>
          <ModelDetails />
          <InkPartsSurface />
        </>,
      );
      const row = panel.getByRole("button", { name: "Details for Bracket" });
      await expect.element(row).toBeVisible();
      parts().setPartKey("bracket");
      viewer.setEngineState(other);
      expect(parts()).toMatchObject({
        revision: null,
        bom: { status: "idle" },
        plan: { status: "idle" },
        partKey: null,
      });
      parts().warm();
      expect(bom).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(bom).toHaveBeenCalledTimes(2));
      await expect.element(row).toBeVisible();

      // Two state frames in the same stream chunk can end at the original identity.
      viewer.setEngineState(scene);
      viewer.setEngineState(other);
      expect(parts().bom.status).toBe("idle");
      await vi.waitFor(() => expect(bom).toHaveBeenCalledTimes(3));
      await expect.element(row).toBeVisible();

      // A failed edit can leave the last good bundle on screen indefinitely.
      const fix = panel.getByText("Fix the model error first");
      using _timers = fakeTimers();
      viewer.setEngineState({ ...other, build: { state: "failed" } });
      expect(parts().revision).toBeNull();
      await expect.element(row).not.toBeInTheDocument();
      await expect.element(fix).toBeVisible();
      await vi.advanceTimersByTimeAsync(500);
      expect(bom).toHaveBeenCalledTimes(3);
      viewer.setEngineState(other);
      await expect.element(fix).not.toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(500);
      expect(bom).toHaveBeenCalledTimes(4);
      await expect.element(row).toBeVisible();
      viewer.setEngineState({ ...other, bundleRevision: 4 });
      expect(parts().revision).toBeNull();
    } finally {
      viewer.setEngineState(null);
      parts().setRevision(null);
    }
  });

  it("retires sheet links and ignores a late refresh when a replacement shares the revision", async () => {
    const viewer = useInkViewerStore.getState();
    const exports = useInkExportStore.getState;
    const scene = {
      project: "/work/gimbal",
      fileAbs: "/work/gimbal/gimbal.ink",
      modelName: "Gimbal",
      bundleRevision: 2,
    };
    const pending = Promise.withResolvers<Response>();
    let model = EXPORT_OPTIONS;
    const options = vi.fn(() => Promise.resolve(Response.json(model)));
    using _server = stubGlobal("fetch", (url: RequestInfo | URL) =>
      String(url).includes("/export/options")
        ? options()
        : Promise.resolve(new Response("{}", { status: 503 })),
    );
    viewer.setEngineState(scene);
    try {
      await using screen = await render(<ModelDetails />);
      await vi.waitFor(() => expect(exports().options.status).toBe("ready"));
      await screen.getByRole("button", { name: "Export…" }).click();
      const sheet = page.getByRole("link", { name: "Breadboard wiring sheet" });
      await expect.element(sheet).toBeVisible();
      options.mockReturnValueOnce(pending.promise);
      const refresh = exports().loadOptions();
      model = { ...EXPORT_OPTIONS, modelName: "Other", artifacts: [] };
      viewer.setEngineState({ ...scene, fileAbs: "/work/gimbal/other.ink", modelName: "Other" });
      expect(exportOptionsOf(exports().options)?.artifacts ?? []).toEqual([]);
      pending.resolve(Response.json(EXPORT_OPTIONS));
      await refresh;
      expect(exportOptionsOf(exports().options)?.artifacts ?? []).toEqual([]);
      await expect.element(sheet).not.toBeInTheDocument();
      await vi.waitFor(() =>
        expect(exports().options).toMatchObject({ status: "ready", value: { modelName: "Other" } }),
      );
      expect(sheet.query()).toBeNull();
    } finally {
      viewer.setEngineState(null);
    }
  });

  it("shows the weight from the real ornament engine state", async () => {
    using _server = stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}", { status: 503 }))),
    );
    const viewer = useInkViewerStore.getState();
    viewer.setEngineState(ornamentState);
    try {
      await using screen = await render(<ModelDetails />);
      await expect.element(screen.getByText("19.058 g")).toBeVisible();
    } finally {
      viewer.setEngineState(null);
    }
  });

  it("hands the Model card the engine's freshness so a rebuild never shows the last checks", async () => {
    using _server = stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}", { status: 503 }))),
    );
    const scene = (state: Partial<InkEngineStateSummary>): InkEngineStateSummary => ({
      project: "/work/gimbal",
      fileAbs: "/work/gimbal/gimbal.ink",
      modelName: "Gimbal",
      bundleRevision: 2,
      mass: { total_g: 1250 },
      ...state,
    });
    const pass = { name: "Clearance", status: "pass", detail: "" };
    const viewer = useInkViewerStore.getState();
    viewer.setEngineState(
      scene({ checksState: "pending", checks: [], massState: "pending", refining: true }),
    );
    try {
      await using screen = await render(<ModelDetails />);
      // The engine checks only once exact geometry is done, so refining reads as building.
      await expect.element(screen.getByText("Building model…")).toBeVisible();

      viewer.setEngineState(
        scene({ checksState: "pending", checks: [pass], massState: "pending" }),
      );
      await expect.element(screen.getByText("Checking model…")).toBeVisible();
      expect(screen.getByText("Gimbal").element().parentElement?.textContent).toBe("Gimbal");
      expect(page.getByText("1.25 kg").elements()).toHaveLength(0);

      viewer.setEngineState(scene({ checksState: "ready", checks: [pass], massState: "ready" }));
      await expect.element(screen.getByText("Quick checks pass")).toBeVisible();
      await expect.element(screen.getByText("1.25 kg")).toBeVisible();

      // Reopening is a request first. The store still holds the old file's evidence.
      const ticket = viewer.beginModelOpen("/work/gimbal/gimbal.ink");
      try {
        await expect.element(screen.getByText("Building model…")).toBeVisible();
        expect(page.getByText(/checks pass/).elements()).toHaveLength(0);
      } finally {
        viewer.failModelOpen(ticket);
      }
    } finally {
      viewer.setEngineState(null);
    }
  });

  it("keeps the weight through a pause or scrub, dims it through an edit, and drops it for another model", async () => {
    using _server = stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}", { status: 503 }))),
    );
    const viewer = useInkViewerStore.getState();
    const scene = (state: Partial<InkEngineStateSummary>): InkEngineStateSummary => ({
      project: "/work/gimbal",
      fileAbs: "/work/gimbal/gimbal.ink",
      modelName: "Gimbal",
      bundleRevision: 2,
      timeSpan: [0, 4],
      ...state,
    });
    const weighed = (totalG: number): Partial<InkEngineStateSummary> => ({
      massState: "ready",
      mass: { status: "done", parts: 3, weighed_parts: 3, total_g: totalG },
    });
    // Playing or re-weighing, the engine clears every part's mass and sends no total.
    const unweighed = (status: "moving" | "weighing"): Partial<InkEngineStateSummary> => ({
      massState: "pending",
      mass: { status, parts: 3, weighed_parts: 0, total_g: null, weighed_g: 0 },
    });
    const overview = (name: string) =>
      page.getByText(name, { exact: true }).element().parentElement?.textContent;
    const weight = (text: string) => page.getByText(text, { exact: true });
    viewer.setEngineState(scene(weighed(1250)));
    try {
      await using _screen = await render(<ModelDetails />);
      await expect.element(weight("1.25 kg")).toBeVisible();

      const ticket = viewer.beginModelOpen("/work/gimbal/missing.ink");
      await expect.element(weight("1.25 kg")).not.toBeInTheDocument();
      viewer.failModelOpen(ticket);
      await expect.element(weight("1.25 kg")).toBeVisible();

      // Play, scrub and pause on the same build: the last weight stays, with no flash.
      for (const frame of [
        scene({ ...unweighed("moving"), t: 0.5 }),
        scene({ ...unweighed("moving"), t: 2 }),
        scene({ ...unweighed("weighing"), t: 2 }),
      ]) {
        viewer.setEngineState(frame);
        await expect.element(weight("1.25 kg")).toBeVisible();
        expect(overview("Gimbal")).toBe("Gimbal1.25 kg");
      }
      viewer.setEngineState(scene({ ...weighed(1300), t: 2 }));
      await expect.element(weight("1.3 kg")).toBeVisible();
      expect(weight("1.25 kg").elements()).toHaveLength(0);

      // An edit is a new build: the last weight stays, dimmed, until the engine answers for it.
      expect(document.querySelector("[data-ink-mass-stale]")).toBeNull();
      viewer.setEngineState(scene({ ...unweighed("weighing"), bundleRevision: 3 }));
      await expect.poll(() => document.querySelector("[data-ink-mass-stale]")).not.toBeNull();
      expect(overview("Gimbal")).toBe("Gimbal1.3 kg");
      viewer.setEngineState(scene({ ...weighed(900), bundleRevision: 3 }));
      await expect.element(weight("900 g")).toBeVisible();
      expect(weight("1.3 kg").elements()).toHaveLength(0);
      expect(document.querySelector("[data-ink-mass-stale]")).toBeNull();

      // Another model can land on the same revision number and must not borrow this weight.
      const other = { fileAbs: "/work/gimbal/other.ink", modelName: "Other", bundleRevision: 3 };
      viewer.setEngineState(scene({ ...unweighed("weighing"), ...other }));
      await expect.poll(() => overview("Other")).toBe("Other");
      expect(weight("900 g").elements()).toHaveLength(0);

      // Coming back, the first model's weight is no longer the last one the engine answered.
      viewer.setEngineState(scene({ ...unweighed("weighing"), bundleRevision: 3 }));
      await expect.poll(() => overview("Gimbal")).toBe("Gimbal");
      expect(weight("900 g").elements()).toHaveLength(0);
    } finally {
      viewer.setEngineState(null);
    }
  });

  it("exports the bench printer's print file from the popover and says where it went", async () => {
    useInkExportStore.setState({ revision: 3, options: { status: "idle" }, runs: {} });
    using server = stubExportRequests();
    using saved = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    await using screen = await render(<InkExportControl />);

    await screen.getByRole("button", { name: "Export…" }).click();
    const printRow = page.getByRole("button", { name: /3D Print \(X2D\)/ });
    await expect.element(printRow).toBeVisible();
    await expect.element(printRow).toHaveAttribute("data-recommended", "true");
    await expect
      .element(page.getByRole("link", { name: "Breadboard wiring sheet" }))
      .toHaveAttribute("target", "_blank");

    await printRow.click();
    await expect.element(page.getByRole("status").first()).toBeVisible();
    server.finish();

    await expect.element(page.getByText("Saved")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy path" })).toBeVisible();
    const anchor = saved.mock.contexts[0] as HTMLAnchorElement | undefined;
    expect(anchor?.getAttribute("href")).toBe("/api/ink/export/file?id=f1");
    expect(anchor?.download).toBe("gimbal.gcode.3mf");
  });

  it("says how an export ended in a toast once the popover is closed, with a retry on failure", async () => {
    useInkExportStore.setState({ revision: 4, options: { status: "idle" }, runs: {} });
    using server = stubExportRequests();
    using _download = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    using toasts = vi.spyOn(toastManager, "add").mockImplementation(() => "toast");
    await using screen = await render(<InkExportControl />);

    const trigger = screen.getByRole("button", { name: "Export…" });
    await trigger.click();
    await page.getByRole("button", { name: /3D Print \(X2D\)/ }).click();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(page.getByRole("button", { name: /3D Print \(X2D\)/ }))
      .not.toBeInTheDocument();

    server.finish(Response.json({ error: "slicer crashed" }, { status: 500 }));
    await vi.waitFor(() => expect(toasts).toHaveBeenCalledOnce());
    const failure = toasts.mock.calls[0]![0] as {
      type: string;
      title: string;
      description?: string;
      actionProps: { onClick: () => void };
    };
    expect(failure).toMatchObject({ type: "error", title: "3D Print (X2D) export failed" });
    expect(failure.description).toBe("slicer crashed");

    failure.actionProps.onClick();
    await vi.waitFor(() => expect(server.pending).toHaveLength(1));
    server.finish();
    await vi.waitFor(() => expect(toasts).toHaveBeenCalledTimes(2));
    expect(toasts.mock.calls[1]![0]).toMatchObject({
      type: "success",
      title: "3D Print (X2D) saved",
      description: "X2D print file · 2.1 MB in exports",
    });
  });

  it("warns about a missing part after the export menu closes and keeps the warning on reopen", async () => {
    const warning = "kit/rib has no triangles";
    const options = {
      ...EXPORT_OPTIONS,
      options: [{ ...EXPORT_OPTIONS.options[0]!, id: "3mf", label: "3D Mesh", format: ".3mf" }],
    };
    using server = stubExportRequests(options);
    using _download = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    using toasts = vi.spyOn(toastManager, "add").mockImplementation(() => "toast");
    await using screen = await render(<InkExportControl />);
    const trigger = screen.getByRole("button", { name: "Export…" });
    await trigger.click();
    const mesh = page.getByRole("button", { name: /3D Mesh/ });
    await mesh.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(mesh).not.toBeInTheDocument();
    const missing =
      "The saved file is missing kit/rib. Check the shape and thickness before printing.";
    server.finish(
      Response.json({
        ...EXPORT_RUN,
        kind: "3mf",
        files: [{ ...EXPORT_RUN.files[0], name: "kit.3mf" }],
        warnings: [warning],
        missingParts: ["kit/rib"],
      }),
    );
    await vi.waitFor(() => expect(toasts).toHaveBeenCalledOnce());
    expect(toasts.mock.calls[0]![0]).toMatchObject({
      type: "warning",
      title: "kit.3mf saved with warnings",
      description: missing,
    });
    await trigger.click();
    await expect.element(page.getByText(missing)).toBeVisible();
    await expect.element(page.getByText(warning)).toBeVisible();
    await expect.element(page.getByRole("link", { name: "Download" })).toBeVisible();
  });

  it("offers Retry for a drawing when undo has restored the requested model", async () => {
    const viewer = useInkViewerStore.getState();
    const model = { fileAbs: "/work/gimbal.ink", sourceFingerprint: "original", bundleRevision: 6 };
    const drawing = {
      ...EXPORT_OPTIONS.options[0]!,
      id: "drawing",
      label: "Annotated drawing",
      format: ".pdf / .png / .svg / .dxf",
      drawingDpi: 300,
    };
    using server = stubExportRequests({ ...EXPORT_OPTIONS, options: [drawing] });
    viewer.setEngineState(model);
    try {
      await using screen = await render(<InkExportControl />);
      await screen.getByRole("button", { name: "Export…" }).click();
      await page.getByRole("button", { name: /PNG · 300 dpi/ }).click();
      await expect.element(page.getByRole("status").first()).toBeVisible();
      viewer.setEngineState({ ...model, sourceFingerprint: "edit", bundleRevision: 7 });
      viewer.setEngineState({ ...model, bundleRevision: 8 });
      const error = "Model changed during export. Export again.";
      server.finish(Response.json({ error }, { status: 409 }));
      await expect.element(page.getByText(error)).toBeVisible();
      await page.getByRole("button", { name: "Retry" }).click();
      await vi.waitFor(() => expect(server.pending).toHaveLength(1));
      expect(useInkExportStore.getState().runs.drawing).toMatchObject({
        status: "running",
        choice: { format: "png", projection: "third" },
      });
      server.finish(Response.json({ error }, { status: 409 }));
      await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
      viewer.setEngineState({ ...model, sourceFingerprint: "different", bundleRevision: 9 });
      await expect.element(page.getByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    } finally {
      viewer.setEngineState(null);
    }
  });

  it("retires an unfinished export when a rebuild fails on the same model", async () => {
    const viewer = useInkViewerStore.getState();
    const model = { fileAbs: "/work/gimbal.ink", bundleRevision: 6 };
    using server = stubExportRequests();
    using downloads = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    using toasts = vi.spyOn(toastManager, "add").mockImplementation(() => "toast");
    viewer.setEngineState({ ...model, build: { state: "ok" } });
    try {
      await using screen = await render(<InkExportControl />);
      const print = page.getByRole("button", { name: /3D Print \(X2D\)/ });
      await screen.getByRole("button", { name: "Export…" }).click();
      await print.click();
      await expect.element(page.getByRole("status").first()).toBeVisible();
      viewer.setEngineState({ ...model, build: { state: "failed" } });
      await expect.element(page.getByRole("status")).not.toBeInTheDocument();
      await expect.element(print).toHaveAttribute("aria-disabled", "true");
      await userEvent.keyboard("{Escape}");
      const response = Response.json(EXPORT_RUN);
      server.finish(response);
      await vi.waitFor(() => expect(response.bodyUsed).toBe(true));
      expect(useInkExportStore.getState().runs).toEqual({});
      await expect.element(print).not.toBeInTheDocument();
      expect(downloads).not.toHaveBeenCalled();
      expect(toasts).not.toHaveBeenCalled();
    } finally {
      viewer.setEngineState(null);
    }
  });

  it("binds an export to the model it started on when the user switches models", async () => {
    useInkExportStore.setState({
      target: null,
      revision: 6,
      options: { status: "idle" },
      runs: {},
    });
    using server = stubExportRequests();
    using downloads = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    using toasts = vi.spyOn(toastManager, "add").mockImplementation(() => "failed-toast");
    using closes = vi.spyOn(toastManager, "close").mockImplementation(() => undefined);
    await using screen = await render(<InkExportControl />);
    const printRow = page.getByRole("button", { name: /3D Print \(X2D\)/ });

    // Switched before the export finished: the file is saved, but not downloaded for the new model.
    await screen.getByRole("button", { name: "Export…" }).click();
    await printRow.click();
    await userEvent.keyboard("{Escape}");
    useInkExportStore.getState().setRevision(7);
    server.finish();
    await vi.waitFor(() => expect(toasts).toHaveBeenCalledOnce());
    expect(toasts.mock.calls[0]![0]).toMatchObject({
      type: "success",
      description: expect.stringContaining("gimbal.gcode.3mf"),
    });
    expect(downloads).not.toHaveBeenCalled();
    expect(useInkExportStore.getState().runs).toEqual({});

    // A failure on model 7, then a switch to model 8: the toast closes and its Retry does nothing.
    await screen.getByRole("button", { name: "Export…" }).click();
    await printRow.click();
    await userEvent.keyboard("{Escape}");
    server.finish(Response.json({ error: "slicer crashed" }, { status: 500 }));
    await vi.waitFor(() => expect(toasts).toHaveBeenCalledTimes(2));
    const retry = (toasts.mock.calls[1]![0] as { actionProps: { onClick: () => void } }).actionProps
      .onClick;
    useInkExportStore.getState().setRevision(8);
    expect(closes).toHaveBeenCalledWith("failed-toast");
    retry();
    await Promise.resolve();
    expect(server.pending).toHaveLength(0);
  });

  it("still toasts an export that finishes after the panel holding its popover closed", async () => {
    useInkExportStore.setState({
      target: null,
      revision: 9,
      options: { status: "idle" },
      runs: {},
    });
    using server = stubExportRequests();
    using _download = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    using toasts = vi.spyOn(toastManager, "add").mockImplementation(() => "toast");
    const screen = await render(<InkExportControl />);

    await screen.getByRole("button", { name: "Export…" }).click();
    await page.getByRole("button", { name: /3D Print \(X2D\)/ }).click();
    await screen.unmount();
    server.finish();
    await vi.waitFor(() =>
      expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ type: "success" })),
    );
  });

  it("stays quiet while the popover is open, since its rows already say how the export went", async () => {
    useInkExportStore.setState({ revision: 5, options: { status: "idle" }, runs: {} });
    using server = stubExportRequests();
    using _download = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    using toasts = vi.spyOn(toastManager, "add").mockImplementation(() => "toast");
    await using screen = await render(<InkExportControl />);

    await screen.getByRole("button", { name: "Export…" }).click();
    await page.getByRole("button", { name: /3D Print \(X2D\)/ }).click();
    server.finish();
    await expect.element(page.getByText("Saved")).toBeVisible();
    expect(toasts).not.toHaveBeenCalled();
  });

  it("renders determinate blocking progress after the grace delay and clears when idle", async () => {
    await using view = await render(
      <InkModelLoadingBar
        visible
        modelName="elevator"
        building
        refining={false}
        buildProgress={{ phase: "compiling", done: 42, total: 84, elapsedMs: 420 }}
        loadingBundle={false}
        hasVisibleScene={false}
        graceDelayMs={60}
      />,
    );

    expect(document.querySelector('[data-ink-loading-bar="blocking"]')).toBeNull();

    await expect.element(page.getByText("Building elevator…")).toBeVisible();
    await expect.element(page.getByText("42 / 84 parts")).toBeVisible();
    await expect.element(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");

    await view.rerender(
      <InkModelLoadingBar
        visible
        modelName="elevator"
        building={false}
        refining={false}
        buildProgress={null}
        loadingBundle
        hasVisibleScene={false}
        graceDelayMs={60}
      />,
    );
    await expect.element(page.getByText("Preparing 3D viewer…")).toBeVisible();
    expect(document.querySelector('[data-ink-loading-determinate="false"]')).not.toBeNull();

    await view.rerender(
      <InkModelLoadingBar
        visible
        modelName="elevator"
        building={false}
        refining
        buildProgress={{ phase: "refining", done: 63, total: 84, elapsedMs: 1100 }}
        loadingBundle={false}
        hasVisibleScene
        graceDelayMs={60}
      />,
    );
    await expect.element(page.getByText("Loading full model…")).toBeVisible();
    await expect.element(page.getByText("63 / 84")).toBeVisible();
    expect(document.querySelector('[data-ink-loading-bar="refining"]')).not.toBeNull();

    await view.rerender(
      <InkModelLoadingBar
        visible
        modelName="elevator"
        building={false}
        refining={false}
        buildProgress={null}
        loadingBundle={false}
        hasVisibleScene
        graceDelayMs={60}
      />,
    );
    expect(document.querySelector("[data-ink-loading-bar]")).toBeNull();
  });

  it("never jumps progress counts backwards or flashes Reading again within one load", async () => {
    await using view = await render(
      <InkModelLoadingBar
        visible
        modelName="demo"
        building
        refining={false}
        buildProgress={{ phase: "compiling", done: 343, total: 343, elapsedMs: 500 }}
        loadingBundle={false}
        hasVisibleScene={false}
        graceDelayMs={0}
      />,
    );

    await expect.element(page.getByText("Building demo…")).toBeVisible();
    await expect.element(page.getByText("343 / 343 parts")).toBeVisible();

    // Regressed part count (343 -> 318) must hold at 343 / 343.
    await view.rerender(
      <InkModelLoadingBar
        visible
        modelName="demo"
        building
        refining={false}
        buildProgress={{ phase: "compiling", done: 318, total: 343, elapsedMs: 650 }}
        loadingBundle={false}
        hasVisibleScene={false}
        graceDelayMs={0}
      />,
    );
    await expect.element(page.getByText("343 / 343 parts")).toBeVisible();

    // Regressed stage back to parsing must not flash "Reading demo…".
    await view.rerender(
      <InkModelLoadingBar
        visible
        modelName="demo"
        building
        refining={false}
        buildProgress={{ phase: "parsing", done: 0, total: 0, elapsedMs: 700 }}
        loadingBundle={false}
        hasVisibleScene={false}
        graceDelayMs={0}
      />,
    );
    await expect.element(page.getByText("Building demo…")).toBeVisible();
    expect(document.body.textContent).not.toContain("Reading demo");
  });

  it("suppresses middle-click paste on stage/inputs while preserving links and tab close", () => {
    const uninstall = installMiddleClickPasteGuard(window);
    const root = document.createElement("div");
    const canvas = document.createElement("canvas");
    const textarea = document.createElement("textarea");
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    const link = document.createElement("a");
    link.href = "https://ink.build";
    const linkLabel = document.createElement("span");
    linkLabel.textContent = "Docs";
    link.append(linkLabel);
    const tab = document.createElement("div");
    tab.dataset.activeTab = "true";
    const tabTitle = document.createElement("span");
    tabTitle.textContent = "Parts";
    tab.append(tabTitle);

    let tabAuxClicks = 0;
    tab.addEventListener("auxclick", (event) => {
      if (event.button === 1 && !event.defaultPrevented) tabAuxClicks += 1;
    });

    root.append(canvas, textarea, editable, link, tab);
    document.body.append(root);

    try {
      const pointerEvents: string[] = [];
      for (const type of ["pointerdown", "pointermove", "pointerup"] as const) {
        canvas.addEventListener(type, (event) => {
          pointerEvents.push(`${type}:${event.defaultPrevented}`);
        });
      }

      const mDown = dispatchMouse(canvas, "mousedown", 1);
      canvas.dispatchEvent(
        new PointerEvent("pointerdown", { button: 1, bubbles: true, cancelable: true }),
      );
      canvas.dispatchEvent(
        new PointerEvent("pointermove", { buttons: 4, bubbles: true, cancelable: true }),
      );
      canvas.dispatchEvent(
        new PointerEvent("pointerup", { button: 1, bubbles: true, cancelable: true }),
      );
      const mUp = dispatchMouse(canvas, "mouseup", 1);
      const aux = dispatchMouse(canvas, "auxclick", 1);

      expect(pointerEvents).toEqual(["pointerdown:false", "pointermove:false", "pointerup:false"]);
      expect(mDown.defaultPrevented).toBe(true);
      expect(mUp.defaultPrevented).toBe(true);
      expect(aux.defaultPrevented).toBe(true);

      textarea.focus();
      expect(dispatchMouse(textarea, "mousedown", 1).defaultPrevented).toBe(true);
      expect(dispatchMouse(textarea, "mouseup", 1).defaultPrevented).toBe(true);
      expect(dispatchMouse(textarea, "auxclick", 1).defaultPrevented).toBe(true);
      expect(dispatchMouse(editable, "mousedown", 1).defaultPrevented).toBe(true);
      expect(dispatchMouse(textarea, "mousedown", 0).defaultPrevented).toBe(false);

      // Intentional middle-click directly on a link preserves open-in-new-tab.
      expect(dispatchMouse(linkLabel, "mousedown", 1).defaultPrevented).toBe(false);
      expect(dispatchMouse(linkLabel, "mouseup", 1).defaultPrevented).toBe(false);
      expect(dispatchMouse(linkLabel, "auxclick", 1).defaultPrevented).toBe(false);

      // Dragging from the 3D canvas and releasing over a link still suppresses paste/open.
      expect(dispatchMouse(canvas, "mousedown", 1).defaultPrevented).toBe(true);
      expect(dispatchMouse(linkLabel, "mouseup", 1).defaultPrevented).toBe(true);
      expect(dispatchMouse(linkLabel, "auxclick", 1).defaultPrevented).toBe(true);

      // Middle-clicking a right-panel tab suppresses paste on mousedown/mouseup but delivers auxclick.
      expect(dispatchMouse(tabTitle, "mousedown", 1).defaultPrevented).toBe(true);
      expect(dispatchMouse(tabTitle, "mouseup", 1).defaultPrevented).toBe(true);
      expect(dispatchMouse(tabTitle, "auxclick", 1).defaultPrevented).toBe(false);
      expect(tabAuxClicks).toBe(1);
    } finally {
      uninstall();
      root.remove();
    }
  });

  it("keeps the viewer shortcut, pill and tooltip in sync as bindings change", async () => {
    const store = useInkViewerStore.getState();
    using _restore = { [Symbol.dispose]: () => store.setOpen(store.open) };
    store.setOpen(false);
    const mac = isMacPlatform(navigator.platform);
    const mod = mac ? "⌘" : "Ctrl+";
    const press = (key: string) =>
      userEvent.keyboard(mac ? `{Meta>}${key}{/Meta}` : `{Control>}${key}{/Control}`);
    function Toggle() {
      const open = useInkViewerStore((state) => state.open);
      return (
        <>
          <StageKeys active={open} />
          <InkChatShadeToggle
            minimized={open}
            bottomOffsetPx={80}
            isWorking={false}
            needsAttention={false}
            hasError={false}
            onToggle={store.toggle}
          />
        </>
      );
    }
    const stage = (rules: ReadonlyArray<KeybindingRule>) => (
      <RegistryContext.Provider
        value={AtomRegistry.make({
          initialValues: [
            [
              primaryServerKeybindingsAtom,
              mergeWithDefaultKeybindings(compileResolvedKeybindingsConfig(rules)),
              { skipInitialRun: true },
            ],
          ],
        })}
      >
        <div className="relative mt-16 h-64">
          <Toggle />
        </div>
      </RegistryContext.Provider>
    );
    await using view = await render(stage([]));
    const viewer = view.getByRole("button", { name: "Show 3D viewer" });
    const chat = view.getByRole("button", { name: "Show chat" });
    await expect.element(viewer.getByText(mod + ".")).toBeVisible();
    await viewer.hover();
    await expect.element(page.getByText(`Show 3D viewer (${mod}.)`, { exact: true })).toBeVisible();
    await press(".");
    await expect.element(chat.getByText(mod + ".")).toBeVisible();
    await press(".");
    await expect.element(viewer).toBeVisible();

    await view.rerender(stage([{ key: "mod+;", command: "viewer.toggle" }]));
    await expect.element(viewer.getByText(mod + ";")).toBeVisible();
    await press(".");
    expect(useInkViewerStore.getState().open).toBe(false);
    await press(";");
    await expect.element(chat).toBeVisible();
    await chat.hover();
    await expect.element(page.getByText(`Show chat (${mod};)`, { exact: true })).toBeVisible();
    await view.rerender(stage([{ key: "mod+;", command: "viewer.toggle", when: "false" }]));
    expect(chat.element().querySelector("kbd")).toBeNull();
    await expect.element(page.getByText("Show chat", { exact: true })).toBeVisible();
    await press(";");
    expect(useInkViewerStore.getState().open).toBe(true);
  });

  it("labels the toggle in both chat and the 3D viewer", async () => {
    const onToggle = vi.fn();
    await using view = await render(
      <div className="relative h-64">
        <InkChatShadeToggle
          minimized={false}
          bottomOffsetPx={80}
          isWorking={false}
          needsAttention={false}
          hasError={false}
          onToggle={onToggle}
        />
      </div>,
    );

    const openToggle = view.getByRole("button", { name: "Show 3D viewer" });
    await expect.element(openToggle).toBeVisible();
    await expect.element(view.getByText("3D viewer")).toBeVisible();
    await openToggle.click();
    expect(onToggle).toHaveBeenCalledTimes(1);

    await view.rerender(
      <div className="relative h-64">
        <InkChatShadeToggle
          minimized
          bottomOffsetPx={80}
          isWorking
          needsAttention={false}
          hasError={false}
          onToggle={onToggle}
        />
      </div>,
    );

    await expect.element(view.getByRole("button", { name: "Show chat" })).toBeVisible();
    await expect.element(view.getByText("Chat")).toBeVisible();
    await expect.element(view.getByText(/Working/)).toBeVisible();
  });

  it("offers Section cut, leaves drawing safely, and frames the selected part", async () => {
    const onFrameSelection = vi.fn();
    const controls = (selectedPart: string | null) => (
      <InkMarkupControls
        visible
        selectedPart={selectedPart}
        onAskAboutPart={() => undefined}
        onClearSelection={() => undefined}
        onFrameSelection={onFrameSelection}
      />
    );
    await using view = await render(controls(null));
    using _tools = {
      [Symbol.dispose]() {
        useInkSectionCutStore.getState().close();
        useInkMarkupStore.getState().reset();
      },
    };
    expect(view.container.ownerDocument.querySelector("[data-ink-frame-selection]")).toBeNull();
    // Home lives on the view cube now, not beside Section cut.
    expect(view.container.ownerDocument.querySelector("[data-ink-reset-view]")).toBeNull();
    const section = view.getByRole("button", { name: "Section cut" });
    await expect.element(section).toHaveAttribute("aria-keyshortcuts", "Shift+X X");
    await section.hover();
    await expect.element(page.getByText("Section cut (Shift+X)")).toBeVisible();
    await section.click();
    expect(useInkSectionCutStore.getState().active).toBe(true);
    await expect.element(section).toHaveAttribute("aria-pressed", "true");
    await section.click();
    expect(useInkSectionCutStore.getState().active).toBe(false);
    useInkMarkupStore.getState().setActive(true);
    const exit = view.getByRole("button", { name: "Exit drawing" });
    await exit.click();
    await expect.element(exit).not.toBeInTheDocument();
    expect(useInkMarkupStore.getState().active).toBe(false);
    await expect.element(section).toHaveFocus();

    await view.rerender(controls("root/gimbal/yoke/tilt-motor"));
    await view.getByRole("button", { name: "Frame tilt-motor" }).click();
    expect(onFrameSelection).toHaveBeenCalledOnce();
  });

  it("scrubs a routine 1% per arrow and 10% with Shift, then commits like a released drag", async () => {
    const store = useInkViewerStore.getState();
    store.setMotionScene("routine", [0, 4], 1);
    try {
      await using view = await render(<InkMotionSection />);
      const scrubber = view.getByRole("slider", { name: "Motion time" });
      await scrubber.click();
      store.setMotionTime(1);
      await userEvent.keyboard("{ArrowRight}");
      expect(useInkViewerStore.getState().motion.time).toBeCloseTo(1.04);
      await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
      expect(useInkViewerStore.getState().motion.time).toBeCloseTo(0.64);
      await userEvent.keyboard("{End}");
      expect(useInkViewerStore.getState().motion.time).toBe(4);
      expect(useInkViewerStore.getState().motion.scrubbing).toBe(false);
    } finally {
      useInkViewerStore.getState().setMotionScene(null, null, 0);
    }
  });

  it("cancels a drag cut short by the stage closing, and tells the engine only a released one", async () => {
    const store = useInkViewerStore.getState();
    store.setMotionScene("routine", [0, 4], 1);
    const fetchMock = vi.fn((_url: string) => Promise.resolve(new Response("{}")));
    using _server = stubGlobal("fetch", fetchMock);
    const inspected = () =>
      fetchMock.mock.calls.filter(([url]) => url === "/api/ink/inspect").length;
    const press = () =>
      document
        .querySelector("[data-ink-motion-scrubber]")
        ?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const stageWith = (bar: boolean) => (
      <>
        <StageKeys />
        {bar ? <InkMotionSection /> : null}
      </>
    );
    try {
      await using view = await render(stageWith(true));
      press();
      store.setMotionTime(2);
      // A second press whose release never arrived carries on the same drag.
      press();
      expect(useInkViewerStore.getState().motion.scrubbing).toBe(true);

      await view.rerender(stageWith(false));
      expect(useInkViewerStore.getState().motion).toMatchObject({ scrubbing: false, time: 1 });
      expect(inspected()).toBe(0);

      // No release listener from the closed bar ends a later, unrelated scrub.
      store.beginMotionScrub();
      window.dispatchEvent(new PointerEvent("pointerup"));
      expect(useInkViewerStore.getState().motion.scrubbing).toBe(true);
      store.cancelMotionScrub();

      await view.rerender(stageWith(true));
      press();
      store.setMotionTime(3);
      window.dispatchEvent(new PointerEvent("pointerup"));
      expect(useInkViewerStore.getState().motion).toMatchObject({ scrubbing: false, time: 3 });
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/ink/inspect");
    } finally {
      useInkViewerStore.getState().cancelMotionScrub();
      useInkViewerStore.getState().setMotionScene(null, null, 0);
    }
  });

  it("frames on a bare F and goes home on a bare H, never from modifiers, repeats or the scrubber", async () => {
    const frameSelection = vi.fn();
    const resetView = vi.fn();
    const store = useInkViewerStore.getState();
    store.setActions({ ...NOOP_ACTIONS, frameSelection, resetView });
    store.setMotionScene("routine", [0, 4], 0);
    try {
      await using view = await render(
        <>
          <StageKeys />
          <InkMotionSection />
        </>,
      );
      await userEvent.keyboard("f");
      await userEvent.keyboard("h");
      expect(frameSelection).toHaveBeenCalledOnce();
      expect(resetView).toHaveBeenCalledOnce();

      await userEvent.keyboard("{Shift>}F{/Shift}{Shift>}H{/Shift}");
      await userEvent.keyboard("{Control>}f{/Control}{Meta>}f{/Meta}{Alt>}h{/Alt}");
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", repeat: true }));
      expect(frameSelection).toHaveBeenCalledOnce();
      expect(resetView).toHaveBeenCalledOnce();

      // On the focused scrubber, letters do nothing but Space still plays.
      await view.getByRole("slider", { name: "Motion time" }).click();
      await userEvent.keyboard("fh");
      expect(frameSelection).toHaveBeenCalledOnce();
      expect(resetView).toHaveBeenCalledOnce();
      await userEvent.keyboard(" ");
      expect(useInkViewerStore.getState().motion.playing).toBe(true);
      // Playing, the viewport's own frames move the playhead.
      const from = useInkViewerStore.getState().motion.time;
      await vi.waitFor(() => expect(STAGE_REFS.motionFrameRef.current).not.toBeNull());
      await act(() => {
        STAGE_REFS.motionFrameRef.current!(0);
        STAGE_REFS.motionFrameRef.current!(50);
      });
      expect(useInkViewerStore.getState().motion.time).toBeCloseTo(from + 0.05);
    } finally {
      const latest = useInkViewerStore.getState();
      latest.setMotionPlaying(false);
      latest.setMotionScene(null, null, 0);
      latest.setActions(NOOP_ACTIONS);
    }
  });

  it("leaves Space to the app's own buttons around the viewer, so a sidebar row or Send still clicks", async () => {
    const store = useInkViewerStore.getState();
    store.setActions(NOOP_ACTIONS);
    store.setMotionScene("routine", [0, 4], 0);
    const clicks = { sidebar: 0, send: 0, header: 0 };
    try {
      await using view = await render(
        <>
          <StageKeys />
          <InkMotionSection />
          <div data-ink-stage-bounds="">
            <button type="button" onClick={() => (clicks.header += 1)}>
              Viewer tool
            </button>
          </div>
          <header data-chat-header="">
            <button type="button" onClick={() => (clicks.header += 1)}>
              Thread actions
            </button>
          </header>
          <div data-sidebar="sidebar">
            <button type="button" onClick={() => (clicks.sidebar += 1)}>
              Bot row
            </button>
          </div>
          <div data-chat-composer-footer="true">
            <button type="button" onClick={() => (clicks.send += 1)}>
              Send
            </button>
          </div>
        </>,
      );
      await view.getByRole("button", { name: "Bot row" }).click();
      await userEvent.keyboard(" ");
      await view.getByRole("button", { name: "Send" }).click();
      await userEvent.keyboard(" ");
      await view.getByRole("button", { name: "Thread actions" }).click();
      await userEvent.keyboard(" ");
      expect(clicks).toEqual({ sidebar: 2, send: 2, header: 2 });
      expect(useInkViewerStore.getState().motion.playing).toBe(false);

      // The viewer's own controls keep Space for playback.
      await view.getByRole("button", { name: "Viewer tool" }).click();
      await userEvent.keyboard(" ");
      expect(clicks.header).toBe(3);
      expect(useInkViewerStore.getState().motion.playing).toBe(true);
      await userEvent.keyboard(" ");
      await view.getByRole("slider", { name: "Motion time" }).click();
      await userEvent.keyboard(" ");
      expect(useInkViewerStore.getState().motion.playing).toBe(true);
    } finally {
      const latest = useInkViewerStore.getState();
      latest.setMotionPlaying(false);
      latest.setMotionScene(null, null, 0);
      latest.setActions(NOOP_ACTIONS);
    }
  });
});
