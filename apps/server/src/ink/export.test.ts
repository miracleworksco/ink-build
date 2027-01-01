// oxlint-disable effecttsgo/node-builtin-import -- Uses temp files to test ink export bridge.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import {
  detectBenchPrinter,
  makeExportBridge,
  parseExportKind,
  type InkExportOptionsResponse,
  type InkExportRunResponse,
} from "./export.ts";
import { scanProjectArtifacts, type OpenedServeFile } from "./exportFiles.ts";
import { serveStoredFile } from "./http/overlaysAndExport.ts";
import type { ProcurementContext, RunCli } from "./procurement.ts";
import { cliRun, createTempDirTracker, exportManifest } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-export-");
afterEach(cleanup);

function testBridge({ runCli }: { runCli: RunCli }) {
  return makeExportBridge({
    runCli: async (cli, args, options) =>
      args[0] === "capabilities"
        ? cliRun(JSON.stringify(exportManifest()))
        : runCli(cli, args, options),
  });
}

/** What `ink drawing --out DIR/STEM.pdf` writes: the sheet and its companions. */
function writeDrawing(
  args: readonly string[],
  text = "sheet",
  kinds = ["pdf", "svg", "dxf", ...(args.includes("--dpi") ? ["png"] : [])],
) {
  const pdf = args[args.indexOf("--out") + 1]!;
  expect(NodePath.extname(pdf)).toBe(".pdf");
  for (const kind of kinds) NodeFS.writeFileSync(pdf.replace(/pdf$/, kind), text);
}

describe("ink export bridge", () => {
  it("parses valid export kinds and rejects unknown values", () => {
    expect(parseExportKind({ kind: "step" })).toBe("step");
    expect(parseExportKind({ kind: "gcode-3mf" })).toBe("gcode-3mf");
    expect(parseExportKind({ kind: "3mf" })).toBe("3mf");
    expect(parseExportKind({ kind: "bogus" })).toBeNull();
    expect(parseExportKind(null)).toBeNull();
  });

  it("detects a configured Bambu Lab X2D printer from My Bench and highlights print export", async () => {
    const dir = makeTempDir("ink-export-bench-");
    const benchPath = NodePath.join(dir, "bench.json");
    NodeFS.writeFileSync(
      benchPath,
      JSON.stringify({
        schema_version: "1.0.0",
        items: [
          {
            id: "bambu-x2d",
            name: "Bambu Lab X2D",
            category: "printer",
            summary: "Dual-nozzle CoreXY",
          },
        ],
      }),
      "utf8",
    );
    const modelFile = NodePath.join(dir, "bench-fan-station.ink");
    NodeFS.writeFileSync(modelFile, "(body root (box 10 10 10))\n", "utf8");
    NodeFS.writeFileSync(
      NodePath.join(dir, "bench-fan-station-assembly.html"),
      "<!doctype html><title>bench-fan-station — wiring sheet</title>",
      "utf8",
    );
    NodeFS.writeFileSync(
      NodePath.join(dir, "bench-fan-station-manual.html"),
      "<!doctype html><title>Assembly Manual</title>",
      "utf8",
    );

    const printer = detectBenchPrinter(benchPath);
    expect(printer).toMatchObject({
      name: "Bambu Lab X2D",
      machine: "x2d",
      model: "X2D",
    });

    const artifacts = scanProjectArtifacts(modelFile, "bench-fan-station");
    expect(artifacts.map((a) => a.artifact.kind).toSorted()).toEqual([
      "assembly-manual",
      "wiring-sheet",
    ]);

    const manifest = exportManifest();
    manifest.operations = manifest.operations.filter((op) => op.id !== "drawing");
    const bridge = makeExportBridge({ runCli: async () => cliRun(JSON.stringify(manifest)) });
    const ctx: ProcurementContext = {
      inkCli: "/fake/ink",
      project: dir,
      fileAbs: modelFile,
      modelName: "bench-fan-station",
      bundleRevision: 1,
      benchPath,
    };

    const res = await bridge.options(ctx);
    expect(res.status).toBe(200);
    const body = res.body as InkExportOptionsResponse;
    expect(body.printer?.model).toBe("X2D");
    const gcode = body.options.find((o) => o.id === "gcode-3mf");
    expect(gcode).toMatchObject({
      available: true,
      recommended: true,
      label: "3D Print",
      detail: "Bambu Lab X2D",
      printerName: "Bambu Lab X2D",
    });
    expect(body.options.find((o) => o.id === "step")?.available).toBe(true);
    expect(body.options.find((o) => o.id === "drawing")?.available).toBe(false);
    expect(body.artifacts).toHaveLength(2);

    const resolvedWiring = bridge.resolveArtifact(ctx, body.artifacts[0]!.id);
    expect(resolvedWiring?.contentType).toBe("text/html; charset=utf-8");
  });

  it("runs mesh export into exports/ and registers a downloadable file token", async () => {
    const dir = makeTempDir("ink-export-run-");
    const modelFile = NodePath.join(dir, "bracket.ink");
    NodeFS.writeFileSync(modelFile, "(body root (box 10 10 10))\n", "utf8");

    const omitted = "kit/absent: empty target; the file has no triangles of it";
    const warning = "kit/rib: no surface at this resolution";
    const fakeRunCli: RunCli = async (_cli, args) => {
      const outIdx = args.indexOf("--out");
      if (outIdx >= 0 && args[outIdx + 1]) {
        NodeFS.writeFileSync(args[outIdx + 1]!, "PK\x03\x04fake-3mf", "utf8");
      }
      return {
        code: 0,
        stdout: JSON.stringify(
          {
            ok: true,
            objects: [
              { target: "kit/base", triangles: 194 },
              { target: "kit/rib", triangles: 0 },
            ],
            warnings: [warning, omitted],
          },
          null,
          2,
        ),
        stderr: "",
        timedOut: false,
      };
    };

    const bridge = testBridge({ runCli: fakeRunCli });
    const ctx: ProcurementContext = {
      inkCli: "/fake/ink",
      project: dir,
      fileAbs: modelFile,
      modelName: "bracket",
      bundleRevision: 1,
      benchPath: NodePath.join(dir, "missing-bench.json"),
    };

    const res = await bridge.run(ctx, "3mf");
    expect(res.status).toBe(200);
    const body = res.body as InkExportRunResponse;
    expect(body.ok).toBe(true);
    expect(body.warnings).toEqual([warning, omitted]);
    expect(body.missingParts).toEqual(["kit/rib", "kit/absent"]);
    expect(body.files).toHaveLength(1);
    expect(body.files[0]?.name).toBe("bracket.3mf");

    const token = new URL(`http://localhost${body.files[0]!.downloadUrl}`).searchParams.get("id")!;
    const stored = bridge.resolveExportedFile(token);
    expect(stored?.filename).toBe("bracket.3mf");
    expect(stored?.contentType).toBe("model/3mf");
  });

  /** A fake Ink whose meshes finish when told to. */
  function heldMeshCli() {
    const meshes: Array<{ readonly model: string; readonly finish: (bytes: string) => void }> = [];
    const probes: string[] = [];
    let onMesh: (() => void) | null = null;
    const run: RunCli = (_cli, args) => {
      if (args[0] === "capabilities") {
        probes.push(args.join(" "));
        return Promise.resolve(cliRun(JSON.stringify(exportManifest())));
      }
      return new Promise((resolve) => {
        meshes.push({
          model: NodePath.basename(args[1]!),
          finish: (bytes) => {
            NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, bytes);
            resolve(cliRun('{"ok":true}'));
          },
        });
        onMesh?.();
      });
    };
    const nextMesh = () =>
      new Promise<void>((resolve) => {
        onMesh = resolve;
      });
    return { run, meshes, probes, nextMesh };
  }

  const modelCtx = (fileAbs: string, overrides: Partial<ProcurementContext> = {}) =>
    ({
      inkCli: "/fake/ink",
      project: NodePath.dirname(fileAbs),
      fileAbs,
      modelName: "bracket",
      bundleRevision: 1,
      benchPath: NodePath.join(NodePath.dirname(fileAbs), "missing-bench.json"),
      ...overrides,
    }) satisfies ProcurementContext;

  const downloadText = async (
    bridge: ReturnType<typeof makeExportBridge>,
    answer: { readonly body: unknown },
  ) => {
    const url = (answer.body as InkExportRunResponse).files[0]!.downloadUrl;
    const stored = bridge.resolveExportedFile(new URL(`http://x${url}`).searchParams.get("id")!);
    const opened = stored ? await bridge.openStoredFile(stored) : null;
    if (!opened) return null;
    const text = await new Response(opened.read()).text();
    await opened.close();
    return text;
  };

  it("rechecks an in-place downgrade and refuses a directory-only drawing before writing", async () => {
    const dir = makeTempDir();
    const inkCli = NodePath.join(dir, "ink");
    const ctx = modelCtx(NodePath.join(dir, "plate.ink"), { inkCli });
    const calls: string[] = [];
    NodeFS.writeFileSync(inkCli, "current");
    const bridge = makeExportBridge({
      runCli: async (_, args) => {
        calls.push(args.join(" "));
        if (args[0] === "capabilities") {
          return NodeFS.readFileSync(inkCli, "utf8") === "current"
            ? cliRun(JSON.stringify(exportManifest()))
            : cliRun("", 1, "unknown command 'capabilities'");
        }
        if (args[0] === "--help")
          return cliRun("commands:\n  drawing  Draw a sheet\n  mesh  Write STL or 3MF");
        return cliRun("--target NAME --out DIR  where MODEL.svg and MODEL.dxf go --json");
      },
    });
    const options = async () =>
      ((await bridge.options(ctx)).body as InkExportOptionsResponse).options;
    expect((await options()).find((o) => o.id === "drawing")?.drawingDpi).toBe(300);
    expect(calls).toEqual(["capabilities --json"]);
    NodeFS.writeFileSync(inkCli, "0.3.0");
    const answer = await bridge.run(ctx, "drawing");
    expect(answer.status).toBe(422);
    expect(calls).toEqual([
      "capabilities --json",
      "capabilities --json",
      "--help",
      "drawing --help",
    ]);
    const rows = await options();
    expect(rows.find((o) => o.id === "drawing")).toMatchObject({
      available: false,
      unavailableHint: expect.stringContaining("PDF"),
    });
    expect(rows.find((o) => o.id === "stl")?.available).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(dir, "exports"))).toBe(false);
  });

  it("checks named PDFs and standalone slicer presets on early schema 1", async () => {
    const dir = makeTempDir();
    const benchPath = NodePath.join(dir, "shop.md");
    NodeFS.writeFileSync(benchPath, "- Prusa MK4S");
    const ctx = modelCtx(NodePath.join(dir, "plate.ink"), { benchPath });
    const manifest = exportManifest();
    manifest.commands = ["drawing", "slicer"];
    const drawing = manifest.operations.find((op) => op.id === "drawing")!;
    manifest.operations = [{ ...drawing, output_formats: undefined }];
    const bridge = makeExportBridge({
      runCli: async (_, args) => {
        if (args[0] === "capabilities") return cliRun(JSON.stringify(manifest));
        if (args[0] === "drawing") return cliRun("--out NAME.pdf --target NAME --json");
        if (args[1] === "--help")
          return cliRun(
            "--machine <preset> bambu | mk4s (default: bambu)\n--target NAME --verify --json --gcode FILE",
          );
        expect(args.slice(0, 2)).toEqual(["slicer", ctx.fileAbs]);
        NodeFS.writeFileSync(args[args.indexOf("--gcode") + 1]!, "G28");
        return cliRun("{}");
      },
    });
    const rows = ((await bridge.options(ctx)).body as InkExportOptionsResponse).options;
    expect(rows.find((o) => o.id === "drawing")).toMatchObject({
      available: true,
      format: ".pdf / .svg / .dxf",
    });
    expect((await bridge.run(ctx, "drawing", undefined, undefined, "first")).status).toBe(422);
    expect((await bridge.run(ctx, "gcode-3mf")).status).toBe(200);
  });

  it("honors the installed machine list and STEP flags even when all command names exist", async () => {
    const dir = makeTempDir();
    const benchPath = NodePath.join(dir, "shop.md");
    NodeFS.writeFileSync(benchPath, "- Prusa MINI");
    const ctx = modelCtx(NodePath.join(dir, "plate.ink"), { benchPath });
    const manifest = exportManifest();
    manifest.operations.find((op) => op.id === "step.export")!.flags = ["target"];
    manifest.operations.find((op) => op.id === "print.slice")!.output_formats = { gcode: ["mk4s"] };
    const commands: string[] = [];
    const bridge = makeExportBridge({
      runCli: async (_, args) => {
        commands.push(args.join(" "));
        return cliRun(JSON.stringify(manifest));
      },
    });
    const rows = ((await bridge.options(ctx)).body as InkExportOptionsResponse).options;
    for (const kind of ["step", "gcode-3mf"] as const) {
      const row = rows.find((o) => o.id === kind)!;
      expect(row.available).toBe(false);
      expect((await bridge.run(ctx, kind)).body).toEqual({ error: row.unavailableHint });
    }
    expect(new Set(commands)).toEqual(new Set(["capabilities --json"]));
  });

  it("joins an identical export anywhere in the queue and runs newer revisions after it", async () => {
    const dir = makeTempDir("ink-export-coalesce-");
    const modelFile = NodePath.join(dir, "bracket.ink");
    NodeFS.writeFileSync(modelFile, "(body root (box 10 10 10))\n", "utf8");
    const cli = heldMeshCli();
    const bridge = makeExportBridge({ runCli: cli.run });
    const inkCli = NodePath.join(dir, "ink");
    NodeFS.writeFileSync(inkCli, "test");
    const ctx = modelCtx(modelFile, { inkCli });

    await Promise.all([bridge.options(ctx), bridge.options(ctx)]);
    expect(cli.probes).toEqual(["capabilities --json"]);

    const firstStarted = cli.nextMesh();
    const revisionOne = [bridge.run(ctx, "3mf"), bridge.run(ctx, "3mf")];
    await firstStarted;
    const revisionTwo = bridge.run({ ...ctx, bundleRevision: 2 }, "3mf");
    // Revision 1 again, behind revision 2 in the queue: still the same run.
    revisionOne.push(bridge.run(ctx, "3mf"));
    expect(cli.meshes).toHaveLength(1);

    const secondStarted = cli.nextMesh();
    cli.meshes[0]!.finish("rev-1");
    const answers = await Promise.all(revisionOne);
    expect(new Set(answers.map((answer) => answer.body)).size).toBe(1);
    expect(await downloadText(bridge, answers[0]!)).toBe("rev-1");
    await secondStarted;
    cli.meshes[1]!.finish("rev-2");
    expect(await downloadText(bridge, await revisionTwo)).toBe("rev-2");
    expect(cli.meshes).toHaveLength(2);
  });

  it("prints plain G-code on the Prusa MINI the Shop Profile names", async () => {
    const dir = makeTempDir();
    const benchPath = NodePath.join(dir, "bench.json");
    const detect = (name: string) => {
      NodeFS.writeFileSync(
        benchPath,
        JSON.stringify({
          schema_version: "1.0.0",
          items: [{ id: "home", name, category: "printer", summary: "At home" }],
        }),
      );
      const found = detectBenchPrinter(benchPath);
      return [found?.machine, found?.model];
    };
    expect(detect("Bambu Lab A1 Mini")).toEqual(["a1mini", "A1 Mini"]);
    expect(detect("Bambu Lab P1S")).toEqual(["p1s", "P1S"]);
    // No machine of its own in Ink Slicer: never sliced as a printer with another bed.
    expect(detect("Bambu Lab H2D")).toEqual(["generic", "H2D"]);
    expect(detect("Prusa XL")).toEqual(["generic", "XL"]);
    expect(detect("Prusa MK4")).toEqual(["generic", "MK4"]);
    expect(detect("Prusa MK4S")).toEqual(["mk4s", "MK4S"]);
    expect(detect("Prusa CORE One")).toEqual(["coreone", "CORE One"]);
    expect(detect("Original Prusa MINI+")).toEqual(["mini", "Prusa MINI"]);

    const calls: string[][] = [];
    const bridge = testBridge({
      runCli: async (_, args) => {
        calls.push([...args]);
        const file = args[args.indexOf("--gcode") + 1];
        if (args.includes("--gcode") && file) NodeFS.writeFileSync(file, "G28");
        return cliRun("{}");
      },
    });
    const ctx = modelCtx(NodePath.join(dir, "bracket.ink"), { benchPath });
    const options = (await bridge.options(ctx)).body as InkExportOptionsResponse;
    expect(options.options.find((o) => o.id === "gcode-3mf")?.format).toBe(".gcode");
    // With no printer there is no machine to write G-code for, so the row says what to add.
    const unset = modelCtx(NodePath.join(dir, "bracket.ink"));
    const rows = ((await bridge.options(unset)).body as InkExportOptionsResponse).options;
    expect(rows.find((o) => o.id === "gcode-3mf")).toMatchObject({
      available: false,
      unavailableHint: "Add your printer in Settings, Shop",
    });
    expect((await bridge.run(unset, "gcode-3mf")).status).toBe(422);
    const answer = await bridge.run(ctx, "gcode-3mf");
    expect((answer.body as InkExportRunResponse).files.map((f) => f.name)).toEqual([
      "bracket.gcode",
    ]);
    expect(calls.at(-1)?.slice(0, 2)).toEqual(["print", "slice"]);
    expect(calls.at(-1)).toEqual(expect.arrayContaining(["--machine", "mini", "--verify"]));
    expect(calls.at(-1)).not.toContain("--gcode-3mf");
  });

  it("reads the printer a person named past the generic one its preset starts with", () => {
    const benchPath = NodePath.join(makeTempDir(), "home.md");
    NodeFS.writeFileSync(
      benchPath,
      `---
name: Home maker
capabilities: [3d-printer]
---
- Desktop FDM 3D printer (256 mm)
- Bambu Lab P1S: 0.4 mm nozzle
`,
    );
    expect(detectBenchPrinter(benchPath)).toMatchObject({ name: "Bambu Lab P1S", machine: "p1s" });
  });

  it("exports a tapped part to STEP at tap-drill size and says so", async () => {
    const model = NodePath.join(makeTempDir(), "plate.ink");
    const threads = [{ op: "thread-iso", nominal_diameter_mm: 4, mode: "tap-drill" }];
    const bridge = testBridge({
      runCli: async (_, args) => {
        expect(args.slice(args.indexOf("--threads")).slice(0, 2)).toEqual([
          "--threads",
          "tap-drill",
        ]);
        NodeFS.writeFileSync(args[3]!, "ISO-10303-21;");
        return cliRun(JSON.stringify({ ok: true, threads }));
      },
    });
    const answer = await bridge.run(modelCtx(model), "step");
    expect((answer.body as InkExportRunResponse).warnings).toEqual([
      "Threads are smooth in this file, at tap-drill size. Tell the shop which holes to tap.",
    ]);
  });

  it("fits the surfaces STEP has no exact shape for, and only then", async () => {
    const model = NodePath.join(makeTempDir(), "gear.ink");
    const refusal = { ok: false, status: "refused_unsupported_geometry", message: "gear teeth" };
    const runs: boolean[] = [];
    let fits = true;
    const bridge = testBridge({
      runCli: async (_, args) => {
        const fitted = args.includes("--freeform");
        runs.push(fitted);
        if (!fitted || !fits) return cliRun(JSON.stringify(refusal), 1);
        NodeFS.writeFileSync(args[3]!, "ISO-10303-21;");
        return cliRun(JSON.stringify({ ok: true, fitted: { max_mm: 0.0002 } }));
      },
    });
    const answer = await bridge.run(modelCtx(model), "step");
    expect(runs).toEqual([false, true]);
    expect((answer.body as InkExportRunResponse).warnings).toEqual([
      "Some surfaces are fitted curves, checked to 0.01 mm of the design: STEP has no exact shape for gear teeth or a knurl.",
    ]);
    fits = false;
    const refused = await bridge.run(modelCtx(model), "step");
    expect(refused.body).toMatchObject({ error: "gear teeth" });
  });

  it("exports the displayed body across formats without overwriting the root files", async () => {
    const dir = makeTempDir();
    const benchPath = NodePath.join(dir, "bench.json");
    const x2d = { id: "x2d", name: "Bambu Lab X2D", category: "printer", summary: "" };
    NodeFS.writeFileSync(benchPath, JSON.stringify({ schema_version: "1.0.0", items: [x2d] }));
    const ctx = modelCtx(NodePath.join(dir, "bracket.ink"), { target: "case/panel", benchPath });
    const calls: string[][] = [];
    const bridge = testBridge({
      runCli: async (_, args) => {
        calls.push([...args]);
        const file =
          args[0] === "step"
            ? args[3]
            : args[args.indexOf(args[0] === "print" ? "--gcode-3mf" : "--out") + 1];
        if (args[0] === "drawing") writeDrawing(args);
        else if (file && NodePath.isAbsolute(file)) NodeFS.writeFileSync(file, "selected body");
        return cliRun("{}");
      },
    });
    const simple = await bridge.run({ ...ctx, target: "case-panel" }, "step");
    const simpleName = (simple.body as InkExportRunResponse).files[0]?.name;
    expect(simpleName).not.toBe("bracket-case-panel.step");
    for (const kind of ["stl", "3mf", "gcode-3mf", "step", "drawing"] as const) {
      const answer = await bridge.run(ctx, kind);
      const args = calls.at(-1)!;
      expect(args.slice(args.indexOf("--target"), args.indexOf("--target") + 2)).toEqual([
        "--target",
        "case/panel",
      ]);
      expect(answer.status).toBe(200);
      const suffix = kind === "gcode-3mf" ? "gcode.3mf" : kind;
      const names = (answer.body as InkExportRunResponse).files.map((f) => f.name);
      const stem = names[0]!.split(".")[0];
      expect(`${stem}.step`).not.toBe(simpleName);
      expect(stem).toMatch(/^bracket-case-panel~[0-9a-f]{12}$/);
      expect(names).toEqual(
        kind === "drawing" ? [`${stem}.pdf`, `${stem}.svg`, `${stem}.dxf`] : [`${stem}.${suffix}`],
      );
    }
  });

  it("retires a mesh when the displayed body changes under the same source fingerprint", async () => {
    const dir = makeTempDir();
    const ctx = modelCtx(NodePath.join(dir, "bracket.ink"), {
      target: "panel",
      sourceFingerprint: "same",
    });
    const cli = heldMeshCli();
    const bridge = testBridge({
      runCli: async (...params) =>
        params[1][0] === "check"
          ? {
              code: 0,
              stdout: JSON.stringify({ ok: true, sources: "same" }),
              stderr: "",
              timedOut: false,
            }
          : cli.run(...params),
    });
    let current = ctx;
    const started = cli.nextMesh();
    const first = bridge.run(ctx, "stl", async () => current);
    await started;
    current = { ...ctx, target: "root", bundleRevision: 2 };
    const next = bridge.run(current, "stl", async () => current);
    cli.meshes[0]!.finish("old");
    expect((await first).status).toBe(409);
    expect(NodeFS.readdirSync(NodePath.join(dir, "exports"))).toEqual([".runs"]);
    if (cli.meshes.length < 2) await cli.nextMesh();
    cli.meshes[1]!.finish("new");
    expect(await downloadText(bridge, await next)).toBe("new");
  });

  it("stops a drawing only when its last caller leaves and lets an immediate retry start fresh", async () => {
    const dir = makeTempDir("ink-export-abort-");
    const ctx = modelCtx(NodePath.join(dir, "bracket.ink"));
    const started = Promise.withResolvers<AbortSignal | undefined>();
    const finish = Promise.withResolvers<void>();
    const ok = { code: 0, timedOut: false, stdout: "", stderr: "" };
    let draws = 0;
    const bridge = testBridge({
      runCli: async (_, args, { signal }) => {
        if (++draws === 1) {
          started.resolve(signal);
          await finish.promise;
          // The CLI can finish writing just as cancellation arrives.
          writeDrawing(args, "abandoned", ["svg"]);
        } else {
          expect(NodeFS.existsSync(NodePath.join(dir, "exports", "bracket.svg"))).toBe(false);
          writeDrawing(args, "retry");
        }
        return ok;
      },
    });
    const first = new AbortController();
    const second = new AbortController();
    const one = bridge.run(ctx, "drawing", undefined, first.signal);
    const signal = await started.promise;
    const two = bridge.run(ctx, "drawing", undefined, second.signal);
    const queued = new AbortController();
    const waiting = bridge.run({ ...ctx, bundleRevision: 2 }, "drawing", undefined, queued.signal);
    queued.abort();
    first.abort();
    const firstLeft = signal?.aborted;
    second.abort();
    const retry = bridge.run(ctx, "drawing");
    finish.resolve();
    const answers = await Promise.all([one, two, waiting, retry]);
    expect(firstLeft).toBe(false);
    expect(signal?.aborted).toBe(true);
    expect(answers.map((answer) => answer.status)).toEqual([499, 499, 499, 200]);
    expect(draws).toBe(2);
    expect(await downloadText(bridge, answers[3])).toBe("retry");
    expect(NodeFS.readdirSync(NodePath.join(dir, "exports", ".runs"))).toHaveLength(1);
  });

  it("queues two models that write one file, and keeps each run's download bytes", async () => {
    const dir = makeTempDir("ink-export-destination-");
    const first = NodePath.join(dir, "a.ink");
    const second = NodePath.join(dir, "b.ink");
    NodeFS.writeFileSync(first, "(body a)\n");
    NodeFS.writeFileSync(second, "(body b)\n");
    const cli = heldMeshCli();
    const bridge = makeExportBridge({ runCli: cli.run });

    const firstStarted = cli.nextMesh();
    // Same model name, so both export to `exports/Bracket.3mf`.
    const firstRun = bridge.run(modelCtx(first, { modelName: "Bracket" }), "3mf");
    await firstStarted;
    const secondRun = bridge.run(modelCtx(second, { modelName: "Bracket" }), "3mf");
    expect(cli.meshes).toHaveLength(1);

    const secondStarted = cli.nextMesh();
    cli.meshes[0]!.finish("model-a");
    const firstAnswer = await firstRun;
    await secondStarted;
    cli.meshes[1]!.finish("model-b");
    const secondAnswer = await secondRun;

    const published = NodePath.join(dir, "exports", "Bracket.3mf");
    expect(NodeFS.readFileSync(published, "utf8")).toBe("model-b");
    expect((firstAnswer.body as InkExportRunResponse).files[0]?.absPath).toBe(published);
    // Each run's link still downloads what that run exported, even after the published file is
    // replaced or edited in place.
    NodeFS.appendFileSync(published, "-edited");
    expect(await downloadText(bridge, firstAnswer)).toBe("model-a");
    expect(await downloadText(bridge, secondAnswer)).toBe("model-b");
  });

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "keeps one queue per destination when the destination becomes a symlink mid-queue",
    async () => {
      const dir = makeTempDir("ink-export-symlink-");
      const models = ["a.ink", "b.ink", "c.ink"].map((name) => NodePath.join(dir, name));
      for (const model of models) NodeFS.writeFileSync(model, "(body m)\n");
      const cli = heldMeshCli();
      const bridge = makeExportBridge({ runCli: cli.run });
      const runModel = (model: string) =>
        bridge.run(modelCtx(model, { modelName: "Bracket" }), "3mf");

      const firstStarted = cli.nextMesh();
      const first = runModel(models[0]!);
      await firstStarted;
      const second = runModel(models[1]!);
      NodeFS.writeFileSync(NodePath.join(dir, "elsewhere.3mf"), "");
      NodeFS.symlinkSync(
        NodePath.join(dir, "elsewhere.3mf"),
        NodePath.join(dir, "exports", "Bracket.3mf"),
      );
      const third = runModel(models[2]!);

      const secondStarted = cli.nextMesh();
      cli.meshes[0]!.finish("a");
      await first;
      await secondStarted;
      expect(cli.meshes.map((mesh) => mesh.model)).toEqual(["a.ink", "b.ink"]);
      const thirdStarted = cli.nextMesh();
      cli.meshes[1]!.finish("b");
      await second;
      await thirdStarted;
      cli.meshes[2]!.finish("c");
      expect((await third).status).toBe(200);
      expect(cli.meshes.map((mesh) => mesh.model)).toEqual(["a.ink", "b.ink", "c.ink"]);
    },
  );

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "sweeps only unused run folders, however the project path is spelled",
    async () => {
      const real = makeTempDir("ink-export-sweep-");
      const link = `${real}-link`;
      NodeFS.symlinkSync(real, link);
      NodeFS.writeFileSync(NodePath.join(real, "bracket.ink"), "(body m)\n");
      const cli = heldMeshCli();
      const bridge = makeExportBridge({ runCli: cli.run });
      const notes = NodePath.join(real, "exports", ".runs", "notes");
      try {
        const viaLinkStarted = cli.nextMesh();
        const viaLink = bridge.run(modelCtx(NodePath.join(link, "bracket.ink")), "3mf");
        await viaLinkStarted;
        cli.meshes[0]!.finish("via-link");
        const viaLinkAnswer = await viaLink;
        NodeFS.mkdirSync(notes);

        // A run through the real path, finishing while another is still writing, sweeps afterwards.
        const writingStarted = cli.nextMesh();
        const writing = bridge.run(modelCtx(NodePath.join(real, "bracket.ink")), "stl");
        await writingStarted;
        const viaRealStarted = cli.nextMesh();
        const viaReal = bridge.run(
          modelCtx(NodePath.join(real, "bracket.ink"), { bundleRevision: 2 }),
          "3mf",
        );
        await viaRealStarted;
        cli.meshes[2]!.finish("via-real");
        expect((await viaReal).status).toBe(200);

        expect(await downloadText(bridge, viaLinkAnswer)).toBe("via-link");
        expect(NodeFS.existsSync(notes)).toBe(true);
        cli.meshes[1]!.finish("stl");
        expect(await downloadText(bridge, await writing)).toBe("stl");
      } finally {
        NodeFS.rmSync(link, { force: true });
      }
    },
  );

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "never creates or deletes run folders outside a real exports/.runs",
    async () => {
      const dir = makeTempDir("ink-export-contain-");
      const outside = makeTempDir("ink-export-outside-");
      const outsideRun = NodePath.join(outside, "0123456789abcdef");
      NodeFS.mkdirSync(outsideRun);
      NodeFS.writeFileSync(NodePath.join(outsideRun, "keep.txt"), "mine");
      const modelFile = NodePath.join(dir, "bracket.ink");
      NodeFS.writeFileSync(modelFile, "(body m)\n");
      let meshes = 0;
      const runCli: RunCli = async (_cli, args) => {
        meshes += 1;
        NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, "bytes");
        return cliRun('{"ok":true}');
      };
      const bridge = testBridge({ runCli });
      const runsDir = NodePath.join(dir, "exports", ".runs");

      // `.runs` itself a symlink out of the project: refused before anything runs.
      NodeFS.mkdirSync(NodePath.join(dir, "exports"));
      NodeFS.symlinkSync(outside, runsDir);
      const refused = await bridge.run(modelCtx(modelFile), "3mf");
      expect(refused.status).toBe(502);
      expect(meshes).toBe(0);
      expect(NodeFS.readdirSync(outside)).toEqual(["0123456789abcdef"]);

      // A run-named symlink inside a real `.runs` is skipped by the sweep.
      NodeFS.rmSync(runsDir);
      NodeFS.mkdirSync(runsDir);
      NodeFS.symlinkSync(outsideRun, NodePath.join(runsDir, "fedcba9876543210"));
      expect((await bridge.run(modelCtx(modelFile), "3mf")).status).toBe(200);
      expect(NodeFS.readFileSync(NodePath.join(outsideRun, "keep.txt"), "utf8")).toBe("mine");
    },
  );

  it("explains a failed export from the CLI's JSON envelope, not runCli's argv line", async () => {
    const dir = makeTempDir("ink-export-refusal-");
    const modelFile = NodePath.join(dir, "bracket.ink");
    NodeFS.writeFileSync(modelFile, "(body root)\n");
    const failWith = async (run: { stdout: string; stderr: string }) => {
      const bridge = testBridge({
        runCli: async () => ({ code: 1, timedOut: false, ...run }),
      });
      return (await bridge.run(modelCtx(modelFile), "3mf")).body;
    };

    const refusal = JSON.stringify({
      ok: false,
      passed: false,
      status: "refused_unsupported_geometry",
      message: "root/parts/ice-details: a cell index must be clamped to whole-number bounds",
      refusal: {
        message: "a cell index must be clamped to whole-number bounds",
        route_to: "Place the copies with pattern-linear, or export mesh via `ink mesh`.",
      },
    });
    expect(await failWith({ stdout: refusal, stderr: "" })).toEqual({
      error:
        "root/parts/ice-details: a cell index must be clamped to whole-number bounds. Place the copies with pattern-linear, or export mesh via `ink mesh`.",
      refused: true,
    });
    // A refusal is the model's geometry, so the client offers a fix instead of a Retry loop.
    expect(
      await failWith({
        stdout: JSON.stringify({ status: "refused_unsupported_geometry", message: "Sweep" }),
        stderr: "",
      }),
    ).toEqual({ error: "Sweep", refused: true });
    expect(
      await failWith({
        stdout: "",
        stderr: JSON.stringify({ refusal: { message: "Loft is not analytic" } }),
      }),
    ).toEqual({ error: "Loft is not analytic", refused: true });

    const verification = JSON.stringify({
      ok: false,
      status: "verification_failed",
      verification: { ok: false, error: "ink bounds: part escapes the stock" },
    });
    expect(await failWith({ stdout: verification, stderr: "" })).toEqual({
      error: "ink bounds: part escapes the stock",
    });

    expect(await failWith({ stdout: '{"ok":false}', stderr: "" })).toEqual({
      error: "Couldn't export 3MF mesh",
    });
    expect(
      await failWith({
        stdout: 'warning: {}\n{"error":"Bad mesh"}',
        stderr: "",
      }),
    ).toEqual({ error: "Bad mesh" });
    expect(
      await failWith({
        stdout: '{"warn":true}\n{"ok":false}',
        stderr: "",
      }),
    ).toEqual({ error: "Couldn't export 3MF mesh" });
    expect(
      await failWith({ stdout: "", stderr: "error: mesh kernel crashed\n  at step 3" }),
    ).toEqual({ error: "error: mesh kernel crashed" });
    expect(await failWith({ stdout: "", stderr: "error: invalid block {}" })).toEqual({
      error: "error: invalid block {}",
    });

    const timedOut = testBridge({
      runCli: async () => ({ code: 1, timedOut: true, stdout: refusal, stderr: "" }),
    });
    expect((await timedOut.run(modelCtx(modelFile), "3mf")).body).toEqual({
      error: "Export timed out",
    });
  });

  it("names the bent part that missed STEP opening tolerance after a large assembly report", async () => {
    const model = NodePath.join(makeTempDir("ink-step-check-"), "case.ink");
    NodeFS.writeFileSync(model, "(body root)\n");
    const report: Record<string, unknown> = {
      ok: false,
      status: "verification_failed",
      target: "case",
      per_instance_verification: Array.from({ length: 100 }, () => ({ ok: true })),
      opening_check: {
        ok: false,
        hausdorff_mm: 0.32,
        tol_mm: 0.1,
        failed_instances: [
          { target: "case/bent-flange", ok: false, surface: { hausdorff_mm: 0.32 }, tol_mm: 0.1 },
        ],
      },
    };
    const bridge = testBridge({
      runCli: async () => ({
        code: 1,
        timedOut: false,
        stdout: "Checking assembly\n" + JSON.stringify(report),
        stderr: "",
      }),
    });
    expect((await bridge.run(modelCtx(model), "step")).body).toEqual({
      refused: true,
      error:
        "case/bent-flange: STEP opening check failed. Maximum deviation 0.32 mm exceeds the 0.1 mm tolerance.",
    });
    report.opening_check = null;
    report.verification = {
      ok: false,
      reasons: ["Bounding box differs by 0.4000 mm (tol 0.1000 mm)"],
    };
    expect((await bridge.run(modelCtx(model), "step")).body).toEqual({
      refused: true,
      error: "case: STEP verification failed. Bounding box differs by 0.4000 mm (tol 0.1000 mm)",
    });
  });

  it("rejects a failed rebuild before joining or publishing an older export", async () => {
    const dir = makeTempDir("ink-export-failed-");
    const file = NodePath.join(dir, "bracket.ink");
    NodeFS.writeFileSync(file, "(body root)\n");
    const cli = heldMeshCli();
    const bridge = makeExportBridge({ runCli: cli.run });
    let ctx = modelCtx(file, { buildState: "ok" });
    const current = async () => ctx;
    const started = cli.nextMesh();
    const first = bridge.run(ctx, "3mf", current);
    await started;
    ctx = { ...ctx, buildState: "failed" };
    const second = bridge.run(ctx, "3mf", current);
    cli.meshes[0]!.finish("old");
    expect((await Promise.all([first, second])).map((r) => r.status)).toEqual([409, 409]);
    expect(cli.meshes).toHaveLength(1);
    expect(NodeFS.existsSync(NodePath.join(dir, "exports", "bracket.3mf"))).toBe(false);
  });

  it("keeps the previous file if a save lands while copying the next export", async () => {
    const dir = makeTempDir("ink-export-publish-");
    const file = NodePath.join(dir, "bracket.ink");
    NodeFS.writeFileSync(file, "(body root)\n");
    const out = NodePath.join(dir, "exports");
    NodeFS.mkdirSync(out);
    const published = NodePath.join(out, "bracket.3mf");
    NodeFS.writeFileSync(published, "previous");
    const cli = heldMeshCli();
    const bridge = makeExportBridge({ runCli: cli.run });
    const ctx = modelCtx(file);
    const started = cli.nextMesh();
    const answer = bridge.run(ctx, "3mf", async () => {
      // The engine still reports the previous revision until the watcher fires.
      if (NodeFS.readdirSync(out).some((name) => name.endsWith(".tmp"))) {
        NodeFS.writeFileSync(file, "(body changed)\n");
      }
      return ctx;
    });
    await started;
    cli.meshes[0]!.finish("stale");
    expect((await answer).status).toBe(409);
    expect(NodeFS.readFileSync(published, "utf8")).toBe("previous");
    expect(NodeFS.readdirSync(out).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("checks disk sources against the scene before meshing and before publication", async () => {
    const dir = makeTempDir("ink-export-edit-");
    const file = NodePath.join(dir, "bracket.ink");
    NodeFS.writeFileSync(file, "(body root)\n");
    const ctx = modelCtx(file, { buildState: "ok", sourceFingerprint: "shown" });
    let disk = "shown";
    const cli = heldMeshCli();
    const bridge = testBridge({
      runCli: async (bin, args, options) =>
        args[0] === "check"
          ? {
              code: 0,
              stdout: JSON.stringify({ ok: true, sources: disk }),
              stderr: "",
              timedOut: false,
            }
          : cli.run(bin, args, options),
    });
    const started = cli.nextMesh();
    const first = bridge.run(ctx, "stl", async () => ctx);
    await started;
    disk = "edited";
    cli.meshes[0]!.finish("old");
    expect((await first).status).toBe(409);
    expect((await bridge.run(ctx, "stl", async () => ctx)).status).toBe(409);
    expect(cli.meshes).toHaveLength(1);
    expect(NodeFS.existsSync(NodePath.join(dir, "exports", "bracket.stl"))).toBe(false);

    disk = "shown";
    const next = cli.nextMesh();
    const good = bridge.run(ctx, "stl", async () => ctx);
    await next;
    cli.meshes[1]!.finish("current");
    expect(await downloadText(bridge, await good)).toBe("current");
  });

  it("answers 409 when the model changes while its export waits its turn", async () => {
    const dir = makeTempDir("ink-export-stale-");
    const modelFile = NodePath.join(dir, "bracket.ink");
    NodeFS.writeFileSync(modelFile, "(body root)\n");
    const cli = heldMeshCli();
    const bridge = makeExportBridge({ runCli: cli.run });
    const ctx = modelCtx(modelFile);

    const firstStarted = cli.nextMesh();
    const running = bridge.run(ctx, "3mf");
    await firstStarted;
    const waiting = bridge.run({ ...ctx, bundleRevision: 2 }, "3mf", () =>
      Promise.resolve({ ...ctx, bundleRevision: 3 }),
    );
    cli.meshes[0]!.finish("rev-1");
    expect((await running).status).toBe(200);
    expect(await waiting).toEqual({
      status: 409,
      body: { error: "Model changed before export started" },
    });
    expect(cli.meshes).toHaveLength(1);

    // So does one whose engine was replaced while it checked.
    const unconfirmed = bridge.run({ ...ctx, bundleRevision: 4 }, "3mf", () =>
      Promise.resolve(null),
    );
    expect((await unconfirmed).status).toBe(409);
    expect(cli.meshes).toHaveLength(1);
  });

  it("saves an export when the same sources are shown again under a new revision", async () => {
    const dir = makeTempDir("ink-export-reshown-");
    const file = NodePath.join(dir, "bracket.ink");
    NodeFS.writeFileSync(file, "(body root)\n");
    const cli = heldMeshCli();
    const bridge = testBridge({
      runCli: async (bin, args, options) =>
        args[0] === "check" ? cliRun('{"ok":true,"sources":"shown"}') : cli.run(bin, args, options),
    });
    let shown = modelCtx(file, { buildState: "ok", sourceFingerprint: "shown" });
    const current = async () => shown;
    const started = cli.nextMesh();
    const first = bridge.run(shown, "stl", current);
    await started;
    // Reopening the project from Home, or an agent opening the open file, shows it again.
    shown = { ...shown, bundleRevision: 2 };
    const again = bridge.run(shown, "stl", current);
    cli.meshes[0]!.finish("same");
    expect(await downloadText(bridge, await first)).toBe("same");
    expect(await downloadText(bridge, await again)).toBe("same");
    expect(cli.meshes).toHaveLength(1);
    expect(NodeFS.readFileSync(NodePath.join(dir, "exports", "bracket.stl"), "utf8")).toBe("same");

    // A revision that shows other sources is still another model.
    const next = cli.nextMesh();
    const superseded = bridge.run(shown, "stl", current);
    await next;
    shown = { ...shown, bundleRevision: 3, sourceFingerprint: "edited" };
    cli.meshes[1]!.finish("old");
    expect((await superseded).status).toBe(409);
    expect(NodeFS.readFileSync(NodePath.join(dir, "exports", "bracket.stl"), "utf8")).toBe("same");
  });

  it.live("releases a download's open file even when the client leaves while it opens", () =>
    Effect.gen(function* () {
      let finishOpen: (file: OpenedServeFile) => void = () => undefined;
      const opening = new Promise<OpenedServeFile>((resolve) => {
        finishOpen = resolve;
      });
      let closes = 0;
      const stored = {
        absPath: "/exports/part.3mf",
        filename: "part.3mf",
        contentType: "model/3mf",
        openInline: false,
      };
      const request = yield* Effect.forkChild(
        Effect.scoped(serveStoredFile({ openStoredFile: () => opening }, stored)),
        { startImmediately: true },
      );
      const leaving = yield* Effect.forkChild(Fiber.interrupt(request), { startImmediately: true });
      finishOpen({
        size: 0,
        identity: "0:0:0",
        read: () => new ReadableStream(),
        close: async () => {
          closes += 1;
        },
      });
      yield* Fiber.join(leaving);
      expect(closes).toBe(1);
    }),
  );

  it.live(
    "closes a download's files over real Node HTTP for GET, HEAD and a client that leaves",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dir = makeTempDir("ink-export-serve-");
          const file = NodePath.join(dir, "part.3mf");
          // Large enough that a client leaving after the headers abandons most of the body.
          NodeFS.writeFileSync(file, Buffer.alloc(8 * 1024 * 1024, 7));
          const bridge = makeExportBridge({ runCli: heldMeshCli().run });
          let opens = 0;
          let openNow = 0;
          let onAllClosed: (() => void) | null = null;
          const tracked = {
            openStoredFile: async (stored: Parameters<typeof bridge.openStoredFile>[0]) => {
              const opened = await bridge.openStoredFile(stored);
              if (!opened) return null;
              opens += 1;
              openNow += 1;
              return {
                ...opened,
                close: async () => {
                  await opened.close();
                  openNow -= 1;
                  if (openNow === 0) onAllClosed?.();
                },
              };
            },
          };
          // Bounded only so a leak fails the test instead of hanging it.
          const allClosed = Effect.promise(() =>
            openNow === 0
              ? Promise.resolve()
              : new Promise<void>((resolve) => {
                  onAllClosed = resolve;
                }),
          ).pipe(
            Effect.timeoutOrElse({
              duration: "5 seconds",
              orElse: () => Effect.die(`a download left ${openNow} file handle(s) open`),
            }),
          );
          const stored = {
            absPath: file,
            filename: "part.3mf",
            contentType: "model/3mf",
            openInline: false,
          };
          const context = yield* Layer.build(
            HttpRouter.serve(HttpRouter.add("*", "/file", serveStoredFile(tracked, stored)), {
              disableListenLog: true,
            }).pipe(
              Layer.provideMerge(
                NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 }),
              ),
            ),
          );
          const origin = HttpServer.formatAddress(
            Context.get(context, HttpServer.HttpServer).address,
          );
          const send = (method: "GET" | "HEAD", leave = false) =>
            Effect.promise(
              () =>
                new Promise<{ readonly status: number; readonly bytes: number }>(
                  (resolve, reject) => {
                    const request = NodeHttp.request(`${origin}/file`, { method }, (response) => {
                      if (leave) {
                        response.destroy();
                        resolve({ status: response.statusCode ?? 0, bytes: -1 });
                        return;
                      }
                      let bytes = 0;
                      response.on("data", (chunk: Buffer) => (bytes += chunk.length));
                      response.on("end", () =>
                        resolve({ status: response.statusCode ?? 0, bytes }),
                      );
                    });
                    request.on("error", (error) => {
                      if (!leave) reject(error);
                    });
                    request.end();
                  },
                ),
            );

          expect(yield* send("GET")).toEqual({ status: 200, bytes: 8 * 1024 * 1024 });
          yield* allClosed;
          expect(opens).toBe(2);

          // HEAD sends no body, so only the checking handle opens, and it still closes.
          expect(yield* send("HEAD")).toEqual({ status: 200, bytes: 0 });
          yield* allClosed;
          expect(opens).toBe(3);

          expect((yield* send("GET", true)).status).toBe(200);
          yield* allClosed;
          expect(openNow).toBe(0);
        }),
      ),
  );

  it("opens only readable regular files for download", async () => {
    const dir = makeTempDir("ink-export-open-");
    const bridge = makeExportBridge({ runCli: heldMeshCli().run });
    const stored = (absPath: string) => ({
      absPath,
      filename: NodePath.basename(absPath),
      contentType: "model/3mf",
      openInline: false,
    });
    const file = NodePath.join(dir, "part.3mf");
    NodeFS.writeFileSync(file, "PK-bytes");
    const opened = await bridge.openStoredFile(stored(file));
    expect(opened?.size).toBe(8);
    expect(await new Response(opened!.read()).text()).toBe("PK-bytes");
    await opened!.close();

    expect(await bridge.openStoredFile(stored(dir))).toBeNull();
    expect(await bridge.openStoredFile(stored(NodePath.join(dir, "missing.3mf")))).toBeNull();
    // Root reads any file regardless of mode, and Windows has no POSIX modes.
    if (HostProcess.Platform.defaultValue() !== "win32" && process.getuid?.() !== 0) {
      NodeFS.chmodSync(file, 0o000);
      expect(await bridge.openStoredFile(stored(file))).toBeNull();
    }
  });

  it.each(["stl", "3mf", "step", "gcode-3mf"] as const)(
    "keeps the previous %s if only the exporter saw an undone edit",
    async (kind) => {
      const dir = makeTempDir();
      const file = NodePath.join(dir, "bracket.ink");
      const benchPath = NodePath.join(dir, "shop.md");
      NodeFS.writeFileSync(benchPath, "- Prusa MK4S");
      NodeFS.writeFileSync(file, "96 mm");
      const ctx = modelCtx(file, { benchPath, sourceFingerprint: "shown" });
      let sources: string | undefined;
      const bridge = testBridge({
        runCli: async (_, args) => {
          if (args[0] === "check") return cliRun('{"ok":true,"sources":"shown"}');
          if (args[0] === "print") expect(args).toContain("--json");
          const output =
            args[0] === "step"
              ? args[3]
              : args[args.indexOf(args[0] === "print" ? "--gcode" : "--out") + 1];
          NodeFS.writeFileSync(output!, sources ? "132 mm" : "96 mm");
          return cliRun(JSON.stringify({ passed: true, sources }));
        },
      });
      expect((await bridge.run({ ...ctx, showsFile: false }, kind)).status).toBe(409);
      // Previous versions did not report sources.
      const first = await bridge.run(ctx, kind);
      expect(first.status).toBe(200);
      const saved = (first.body as InkExportRunResponse).files[0]!;
      sources = "discarded";
      expect((await bridge.run(ctx, kind)).status).toBe(409);
      expect(NodeFS.readFileSync(saved.absPath, "utf8")).toBe("96 mm");
    },
  );

  it("preserves all four files when the drawing read an edit that was undone", async () => {
    const dir = makeTempDir("ink-export-undo-");
    const file = NodePath.join(dir, "clamp.ink");
    const record = NodePath.join(dir, "plate.json");
    NodeFS.writeFileSync(file, "96 mm");
    NodeFS.writeFileSync(record, '{"thread":"M6"}');
    const ctx = modelCtx(file, { sourceFingerprint: "original" });
    let edit: string | undefined;
    const bridge = testBridge({
      runCli: async (_cli, args) => {
        if (args[0] === "check") return cliRun('{"ok":true,"sources":"original"}');
        // Undo by rename leaves the same file, size and modification time.
        if (edit) {
          NodeFS.renameSync(edit, edit + ".saved");
          NodeFS.writeFileSync(edit, edit === file ? "132 mm" : '{"thread":"M5"}');
        }
        const width = NodeFS.readFileSync(file, "utf8");
        const part = NodeFS.readFileSync(record, "utf8");
        writeDrawing(args, width + part);
        if (edit) NodeFS.renameSync(edit + ".saved", edit);
        return cliRun(
          JSON.stringify({
            projection: "third",
            sheet: "A3",
            sources: width === "96 mm" ? "original" : "edited",
            record_sources: { "plate.json": NodeCrypto.hash("sha256", part) },
          }),
        );
      },
    });
    const draw = () => bridge.run(ctx, "drawing", undefined, undefined, "third");
    const first = await draw();
    expect(first.status).toBe(200);
    const { files } = first.body as InkExportRunResponse;
    expect(files).toHaveLength(4);
    for (edit of [file, record]) {
      expect((await draw()).status).toBe(409);
      for (const output of files) {
        expect(NodeFS.readFileSync(output.absPath, "utf8")).toBe('96 mm{"thread":"M6"}');
      }
    }
  });

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "accepts an unreadable optional record only while it stays unreadable",
    async () => {
      const dir = makeTempDir();
      const ctx = modelCtx(NodePath.join(dir, "main.ink"));
      const record = NodePath.join(dir, "plate.json");
      NodeFS.symlinkSync("plate.json", record);
      const bridge = testBridge({
        runCli: async (_, args) => {
          if (args[0] === "drawing") writeDrawing(args);
          return cliRun('{"record_sources":{"plate.json":null}}');
        },
      });
      expect((await bridge.run(ctx, "drawing")).status).toBe(200);
      NodeFS.unlinkSync(record);
      NodeFS.writeFileSync(record, '{"thread":"M6"}');
      expect((await bridge.run(ctx, "drawing")).status).toBe(409);
    },
  );

  it("keeps the drawing but flags missing dimensions even without a named frame", async () => {
    const ctx = modelCtx(NodePath.join(makeTempDir(), "plate.ink"));
    const draw = async (report: object) => {
      const bridge = testBridge({
        runCli: async (_, args) => {
          if (args[0] === "drawing") writeDrawing(args);
          return cliRun(JSON.stringify(report));
        },
      });
      const result = await bridge.run(ctx, "drawing");
      expect(result.status).toBe(200);
      return result.body as InkExportRunResponse;
    };
    const broken = await draw({
      passed: false,
      uncalled_holes: [{ frame: null, view: "top", at: [40, -2, 0], broken: true }],
    });
    expect(broken.drawing?.uncalledHoles).toEqual(["(40, -2, 0) mm"]);
    const notch = await draw({ passed: true, uncalled_cutouts: [{ at: [17, 0, 3] }] });
    expect(notch.warnings).toEqual(["Missing cutout dimension at (17, 0, 3) mm."]);
    expect((await draw({ passed: false })).warnings).toHaveLength(1);
  });

  it("keeps both 300 dpi projections on disk and rejects incomplete or mismatched sheets", async () => {
    const ctx = modelCtx(NodePath.join(makeTempDir(), "bracket.ink"));
    const draws: string[] = [];
    const bridge = testBridge({
      runCli: async (_, args) => {
        if (!args.includes("--projection")) {
          writeDrawing(args, "legacy");
          return cliRun("{}");
        }
        const angle = args[args.indexOf("--projection") + 1]!;
        draws.push(angle);
        expect(args[args.indexOf("--dpi") + 1]).toBe("300");
        const projection = draws.length === 4 ? "third" : angle;
        writeDrawing(args, projection, draws.length === 3 ? ["pdf", "svg", "dxf"] : undefined);
        return cliRun(JSON.stringify({ sheet: "A3", projection }));
      },
    });
    const options = (await bridge.options(ctx)).body as InkExportOptionsResponse;
    expect(options.options.find((o) => o.id === "drawing")).toMatchObject({
      format: ".pdf / .png / .svg / .dxf",
      drawingDpi: 300,
    });
    const [first, third] = await Promise.all([
      bridge.run(ctx, "drawing", undefined, undefined, "first"),
      bridge.run(ctx, "drawing", undefined, undefined, "third"),
    ]);
    expect(draws.toSorted()).toEqual(["first", "third"]);
    expect(await downloadText(bridge, first)).toBe("first");
    expect(await downloadText(bridge, third)).toBe("third");
    // Neither an incomplete sheet nor the wrong angle can replace the first set.
    const retry = () => bridge.run(ctx, "drawing", undefined, undefined, "first");
    expect((await retry()).status).toBe(502);
    expect((await retry()).status).toBe(502);
    expect((await bridge.run(ctx, "drawing")).status).toBe(200);
    for (const [result, projection] of [
      [first, "first"],
      [third, "third"],
    ] as const) {
      expect(result.status).toBe(200);
      const sheet = result.body as InkExportRunResponse;
      expect(sheet.drawing).toMatchObject({ projection });
      expect(sheet.files.map((f) => f.name)).toEqual(
        ["pdf", "png", "svg", "dxf"].map((ext) => `bracket-${projection}-angle.${ext}`),
      );
      expect(sheet.files[1]).toMatchObject({ contentType: "image/png", openInline: false });
      for (const file of sheet.files) {
        expect(NodePath.basename(file.absPath)).toBe(file.name);
        expect(NodeFS.readFileSync(file.absPath, "utf8")).toBe(projection);
      }
    }
  });

  it("checks previews at the click and keeps legacy three-file drawing support", async () => {
    const file = NodePath.join(makeTempDir(), "clamp.ink");
    NodeFS.writeFileSync(file, "(param width 96 (limits 60 150))");
    const ctx = modelCtx(file, { sourceFingerprint: "same" });
    const preview = { ...ctx, showsFile: false, bundleRevision: 2 };
    let shown = ctx;
    const bridge = testBridge({
      runCli: async (_cli, args) => {
        if (args[0] === "check") return cliRun('{"ok":true,"sources":"same"}');
        writeDrawing(args);
        shown = preview;
        return cliRun('{"sheet":"A3","projection":"third"}');
      },
    });
    // A slider moved while the saved file is drawn does not make its sheet wrong.
    expect((await bridge.run(ctx, "drawing", async () => shown)).status).toBe(200);
    expect((await bridge.run(preview, "drawing")).body).toMatchObject({
      error: expect.stringContaining("preview"),
    });
    // A projected sheet must identify the document it drew.
    expect((await bridge.run(ctx, "drawing", undefined, undefined, "third")).body).toMatchObject({
      error: expect.stringContaining("Update Ink Drawings"),
    });
  });

  it("never replaces a previous sheet with part of a drawing", async () => {
    const dir = makeTempDir();
    const out = NodePath.join(dir, "exports");
    NodeFS.mkdirSync(out);
    const sheet = NodePath.join(out, "bracket.svg");
    NodeFS.writeFileSync(sheet, "previous");
    let writeDxf = false;
    const bridge = testBridge({
      runCli: async (_, args) => {
        if (args[0] === "drawing") {
          writeDrawing(args, "next", writeDxf ? undefined : ["pdf", "svg"]);
        }
        return cliRun("{}");
      },
    });
    const ctx = modelCtx(NodePath.join(dir, "bracket.ink"));
    expect((await bridge.run(ctx, "drawing")).status).toBe(502);
    expect(NodeFS.readFileSync(sheet, "utf8")).toBe("previous");
    writeDxf = true;
    NodeFS.mkdirSync(NodePath.join(out, "bracket.dxf"));
    expect((await bridge.run(ctx, "drawing")).status).toBe(502);
    expect(NodeFS.readFileSync(sheet, "utf8")).toBe("previous");
    expect(NodeFS.readdirSync(out).toSorted()).toEqual([".runs", "bracket.dxf", "bracket.svg"]);
    NodeFS.unlinkSync(sheet);
    expect((await bridge.run(ctx, "drawing")).status).toBe(502);
    expect(NodeFS.existsSync(sheet)).toBe(false);
    NodeFS.rmdirSync(NodePath.join(out, "bracket.dxf"));
    NodeFS.writeFileSync(sheet, "previous");
    expect((await bridge.run(ctx, "drawing")).status).toBe(200);
    expect(NodeFS.readFileSync(sheet, "utf8")).toBe("next");
    expect(NodeFS.readdirSync(out).toSorted()).toEqual([
      ".runs",
      "bracket.dxf",
      "bracket.pdf",
      "bracket.svg",
    ]);
  });

  it("keeps the legacy draw alias for a three-file named sheet", async () => {
    const dir = makeTempDir("ink-export-draw-");
    const modelFile = NodePath.join(dir, "bracket.ink");
    NodeFS.writeFileSync(modelFile, "(body root (box 10 10 10))\n", "utf8");

    const calls: string[][] = [];
    const fakeRunCli: RunCli = async (_cli, args) => {
      calls.push([...args]);
      if (args[0] === "capabilities") return cliRun("", 1, "unknown command 'capabilities'");
      if (args[0] === "--help") return cliRun("commands:\n  draw   Draw a sheet");
      if (args[0] === "draw" && args[1] === "--help")
        return cliRun("--target NAME --out NAME.pdf (or NAME.svg, NAME.dxf) --json");
      if (args[0] === "draw") {
        writeDrawing(args, "<svg/>");
        return {
          code: 0,
          stdout: JSON.stringify({
            command: "drawing",
            passed: true,
            sheet: "A3",
            scale: "2:1",
            bends: [
              { start_mm: [30, 0], end_mm: [50, 40], angle_deg: -67.5, inside_radius_mm: 2.25 },
            ],
            holes: [{ view: "top", callout: "4× Ø5.5 THRU" }],
            slots: [{ view: "front", callout: "8 × 22" }],
            uncalled_holes: [{ frame: "tap-A", view: "top" }],
          }),
          stderr: "",
          timedOut: false,
        };
      }
      return cliRun("", 1, "unexpected");
    };

    const bridge = makeExportBridge({ runCli: fakeRunCli });
    const ctx = modelCtx(modelFile);

    const options = (await bridge.options(ctx)).body as InkExportOptionsResponse;
    expect(options.options.find((o) => o.id === "drawing")?.available).toBe(true);

    const res = await bridge.run(ctx, "drawing");
    expect(res.status).toBe(200);
    const body = res.body as InkExportRunResponse;
    expect(body.ok).toBe(true);
    // The PDF first: it is the one to open and send.
    expect(body.files.map((f) => [f.name, f.openInline])).toEqual([
      ["bracket.pdf", true],
      ["bracket.svg", true],
      ["bracket.dxf", false],
    ]);
    expect(body.drawing).toEqual({
      sheet: "A3",
      scale: "2:1",
      callouts: ["top · 4× Ø5.5 THRU", "front · 8 × 22"],
      uncalledHoles: ["tap-A"],
      bends: [{ start_mm: [30, 0], end_mm: [50, 40], angle_deg: -67.5, inside_radius_mm: 2.25 }],
    });
    const draw = calls.find((args) => args[0] === "draw" && args[1] === modelFile)!;
    expect(draw.toSpliced(3, 1)).toEqual(["draw", modelFile, "--out", "--json"]);
    // The run writes into its own folder, then publishes into `exports/`.
    expect(NodePath.dirname(NodePath.dirname(draw[3]!))).toBe(
      NodePath.join(dir, "exports", ".runs"),
    );
    expect(NodeFS.readFileSync(NodePath.join(dir, "exports", "bracket.svg"), "utf8")).toBe(
      "<svg/>",
    );
    expect(calls.some((args) => args[0] === "drawing")).toBe(false);
  });

  it("ignores symlinked artifact subfolders escaping the model folder", () => {
    const dir = makeTempDir();
    const outside = makeTempDir();
    const modelFile = NodePath.join(dir, "demo.ink");
    NodeFS.writeFileSync(modelFile, "(body root (box 1 1 1))\n", "utf8");
    NodeFS.writeFileSync(
      NodePath.join(outside, "demo-wiring.html"),
      "<!doctype html><title>wiring sheet</title><script>alert(1)</script>",
      "utf8",
    );
    try {
      NodeFS.symlinkSync(outside, NodePath.join(dir, "docs"));
    } catch {
      return;
    }
    expect(scanProjectArtifacts(modelFile, "demo")).toEqual([]);
  });
});
