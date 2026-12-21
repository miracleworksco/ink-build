// oxlint-disable effecttsgo/node-builtin-import -- Scans a project's reference/ or tdp/ folder on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { canonicalizePath, existingPathInside, isDir, isFile } from "./inkUtil.ts";

/**
 * A project may keep original aerospace or legacy blueprints and PDFs under a `reference/` (or
 * `tdp/`) subfolder. This module lists what is viewable there and resolves one file path to a
 * canonical absolute path that is strictly contained inside that subfolder, so a traversal or a
 * symlink out of it never streams something else.
 */

const REFERENCE_FOLDER_NAMES = ["reference", "tdp"] as const;

export type ReferenceFileKind = "image" | "pdf";

export interface ReferenceFileEntry {
  readonly name: string;
  readonly relPath: string;
  readonly kind: ReferenceFileKind;
  readonly sizeBytes: number;
}

interface ExtEntry {
  readonly kind: ReferenceFileKind;
  readonly contentType: string;
}

/** Only extensions a browser can show inline without a plugin. Metadata like .json is skipped. */
const VIEWABLE_EXTENSIONS: ReadonlyMap<string, ExtEntry> = new Map([
  [".png", { kind: "image", contentType: "image/png" }],
  [".jpg", { kind: "image", contentType: "image/jpeg" }],
  [".jpeg", { kind: "image", contentType: "image/jpeg" }],
  [".webp", { kind: "image", contentType: "image/webp" }],
  [".gif", { kind: "image", contentType: "image/gif" }],
  [".svg", { kind: "image", contentType: "image/svg+xml" }],
  [".pdf", { kind: "pdf", contentType: "application/pdf" }],
]);

function classifyReferenceFile(name: string): ExtEntry | null {
  return VIEWABLE_EXTENSIONS.get(NodePath.extname(name).toLowerCase()) ?? null;
}

/**
 * The canonical absolute paths of each reference subfolder that exists under `projectRoot` and
 * resolves strictly inside `projectRoot` (rejecting symlinks like `reference -> /outside`).
 */
function existingReferenceDirs(projectRoot: string): string[] {
  const canonicalRoot = canonicalizePath(projectRoot);
  const dirs: string[] = [];
  for (const name of REFERENCE_FOLDER_NAMES) {
    const candidate = NodePath.join(canonicalRoot, name);
    const realDir = existingPathInside(canonicalRoot, candidate);
    if (realDir && isDir(realDir)) dirs.push(realDir);
  }
  return dirs;
}

/** Natural sort: splits text and numeric runs so `sheet-10` lands after `sheet-2`. */
function naturalCompare(a: string, b: string): number {
  const ax = a.toLowerCase().split(/(\d+)/);
  const bx = b.toLowerCase().split(/(\d+)/);
  const len = Math.max(ax.length, bx.length);
  for (let i = 0; i < len; i++) {
    const aPart = ax[i] ?? "";
    const bPart = bx[i] ?? "";
    const aNum = Number(aPart);
    const bNum = Number(bPart);
    if (!Number.isNaN(aNum) && !Number.isNaN(bNum) && aPart !== "" && bPart !== "") {
      if (aNum !== bNum) return aNum - bNum;
    } else if (aPart !== bPart) {
      return aPart < bPart ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Walks `reference/` and `tdp/` once, picks up every file a browser can show inline (image or
 * PDF), and returns entries keyed by a path relative to the project root. Dotfiles, folders and
 * metadata like `SHA256SUMS` or `.json` are skipped so the viewer never offers a blank card.
 */
export function listReferenceFiles(projectRoot: string): ReferenceFileEntry[] {
  const resolvedRoot = canonicalizePath(projectRoot);
  if (!isDir(resolvedRoot)) return [];
  const out: ReferenceFileEntry[] = [];
  for (const dir of existingReferenceDirs(resolvedRoot)) {
    let names: string[];
    try {
      names = NodeFS.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name || name.startsWith(".")) continue;
      const classified = classifyReferenceFile(name);
      if (!classified) continue;
      const full = NodePath.join(dir, name);
      const realPath = existingPathInside(dir, full);
      if (!realPath) continue;
      let stat: NodeFS.Stats;
      try {
        stat = NodeFS.statSync(realPath);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;
      out.push({
        name,
        relPath: NodePath.relative(resolvedRoot, full).split(NodePath.sep).join("/"),
        kind: classified.kind,
        sizeBytes: stat.size,
      });
    }
  }
  return out.toSorted((left, right) => {
    // Images first, then PDFs; within each kind, group by folder (reference/ before tdp/),
    // then sort naturally so `sheet-10` lands after `sheet-2`.
    if (left.kind !== right.kind) return left.kind === "image" ? -1 : 1;
    const folderCompare = folderRank(left.relPath) - folderRank(right.relPath);
    if (folderCompare !== 0) return folderCompare;
    return naturalCompare(left.name, right.name);
  });
}

function folderRank(relPath: string): number {
  for (let index = 0; index < REFERENCE_FOLDER_NAMES.length; index++) {
    if (relPath.startsWith(`${REFERENCE_FOLDER_NAMES[index]}/`)) return index;
  }
  return REFERENCE_FOLDER_NAMES.length;
}

export interface ResolvedReferenceFile {
  readonly absPath: string;
  readonly contentType: string;
}

/**
 * The canonical absolute path of one reference file, iff it resolves strictly inside
 * `<projectRoot>/reference/` or `<projectRoot>/tdp/` (after real-path resolution of every
 * ancestor, so a symlink that escapes the folder is rejected). Null for anything else: a `..`
 * traversal, a symlink out of the folder, an unviewable extension, a dotfile, or a missing file.
 */
export function resolveReferenceFile(
  projectRoot: string,
  relPath: string,
): ResolvedReferenceFile | null {
  if (
    !relPath ||
    relPath.includes("\0") ||
    NodePath.isAbsolute(relPath) ||
    /^[A-Za-z]:/.test(relPath)
  )
    return null;
  const resolvedRoot = canonicalizePath(projectRoot);
  if (!isDir(resolvedRoot)) return null;
  const joined = NodePath.join(resolvedRoot, relPath);
  // Reject anything that leaves the root even before symlinks are resolved.
  const beforeReal = NodePath.resolve(joined);
  const relFromRoot = NodePath.relative(resolvedRoot, beforeReal);
  if (relFromRoot.startsWith("..") || NodePath.isAbsolute(relFromRoot)) return null;
  const base = NodePath.basename(beforeReal);
  if (!base || base.startsWith(".")) return null;
  const classified = classifyReferenceFile(base);
  if (!classified) return null;
  const realPath = existingPathInside(resolvedRoot, beforeReal);
  if (!realPath || !isFile(realPath)) return null;
  if (!existingReferenceDirs(resolvedRoot).some((dir) => existingPathInside(dir, realPath)))
    return null;
  return { absPath: realPath, contentType: classified.contentType };
}
