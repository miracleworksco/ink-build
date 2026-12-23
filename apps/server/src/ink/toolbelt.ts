// oxlint-disable effecttsgo/node-builtin-import -- Resolves local ink CLI, catalog, graduated plugins, and SKILL.md paths for agent threads.
import { applyShellEnvironment, mergePathValues, setWindowsPath } from "@t3tools/shared/shell";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  DEFAULT_BUILDER_ALTITUDE,
  isBuilderAltitude,
  readActiveShopProfile,
  type BuilderAltitude,
} from "./benchStore.ts";
import type { InkRuntimeMode } from "./engine/types.ts";
import {
  BUILTIN_MECHANICAL_CAPABILITIES,
  canonicalizePath,
  computeInkWorkerRayonThreads,
  isBuiltinMechanicalPluginName,
  isDir,
  isFile,
  isInkCliBinaryName,
  isRecord,
  readInkBundleManifest,
} from "./inkUtil.ts";

const GRADUATED_PLUGIN_DIRS = ["verify", "bom", "buy", "step", "drawings", "hw"] as const;

export interface InkToolbeltResolutionInput {
  readonly inkCli: string | null;
  readonly inkEngineBin: string | null;
  readonly projectDir: string | null;
  readonly cwd: string;
  readonly homeDir?: string;
  readonly platform: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Set when the engine launch already knows it is the unified single `ink` binary. */
  readonly runtimeMode?: InkRuntimeMode;
}

export interface InkToolbeltEnv {
  readonly path: string;
  readonly inkBin: string | null;
  readonly inkPath: string | null;
  readonly inkPlugins: string | null;
  readonly skillPath: string | null;
  readonly builderAltitude: BuilderAltitude;
  readonly pluginManifests: readonly string[];
  readonly runtimeMode?: InkRuntimeMode;
}

export const WINDOWS_EXE_EXTENSIONS = [".exe", ".cmd", ".bat"] as const;

export function stripSurroundingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function hasWindowsExeExtension(candidate: string): boolean {
  const lower = candidate.toLowerCase();
  return WINDOWS_EXE_EXTENSIONS.some((ext) => lower.endsWith(ext)) || lower.endsWith(".ps1");
}

/** Joins a manifest-relative path that may mix `/` and `\` onto `baseDir`. */
function resolveManifestPath(baseDir: string, rawPath: string): string {
  const cleaned = stripSurroundingQuotes(rawPath);
  if (
    NodePath.isAbsolute(cleaned) ||
    /^[A-Za-z]:[\\/]/.test(cleaned) ||
    cleaned.startsWith("\\\\")
  ) {
    return cleaned;
  }
  const segments = cleaned.split(/[\\/]+/).filter((seg) => seg.length > 0 && seg !== ".");
  return NodePath.resolve(baseDir, ...segments);
}

function isExecutable(candidate: string, platform: NodeJS.Platform): boolean {
  if (!isFile(candidate)) return false;
  if (platform === "win32") return true;
  try {
    NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves a single executable path, handling surrounding quotes, spaces, and Windows
 * `.exe`/`.cmd`/`.bat` suffix fallback when `platform === "win32"`.
 */
export function resolveExecutablePath(
  rawPath: string | null | undefined,
  platform: NodeJS.Platform,
  baseDir?: string,
): string | null {
  if (!rawPath) return null;
  const cleaned = stripSurroundingQuotes(rawPath);
  if (!cleaned) return null;
  const resolved = baseDir ? resolveManifestPath(baseDir, cleaned) : NodePath.resolve(cleaned);
  if (isExecutable(resolved, platform)) return resolved;
  if (platform === "win32" && !hasWindowsExeExtension(resolved)) {
    for (const ext of WINDOWS_EXE_EXTENSIONS) {
      const withExt = `${resolved}${ext}`;
      if (isExecutable(withExt, platform)) return withExt;
    }
  }
  return null;
}

export function siblingInkCli(engineBin: string | null, platform: NodeJS.Platform): string | null {
  if (!engineBin) return null;
  const binDir = NodePath.dirname(NodePath.resolve(stripSurroundingQuotes(engineBin)));
  return resolveExecutablePath("ink", platform, binDir);
}

function splitDelimited(value: string | undefined, delimiter: string): string[] {
  if (!value) return [];
  return value
    .split(delimiter)
    .map((entry) => stripSurroundingQuotes(entry))
    .filter((entry) => entry.length > 0);
}

export function findOnPath(
  name: string,
  pathDirs: readonly string[],
  platform: NodeJS.Platform,
): string | null {
  const candidates =
    platform === "win32" && !hasWindowsExeExtension(name)
      ? [...WINDOWS_EXE_EXTENSIONS.map((ext) => `${name}${ext}`), name]
      : [name];
  for (const dir of pathDirs) {
    for (const candidateName of candidates) {
      const full = NodePath.join(dir, candidateName);
      if (isExecutable(full, platform)) return full;
    }
  }
  return null;
}

/** Collect likely Miracle Works checkouts near a project or binary. */
function candidateInkRoots(...seeds: (string | null)[]): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string | null | undefined) => {
    if (!dir) return;
    const resolved = NodePath.resolve(dir);
    if (seen.has(resolved) || !isDir(resolved)) return;
    seen.add(resolved);
    roots.push(resolved);
  };

  // Walk upward from projectDir, cwd, and binary locations looking for `plugins/`, `catalog/` or an Ink checkout.
  for (const seed of new Set(seeds)) {
    if (!seed) continue;
    let cur = isDir(seed) ? NodePath.resolve(seed) : NodePath.dirname(NodePath.resolve(seed));
    for (let depth = 0; depth < 7; depth++) {
      if (isDir(NodePath.join(cur, "plugins")) || isDir(NodePath.join(cur, "catalog"))) {
        add(cur);
      }
      if (isDir(NodePath.join(cur, "ink"))) {
        add(NodePath.join(cur, "ink"));
      }
      const siblingMwInk = NodePath.join(cur, "miracleworks", "ink");
      if (isDir(siblingMwInk)) {
        add(siblingMwInk);
      }
      const parent = NodePath.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  return roots;
}

// Commands reserved by the unified CLI, including its tool aliases. A plugin may also
// offer commands of its own, so the manifest's name alone isn't enough to decide.
const UNIFIED_COMMANDS = new Set<string>([
  ...BUILTIN_MECHANICAL_CAPABILITIES,
  "flow",
  "topology",
  "solve",
  "effort",
  "share",
  "engine",
  "print-bridge",
  "print-server",
  "bench",
  "drawing",
  "check",
  "eval",
  "bounds",
  "mass",
  "slice",
  "mesh",
  "components",
  "interfere",
  "require",
  "ray",
  "distance",
  "render",
  "print-check",
  "spec",
  "std",
  "shop",
  "plugins",
  "doctor",
  "mcp",
  "help",
]);

function readPluginManifestInfo(manifestPath: string, builtins: readonly string[]) {
  try {
    const raw = NodeFS.readFileSync(manifestPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const name =
      typeof parsed.name === "string" && parsed.name.trim().length > 0
        ? parsed.name.trim()
        : NodePath.basename(manifestPath);
    const executable =
      typeof parsed.executable === "string" && parsed.executable.trim().length > 0
        ? parsed.executable.trim()
        : null;
    const builtIn =
      Array.isArray(parsed.commands) && parsed.commands.length > 0
        ? parsed.commands.every(
            (command) =>
              isRecord(command) &&
              typeof command.name === "string" &&
              (UNIFIED_COMMANDS.has(command.name) || builtins.includes(command.name)),
          )
        : isBuiltinMechanicalPluginName(name) ||
          isBuiltinMechanicalPluginName(NodePath.basename(manifestPath));
    return { name, executable, builtIn };
  } catch {
    return null;
  }
}

function listManifestsInDir(dir: string): string[] {
  if (!isDir(dir)) return [];
  try {
    return NodeFS.readdirSync(dir)
      .filter((name) => name.endsWith(".ink-plugin.json"))
      .toSorted()
      .map((name) => NodePath.join(dir, name))
      .filter((candidate) => isFile(candidate));
  } catch {
    return [];
  }
}

/** Resolves PATH, INK_BIN, INK_PATH, INK_PLUGINS, and INK_SKILL_PATH for Ink Build agent sessions. */
export function resolveInkToolbeltEnv(input: InkToolbeltResolutionInput): InkToolbeltEnv {
  const { platform } = input;
  const delimiter = platform === "win32" ? ";" : ":";
  const env = input.env ?? process.env;
  const homeDir = input.homeDir ?? NodeOS.homedir();

  // PATH + INK_BIN
  const rawPathEnv = env.PATH ?? (platform === "win32" ? env.Path : undefined);
  const initialPathDirs = splitDelimited(rawPathEnv, delimiter);
  const explicitInkBin = env.INK_BIN ? stripSurroundingQuotes(env.INK_BIN) || null : null;
  let inkBin: string | null =
    resolveExecutablePath(input.inkCli, platform) ??
    resolveExecutablePath(explicitInkBin, platform);
  const engineIsInkCli = input.inkEngineBin !== null && isInkCliBinaryName(input.inkEngineBin);
  if (!inkBin && engineIsInkCli) {
    inkBin = resolveExecutablePath(input.inkEngineBin, platform);
  }
  inkBin ??= siblingInkCli(input.inkEngineBin, platform);
  if (!inkBin) {
    inkBin = findOnPath("ink", initialPathDirs, platform);
  }

  const bundle = inkBin ? readInkBundleManifest(inkBin) : null;
  const runtimeMode: InkRuntimeMode =
    input.runtimeMode === "unified" ||
    (inkBin !== null && (bundle?.unified === true || engineIsInkCli))
      ? "unified"
      : "separate";

  const extraPathDirs: string[] = [];
  if (inkBin) extraPathDirs.push(NodePath.dirname(inkBin));
  if (input.inkEngineBin)
    extraPathDirs.push(NodePath.dirname(NodePath.resolve(input.inkEngineBin)));
  const localBin = NodePath.join(homeDir, ".local", "bin");
  if (isDir(localBin)) extraPathDirs.push(localBin);

  const mergedPathDirs: string[] = [];
  const seenPath = new Set<string>();
  const addPathDir = (dir: string) => {
    const key = platform === "win32" ? dir.toLowerCase() : dir;
    if (seenPath.has(key)) return;
    seenPath.add(key);
    mergedPathDirs.push(dir);
  };
  for (const dir of extraPathDirs) addPathDir(dir);
  for (const dir of initialPathDirs) addPathDir(dir);

  const realBin = inkBin && canonicalizePath(inkBin);
  const binaryRoots = candidateInkRoots(realBin, inkBin, input.inkEngineBin);
  const ownRoots = [...binaryRoots, NodePath.join(homeDir, "Projects", "miracleworks", "ink")];
  const inkRoots = [...new Set([...candidateInkRoots(input.projectDir, input.cwd), ...ownRoots])];

  // INK_PATH (preserve explicit user entries, append discovered catalog dir if missing)
  const inkPathEntries: string[] = [];
  const seenInkPath = new Set<string>();
  const addInkPath = (dir: string) => {
    const resolved = NodePath.resolve(dir);
    const key = platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seenInkPath.has(key) || !isDir(resolved)) return;
    seenInkPath.add(key);
    inkPathEntries.push(resolved);
  };
  for (const entry of splitDelimited(env.INK_PATH, delimiter)) {
    addInkPath(entry);
  }
  if (inkPathEntries.length === 0) {
    if (inkBin) addInkPath(NodePath.join(NodePath.dirname(inkBin), "catalog"));
    for (const root of inkRoots) {
      addInkPath(NodePath.join(root, "catalog"));
    }
    addInkPath(NodePath.join(homeDir, ".ink", "catalog"));
  }

  // INK_PLUGINS (explicit -> exe sibling plugins -> ~/.ink/plugins -> graduated checkout plugins)
  const pluginManifests: string[] = [];
  const seenPluginNames = new Set<string>();
  const seenManifestPaths = new Set<string>();
  const addManifest = (manifestPath: string, trustWithoutExecCheck = false) => {
    const resolved = NodePath.resolve(manifestPath);
    const pathKey = platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seenManifestPaths.has(pathKey) || !isFile(resolved)) return;
    const info = readPluginManifestInfo(resolved, bundle?.builtins ?? []);
    if (!info) return;
    const nameKey = info.name.toLowerCase();
    if (seenPluginNames.has(nameKey)) return;
    if (!trustWithoutExecCheck) {
      if (runtimeMode === "unified" && info.builtIn) return;
      // Ink resolves even a bare executable beside its manifest, never on PATH.
      if (!resolveExecutablePath(info.executable, platform, NodePath.dirname(resolved))) return;
    }
    seenManifestPaths.add(pathKey);
    seenPluginNames.add(nameKey);
    pluginManifests.push(resolved);
  };

  for (const explicitEntry of splitDelimited(env.INK_PLUGINS, delimiter)) {
    if (isDir(explicitEntry)) {
      for (const manifest of listManifestsInDir(explicitEntry)) {
        addManifest(manifest, true);
      }
    } else {
      addManifest(explicitEntry, true);
    }
  }

  if (inkBin) {
    for (const manifest of listManifestsInDir(NodePath.join(NodePath.dirname(inkBin), "plugins"))) {
      addManifest(manifest);
    }
  }
  if (input.inkEngineBin) {
    for (const manifest of listManifestsInDir(
      NodePath.join(NodePath.dirname(NodePath.resolve(input.inkEngineBin)), "plugins"),
    )) {
      addManifest(manifest);
    }
  }
  for (const manifest of listManifestsInDir(NodePath.join(homeDir, ".ink", "plugins"))) {
    addManifest(manifest);
  }
  // Never around the project or where the server started: a plugin is a program, and that may be a
  // stranger's.
  for (const root of new Set(ownRoots)) {
    for (const pluginDir of GRADUATED_PLUGIN_DIRS) {
      for (const manifest of listManifestsInDir(NodePath.join(root, "plugins", pluginDir))) {
        addManifest(manifest);
      }
    }
    addManifest(NodePath.join(root, "electronics", "bin", "ink-electronics.ink-plugin.json"));
  }

  // Prefer the installed guide or the checkout that built this CLI, even through a PATH symlink.
  const binDirs = inkBin
    ? [...new Set([NodePath.dirname(realBin ?? inkBin), NodePath.dirname(inkBin)])]
    : [];
  const skill = NodePath.join("skills", "ink", "SKILL.md");
  const repoSkill = NodePath.join("plugins", "agent", skill);
  const skillPath = [
    env.INK_SKILL_PATH?.trim(),
    ...binDirs.flatMap((dir) => [NodePath.join(dir, skill), NodePath.join(dir, "..", skill)]),
    ...[...new Set([...binaryRoots, ...inkRoots])].map((root) => NodePath.join(root, repoSkill)),
    NodePath.join(homeDir, ".ink", "SKILL.md"),
    NodePath.join(homeDir, ".ink", repoSkill),
  ].find((candidate) => candidate && isFile(candidate));

  // INK_BUILDER_ALTITUDE (explicit env override -> active Shop Profile -> adaptive)
  let builderAltitude: BuilderAltitude = DEFAULT_BUILDER_ALTITUDE;
  const explicitAltitude = env.INK_BUILDER_ALTITUDE?.trim();
  if (isBuilderAltitude(explicitAltitude)) {
    builderAltitude = explicitAltitude;
  } else {
    try {
      builderAltitude = readActiveShopProfile({ env, homeDir }).profile.altitude;
    } catch {
      // An unreadable profile falls back to adaptive.
    }
  }

  return {
    path: mergedPathDirs.join(delimiter),
    inkBin,
    inkPath: inkPathEntries.length > 0 ? inkPathEntries.join(delimiter) : null,
    inkPlugins: pluginManifests.length > 0 ? pluginManifests.join(delimiter) : null,
    skillPath: skillPath ? NodePath.resolve(skillPath) : null,
    builderAltitude,
    pluginManifests,
    runtimeMode,
  };
}

/**
 * Applies resolved Ink toolbelt variables onto a mutable process environment so every
 * child agent session (Claude, Codex, ACP, Antigravity) and terminal inherits them.
 */
export function applyInkToolbeltToProcessEnv(
  toolbelt: InkToolbeltEnv,
  target: NodeJS.ProcessEnv = process.env,
): void {
  if (toolbelt.path) target.PATH = toolbelt.path;
  if (toolbelt.inkBin && !target.INK_BIN?.trim()) target.INK_BIN = toolbelt.inkBin;
  if (toolbelt.inkPath && !target.INK_PATH?.trim()) target.INK_PATH = toolbelt.inkPath;
  if (toolbelt.inkPlugins && !target.INK_PLUGINS?.trim()) target.INK_PLUGINS = toolbelt.inkPlugins;
  if (toolbelt.skillPath && !target.INK_SKILL_PATH?.trim()) {
    target.INK_SKILL_PATH = toolbelt.skillPath;
  }
  if (!target.INK_BUILDER_ALTITUDE?.trim()) {
    target.INK_BUILDER_ALTITUDE = toolbelt.builderAltitude;
  }
}

/** The engine can report its actual CLI after startup. A guide we exported
 * during discovery is not a user override when that happens. */
export function makeInkToolbeltRefresh(target: NodeJS.ProcessEnv = process.env) {
  let inferredSkill: string | null = null;
  return (input: Omit<InkToolbeltResolutionInput, "env">) => {
    if (inferredSkill && target.INK_SKILL_PATH === inferredSkill) delete target.INK_SKILL_PATH;
    const resolved = resolveInkToolbeltEnv({ ...input, env: target });
    inferredSkill = target.INK_SKILL_PATH?.trim() ? null : resolved.skillPath;
    applyInkToolbeltToProcessEnv(resolved, target);
    return resolved;
  };
}

/** Formats resolved Ink toolbelt env vars for the auto-injected `ink` stdio MCP server. */
export function buildInkMcpServerEnv(
  toolbelt: InkToolbeltEnv,
  options?: {
    readonly baseEnv?: NodeJS.ProcessEnv;
    readonly logicalCores?: number;
  },
): ReadonlyArray<{
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
}> {
  const baseEnv = options?.baseEnv ?? process.env;
  const rayonCap = baseEnv.RAYON_NUM_THREADS?.trim()
    ? null
    : computeInkWorkerRayonThreads(options?.logicalCores);
  const pairs: ReadonlyArray<readonly [string, string | null]> = [
    ["PATH", toolbelt.path],
    ["INK_BIN", toolbelt.inkBin],
    ["INK_PATH", toolbelt.inkPath],
    ["INK_PLUGINS", toolbelt.inkPlugins],
    ["INK_SKILL_PATH", toolbelt.skillPath],
    ["INK_BUILDER_ALTITUDE", toolbelt.builderAltitude],
    ["RAYON_NUM_THREADS", rayonCap === null ? null : String(rayonCap)],
  ];
  return pairs.flatMap(([name, value]) => (value ? [{ name, value, sensitive: false }] : []));
}

/**
 * Applies a desktop shell environment snapshot while preserving bundled/resolved Ink binary
 * directories at the front of PATH when the shell snapshot overwrites PATH.
 */
export function applyShellEnvironmentPreservingInkBins(
  environment: NodeJS.ProcessEnv,
  incoming: Readonly<Record<string, string | null | undefined>>,
  platform: NodeJS.Platform,
): void {
  const pathApi = platform === "win32" ? NodePath.win32 : NodePath.posix;
  const preservedInkBinDirs: string[] = [];
  for (const candidate of [environment.INK_BIN, environment.INK_ENGINE_BIN]) {
    const trimmed = candidate?.trim();
    if (!trimmed) continue;
    const dir = pathApi.dirname(trimmed);
    if (dir && !preservedInkBinDirs.includes(dir)) {
      preservedInkBinDirs.push(dir);
    }
  }
  applyShellEnvironment(environment, incoming, platform);
  if (incoming.PATH !== undefined && preservedInkBinDirs.length > 0) {
    const currentPath =
      environment.PATH ??
      (platform === "win32" ? (environment.Path ?? environment.path) : undefined);
    const mergedPath = mergePathValues(
      preservedInkBinDirs.join(platform === "win32" ? ";" : ":"),
      currentPath,
      platform,
    );
    if (mergedPath !== undefined) {
      if (platform === "win32") setWindowsPath(environment, mergedPath);
      else environment.PATH = mergedPath;
    }
  }
}
