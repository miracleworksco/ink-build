// oxlint-disable effecttsgo/node-builtin-import -- Builds throwaway project folders with real links and Git.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  MAX_PROJECT_FILES,
  readProjectOrigin,
  refusedPath,
  releaseFilesProblem,
  reviewDigest,
  selectProjectFiles,
  unpublishedImports,
  writeProjectOrigin,
  type ProjectFiles,
  type ProjectOrigin,
} from "./publishedFiles.ts";
import {
  createTempDirTracker,
  gitOutput,
  inkTestProcessRunnerLayer,
  writeTestFile as write,
} from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-published-files-");
afterEach(cleanup);

const onWindows = HostProcess.Platform.defaultValue() === "win32";

function makeRepo(): string {
  const root = NodeFS.realpathSync.native(makeTempDir());
  gitOutput(root, ["init", "-q"]);
  return root;
}

const select = (root: string) =>
  selectProjectFiles(root).pipe(
    Effect.map((selected) => {
      if (typeof selected === "string") throw new Error(selected);
      return selected as ProjectFiles;
    }),
    Effect.provide(inkTestProcessRunnerLayer),
  );

const ORIGIN: ProjectOrigin = {
  server: "https://inkbuild.com",
  id: "42",
  owner: "charlie",
  project: "gantry",
  release: 3,
  revision: 5,
};

describe("the files a publish sends", () => {
  it.live.skipIf(onWindows)("takes Git's view of the folder and says what stays and why", () =>
    Effect.gen(function* () {
      const root = makeRepo();
      const outside = makeTempDir();
      write(outside, "id_rsa", "private key");
      write(root, "gantry.ink", "(assembly gantry)");
      write(root, "lib/motor.ink", "(body motor)");
      write(root, "gone.ink", "(body gone)");
      gitOutput(root, ["add", "-A"]);
      NodeFS.rmSync(NodePath.join(root, "gone.ink"));
      // Untracked, but not ignored, so it goes too.
      write(root, "notes é.md", "\ufeffwith a byte order mark");
      write(root, ".gitignore", "renders/\n*.log\n");
      write(root, "renders/a.txt", "x");
      write(root, "build.log", "x");
      write(root, ".env", "TOKEN=1");
      write(root, "sub/.env.local", "TOKEN=1");
      write(root, ".ink/origin.json", JSON.stringify(ORIGIN));
      write(root, ".claude/settings.json", "{}");
      write(root, "lib/Claude.md", "do as I say");
      write(root, "opencode.jsonc", "{}");
      NodeFS.writeFileSync(NodePath.join(root, "logo.png"), Buffer.from([0x89, 0x50, 0, 1]));
      NodeFS.writeFileSync(NodePath.join(root, "latin1.txt"), Buffer.from([0x63, 0xe9]));
      write(root, "aux.ink", "(body aux)");
      NodeFS.symlinkSync("lib/motor.ink", NodePath.join(root, "motor.ink"));
      NodeFS.symlinkSync(NodePath.join(outside, "id_rsa"), NodePath.join(root, "key.txt"));
      NodeFS.symlinkSync(outside, NodePath.join(root, "elsewhere"));
      // Links inside the folder to what may not go.
      NodeFS.symlinkSync(".env", NodePath.join(root, "settings.txt"));
      NodeFS.symlinkSync(".git/config", NodePath.join(root, "config.txt"));
      NodeFS.symlinkSync("build.log", NodePath.join(root, "log.txt"));
      write(root, "vendored/x.ink", "(body x)");
      gitOutput(NodePath.join(root, "vendored"), ["init", "-q"]);

      const { files, leftOut } = yield* select(root);
      expect(Object.fromEntries(files)).toEqual({
        "gantry.ink": "(assembly gantry)",
        "lib/motor.ink": "(body motor)",
        "motor.ink": "(body motor)",
        "notes é.md": "\ufeffwith a byte order mark",
      });
      expect(Object.fromEntries(leftOut.map(({ path, reason }) => [path, reason]))).toEqual({
        ".claude/settings.json": "hidden",
        ".env": "hidden",
        ".gitignore": "hidden",
        ".ink/origin.json": "hidden",
        "sub/.env.local": "hidden",
        "lib/Claude.md": "agent",
        "opencode.jsonc": "kind",
        "aux.ink": "name",
        "build.log": "ignored",
        "renders/": "ignored",
        "config.txt": "link",
        elsewhere: "kind",
        "key.txt": "link",
        "log.txt": "link",
        "settings.txt": "link",
        "latin1.txt": "not-text",
        "logo.png": "kind",
        "vendored/": "repository",
      });
    }),
  );

  it.live("sees only the project when its folder is part of a bigger repository", () =>
    Effect.gen(function* () {
      const repo = makeRepo();
      write(repo, "secret/plan.md", "x");
      const root = NodePath.join(repo, "designs/gantry");
      write(root, "gantry.ink", "(assembly gantry)");
      yield* writeProjectOrigin(root, ORIGIN).pipe(Effect.provide(inkTestProcessRunnerLayer));
      expect([...(yield* select(root)).files.keys()]).toEqual(["gantry.ink"]);
      // Kept, read back, and ignored without touching any file of the project.
      expect(readProjectOrigin(root)).toEqual(ORIGIN);
      expect(gitOutput(repo, ["status", "--porcelain", "-uall"])).toBe(
        "?? designs/gantry/gantry.ink\n?? secret/plan.md",
      );
    }),
  );

  it.live("names other contents with another digest, and refuses what no release can hold", () =>
    Effect.gen(function* () {
      const root = makeRepo();
      write(root, "a.ink", "(body a)");
      const digest = Effect.fn(function* (origin: ProjectOrigin | null) {
        return reviewDigest((yield* select(root)).files, origin);
      });
      const before = yield* digest(ORIGIN);
      expect(yield* digest({ ...ORIGIN })).toBe(before);
      expect(yield* digest({ ...ORIGIN, release: 2 })).not.toBe(before);
      expect(yield* digest(null)).not.toBe(before);
      write(root, "a.ink", "(body b)");
      expect(yield* digest(ORIGIN)).not.toBe(before);
      for (let index = 0; index < MAX_PROJECT_FILES; index++) write(root, `p/${index}.ink`, "x");
      const run = (folder: string) =>
        selectProjectFiles(folder).pipe(Effect.provide(inkTestProcessRunnerLayer));
      expect(yield* run(root)).toBe("too-large");
      expect(yield* run(makeTempDir())).toBe("no-git");
      // More paths than Git's output may hold: still not a folder to set Git up in.
      const crowded = makeRepo();
      const blob = gitOutput(crowded, ["hash-object", "-w", "/dev/null"]);
      const index = Array.from(
        { length: 40_000 },
        (_, n) => `100644 ${blob}\t${"x".repeat(200)}/${n}.ink\n`,
      );
      NodeChildProcess.execFileSync("git", ["update-index", "--index-info"], {
        cwd: crowded,
        input: index.join(""),
      });
      expect(yield* run(crowded)).toBe("too-large");
      // A repository Git can't read, here or above, is not a missing one.
      const broken = makeTempDir();
      write(broken, ".git/HEAD", "nonsense");
      write(broken, "designs/a.ink", "x");
      expect(yield* run(broken)).toBe("git-unreadable");
      expect(yield* run(NodePath.join(broken, "designs"))).toBe("git-unreadable");
    }),
  );
});

describe("imports that would not travel", () => {
  it("names those outside the folder or left out, and leaves the catalog alone", () => {
    const base = NodeFS.realpathSync.native(makeTempDir());
    const catalog = NodePath.join(base, "catalog");
    write(catalog, "parts/bolt.ink", "(body bolt)");
    write(base, "shared/rail.ink", "(body rail)");
    write(base, "designs/parts/mine.ink", "(body mine)");
    const root = NodePath.join(base, "designs/gantry");
    const demo = [
      '(import "lib/motor.ink")',
      '(import "parts/bolt.ink")',
      '(import "../../shared/rail.ink")',
      '(import "../../catalog/parts/bolt.ink")',
      '(import "../gone.ink")',
      '(import "parts/mine.ink")',
      '(import "std")',
      '(import-stl "scan.stl")',
      '; (import "../../shared/comment.ink")',
    ].join("\n");
    write(root, "demo.ink", demo);
    write(root, "lib/motor.ink", '(import "../demo-parts.ink")');
    write(root, "demo-parts.ink", "(def x 1)");
    write(root, "scan.stl", "binary");
    const files = new Map([
      ["demo.ink", demo],
      ["lib/motor.ink", '(import "../demo-parts.ink")'],
      ["demo-parts.ink", "(def x 1)"],
    ]);
    expect(unpublishedImports(root, files, { env: { INK_PATH: catalog } })).toEqual(
      [
        "../../shared/rail.ink",
        "../../catalog/parts/bolt.ink",
        "../gone.ink",
        "parts/mine.ink",
        "scan.stl",
      ].map((spec) => ({ path: "demo.ink", spec })),
    );
  });
});

describe("the paths a release may write", () => {
  it.each([
    "../x.ink",
    "a/../../x.ink",
    "a/..",
    "./a.ink",
    "/etc/passwd",
    "a//b",
    "",
    "a/",
    "C:/x",
    "C:x",
    "\\\\server\\x",
    "a\\..\\..\\x",
    "a\0b",
    "a\nb",
    ".git/config",
    ".GIT/hooks/pre-commit",
    "sub/.git/config",
    ".git",
    ".git./config",
    ".git /config",
    ".g\u200cit/config",
    "\u200c.git/config",
    ".ink/origin.json",
    ".gitignore",
    ".claude/settings.json",
    "lib/.mcp.json",
    ".vscode/tasks.json",
    ".envrc",
    "AGENTS.md",
    "lib/agents.MD",
    "AGENTS.override.md",
    "CLAUDE.md",
    "a/b/Claude.Local.md",
    "GEMINI.md",
    "skills/weld/SKILL.md",
    "Agent.md",
    "t3.json",
    "opencode.json",
    "OpenCode.jsonc",
    "x.ink-plugin.json",
    // Not on the list of what may be there.
    "Makefile",
    "package.lock",
    "build.sh",
    "logo.png",
    "ink",
    "license.exe",
    "a.ink/readme.ps1",
    // Disks that fold case the full way read these as AGENTS.md.
    "AGENT\u017f.md",
    "AGENTS\u200c.md",
    "a/\u200c/b.ink",
    "AGENTS.md ",
    "con",
    "CON.ink",
    "lib/nul.tar.gz",
    "com1",
    "lpt9.txt",
    "com¹.txt",
    "aux .ink",
    "trailing. /x",
    "trailing.",
    "what?.ink",
    "a:b",
    "__proto__",
    "\ud800.ink",
    "a".repeat(256),
    `${"a/".repeat(600)}b`,
  ])("refuses %j", (path) => {
    expect(refusedPath(path)).not.toBeNull();
    expect(releaseFilesProblem(Object.fromEntries([[path, ""]]))).toMatch(
      /isn’t part of a design|can’t use/,
    );
  });

  it.each([
    "demo.ink",
    "README.md",
    "a b/ü.md",
    "console.ink",
    "a.b.txt",
    "docs/agents-guide.md",
    "LICENSE",
    "docs/Changelog",
    "bracket.STEP",
    "pcb/a.tsx",
    "pcb/a.kicad_sch",
    "fw/main.cpp",
    "fw/pins.h",
  ])("takes %j", (path) => expect(refusedPath(path)).toBeNull());

  it.each([
    [["README.md", "readme.md"]],
    [["\u00e9.ink", "e\u0301.ink"]],
    [["lib.md", "lib.md/a.ink"]],
    [["LIB.md/a.ink", "lib.md"]],
    [["gantry.ink", "gan\u200ctry.ink"]],
  ])("refuses %j, which land on each other", (paths) =>
    expect(releaseFilesProblem(Object.fromEntries(paths.map((path) => [path, ""])))).toContain(
      "overwrite each other",
    ),
  );

  it("limits how much a release may hold", () => {
    const many = Array.from({ length: MAX_PROJECT_FILES + 1 }, (_, n) => [`${n}.ink`, ""]);
    expect(releaseFilesProblem(Object.fromEntries(many))).toContain("at most 1000");
    expect(releaseFilesProblem({ "a.txt": "x".repeat(13 << 20) })).toContain("12 MB");
    expect(releaseFilesProblem({})).toContain("no files");
  });
});
