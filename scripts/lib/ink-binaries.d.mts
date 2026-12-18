export declare const MIRACLEWORKS_GH_REPO: "";
export declare const DEFAULT_INK_BIN_TAG: "dev-latest";

export declare const INK_REQUIRED_BINARIES: readonly ["ink", "ink-engine"];
export declare const INK_PLUGIN_BINARIES: readonly ["ink-step", "ink-bom", "ink-buy"];
export declare const INK_ALL_BINARIES: readonly [
  "ink",
  "ink-engine",
  "ink-step",
  "ink-bom",
  "ink-buy",
];

export declare const INK_UNIFIED_BINARIES: readonly ["ink"];
export declare const INK_UNIFIED_BUILTINS: readonly [
  "engine",
  "verify",
  "bom",
  "buy",
  "draw",
  "step",
  "parts",
];

export type InkPrebuiltTarget = "windows-x86_64" | "macos-aarch64" | "linux-x86_64";

export interface InkTargetSpec {
  readonly target: InkPrebuiltTarget;
  readonly os: "win32" | "darwin" | "linux";
  readonly cpu: "x64" | "arm64";
  readonly libc?: "glibc";
  readonly platformKey: string;
  readonly fffPkg: string;
  readonly isWindows: boolean;
  readonly exeExt: "" | ".exe";
  readonly archiveExt: "zip" | "tar.gz";
}

export interface StagedInkBinariesResult {
  readonly destBinDir: string;
  readonly stagedBinaries: readonly string[];
  readonly stagedPluginsDir: string | null;
  readonly manifest: Record<string, unknown>;
  /** True when the staged bundle is the single unified `ink` binary. */
  readonly unified: boolean;
}

export interface StagedInkBundleVerification {
  readonly ok: boolean;
  /** True when `bin/manifest.json` declares `unified: true`. */
  readonly unified: boolean;
  readonly missingFiles: readonly string[];
  readonly invalidManifests: readonly string[];
  readonly nonExecutableFiles: readonly string[];
  /** Legacy binaries found beside a unified `ink` (also listed in invalidManifests). */
  readonly duplicateBinaries: readonly string[];
  readonly pluginManifests: readonly string[];
}

export declare function sha256File(filePath: string): string;
export declare function verifyArchiveChecksum(archivePath: string, checksumPath: string): string;

export declare function resolvePrebuiltTarget(
  platform?: string,
  arch?: string,
): { target: InkPrebuiltTarget; ext: InkTargetSpec["archiveExt"]; isWindows: boolean } | null;

interface InkLaunchBinaries {
  readonly binDir: string | null;
  readonly inkCliBin: string;
  readonly inkEngineBin: string | null;
  readonly inkBomBin?: string | null;
  readonly pluginsDir?: string | null;
}

export declare function resolveBinPaths(
  binDir: string,
  isWindows?: boolean,
  expectedTag?: string,
):
  | (InkLaunchBinaries & {
      readonly manifest: Record<string, unknown> | null;
      readonly inkStepBin: string | null;
      readonly inkBuyBin: string | null;
    })
  | null;

export declare function buildInkBinaryEnv(
  bins: InkLaunchBinaries,
  baseEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv;

export declare function isUnifiedInkManifest(manifest: unknown): boolean;

/** Reads `<dir>/bin/manifest.json` or `<dir>/manifest.json`; null when absent or unparseable. */
export declare function readInkManifest(dir: string): Record<string, unknown> | null;

export declare function inkTargetSpec(targetLabel: string): InkTargetSpec;

export declare function resolveDesktopInkTarget(
  platform: "mac" | "linux" | "win",
  arch: "arm64" | "x64" | "universal",
): InkPrebuiltTarget | null;

export declare function copyCatalogLightweight(
  miracleworksOrCatalogDir: string,
  destCatalogDir: string,
): string;

export declare function catalogProvenance(
  catalogDir: string,
): { readonly sha256: string; readonly file_count: number } | null;

export declare function copyInkSkill(
  miracleworksOrCatalogDir: string,
  destInkDir: string,
): string | null;

export declare function stageInkBinariesFromLocalDir(input: {
  readonly sourceDir: string;
  readonly destBinDir: string;
  readonly isWindows: boolean;
  readonly binTag?: string;
  readonly target?: string;
  readonly requireAllPlugins?: boolean;
  /** Force unified staging even without `unified: true` in the manifest. */
  readonly unified?: boolean;
}): StagedInkBinariesResult;

export declare function extractAndStageInkArchive(input: {
  readonly archivePath: string;
  readonly checksumPath?: string | null;
  readonly target: InkPrebuiltTarget;
  readonly binTag?: string;
  readonly destBinDir: string;
  readonly requireAllPlugins?: boolean;
  /** Force unified staging even without `unified: true` in the manifest. */
  readonly unified?: boolean;
  readonly silent?: boolean;
}): StagedInkBinariesResult;

export declare function downloadAndStageInkBinaries(input: {
  readonly target: InkPrebuiltTarget;
  readonly binTag?: string;
  readonly destBinDir: string;
  readonly ghToken?: string | null;
  readonly repo?: string;
  readonly requireAllPlugins?: boolean;
  /** Force unified staging even without `unified: true` in the manifest. */
  readonly unified?: boolean;
  readonly silent?: boolean;
}): StagedInkBinariesResult;

export declare function verifyStagedInkBundle(input: {
  readonly inkDir: string;
  readonly isWindows: boolean;
  readonly requireAllBinaries?: boolean;
  readonly expectCatalog?: boolean;
}): StagedInkBundleVerification;
