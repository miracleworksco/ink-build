// oxlint-disable effecttsgo/node-builtin-import -- Fixture setup drives real fs/tar/zip to exercise the plain-Node staging helpers.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, assert, describe, it } from "@effect/vitest";

import {
  buildInkBinaryEnv,
  copyInkNotices,
  copyInkSkill,
  extractAndStageInkArchive,
  hasStepFeature,
  INK_UNIFIED_LICENSE_NOTICES,
  type InkPrebuiltTarget,
  isUnifiedInkManifest,
  readInkManifest,
  resolveBinPaths,
  stageInkBinariesFromLocalDir,
  verifyStagedInkBundle,
} from "./ink-binaries.mjs";

const TARGETS = [
  { target: "macos-aarch64", isWindows: false, ext: "" },
  { target: "linux-x86_64", isWindows: false, ext: "" },
  { target: "windows-x86_64", isWindows: true, ext: ".exe" },
] as const satisfies ReadonlyArray<{
  target: InkPrebuiltTarget;
  isWindows: boolean;
  ext: string;
}>;

const LEGACY_ONLY = ["ink-engine", "ink-step", "ink-bom", "ink-buy"] as const;

const tempRoots: string[] = [];
function makeTempRoot(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ink-binaries-test-"));
  tempRoots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempRoots.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

function write(filePath: string, content: string): void {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, content);
}

function writePlugin(pluginsDir: string, name: string, executable: string): void {
  write(
    NodePath.join(pluginsDir, `ink-${name}.ink-plugin.json`),
    JSON.stringify({ name, executable, commands: [] }),
  );
}

/** Unified source: ink + leftover legacy binaries and built-in plugin manifests to be ignored. */
function makeUnifiedSource(binDir: string, ext: string, withLeftovers = true): void {
  write(NodePath.join(binDir, `ink${ext}`), "unified-ink");
  write(
    NodePath.join(binDir, "manifest.json"),
    JSON.stringify({ tag: "test", unified: true, commit: "abc123" }),
  );
  if (!withLeftovers) return;
  for (const base of LEGACY_ONLY) write(NodePath.join(binDir, `${base}${ext}`), `stale-${base}`);
  const pluginsDir = NodePath.join(binDir, "plugins");
  for (const name of ["step", "bom", "buy", "verify", "drawing", "draw"]) {
    writePlugin(pluginsDir, name, `../ink-${name}${ext}`);
  }
}

function makeLegacySource(binDir: string, ext: string): void {
  for (const base of ["ink", ...LEGACY_ONLY])
    write(NodePath.join(binDir, `${base}${ext}`), `bin-${base}`);
  const pluginsDir = NodePath.join(binDir, "plugins");
  for (const name of ["step", "bom", "buy"]) writePlugin(pluginsDir, name, `../ink-${name}${ext}`);
  write(NodePath.join(binDir, "manifest.json"), JSON.stringify({ tag: "test" }));
}

function packArchive(
  root: string,
  target: InkPrebuiltTarget,
  isWindows: boolean,
  fill: (binDir: string) => void,
): { archivePath: string; checksumPath: string } {
  const stem = `ink-binaries-test-${target}`;
  const contentRoot = NodePath.join(root, `content-${target}`);
  fill(NodePath.join(contentRoot, stem, "bin"));
  const archivePath = NodePath.join(root, `${stem}.${isWindows ? "zip" : "tar.gz"}`);
  const res = isWindows
    ? NodeChildProcess.spawnSync("python3", ["-m", "zipfile", "-c", archivePath, stem], {
        cwd: contentRoot,
      })
    : NodeChildProcess.spawnSync("tar", ["-czf", archivePath, "-C", contentRoot, stem]);
  assert.equal(res.status, 0, String(res.stderr));
  const digest = NodeCrypto.createHash("sha256")
    .update(NodeFS.readFileSync(archivePath))
    .digest("hex");
  const checksumPath = NodePath.join(root, `${stem}.sha256`);
  NodeFS.writeFileSync(checksumPath, `${digest}  ${NodePath.basename(archivePath)}\n`);
  return { archivePath, checksumPath };
}

function binEntries(destBinDir: string): string[] {
  return NodeFS.readdirSync(destBinDir).sort();
}

function assertExecutable(filePath: string): void {
  assert.notEqual(NodeFS.statSync(filePath).mode & 0o111, 0, `${filePath} must be executable`);
}

describe("unified manifest helpers", () => {
  it("isUnifiedInkManifest only accepts unified: true", () => {
    assert.isTrue(isUnifiedInkManifest({ unified: true }));
    for (const value of [null, undefined, {}, { unified: "true" }, { unified: 1 }, "x", []]) {
      assert.isFalse(isUnifiedInkManifest(value));
    }
  });

  it("readInkManifest prefers bin/manifest.json, falls back to manifest.json, and tolerates junk", () => {
    const root = makeTempRoot();
    assert.isNull(readInkManifest(root));
    write(NodePath.join(root, "manifest.json"), JSON.stringify({ where: "root" }));
    assert.deepEqual(readInkManifest(root), { where: "root" });
    write(NodePath.join(root, "bin", "manifest.json"), JSON.stringify({ where: "bin" }));
    assert.deepEqual(readInkManifest(root), { where: "bin" });
    write(NodePath.join(root, "bin", "manifest.json"), "{not json");
    assert.isNull(readInkManifest(root));
  });
});

describe.each(TARGETS)("unified Ink bundle ($target)", ({ target, isWindows, ext }) => {
  it("stages only ink from a local dir, drops legacy binaries and built-in plugins, and verifies", () => {
    const root = makeTempRoot();
    const src = NodePath.join(root, "src");
    makeUnifiedSource(NodePath.join(src, "bin"), ext);
    const inkDir = NodePath.join(root, "resources", "ink");
    const destBinDir = NodePath.join(inkDir, "bin");

    const staged = stageInkBinariesFromLocalDir({
      sourceDir: src,
      destBinDir,
      isWindows,
    });

    assert.isTrue(staged.unified);
    assert.deepEqual([...staged.stagedBinaries], [`ink${ext}`]);
    assert.isNull(staged.stagedPluginsDir);
    assert.deepEqual(binEntries(destBinDir), [`ink${ext}`, "manifest.json"].sort());
    if (!isWindows) assertExecutable(NodePath.join(destBinDir, "ink"));
    const written = JSON.parse(
      NodeFS.readFileSync(NodePath.join(destBinDir, "manifest.json"), "utf8"),
    );
    assert.equal(written.unified, true);
    assert.equal(written.commit, "abc123");
    assert.isUndefined(written.builtins);

    const verification = verifyStagedInkBundle({ inkDir, isWindows });
    assert.isTrue(verification.ok, JSON.stringify(verification));
    assert.isTrue(verification.unified);
    assert.deepEqual([...verification.duplicateBinaries], []);
    assert.deepEqual([...verification.pluginManifests], []);
  });

  it("filters by shipped commands, preserving mixed and same-name external plugins", () => {
    const root = makeTempRoot();
    const sourceDir = NodePath.join(root, "src");
    const destBinDir = NodePath.join(root, "dest", "bin");
    makeUnifiedSource(sourceDir, ext, false);
    const builtins = ["capabilities", "inspect", "magnetics", "print", "slicer", "future"];
    write(NodePath.join(sourceDir, "manifest.json"), JSON.stringify({ unified: true, builtins }));
    const plugins = NodePath.join(sourceDir, "plugins");
    write(NodePath.join(plugins, `tools${ext}`), "external");
    for (const [file, commands] of Object.entries({
      stale: [...builtins, "bench", "print-check", "print-server", "print-bridge"],
      "ink-print": ["print", "custom"],
      other: ["extra"],
    })) {
      write(
        NodePath.join(plugins, `${file}.ink-plugin.json`),
        JSON.stringify({
          name: "print",
          commands: commands.map((name) => ({ name })),
          executable: `tools${ext}`,
        }),
      );
    }
    stageInkBinariesFromLocalDir({ sourceDir, destBinDir, isWindows });
    assert.deepEqual(readInkManifest(destBinDir)?.builtins, builtins);
    assert.deepEqual(binEntries(NodePath.join(destBinDir, "plugins")), [
      "ink-print.ink-plugin.json",
      "other.ink-plugin.json",
      `tools${ext}`,
    ]);
  });

  it("keeps external plugin manifests and their executables", () => {
    const root = makeTempRoot();
    const srcBin = NodePath.join(root, "src", "bin");
    makeUnifiedSource(srcBin, ext);
    write(NodePath.join(srcBin, `ink-kicad${ext}`), "external");
    if (!isWindows) NodeFS.chmodSync(NodePath.join(srcBin, "ink-kicad"), 0o755);
    writePlugin(NodePath.join(srcBin, "plugins"), "kicad", `../ink-kicad${ext}`);
    const inkDir = NodePath.join(root, "resources", "ink");

    const staged = stageInkBinariesFromLocalDir({
      sourceDir: NodePath.join(root, "src"),
      destBinDir: NodePath.join(inkDir, "bin"),
      isWindows,
    });
    assert.isNotNull(staged.stagedPluginsDir);
    if (!isWindows) assertExecutable(NodePath.join(inkDir, "bin", "ink-kicad"));
    assert.equal(
      NodeFS.readFileSync(NodePath.join(inkDir, "bin", `ink-kicad${ext}`), "utf8"),
      "external",
    );
    assert.deepEqual(NodeFS.readdirSync(NodePath.join(inkDir, "bin", "plugins")), [
      "ink-kicad.ink-plugin.json",
    ]);
    const verification = verifyStagedInkBundle({ inkDir, isWindows });
    assert.isTrue(verification.ok, JSON.stringify(verification));
    assert.equal(verification.pluginManifests.length, 1);
  });

  it("keeps the private archive's command aliases beside a single executable", () => {
    const root = makeTempRoot();
    const aliases = ["ink-engine", "ink-verify", "ink-bom", "ink-step"];
    const { archivePath, checksumPath } = packArchive(root, target, isWindows, (binDir) => {
      write(
        NodePath.join(binDir, "..", "manifest.json"),
        JSON.stringify({ unified: true, tag: "test" }),
      );
      write(NodePath.join(binDir, `ink${ext}`), "unified-ink");
      for (const alias of aliases) {
        if (isWindows) {
          write(NodePath.join(binDir, `${alias}.cmd`), `@"%~dp0ink.exe" ${alias.slice(4)} %*\r\n`);
        } else {
          NodeFS.symlinkSync("ink", NodePath.join(binDir, alias));
        }
      }
    });
    const inkDir = NodePath.join(root, "resources", "ink");
    const destBinDir = NodePath.join(inkDir, "bin");
    const staged = extractAndStageInkArchive({
      archivePath,
      checksumPath,
      target,
      destBinDir,
      silent: true,
    });
    assert.isTrue(staged.unified);
    assert.deepEqual(staged.stagedBinaries, [`ink${ext}`]);
    const bins = resolveBinPaths(destBinDir, isWindows, "test");
    assert.isNotNull(bins);
    const env = buildInkBinaryEnv(bins, {});
    assert.equal(env.INK_BIN, NodePath.join(destBinDir, `ink${ext}`));
    assert.notProperty(env, "INK_ENGINE_BIN");
    assert.deepEqual(
      binEntries(destBinDir),
      [
        `ink${ext}`,
        "manifest.json",
        ...aliases.map((alias) => (isWindows ? `${alias}.cmd` : alias)),
      ].sort(),
    );
    for (const alias of aliases) {
      if (isWindows) {
        assert.equal(
          NodeFS.readFileSync(NodePath.join(destBinDir, `${alias}.cmd`), "utf8"),
          `@"%~dp0ink.exe" ${alias.slice(4)} %*\r\n`,
        );
      } else {
        assert.equal(NodeFS.readlinkSync(NodePath.join(destBinDir, alias)), "ink");
      }
    }
    if (!isWindows) assertExecutable(NodePath.join(destBinDir, "ink"));
    assert.isTrue(verifyStagedInkBundle({ inkDir, isWindows }).ok);

    NodeFS.writeFileSync(checksumPath, `${"0".repeat(64)}  ${NodePath.basename(archivePath)}\n`);
    assert.throws(
      () =>
        extractAndStageInkArchive({
          archivePath,
          checksumPath,
          target,
          destBinDir: NodePath.join(root, "other", "bin"),
          silent: true,
        }),
      /SHA-256 mismatch/,
    );
  });

  it("stages unified +step MIT and STEP Apache/SolidCore notices from an archive and rejects missing ones", () => {
    const root = makeTempRoot();
    const notices = {
      LICENSE: "MIT License\n",
      "plugins/step/LICENSE": "Apache License 2.0\n",
      "plugins/step/NOTICE": "solidcore notice\n",
      "plugins/step/ATTRIBUTION.md": "# Attribution\n",
    };
    const { archivePath, checksumPath } = packArchive(root, target, isWindows, (binDir) => {
      const archiveRoot = NodePath.dirname(binDir);
      write(
        NodePath.join(archiveRoot, "manifest.json"),
        JSON.stringify({
          unified: true,
          tag: "test",
          resources: { notices: Object.keys(notices).sort() },
          binaries: [{ name: "ink", features: ["step"] }],
        }),
      );
      write(NodePath.join(binDir, `ink${ext}`), "unified-ink");
      for (const [rel, body] of Object.entries(notices)) {
        write(NodePath.join(archiveRoot, ...rel.split("/")), body);
      }
    });

    const inkDir = NodePath.join(root, "resources", "ink");
    const staged = extractAndStageInkArchive({
      archivePath,
      checksumPath,
      target,
      destBinDir: NodePath.join(inkDir, "bin"),
      silent: true,
    });
    assert.isTrue(hasStepFeature(staged.manifest));
    assert.deepEqual([...staged.stagedNotices], [...INK_UNIFIED_LICENSE_NOTICES].sort());
    for (const [rel, body] of Object.entries(notices)) {
      assert.equal(NodeFS.readFileSync(NodePath.join(inkDir, ...rel.split("/")), "utf8"), body);
    }
    assert.isTrue(verifyStagedInkBundle({ inkDir, isWindows, expectNotices: true }).ok);

    // Deleting a STEP notice fails verification even without explicit expectNotices because manifest declares resources.notices.
    NodeFS.rmSync(NodePath.join(inkDir, "plugins", "step", "NOTICE"));
    const missingNotice = verifyStagedInkBundle({ inkDir, isWindows });
    assert.isFalse(missingNotice.ok);
    assert.include([...missingNotice.missingFiles], "plugins/step/NOTICE");

    // An archive declaring resources.notices without the actual file fails during staging.
    const broken = packArchive(NodePath.join(root, "broken"), target, isWindows, (binDir) => {
      const archiveRoot = NodePath.dirname(binDir);
      write(
        NodePath.join(archiveRoot, "manifest.json"),
        JSON.stringify({
          unified: true,
          tag: "test",
          resources: { notices: [...INK_UNIFIED_LICENSE_NOTICES] },
          binaries: [{ name: "ink", features: ["step"] }],
        }),
      );
      write(NodePath.join(binDir, `ink${ext}`), "unified-ink");
      write(NodePath.join(archiveRoot, "LICENSE"), "MIT\n");
    });
    assert.throws(
      () =>
        extractAndStageInkArchive({
          archivePath: broken.archivePath,
          checksumPath: broken.checksumPath,
          target,
          destBinDir: NodePath.join(root, "broken-dest", "ink", "bin"),
          silent: true,
        }),
      /Missing required Ink runtime license notice.*plugins\/step\/ATTRIBUTION\.md/,
    );
  });

  it("rejects stray duplicate legacy binaries next to a unified ink", () => {
    const root = makeTempRoot();
    const inkDir = NodePath.join(root, "ink");
    const binDir = NodePath.join(inkDir, "bin");
    makeUnifiedSource(binDir, ext, false);
    if (!isWindows) NodeFS.chmodSync(NodePath.join(binDir, "ink"), 0o755);
    assert.isTrue(verifyStagedInkBundle({ inkDir, isWindows }).ok);

    write(NodePath.join(binDir, `ink-engine${ext}`), "dup");
    write(NodePath.join(binDir, "ink-step"), "dup");
    const verification = verifyStagedInkBundle({ inkDir, isWindows });
    assert.isFalse(verification.ok);
    assert.includeMembers(
      [...verification.duplicateBinaries],
      [`bin/ink-engine${ext}`, "bin/ink-step"],
    );
    assert.isTrue(verification.invalidManifests.some((p) => p.includes(`ink-engine${ext}`)));
  });

  it("re-staging a unified bundle over a legacy one removes every stale binary and plugin", () => {
    const root = makeTempRoot();
    const unifiedSrc = NodePath.join(root, "unified");
    makeUnifiedSource(unifiedSrc, ext);
    const inkDir = NodePath.join(root, "resources", "ink");
    const destBinDir = NodePath.join(inkDir, "bin");

    makeLegacySource(destBinDir, ext);
    assert.isTrue(NodeFS.existsSync(NodePath.join(destBinDir, `ink-engine${ext}`)));
    // A stray other-platform leftover must also be swept.
    write(NodePath.join(destBinDir, isWindows ? "ink-bom" : "ink-bom.exe"), "other-os");

    const staged = stageInkBinariesFromLocalDir({
      sourceDir: unifiedSrc,
      destBinDir,
      isWindows,
    });
    assert.isTrue(staged.unified);
    assert.deepEqual(binEntries(destBinDir), [`ink${ext}`, "manifest.json"].sort());
    assert.isTrue(verifyStagedInkBundle({ inkDir, isWindows }).ok);
  });

  it("rejects legacy directories, archives and staged bundles even with every old binary", () => {
    const root = makeTempRoot();
    const binDir = NodePath.join(root, "bin");
    makeLegacySource(binDir, ext);
    const destBinDir = NodePath.join(root, "dest");
    const stage = () => stageInkBinariesFromLocalDir({ sourceDir: root, destBinDir, isWindows });
    assert.throws(stage, /unified Ink runtime/);
    write(NodePath.join(binDir, "manifest.json"), '{"unified":false}');
    assert.throws(stage, /unified Ink runtime/);
    const check = verifyStagedInkBundle({ inkDir: root, isWindows });
    assert.isFalse(check.ok);
    assert.isTrue(check.invalidManifests.some((p) => p.includes("unified Ink runtime")));
    const archive = packArchive(root, target, isWindows, (dir) => makeLegacySource(dir, ext));
    assert.throws(
      () => extractAndStageInkArchive({ ...archive, target, destBinDir }),
      /unified Ink runtime/,
    );
    assert.isFalse(NodeFS.existsSync(destBinDir));
  });

  it("rejects unresolved external plugin executables and wrong Windows extensions", () => {
    const inkDir = makeTempRoot();
    const binDir = NodePath.join(inkDir, "bin");
    makeUnifiedSource(binDir, ext, false);
    const plugins = NodePath.join(binDir, "plugins");
    writePlugin(plugins, "hw", "../missing");
    const verify = () => verifyStagedInkBundle({ inkDir, isWindows });
    assert.isTrue(verify().invalidManifests.some((p) => p.includes("does not resolve")));
    if (isWindows) {
      write(NodePath.join(binDir, "missing"), "not-exe");
      assert.isTrue(verify().invalidManifests.some((p) => p.includes("must end with .exe")));
    }
  });
});

describe("copyInkSkill", () => {
  it("copies SKILL.md and subdirectories while skipping symlinks, hidden files, and working junk", () => {
    const root = makeTempRoot();
    const skillSrc = NodePath.join(root, "repo", "ink", "plugins", "agent", "skills", "ink");
    write(NodePath.join(skillSrc, "SKILL.md"), "# Ink\n");
    write(NodePath.join(skillSrc, "references", "workflows.md"), "# Workflows\n");
    write(NodePath.join(skillSrc, "references", "nested", "guide.md"), "# Guide\n");
    // Ignored files and directories.
    write(NodePath.join(skillSrc, ".DS_Store"), "junk");
    write(NodePath.join(skillSrc, ".cache", "draft.md"), "junk");
    write(NodePath.join(skillSrc, "AGENTS.md"), "repo-only");
    write(NodePath.join(skillSrc, "CLAUDE.md"), "repo-only");
    write(NodePath.join(skillSrc, "ISSUES.md"), "repo-only");
    write(NodePath.join(skillSrc, "area.toml"), "repo-only");
    write(NodePath.join(skillSrc, "references", "workflows.md~"), "backup");
    write(NodePath.join(skillSrc, "references", "draft.swp"), "swap");
    const outsideFile = NodePath.join(root, "outside.md");
    write(outsideFile, "secret");
    NodeFS.symlinkSync(outsideFile, NodePath.join(skillSrc, "link.md"));
    const outsideDir = NodePath.join(root, "outside-dir");
    write(NodePath.join(outsideDir, "escaped.md"), "secret");
    NodeFS.symlinkSync(outsideDir, NodePath.join(skillSrc, "linked-dir"));

    const destInkDir = NodePath.join(root, "resources", "ink");
    // Pre-existing stale file should be swept on re-stage.
    write(NodePath.join(destInkDir, "skills", "ink", "stale.md"), "old");

    const stagedSkill = copyInkSkill(NodePath.join(root, "repo"), destInkDir);
    assert.equal(stagedSkill, NodePath.join(destInkDir, "skills", "ink", "SKILL.md"));

    const destSkillDir = NodePath.join(destInkDir, "skills", "ink");
    assert.equal(NodeFS.readFileSync(NodePath.join(destSkillDir, "SKILL.md"), "utf8"), "# Ink\n");
    assert.equal(
      NodeFS.readFileSync(NodePath.join(destSkillDir, "references", "workflows.md"), "utf8"),
      "# Workflows\n",
    );
    assert.equal(
      NodeFS.readFileSync(NodePath.join(destSkillDir, "references", "nested", "guide.md"), "utf8"),
      "# Guide\n",
    );

    for (const excluded of [
      "stale.md",
      ".DS_Store",
      ".cache",
      "AGENTS.md",
      "CLAUDE.md",
      "ISSUES.md",
      "area.toml",
      "link.md",
      "linked-dir",
      NodePath.join("references", "workflows.md~"),
      NodePath.join("references", "draft.swp"),
    ]) {
      assert.isFalse(
        NodeFS.existsSync(NodePath.join(destSkillDir, excluded)),
        `expected ${excluded} to be excluded from staged skill`,
      );
    }
  });

  it("returns null when no regular SKILL.md exists", () => {
    const root = makeTempRoot();
    assert.isNull(copyInkSkill(root, NodePath.join(root, "dest")));
  });
});

describe("copyInkNotices", () => {
  it("copies MIT and STEP notices from a monorepo root or catalog dir and rejects missing STEP notices", () => {
    const root = makeTempRoot();
    const repo = NodePath.join(root, "miracleworks");
    write(NodePath.join(repo, "ink", "kernel", "LICENSE"), "MIT License\n");
    write(NodePath.join(repo, "tools", "release", "ink", "plugins", "step", "LICENSE"), "Apache\n");
    write(
      NodePath.join(repo, "tools", "release", "ink", "plugins", "step", "NOTICE"),
      "SolidCore\n",
    );
    write(
      NodePath.join(repo, "tools", "release", "ink", "plugins", "step", "ATTRIBUTION.md"),
      "Attribution\n",
    );
    const dest = NodePath.join(root, "dest", "ink");
    const staged = copyInkNotices(NodePath.join(repo, "ink", "catalog"), dest);
    assert.deepEqual([...staged], [...INK_UNIFIED_LICENSE_NOTICES].sort());
    assert.equal(NodeFS.readFileSync(NodePath.join(dest, "LICENSE"), "utf8"), "MIT License\n");
    assert.equal(
      NodeFS.readFileSync(NodePath.join(dest, "plugins", "step", "NOTICE"), "utf8"),
      "SolidCore\n",
    );

    NodeFS.rmSync(NodePath.join(repo, "tools", "release", "ink", "plugins", "step", "NOTICE"));
    assert.throws(() => copyInkNotices(repo, NodePath.join(root, "dest2", "ink")), /NOTICE/);
  });
});
