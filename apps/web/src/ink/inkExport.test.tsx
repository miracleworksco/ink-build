import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useInkViewerStore } from "./viewer/viewerStore";
import { downloadUrl } from "./inkBuyHelpers";
import { InkExportList } from "./InkExportMenu";
import {
  decodeExportOptions,
  decodeExportResult,
  exportCopyPath,
  orderExportOptions,
  primaryExportFile,
  type InkExportOption,
  type InkExportOptions,
} from "./inkExport.logic";
import { useInkExportStore, type InkExportRun } from "./useInkExport";

vi.mock("gt-react", async (importOriginal) =>
  (await import("./testHelpers")).createGtReactMock(importOriginal),
);

// The browser saves the file; here it is enough to know which one was asked for.
vi.mock("./inkBuyHelpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./inkBuyHelpers")>()),
  downloadUrl: vi.fn(),
}));

function option(
  overrides: Partial<InkExportOption> & Pick<InkExportOption, "id">,
): InkExportOption {
  return {
    label: overrides.id,
    format: `.${overrides.id}`,
    detail: "",
    available: true,
    recommended: false,
    printerName: null,
    unavailableHint: null,
    ...overrides,
  };
}

/** The shape `/api/ink/export/options` answers with a Bambu Lab X2D on My Bench. */
const X2D_OPTIONS = {
  modelName: "Gimbal",
  hasModel: true,
  printer: {
    id: "x2d",
    name: "Bambu Lab X2D",
    machine: "bambu",
    model: "X2D",
    summary: null,
  },
  options: [
    {
      id: "3mf",
      label: "3D Mesh",
      format: ".3mf",
      detail: "Multi-part 3D print mesh",
      available: true,
      recommended: false,
      printerName: "Bambu Lab X2D",
      unavailableHint: null,
    },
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
    {
      id: "stl",
      label: "3D Mesh",
      format: ".stl",
      detail: "Universal print mesh",
      available: true,
      recommended: false,
      printerName: null,
      unavailableHint: null,
    },
    {
      id: "step",
      label: "Certified STEP",
      format: ".step",
      detail: "Analytic CAD exchange",
      available: false,
      recommended: false,
      printerName: null,
      unavailableHint: "Needs the Ink STEP plugin",
    },
    {
      id: "drawing",
      label: "Annotated drawing",
      format: ".pdf / .svg / .dxf",
      detail: "DXF for reference only",
      available: true,
      recommended: false,
      printerName: null,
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
    {
      id: "a2",
      kind: "assembly-manual",
      label: "3D assembly manual",
      filename: "gimbal-manual.html",
      url: "/api/ink/export/artifact?id=a2",
    },
  ],
};

const STL_RUN = {
  ok: true,
  kind: "stl",
  relativeDir: "models/exports",
  dir: "/work/models/exports",
  summary: "STL mesh · 1.2 MB",
  files: [
    {
      name: "gimbal.stl",
      relativePath: "exports/gimbal.stl",
      absPath: "/work/models/exports/gimbal.stl",
      sizeBytes: 1_258_291,
      contentType: "model/stl",
      downloadUrl: "/api/ink/export/file?id=f1",
      openInline: false,
    },
  ],
  primaryDownloadUrl: "/api/ink/export/file?id=f1",
};

const ICE_REFUSAL =
  "root/parts/ice-details: a cell index must be clamped to whole-number bounds. Place the copies with pattern-linear, or export mesh via `ink mesh`.";

describe("decodeExportOptions", () => {
  it("keeps the bench printer and every known format and sheet", () => {
    const decoded = decodeExportOptions(X2D_OPTIONS);
    expect(decoded?.printer).toMatchObject({ name: "Bambu Lab X2D", model: "X2D" });
    expect(decoded?.options.map((entry) => entry.id)).toEqual([
      "3mf",
      "gcode-3mf",
      "stl",
      "step",
      "drawing",
    ]);
    expect(decoded?.artifacts.map((entry) => entry.kind)).toEqual([
      "wiring-sheet",
      "assembly-manual",
    ]);
  });

  it("drops unknown formats and sheets that would link off-site", () => {
    const decoded = decodeExportOptions({
      ...X2D_OPTIONS,
      options: [...X2D_OPTIONS.options, { id: "obj", label: "OBJ" }],
      artifacts: [
        ...X2D_OPTIONS.artifacts,
        { id: "x", kind: "wiring-sheet", label: "Evil", url: "https://evil.example/x" },
        { id: "y", kind: "wiring-sheet", label: "Evil", url: "//evil.example/y" },
      ],
    });
    expect(decoded?.options).toHaveLength(5);
    expect(decoded?.artifacts.map((entry) => entry.id)).toEqual(["a1", "a2"]);
  });

  it("treats a body without an options list as no answer", () => {
    expect(decodeExportOptions({ error: "boom" })).toBeNull();
    expect(decodeExportOptions(null)).toBeNull();
  });
});

describe("orderExportOptions", () => {
  it("puts the bench printer's format first and blocked formats last, otherwise keeping order", () => {
    const ordered = orderExportOptions([
      option({ id: "3mf" }),
      option({ id: "step", available: false }),
      option({ id: "stl" }),
      option({ id: "gcode-3mf", recommended: true }),
      option({ id: "drawing" }),
    ]);
    expect(ordered.map((entry) => entry.id)).toEqual([
      "gcode-3mf",
      "3mf",
      "stl",
      "drawing",
      "step",
    ]);
  });

  it("leaves the server's order alone when nothing is configured on the bench", () => {
    const plain = [option({ id: "3mf" }), option({ id: "stl" }), option({ id: "step" })];
    expect(orderExportOptions(plain).map((entry) => entry.id)).toEqual(["3mf", "stl", "step"]);
  });
});

describe("decodeExportResult", () => {
  it("names the primary file and the path Copy path hands over", () => {
    const result = decodeExportResult(STL_RUN);
    expect(result).not.toBeNull();
    expect(primaryExportFile(result!)?.name).toBe("gimbal.stl");
    expect(exportCopyPath(result!)).toBe("/work/models/exports/gimbal.stl");
  });

  it("falls back to the folder when the file has no absolute path", () => {
    const result = decodeExportResult({
      ...STL_RUN,
      files: [{ ...STL_RUN.files[0], absPath: "" }],
    });
    expect(exportCopyPath(result!)).toBe("/work/models/exports");
  });

  it("never shows a partial bend table when a row is malformed", () => {
    const valid = { start_mm: [0, 2], end_mm: [0, 10], angle_deg: 90, inside_radius_mm: 2 };
    for (const bad of [
      { angle_deg: 0 },
      { end_mm: [0] },
      { inside_radius_mm: -1 },
      { start_mm: ["0", 2] },
    ]) {
      const result = decodeExportResult({
        ...STL_RUN,
        kind: "drawing",
        drawing: { sheet: "A3", bends: [valid, { ...valid, ...bad }] },
      });
      expect(result?.drawing).toMatchObject({ sheet: "A3", bends: [] });
    }
  });

  it("rejects an error body or a run that wrote nothing", () => {
    expect(decodeExportResult({ error: "Export timed out" })).toBeNull();
    expect(decodeExportResult({ ...STL_RUN, files: [] })).toBeNull();
  });
});

describe("InkExportList", () => {
  const options = decodeExportOptions(X2D_OPTIONS) as InkExportOptions;
  const render = (runs: Partial<Record<string, InkExportRun>> = {}, value = options) =>
    renderToStaticMarkup(
      <InkExportList
        state={{ status: "ready", value }}
        runs={runs}
        onRun={() => undefined}
        onFix={() => undefined}
        onReload={() => undefined}
      />,
    );

  it("leads with the My Bench printer's print file, named for the printer", () => {
    const html = render();
    const first = html.indexOf("data-export-kind=");
    expect(html.slice(first, first + 40)).toContain('"gcode-3mf"');
    expect(html).toContain("3D Print (X2D)");
    expect(html).toContain("Bambu Lab X2D");
    expect(html.match(/data-recommended/g)).toHaveLength(1);
    expect(html).toContain("Certified STEP");
    expect(html).toContain("Annotated drawing");
  });

  it("keeps a format it cannot export muted rather than clickable", () => {
    const html = render();
    const tag = (kind: string) =>
      new RegExp(`<button[^>]*data-export-kind="${kind}"[^>]*>`).exec(html)?.[0];
    expect(tag("step")).toContain('aria-disabled="true"');
    expect(tag("stl")).not.toContain("aria-disabled");
  });

  it("shows a quiet spinner on the running format, then where the file went", () => {
    const running = render({ stl: { status: "running" } });
    expect(running).toContain('role="status"');
    expect(running).toContain(">.stl<");
    expect(running).not.toContain("Saved");

    const result = decodeExportResult(STL_RUN)!;
    const done = render({ stl: { status: "done", result } });
    expect(done).toContain(">.stl<");
    expect(done).toContain("Saved");
    expect(done).toContain("Copy path");
    expect(done).toContain('href="/api/ink/export/file?id=f1"');
    expect(done).toContain('download="gimbal.stl"');
  });

  it("shows mesh warnings with the saved file and keeps the download", () => {
    const warnings = ["kit/rib has no triangles", "plate has a fold"];
    const result = decodeExportResult({ ...STL_RUN, warnings })!;
    const done = render({ stl: { status: "done", result } });
    for (const warning of warnings) expect(done).toContain(warning);
    expect(done).toContain('download="gimbal.stl"');
    expect(done).not.toContain("text-success");
  });

  it("keeps missing parts and their remedy ahead of long mesh diagnostics", () => {
    const long = "rack/".repeat(50) + "left-rib";
    const result = decodeExportResult({
      ...STL_RUN,
      missingParts: [long, "other-rib"],
      warnings: ["technical detail"],
    })!;
    const html = render({ stl: { status: "done", result } });
    expect(html).toContain("left-rib (+1). Check the shape and thickness before printing.");
    expect(html).toContain(long);
    expect(html).toContain("other-rib");
    expect(html.indexOf("before printing.")).toBeLessThan(html.indexOf("overflow-y-auto"));
  });

  it("says which parts a coarse mesh hurt, and keeps the mesher's own words closed", () => {
    const note = "'arm/case': its mesh at res 0.5: 12 cells hold a gap thinner than res";
    const render1 = (coarseParts: string[]) =>
      render({
        stl: {
          status: "done",
          result: decodeExportResult({ ...STL_RUN, coarseParts, meshNotes: [note] })!,
        },
      });
    const lost = render1(["arm/case", "arm/lid"]);
    expect(lost).toContain("lost on case (+1). Check thin walls");
    expect(lost.indexOf("<details")).toBeLessThan(lost.indexOf("12 cells"));
    // Cells the bounds could not settle are on nearly every curved part: no warning.
    expect(render1([])).toContain("text-success");
  });

  it("says a failed export failed in plain words with a way to retry, never the CLI output", () => {
    const html = render({
      step: { status: "failed", error: "error: step exporter panicked at src/step.rs:42" },
    });
    expect(html).toContain("Export failed");
    expect(html).toContain("Retry");
    expect(html).not.toContain("panicked");
  });

  it("shows a plain failure reason under its row and keeps Retry for it", () => {
    const html = render({ stl: { status: "failed", error: "Export timed out" } });
    expect(html).toContain("Export timed out");
    expect(html).toContain("line-clamp-2");
    expect(html).toContain("Retry");
    expect(html).not.toContain("Ask bot to fix");
  });

  it("offers Ask bot to fix with the CLI's reason for a refused geometry, not a Retry loop", () => {
    const html = render({
      drawing: { status: "failed", error: ICE_REFUSAL, refused: true },
    });
    expect(html).toContain("a cell index must be clamped to whole-number bounds");
    expect(html).toContain("Ask bot to fix");
    expect(html).not.toContain("Retry");
  });

  it("opens project sheets in a new tab, and has no sheets section without sheets", () => {
    const html = render();
    expect(html).toContain("Project sheets");
    expect(html).toContain(
      '<a href="/api/ink/export/artifact?id=a1" target="_blank" rel="noopener noreferrer" data-artifact-kind="wiring-sheet"',
    );
    expect(html).toContain("3D assembly manual");
    expect(render({}, { ...options, artifacts: [] })).not.toContain("Project sheets");
  });
});

describe("useInkExportStore", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const answer = (status: number, body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    useInkExportStore.setState({ revision: 7, runs: {}, options: { status: "idle" } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    vi.mocked(downloadUrl).mockReset();
  });

  it("exports, records the result and downloads the primary file", async () => {
    fetchMock.mockImplementation(() => answer(200, STL_RUN));
    const pending = useInkExportStore.getState().run("stl");
    expect(useInkExportStore.getState().runs.stl).toEqual({ status: "running" });
    await pending;
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/ink/export/run",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ kind: "stl", expectedRevision: 7 }),
      }),
    );
    expect(useInkExportStore.getState().runs.stl?.status).toBe("done");
    expect(downloadUrl).toHaveBeenCalledWith("/api/ink/export/file?id=f1", "gimbal.stl");
  });

  it("downloads the chosen PNG even though the drawing lists its PDF first", async () => {
    fetchMock.mockImplementation(() =>
      answer(200, {
        ok: true,
        kind: "drawing",
        drawing: { projection: "first" },
        files: ["pdf", "png"].map((ext) => ({
          name: "plate." + ext,
          downloadUrl: "/api/ink/export/file?id=" + ext,
        })),
        primaryDownloadUrl: "/api/ink/export/file?id=pdf",
      }),
    );
    await useInkExportStore.getState().run("drawing", { projection: "first", format: "png" });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      kind: "drawing",
      projection: "first",
    });
    expect(downloadUrl).toHaveBeenCalledExactlyOnceWith("/api/ink/export/file?id=png", "plate.png");
  });

  it("pins export to the viewed target and engine even if the revision number is reused", async () => {
    const viewer = useInkViewerStore.getState();
    const scene = {
      fileAbs: "/work/one.ink",
      bundleRevision: 7,
      sourceFingerprint: "abc",
      instanceId: "session",
      target: "panel",
    };
    viewer.setEngineState(scene);
    try {
      fetchMock.mockImplementation(() => answer(409, { error: "Model changed" }));
      await useInkExportStore.getState().run("drawing");
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
        expectedFileAbs: scene.fileAbs,
        expectedRevision: 7,
        expectedTarget: "panel",
        expectedInstanceId: "session",
        expectedSourceFingerprint: "abc",
      });
    } finally {
      viewer.setEngineState(null);
    }
  });

  it("keeps Retry when undo restores the requested mesh under a new revision", async () => {
    const viewer = useInkViewerStore.getState();
    const model = { fileAbs: "/work/plate.ink", sourceFingerprint: "shown", bundleRevision: 7 };
    viewer.setEngineState(model);
    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    try {
      const run = useInkExportStore.getState().run("stl");
      viewer.setEngineState({ ...model, sourceFingerprint: "edited", bundleRevision: 8 });
      viewer.setEngineState({ ...model, bundleRevision: 9 });
      pending.resolve(Response.json({ error: "Model changed" }, { status: 409 }));
      await run;
      expect(useInkExportStore.getState().runs.stl).toMatchObject({
        status: "failed",
        error: "Model changed",
      });
      expect(downloadUrl).not.toHaveBeenCalled();
    } finally {
      viewer.setEngineState(null);
    }
  });

  it("keeps the server's short reason for a failure and downloads nothing", async () => {
    fetchMock.mockImplementation(() => answer(502, { error: "Export timed out" }));
    await useInkExportStore.getState().run("step");
    expect(useInkExportStore.getState().runs.step).toEqual({
      status: "failed",
      error: "Export timed out",
    });
    expect(downloadUrl).not.toHaveBeenCalled();
  });

  it("remembers a refused geometry so the client offers a fix instead of a retry", async () => {
    fetchMock.mockImplementation(() => answer(502, { error: ICE_REFUSAL, refused: true }));
    const outcome = await useInkExportStore.getState().run("step");
    expect(outcome).toMatchObject({ status: "failed", error: ICE_REFUSAL, refused: true });
    expect(useInkExportStore.getState().runs.step).toEqual({
      status: "failed",
      error: ICE_REFUSAL,
      refused: true,
    });
  });

  it("forgets finished exports and reloads the options when the model changes", async () => {
    fetchMock.mockImplementation(() => answer(200, X2D_OPTIONS));
    const result = decodeExportResult(STL_RUN)!;
    useInkExportStore.setState({ runs: { stl: { status: "done", result } } });
    useInkExportStore.getState().setRevision(8);
    expect(useInkExportStore.getState().runs).toEqual({});
    await vi.waitFor(() => expect(useInkExportStore.getState().options.status).toBe("ready"));
    expect(fetchMock).toHaveBeenCalledWith("/api/ink/export/options", expect.anything());
  });

  it.each(["building", "failed"] as const)(
    "retires exports when the same revision is %s",
    async (state) => {
      const viewer = useInkViewerStore.getState();
      const model = { fileAbs: "/work/gimbal.ink", bundleRevision: 9 };
      viewer.setEngineState({ ...model, build: { state: "ok" } });
      const pending = Promise.withResolvers<Response>();
      fetchMock.mockReturnValueOnce(pending.promise);
      try {
        const run = useInkExportStore.getState().run("stl");
        viewer.setEngineState({ ...model, build: { state } });
        pending.resolve(Response.json(STL_RUN));
        await run;
        expect(downloadUrl).not.toHaveBeenCalled();
        expect(useInkExportStore.getState().runs).toEqual({});
        expect(await useInkExportStore.getState().run("stl")).toEqual({ status: "skipped" });
        expect(fetchMock).toHaveBeenCalledOnce();
      } finally {
        viewer.setEngineState(null);
      }
    },
  );

  it("stops downloads and new requests as soon as the user picks another model", async () => {
    const store = useInkExportStore.getState;
    const viewer = useInkViewerStore.getState();
    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const run = store().run("stl");
    const ticket = viewer.beginModelOpen("/work/other.ink");
    try {
      pending.resolve(Response.json(STL_RUN));
      await run;
      expect(downloadUrl).not.toHaveBeenCalled();
      expect(store().runs).toEqual({});
      await store().loadOptions();
      expect(await store().run("step")).toEqual({ status: "skipped" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      viewer.failModelOpen(ticket);
    }
  });

  it("keeps the new model's export when its debounced revision catches up", async () => {
    const viewer = useInkViewerStore.getState();
    const pending = Promise.withResolvers<Response>();
    fetchMock
      .mockReturnValueOnce(pending.promise)
      .mockImplementation(() => answer(200, X2D_OPTIONS));
    viewer.setEngineState({ fileAbs: "/work/gimbal.ink", bundleRevision: 9 });
    try {
      const run = useInkExportStore.getState().run("stl");
      useInkExportStore.getState().setRevision(9);
      pending.resolve(Response.json(STL_RUN));
      await run;
      expect(downloadUrl).toHaveBeenCalledOnce();
      expect(useInkExportStore.getState().runs.stl?.status).toBe("done");
    } finally {
      viewer.setEngineState(null);
    }
  });

  it("rejects an old A run that finishes after an A → B → A switch", async () => {
    let finishFirst: ((res: Response) => void) | null = null;
    fetchMock.mockImplementation((url) =>
      url === "/api/ink/export/options"
        ? answer(200, X2D_OPTIONS)
        : new Promise<Response>((resolve) => {
            finishFirst = resolve;
          }),
    );
    const first = useInkExportStore.getState().run("stl");
    useInkExportStore.getState().setRevision(8);
    useInkExportStore.getState().setRevision(7);
    (finishFirst as ((res: Response) => void) | null)?.(
      new Response(JSON.stringify(STL_RUN), { status: 200 }),
    );
    await first;
    expect(useInkExportStore.getState().runs.stl).toBeUndefined();
    expect(downloadUrl).not.toHaveBeenCalled();
  });
});
