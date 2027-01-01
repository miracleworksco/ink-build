// oxlint-disable effecttsgo/node-builtin-import -- Exercises real files, Git metadata and interrupted installs in throwaway folders.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { openedProjectRoot } from "./inkUtil.ts";
import { MAX_PROJECT_BYTES, MAX_PROJECT_FILES } from "./publishedFiles.ts";
import { applyFiles, newFolder, protectFolder, scanFolder } from "./syncFiles.ts";
import { createTempDirTracker, gitOutput, writeTestFile as write } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-sync-");
const windows = HostProcess.Platform.defaultValue() === "win32";
const read = (root: string, path: string) => NodeFS.readFileSync(NodePath.join(root, path), "utf8");
afterEach(() => {
  vi.unstubAllEnvs();
  cleanup();
});

describe("scanning a working copy", () => {
  it("round-trips models in output folders and keeps other exclusions", async () => {
    const root = makeTempDir();
    const files = {
      "lib/ExPorts/set/part.INK": "model",
      "prints/coupon.ink": "gear",
      "sweeps/yaw.ink": "pose",
    };
    for (const [path, text] of Object.entries(files)) write(root, path, text);
    for (const folder of ["target", "cache", "tmp", "node_modules", "secrets", ".hidden"]) {
      write(root, `prints/${folder}/part.ink`);
    }
    write(root, "prints/.gitignore", "local.ink");
    write(root, "prints/local.ink");
    write(root, "prints/secret.ink", "ink_project_" + "x".repeat(43));
    write(root, "prints/other/.ink/origin.json", "{}");
    write(root, "prints/other/part.ink");
    write(root, "prints/coupon.ink.txt");
    write(root, "prints/mesh.stl");
    if (!windows) NodeFS.symlinkSync("local.ink", NodePath.join(root, "prints/link.ink"));
    expect((await scanFolder(root)).files).toEqual(files);
    const copy = makeTempDir();
    await applyFiles(copy, {}, files);
    expect((await scanFolder(copy)).files).toEqual(files);
    await expect(applyFiles(root, {}, { "prints/local.ink": "cloud" })).rejects.toThrow();
  });

  it("keeps exact UTF-8 text and reports unsupported files and ignored subtrees without Git", async () => {
    const root = makeTempDir();
    vi.stubEnv("PATH", "");
    const files = { "box.ink": "(body box)\r\n", "lib/notes é.md": "\ufeffnotes", LICENSE: "" };
    for (const [path, text] of Object.entries(files)) write(root, path, text);
    write(root, ".ink/origin.json", "{}");
    write(root, ".gitignore", "local/\n*.json\n!keep.json\n");
    write(root, "lib/.gitignore", "/private.ink\n");
    write(root, "lib/private.ink", "private");
    write(root, "local/notes.md", "private");
    write(root, "tmp/output.txt", "output");
    write(root, "lib/ExPorts/body.stl");
    write(root, "node_modules/pkg/entry.ts");
    write(root, "keep.json", "{}");
    write(root, "other.json", "{}");
    write(root, ".env", "private");
    write(root, "credentials.txt", "private");
    write(root, "notes.txt", "ink_project_" + "x".repeat(43));
    write(root, "local.md", "postgres://sample:private@localhost/example");
    write(root, "AGENTS.md");
    write(root, "scan.png");
    write(root, "nul.stl", "a\0b");
    NodeFS.writeFileSync(NodePath.join(root, "bad.txt"), Buffer.from([0xc3]));
    NodeFS.truncateSync(write(root, "big.step"), MAX_PROJECT_BYTES + 1);
    write(root, "subrepo/.git/HEAD", "ref: refs/heads/main");
    write(root, "subrepo/main.ink", "private");
    expect(await scanFolder(root)).toEqual({
      files: { ...files, "keep.json": "{}" },
      branch: null,
      excluded: [
        ".env",
        ".gitignore",
        "AGENTS.md",
        "bad.txt",
        "big.step",
        "credentials.txt",
        "lib/.gitignore",
        "lib/ExPorts/body.stl",
        "lib/private.ink",
        "local",
        "local.md",
        "node_modules",
        "notes.txt",
        "nul.stl",
        "other.json",
        "scan.png",
        "subrepo",
        "tmp",
      ],
    });
  });

  it.skipIf(windows)(
    "reports links, hard links, pipes and binary files as exclusions, never deletions",
    async () => {
      const root = makeTempDir();
      const outside = makeTempDir();
      const target = write(outside, "x.ink", "private");
      NodeFS.symlinkSync(outside, NodePath.join(root, "lib"));
      await expect(scanFolder(NodePath.join(root, "lib") + NodePath.sep)).rejects.toThrow(/folder/);
      NodeFS.symlinkSync(target, NodePath.join(root, "link.ink"));
      NodeFS.linkSync(target, NodePath.join(root, "hard.ink"));
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(root, "pipe.ink")]);
      write(root, "part.stl", "\0");
      expect(await scanFolder(root)).toEqual({
        branch: null,
        files: {},
        excluded: ["hard.ink", "lib", "link.ink", "part.stl", "pipe.ink"],
      });
      for (const path of ["lib/x.ink", "link.ink", "hard.ink", "pipe.ink", "part.stl"]) {
        await expect(applyFiles(root, { [path]: "private" }, {})).rejects.toThrow();
        await expect(applyFiles(root, {}, { [path]: "cloud" })).rejects.toThrow();
      }
      expect(read(outside, "x.ink")).toBe("private");
    },
  );

  it("keeps a moved or copied project private and untouched inside another working copy", async () => {
    const root = makeTempDir();
    const inner = makeTempDir();
    await protectFolder(root);
    await protectFolder(inner);
    write(inner, "design.ink", "private");
    write(root, "lib/.ink/cache.json", "{}");
    write(root, "lib/shared.ink", "parent");
    NodeFS.cpSync(inner, NodePath.join(root, "lib/copy"), { recursive: true });
    NodeFS.renameSync(inner, NodePath.join(root, "lib/moved"));

    expect(await scanFolder(root)).toEqual({
      branch: null,
      files: { "lib/shared.ink": "parent" },
      excluded: ["lib/copy", "lib/moved"],
    });
    for (const folder of ["lib/copy", "lib/moved"]) {
      const path = folder + "/design.ink";
      const before = { [path]: "private" };
      await expect(applyFiles(root, before, { [path]: "replacement" })).rejects.toThrow();
      await expect(applyFiles(root, before, {})).rejects.toThrow();
      await expect(applyFiles(root, {}, { [folder + "/new.ink"]: "new" })).rejects.toThrow();
      expect((await scanFolder(NodePath.join(root, folder))).files).toEqual({
        "design.ink": "private",
      });
    }
  });

  it("refuses colliding names and projects over the file and serialized byte limits", async () => {
    const root = makeTempDir();
    write(root, "main.ink", "x");
    write(root, "ma\u200cin.ink", "y");
    if (NodeFS.readdirSync(root).length === 2)
      await expect(scanFolder(root)).rejects.toThrow(/collide/);
    const full = makeTempDir();
    for (let i = 0; i <= MAX_PROJECT_FILES; i++) write(full, `${i}.ink`);
    await expect(scanFolder(full)).rejects.toThrow(/1000 files/);
    // A half-applied rename in an otherwise full project can still be finished.
    const shared = Object.fromEntries(
      Array.from({ length: MAX_PROJECT_FILES - 1 }, (_, i) => [`${i + 2}.ink`, ""]),
    );
    await applyFiles(full, { ...shared, "0.ink": "" }, { ...shared, "1.ink": "" });
    expect(NodeFS.existsSync(NodePath.join(full, "0.ink"))).toBe(false);
    expect(read(full, "1.ink")).toBe("");
    await expect(
      applyFiles(makeTempDir(), {}, { "large.txt": "\n".repeat(MAX_PROJECT_BYTES / 2) }),
    ).rejects.toThrow(/12 MB/);
  });
});

describe("reserving and protecting a folder", () => {
  it("reserves an unused managed folder even if a dangling link has the first free name", () => {
    const home = makeTempDir();
    const parent = NodePath.join(home, "projects");
    vi.stubEnv("INK_PROJECTS_DIR", parent);
    const first = newFolder(home, "../Box");
    expect(first).toBe(NodePath.join(parent, "box"));
    if (!windows) NodeFS.symlinkSync("missing", first + "-2");
    const next = newFolder(home, "Box");
    expect(next).toBe(first + (windows ? "-2" : "-3"));
    expect(NodeFS.readdirSync(next)).toEqual([]);
  });

  it("confines imports, preserves a published origin and reads the surrounding repository without Git on PATH", async () => {
    const repo = NodeFS.realpathSync.native(makeTempDir());
    gitOutput(repo, ["init", "-q", "-b", "main"]);
    const root = NodePath.join(repo, "boxes", "one");
    const model = write(root, "box.ink", "body");
    write(repo, ".gitignore", "/boxes/one/local.txt\n");
    write(repo, ".git/info/exclude", "/boxes/one/mine.txt\n");
    write(root, "local.txt", "private");
    write(root, "mine.txt", "private");
    vi.stubEnv("PATH", "");
    await protectFolder(root);
    expect(openedProjectRoot(model)).toBe(root);
    expect(JSON.parse(read(root, ".ink/origin.json"))).toEqual({});
    const origin = '{"project":"box","release":3}';
    write(root, ".ink/origin.json", origin);
    await protectFolder(root);
    expect(read(root, ".ink/origin.json")).toBe(origin);
    expect(read(repo, ".git/info/exclude").match(/origin.json/g)).toHaveLength(1);
    expect(await scanFolder(root)).toEqual({
      branch: "main",
      files: { "box.ink": "body" },
      excluded: ["local.txt", "mine.txt"],
    });
    vi.unstubAllEnvs();
    expect(gitOutput(root, ["status", "--porcelain", "-uall"])).not.toContain("origin.json");
  });

  it.skipIf(windows)("never redirects metadata writes through links", async () => {
    const root = makeTempDir();
    const outside = makeTempDir();
    const marker = write(outside, "origin.json", "private");
    const metadata = NodePath.join(root, ".ink");
    NodeFS.symlinkSync(outside, metadata);
    await expect(protectFolder(root)).rejects.toThrow();
    await expect(applyFiles(root, {}, { "body.ink": "x" })).rejects.toThrow();
    NodeFS.unlinkSync(metadata);
    NodeFS.mkdirSync(metadata);
    NodeFS.symlinkSync(marker, NodePath.join(metadata, "origin.json"));
    await expect(protectFolder(root)).rejects.toThrow();
    NodeFS.unlinkSync(NodePath.join(metadata, "origin.json"));
    write(root, ".git/HEAD", "ref: refs/heads/main");
    NodeFS.symlinkSync(outside, NodePath.join(root, ".git/info"));
    await protectFolder(root);
    expect(NodeFS.readdirSync(outside)).toEqual(["origin.json"]);
    expect(read(outside, "origin.json")).toBe("private");
  });

  it("reads the checked-out branch and shared exclusions of a linked worktree without writing through its pointer", async () => {
    const root = NodeFS.realpathSync.native(makeTempDir());
    const repo = NodeFS.realpathSync.native(makeTempDir());
    const admin = NodePath.join(repo, ".git/worktrees/box");
    const pointer = write(root, ".git", "gitdir: " + admin);
    write(admin, "gitdir", pointer);
    write(admin, "commondir", "../..");
    write(admin, "HEAD", "ref: refs/heads/design");
    write(repo, ".git/info/exclude", "/local.txt\n");
    write(root, "local.txt", "private");
    await protectFolder(root);
    expect(await scanFolder(root)).toEqual({
      branch: "design",
      files: {},
      excluded: ["local.txt"],
    });
    expect(read(repo, ".git/info/exclude")).toBe("/local.txt\n");
    write(admin, "HEAD", "a".repeat(40));
    expect((await scanFolder(root)).branch).toBe("detached:" + "a".repeat(40));
  });
});

describe("applying a journaled change", () => {
  it("can replay mixed writes, deletions, case changes and both file/folder transitions", async () => {
    const root = makeTempDir();
    const before = {
      "box.ink": "old",
      "delete.ink": "",
      "Part.ink": "p",
      "CAD/axes/a.ink": "axis",
      "x.ink": "file",
      "y.ink/lib/y.ink": "nested",
    };
    const after = {
      "box.ink": "new",
      "part.ink": "p",
      "cad/axes/a.ink": "axis",
      "x.ink/b.ink": "child",
      "y.ink": "flat",
      "added/readme": "",
    };
    for (const [path, text] of Object.entries(before)) write(root, path, text);
    write(root, "notes.bin", "local");
    write(root, "box.ink", "new");
    NodeFS.unlinkSync(NodePath.join(root, "delete.ink"));
    await applyFiles(root, before, after);
    await applyFiles(root, before, after);
    expect(await scanFolder(root)).toEqual({ files: after, branch: null, excluded: ["notes.bin"] });
    expect(read(root, "notes.bin")).toBe("local");
    expect(NodeFS.readdirSync(NodePath.join(root, ".ink"))).toEqual([]);
  });

  it("preflights conflicts without clobbering edits, resurrecting deleted files or deleting unrelated contents", async () => {
    const root = makeTempDir();
    write(root, "delete.ink", "old");
    const before = { "delete.ink": "old", "part.ink": "old" };
    const after = { "part.ink": "cloud" };
    await expect(applyFiles(root, before, after)).rejects.toThrow(/part.ink/);
    write(root, "part.ink", "local");
    await expect(applyFiles(root, before, after)).rejects.toThrow(/part.ink/);
    expect(read(root, "part.ink")).toBe("local");
    expect(read(root, "delete.ink")).toBe("old");
    await expect(applyFiles(root, {}, { "part.ink/x.ink": "nested" })).rejects.toThrow();
    expect(read(root, "part.ink")).toBe("local");
    write(root, "model.ink/keep.bin", "keep");
    write(root, "model.ink/lib.ink", "local");
    await expect(
      applyFiles(root, { "model.ink/lib.ink": "local" }, { "model.ink": "file" }),
    ).rejects.toThrow();
    expect(read(root, "model.ink/keep.bin")).toBe("keep");
    expect(read(root, "model.ink/lib.ink")).toBe("local");
    write(root, ".gitignore", "private/\n");
    await expect(applyFiles(root, {}, { "private/key.txt": "cloud" })).rejects.toThrow();
    expect(NodeFS.existsSync(NodePath.join(root, "private"))).toBe(false);
  });

  it("validates both snapshots before writing anything", async () => {
    const root = makeTempDir();
    for (const path of [
      "../x.ink",
      ".ink/origin.json",
      "AGENTS.md",
      "tmp/x.ink",
      "n\u200cul.ink",
      "code.exe",
    ]) {
      await expect(applyFiles(root, {}, { "a.ink": "x", [path]: "x" })).rejects.toThrow();
      await expect(applyFiles(root, { [path]: "x" }, {})).rejects.toThrow();
    }
    await expect(applyFiles(root, {}, { "a.ink": "a", "A.ink/b.ink": "b" })).rejects.toThrow(
      /collide/,
    );
    await expect(applyFiles(root, {}, { "a.ink": "\0" })).rejects.toThrow();
    expect(NodeFS.readdirSync(root)).toEqual([]);
  });

  it("resumes after the old file was moved or after the new one was installed, preserving a subsequent edit", async () => {
    const before = { "main.ink": "local" };
    const after = { "main.ink": "cloud" };
    // This durable name also needs to survive an upgrade between the interruption and retry.
    const id = NodeCrypto.createHash("sha256")
      .update(JSON.stringify(["main.ink", "local", "cloud"]))
      .digest("hex");
    for (const stop of ["writing", "moved", "installed", "edited"]) {
      const root = makeTempDir();
      const target = write(root, "main.ink", "local");
      const staged = write(root, `.ink/sync-${id}.new`, stop === "writing" ? "cl" : "cloud");
      const original = NodePath.join(root, ".ink", "sync-" + id);
      if (stop !== "writing") NodeFS.renameSync(target, original);
      if (stop === "installed") NodeFS.linkSync(staged, target);
      if (stop === "edited") {
        write(root, "main.ink", "newer");
        await expect(applyFiles(root, before, after)).rejects.toThrow(/main.ink/);
        expect(read(root, "main.ink")).toBe("newer");
        expect(NodeFS.readFileSync(original, "utf8")).toBe("local");
      } else {
        await applyFiles(root, before, after);
        expect(read(root, "main.ink")).toBe("cloud");
        expect(NodeFS.readdirSync(NodePath.join(root, ".ink"))).toEqual([]);
      }
    }
  });
});
