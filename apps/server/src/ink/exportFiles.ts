// oxlint-disable effecttsgo/node-builtin-import -- Writes, sweeps and serves export run folders and project sheets.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import {
  bridgeFailure,
  canonicalizePath,
  isPathInsideDir,
  rememberBounded,
  type BridgeAnswer,
} from "./inkUtil.ts";

/**
 * The files export links serve: each run's own copy under `exports/.runs`, kept while a link
 * points into it, and the wiring sheets, assembly manuals and drawings found beside the model.
 */

type ProjectArtifactKind = "wiring-sheet" | "assembly-manual" | "drawing";

const ARTIFACT_LABELS: Record<ProjectArtifactKind, string> = {
  "wiring-sheet": "Breadboard wiring sheet",
  "assembly-manual": "3D assembly manual",
  drawing: "2D drawing",
};

export interface InkProjectArtifact {
  readonly id: string;
  readonly kind: ProjectArtifactKind;
  readonly label: string;
  readonly filename: string;
  readonly url: string;
}

export interface InkExportedFile {
  readonly name: string;
  readonly relativePath: string;
  readonly absPath: string;
  readonly sizeBytes: number;
  readonly contentType: string;
  readonly downloadUrl: string;
  readonly openInline: boolean;
}

export interface StoredServeFile {
  readonly absPath: string;
  readonly filename: string;
  readonly contentType: string;
  readonly openInline: boolean;
}

export interface OpenedServeFile {
  readonly size: number;
  /** Device and inode, so a second open can tell it reached the same file. */
  readonly identity: string;
  /** Reads the open file from the start; `close` releases it, whether or not it was read. */
  readonly read: () => ReadableStream<Uint8Array>;
  readonly close: () => Promise<void>;
}

const MAX_STORED_FILES = 64;
/** Each run writes into its own folder under `exports/`; download links point at that copy. */
const RUNS_DIR = ".runs";
const RUN_ID = /^[0-9a-f]{16}$/;

export function modelSlug(fileAbs: string, modelName: string | null): string {
  const raw = modelName?.trim() || NodePath.basename(fileAbs, NodePath.extname(fileAbs));
  const clean = raw
    .replace(/\.ink$/i, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "model";
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".dxf": "application/dxf",
  ".step": "application/step",
  ".stp": "application/step",
  ".3mf": "model/3mf",
  ".stl": "model/stl",
};

/** HTML, SVG and PDF open in a browser tab; everything else downloads. */
function contentTypeForFile(filename: string): {
  readonly contentType: string;
  readonly openInline: boolean;
} {
  const extension = /\.[^.]+$/.exec(filename.toLowerCase())?.[0] ?? "";
  const contentType = CONTENT_TYPES[extension] ?? "application/octet-stream";
  return { contentType, openInline: /^(text\/html|image\/svg|application\/pdf)/.test(contentType) };
}

function readHeadSnippet(filePath: string): string {
  try {
    const fd = NodeFS.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(2048);
      const read = NodeFS.readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, read).toString("utf8").toLowerCase();
    } finally {
      NodeFS.closeSync(fd);
    }
  } catch {
    return "";
  }
}

interface DiscoveredArtifact {
  readonly artifact: InkProjectArtifact;
  readonly absPath: string;
  readonly contentType: string;
  readonly priority: number;
}

/**
 * Scans the active model directory (and immediate `exports/`, `out/`, `docs/`, `drawings/`
 * folders) for generated Breadboard Wiring Sheets, 3D Assembly Manuals, and the sheets
 * `ink drawing --out drawings` writes, its PDF before its SVG.
 */
export function scanProjectArtifacts(
  fileAbs: string | null,
  modelName: string | null,
): readonly DiscoveredArtifact[] {
  if (!fileAbs) return [];
  const modelDir = NodePath.dirname(fileAbs);
  const stem = NodePath.basename(fileAbs, NodePath.extname(fileAbs)).toLowerCase();
  const slug = modelSlug(fileAbs, modelName).toLowerCase();

  const canonicalModelDir = canonicalizePath(modelDir);
  const drawingsDir = NodePath.join(modelDir, "drawings");
  const searchDirs = [
    modelDir,
    NodePath.join(modelDir, "exports"),
    NodePath.join(modelDir, "out"),
    NodePath.join(modelDir, "docs"),
    drawingsDir,
  ];

  const found: DiscoveredArtifact[] = [];
  const seenPaths = new Set<string>();

  for (const dir of searchDirs) {
    // Reject symlinked artifact subfolders (e.g. `docs -> /outside`) that escape the model folder.
    if (dir !== modelDir && !isPathInsideDir(canonicalModelDir, dir)) continue;
    let entries: NodeFS.Dirent[];
    try {
      entries = NodeFS.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const names = new Set(entries.map((entry) => entry.name.toLowerCase()));
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      // `ink drawing` names its sheet MODEL.pdf and MODEL.svg (MODEL-TARGET with --target).
      const isDrawing = dir === drawingsDir && /\.(pdf|svg)$/.test(lower);
      if (!isDrawing && !lower.endsWith(".html") && !lower.endsWith(".svg")) continue;
      const absPath = NodePath.join(dir, entry.name);
      if (seenPaths.has(absPath)) continue;
      seenPaths.add(absPath);

      const matchesModel = lower.includes(stem) || lower.includes(slug);
      let kind: ProjectArtifactKind | null = null;
      let priority = matchesModel ? 0 : 10;

      if (isDrawing) {
        kind = "drawing";
        // A drawing's PDF has its SVG beside it; any other PDF here is not Ink's.
        const sheet = lower.slice(0, -4);
        if (lower.endsWith(".pdf") && !names.has(`${sheet}.svg`)) continue;
        // This model's own sheet before one that only has its name in it (another body's, an old
        // revision's). Of one sheet the PDF is first, by its name.
        if (matchesModel) priority = sheet === stem || sheet === slug ? 0 : 1;
      } else if (lower.endsWith(".html")) {
        if (lower.includes("manual") || lower.includes("assembly-guide")) {
          kind = "assembly-manual";
        } else if (lower.includes("wiring")) {
          kind = "wiring-sheet";
        } else if (lower.endsWith("-assembly.html") || lower === "assembly.html") {
          const head = readHeadSnippet(absPath);
          if (head.includes("wiring sheet") || head.includes("breadboard")) {
            kind = "wiring-sheet";
          } else if (head.includes("assembly manual") || head.includes("ink-manual")) {
            kind = "assembly-manual";
          }
        } else {
          const head = readHeadSnippet(absPath);
          if (head.includes("wiring sheet")) {
            kind = "wiring-sheet";
            priority += 5;
          } else if (head.includes("ink-manual") || head.includes("assembly manual")) {
            kind = "assembly-manual";
            priority += 5;
          }
        }
      } else if (lower.endsWith(".svg")) {
        if (lower.includes("wiring") || lower.endsWith("-assembly.svg")) {
          kind = "wiring-sheet";
          priority += 2; // Prefer the interactive HTML sheet when both exist
        }
      }

      if (!kind) continue;
      const id = NodeCrypto.createHash("sha256")
        .update(`${kind}:${absPath}`)
        .digest("hex")
        .slice(0, 16);
      const { contentType } = contentTypeForFile(entry.name);
      found.push({
        absPath,
        contentType,
        priority,
        artifact: {
          id,
          kind,
          label: ARTIFACT_LABELS[kind],
          filename: entry.name,
          url: `/api/ink/export/artifact?id=${encodeURIComponent(id)}`,
        },
      });
    }
  }

  // Keep at most one best match per artifact kind (preferring model-matching interactive HTML).
  found.sort(
    (a, b) => a.priority - b.priority || a.artifact.filename.localeCompare(b.artifact.filename),
  );
  const bestByKind = new Map<ProjectArtifactKind, DiscoveredArtifact>();
  for (const item of found) {
    if (!bestByKind.has(item.artifact.kind)) {
      bestByKind.set(item.artifact.kind, item);
    }
  }
  return [...bestByKind.values()];
}

/** A discovered project artifact by id, rescanned so only a sheet still beside the model serves. */
export function resolveProjectArtifact(
  fileAbs: string | null,
  modelName: string | null,
  id: string,
): StoredServeFile | null {
  const match = scanProjectArtifacts(fileAbs, modelName).find((entry) => entry.artifact.id === id);
  if (!match) return null;
  return {
    absPath: match.absPath,
    filename: match.artifact.filename,
    contentType: match.contentType,
    openInline: true,
  };
}

/**
 * Stage every independent copy first. A large copy can outlast a rebuild.
 * Once the scene is checked, leave only the final same-directory renames.
 * Keep the old sheet until its companions have been replaced too.
 */
export async function publish(
  runDir: string,
  outDir: string,
  names: readonly string[],
  current: () => Promise<boolean>,
) {
  const staged = names.map((name) => {
    const target = NodePath.join(outDir, name);
    return {
      source: NodePath.join(runDir, name),
      target,
      temp: `${target}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`,
    };
  });
  let published = 0;
  try {
    for (const { source, temp } of staged) {
      await NodeFS.promises.copyFile(source, temp, NodeFS.constants.COPYFILE_FICLONE);
    }
    if (!(await current())) return false;
    // Do not yield to another request between validation and replacement.
    const backups: string[] = [];
    const undo: Array<() => void> = [];
    try {
      for (const { temp, target } of staged) {
        const canRollBack = published < staged.length - 1;
        const previous = canRollBack && NodeFS.lstatSync(target, { throwIfNoEntry: false });
        if (previous) {
          if (!previous.isFile()) throw new Error("Cannot replace a non-file drawing");
          const backup = temp + ".previous";
          NodeFS.renameSync(target, backup);
          backups.push(backup);
          undo.push(() => NodeFS.renameSync(backup, target));
        }
        NodeFS.renameSync(temp, target);
        if (canRollBack && !previous) undo.push(() => NodeFS.unlinkSync(target));
        published++;
      }
    } catch (error) {
      for (const restore of undo.reverse()) restore();
      throw error;
    }
    // Every file is already saved. Cleanup failure must not discard their download links.
    for (const backup of backups) await NodeFS.promises.unlink(backup).catch(() => undefined);
    return true;
  } finally {
    for (const { temp } of staged.slice(published)) {
      await NodeFS.promises.rm(temp, { force: true }).catch(() => undefined);
    }
  }
}

/** `dir` is a real folder, not a symlink, directly inside the real folder `parent`. */
async function isRealChildDir(dir: string, parent: string) {
  if (NodePath.dirname(dir) !== parent) return false;
  const stat = await NodeFS.promises.lstat(dir).catch(() => null);
  if (!stat?.isDirectory()) return false;
  return (await NodeFS.promises.realpath(dir).catch(() => null)) === dir;
}

/**
 * The real `exports/.runs` folder, created when missing. Null when it is a symlink or resolves
 * anywhere else, since run folders are created and deleted inside it.
 */
async function openRunsRoot(outDir: string): Promise<string | null> {
  await NodeFS.promises.mkdir(outDir, { recursive: true });
  const realOutDir = await NodeFS.promises.realpath(outDir);
  const runsDir = NodePath.join(realOutDir, RUNS_DIR);
  await NodeFS.promises.mkdir(runsDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  return (await isRealChildDir(runsDir, realOutDir)) ? runsDir : null;
}

/**
 * Deletes a run folder only while both it and the runs root are still real folders where they
 * were, and (checked last, right before deleting) nothing keeps it.
 */
async function removeRunDir(runsDir: string, dir: string, keep: () => boolean) {
  if (!(await isRealChildDir(runsDir, NodePath.dirname(runsDir)))) return;
  if (!(await isRealChildDir(dir, runsDir)) || keep()) return;
  await NodeFS.promises.rm(dir, { recursive: true, force: true });
}

/** Removes this folder's run copies that nothing uses any more; only run-named folders. */
async function sweepRuns(runsDir: string, isLive: (dir: string) => boolean) {
  const entries = await NodeFS.promises.readdir(runsDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !RUN_ID.test(entry.name)) continue;
    const dir = NodePath.join(runsDir, entry.name);
    await removeRunDir(runsDir, dir, () => isLive(dir));
  }
}

export async function openStoredFile(stored: StoredServeFile): Promise<OpenedServeFile | null> {
  const handle = await NodeFS.promises.open(stored.absPath, "r").catch(() => null);
  if (!handle) return null;
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) {
      await handle.close();
      return null;
    }
    return {
      size: Number(stat.size),
      identity: `${stat.dev}:${stat.ino}:${stat.size}`,
      read: () =>
        NodeStream.Readable.toWeb(
          handle.createReadStream({ autoClose: false, start: 0 }),
        ) as ReadableStream<Uint8Array>,
      close: () => handle.close().catch(() => undefined),
    };
  } catch {
    await handle.close().catch(() => undefined);
    return null;
  }
}

/** Run folders and the download links that point into them, for one export bridge. */
export function makeExportRunStore() {
  const exportedFiles = new Map<string, StoredServeFile>();
  /** Real paths of run folders still being written, which a sweep must keep. */
  const activeRunDirs = new Set<string>();
  /** Run folders a sweep must keep: those being written and those a download link points into. */
  const isLiveRunDir = (dir: string) => {
    if (activeRunDirs.has(dir)) return true;
    for (const stored of exportedFiles.values()) {
      if (NodePath.dirname(stored.absPath) === dir) return true;
    }
    return false;
  };

  /** `served` is the run's own copy, so a later export over `published` never changes it. */
  const register = (served: string, published: string, modelDir: string) => {
    const filename = NodePath.basename(published);
    const { contentType, openInline } = contentTypeForFile(filename);
    const id = NodeCrypto.randomBytes(10).toString("hex");
    rememberBounded(
      exportedFiles,
      id,
      { absPath: served, filename, contentType, openInline },
      MAX_STORED_FILES,
    );
    return {
      name: filename,
      relativePath: NodePath.relative(modelDir, published),
      absPath: published,
      sizeBytes: NodeFS.statSync(served).size,
      contentType,
      downloadUrl: `/api/ink/export/file?id=${encodeURIComponent(id)}`,
      openInline,
    } satisfies InkExportedFile;
  };

  /**
   * Runs `work` in a fresh folder under `exports/.runs`. The folder is deleted afterwards unless
   * `work` calls `keep` once its download links are registered; then stale runs are swept.
   */
  const withRunDir = async (
    outDir: string,
    work: (runDir: string, keep: () => void) => Promise<BridgeAnswer>,
  ): Promise<BridgeAnswer> => {
    // Real paths, so a project opened through a symlink names the same run folders.
    const runsDir = await openRunsRoot(outDir);
    if (!runsDir) {
      return bridgeFailure(502, `${NodePath.join("exports", RUNS_DIR)} must be a plain folder.`);
    }
    const runDir = NodePath.join(runsDir, NodeCrypto.randomBytes(8).toString("hex"));
    activeRunDirs.add(runDir);
    let kept = false;
    try {
      await NodeFS.promises.mkdir(runDir);
      return await work(runDir, () => {
        kept = true;
      });
    } finally {
      // A failed delete (EBUSY on Windows) must not replace the answer; the next sweep retries.
      if (!kept) await removeRunDir(runsDir, runDir, () => false).catch(() => undefined);
      // Released only once its download links are recorded, or its folder is gone.
      activeRunDirs.delete(runDir);
      await sweepRuns(runsDir, isLiveRunDir).catch(() => undefined);
    }
  };

  const resolve = (id: string): StoredServeFile | null => exportedFiles.get(id) ?? null;

  return { register, resolve, withRunDir };
}
