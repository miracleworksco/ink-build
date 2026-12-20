// oxlint-disable effecttsgo/node-builtin-import -- Uses node:path posix/win32 helpers so cross-platform packaged path resolution works cleanly in tests and runtime.
import * as NodePath from "node:path";

import { mergePathValues } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

export interface BundledInkLayout {
  readonly inkRoot: string;
  readonly binDir: string;
  readonly inkEngineBin: string;
  readonly inkBin: string;
  readonly inkStepBin: string;
  readonly inkBomBin: string;
  readonly inkBuyBin: string;
  readonly pluginsDir: string;
  readonly catalogDir: string;
  readonly skillPath: string;
}

export function resolveBundledInkLayout(
  resourcesPath: string,
  platform: NodeJS.Platform,
): BundledInkLayout {
  const pathApi = platform === "win32" ? NodePath.win32 : NodePath.posix;
  const exeExt = platform === "win32" ? ".exe" : "";
  const inkRoot = pathApi.join(resourcesPath, "ink");
  const binDir = pathApi.join(inkRoot, "bin");
  return {
    inkRoot,
    binDir,
    inkEngineBin: pathApi.join(binDir, `ink-engine${exeExt}`),
    inkBin: pathApi.join(binDir, `ink${exeExt}`),
    inkStepBin: pathApi.join(binDir, `ink-step${exeExt}`),
    inkBomBin: pathApi.join(binDir, `ink-bom${exeExt}`),
    inkBuyBin: pathApi.join(binDir, `ink-buy${exeExt}`),
    pluginsDir: pathApi.join(binDir, "plugins"),
    catalogDir: pathApi.join(inkRoot, "catalog"),
    skillPath: pathApi.join(inkRoot, "skills", "ink", "SKILL.md"),
  };
}

function prependDelimitedPath(
  entry: string,
  existing: string | undefined,
  platform: NodeJS.Platform,
): string {
  const { delimiter } = platform === "win32" ? NodePath.win32 : NodePath.posix;
  const normalizeKey = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
  const existingEntries = (existing ?? "")
    .split(delimiter)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const candidate of [entry, ...existingEntries]) {
    const key = normalizeKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(candidate);
  }
  return merged.join(delimiter);
}

const isExistingFile = (fileSystem: FileSystem.FileSystem, candidate: string) =>
  fileSystem.stat(candidate).pipe(
    Effect.map((stat) => stat.type === "File"),
    Effect.orElseSucceed(() => false),
  );

const isExistingDirectory = (fileSystem: FileSystem.FileSystem, candidate: string) =>
  fileSystem.stat(candidate).pipe(
    Effect.map((stat) => stat.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );

const BUILTIN_MECHANICAL_PLUGIN_NAMES = new Set([
  "verify",
  "bom",
  "buy",
  "draw",
  "drawing",
  "drawings",
  "step",
  "parts",
]);

/** True when a `plugins/` manifest filename is a standalone build of a unified `ink` built-in. */
function isBuiltinMechanicalManifest(filename: string): boolean {
  const stem = filename
    .toLowerCase()
    .replace(/\.ink-plugin\.json$/, "")
    .replace(/^ink-/, "");
  return BUILTIN_MECHANICAL_PLUGIN_NAMES.has(stem);
}

/** Reads `bin/manifest.json` and reports whether it declares the unified single `ink` binary. */
const readIsUnifiedBundle = (fileSystem: FileSystem.FileSystem, manifestPath: string) =>
  fileSystem.readFileString(manifestPath).pipe(
    Effect.orElseSucceed(() => null),
    Effect.map((raw) => {
      if (raw === null) return false;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null) return false;
        const record = parsed as { readonly unified?: unknown; readonly binaries?: unknown };
        const binaries =
          typeof record.binaries === "object" && record.binaries !== null
            ? (record.binaries as { readonly unified?: unknown })
            : null;
        return record.unified === true || binaries?.unified === true;
      } catch {
        return false;
      }
    }),
  );

/** External (non-built-in) plugin manifests staged in a unified bundle's `plugins/` dir. */
const listExternalPluginManifests = (
  fileSystem: FileSystem.FileSystem,
  pathApi: typeof NodePath.posix,
  pluginsDir: string,
) =>
  fileSystem.readDirectory(pluginsDir).pipe(
    Effect.orElseSucceed((): string[] => []),
    Effect.map((entries) =>
      entries
        .filter((name) => name.endsWith(".ink-plugin.json") && !isBuiltinMechanicalManifest(name))
        .toSorted()
        .map((name) => pathApi.join(pluginsDir, name)),
    ),
  );

export interface ResolveBundledInkEnvInput {
  readonly isPackaged: boolean;
  readonly isDevelopment: boolean;
  readonly resourcesPath: string;
  readonly platform: NodeJS.Platform;
  readonly baseEnv: Readonly<Record<string, string | undefined>>;
}

/**
 * Resolves bundled native Ink binary, plugin manifest, catalog, and skill environment
 * overrides from Electron's `process.resourcesPath` when running as a packaged app.
 *
 * Returns an empty patch in development mode or when no `resources/ink/` bundle is present,
 * leaving dev-mode discovery untouched.
 */
export const resolveBundledInkEnv = Effect.fn("desktop.inkBundle.resolveBundledInkEnv")(function* (
  input: ResolveBundledInkEnvInput,
): Effect.fn.Return<Record<string, string | undefined>, never, FileSystem.FileSystem> {
  if (!input.isPackaged || input.isDevelopment) {
    return {};
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const pathApi = input.platform === "win32" ? NodePath.win32 : NodePath.posix;
  const layout = resolveBundledInkLayout(input.resourcesPath, input.platform);
  const [hasEngine, hasInk, hasBom, hasPluginsDir, hasCatalogDir, hasSkillFile] = yield* Effect.all(
    [
      isExistingFile(fileSystem, layout.inkEngineBin),
      isExistingFile(fileSystem, layout.inkBin),
      isExistingFile(fileSystem, layout.inkBomBin),
      isExistingDirectory(fileSystem, layout.pluginsDir),
      isExistingDirectory(fileSystem, layout.catalogDir),
      isExistingFile(fileSystem, layout.skillPath),
    ],
    { concurrency: "unbounded" },
  );

  const isUnifiedBundle =
    hasInk &&
    (yield* readIsUnifiedBundle(fileSystem, pathApi.join(layout.binDir, "manifest.json")));

  const patch: Record<string, string | undefined> = {};

  if (isUnifiedBundle) {
    // One `ink` binary serves `ink engine` and every mechanical built-in; the server derives the
    // engine launch from INK_BIN + manifest.json, so never point at stale split binaries.
    if (!input.baseEnv.INK_BIN?.trim()) {
      patch.INK_BIN = layout.inkBin;
    }
    const externalManifests = hasPluginsDir
      ? yield* listExternalPluginManifests(fileSystem, pathApi, layout.pluginsDir)
      : [];
    if (externalManifests.length > 0) {
      patch.INK_PLUGINS = externalManifests.reduceRight<string | undefined>(
        (merged, manifest) => prependDelimitedPath(manifest, merged, input.platform),
        input.baseEnv.INK_PLUGINS,
      );
    }
  } else {
    if (hasEngine && !input.baseEnv.INK_ENGINE_BIN?.trim()) {
      patch.INK_ENGINE_BIN = layout.inkEngineBin;
    }
    if (hasInk && !input.baseEnv.INK_BIN?.trim()) {
      patch.INK_BIN = layout.inkBin;
    }
    if (hasBom && !input.baseEnv.INK_BOM_BIN?.trim()) {
      patch.INK_BOM_BIN = layout.inkBomBin;
    }
  }
  if (hasPluginsDir && !isUnifiedBundle) {
    patch.INK_PLUGINS = prependDelimitedPath(
      layout.pluginsDir,
      input.baseEnv.INK_PLUGINS,
      input.platform,
    );
  }
  if (hasCatalogDir) {
    patch.INK_PATH = prependDelimitedPath(
      layout.catalogDir,
      input.baseEnv.INK_PATH,
      input.platform,
    );
  }
  if (hasSkillFile && !input.baseEnv.INK_SKILL_PATH?.trim()) {
    patch.INK_SKILL_PATH = layout.skillPath;
  }
  if (hasEngine || hasInk) {
    const existingPath =
      input.baseEnv.PATH ??
      (input.platform === "win32" ? (input.baseEnv.Path ?? input.baseEnv.path) : undefined);
    const mergedPath = mergePathValues(layout.binDir, existingPath, input.platform);
    if (mergedPath !== undefined) {
      if (input.platform === "win32") {
        for (const key of Object.keys(input.baseEnv)) {
          if (key.toLowerCase() === "path" && key !== "PATH") {
            patch[key] = undefined;
          }
        }
      }
      patch.PATH = mergedPath;
    }
  }

  return patch;
});
