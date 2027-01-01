// oxlint-disable effecttsgo/node-builtin-import -- Sync works directly on a folder, even without Git.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as IgnoreFile from "effect/IgnoreFile";
import * as PathFilter from "effect/PathFilter";

import { PROJECT_ORIGIN_FILE } from "./inkUtil.ts";
import { claimNewFolder, defaultProjectsParent, projectFolderName } from "./projectsHomeCreate.ts";
import {
  decodeProjectText,
  foldPath,
  MAX_PROJECT_BYTES,
  ProjectSize,
  pathClaims,
  refusedPath,
} from "./publishedFiles.ts";
import { SyncError } from "./syncCloud.ts";

export type Files = Record<string, string>;

// Keep in step with syncPath in ink/platform/app/src/projects.ts.
const privateFolder = /^(?:target|cache|tmp|node_modules)$/;
const outputFolder = /^(?:renders|exports|artifacts|generated|prints|sweeps)$/;
const credentials =
  /^(?:credentials?|secrets?|api[-_]?keys?|service[-_]?account)(?:\.(?:json|txt|csv))?$/;
// Catch likely credentials before upload. Ink Cloud checks them again (app/src/secrets.ts).
const secrets = [
  /-----BEGIN (?:[A-Z0-9-]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----/,
  /\bink_(?:project_)?[\w-]{43}(?:[^\w-]|$)/,
  /\bA(?:KIA|SIA)[0-9A-Z]{16}\b/,
  /aws_secret_access_key['"]?\s*[:=]\s*['"]?[A-Za-z0-9/+=]{40}/i,
  /\b(?:gh[pousr]_[A-Za-z0-9]{36,76}|github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59})\b/,
  /\bsk-(?:(?:ant-[a-z0-9]{2,10}|proj|svcacct|admin)-[\w-]{20}|[A-Za-z0-9]{48}\b)/,
  /\bxox[baprs]-\d+-[\w-]{15}|\bxapp-\d-[\w-]{30}|hooks\.slack\.com\/services\/T\w{8,}\/B\w{8,}\/\w{24}/,
  /\b[sr]k_live_[A-Za-z0-9]{24}|\bAIza[\w-]{35}|"private_key_id"\s*:\s*"[0-9a-f]{32,}"/,
  /\bnpm_[A-Za-z0-9]{36}\b|:_authToken=[\w.-]{20}/,
  /\b[a-zA-Z][a-zA-Z0-9+.-]{1,15}:\/\/[^/\s:@"'<>]*:[^$/\s:@"'<>][^/\s:@"'<>]*@[\w[]/,
];
const hasSecret = (text: string) => secrets.some((rule) => rule.test(text));
const unsafe = (message: string) => new SyncError(message, 409, "unsafe-files");

function allowed(path: string, directory = false, outputModels = true): boolean {
  const refused = refusedPath(path);
  if (refused && !(directory && refused === "kind")) return false;
  const names = foldPath(path).split("/");
  if (names.some((name) => credentials.test(name) || privateFolder.test(name))) return false;
  // Descend to find models like prints/coupon.ink, never their generated siblings.
  return (
    (outputModels && (directory || /\.ink$/i.test(path))) ||
    !names.some((name) => outputFolder.test(name))
  );
}

export function isOutputModel(path: string) {
  return (
    /\.ink$/i.test(path) &&
    foldPath(path)
      .split("/")
      .some((name) => outputFolder.test(name))
  );
}

const entry = (file: string) => NodeFS.lstatSync(file, { throwIfNoEntry: false });
const rootPath = (root: string) => NodeFS.realpathSync.native(directory(NodePath.resolve(root)));

function directory(file: string, create = false): string {
  if (create && !entry(file)) NodeFS.mkdirSync(file, { mode: 0o700 });
  if (!entry(file)?.isDirectory()) throw unsafe(`Expected a folder without links at ${file}.`);
  return file;
}

/** A project's marker travels with it, even if a copy has no entry in this profile. */
function nestedProject(dir: string): boolean {
  if (entry(NodePath.join(dir, ".git"))) return true;
  const ink = entry(NodePath.join(dir, ".ink"));
  return !!ink && (!ink.isDirectory() || !!entry(NodePath.join(dir, PROJECT_ORIGIN_FILE)));
}

/** Bound the read itself. A writer might grow the file or exchange it for a link or pipe. */
function readBytes(file: string): Buffer | null {
  const before = entry(file);
  if (!before?.isFile() || before.size > MAX_PROJECT_BYTES) return null;
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFS.constants;
  const fd = NodeFS.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const stat = NodeFS.fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      before.dev !== stat.dev ||
      before.ino !== stat.ino ||
      stat.size > MAX_PROJECT_BYTES
    )
      return null;
    const bytes = Buffer.allocUnsafe(stat.size);
    if (
      NodeFS.readSync(fd, bytes) !== bytes.length ||
      NodeFS.fstatSync(fd).ctimeMs !== stat.ctimeMs
    )
      return null;
    return bytes;
  } finally {
    NodeFS.closeSync(fd);
  }
}

function read(file: string) {
  const bytes = readBytes(file);
  return bytes && decodeProjectText(bytes);
}

function metadata(file: string): string {
  const text = read(file);
  if (text === null) throw unsafe(`Couldn’t safely read ${file}.`);
  return text;
}

/** Never run Git or follow an arbitrary gitdir pointer to write outside a project. */
function repository(root: string) {
  for (let base = root; ; base = NodePath.dirname(base)) {
    const git = NodePath.join(base, ".git");
    const stat = entry(git);
    if (stat) {
      let admin = git;
      let common = git;
      if (stat.isFile()) {
        const pointer = metadata(git)
          .trim()
          .match(/^gitdir: (.+)$/);
        if (!pointer) throw unsafe("Couldn’t identify this Git worktree.");
        admin = directory(NodePath.resolve(base, pointer[1]!));
        const back = metadata(NodePath.join(admin, "gitdir")).trim();
        if (NodePath.resolve(admin, back) !== git)
          throw unsafe("Couldn’t verify this Git worktree.");
        common = directory(
          NodePath.resolve(admin, metadata(NodePath.join(admin, "commondir")).trim()),
        );
      }
      const head = NodePath.join(directory(admin), "HEAD");
      const branch = metadata(head).trim();
      const name = branch.match(/^ref: refs\/heads\/(.+)$/)?.[1];
      if (!name && !/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(branch))
        throw unsafe("Couldn’t identify the current Git branch.");
      const prefix = NodePath.relative(base, root).split(NodePath.sep).join("/");
      return {
        base,
        common,
        linked: stat.isFile(),
        branch: name ?? `detached:${branch}`,
        prefix: prefix && `${prefix}/`,
      };
    }
    if (base === NodePath.dirname(base)) return null;
  }
}

function ignoreRules(rules: PathFilter.PathFilter, file: string, scope: string) {
  if (!entry(file)) return rules;
  return PathFilter.concat(rules, IgnoreFile.gitignore(metadata(file), { scope }));
}

function fileChecks(installed?: Files) {
  const claim = pathClaims();
  const size = new ProjectSize();
  return (path: string, text: string) => {
    if (!claim(path)) throw unsafe(`Two project files collide on disk at “${path}”.`);
    // A replay may see parts of two valid saves. Count completed files in the already
    // checked target, so a growing file can land before a shrinking one without trapping us.
    if (installed?.[path] === text) return;
    size.add(path, text);
    const problem = size.problem();
    if (problem) throw unsafe(problem);
  };
}

function inspectFolder(root: string, outputModels: boolean, installed?: Files) {
  root = rootPath(root);
  const repo = repository(root);
  const prefix = repo?.prefix ?? "";
  let rules = PathFilter.empty;
  if (repo) {
    const info = NodePath.join(repo.common, "info");
    if (entry(info)) rules = ignoreRules(rules, NodePath.join(directory(info), "exclude"), "");
  }
  if (repo && prefix) {
    let scope = "";
    for (const name of prefix.slice(0, -1).split("/")) {
      rules = ignoreRules(rules, NodePath.join(repo.base, scope, ".gitignore"), scope);
      scope = scope ? `${scope}/${name}` : name;
      if (PathFilter.excludes(rules, scope, { directory: true }))
        throw unsafe("This project folder is ignored by Git.");
    }
  }

  const files: Files = {};
  const excluded: string[] = [];
  const folders = new Map<string, PathFilter.PathFilter>();
  const check = fileChecks(installed);
  function walk(dir: string, parent: string, inherited: PathFilter.PathFilter) {
    let names: string[];
    let filter: PathFilter.PathFilter;
    try {
      directory(dir);
      if (parent && nestedProject(dir)) {
        excluded.push(parent);
        return;
      }
      names = NodeFS.readdirSync(dir).toSorted();
      filter = ignoreRules(
        inherited,
        NodePath.join(dir, ".gitignore"),
        (prefix + parent).replace(/\/$/, ""),
      );
    } catch (error) {
      if (!parent) throw error;
      excluded.push(parent);
      return;
    }
    folders.set(parent, filter);
    for (const name of names) {
      if (name === ".git" || name === ".ink") continue;
      const path = parent ? `${parent}/${name}` : name;
      const file = NodePath.join(dir, name);
      let stat;
      try {
        stat = entry(file);
      } catch {
        excluded.push(path);
        continue;
      }
      const folder = stat?.isDirectory() ?? false;
      if (
        !allowed(path, folder, outputModels) ||
        PathFilter.excludes(filter, prefix + path, { directory: folder })
      ) {
        excluded.push(path);
        continue;
      }
      if (folder) {
        walk(file, path, filter);
        continue;
      }
      let text: string | null = null;
      try {
        if (stat?.isFile() && stat.nlink === 1) text = read(file);
      } catch {
        // A file we can't read is never evidence that it was deleted.
      }
      if (text === null || hasSecret(text)) {
        excluded.push(path);
        continue;
      }
      check(path, text);
      files[path] = text;
    }
  }
  walk(root, "", rules);
  function ignored(path: string) {
    let dir = path;
    while (!folders.has(dir)) dir = dir.slice(0, Math.max(0, dir.lastIndexOf("/")));
    return PathFilter.excludes(folders.get(dir)!, prefix + path);
  }
  return { files, excluded, branch: repo?.branch ?? null, folders, ignored };
}

/** An interrupted pull can temporarily exceed the file and byte limits of a single save. */
export function folderBranch(root: string) {
  return repository(rootPath(root))?.branch ?? null;
}

/** Exclusions are exact relative names, also covering every child of an omitted folder. */
export async function scanFolder(root: string, outputModels = true) {
  const { files, excluded, branch } = inspectFolder(root, outputModels);
  return { files, excluded, branch };
}

/** A different file can block a replay after we moved an original aside. Put that
 * original back before computing local deletions or making a separate local copy. */
export async function recoverForReview(
  root: string,
  before: Files,
  after: Files,
  branch: string | null,
  outputModels: boolean,
) {
  const scan = inspectFolder(root, outputModels);
  let restored = false;
  for (const [path, from] of Object.entries(before)) {
    const to = after[path];
    if (to === undefined || to === from || Object.hasOwn(scan.files, path)) continue;
    const parked = parkedPath(root, path, from, to);
    if (!entry(parked)) continue;
    if (scan.branch !== branch)
      throw unsafe("Switch back to the original Git branch to finish the interrupted update.");
    if (!allowed(path) || scan.ignored(path) || read(parked) !== from) changed(path);
    const target = destination(root, path);
    if (entry(target)) changed(path);
    NodeFS.linkSync(parked, target);
    NodeFS.unlinkSync(parked);
    restored = true;
  }
  if (restored) return scanFolder(root, outputModels);
  return { files: scan.files, excluded: scan.excluded, branch: scan.branch };
}

export function newFolder(homeDir: string, name: string, reserved?: string): string {
  const parent = defaultProjectsParent(homeDir);
  NodeFS.mkdirSync(parent, { recursive: true });
  const root = claimNewFolder(
    rootPath(parent),
    projectFolderName(name) ?? "cloud-project",
    reserved,
  );
  if (!root) throw unsafe("Couldn’t create a new Ink project folder.");
  return root;
}

/** Check an existing marker without changing an unlinked folder before the service accepts it. */
export function checkMarker(root: string) {
  const ink = NodePath.join(root, ".ink");
  if (!entry(ink)) return false;
  directory(ink);
  const marker = entry(NodePath.join(root, PROJECT_ORIGIN_FILE));
  if (marker && !marker.isFile()) throw unsafe(`Unsafe project marker at ${PROJECT_ORIGIN_FILE}.`);
  return !!marker;
}

/** The marker confines imports as soon as a cloud file lands, even for an unpublished project. */
export async function protectFolder(root: string): Promise<void> {
  root = rootPath(root);
  directory(NodePath.join(root, ".ink"), true);
  const marker = NodePath.join(root, PROJECT_ORIGIN_FILE);
  if (!checkMarker(root)) NodeFS.writeFileSync(marker, "{}\n", { flag: "wx", mode: 0o600 });

  // Best effort. Never write through a worktree pointer, symlink or hard link.
  try {
    const repo = repository(root);
    if (!repo || repo.linked || /[\r\n]/.test(repo.prefix)) return;
    const info = directory(NodePath.join(repo.common, "info"), true);
    const exclude = NodePath.join(info, "exclude");
    const prefix = `/${repo.prefix.replace(/[\\*?[]/g, "\\$&")}`;
    const stat = entry(exclude);
    if (stat && (!stat.isFile() || stat.nlink !== 1)) return;
    const lines = stat ? metadata(exclude).split(/\r?\n/) : [];
    const missing = [prefix + PROJECT_ORIGIN_FILE, prefix + ".ink/sync-*"].filter(
      (p) => !lines.includes(p),
    );
    if (!missing.length) return;
    const { O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK, O_WRONLY } = NodeFS.constants;
    const fd = NodeFS.openSync(exclude, O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK | O_WRONLY);
    try {
      const current = NodeFS.fstatSync(fd);
      if (current.isFile() && current.nlink === 1)
        NodeFS.writeSync(fd, `\n${missing.join("\n")}\n`);
    } finally {
      NodeFS.closeSync(fd);
    }
  } catch {
    // The marker itself works without Git.
  }
}

function addParents(folders: Set<string>, path: string) {
  for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1))
    folders.add(path.slice(0, i));
}

function snapshot(files: Files) {
  const folders = new Set<string>();
  const check = fileChecks();
  for (const [path, text] of Object.entries(files)) {
    if (
      !allowed(path) ||
      typeof text !== "string" ||
      !text.isWellFormed() ||
      text.includes("\0") ||
      hasSecret(text)
    )
      throw unsafe(`Unsupported Ink Cloud file “${path}”.`);
    check(path, text);
    addParents(folders, path);
  }
  return folders;
}

function changed(path: string): never {
  throw unsafe(
    `“${path}” changed on this computer or is unsafe to replace. Review it before syncing.`,
  );
}

/** Check every component again just before touching a path. Never mkdir through a link. */
function destination(root: string, path: string, create = false) {
  const parts = path.split("/");
  const leaf = parts.pop()!;
  let parent = directory(root);
  for (const part of parts) {
    parent = directory(NodePath.join(parent, part), create);
    if (part !== ".ink" && nestedProject(parent)) changed(path);
  }
  return NodePath.join(parent, leaf);
}

function parkedPath(root: string, path: string, from: string | undefined, to: string | undefined) {
  const id = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([path, from, to]))
    .digest("hex");
  return destination(root, `.ink/sync-${id}`, true);
}

function recover(root: string, path: string, from: string | undefined, to: string | undefined) {
  const parked = parkedPath(root, path, from, to);
  const staged = parked + ".new";
  const leftover = entry(staged);
  if (leftover) {
    // The write stopped partway, or the final name and staging name are still hard links.
    if (!leftover.isFile() || to === undefined) changed(path);
    if (leftover.nlink === 1) {
      const bytes = readBytes(staged);
      if (!bytes?.equals(Buffer.from(to).subarray(0, bytes.length))) changed(path);
    } else {
      const installed = entry(destination(root, path));
      if (installed?.dev !== leftover.dev || installed.ino !== leftover.ino) changed(path);
    }
    NodeFS.unlinkSync(staged);
  }
  const backup = entry(parked);
  if (backup?.isFile() && backup.nlink === 2) {
    // Interrupted between restoring an original by exclusive link and retiring the backup.
    const installed = entry(destination(root, path));
    if (installed?.dev !== backup.dev || installed.ino !== backup.ino) changed(path);
    NodeFS.unlinkSync(parked);
  }
  if (entry(parked) && (from === undefined || read(parked) !== from))
    throw unsafe(`Review “${path}”. A second copy was kept in ${parked}.`);
  return { path, from, to, parked, staged };
}

/**
 * Rename the actual old entry out of the way, then verify what we captured. Installing by an
 * exclusive hard link means even an editor saving between those two steps wins. A missing file
 * during a retry is a local deletion unless this exact replacement parked its original here.
 */
function replace(root: string, { path, from, to, parked, staged }: ReturnType<typeof recover>) {
  const target = destination(root, path);
  const stat = entry(target);
  const value = stat?.isFile() && stat.nlink === 1 ? read(target) : stat ? null : undefined;
  if (value === to) return;
  if (value !== from && !(value === undefined && from !== undefined && read(parked) === from))
    changed(path);

  let wrote = false;
  try {
    directory(NodePath.dirname(parked));
    if (to !== undefined) {
      const fd = NodeFS.openSync(staged, "wx", stat ? stat.mode & 0o777 : 0o600);
      wrote = true;
      try {
        NodeFS.writeFileSync(fd, to);
      } finally {
        NodeFS.closeSync(fd);
      }
    }
    directory(NodePath.dirname(parked));
    if (value !== undefined) {
      if (entry(parked)) {
        if (read(parked) !== from) changed(path);
        NodeFS.unlinkSync(parked);
      }
      NodeFS.renameSync(destination(root, path), parked);
      if (read(parked) !== from) changed(path);
    }
    if (to !== undefined) NodeFS.linkSync(staged, destination(root, path));
  } catch (cause) {
    // Restore only into an empty name. If an editor also wrote there, keep both copies.
    directory(NodePath.dirname(parked));
    if (entry(parked)?.isFile()) {
      try {
        NodeFS.linkSync(parked, destination(root, path));
        NodeFS.unlinkSync(parked);
      } catch {
        throw unsafe(`Review “${path}”. A second copy was kept in ${parked}.`);
      }
    }
    throw cause;
  } finally {
    if (wrote) {
      directory(NodePath.dirname(parked));
      NodeFS.unlinkSync(staged);
    }
  }
}

/** The caller journals both snapshots. A replay accepts any mix of old and completed paths. */
export async function applyFiles(
  root: string,
  before: Files,
  after: Files,
  outputModels = true,
): Promise<void> {
  root = rootPath(root);
  const oldDirs = snapshot(before);
  const newDirs = snapshot(after);
  const changes = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((path) => before[path] !== after[path])
    .map((path) => recover(root, path, before[path], after[path]));
  if (!changes.length) return;

  // Check all known conflicts before moving anything. Use the exact names on disk, including
  // after an interrupted case-only rename on a case-insensitive volume.
  const disk = inspectFolder(root, outputModels, after);
  const blocked = new Set(disk.excluded.map(foldPath));
  for (const path of Object.keys(disk.files)) {
    if (!Object.hasOwn(before, path) && !Object.hasOwn(after, path)) blocked.add(foldPath(path));
  }
  const occupied = new Set<string>();
  for (const path of blocked) addParents(occupied, path);
  const needed = new Set<string>();
  for (const { path, from, to, parked } of changes) {
    const value = disk.files[path];
    if (value !== from && value !== to && !(value === undefined && entry(parked))) changed(path);
    if (disk.folders.has(path) && !oldDirs.has(path) && !newDirs.has(path)) changed(path);
    if (disk.ignored(path)) changed(path);
    for (let name = foldPath(path); name !== "."; name = NodePath.posix.dirname(name))
      if (blocked.has(name)) changed(path);
    if (to !== undefined) {
      if (occupied.has(foldPath(path))) changed(path);
      addParents(needed, path);
    }
  }

  // Retire files first so a name can change case or switch between a file and a folder.
  for (const change of changes) {
    if (change.to === undefined && disk.files[change.path] !== undefined) replace(root, change);
  }
  for (const path of [...oldDirs].reverse()) {
    if (newDirs.has(path) || !disk.folders.has(path)) continue;
    const folder = directory(destination(root, path));
    if (NodeFS.readdirSync(folder).length === 0) NodeFS.rmdirSync(folder);
  }
  // Claim each new spelling exclusively, parent first. An old folder kept alive by local
  // files can alias its replacement on a case-insensitive disk.
  for (const path of needed) {
    if (disk.folders.has(path)) continue;
    const folder = destination(root, path);
    if (entry(folder)) changed(path);
    NodeFS.mkdirSync(folder, { mode: 0o700 });
  }
  for (const change of changes) {
    if (change.to !== undefined) replace(root, change);
  }
  for (const { path, from, parked } of changes) {
    directory(NodePath.dirname(parked));
    if (!entry(parked)) continue;
    if (read(parked) !== from) throw unsafe(`Review “${path}”. An edit was kept in ${parked}.`);
    NodeFS.unlinkSync(parked);
  }
}
