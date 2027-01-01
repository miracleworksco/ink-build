// oxlint-disable effecttsgo/node-builtin-import -- Reads a project's files to publish and writes where an opened one came from.
/**
 * The files of a published project (ink/platform/SPEC.md, section 5): which of a folder's files go,
 * which paths a release may write here, and `.ink/origin.json`, where the folder's project lives.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { isInkProjectName } from "@t3tools/shared/inkProjectLinks";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { z } from "zod";

import * as ProcessRunner from "../processRunner.ts";
import { gitCommand, NO_GIT } from "./gitCommand.ts";
import {
  defaultInkCatalogDirs,
  existingPathInside,
  extractInkImports,
  isFile,
  isPathInsideDir,
  isRecord,
  openedProjectRoot,
  PROJECT_ORIGIN_FILE as ORIGIN_FILE,
  resolveImportTargets,
  resolveInkImportDirs,
  writeFileAtomic,
} from "./inkUtil.ts";

/** The most Ink Cloud can be set to take, so nothing past it is read here or written here. */
export const MAX_PROJECT_FILES = 1000;
export const MAX_PROJECT_BYTES = 12 * 1024 * 1024;

export const projectLimits = z.object({
  bytes: z.int().positive().max(MAX_PROJECT_BYTES),
  files: z.int().positive().max(MAX_PROJECT_FILES),
});
export type ProjectLimits = z.infer<typeof projectLimits>;

// Ink Cloud measures JSON.stringify(files) in UTF-8. Count as we read so an oversized
// folder never has to fit in memory. The surrounding request and storage quota are separate.
export class ProjectSize {
  files = 0;
  bytes = 2; // braces

  add(path: string, text: string) {
    this.bytes += ++this.files === 1 ? 1 : 2; // colon and any preceding comma
    this.bytes += Buffer.byteLength(JSON.stringify(path)) + Buffer.byteLength(JSON.stringify(text));
  }

  problem(limits: ProjectLimits = { files: MAX_PROJECT_FILES, bytes: MAX_PROJECT_BYTES }) {
    if (this.files > limits.files)
      return `An Ink Cloud project can have at most ${limits.files} files.`;
    const size = limits.bytes % (1 << 20) ? `${limits.bytes} bytes` : `${limits.bytes >> 20} MB`;
    return this.bytes > limits.bytes ? `An Ink Cloud project can hold at most ${size}.` : null;
  }
}

const GIT_TIMEOUT_MS = 20_000;

/** Windows opens a device for these, whatever extension follows. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])$/i;
/** The kinds of files a design is made of: what may be there, as what may not is never finished. */
const DESIGN_FILE =
  /\.(?:ink|md|txt|json|csv|svg|dxf|step|stp|obj|stl|tsx?|kicad_(?:sch|pcb|pro)|[ch](?:pp)?|ino|py)$|^(?:license|notice|readme|changelog)$/;
/** Those of them that a tool obeys just for being in the folder, at any depth. */
const OBEYED_FILE =
  /^(?:agents(?:\.override)?|agent|skill|claude(?:\.local)?|gemini)\.md$|^(?:opencode|t3)\.json$|\.ink-plugin\.json$/;

/** One key for every spelling that the loosest disk treats as one file. */
export const foldPath = (path: string) =>
  path
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .normalize("NFC")
    .toUpperCase()
    .toLowerCase();

type RefusedPath = "hidden" | "agent" | "kind" | "name";

/**
 * Why a release may not hold `path` (ink/platform/app/src/release-paths.ts has the same rules):
 * people open strangers' projects beside an agent, so only what a design is made of, nothing a tool
 * obeys on sight, and only plain relative names on every computer. Null when it is fine.
 */
export function refusedPath(path: string): RefusedPath | null {
  const segments = path.split("/");
  const seen = foldPath(path).split("/");
  if (seen.some((segment) => segment.startsWith("."))) return "hidden";
  if (seen.some((segment) => OBEYED_FILE.test(segment))) return "agent";
  const plain =
    path.isWellFormed() &&
    Buffer.byteLength(path) <= 1024 &&
    seen.every(
      (segment) => segment !== "" && !WINDOWS_DEVICE.test(segment.split(".", 1)[0]!.trimEnd()),
    ) &&
    segments.every(
      (segment) =>
        // Windows drops a trailing dot or space.
        !/[. ]$/.test(segment) &&
        !/[\x00-\x1f\x7f<>:"|?*\\\ufffd]/.test(segment) &&
        Buffer.byteLength(segment) <= 255,
    );
  if (!plain) return "name";
  return DESIGN_FILE.test(seen.at(-1)!) ? null : "kind";
}

/** Claims paths one by one; false for one that would land on, inside or around an earlier file. */
export function pathClaims() {
  const files = new Set<string>();
  const folders = new Set<string>();
  return (path: string): boolean => {
    const key = foldPath(path);
    const names = key.split("/");
    const parents = names.slice(1).map((_, index) => names.slice(0, index + 1).join("/"));
    if (files.has(key) || folders.has(key) || parents.some((parent) => files.has(parent)))
      return false;
    files.add(key);
    for (const parent of parents) folders.add(parent);
    return true;
  };
}

/** What stops these files from being written into a new folder, in a sentence; null when nothing. */
export function releaseFilesProblem(files: Readonly<Record<string, string>>): string | null {
  const entries = Object.entries(files);
  if (entries.length === 0) return "This release has no files.";
  if (entries.length > MAX_PROJECT_FILES)
    return `This release has ${entries.length} files, and Ink Build opens at most ${MAX_PROJECT_FILES}.`;
  const claim = pathClaims();
  const size = new ProjectSize();
  for (const [path, text] of entries) {
    const shown = JSON.stringify(path.slice(0, 120));
    const refused = refusedPath(path);
    if (refused !== null)
      return refused === "name"
        ? `This release has a file name Ink Build can’t use: ${shown}.`
        : `This release has a file that isn’t part of a design: ${shown}. Ink Build doesn’t open those.`;
    if (!claim(path))
      return `This release has two files that would overwrite each other: ${shown} is one.`;
    size.add(path, text);
  }
  return size.problem();
}

const runGit = Effect.fn("ink.publishedFiles.git")(function* (
  root: string,
  args: readonly string[],
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  return yield* runner
    .run({
      command: gitCommand(root, yield* HostProcess.Platform) ?? NO_GIT,
      args,
      cwd: root,
      env: { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      timeout: Duration.millis(GIT_TIMEOUT_MS),
    })
    .pipe(Effect.result);
});
type GitRun = Effect.Success<ReturnType<typeof runGit>>;

const stdoutOf = (run: GitRun) =>
  Result.isSuccess(run) && run.success.code === 0 ? run.success.stdout : null;

/** Git's stdout for `args` in `root`; null when it fails, or isn't there. */
const git = (root: string, args: readonly string[]) =>
  runGit(root, args).pipe(Effect.map(stdoutOf));

/** Whether `root` is in a repository, going by the disk alone: Git may be what is failing. */
function hasRepository(root: string): boolean {
  if (NodeFS.existsSync(NodePath.join(root, ".git"))) return true;
  for (let dir = root; dir !== NodePath.dirname(dir); dir = NodePath.dirname(dir)) {
    const entry = NodePath.join(NodePath.dirname(dir), ".git");
    if (isFile(entry) || isFile(NodePath.join(entry, "HEAD"))) return true;
  }
  return false;
}

export type LeftOutReason =
  | RefusedPath
  | "ignored"
  | "link"
  | "repository"
  | "not-text"
  | "too-large"
  | "same-name";

export interface ProjectFiles {
  readonly size: ProjectSize;
  readonly files: ReadonlyMap<string, string>;
  readonly leftOut: ReadonlyArray<{ readonly path: string; readonly reason: LeftOutReason }>;
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function decodeProjectText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Names what a person looked at before publishing: exactly these files, and the project they came
 * from, which decides where they go and whom they credit.
 */
export const reviewDigest = (files: ReadonlyMap<string, string>, origin: ProjectOrigin | null) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([origin, ...files]))
    .digest("hex");

/**
 * The files of `root` that would be published: Git's view of the folder (tracked, and untracked but
 * not ignored), UTF-8 text only, each read through no link that leaves that view.
 */
export const selectProjectFiles = Effect.fn("ink.publishedFiles.select")(function* (root: string) {
  const [listing, ignored] = yield* Effect.all(
    [
      runGit(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]),
      git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]),
    ],
    { concurrency: 2 },
  );
  // Megabytes of paths are more files than any release holds.
  if (Result.isFailure(listing) && listing.failure._tag === "ProcessOutputLimitError")
    return "too-large" as const;
  const listed = stdoutOf(listing);
  if (listed === null || ignored === null)
    return hasRepository(root) ? ("git-unreadable" as const) : ("no-git" as const);
  const realRoot = NodeFS.realpathSync.native(root);
  const split = (output: string) => [...new Set(output.split("\0").filter(Boolean))].toSorted();
  const paths = split(listed);
  const inView = new Set(paths.map(foldPath));

  const files = new Map<string, string>();
  const leftOut: Array<{ path: string; reason: LeftOutReason }> = [];
  const claim = pathClaims();
  const size = new ProjectSize();

  for (const path of paths) {
    const leave = (reason: LeftOutReason) => leftOut.push({ path, reason });
    // Git names a repository inside this one by its folder alone.
    const refused = path.endsWith("/") ? "repository" : refusedPath(path);
    if (refused !== null) {
      leave(refused);
      continue;
    }
    const file = NodePath.join(root, path);
    const entry = NodeFS.lstatSync(file, { throwIfNoEntry: false });
    // Tracked, but deleted here: it is not part of the project any more.
    if (!entry) continue;
    if (entry.isDirectory()) {
      leave("repository");
      continue;
    }
    const target = existingPathInside(root, file);
    const targetPath = target && NodePath.relative(realRoot, target).split(NodePath.sep).join("/");
    if (
      !targetPath ||
      !isFile(file) ||
      // A link inside the project must not carry in what Git or these rules keep out.
      (foldPath(targetPath) !== foldPath(path) &&
        (!inView.has(foldPath(targetPath)) || refusedPath(targetPath) !== null))
    ) {
      leave("link");
      continue;
    }
    if (NodeFS.statSync(file).size > MAX_PROJECT_BYTES) {
      leave("too-large");
      continue;
    }
    const text = decodeProjectText(NodeFS.readFileSync(file));
    if (text === null) {
      leave("not-text");
      continue;
    }
    if (!claim(path)) {
      leave("same-name");
      continue;
    }
    files.set(path, text);
    size.add(path, text);
    if (size.problem()) return "too-large" as const;
  }
  for (const path of split(ignored)) {
    if (path !== ORIGIN_FILE && path !== ".ink/") leftOut.push({ path, reason: "ignored" });
  }
  return { files, leftOut, size } satisfies ProjectFiles;
});

/**
 * Imports that resolve on this computer to something the release won't have, so the design would
 * build here and nowhere else. Ink Cloud and every install have the catalog, as `parts/…`.
 */
export function unpublishedImports(
  root: string,
  files: ReadonlyMap<string, string>,
  {
    env = process.env,
    inkCli,
  }: { readonly env?: NodeJS.ProcessEnv; readonly inkCli?: string } = {},
): Array<{ readonly path: string; readonly spec: string }> {
  const inkPath = (env.INK_PATH ?? "").split(NodePath.delimiter).filter((dir) => dir.trim());
  const catalogs = inkPath.length > 0 ? inkPath : defaultInkCatalogDirs(env, inkCli);
  const opened = openedProjectRoot(NodePath.join(root, "x"));
  const missing: Array<{ path: string; spec: string }> = [];
  for (const [path, text] of files) {
    if (!path.endsWith(".ink")) continue;
    const from = NodePath.join(root, path);
    const dirs = resolveInkImportDirs(from, env, inkCli);
    for (const spec of new Set(extractInkImports(text, true))) {
      const targets = resolveImportTargets(from, spec, dirs, opened);
      const inProject = (target: string) =>
        files.has(NodePath.relative(root, target).split(NodePath.sep).join("/"));
      const [first] = targets;
      if (first !== undefined && targets.every(inProject)) continue;
      if (
        first !== undefined &&
        spec.startsWith("parts/") &&
        catalogs.some((dir) => isPathInsideDir(dir, first))
      )
        continue;
      const leaves = NodePath.relative(root, NodePath.resolve(NodePath.dirname(from), spec));
      if (targets.every(isFile) || leaves.startsWith("..")) missing.push({ path, spec });
    }
  }
  return missing;
}

// ── .ink/origin.json ────────────────────────────────────────────────────────────────────────

export interface ProjectOrigin {
  /** The Ink Cloud it is on, as an origin: `https://inkbuild.com`. */
  readonly server: string;
  readonly id: string;
  readonly owner: string;
  readonly project: string;
  readonly release: number;
  readonly revision: number;
}

export function readProjectOrigin(root: string): ProjectOrigin | null {
  let saved: unknown;
  try {
    saved = JSON.parse(NodeFS.readFileSync(NodePath.join(root, ORIGIN_FILE), "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(saved)) return null;
  const { server, id, owner, project, release, revision } = saved;
  return typeof server === "string" &&
    typeof id === "string" &&
    typeof owner === "string" &&
    typeof project === "string" &&
    isInkProjectName(owner, project) &&
    Number.isSafeInteger(release) &&
    Number.isSafeInteger(revision)
    ? { server, id, owner, project, release: release as number, revision: revision as number }
    : null;
}

const originText = (origin: ProjectOrigin) => `${JSON.stringify(origin, null, 2)}\n`;

/**
 * Remembers where the folder's project is published. Git ignores the file through the repository's
 * own exclude list, so no file of the project changes.
 */
export const writeProjectOrigin = Effect.fn("ink.publishedFiles.writeOrigin")(function* (
  root: string,
  origin: ProjectOrigin,
) {
  if ((yield* git(root, ["check-ignore", "-q", ORIGIN_FILE])) === null) {
    const found = yield* git(root, ["rev-parse", "--show-prefix", "--git-path", "info/exclude"]);
    const [prefix, exclude] = found?.split(/\r?\n/) ?? [];
    if (prefix !== undefined && exclude) {
      const pattern = `/${prefix.replace(/[\\*?[]/g, "\\$&")}${ORIGIN_FILE}`;
      const file = NodePath.resolve(root, exclude);
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
      NodeFS.appendFileSync(file, `\n# Where Ink Build published this project\n${pattern}\n`);
    }
  }
  writeFileAtomic(NodePath.join(root, ORIGIN_FILE), originText(origin));
});
