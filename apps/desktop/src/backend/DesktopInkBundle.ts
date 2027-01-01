// oxlint-disable effecttsgo/node-builtin-import -- Uses node:path posix/win32 helpers so cross-platform packaged path resolution works cleanly in tests and runtime.
import * as NodePath from "node:path";

import { mergePathValues } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

export interface BundledInkLayout {
  readonly inkRoot: string;
  readonly binDir: string;
  readonly inkBin: string;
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
    inkBin: pathApi.join(binDir, `ink${exeExt}`),
    catalogDir: pathApi.join(inkRoot, "catalog"),
    skillPath: pathApi.join(inkRoot, "skills", "ink", "SKILL.md"),
  };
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

/** True when a `bin/manifest.json` body declares the unified single `ink` binary. */
export function isUnifiedManifestJson(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as {
      readonly unified?: unknown;
      readonly binaries?: { readonly unified?: unknown } | null;
    } | null;
    return parsed?.unified === true || parsed?.binaries?.unified === true;
  } catch {
    return false;
  }
}

const readIsUnifiedBundle = (fileSystem: FileSystem.FileSystem, manifestPath: string) =>
  fileSystem.readFileString(manifestPath).pipe(
    Effect.map(isUnifiedManifestJson),
    Effect.orElseSucceed(() => false),
  );

export interface ResolveBundledInkEnvInput {
  readonly isPackaged: boolean;
  readonly isDevelopment: boolean;
  readonly resourcesPath: string;
  readonly platform: NodeJS.Platform;
  readonly baseEnv: Readonly<Record<string, string | undefined>>;
}

/**
 * Resolves bundled native Ink binary, catalog, and skill environment
 * overrides from Electron's `process.resourcesPath` when running as a packaged app.
 *
 * Returns an empty patch in development mode or when no unified `resources/ink/` bundle is present,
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
  const [hasInk, unified, hasCatalogDir, hasSkillFile] = yield* Effect.all(
    [
      isExistingFile(fileSystem, layout.inkBin),
      readIsUnifiedBundle(fileSystem, pathApi.join(layout.binDir, "manifest.json")),
      isExistingDirectory(fileSystem, layout.catalogDir),
      isExistingFile(fileSystem, layout.skillPath),
    ],
    { concurrency: "unbounded" },
  );
  if (!hasInk || !unified) return {};

  const patch: Record<string, string | undefined> = {};
  if (!input.baseEnv.INK_BIN?.trim()) patch.INK_BIN = layout.inkBin;
  // The server discovers sibling plugins from the selected Ink. INK_PLUGINS is
  // reserved for explicit overrides, which take precedence over discovery.
  if (hasCatalogDir) {
    patch.INK_PATH = mergePathValues(layout.catalogDir, input.baseEnv.INK_PATH, input.platform);
  }
  if (hasSkillFile && !input.baseEnv.INK_SKILL_PATH?.trim()) {
    patch.INK_SKILL_PATH = layout.skillPath;
  }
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

  return patch;
});
