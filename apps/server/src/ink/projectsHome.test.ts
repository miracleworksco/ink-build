// oxlint-disable effecttsgo/node-builtin-import -- Builds temp project and example folders on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { copyCatalogLightweight } from "../../../../scripts/lib/ink-binaries.mjs";
import {
  describeFromReadme,
  discoverManagedProjects,
  listProjectModels,
  listStarterExamples,
  parseEngineExamples,
  parseProjectRoots,
  parseRevealPath,
  resolveExampleDirs,
  summarizeProject,
  type StarterExample,
} from "./projectsHome.ts";
import {
  bundledStarterExamples,
  copyExampleToProject,
  createProjectFolder,
  initializeProjectGitRepo,
  projectGitSettled,
} from "./projectsHomeCreate.ts";
import oshcutStarters from "./oshcutStarters.json" with { type: "json" };
import { importStepFile } from "./stepImport.ts";
import { scanFolder } from "./syncFiles.ts";
import {
  createTempDirTracker,
  gitOutput,
  inkTestProcessRunnerLayer,
  writeTestFile as write,
} from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-home-");
afterEach(cleanup);

describe("listProjectModels", () => {
  it("resolves model and README links before reading, picking an entry or descending", () => {
    const base = makeTempDir();
    const proj = NodePath.join(base, "proj");
    const outside = write(base, "proj-evil/demo.ink", '(import "main.ink")\n(assembly secret)');
    const title = write(base, "proj-evil/README.md", "# Outside");
    const main = write(proj, "main.ink", "(assembly main)");
    const safe = write(proj, "arm/main.ink", "(assembly arm)");
    const link = (target: string, name: string) =>
      NodeFS.symlinkSync(target, NodePath.join(proj, name));
    link("/etc/passwd", "passwd.ink");
    link(NodePath.dirname(outside), "linked");
    link("linked/demo.ink", "escape.ink");
    link("loop.ink", "loop.ink");
    link("absent", "missing.ink");
    link(title, "README.md");
    link(title, "arm/README.md");
    link(outside, "arm/demo.ink");
    link(main, "z-alias.ink");
    link(proj, "back");
    expect(listProjectModels(proj)).toEqual([
      { name: "main", path: main },
      { name: "arm", path: safe },
    ]);
    expect(summarizeProject(proj).primaryModelPath).toBe(main);
  });

  it("skips linked projects outside the managed folder", () => {
    const dir = makeTempDir();
    const outside = makeTempDir();
    write(outside, "demo.ink");
    NodeFS.symlinkSync(outside, NodePath.join(dir, "foreign"));
    expect(discoverManagedProjects(dir)).toEqual([]);
  });

  it("matches ink-engine: primary file first, shallow subfolders, ignored and hidden dirs skipped", () => {
    const proj = NodePath.join(makeTempDir(), "frc-bot");
    write(proj, "robot.ink", "(assembly robot)");
    write(proj, "intake.ink", "(assembly intake)");
    write(proj, "subsystems/shooter.ink", "(assembly shooter)");
    write(proj, "climber/climber.ink", "(assembly climber)");
    write(proj, "climber/helper.ink", "(body pin)");
    write(proj, "climber/README.md", "# Climber Mechanism\n");
    write(proj, ".git/ignored.ink");
    write(proj, ".hidden.ink");
    write(proj, "target/generated.ink");
    write(proj, "node_modules/pkg/demo.ink");
    write(proj, "vendor/lib/part.ink");
    write(proj, "custom/spacer.ink");

    const models = listProjectModels(proj);
    expect(models.map((model) => NodePath.relative(proj, model.path))).toEqual([
      "robot.ink",
      "intake.ink",
      NodePath.join("climber", "climber.ink"),
      NodePath.join("subsystems", "shooter.ink"),
    ]);
    expect(models.map((model) => model.name)).toEqual([
      "robot",
      "intake",
      "Climber Mechanism",
      "subsystems/shooter",
    ]);
  });

  it("names a lone top-level model after the project README", () => {
    const proj = makeTempDir();
    write(proj, "gimbal.ink");
    write(proj, "README.md", "# Pan-tilt gimbal\n\nA head.\n");
    expect(listProjectModels(proj)).toEqual([
      { name: "Pan-tilt gimbal", path: NodePath.join(proj, "gimbal.ink") },
    ]);
  });

  it("opens a copy on the model it is named after, not on a study that imports it", () => {
    const proj = NodePath.join(makeTempDir(), "gantry-3");
    write(proj, "access.ink", '(import "gantry.ink" as g)\n(assembly access)');
    write(proj, "gantry.ink", "(assembly gantry)");
    const listed = () => listProjectModels(proj).map((model) => NodePath.basename(model.path));
    expect(listed()).toEqual(["gantry.ink", "access.ink"]);
    write(proj, "demo.ink", '(import "gantry.ink" as g)\n(assembly demo)');
    expect(listed()).toEqual(["demo.ink", "access.ink"]);
    // One that draws the gantry itself comes first too: a copied example opens on it.
    write(proj, "access.ink", "(assembly access)");
    write(proj, "demo.ink", "(assembly demo)");
    expect(listed()).toEqual(["demo.ink", "gantry.ink", "access.ink"]);
  });

  it("ignores reference/ and tdp/ folders so blueprint-scan assemblies don't leak into the model picker", () => {
    const proj = makeTempDir();
    write(proj, "demo.ink", "(assembly a)");
    write(proj, "reference/sheet-1.ink", "(assembly bogus)");
    write(proj, "reference/sheet-1.png", "PNG");
    write(proj, "tdp/plate.ink", "(assembly bogus)");
    expect(listProjectModels(proj).map((model) => NodePath.relative(proj, model.path))).toEqual([
      "demo.ink",
    ]);
  });

  it("lists only assemblies in a big folder without an entry file", () => {
    const proj = makeTempDir();
    for (let i = 0; i < 13; i++)
      write(proj, `parts/p${String(i).padStart(2, "0")}.ink`, "(body x)");
    write(proj, "parts/zz-assembly.ink", "(assembly whole)");
    expect(listProjectModels(proj).map((model) => model.name)).toEqual(["parts/zz-assembly"]);
  });

  it("hides a constants-only .ink and sibling helpers an assembly imports, but keeps independent models", () => {
    const proj = NodePath.join(makeTempDir(), "nasa-1970-camshaft-lock");
    // The top-level assembly pulls in a constants file and two sibling parts.
    write(
      proj,
      "nasa-1970-camshaft-lock.ink",
      [
        '(import "dimensions.ink")',
        '(import "./bushing-001.ink")',
        '(import "handle.ink")',
        "(assembly lock",
        "  (part bushing-001)",
        "  (part handle))",
      ].join("\n"),
    );
    // Pure constants — no renderable geometry.
    write(proj, "dimensions.ink", "(def PI 3.14)\n(def RADIUS 10)");
    // Imported helper modules carry geometry, so the renderability check alone wouldn't filter.
    write(proj, "bushing-001.ink", "(body bushing-001 (cylinder 2 5))");
    write(proj, "handle.ink", "(body handle (box 1 1 4))");
    // A sibling file that's never imported still reads as its own model.
    write(proj, "spare.ink", "(assembly spare)");

    const names = listProjectModels(proj).map((model) => model.name);
    expect(names).toEqual(["nasa-1970-camshaft-lock", "spare"]);
  });

  it("keeps two independent top-level .ink models when neither imports the other", () => {
    const proj = makeTempDir();
    write(proj, "arm.ink", "(assembly arm)");
    write(proj, "leg.ink", "(assembly leg)");
    expect(
      listProjectModels(proj)
        .map((model) => model.name)
        .toSorted(),
    ).toEqual(["arm", "leg"]);
  });
});

describe("summarizeProject", () => {
  it("reports the primary model, count and newest mtime", () => {
    const proj = makeTempDir();
    const demo = write(proj, "demo.ink");
    write(proj, "other.ink");
    const laterSeconds = 1_924_992_000; // 2031-01-01
    NodeFS.utimesSync(demo, laterSeconds, laterSeconds);
    expect(summarizeProject(proj)).toEqual({
      root: proj,
      canonicalRoot: NodeFS.realpathSync(proj),
      exists: true,
      primaryModelPath: demo,
      primaryModelName: "demo",
      modelCount: 2,
      lastModifiedMs: laterSeconds * 1000,
    });
  });

  it("an empty project has no model, and a missing one says so", () => {
    const proj = makeTempDir();
    expect(summarizeProject(proj)).toMatchObject({
      canonicalRoot: NodeFS.realpathSync(proj),
      exists: true,
      primaryModelPath: null,
      modelCount: 0,
    });
    expect(summarizeProject(NodePath.join(proj, "gone"))).toMatchObject({
      canonicalRoot: null,
      exists: false,
    });
  });
});

describe("STEP files", () => {
  it("counts them for a project with no model, and opens one as a model beside it", async () => {
    const proj = makeTempDir();
    write(proj, "box.step");
    write(proj, "notes.txt");
    expect(summarizeProject(proj)).toMatchObject({ modelCount: 0, stepCount: 1 });
    const calls: string[][] = [];
    const run = (body: unknown, code: number) =>
      importStepFile(
        { inkCli: "ink", project: proj },
        body,
        new AbortController().signal,
        async (_cli, args) => {
          calls.push([...args]);
          if (code === 0) write(proj, "box.ink");
          return { code, stdout: '{\n  "reason": "no match"\n}', stderr: "", timedOut: false };
        },
      );

    expect(await run({ name: "../box.step" }, 0)).toMatchObject({ status: 404 });
    expect(await run({ name: "notes.txt" }, 0)).toMatchObject({ status: 404 });
    expect(calls).toEqual([]);
    expect(await run({ name: "box.step" }, 1)).toEqual({
      status: 422,
      body: { error: "no match" },
    });
    const file = NodePath.join(proj, "box.ink");
    expect(await run({ name: "box.step" }, 0)).toEqual({ status: 200, body: { file } });
    expect(calls.at(-1)?.slice(0, 5)).toEqual([
      "step",
      "import",
      NodePath.join(proj, "box.step"),
      file,
      "--assembly",
    ]);
    // Once it is a model, the project counts it and a second open runs nothing.
    expect(summarizeProject(proj).stepCount).toBeUndefined();
    expect(await run({ name: "box.step" }, 0)).toMatchObject({ status: 200 });
    expect(calls).toHaveLength(2);
  });
});

describe("parseProjectRoots", () => {
  it("keeps unique absolute paths and rejects other bodies", () => {
    expect(parseProjectRoots({ roots: ["/a", "/a", "relative", 3, "/b\0x", " /c "] })).toEqual([
      "/a",
      "/c",
    ]);
    expect(parseProjectRoots({ roots: "nope" })).toBeNull();
    expect(parseProjectRoots(null)).toBeNull();
  });
});

describe("describeFromReadme", () => {
  it("takes the first sentence, drops parentheticals and markdown, cuts at a clause", () => {
    expect(
      describeFromReadme(
        "# Limestone\n\nCitrus Circuits' 2026 robot from 1678's own CAD release (Onshape\n`1678-26c-0000 CAD Release`), part for part, each at its placement. Mm.\n",
      ),
    ).toBe(
      "Citrus Circuits' 2026 robot from 1678's own CAD release, part for part, each at its placement.",
    );
    expect(
      describeFromReadme(
        "# CoreXY\n\nA CoreXY XY stage on a 400 x 460 mm 2020 frame: MGN12 rails.\n",
      ),
    ).toBe("A CoreXY XY stage on a 400 × 460 mm 2020 frame.");
    expect(
      describeFromReadme("# Gearhead\n\nA 6:1 planetary stage on a **NEMA 23** stepper.\n"),
    ).toBe("A 6:1 planetary stage on a NEMA 23 stepper.");
    expect(describeFromReadme("# Walker\n\nTheo Jansen's linkage at 2.5 times, twelve legs.")).toBe(
      "Theo Jansen's linkage at 2.5 times, twelve legs.",
    );
  });

  it("skips a showcase's open-and-play instruction for the sentence that describes it", () => {
    expect(
      describeFromReadme(
        "# Optical chopper\n\nOpen [the chopper](oshcut-chopper.ink) in Ink Build and press Play. A\n132 mm timing wheel turns once in five seconds. Twelve holes pass the beam.\n",
      ),
    ).toBe("A 132 mm timing wheel turns once in five seconds.");
    expect(describeFromReadme("# Stage\n\nOpen the stage and press Play.\n")).toBe(
      "Open the stage and press Play.",
    );
    expect(
      describeFromReadme("# Bracket\n\nOpen-frame bracket for a 2020 rail. Two bolts.\n"),
    ).toBe("Open-frame bracket for a 2020 rail.");
  });

  it("caps long lines at a word with an ellipsis", () => {
    const line = describeFromReadme(`# X\n\n${"word ".repeat(60)}end.`)!;
    expect(line.length).toBeLessThanOrEqual(110);
    expect(line.endsWith("…")).toBe(true);
    expect(describeFromReadme("# Only a title\n")).toBeNull();
  });
});

describe("starter examples", () => {
  it("keeps the OSH Cut projects first in the packaged gallery with their guides and no quote files", () => {
    const source = makeTempDir();
    const catalog = makeTempDir();
    const ids = [...oshcutStarters];
    expect(ids.slice(0, 2)).toEqual(["oshcut-chopper", "oshcut-inspection-arm"]);
    for (const id of ids) {
      write(source, `assemblies/${id}/${id}.ink`);
      write(source, `assemblies/${id}/README.md`, `# ${id}\n\nFolded aluminum.\n`);
      write(source, `assemblies/${id}/order-packet.json`, "{}");
      write(source, `assemblies/${id}/repros/quote.json`, "{}");
    }
    write(source, `assemblies/${ids[0]}/renders/hero-iso.png`, "PNG");
    write(source, "assemblies/pan-tilt-gimbal/pan-tilt-gimbal.ink");
    write(
      source,
      "assemblies/pan-tilt-gimbal/README.md",
      "# Pan-tilt gimbal\n\nA two-axis, direct-drive pan-tilt head for a depth camera.\n",
    );
    write(source, "assemblies/pan-tilt-gimbal/preview.png", "PNG");
    copyCatalogLightweight(source, catalog);
    const examples = listStarterExamples({
      engineExamples: [],
      exampleDirs: [NodePath.join(catalog, "assemblies")],
    });
    expect(examples.map((example) => example.id)).toEqual([...ids, "pan-tilt-gimbal"]);
    // The portable app opens this starter first, so its card keeps the README's name and line.
    expect(examples.at(-1)).toMatchObject({
      name: "Pan-tilt gimbal",
      description: "A two-axis, direct-drive pan-tilt head for a depth camera.",
    });
    expect(
      NodeFS.readdirSync(NodePath.join(catalog, "assemblies", "pan-tilt-gimbal")).toSorted(),
    ).toEqual(["README.md", "pan-tilt-gimbal.ink"]);
    // A guide keeps the picture it shows; a folder with nothing to ship is left out.
    for (const [index, example] of examples.slice(0, ids.length).entries()) {
      expect(example.description).toBe("Folded aluminum.");
      expect(NodeFS.readdirSync(example.dirPath).toSorted()).toEqual([
        "README.md",
        `${example.id}.ink`,
        ...(index === 0 ? ["renders"] : []),
      ]);
    }
  });

  const makeExamples = () => {
    const root = makeTempDir();
    const assemblies = NodePath.join(root, "catalog", "assemblies");
    write(assemblies, "corexy/demo.ink");
    write(
      assemblies,
      "corexy/README.md",
      "# CoreXY gantry\n\nA CoreXY XY stage on a 2020 frame: rails.\n",
    );
    write(assemblies, "frc-limestone/demo.ink");
    write(assemblies, "frc-limestone/README.md", "# Limestone\n\nA robot.\n");
    write(assemblies, "zeta-widget/zeta.ink");
    write(assemblies, "no-entry/notes.txt");
    write(assemblies, ".hidden/demo.ink");
    const electronics = NodePath.join(root, "electronics", "examples");
    write(electronics, "bench-fan-station/bench-fan-station.ink");
    write(
      electronics,
      "bench-fan-station/bench-fan-station-assembly.md",
      "# Smart Bench Fan (ESP32) — Breadboard Topper Assembly Sheet\n",
    );
    return { root, assemblies, electronics };
  };

  it("resolves example folders from INK_PATH and orders flagships first", () => {
    const { root, assemblies, electronics } = makeExamples();
    const dirs = resolveExampleDirs({
      env: { INK_PATH: NodePath.join(root, "catalog") },
      near: [],
      inkCli: null,
      homeDir: makeTempDir(),
    });
    expect(dirs).toEqual([assemblies, electronics]);

    const examples = listStarterExamples({ engineExamples: [], exampleDirs: dirs });
    expect(examples.map((example) => example.id)).toEqual([
      "frc-limestone",
      "corexy",
      "bench-fan-station",
      "zeta-widget",
    ]);
    expect(examples[1]).toEqual({
      id: "corexy",
      name: "CoreXY gantry",
      description: "A CoreXY XY stage on a 2020 frame.",
      modelPath: NodePath.join(assemblies, "corexy", "demo.ink"),
      dirPath: NodePath.join(assemblies, "corexy"),
    });
    expect(examples[2]).toMatchObject({
      name: "Smart bench fan",
      description: "Breadboard topper assembly.",
    });
    expect(examples[3]).toMatchObject({ name: "Zeta widget", description: null });
  });

  it("opens Kestrel at its live harness, ahead of Limestone", () => {
    const { assemblies } = makeExamples();
    for (const file of ["boards", "bought-harness", "connectors", "harness"])
      write(assemblies, `avionics-harness/${file}.ink`);
    write(assemblies, "avionics-harness/README.md", "# Kestrel\n\nA camera pod on three cables.\n");
    const examples = listStarterExamples({ engineExamples: [], exampleDirs: [assemblies] });
    expect(examples.map((example) => example.id).slice(0, 2)).toEqual([
      "avionics-harness",
      "frc-limestone",
    ]);
    expect(examples[0]).toMatchObject({
      name: "Kestrel",
      modelPath: NodePath.join(assemblies, "avionics-harness", "harness.ink"),
    });
  });

  it("finds a checkout's examples walking up from a project inside it", () => {
    const { root, assemblies } = makeExamples();
    const dirs = resolveExampleDirs({
      env: {},
      near: [NodePath.join(root, "catalog", "assemblies", "corexy")],
      inkCli: null,
      homeDir: makeTempDir(),
    });
    expect(dirs[0]).toBe(assemblies);
  });

  it("uses the engine's entry file when it names one, once per id", () => {
    const { assemblies } = makeExamples();
    const zeta = write(assemblies, "zeta-widget/main.ink");
    const examples = listStarterExamples({
      engineExamples: [
        { name: "Zeta", path: zeta },
        { name: "Missing", path: NodePath.join(assemblies, "gone/demo.ink") },
        { name: "Relative", path: "corexy/demo.ink" },
      ],
      exampleDirs: [assemblies],
    });
    expect(examples.find((example) => example.id === "zeta-widget")?.modelPath).toBe(zeta);
    expect(examples.filter((example) => example.id === "zeta-widget")).toHaveLength(1);
    expect(examples.some((example) => example.id === "gone")).toBe(false);
  });

  it("parses the engine's /examples body", () => {
    expect(
      parseEngineExamples(JSON.stringify({ examples: [{ name: "A", path: "/a/demo.ink" }, {}] })),
    ).toEqual([{ name: "A", path: "/a/demo.ink" }]);
    expect(parseEngineExamples("[]")).toEqual([]);
    expect(parseEngineExamples("not json")).toEqual([]);
  });

  it("keeps an opened AppImage starter usable across mounts without copying the parts library", () => {
    const state = makeTempDir();
    const external = makeTempDir();
    write(external, "personal/demo.ink");
    const mount = (hash: string) => {
      const appDir = makeTempDir();
      const ink = NodePath.join(appDir, "resources", "ink");
      const assemblies = NodePath.join(ink, "catalog", "assemblies");
      write(ink, "release.json", JSON.stringify({ catalog: { sha256: hash } }));
      write(assemblies, "gimbal/gimbal.ink", '(import "../../parts/shaft.ink")');
      const sources = listStarterExamples({
        engineExamples: [],
        exampleDirs: [assemblies, external],
      });
      expect(bundledStarterExamples(sources, state, {})).toBe(sources);
      const examples = bundledStarterExamples(sources, state, {
        APPIMAGE: "/Ink.AppImage",
        APPDIR: appDir,
      });
      expect(examples.find((e) => e.id === "personal")?.dirPath).toBe(
        NodePath.join(external, "personal"),
      );
      NodeFS.rmSync(appDir, { recursive: true });
      return examples.find((e) => e.id === "gimbal")!;
    };
    const opened = mount("a".repeat(64));
    expect(summarizeProject(opened.dirPath).primaryModelPath).toBe(opened.modelPath);
    expect(NodeFS.readFileSync(opened.modelPath, "utf8")).toBe('(import "parts/shaft.ink")');
    NodeFS.writeFileSync(opened.modelPath, "; local edit");
    expect(mount("a".repeat(64))).toEqual(opened);
    expect(mount("b".repeat(64)).dirPath).not.toBe(opened.dirPath);
    expect(NodeFS.readFileSync(opened.modelPath, "utf8")).toBe("; local edit");
  });

  it("rides out a briefly locked copy and leaves out only an example that cannot be copied", () => {
    const ink = NodePath.join(makeTempDir(), "resources", "ink");
    const catalog = NodePath.join(ink, "catalog");
    const hash = "d".repeat(64);
    write(ink, "release.json", JSON.stringify({ catalog: { sha256: hash } }));
    write(catalog, "assemblies/frc-limestone/demo.ink", "(body limestone)");
    write(catalog, "assemblies/pan-tilt-gimbal/gimbal.ink", "(body gimbal)");
    const userDir = makeTempDir();
    write(userDir, "personal/demo.ink");
    const sources = listStarterExamples({
      engineExamples: [],
      exampleDirs: [NodePath.join(catalog, "assemblies"), userDir],
    });
    const env = { INK_PATH: catalog };
    const state = makeTempDir();
    const fsError = (code: string) => Object.assign(new Error(code), { code });
    // Antivirus holds the Limestone copy for two tries; the gimbal's stays locked throughout.
    let limestoneTries = 0;
    const waits: number[] = [];
    const skipped: string[] = [];
    const listed = bundledStarterExamples(sources, state, env, "win32", {
      rename: (from, to) => {
        if (to.endsWith("pan-tilt-gimbal")) throw fsError("EBUSY");
        if (++limestoneTries <= 2) throw fsError("EPERM");
        NodeFS.renameSync(from, to);
      },
      sleep: (ms) => waits.push(ms),
      skipped: (example, error) => skipped.push(`${example.id} ${(error as Error).message}`),
    });
    expect(listed.map((example) => example.id).toSorted()).toEqual(["frc-limestone", "personal"]);
    expect(limestoneTries).toBe(3);
    expect(skipped).toEqual(["pan-tilt-gimbal EBUSY"]);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeLessThan(2000);
    const limestone = listed.find((example) => example.id === "frc-limestone")!;
    expect(NodeFS.readFileSync(limestone.modelPath, "utf8")).toBe("(body limestone)");
    // No half copy is left behind, and the next listing copies what was skipped.
    expect(
      NodeFS.readdirSync(NodePath.join(state, "ink-starters", hash)).filter((name) =>
        name.startsWith(".copy-"),
      ),
    ).toEqual([]);
    const again = bundledStarterExamples(sources, state, env, "win32");
    expect(again.map((example) => example.id).toSorted()).toEqual([
      "frc-limestone",
      "pan-tilt-gimbal",
      "personal",
    ]);
  });

  // Each installer puts the runtime somewhere the next update or the OS owns.
  it.each([
    ["win32", ["AppData", "Local", "Programs", "Ink Build", "resources"], ";"],
    ["darwin", ["Applications", "Ink Build.app", "Contents", "Resources"], ":"],
    ["linux", ["opt", "Ink Build", "resources"], ":"],
  ] as const)(
    "never lists a bundled example inside the installed app on %s",
    (platform, install, delimiter) => {
      const resources = NodePath.join(makeTempDir(), ...install);
      const ink = NodePath.join(resources, "ink");
      const catalog = NodePath.join(ink, "catalog");
      const hash = "c".repeat(64);
      write(ink, "release.json", JSON.stringify({ catalog: { sha256: hash } }));
      write(catalog, "assemblies/frc-limestone/demo.ink", '(import "../../parts/wheel.ink")');
      write(catalog, "assemblies/frc-limestone/subsystems/arm.ink", "(body arm)");
      write(ink, "electronics/examples/bench-fan-station/bench-fan-station.ink", "(body fan)");
      const userDir = makeTempDir();
      write(userDir, "personal/demo.ink");
      const env = { INK_PATH: ["/elsewhere/catalog", catalog].join(delimiter) };
      const exampleDirs = resolveExampleDirs({
        env,
        near: [],
        inkCli: null,
        homeDir: makeTempDir(),
        delimiter,
        packaged: true,
      });
      const sources = listStarterExamples({
        engineExamples: [],
        exampleDirs: [...exampleDirs, userDir],
      });
      expect(sources.map((example) => example.id).toSorted()).toEqual([
        "bench-fan-station",
        "frc-limestone",
        "personal",
      ]);

      const state = makeTempDir();
      const listed = bundledStarterExamples(sources, state, env, platform);
      for (const example of listed) {
        if (example.id === "personal") {
          expect(example.dirPath).toBe(NodePath.join(userDir, "personal"));
          continue;
        }
        expect(example.dirPath).toBe(NodePath.join(state, "ink-starters", hash, example.id));
        expect(NodePath.relative(resources, example.dirPath).startsWith("..")).toBe(true);
        expect(NodePath.relative(example.dirPath, example.modelPath).startsWith("..")).toBe(false);
        expect(NodeFS.existsSync(example.modelPath)).toBe(true);
      }
      const limestone = listed.find((example) => example.id === "frc-limestone")!;
      expect(limestone.modelPath).toBe(NodePath.join(limestone.dirPath, "demo.ink"));
      expect(NodeFS.readFileSync(limestone.modelPath, "utf8")).toBe('(import "parts/wheel.ink")');
      expect(
        NodeFS.readFileSync(NodePath.join(limestone.dirPath, "subsystems", "arm.ink"), "utf8"),
      ).toBe("(body arm)");

      // An edit to the copy survives the next listing; the bundled original is never written.
      NodeFS.writeFileSync(limestone.modelPath, "; my edit");
      expect(bundledStarterExamples(sources, state, env, platform)).toEqual(listed);
      expect(NodeFS.readFileSync(limestone.modelPath, "utf8")).toBe("; my edit");
      expect(
        NodeFS.readFileSync(
          NodePath.join(catalog, "assemblies", "frc-limestone", "demo.ink"),
          "utf8",
        ),
      ).toBe('(import "../../parts/wheel.ink")');
    },
  );

  it("browses a developer checkout in the home folder only when not packaged", () => {
    const home = makeTempDir();
    const checkout = NodePath.join(
      home,
      "Projects",
      "miracleworks",
      "ink",
      "catalog",
      "assemblies",
    );
    write(checkout, "corexy/demo.ink");
    const dirs = (packaged: boolean) =>
      resolveExampleDirs({ env: {}, near: [], inkCli: null, homeDir: home, packaged });
    expect(dirs(false)).toEqual([checkout]);
    expect(dirs(true)).toEqual([]);
  });

  it.live("commits and syncs copied print models without their generated siblings", () =>
    Effect.gen(function* () {
      const { assemblies } = makeExamples();
      const models = ["prints/cradle.ink", "lib/sweeps/yaw/set/pose.INK", "exports/set/base.ink"];
      const outputs = [
        "prints/cradle.stl",
        "lib/sweeps/yaw/set/frame.png",
        "exports/set/base.step",
      ];
      for (const path of [...models, ...outputs]) write(assemblies, `corexy/${path}`, "part");
      const parent = makeTempDir();
      const examples = listStarterExamples({ engineExamples: [], exampleDirs: [assemblies] });
      yield* copyExampleToProject({ exampleId: "corexy", parentDir: parent }, examples, "/home");
      const root = NodePath.join(parent, "corexy-gantry");
      yield* projectGitSettled(root);
      const committed = gitOutput(root, ["ls-tree", "-r", "--name-only", "HEAD"]).split("\n");
      const scan = yield* Effect.promise(() => scanFolder(root));
      for (const path of models) {
        expect(committed).toContain(path);
        expect(scan.files[path]).toBe("part");
      }
      for (const path of outputs) {
        expect(committed).not.toContain(path);
        expect(scan.files[path]).toBeUndefined();
      }
      expect(gitOutput(root, ["status", "--porcelain"])).toBe("");

      // An older default is indistinguishable from a user's explicit folder exclusion.
      NodeFS.appendFileSync(NodePath.join(root, ".gitignore"), "prints/\n");
      const ignored = yield* Effect.promise(() => scanFolder(root));
      expect(ignored.excluded).toContain("prints");
      expect(ignored.files["prints/cradle.ink"]).toBeUndefined();
    }).pipe(Effect.provide(inkTestProcessRunnerLayer)),
  );

  it.live("copies an example by id into a fresh, auto-suffixed folder", () =>
    Effect.gen(function* () {
      const { assemblies } = makeExamples();
      write(assemblies, "corexy/custom/plate.ink", "(body plate)");
      write(assemblies, "corexy/reference/sheet.png", "PNG");
      write(assemblies, "corexy/.git/HEAD", "ref");
      write(assemblies, "corexy/node_modules/x.js");
      NodeFS.symlinkSync("custom/plate.ink", NodePath.join(assemblies, "corexy/alias.ink"));
      NodeFS.symlinkSync(makeTempDir(), NodePath.join(assemblies, "corexy/foreign"), "junction");
      const examples = listStarterExamples({ engineExamples: [], exampleDirs: [assemblies] });
      const parent = makeTempDir();

      const first = yield* copyExampleToProject(
        { exampleId: "corexy", parentDir: parent },
        examples,
        "/home",
      );
      const firstPath = NodePath.join(parent, "corexy-gantry");
      yield* projectGitSettled(firstPath);
      expect(first).toEqual({
        status: 200,
        body: {
          path: firstPath,
          name: "CoreXY gantry",
          primaryModelPath: NodePath.join(firstPath, "demo.ink"),
        },
      });
      expect(NodeFS.existsSync(NodePath.join(firstPath, "custom", "plate.ink"))).toBe(true);
      expect(NodeFS.existsSync(NodePath.join(firstPath, "node_modules"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(firstPath, "foreign"))).toBe(false);
      expect(NodeFS.lstatSync(NodePath.join(firstPath, "alias.ink")).isFile()).toBe(true);
      // A starter example with aerospace blueprints keeps them under reference/ on copy.
      expect(NodeFS.existsSync(NodePath.join(firstPath, "reference", "sheet.png"))).toBe(true);
      // Source `.git` is never copied; instead, a fresh Git repo with an initial commit is initialized.
      expect(NodeFS.readFileSync(NodePath.join(firstPath, ".git", "HEAD"), "utf8").trim()).not.toBe(
        "ref",
      );
      expect(NodeFS.existsSync(NodePath.join(firstPath, ".gitignore"))).toBe(true);
      expect(gitOutput(firstPath, ["log", "-1", "--pretty=%s"])).toBe("Initial Ink project");
      expect(gitOutput(firstPath, ["status", "--porcelain"])).toBe("");

      const second = yield* copyExampleToProject(
        { exampleId: "corexy", name: "CoreXY gantry", parentDir: parent },
        examples,
        "/home",
      );
      expect((second.body as { path: string }).path).toBe(NodePath.join(parent, "corexy-gantry-2"));
      yield* projectGitSettled();
    }).pipe(Effect.provide(inkTestProcessRunnerLayer)),
  );

  it.live(
    "opens every shipped example's copy on the model its card names, whatever it is called",
    () =>
      Effect.gen(function* () {
        const near = NodePath.resolve(import.meta.dirname, "../../../../..");
        const exampleDirs = ["catalog/assemblies", "electronics/examples"].map((dir) =>
          NodePath.join(near, dir),
        );
        const shipped = listStarterExamples({ engineExamples: [], exampleDirs });
        expect(shipped.length).toBeGreaterThan(20);
        const parentDir = makeTempDir();
        for (const { id } of shipped) {
          for (const name of [undefined, "Another name"]) {
            const { body } = yield* copyExampleToProject(
              { exampleId: id, name, parentDir },
              shipped,
              "/home",
              {
                gitBin: "false",
              },
            );
            const { path, primaryModelPath } = body as { path: string; primaryModelPath: string };
            expect(summarizeProject(path).primaryModelPath).toBe(primaryModelPath);
          }
        }
        yield* projectGitSettled();
      }).pipe(Effect.provide(inkTestProcessRunnerLayer)),
  );

  it.live("never copies anything but a listed example", () =>
    Effect.gen(function* () {
      const examples: StarterExample[] = [];
      expect(
        (yield* copyExampleToProject({ exampleId: "../../etc" }, examples, "/home")).status,
      ).toBe(404);
    }).pipe(Effect.provide(inkTestProcessRunnerLayer)),
  );

  it.live("rewrites catalog part imports to INK_PATH and bundles external helper libraries", () =>
    Effect.gen(function* () {
      const { root, assemblies, electronics } = makeExamples();
      write(
        assemblies,
        "corexy/demo.ink",
        '(import "../../parts/extrusion/HFS5-2020-300.ink" as beam)\n(def d (read-json "../../parts/extrusion/HFS5.json"))\n(import "common.ink")\n',
      );
      write(assemblies, "corexy/sweeps/test.ink", '(import "../common.ink")\n');
      write(
        root,
        "electronics/lib/breadboard-topper.ink",
        '(import "../../catalog/parts/electronics/TACT.ink" as btn)\n',
      );
      write(
        electronics,
        "bench-fan-station/bench-fan-station.ink",
        '(import "../../lib/breadboard-topper.ink")\n(import "../../../catalog/parts/board/ESP32.ink" as esp)\n',
      );
      const examples = listStarterExamples({
        engineExamples: [],
        exampleDirs: [assemblies, electronics],
      });
      const parent = makeTempDir();

      const corexy = yield* copyExampleToProject(
        { exampleId: "corexy", name: "My CoreXY", parentDir: parent },
        examples,
        "/home",
      );
      expect(corexy.status).toBe(200);
      const corexyPath = (corexy.body as { path: string }).path;
      expect(NodeFS.readFileSync(NodePath.join(corexyPath, "demo.ink"), "utf8")).toBe(
        '(import "parts/extrusion/HFS5-2020-300.ink" as beam)\n(def d (read-json "parts/extrusion/HFS5.json"))\n(import "common.ink")\n',
      );
      expect(NodeFS.readFileSync(NodePath.join(corexyPath, "sweeps", "test.ink"), "utf8")).toBe(
        '(import "../common.ink")\n',
      );

      const fan = yield* copyExampleToProject(
        { exampleId: "bench-fan-station", name: "My Fan", parentDir: parent },
        examples,
        "/home",
      );
      expect(fan.status).toBe(200);
      const fanPath = (fan.body as { path: string }).path;
      expect(NodeFS.readFileSync(NodePath.join(fanPath, "bench-fan-station.ink"), "utf8")).toBe(
        '(import "lib/breadboard-topper.ink")\n(import "parts/board/ESP32.ink" as esp)\n',
      );
      expect(
        NodeFS.readFileSync(NodePath.join(fanPath, "lib", "breadboard-topper.ink"), "utf8"),
      ).toBe('(import "parts/electronics/TACT.ink" as btn)\n');
      yield* projectGitSettled();
    }).pipe(Effect.provide(inkTestProcessRunnerLayer)),
  );
});

describe("auto-discovery of managed projects", () => {
  it.live(
    "discovers Ink-created, git-cloned, and externally dropped projects while skipping dotfiles and deduplicating symlinks",
    () =>
      Effect.gen(function* () {
        const managedDir = makeTempDir();

        // 1. Created via Ink Build (git-backed, no models yet).
        const created = yield* createProjectFolder({ name: "Rover Chassis" }, managedDir, {
          env: { INK_PROJECTS_DIR: managedDir },
        });
        expect(created.status).toBe(200);
        yield* projectGitSettled();

        // 2. Externally dropped folder with a .ink model + README title (no .git).
        const dropped = NodePath.join(managedDir, "desk-lamp");
        write(dropped, "lamp.ink", "(assembly lamp)");
        write(dropped, "README.md", "# Articulated Desk Lamp\n");

        // 3. Externally cloned Git repo (has .git, no .ink files yet).
        const cloned = NodePath.join(managedDir, "cloned-claw");
        NodeFS.mkdirSync(cloned, { recursive: true });
        write(cloned, "notes.txt", "todo");
        expect(yield* initializeProjectGitRepo(cloned)).toBe(true);

        // 4. Hidden dotfile dir, plain file, and empty non-project dir should all be skipped.
        write(managedDir, ".hidden-bot/demo.ink", "(assembly hidden)");
        write(managedDir, "stray-file.txt", "hello");
        NodeFS.mkdirSync(NodePath.join(managedDir, "empty-scratch"));

        // 5. Symlink pointing to an already-discovered project should be deduplicated by canonical path.
        NodeFS.symlinkSync(dropped, NodePath.join(managedDir, "z-lamp-link"));

        const discovered = discoverManagedProjects(managedDir);
        expect(discovered.map((project) => NodePath.basename(project.root)).toSorted()).toEqual([
          "cloned-claw",
          "desk-lamp",
          "rover-chassis",
        ]);

        const lampEntry = discovered.find((project) => project.root === dropped);
        expect(lampEntry).toMatchObject({
          title: "Articulated Desk Lamp",
          canonicalRoot: NodeFS.realpathSync(dropped),
          managed: true,
          hasGit: false,
          modelCount: 1,
          primaryModelPath: NodePath.join(dropped, "lamp.ink"),
        });

        const roverEntry = discovered.find(
          (project) => NodePath.basename(project.root) === "rover-chassis",
        );
        expect(roverEntry).toMatchObject({
          title: "Rover chassis",
          managed: true,
          hasGit: true,
          modelCount: 0,
        });
      }).pipe(Effect.provide(inkTestProcessRunnerLayer)),
  );

  it("returns an empty list when the managed folder does not exist yet", () => {
    const missing = NodePath.join(makeTempDir(), "does-not-exist");
    expect(discoverManagedProjects(missing)).toEqual([]);
  });

  it("validates reveal paths safely", () => {
    const abs = NodePath.resolve("/tmp/my-project");
    expect(parseRevealPath({ path: `  ${abs}  ` })).toEqual({ path: abs });
    expect(parseRevealPath({ path: "relative/path" })).toBeNull();
    expect(parseRevealPath({ path: "/bad\0path" })).toBeNull();
    expect(parseRevealPath(null)).toBeNull();
  });
});
