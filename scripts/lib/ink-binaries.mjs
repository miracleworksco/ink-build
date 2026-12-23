// Shared private Ink native binary + plugin + catalog staging helpers.
// Used by the checkout launcher, portable archives, and Electron desktop builds.

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

import oshcutStarters from "../../apps/server/src/ink/oshcutStarters.json" with { type: "json" };

export const MIRACLEWORKS_GH_REPO = "";
export const DEFAULT_INK_BIN_TAG = "dev-latest";

const INK_REQUIRED_BINARIES = Object.freeze(["ink", "ink-engine"]);
const INK_PLUGIN_BINARIES = Object.freeze(["ink-step", "ink-bom", "ink-buy"]);
export const INK_ALL_BINARIES = Object.freeze([...INK_REQUIRED_BINARIES, ...INK_PLUGIN_BINARIES]);

// Unified runtime: one `ink` binary with the engine and former plugins built in.
export const INK_UNIFIED_BINARIES = Object.freeze(["ink"]);
export const INK_UNIFIED_BUILTINS = Object.freeze([
  "engine",
  "verify",
  "bom",
  "buy",
  "draw",
  "step",
  "parts",
]);
// Legacy separate binaries that must never sit beside a unified `ink`.
const INK_LEGACY_ONLY_BINARIES = Object.freeze(INK_ALL_BINARIES.filter((b) => b !== "ink"));
// Plugin manifest names (after stripping `ink-`) that the unified binary replaces.
const INK_BUILTIN_PLUGIN_NAMES = new Set([...INK_UNIFIED_BUILTINS, "drawing"]);

export function sha256File(filePath) {
  const hash = NodeCrypto.createHash("sha256");
  hash.update(NodeFS.readFileSync(filePath));
  return hash.digest("hex");
}

export function verifyArchiveChecksum(archivePath, checksumPath) {
  const expectedLine = NodeFS.readFileSync(checksumPath, "utf8").trim().split(/\r?\n/)[0] ?? "";
  const expected = expectedLine.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    throw new Error(`Invalid SHA-256 checksum file: ${checksumPath}`);
  }
  const actual = sha256File(archivePath).toLowerCase();
  if (actual !== expected) {
    throw new Error(
      `SHA-256 mismatch for ${NodePath.basename(archivePath)}: expected ${expected}, got ${actual}`,
    );
  }
  return actual;
}

export function resolvePrebuiltTarget(platform = NodeProcess.platform, arch = NodeProcess.arch) {
  for (const target of ["windows-x86_64", "macos-aarch64", "linux-x86_64"]) {
    const spec = inkTargetSpec(target);
    if (spec.os === platform && spec.cpu === arch) {
      return { target, ext: spec.archiveExt, isWindows: spec.isWindows };
    }
  }
  return null;
}

export function isUnifiedInkManifest(manifest) {
  return Boolean(manifest && typeof manifest === "object" && manifest.unified === true);
}

function readJsonFile(filePath) {
  try {
    if (!NodeFS.existsSync(filePath) || !NodeFS.statSync(filePath).isFile()) return undefined;
    return JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

/** Reads `<dir>/bin/manifest.json` or `<dir>/manifest.json`, whichever exists first. */
export function readInkManifest(dir) {
  for (const candidate of [
    NodePath.join(dir, "bin", "manifest.json"),
    NodePath.join(dir, "manifest.json"),
  ]) {
    const parsed = readJsonFile(candidate);
    if (parsed === undefined) continue;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  }
  return null;
}

function isFile(path) {
  return NodeFS.statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function isInkLink(path) {
  return (
    NodeFS.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() &&
    NodeFS.readlinkSync(path) === "ink"
  );
}

function isUnifiedLayout(binDir, isWindows, manifest) {
  if (manifest?.unified !== undefined) return isUnifiedInkManifest(manifest);
  // A local --bin-dir may be the bin/ subdirectory of an unpacked release, without its manifest.
  return isWindows
    ? !NodeFS.existsSync(NodePath.join(binDir, "ink-engine.exe")) &&
        isFile(NodePath.join(binDir, "ink-engine.cmd"))
    : isInkLink(NodePath.join(binDir, "ink-engine"));
}

export function resolveBinPaths(binDir, isWindows = NodeProcess.platform === "win32", expectedTag) {
  const manifest = readInkManifest(binDir);
  if (expectedTag !== undefined && manifest?.tag !== expectedTag) return null;
  const ext = isWindows ? ".exe" : "";
  const binary = (name) => {
    const path = NodePath.join(binDir, `${name}${ext}`);
    return isFile(path) ? path : null;
  };
  const inkCliBin = binary("ink");
  if (!inkCliBin) return null;
  const unified = isUnifiedLayout(binDir, isWindows, manifest);
  const inkEngineBin = unified ? null : binary("ink-engine");
  if (!unified && !inkEngineBin) return null;
  const pluginsDir = NodePath.join(binDir, "plugins");
  return {
    binDir,
    manifest,
    inkCliBin,
    inkEngineBin,
    inkStepBin: unified ? null : binary("ink-step"),
    inkBomBin: unified ? null : binary("ink-bom"),
    inkBuyBin: unified ? null : binary("ink-buy"),
    pluginsDir: isDirectory(pluginsDir) ? pluginsDir : null,
  };
}

export function buildInkBinaryEnv(bins, baseEnv) {
  const pathKey = Object.keys(baseEnv).find((k) => k.toLowerCase() === "path") ?? "PATH";
  const existingPath = baseEnv[pathKey] ?? "";
  const nextPath =
    bins.binDir && !existingPath.split(NodePath.delimiter).includes(bins.binDir)
      ? `${bins.binDir}${NodePath.delimiter}${existingPath}`
      : existingPath;

  const env = {
    ...baseEnv,
    [pathKey]: nextPath,
    INK_BIN: bins.inkCliBin,
  };
  if (bins.inkEngineBin) {
    env.INK_ENGINE_BIN = bins.inkEngineBin;
    if (bins.inkBomBin) env.INK_BOM_BIN = bins.inkBomBin;
  } else {
    // An inherited standalone engine path would override unified discovery via INK_BIN.
    delete env.INK_ENGINE_BIN;
    delete env.INK_BOM_BIN;
  }
  if (bins.pluginsDir) {
    env.INK_PLUGINS = baseEnv.INK_PLUGINS?.trim()
      ? `${bins.pluginsDir}${NodePath.delimiter}${baseEnv.INK_PLUGINS.trim()}`
      : bins.pluginsDir;
  }
  return env;
}

function normalizePluginName(name) {
  return String(name)
    .trim()
    .toLowerCase()
    .replace(/\.ink-plugin\.json$/u, "")
    .replace(/^ink-/u, "");
}

function isBuiltinPluginManifest(srcPath, fileName) {
  if (INK_BUILTIN_PLUGIN_NAMES.has(normalizePluginName(fileName))) return true;
  const parsed = readJsonFile(srcPath);
  return (
    typeof parsed?.name === "string" &&
    INK_BUILTIN_PLUGIN_NAMES.has(normalizePluginName(parsed.name))
  );
}

function inkAliases(binDir, isWindows) {
  return NodeFS.readdirSync(binDir, { withFileTypes: true }).filter((entry) =>
    isWindows
      ? entry.isFile() && /^ink-[a-z0-9-]+\.cmd$/u.test(entry.name)
      : entry.isSymbolicLink() &&
        entry.name.startsWith("ink-") &&
        isInkLink(NodePath.join(binDir, entry.name)),
  );
}

function removeStaleInkBinaries(destBinDir, isWindows) {
  for (const alias of inkAliases(destBinDir, isWindows)) {
    NodeFS.rmSync(NodePath.join(destBinDir, alias.name));
  }
  for (const base of INK_ALL_BINARIES) {
    for (const ext of ["", ".exe"]) {
      NodeFS.rmSync(NodePath.join(destBinDir, `${base}${ext}`), { force: true });
    }
  }
  NodeFS.rmSync(NodePath.join(destBinDir, "plugins"), { recursive: true, force: true });
}

export function inkTargetSpec(targetLabel) {
  switch (targetLabel) {
    case "windows-x86_64":
      return {
        target: "windows-x86_64",
        os: "win32",
        cpu: "x64",
        platformKey: "win32-x64",
        fffPkg: "@ff-labs/fff-bin-win32-x64",
        isWindows: true,
        exeExt: ".exe",
        archiveExt: "zip",
      };
    case "macos-aarch64":
      return {
        target: "macos-aarch64",
        os: "darwin",
        cpu: "arm64",
        platformKey: "darwin-arm64",
        fffPkg: "@ff-labs/fff-bin-darwin-arm64",
        isWindows: false,
        exeExt: "",
        archiveExt: "tar.gz",
      };
    case "linux-x86_64":
      return {
        target: "linux-x86_64",
        os: "linux",
        cpu: "x64",
        libc: "glibc",
        platformKey: "linux-x64",
        fffPkg: "@ff-labs/fff-bin-linux-x64-gnu",
        isWindows: false,
        exeExt: "",
        archiveExt: "tar.gz",
      };
    default:
      throw new Error(
        `Unsupported target "${targetLabel}". Expected one of: windows-x86_64, macos-aarch64, linux-x86_64`,
      );
  }
}

export function resolveDesktopInkTarget(platform, arch) {
  const os = { mac: "darwin", linux: "linux", win: "win32" }[platform];
  return os ? (resolvePrebuiltTarget(os, arch)?.target ?? null) : null;
}

export function runOrDie(cmd, args, options = {}) {
  const label = `${cmd} ${args.join(" ")}`;
  const res = NodeChildProcess.spawnSync(cmd, args, {
    stdio: options.silent ? ["ignore", "pipe", "pipe"] : "inherit",
    shell: Boolean(options.shell),
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
  });
  if (res.error) throw new Error(`Failed to run "${label}": ${res.error.message}`);
  if (res.status !== 0) {
    const stderr =
      typeof res.stderr === "string" && res.stderr.trim() ? `\n${res.stderr.trim()}` : "";
    throw new Error(`Command exited with ${res.status}: ${label}${stderr}`);
  }
}

export function capture(cmd, args, options = {}) {
  return NodeChildProcess.spawnSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: Boolean(options.shell),
    cwd: options.cwd,
    env: options.env,
  });
}

function extractArchive(archivePath, destDir, isZip, options = {}) {
  NodeFS.mkdirSync(destDir, { recursive: true });
  if (!isZip) {
    runOrDie("tar", ["-xzf", archivePath, "-C", destDir], options);
    return;
  }
  if (NodeProcess.platform === "win32") {
    const tarRes = capture("tar", ["-xf", archivePath, "-C", destDir]);
    if (tarRes.status === 0) return;
    const psQuote = (value) => `'${value.replace(/'/g, "''")}'`;
    runOrDie(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Expand-Archive -LiteralPath ${psQuote(archivePath)} -DestinationPath ${psQuote(destDir)} -Force`,
      ],
      options,
    );
    return;
  }
  const unzipRes = capture("unzip", ["-qo", archivePath, "-d", destDir]);
  if (unzipRes.status === 0) return;
  runOrDie("python3", ["-m", "zipfile", "-e", archivePath, destDir], options);
}

function findExtractedBinRoot(extractDir) {
  if (NodeFS.existsSync(NodePath.join(extractDir, "bin"))) {
    return extractDir;
  }
  for (const entry of NodeFS.readdirSync(extractDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const nested = NodePath.join(extractDir, entry.name);
    if (NodeFS.existsSync(NodePath.join(nested, "bin"))) {
      return nested;
    }
  }
  return null;
}

export function copyFilteredTree(srcDir, dstDir, predicate) {
  NodeFS.mkdirSync(dstDir, { recursive: true });
  for (const entry of NodeFS.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = NodePath.join(srcDir, entry.name);
    const dstPath = NodePath.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "target" || entry.name === "node_modules" || entry.name === ".git") {
        continue;
      }
      copyFilteredTree(srcPath, dstPath, predicate);
    } else if (entry.isFile() && predicate(srcPath, entry.name)) {
      NodeFS.copyFileSync(srcPath, dstPath);
    }
  }
}

/**
 * Drop parts whose sources forbid commercial use (parts/held.json), or with `onDemand` every part
 * but the few a starter needs and ink.parts won't send. held_parts.py has the rule.
 */
function removeHeldParts(catalogDir, onDemand) {
  if (!onDemand && !isFile(NodePath.join(catalogDir, "parts", "held.json"))) return;
  const python = NodeProcess.platform === "win32" ? "python" : "python3";
  const script = NodePath.join(import.meta.dirname, "held_parts.py");
  const result = capture(python, [script, ...(onDemand ? ["--on-demand"] : []), catalogDir]);
  if (result.status !== 0) {
    throw new Error(`Could not remove held parts: ${result.error?.message ?? result.stderr}`);
  }
  console.log(`[catalog] Held parts: ${result.stdout.trim()}`);
}

/** With `onDemand` only the starters and notice stay: Ink fetches their parts from ink.parts. */
export function copyCatalogLightweight(
  miracleworksOrCatalogDir,
  destCatalogDir,
  { onDemand = false } = {},
) {
  const nestedCatalog = NodePath.join(miracleworksOrCatalogDir, "ink", "catalog");
  const srcCatalog = NodeFS.existsSync(nestedCatalog) ? nestedCatalog : miracleworksOrCatalogDir;
  if (!NodeFS.existsSync(srcCatalog)) {
    throw new Error(`Catalog directory not found: ${srcCatalog}`);
  }
  // Keep the catalog and vendor notices alongside their models.
  const isNotice = (name) => name.startsWith("LICENSE") || name.includes("-LICENSE");
  const keepCatalogFile = (_fullPath, name) =>
    name.endsWith(".ink") || name.endsWith(".json") || isNotice(name);
  let copiedAny = false;
  const partsSrc = NodePath.join(srcCatalog, "parts");
  if (NodeFS.existsSync(partsSrc)) {
    copyFilteredTree(partsSrc, NodePath.join(destCatalogDir, "parts"), keepCatalogFile);
    copiedAny = true;
  }
  const gimbalSrc = NodePath.join(srcCatalog, "assemblies", "pan-tilt-gimbal");
  if (NodeFS.existsSync(gimbalSrc)) {
    // Its README names and describes the default project's gallery card.
    copyFilteredTree(
      gimbalSrc,
      NodePath.join(destCatalogDir, "assemblies", "pan-tilt-gimbal"),
      (path, name) => keepCatalogFile(path, name) || name === "README.md",
    );
    copiedAny = true;
  }
  // Older catalogs may predate these starters. Only ship design sources and the guide,
  // since a local quote can include a private draft cart link.
  for (const id of oshcutStarters) {
    const folder = NodePath.join("assemblies", id);
    const source = NodePath.join(srcCatalog, folder);
    if (!isDirectory(source)) continue;
    for (const file of [`${id}.ink`, "README.md"]) {
      if (!isFile(NodePath.join(source, file))) {
        throw new Error(`Incomplete ${id} starter: missing ${file} in ${source}`);
      }
    }
    copyFilteredTree(
      source,
      NodePath.join(destCatalogDir, folder),
      (_path, name) => name.endsWith(".ink") || name === "README.md" || isNotice(name),
    );
    copiedAny = true;
  }
  // Keep the entire playable model tree. The catalog README documents generator
  // inputs that are absent from a lightweight bundle, so give the gallery a short guide.
  const robot = NodePath.join("assemblies", "frc-limestone");
  const src = NodePath.join(srcCatalog, robot);
  if (isDirectory(src)) {
    for (const entry of ["demo.ink", "limestone.ink"]) {
      if (!isFile(NodePath.join(src, entry))) {
        throw new Error(`Incomplete Limestone starter: missing ${entry} in ${src}`);
      }
    }
    const dest = NodePath.join(destCatalogDir, robot);
    copyFilteredTree(src, dest, (_path, name) => name.endsWith(".ink") || isNotice(name));
    NodeFS.writeFileSync(
      NodePath.join(dest, "README.md"),
      "# Limestone (FRC 1678, 2026)\n\n" +
        "Watch Citrus Circuits’ robot deploy its intake, shoot and climb.\n\n" +
        "Open `demo.ink` and press Space in the 3D viewer to play or pause. " +
        "The robot assembly is in `limestone.ink`.\n",
    );
    copiedAny = true;
  }
  if (!copiedAny) {
    throw new Error(`Catalog directory ${srcCatalog} did not contain parts or starter assemblies`);
  }
  // The catalog-wide notice covers the assemblies too.
  const notice = NodePath.join(srcCatalog, "LICENSE.txt");
  if (isFile(notice)) NodeFS.copyFileSync(notice, NodePath.join(destCatalogDir, "LICENSE.txt"));
  removeHeldParts(destCatalogDir, onDemand);
  return destCatalogDir;
}

/**
 * SHA-256 over `[relativePath, absolutePath]` pairs, sorted by POSIX relative path and hashed as
 * `rel \0 bytes \0`, so the digest is stable across machines and directory orders.
 */
export function hashFileEntries(entries) {
  const sorted = [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = NodeCrypto.createHash("sha256");
  for (const [rel, abs] of sorted) {
    hash.update(`${rel}\0`);
    hash.update(NodeFS.readFileSync(abs));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** Every regular file under `dir` that `keep` accepts, as [POSIX path relative to base, absolute path]. */
export function listFileEntries(dir, base = dir, keep = () => true, out = []) {
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const abs = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) listFileEntries(abs, base, keep, out);
    else if (entry.isFile() && keep(abs)) {
      out.push([NodePath.relative(base, abs).split(NodePath.sep).join("/"), abs]);
    }
  }
  return out;
}

/** `{ sha256, file_count }` over every file under `catalogDir`, or null when absent. */
export function catalogProvenance(catalogDir) {
  if (!isDirectory(catalogDir)) return null;
  const files = listFileEntries(catalogDir);
  return { sha256: hashFileEntries(files), file_count: files.length };
}

const SKILL_IGNORED_FILES = new Set(["AGENTS.md", "CLAUDE.md", "ISSUES.md", "area.toml"]);
const SKILL_IGNORED_DIRS = new Set(["target", "node_modules", ".git", "__pycache__"]);

function copySkillTree(srcDir, dstDir) {
  let copied = 0;
  for (const entry of NodeFS.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const srcPath = NodePath.join(srcDir, entry.name);
    const dstPath = NodePath.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      if (SKILL_IGNORED_DIRS.has(entry.name)) continue;
      copied += copySkillTree(srcPath, dstPath);
    } else if (
      entry.isFile() &&
      !SKILL_IGNORED_FILES.has(entry.name) &&
      !entry.name.endsWith("~") &&
      !entry.name.endsWith(".swp")
    ) {
      NodeFS.mkdirSync(dstDir, { recursive: true });
      NodeFS.copyFileSync(srcPath, dstPath);
      copied += 1;
    }
  }
  return copied;
}

export function copyInkSkill(miracleworksOrCatalogDir, destInkDir) {
  const candidates = [
    NodePath.join(miracleworksOrCatalogDir, "ink", "plugins", "agent", "skills", "ink"),
    NodePath.join(miracleworksOrCatalogDir, "..", "plugins", "agent", "skills", "ink"),
    NodePath.join(miracleworksOrCatalogDir, "skills", "ink"),
  ];
  for (const srcDir of candidates) {
    const srcSkill = NodePath.join(srcDir, "SKILL.md");
    if (NodeFS.existsSync(srcSkill) && NodeFS.lstatSync(srcSkill).isFile()) {
      const dstDir = NodePath.join(destInkDir, "skills", "ink");
      if (NodePath.resolve(srcDir) !== NodePath.resolve(dstDir)) {
        NodeFS.rmSync(dstDir, { recursive: true, force: true });
        copySkillTree(srcDir, dstDir);
      }
      return NodePath.join(dstDir, "SKILL.md");
    }
  }
  return null;
}

export function stageInkBinariesFromLocalDir({
  sourceDir,
  destBinDir,
  isWindows,
  binTag = DEFAULT_INK_BIN_TAG,
  target = "local",
  requireAllPlugins = false,
  unified = false,
}) {
  const exeExt = isWindows ? ".exe" : "";
  const effectiveSourceBinDir = NodeFS.existsSync(NodePath.join(sourceDir, "bin"))
    ? NodePath.join(sourceDir, "bin")
    : sourceDir;

  let manifest = readInkManifest(sourceDir) ?? { tag: binTag, target, source: "local-bin-dir" };
  const isUnified = unified === true || isUnifiedLayout(effectiveSourceBinDir, isWindows, manifest);

  const binaries = isUnified ? INK_UNIFIED_BINARIES : INK_ALL_BINARIES;
  const stagedBinaries = [];
  for (const base of binaries) {
    const fileName = `${base}${exeExt}`;
    if (!isFile(NodePath.join(effectiveSourceBinDir, fileName))) {
      if (!isUnified && !requireAllPlugins && INK_PLUGIN_BINARIES.includes(base)) continue;
      throw new Error(`Missing required Ink binary in ${effectiveSourceBinDir}: ${fileName}`);
    }
    stagedBinaries.push(fileName);
  }

  NodeFS.mkdirSync(destBinDir, { recursive: true });
  removeStaleInkBinaries(destBinDir, isWindows);
  for (const fileName of stagedBinaries) {
    const dst = NodePath.join(destBinDir, fileName);
    NodeFS.copyFileSync(NodePath.join(effectiveSourceBinDir, fileName), dst);
    if (!isWindows) NodeFS.chmodSync(dst, 0o755);
  }

  if (isUnified) {
    for (const { name } of inkAliases(effectiveSourceBinDir, isWindows)) {
      const dest = NodePath.join(destBinDir, name);
      if (isWindows) NodeFS.copyFileSync(NodePath.join(effectiveSourceBinDir, name), dest);
      else NodeFS.symlinkSync("ink", dest);
    }
  }

  const srcPluginsDir = NodePath.join(effectiveSourceBinDir, "plugins");
  let stagedPluginsDir = null;
  if (isDirectory(srcPluginsDir)) {
    if (isUnified) {
      // Built-in plugins live inside `ink`; only genuinely external manifests survive.
      const external = NodeFS.readdirSync(srcPluginsDir)
        .sort()
        .filter(
          (entry) =>
            entry.endsWith(".ink-plugin.json") &&
            !isBuiltinPluginManifest(NodePath.join(srcPluginsDir, entry), entry),
        );
      if (external.length > 0) {
        stagedPluginsDir = NodePath.join(destBinDir, "plugins");
        NodeFS.mkdirSync(stagedPluginsDir, { recursive: true });
        for (const entry of external) {
          NodeFS.copyFileSync(
            NodePath.join(srcPluginsDir, entry),
            NodePath.join(stagedPluginsDir, entry),
          );
        }
      }
    } else {
      stagedPluginsDir = NodePath.join(destBinDir, "plugins");
      NodeFS.cpSync(srcPluginsDir, stagedPluginsDir, { recursive: true });
    }
  }

  if (isUnified) {
    manifest = {
      ...manifest,
      unified: true,
      builtins: Array.isArray(manifest.builtins) ? manifest.builtins : [...INK_UNIFIED_BUILTINS],
    };
  }
  NodeFS.writeFileSync(
    NodePath.join(destBinDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  return {
    destBinDir,
    stagedBinaries,
    stagedPluginsDir,
    manifest,
    unified: isUnified,
  };
}

export function extractAndStageInkArchive({
  archivePath,
  checksumPath = null,
  target,
  binTag = DEFAULT_INK_BIN_TAG,
  destBinDir,
  requireAllPlugins = false,
  unified = false,
  silent = false,
}) {
  const spec = inkTargetSpec(target);
  if (!NodeFS.existsSync(archivePath)) {
    throw new Error(`Ink binaries archive not found: ${archivePath}`);
  }
  if (checksumPath && NodeFS.existsSync(checksumPath)) {
    verifyArchiveChecksum(archivePath, checksumPath);
  }

  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ink-archive-extract-"));
  try {
    const extractDir = NodePath.join(tmpDir, "extracted");
    extractArchive(archivePath, extractDir, spec.isWindows, { silent });
    const extractedRoot = findExtractedBinRoot(extractDir);
    if (!extractedRoot) {
      throw new Error(`Archive ${NodePath.basename(archivePath)} did not contain bin/`);
    }
    return stageInkBinariesFromLocalDir({
      sourceDir: extractedRoot,
      destBinDir,
      isWindows: spec.isWindows,
      binTag,
      target: spec.target,
      requireAllPlugins,
      unified,
    });
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function downloadAndStageInkBinaries({
  target,
  binTag = DEFAULT_INK_BIN_TAG,
  destBinDir,
  ghToken = null,
  repo = MIRACLEWORKS_GH_REPO,
  requireAllPlugins = false,
  unified = false,
  silent = false,
}) {
  const spec = inkTargetSpec(target);
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ink-pkg-bins-"));
  try {
    if (!silent) {
      console.log(`\n==> Downloading Rust binaries (${spec.target} @ ${binTag}) from ${repo}`);
    }
    const env = { ...NodeProcess.env };
    const effectiveToken =
      ghToken?.trim() || env.INK_BINARIES_GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim();
    if (effectiveToken) {
      env.GH_TOKEN = effectiveToken;
    }

    runOrDie(
      "gh",
      [
        "release",
        "download",
        binTag,
        "--repo",
        repo,
        "--dir",
        tmpDir,
        "--pattern",
        `ink-binaries-*-${spec.target}.${spec.archiveExt}`,
        "--pattern",
        `ink-binaries-*-${spec.target}.sha256`,
        "--pattern",
        `ink-binaries-*-${spec.target}.manifest.json`,
      ],
      { env, silent },
    );

    const files = NodeFS.readdirSync(tmpDir);
    const archiveFile = files.find((f) => f.endsWith(`-${spec.target}.${spec.archiveExt}`));
    const shaFile = files.find((f) => f.endsWith(`-${spec.target}.sha256`));
    if (!archiveFile) {
      throw new Error(`No binary archive found for ${spec.target} in release ${binTag}`);
    }

    return extractAndStageInkArchive({
      archivePath: NodePath.join(tmpDir, archiveFile),
      checksumPath: shaFile ? NodePath.join(tmpDir, shaFile) : null,
      target: spec.target,
      binTag,
      destBinDir,
      requireAllPlugins,
      unified,
      silent,
    });
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function validatePluginManifests(pluginsDir, isWindows, invalidManifests) {
  const pluginManifests = [];
  for (const entry of NodeFS.readdirSync(pluginsDir).sort()) {
    if (!entry.endsWith(".ink-plugin.json")) continue;
    const manifestPath = NodePath.join(pluginsDir, entry);
    pluginManifests.push(manifestPath);
    try {
      const parsed = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
      const executable = typeof parsed?.executable === "string" ? parsed.executable.trim() : "";
      if (!executable) {
        invalidManifests.push(`bin/plugins/${entry}: missing executable`);
        continue;
      }
      const resolvedExec = NodePath.resolve(pluginsDir, executable);
      if (!NodeFS.existsSync(resolvedExec) || !NodeFS.statSync(resolvedExec).isFile()) {
        invalidManifests.push(
          `bin/plugins/${entry}: executable '${executable}' does not resolve to a bundled binary`,
        );
      } else if (isWindows && !resolvedExec.toLowerCase().endsWith(".exe")) {
        invalidManifests.push(
          `bin/plugins/${entry}: Windows plugin executable '${executable}' must end with .exe`,
        );
      }
    } catch (error) {
      invalidManifests.push(
        `bin/plugins/${entry}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return pluginManifests;
}

function isDirectory(fullPath) {
  return NodeFS.existsSync(fullPath) && NodeFS.statSync(fullPath).isDirectory();
}

export function verifyStagedInkBundle({
  inkDir,
  isWindows,
  requireAllBinaries = true,
  expectCatalog = false,
}) {
  const exeExt = isWindows ? ".exe" : "";
  const binDir = NodePath.join(inkDir, "bin");
  const unified = isUnifiedInkManifest(readInkManifest(inkDir));
  const expectedBinaries = unified
    ? INK_UNIFIED_BINARIES
    : requireAllBinaries
      ? INK_ALL_BINARIES
      : INK_REQUIRED_BINARIES;
  const missingFiles = [];
  const invalidManifests = [];
  const nonExecutableFiles = [];
  const duplicateBinaries = [];

  for (const base of expectedBinaries) {
    const fileName = `${base}${exeExt}`;
    const fullPath = NodePath.join(binDir, fileName);
    if (!NodeFS.existsSync(fullPath) || !NodeFS.statSync(fullPath).isFile()) {
      missingFiles.push(`bin/${fileName}`);
      continue;
    }
    if (!isWindows) {
      const mode = NodeFS.statSync(fullPath).mode;
      if ((mode & 0o111) === 0) {
        nonExecutableFiles.push(`bin/${fileName}`);
      }
    }
  }

  if (unified) {
    // A unified `ink` already contains these; a leftover copy is stale weight.
    for (const base of INK_LEGACY_ONLY_BINARIES) {
      for (const ext of ["", ".exe"]) {
        const fileName = `${base}${ext}`;
        const path = NodePath.join(binDir, fileName);
        if (!isWindows && !ext && isInkLink(path)) continue;
        if (NodeFS.existsSync(path)) {
          duplicateBinaries.push(`bin/${fileName}`);
          invalidManifests.push(
            `bin/${fileName}: duplicate legacy binary next to unified ink (remove it; ink has it built in)`,
          );
        }
      }
    }
  }

  const pluginsDir = NodePath.join(binDir, "plugins");
  let pluginManifests = [];
  if (isDirectory(pluginsDir)) {
    pluginManifests = validatePluginManifests(pluginsDir, isWindows, invalidManifests);
  } else if (!unified && requireAllBinaries) {
    missingFiles.push("bin/plugins");
  }

  if (expectCatalog && !isDirectory(NodePath.join(inkDir, "catalog"))) {
    missingFiles.push("catalog");
  }

  return {
    ok:
      missingFiles.length === 0 && invalidManifests.length === 0 && nonExecutableFiles.length === 0,
    unified,
    missingFiles,
    invalidManifests,
    nonExecutableFiles,
    duplicateBinaries,
    pluginManifests,
  };
}
