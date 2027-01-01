// oxlint-disable effecttsgo/node-builtin-import -- Probes local ink binaries and stamps binary/plugin files for cache invalidation.
/**
 * Reads the local Ink capability manifest, cached by binary identity and plugin state. Keeps compiled
 * binary capability strictly distinct from server/deployment routing policy.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { INK_CLOUD_API_KEY_ENV } from "./inkCloud.ts";
import {
  canonicalizePath,
  isDir,
  isFile,
  isRecord,
  normalizeInkPluginName,
  parseJsonEnvelope,
  rememberBounded,
  runInkCli,
  type RunCli,
} from "./inkUtil.ts";
import { WINDOWS_EXE_EXTENSIONS, hasWindowsExeExtension, type InkToolbeltEnv } from "./toolbelt.ts";

const INK_COMMAND_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u;
// Command entries in `ink --help` start at column 2; long names like `print-check` have a single space before their summary.
const HELP_COMMAND_LINE = /^  ([a-z][a-z0-9-]{0,31})(?:\s+|$)/u;
const LOCAL_PROBE_TIMEOUT_MS = 5_000;
const LOCAL_PROBE_MAX_BUFFER = 512 * 1024;
const MAX_CAPABILITY_CACHE_ENTRIES = 64;
const MAX_FINGERPRINT_RETRIES = 1;

type ProbeToolbelt = Pick<
  InkToolbeltEnv,
  "inkBin" | "path" | "inkPath" | "inkPlugins" | "pluginManifests"
>;

interface InstalledOperation {
  readonly id: string;
  readonly flags: readonly string[];
  readonly formats: unknown;
}

export interface LocalInkBinaryCapabilities {
  readonly installedOperations?: readonly InstalledOperation[];
  readonly binary: string;
  readonly manifestDigest?: string;
  readonly mcpTools?: readonly string[];
  readonly binaryVersion?: string;
  readonly probed: boolean;
  /** Full deduplicated list of commands exposed by this local binary + active local plugins. */
  readonly commands: readonly string[];
  readonly coreCommands: readonly string[];
  readonly packageCommands: readonly string[];
  readonly builtinTools: readonly string[];
  readonly pluginCommands: readonly string[];
  /** Normalized plugin name owning each active external plugin command (from `plugins list --json`). */
  readonly pluginOwners?: Readonly<Record<string, string>>;
}

export interface ParsedInkHelpCapabilities {
  readonly coreCommands: readonly string[];
  readonly packageCommands: readonly string[];
  readonly builtinTools: readonly string[];
  readonly pluginCommands: readonly string[];
}

export interface ParsedInkPluginsCapabilities {
  readonly builtinTools: readonly string[];
  readonly pluginCommands: readonly string[];
  readonly pluginOwners: Readonly<Record<string, string>>;
  readonly disabled: boolean;
  readonly declaredCommands: ReadonlySet<string>;
}

const printHelpCache = new Map<string, Promise<boolean>>();
const capabilitiesCache = new Map<string, LocalInkBinaryCapabilities>();
const inFlightProbes = new Map<string, Promise<LocalInkBinaryCapabilities>>();

export function clearLocalInkCapabilitiesCache(): void {
  printHelpCache.clear();
  capabilitiesCache.clear();
  inFlightProbes.clear();
}

function addUniqueCommands(
  target: string[],
  seen: Set<string>,
  candidates: readonly string[],
): void {
  for (const raw of candidates) {
    const cmd = raw.trim();
    if (!INK_COMMAND_PATTERN.test(cmd) || seen.has(cmd)) continue;
    seen.add(cmd);
    target.push(cmd);
  }
}

/** Installed releases without a capabilities manifest still use the help text. */
export function parseInkHelpCapabilities(stdout: string): ParsedInkHelpCapabilities {
  const coreCommands = new Set<string>();
  const packageCommands = new Set<string>();
  const builtinTools = new Set<string>();
  const pluginCommands = new Set<string>();
  let section: Set<string> | undefined;
  for (const line of stdout.split(/\r?\n/u)) {
    if (/^\S.*:\s*$/u.test(line)) {
      const title = line.trimEnd().toLowerCase();
      section = undefined;
      if (title === "commands:") section = coreCommands;
      if (title === "package commands:") section = packageCommands;
      if (title.startsWith("built-in tools")) section = builtinTools;
      if (title.startsWith("plugins")) section = pluginCommands;
    }
    const command = HELP_COMMAND_LINE.exec(line)?.[1];
    if (command) section?.add(command);
  }
  return {
    coreCommands: [...coreCommands],
    packageCommands: [...packageCommands],
    builtinTools: [...builtinTools],
    pluginCommands: [...pluginCommands],
  };
}

function parseStrictStringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  for (const entry of value) {
    if (typeof entry !== "string") return null;
  }
  return value as string[];
}

/**
 * Parses `ink plugins list --json` output for built-in tool aliases (e.g. `draw` for `drawing`)
 * and healthy external plugins (`health === "ok"`). Returns null on non-JSON or malformed envelopes
 * so broken listings can never poison the capability cache.
 */
export function parseInkPluginsJsonCapabilities(
  stdout: string,
): ParsedInkPluginsCapabilities | null {
  const parsed = parseJsonEnvelope(stdout);
  if (
    !parsed ||
    parsed.ok !== true ||
    !Array.isArray(parsed.builtin) ||
    !Array.isArray(parsed.plugins) ||
    typeof parsed.disabled !== "boolean"
  ) {
    return null;
  }

  const builtinTools: string[] = [];
  const pluginCommands: string[] = [];
  const pluginOwners = Object.create(null) as Record<string, string>;
  const seenBuiltin = new Set<string>();
  const seenPlugin = new Set<string>();

  for (const entry of parsed.builtin) {
    if (!isRecord(entry)) return null;
    const cmds = parseStrictStringList(entry.commands);
    if (!cmds) return null;
    const aliases = entry.aliases === undefined ? [] : parseStrictStringList(entry.aliases);
    if (!aliases) return null;
    addUniqueCommands(builtinTools, seenBuiltin, cmds);
    addUniqueCommands(builtinTools, seenBuiltin, aliases);
  }

  const disabled = parsed.disabled;
  const declaredCommands = new Set<string>();
  for (let entryIndex = 0; entryIndex < parsed.plugins.length; entryIndex += 1) {
    const entry = parsed.plugins[entryIndex];
    if (
      !isRecord(entry) ||
      typeof entry.name !== "string" ||
      entry.name.trim().length === 0 ||
      typeof entry.health !== "string"
    ) {
      return null;
    }
    const cmds = parseStrictStringList(entry.commands);
    if (!cmds) return null;
    const aliases = entry.aliases === undefined ? [] : parseStrictStringList(entry.aliases);
    if (!aliases) return null;
    for (const cmd of [...cmds, ...aliases]) declaredCommands.add(cmd.trim());
    if (disabled || entry.health !== "ok") continue;
    const rawName = entry.name.trim();
    const manifestId = typeof entry.manifest === "string" ? entry.manifest.trim() : "";
    // Preserve distinct plugin identities (e.g. `ink-board-tools` vs `board-tools`, or two
    // manifests with the same name) instead of collapsing prefixes.
    const owner =
      normalizeInkPluginName(rawName) === "electronics"
        ? "electronics"
        : manifestId
          ? `${rawName}@${manifestId}`
          : `${rawName}#${entryIndex}`;
    const before = pluginCommands.length;
    addUniqueCommands(pluginCommands, seenPlugin, cmds);
    addUniqueCommands(pluginCommands, seenPlugin, aliases);
    for (let i = before; i < pluginCommands.length; i += 1) {
      pluginOwners[pluginCommands[i]!] = owner;
    }
  }

  return { builtinTools, pluginCommands, pluginOwners, disabled, declaredCommands };
}

function parseManifest(value: Record<string, unknown> | null) {
  if (
    value?.ok !== true ||
    value.schema_version !== 1 ||
    typeof value.manifest_digest !== "string" ||
    !value.manifest_digest.trim() ||
    typeof value.binary_version !== "string" ||
    !value.binary_version.trim()
  )
    return null;
  // The command list and help output cannot establish which tools MCP exposes.
  const commands = parseStrictStringList(value.commands)?.filter((name) =>
    INK_COMMAND_PATTERN.test(name),
  );
  if (!commands?.length) return null;
  const installedOperations: InstalledOperation[] = [];
  if (Array.isArray(value.operations)) {
    for (const op of value.operations) {
      if (!isRecord(op) || op.available !== true) continue;
      const id = op.id;
      if (id === "print.fit") {
        if (op.writes !== false) continue;
      } else {
        if (op.writes !== true) continue;
        if (id !== "mesh" && id !== "drawing" && id !== "step.export" && id !== "print.slice")
          continue;
      }
      const path = parseStrictStringList(op.cli_path);
      const flags = parseStrictStringList(op.flags);
      if (flags && path?.every((word) => INK_COMMAND_PATTERN.test(word)) && path.join(".") === id) {
        installedOperations.push({ id, flags, formats: op.output_formats });
      }
    }
  }
  const mcpTools = Array.isArray(value.operations)
    ? value.operations.flatMap((operation: unknown) =>
        isRecord(operation) &&
        operation.available === true &&
        typeof operation.mcp_tool === "string"
          ? [operation.mcp_tool]
          : [],
      )
    : [];
  return {
    commands,
    installedOperations,
    mcpTools: [...new Set(mcpTools)],
    manifestDigest: value.manifest_digest,
    binaryVersion: value.binary_version,
  };
}

type CommandSurface = ParsedInkHelpCapabilities | NonNullable<ReturnType<typeof parseManifest>>;

// Schema 1 flattens packages, built-ins and external commands into a single list.
// Only the plugin listing identifies owners, aliases and unhealthy executables.
function mergeParsedCapabilities(
  binary: string,
  surface: CommandSurface,
  plugins: ParsedInkPluginsCapabilities | null,
): LocalInkBinaryCapabilities {
  const manifest = "commands" in surface;
  const builtinTools = [
    ...new Set([...(manifest ? [] : surface.builtinTools), ...(plugins?.builtinTools ?? [])]),
  ];
  const pluginCommands =
    plugins?.pluginCommands ??
    (!manifest && !surface.coreCommands.includes("plugins") ? surface.pluginCommands : []);
  const owned = manifest
    ? surface.commands.filter(
        (name) => !plugins?.declaredCommands.has(name) && !builtinTools.includes(name),
      )
    : [];
  const packageCommands = manifest
    ? owned.filter((name) =>
        ["effort", "flow", "solve", "topology", "parts", "share"].includes(name),
      )
    : surface.packageCommands;
  const coreCommands = manifest
    ? owned.filter((name) => !packageCommands.includes(name))
    : surface.coreCommands;
  const commands = [
    ...new Set([...coreCommands, ...packageCommands, ...builtinTools, ...pluginCommands]),
  ];
  return {
    binary,
    ...(manifest
      ? {
          manifestDigest: surface.manifestDigest,
          binaryVersion: surface.binaryVersion,
          mcpTools: surface.mcpTools,
          installedOperations: surface.installedOperations,
        }
      : {}),
    probed: commands.length > 0,
    commands,
    coreCommands,
    packageCommands,
    builtinTools,
    pluginCommands,
    pluginOwners: plugins?.pluginOwners ?? {},
  };
}

function statToken(path: string, followSymlinks: boolean): string {
  try {
    const st = followSymlinks
      ? NodeFS.statSync(path, { bigint: true })
      : NodeFS.lstatSync(path, { bigint: true });
    return `${st.dev}:${st.ino}:${st.mode}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch {
    return "missing";
  }
}

function readEnvValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") return env[name];
  if (env[name] !== undefined) return env[name];
  const target = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === target) return value;
  }
  return undefined;
}

function stripVerbatimPrefix(raw: string): string {
  if (raw.startsWith("\\\\?\\UNC\\") || raw.startsWith("\\\\?\\unc\\")) {
    return `\\\\${raw.slice(8)}`;
  }
  if (raw.startsWith("\\\\?\\") || raw.startsWith("//?/")) {
    return raw.slice(4);
  }
  return raw;
}

function isAbsoluteAnyPlatform(raw: string): boolean {
  return raw.startsWith("/") || raw.startsWith("\\") || /^[A-Za-z]:[\\/]/u.test(raw);
}

/** Appends segments onto `base` without lexically collapsing `..` so OS symlinks resolve like Rust's `PathBuf::push`. */
function rawJoinPreservingDotDot(base: string, segments: readonly string[]): string {
  if (segments.length === 0) return base;
  const trimmedBase =
    base.length > 1 && (base.endsWith("/") || base.endsWith("\\")) ? base.slice(0, -1) : base;
  return `${trimmedBase}${NodePath.sep}${segments.join(NodePath.sep)}`;
}

/**
 * Joins a manifest `executable` path onto `baseDir` the same way `ink-cli/src/winpath.rs` does:
 * splitting on both `/` and `\` on every OS and keeping `..` uncollapsed for OS symlink resolution.
 */
function joinManifestExecutable(
  baseDir: string,
  rawExecutable: string,
): { readonly path: string; readonly relativeSegments: readonly string[] | null } {
  const cleaned = stripVerbatimPrefix(rawExecutable.trim());
  if (isAbsoluteAnyPlatform(cleaned)) {
    return { path: cleaned, relativeSegments: null };
  }
  const relativeSegments = cleaned.split(/[\\/]+/u).filter((seg) => seg.length > 0 && seg !== ".");
  return {
    path: rawJoinPreservingDotDot(NodePath.resolve(baseDir), relativeSegments),
    relativeSegments,
  };
}

function resolveCandidateExecutablePaths(
  baseDir: string,
  rawExecutable: string,
  platform: NodeJS.Platform,
): ReadonlyArray<{ readonly path: string; readonly relativeSegments: readonly string[] | null }> {
  const base = joinManifestExecutable(baseDir, rawExecutable);
  const paths = [base];
  if (platform === "win32") {
    if (!hasWindowsExeExtension(base.path)) {
      for (const ext of WINDOWS_EXE_EXTENSIONS) {
        const segs =
          base.relativeSegments && base.relativeSegments.length > 0
            ? [...base.relativeSegments.slice(0, -1), `${base.relativeSegments.at(-1)!}${ext}`]
            : null;
        paths.push({ path: `${base.path}${ext}`, relativeSegments: segs });
      }
    }
  }
  return paths;
}

function readManifestExecutableCandidates(
  manifestPath: string,
  canonicalManifestPath: string,
  platform: NodeJS.Platform,
): ReadonlyArray<{
  readonly executable: string;
  readonly root: string;
  readonly relativeSegments: readonly string[] | null;
}> {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
    if (!isRecord(parsed) || typeof parsed.executable !== "string") return [];
    const raw = parsed.executable.trim();
    if (!raw) return [];
    const roots = new Set([
      NodePath.dirname(manifestPath),
      NodePath.dirname(canonicalManifestPath),
    ]);
    const out: Array<{
      readonly executable: string;
      readonly root: string;
      readonly relativeSegments: readonly string[] | null;
    }> = [];
    const seen = new Set<string>();
    const looksLikePath = isAbsoluteAnyPlatform(raw) || raw.includes("/") || raw.includes("\\");
    for (const root of roots) {
      for (const candidate of resolveCandidateExecutablePaths(root, raw, platform)) {
        if (!looksLikePath && !isFile(candidate.path)) continue;
        const key = `${root}\0${candidate.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          executable: candidate.path,
          root,
          relativeSegments: candidate.relativeSegments,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Stamps `package.json` and `node_modules` along `execPath`'s ancestors up to `root`, matching
 * `ink-cli/src/cli/plugins.rs`'s `package_dir` (including lexical `..` segments and deep trees).
 */
function stampPluginPackageHealth(
  execPath: string,
  root: string,
  relativeSegments: readonly string[] | null,
): string[] {
  const normalizedRoot = NodePath.resolve(root);
  const dirsToStamp: string[] = [];
  const seenDirs = new Set<string>();
  const addDir = (dir: string) => {
    if (seenDirs.has(dir)) return;
    seenDirs.add(dir);
    dirsToStamp.push(dir);
  };

  if (relativeSegments && relativeSegments.length > 0) {
    // Keep `..` uncollapsed when forming each prefix so `current/..` resolves through `current`'s
    // symlink target in the OS, matching Rust's `PathBuf::ancestors()`.
    for (let len = relativeSegments.length - 1; len >= 0; len -= 1) {
      addDir(rawJoinPreservingDotDot(normalizedRoot, relativeSegments.slice(0, len)));
    }
  } else {
    let cur = NodePath.dirname(execPath);
    while (!seenDirs.has(cur)) {
      const rel = NodePath.relative(normalizedRoot, cur);
      const insideRoot = rel === "" || (!rel.startsWith("..") && !NodePath.isAbsolute(rel));
      if (!insideRoot) break;
      addDir(cur);
      if (cur === normalizedRoot) break;
      const parent = NodePath.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  return dirsToStamp.flatMap((dir) => {
    const pkgJson = rawJoinPreservingDotDot(dir, ["package.json"]);
    const nodeModules = rawJoinPreservingDotDot(dir, ["node_modules"]);
    return [
      `${dir}=${statToken(dir, true)}|${statToken(dir, false)}`,
      `${pkgJson}=${statToken(pkgJson, true)}`,
      `${nodeModules}=${statToken(nodeModules, true)}`,
    ];
  });
}

function stampBunRuntime(pathEnv: string, homeDir: string, platform: NodeJS.Platform): string {
  const bunNames = platform === "win32" ? ["bun.exe", "bun.cmd", "bun.bat"] : ["bun"];
  const candidates: string[] = [];
  if (homeDir) {
    for (const name of bunNames) {
      candidates.push(NodePath.join(homeDir, ".bun", "bin", name));
    }
  }
  for (const dir of splitEnvPaths(pathEnv, platform)) {
    for (const name of bunNames) {
      const candidate = NodePath.join(dir, name);
      if (isFile(candidate)) {
        candidates.push(candidate);
        break;
      }
    }
  }
  return [...new Set(candidates)]
    .toSorted()
    .map((candidate) => `${candidate}=${statToken(candidate, true)}`)
    .join(",");
}

function splitEnvPaths(value: string | undefined, platform: NodeJS.Platform): string[] {
  if (!value) return [];
  const delimiter = platform === "win32" ? ";" : ":";
  return value
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Builds the sanitized subprocess env for local capability probing.
 * Strips `INK_CLOUD_API_KEY` case-insensitively so Windows mixed-case env keys can never leak.
 */
function buildLocalInkSubprocessEnv(
  toolbelt: ProbeToolbelt,
  env?: Readonly<Record<string, string | undefined>>,
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  const source = env ?? process.env;
  for (const [key, value] of Object.entries(source)) {
    const upper = key.toUpperCase();
    if (upper === INK_CLOUD_API_KEY_ENV) continue;
    if (toolbelt.path && upper === "PATH") continue;
    if (toolbelt.inkPath && upper === "INK_PATH") continue;
    if (toolbelt.inkPlugins && upper === "INK_PLUGINS") continue;
    sanitized[key] = value;
  }
  if (toolbelt.path) sanitized.PATH = toolbelt.path;
  if (toolbelt.inkPath) sanitized.INK_PATH = toolbelt.inkPath;
  if (toolbelt.inkPlugins) sanitized.INK_PLUGINS = toolbelt.inkPlugins;
  return sanitized;
}

/** The home, XDG config and `INK_PLUGINS` values `ink` reads to find plugins. */
function readPluginEnv(probeEnv: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  return {
    homeDir:
      readEnvValue(probeEnv, "HOME", platform) ||
      readEnvValue(probeEnv, "USERPROFILE", platform) ||
      NodeOS.homedir(),
    xdgConfigHome: readEnvValue(probeEnv, "XDG_CONFIG_HOME", platform) || "",
    inkPluginsEnv: readEnvValue(probeEnv, "INK_PLUGINS", platform) ?? "",
  };
}

/** Collects plugin directories and manifest paths from all locations `ink` scans. */
function discoverLocalPluginLocations(input: {
  readonly inkBin: string | null;
  readonly toolbelt: ProbeToolbelt;
  readonly probeEnv: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
}): { readonly pluginDirs: readonly string[]; readonly manifestPaths: readonly string[] } {
  const { inkBin, toolbelt, probeEnv, platform } = input;
  const { homeDir, xdgConfigHome, inkPluginsEnv } = readPluginEnv(probeEnv, platform);

  const pluginDirs = new Set<string>();
  const manifestPaths = new Set<string>();

  const addPluginDir = (dir: string) => {
    const resolved = NodePath.resolve(dir);
    pluginDirs.add(resolved);
    if (!isDir(resolved)) return;
    try {
      for (const name of NodeFS.readdirSync(resolved).toSorted()) {
        if (name.endsWith(".ink-plugin.json")) {
          manifestPaths.add(NodePath.join(resolved, name));
        }
      }
    } catch {
      // Unreadable plugin directory still contributes its stat token below.
    }
  };

  for (const manifest of toolbelt.pluginManifests) {
    const resolved = NodePath.resolve(manifest);
    manifestPaths.add(resolved);
    pluginDirs.add(NodePath.dirname(resolved));
  }
  if (inkBin) {
    const resolvedBin = NodePath.resolve(inkBin);
    const canonicalBin = canonicalizePath(inkBin);
    addPluginDir(NodePath.join(NodePath.dirname(resolvedBin), "plugins"));
    addPluginDir(NodePath.join(NodePath.dirname(canonicalBin), "plugins"));
  }
  if (homeDir) addPluginDir(NodePath.join(homeDir, ".ink", "plugins"));
  if (xdgConfigHome) addPluginDir(NodePath.join(xdgConfigHome, "ink", "plugins"));
  for (const entry of splitEnvPaths(inkPluginsEnv, platform)) {
    const resolved = NodePath.resolve(entry);
    if (isDir(resolved)) addPluginDir(resolved);
    else {
      manifestPaths.add(resolved);
      pluginDirs.add(NodePath.dirname(resolved));
    }
  }

  return {
    pluginDirs: [...pluginDirs].toSorted(),
    manifestPaths: [...manifestPaths].toSorted(),
  };
}

/**
 * Builds a deterministic fingerprint for the binary and every plugin health input `ink` reads.
 * Returns null if the binary does not exist on disk (so synthetic/missing paths are never cached).
 */
function computeLocalProbeFingerprint(input: {
  readonly inkBin: string;
  readonly toolbelt: ProbeToolbelt;
  readonly probeEnv: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
}): string | null {
  const { inkBin, toolbelt, probeEnv, platform } = input;
  const targetStat = statToken(inkBin, true);
  if (targetStat === "missing" || !isFile(inkBin)) return null;

  const canonicalBin = canonicalizePath(inkBin);
  const linkStat = statToken(inkBin, false);
  const { homeDir, xdgConfigHome, inkPluginsEnv } = readPluginEnv(probeEnv, platform);
  const inkNoPlugins = readEnvValue(probeEnv, "INK_NO_PLUGINS", platform) ?? "";
  const pathEnv = readEnvValue(probeEnv, "PATH", platform) ?? "";
  const { pluginDirs, manifestPaths } = discoverLocalPluginLocations({
    inkBin,
    toolbelt,
    probeEnv,
    platform,
  });

  const dirStamps = pluginDirs.map(
    (dir) => `${dir}=${statToken(dir, true)}|${statToken(dir, false)}`,
  );
  const manifestStamps = manifestPaths.map((manifest) => {
    const canonicalManifest = canonicalizePath(manifest);
    const execStamps = readManifestExecutableCandidates(
      manifest,
      canonicalManifest,
      platform,
    ).flatMap(({ executable, root, relativeSegments }) => [
      `${executable}=${statToken(executable, true)}|${statToken(executable, false)}`,
      ...stampPluginPackageHealth(executable, root, relativeSegments),
    ]);
    return `${manifest}->${canonicalManifest}=${statToken(manifest, true)}|${statToken(manifest, false)}[${execStamps.join(";")}]`;
  });

  return [
    `bin=${NodePath.resolve(inkBin)}`,
    `real=${canonicalBin}`,
    `stat=${targetStat}`,
    `lstat=${linkStat}`,
    `noPlugins=${inkNoPlugins}`,
    `inkPlugins=${inkPluginsEnv}`,
    `home=${homeDir}`,
    `xdg=${xdgConfigHome}`,
    `path=${pathEnv}`,
    `bun=${stampBunRuntime(pathEnv, homeDir, platform)}`,
    `dirs=${dirStamps.join(",")}`,
    `manifests=${manifestStamps.join(",")}`,
  ].join("\n");
}

function unprobedCapabilities(binary: string): LocalInkBinaryCapabilities {
  return {
    binary,
    probed: false,
    commands: [],
    coreCommands: [],
    packageCommands: [],
    builtinTools: [],
    pluginCommands: [],
    pluginOwners: Object.create(null) as Record<string, string>,
  };
}

/**
 * Probes `toolbelt.inkBin` for its installed capabilities and healthy plugins.
 * Cached by binary identity and plugin-discovery state; transient failures and mid-probe changes
 * are never cached (a mid-probe binary/plugin swap retries once against the new snapshot).
 */
export async function probeLocalInkCapabilities(input: {
  readonly toolbelt: ProbeToolbelt;
  readonly projectRoot?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly runCli?: RunCli;
  readonly bypassCache?: boolean;
}): Promise<LocalInkBinaryCapabilities | null> {
  const inkBin = input.toolbelt.inkBin;
  if (!inkBin) return null;

  const platform: NodeJS.Platform =
    input.platform ?? (NodePath.delimiter === ";" ? "win32" : "linux");
  const probeEnv = buildLocalInkSubprocessEnv(input.toolbelt, input.env);
  const runner = input.runCli ?? runInkCli;

  const runAttempt = async (remainingRetries: number): Promise<LocalInkBinaryCapabilities> => {
    const preFingerprint = computeLocalProbeFingerprint({
      inkBin,
      toolbelt: input.toolbelt,
      probeEnv,
      platform,
    });
    if (input.runCli === undefined && preFingerprint === null) {
      return unprobedCapabilities(inkBin);
    }

    const cacheKey = !input.bypassCache ? preFingerprint : null;
    if (cacheKey !== null) {
      const cached = capabilitiesCache.get(cacheKey);
      if (cached) return cached;
      const inflight = inFlightProbes.get(cacheKey);
      if (inflight) return inflight;
    }

    const probeCwd =
      input.projectRoot && isDir(input.projectRoot)
        ? input.projectRoot
        : isDir(NodePath.dirname(NodePath.resolve(inkBin)))
          ? NodePath.dirname(NodePath.resolve(inkBin))
          : process.cwd();

    const work = (async (): Promise<LocalInkBinaryCapabilities> => {
      try {
        const run = (args: readonly string[]) =>
          runner(inkBin, args, {
            cwd: probeCwd,
            timeoutMs: LOCAL_PROBE_TIMEOUT_MS,
            maxBuffer: LOCAL_PROBE_MAX_BUFFER,
            env: probeEnv,
          });
        const probe = await run(["capabilities", "--json"]);
        if (probe.timedOut || probe.code === null) return unprobedCapabilities(inkBin);
        const manifest = parseJsonEnvelope(probe.stdout);
        let surface: CommandSurface | null;
        if (probe.code === 0) {
          surface = parseManifest(manifest);
          if (!surface) return unprobedCapabilities(inkBin);
        } else {
          // Pre-Wave-6 Ink returns this exact error. Other failures must stay retryable.
          const error = manifest?.error;
          const message = isRecord(error) ? error.message : probe.stderr.trim();
          if (message !== "unknown command 'capabilities'") return unprobedCapabilities(inkBin);
          const help = await run(["--help"]);
          if (help.timedOut || help.code !== 0) return unprobedCapabilities(inkBin);
          surface = parseInkHelpCapabilities(help.stdout);
        }
        const hasPluginsCommand = (
          "commands" in surface ? surface.commands : surface.coreCommands
        ).includes("plugins");
        let plugins = null;
        if (hasPluginsCommand) {
          const listing = await run(["plugins", "list", "--json"]);
          if (listing.timedOut) return unprobedCapabilities(inkBin);
          if (listing.code === 0) plugins = parseInkPluginsJsonCapabilities(listing.stdout);
        }
        // A flat list alone cannot distinguish a broken external command from a native one.
        if ("commands" in surface && hasPluginsCommand && !plugins)
          return unprobedCapabilities(inkBin);
        const result = mergeParsedCapabilities(inkBin, surface, plugins);
        if (preFingerprint !== null) {
          const postFingerprint = computeLocalProbeFingerprint({
            inkBin,
            toolbelt: input.toolbelt,
            probeEnv,
            platform,
          });
          if (postFingerprint !== preFingerprint) {
            if (postFingerprint === null) return unprobedCapabilities(inkBin);
            if (remainingRetries > 0) return runAttempt(remainingRetries - 1);
            return unprobedCapabilities(inkBin);
          }
          if (result.probed && (!hasPluginsCommand || plugins) && cacheKey !== null) {
            rememberBounded(capabilitiesCache, cacheKey, result, MAX_CAPABILITY_CACHE_ENTRIES);
          }
        }
        return result;
      } catch {
        return unprobedCapabilities(inkBin);
      }
    })();

    if (cacheKey !== null) {
      inFlightProbes.set(cacheKey, work);
      void work.finally(() => {
        if (inFlightProbes.get(cacheKey) === work) {
          inFlightProbes.delete(cacheKey);
        }
      });
    }

    return work;
  };

  return runAttempt(MAX_FINGERPRINT_RETRIES);
}

function binaryToolbelt(binary: string): ProbeToolbelt {
  return { inkBin: binary, path: "", inkPath: null, inkPlugins: null, pluginManifests: [] };
}

function operationWithFlags(
  ops: readonly InstalledOperation[] | undefined,
  id: string,
  required: readonly string[],
) {
  return ops?.find((op) => op.id === id && required.every((flag) => op.flags.includes(flag)));
}

const fitFlags = ["machine", "target"];
const sliceFlags = [
  ...fitFlags,
  "material",
  "intent",
  "verify",
  "no-arcs",
  "json",
  "gcode",
  "gcode-3mf",
];

/** Both print surfaces use the same slicer. A slice can also need fit to verify its sources. */
export async function supportsLocalPrint(
  binary: string,
  unified: boolean,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
) {
  const toolbelt = binaryToolbelt(binary);
  if (unified) {
    const caps = await probeLocalInkCapabilities({ toolbelt, env, platform });
    if (!caps?.commands.includes("print")) return false;
    const ops = caps.installedOperations;
    if (ops) {
      return Boolean(
        operationWithFlags(ops, "print.fit", fitFlags) &&
        operationWithFlags(ops, "print.slice", sliceFlags),
      );
    }
  }
  // The standalone and pre-manifest slicers describe both forms in one usage message.
  const key = JSON.stringify([binary, unified, statToken(binary, true), env.PATH ?? env.Path]);
  const cached = printHelpCache.get(key);
  if (cached) return cached;
  const check = runInkCli(binary, unified ? ["print", "--help"] : ["--help"], {
    cwd: NodePath.dirname(binary),
    env: buildLocalInkSubprocessEnv(toolbelt, env),
    timeoutMs: LOCAL_PROBE_TIMEOUT_MS,
    maxBuffer: LOCAL_PROBE_MAX_BUFFER,
  })
    .then(({ code, timedOut, stdout }) => {
      if (timedOut || code !== 0) return false;
      const flags = new Set(stdout.match(/--[a-z0-9-]+/gu));
      return (
        /\b(?:print|ink-slicer) fit\s/u.test(stdout) &&
        (!unified || stdout.includes("print slice ")) &&
        sliceFlags.every((flag) => flags.has("--" + flag))
      );
    })
    .catch(() => false);
  rememberBounded(printHelpCache, key, check, MAX_CAPABILITY_CACHE_ENTRIES);
  const supported = await check;
  if (!supported && printHelpCache.get(key) === check) printHelpCache.delete(key);
  return supported;
}

/** Only trust known argument shapes. A plugin name alone says nothing about its outputs. */
export async function probeInkExports(
  binary: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  runCli: RunCli = runInkCli,
) {
  const toolbelt = binaryToolbelt(binary);
  const caps = await probeLocalInkCapabilities({ toolbelt, projectRoot: cwd, env, runCli });
  const installed = (command: string) => caps?.commands.includes(command) === true;
  const ops = caps?.installedOperations;
  const operation = (id: string, ...required: string[]) => operationWithFlags(ops, id, required);
  // Pre-manifest binaries and early schema 1 lack output metadata. Ask the parser itself.
  const help = async (...path: string[]) => {
    const result = await runCli(binary, [...path, "--help"], {
      cwd,
      env: buildLocalInkSubprocessEnv(toolbelt, env),
      timeoutMs: LOCAL_PROBE_TIMEOUT_MS,
    }).catch(() => null);
    return result?.code === 0 && !result.timedOut ? result.stdout : "";
  };
  const drawing = async () => {
    const op = operation("drawing", "out", "target", "json");
    if (ops && !op) return null;
    const projection = !op || (op.flags.includes("dpi") && op.flags.includes("projection"));
    if (op && op.formats !== undefined) {
      const extensions =
        isRecord(op.formats) && parseStrictStringList(op.formats.out_file_extensions);
      if (!extensions || !extensions.includes("pdf") || !installed("drawing")) return null;
      return { command: "drawing", supportsPng: extensions.includes("png") && projection };
    }
    for (const command of ["drawing", "draw"]) {
      if (!installed(command)) continue;
      const usage = await help(command);
      if (
        /--out\s+\S+\.pdf\b/i.test(usage) &&
        usage.includes("--json") &&
        usage.includes("--target")
      ) {
        return {
          command,
          supportsPng: projection && usage.includes("--dpi") && usage.includes("--projection"),
        };
      }
    }
    return null;
  };
  const step = async () => {
    if (!installed("step")) return null;
    const op = operation("step.export", "threads", "target");
    if (ops && !op) return null;
    // The registry supplies default flags for external STEP plugins of unknown vintage.
    if (op && !caps?.pluginCommands.includes("step"))
      return { freeform: op.flags.includes("freeform") };
    const actions = parseJsonEnvelope(await help("step", "export"))?.actions;
    const usage = isRecord(actions) ? actions.export : null;
    return typeof usage === "string" &&
      usage.includes("--target") &&
      /--threads\s+[^\]]*tap-drill/.test(usage)
      ? { freeform: (!op || op.flags.includes("freeform")) && usage.includes("--freeform") }
      : null;
  };
  const print = async () => {
    // Schema 1 predates the built-in print command. An older standalone slicer can coexist with it.
    const legacy = !installed("print") && installed("slicer");
    const op = legacy ? undefined : operation("print.slice", "machine", "target", "verify", "json");
    if (!legacy && (!installed("print") || (ops && !op))) return null;
    const path = legacy ? ["slicer"] : ["print", "slice"];
    if (op && op.formats !== undefined) {
      const formats = op.formats;
      const machines = (flag: string) =>
        isRecord(formats) && op.flags.includes(flag)
          ? (parseStrictStringList(formats[flag]) ?? [])
          : [];
      return { path, plain: machines("gcode"), packaged: machines("gcode-3mf") };
    }
    const usage = await help(...path);
    if (!["--verify", "--target", "--json"].every((flag) => usage.includes(flag))) return null;
    const names =
      /--machine\s+<preset>\s+([^\n(]+)/
        .exec(usage)?.[1]
        ?.split("|")
        .map((name) => name.trim()) ?? [];
    return {
      path,
      plain: (!op || op.flags.includes("gcode")) && /--gcode\s/.test(usage) ? names : [],
      // Before per-machine capabilities the only built-in packager was for the X2D.
      packaged:
        (!op || op.flags.includes("gcode-3mf")) && usage.includes("--gcode-3mf")
          ? names.filter((name) => name === "x2d")
          : [],
    };
  };
  const [sheet, cad, slicer] = await Promise.all([drawing(), step(), print()]);
  return {
    probed: caps?.probed === true,
    mesh: installed("mesh") && (!ops || !!operation("mesh", "out", "target")),
    drawing: sheet,
    step: cad,
    print: slicer,
  };
}
