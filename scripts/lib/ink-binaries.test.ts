// oxlint-disable effecttsgo/node-builtin-import -- Fixture setup drives real fs/tar/zip to exercise the plain-Node staging helpers.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, assert, describe, it } from "@effect/vitest";

import {
  buildInkBinaryEnv,
  copyInkSkill,
  extractAndStageInkArchive,
  INK_ALL_BINARIES,
  INK_UNIFIED_BINARIES,
  INK_UNIFIED_BUILTINS,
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
    JSON.stringify({ tag: "dev-latest", unified: true, commit: "abc123" }),
  );
  if (!withLeftovers) return;
  for (const base of LEGACY_ONLY) write(NodePath.join(binDir, `${base}${ext}`), `stale-${base}`);
  const pluginsDir = NodePath.join(binDir, "plugins");
  for (const name of ["step", "bom", "buy", "verify", "drawing", "draw"]) {
    writePlugin(pluginsDir, name, `../ink-${name}${ext}`);
  }
}

function makeLegacySource(binDir: string, ext: string): void {
  for (const base of INK_ALL_BINARIES) write(NodePath.join(binDir, `${base}${ext}`), `bin-${base}`);
  const pluginsDir = NodePath.join(binDir, "plugins");
  for (const name of ["step", "bom", "buy"]) writePlugin(pluginsDir, name, `../ink-${name}${ext}`);
  write(NodePath.join(binDir, "manifest.json"), JSON.stringify({ tag: "dev-latest" }));
}

function packArchive(
  root: string,
  target: InkPrebuiltTarget,
  isWindows: boolean,
  fill: (binDir: string) => void,
): { archivePath: string; checksumPath: string } {
  const stem = `ink-binaries-dev-latest-${target}`;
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
    assert.deepEqual([...INK_UNIFIED_BINARIES], ["ink"]);
    assert.deepEqual(
      [...INK_UNIFIED_BUILTINS],
      ["engine", "verify", "bom", "buy", "draw", "step", "parts"],
    );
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
      target,
      requireAllPlugins: true,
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
    assert.deepEqual(written.builtins, [...INK_UNIFIED_BUILTINS]);

    const verification = verifyStagedInkBundle({ inkDir, isWindows });
    assert.isTrue(verification.ok, JSON.stringify(verification));
    assert.isTrue(verification.unified);
    assert.deepEqual([...verification.duplicateBinaries], []);
    assert.deepEqual([...verification.pluginManifests], []);
  });

  it("keeps genuinely external plugin manifests and validates them", () => {
    const root = makeTempRoot();
    const srcBin = NodePath.join(root, "src", "bin");
    makeUnifiedSource(srcBin, ext);
    write(NodePath.join(srcBin, `ink-kicad${ext}`), "external");
    writePlugin(NodePath.join(srcBin, "plugins"), "kicad", `../ink${ext}`);
    const inkDir = NodePath.join(root, "resources", "ink");

    const staged = stageInkBinariesFromLocalDir({
      sourceDir: NodePath.join(root, "src"),
      destBinDir: NodePath.join(inkDir, "bin"),
      isWindows,
      target,
    });
    assert.isNotNull(staged.stagedPluginsDir);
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
        JSON.stringify({ unified: true, tag: "dev-latest" }),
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
      requireAllPlugins: true,
      silent: true,
    });
    assert.isTrue(staged.unified);
    assert.deepEqual(staged.stagedBinaries, [`ink${ext}`]);
    const bins = resolveBinPaths(destBinDir, isWindows, "dev-latest");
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
    const legacySrc = NodePath.join(root, "legacy");
    const unifiedSrc = NodePath.join(root, "unified");
    makeLegacySource(legacySrc, ext);
    makeUnifiedSource(unifiedSrc, ext);
    const inkDir = NodePath.join(root, "resources", "ink");
    const destBinDir = NodePath.join(inkDir, "bin");

    stageInkBinariesFromLocalDir({ sourceDir: legacySrc, destBinDir, isWindows, target });
    assert.isTrue(NodeFS.existsSync(NodePath.join(destBinDir, `ink-engine${ext}`)));
    // A stray other-platform leftover must also be swept.
    write(NodePath.join(destBinDir, isWindows ? "ink-bom" : "ink-bom.exe"), "other-os");

    const staged = stageInkBinariesFromLocalDir({
      sourceDir: unifiedSrc,
      destBinDir,
      isWindows,
      target,
    });
    assert.isTrue(staged.unified);
    assert.deepEqual(binEntries(destBinDir), [`ink${ext}`, "manifest.json"].sort());
    assert.isTrue(verifyStagedInkBundle({ inkDir, isWindows }).ok);
  });

  it("forces unified staging with unified: true even without a manifest flag", () => {
    const root = makeTempRoot();
    const src = NodePath.join(root, "src");
    write(NodePath.join(src, `ink${ext}`), "ink");
    const destBinDir = NodePath.join(root, "resources", "ink", "bin");
    const staged = stageInkBinariesFromLocalDir({
      sourceDir: src,
      destBinDir,
      isWindows,
      target,
      unified: true,
    });
    assert.isTrue(staged.unified);
    assert.equal(staged.manifest.unified, true);
    assert.isTrue(verifyStagedInkBundle({ inkDir: NodePath.dirname(destBinDir), isWindows }).ok);
  });
});

describe.each(TARGETS)("legacy 5-binary Ink bundle ($target)", ({ target, isWindows, ext }) => {
  it("stages all 5 binaries + plugin manifests from a local dir and verifies", () => {
    const root = makeTempRoot();
    makeLegacySource(NodePath.join(root, "src"), ext);
    const inkDir = NodePath.join(root, "resources", "ink");
    const destBinDir = NodePath.join(inkDir, "bin");
    const staged = stageInkBinariesFromLocalDir({
      sourceDir: NodePath.join(root, "src"),
      destBinDir,
      isWindows,
      target,
      requireAllPlugins: true,
    });
    assert.isFalse(staged.unified);
    assert.deepEqual(
      [...staged.stagedBinaries],
      INK_ALL_BINARIES.map((b) => `${b}${ext}`),
    );
    assert.equal(staged.stagedPluginsDir, NodePath.join(destBinDir, "plugins"));
    if (!isWindows)
      for (const b of INK_ALL_BINARIES) assertExecutable(NodePath.join(destBinDir, b));
    const verification = verifyStagedInkBundle({ inkDir, isWindows });
    assert.isTrue(verification.ok, JSON.stringify(verification));
    assert.isFalse(verification.unified);
    assert.equal(verification.pluginManifests.length, 3);
    assert.deepEqual([...verification.duplicateBinaries], []);
  });

  it("extracts a legacy archive with SHA-256 verification", () => {
    const root = makeTempRoot();
    const { archivePath, checksumPath } = packArchive(root, target, isWindows, (binDir) =>
      makeLegacySource(binDir, ext),
    );
    const inkDir = NodePath.join(root, "resources", "ink");
    const staged = extractAndStageInkArchive({
      archivePath,
      checksumPath,
      target,
      destBinDir: NodePath.join(inkDir, "bin"),
      requireAllPlugins: true,
      silent: true,
    });
    assert.isFalse(staged.unified);
    assert.equal(staged.stagedBinaries.length, 5);
    assert.isTrue(verifyStagedInkBundle({ inkDir, isWindows }).ok);
  });

  it("fails loudly when ink-engine is missing and the manifest is not unified", () => {
    const root = makeTempRoot();
    const src = NodePath.join(root, "src");
    makeLegacySource(src, ext);
    NodeFS.rmSync(NodePath.join(src, `ink-engine${ext}`));
    assert.throws(
      () =>
        stageInkBinariesFromLocalDir({
          sourceDir: src,
          destBinDir: NodePath.join(root, "dest"),
          isWindows,
          target,
        }),
      new RegExp(`Missing required Ink binary .*ink-engine${ext.replace(".", "\\.")}`),
    );
    // A manifest saying `unified: false` is still legacy.
    write(NodePath.join(src, "manifest.json"), JSON.stringify({ unified: false }));
    assert.throws(
      () =>
        stageInkBinariesFromLocalDir({
          sourceDir: src,
          destBinDir: NodePath.join(root, "dest2"),
          isWindows,
          target,
        }),
      /ink-engine/,
    );
  });

  it("requires plugins/ and flags plugin manifests whose executable does not resolve", () => {
    const root = makeTempRoot();
    makeLegacySource(NodePath.join(root, "src"), ext);
    const inkDir = NodePath.join(root, "resources", "ink");
    stageInkBinariesFromLocalDir({
      sourceDir: NodePath.join(root, "src"),
      destBinDir: NodePath.join(inkDir, "bin"),
      isWindows,
      target,
    });
    const pluginsDir = NodePath.join(inkDir, "bin", "plugins");
    writePlugin(pluginsDir, "step", "../ink-missing");
    const bad = verifyStagedInkBundle({ inkDir, isWindows });
    assert.isFalse(bad.ok);
    assert.isTrue(bad.invalidManifests.some((p) => p.includes("does not resolve")));

    NodeFS.rmSync(pluginsDir, { recursive: true });
    const noPlugins = verifyStagedInkBundle({ inkDir, isWindows });
    assert.isFalse(noPlugins.ok);
    assert.include([...noPlugins.missingFiles], "bin/plugins");
  });
});

describe("legacy Windows plugin manifests", () => {
  it("rejects a Windows plugin executable without .exe", () => {
    const root = makeTempRoot();
    makeLegacySource(NodePath.join(root, "src"), ".exe");
    const inkDir = NodePath.join(root, "resources", "ink");
    stageInkBinariesFromLocalDir({
      sourceDir: NodePath.join(root, "src"),
      destBinDir: NodePath.join(inkDir, "bin"),
      isWindows: true,
      target: "windows-x86_64",
    });
    // Point at a real file that lacks .exe.
    write(NodePath.join(inkDir, "bin", "ink-step"), "not-exe");
    writePlugin(NodePath.join(inkDir, "bin", "plugins"), "step", "../ink-step");
    const verification = verifyStagedInkBundle({ inkDir, isWindows: true });
    assert.isFalse(verification.ok);
    assert.isTrue(verification.invalidManifests.some((p) => p.includes("must end with .exe")));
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
