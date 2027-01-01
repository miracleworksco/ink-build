// oxlint-disable effecttsgo/node-builtin-import -- Shared filesystem, bounded-cache, and subprocess helpers for the server Ink layer.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";

/**
 * Low-core machines (<= 8 logical CPUs, e.g. 4-core Windows laptops) can starve the Node/Electron
 * event loop and WebSocket heartbeats when Rust/Rayon worker pools saturate every core.
 */
const LOW_CORE_THRESHOLD = 8;
const DEFAULT_CLI_MAX_BUFFER = 64 * 1024 * 1024;

export interface BridgeAnswer {
  readonly status: number;
  readonly body: unknown;
}

export interface CliRun {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export type RunCli = (
  cli: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly stdin?: string;
    readonly env?: NodeJS.ProcessEnv;
    /** Laid over `env` as given. Only a live supplier check sets it (`supplierAccess.ts`). */
    readonly supplierEnv?: Readonly<Record<string, string>>;
    readonly maxBuffer?: number;
    readonly signal?: AbortSignal;
    /**
     * Nobody waits for it: it gives way to everything else. A model being opened is fitted on
     * threads that give way too, so a thumbnail at the usual priority was drawn before it.
     */
    readonly background?: boolean;
  },
) => Promise<CliRun>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatInkError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Ink reports an error as a string or as an object with a message and optional diagnostics. */
export function inkErrorMessage(error: unknown): string | null {
  const message = isRecord(error) ? error.message : error;
  return typeof message === "string" ? message : null;
}

/** Name an unreadable import without disclosing the host or a private quote directory. */
export function shortenInkReadError(message: string): string {
  const file = /^cannot read (.+?\.ink):/i.exec(message)?.[1];
  return file ? `Ink could not read ${NodePath.win32.basename(file)}.` : message;
}

/** A CLI run's failure in one line: timeout, the envelope's `error`, its last stderr lines, or exit code. */
export function describeRunFailure(
  label: string,
  run: CliRun,
  envelope: Record<string, unknown> | null = null,
): string {
  if (run.timedOut) return `${label} timed out.`;
  if (envelope && typeof envelope.error === "string") return envelope.error;
  const stderr = run.stderr.trim().split("\n").slice(-3).join(" ").trim();
  return stderr || `${label} exited with code ${run.code ?? "unknown"}.`;
}

/** Parses the one JSON document a `--json` plugin run prints, tolerating stray log lines. */
export function parseJsonEnvelope(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim();
  const candidates = [trimmed];
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

/** The final line-leading JSON report, even after earlier reports or log lines. */
export function parseTrailingJsonEnvelope(raw: string): Record<string, unknown> | null {
  const text = raw.trim();
  const end = text.lastIndexOf("}");
  if (end < 0) return null;
  let start = end;
  for (let attempts = 0; attempts < 64 && start > 0; attempts++) {
    start = text.lastIndexOf("\n{", start - 2) + 1;
    if (text[start] !== "{") break;
    try {
      const parsed: unknown = JSON.parse(text.slice(start, end + 1));
      if (isRecord(parsed)) return parsed;
    } catch {
      // A multiline report may have an inner object at the start of a line.
    }
  }
  return null;
}

/** An edit can be undone before either the watcher or the next disk check sees it.
 * Compare the document the tool actually used. Older plugins omit this field. */
export function exportSourcesMatch(
  expected: string | null | undefined,
  report: Record<string, unknown>,
) {
  return !expected || !("sources" in report) || report.sources === expected;
}

/** Writes via a sibling temp file and rename so readers never see a half-written file. */
export function writeFileAtomic(
  filePath: string,
  data: string | Uint8Array,
  options: { readonly mode?: number } = {},
): void {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    NodeFS.writeFileSync(temp, data, options.mode === undefined ? {} : { mode: options.mode });
    NodeFS.renameSync(temp, filePath);
  } catch (error) {
    NodeFS.rmSync(temp, { force: true });
    throw error;
  }
}

/** Runs at most `maxConcurrent` pieces of work at once; the rest wait in FIFO order. */
export function createConcurrencyLimiter(
  maxConcurrent: number,
): <T>(work: () => Promise<T>) => Promise<T> {
  let active = 0;
  const queue: Array<() => void> = [];
  return async (work) => {
    if (active >= maxConcurrent) await new Promise<void>((resolve) => queue.push(resolve));
    else active += 1;
    try {
      return await work();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

export function isDir(candidate: string): boolean {
  try {
    return NodeFS.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

export function isFile(candidate: string): boolean {
  try {
    return NodeFS.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export function canonicalizePath(candidate: string): string {
  const resolved = NodePath.resolve(candidate);
  try {
    return NodeFS.realpathSync(resolved);
  } catch {
    // Resolve symlinked ancestors of a not-yet-existing path (macOS /var -> /private/var) so it
    // still compares equal to its canonicalized parent folder.
    const parent = NodePath.dirname(resolved);
    if (parent === resolved) return resolved;
    return NodePath.join(canonicalizePath(parent), NodePath.basename(resolved));
  }
}

/** For reads, require real targets. canonicalizePath's fallback is only safe for prospective paths. */
export function existingPathInside(
  root: string,
  candidate: string,
  allowRoot = false,
): string | null {
  try {
    const base = NodeFS.realpathSync.native(root);
    const target = NodeFS.realpathSync.native(candidate);
    const rel = NodePath.relative(base, target);
    if (!rel) return allowRoot ? target : null;
    return rel === ".." || rel.startsWith(`..${NodePath.sep}`) || NodePath.isAbsolute(rel)
      ? null
      : target;
  } catch {
    return null;
  }
}

/** {@link isPathInsideDir} by the names alone, without touching the disk. */
function isLexicallyInside(root: string, candidate: string): boolean {
  const rel = NodePath.relative(root, candidate);
  return rel !== ".." && !rel.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(rel);
}

export function isPathInsideDir(root: string, candidate: string): boolean {
  const base = canonicalizePath(root);
  const target = canonicalizePath(candidate);
  const rel = NodePath.relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !NodePath.isAbsolute(rel));
}

export function bridgeFailure(status: number, error: string): BridgeAnswer {
  return { status, body: { error } };
}

/** Inserts or refreshes `key` in a Map and evicts the oldest entries past `maxEntries`. */
export function rememberBounded<V>(
  map: Map<string, V>,
  key: string,
  value: V,
  maxEntries: number,
): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** PNGs by cache key: a bounded memory map over `<dir>/<key>.png` (memory only when `dir` is null). */
export function makePngCache(dir: string | null, maxMemoryEntries: number) {
  const memory = new Map<string, Uint8Array>();
  return {
    get: (key: string): Uint8Array | null => {
      let bytes = memory.get(key) ?? null;
      if (!bytes && dir) {
        try {
          const read = NodeFS.readFileSync(NodePath.join(dir, `${key}.png`));
          if (read.byteLength > 0) bytes = new Uint8Array(read);
        } catch {
          // Not cached on disk yet.
        }
      }
      if (bytes) rememberBounded(memory, key, bytes, maxMemoryEntries);
      return bytes;
    },
    set: (key: string, bytes: Uint8Array): void => {
      rememberBounded(memory, key, bytes, maxMemoryEntries);
      if (!dir) return;
      try {
        writeFileAtomic(NodePath.join(dir, `${key}.png`), bytes);
      } catch {
        // A read-only cache only costs a re-render next time.
      }
    },
  };
}

/** Past any source or table a person writes; a bigger file is known by its size and time alone. */
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
/** Both kinds of scan of a 2,000-file design. A larger one is still right, but read again each time. */
const MAX_SOURCE_MEMO_ENTRIES = 4096;

interface InkSourceFile {
  readonly rawImports: readonly string[];
  readonly contentHash: string;
}

/** Each file version's raw import specifiers and content hash, so a warm fingerprint is only `stat` calls. */
const sourcesByStamp = new Map<string, InkSourceFile>();

/** Matches Rust's `char::is_whitespace()` (Unicode `White_Space`, including NBSP and vertical tab). */
const UNICODE_WHITESPACE = /\p{White_Space}/u;

/**
 * Extracts quoted paths from Ink `(import "...")` forms, tolerating arbitrary Unicode whitespace
 * and `; ...` line comments between `(`, `import`, and the path while skipping strings and
 * comments.
 */
export function extractInkImports(source: string, includeAssets = false): string[] {
  const imports: string[] = [];
  const len = source.length;
  const isWhitespaceAt = (pos: number): boolean =>
    pos < len && UNICODE_WHITESPACE.test(source[pos]!);
  const skipTrivia = (pos: number): number => {
    let i = pos;
    while (i < len) {
      if (isWhitespaceAt(i)) {
        i += 1;
        continue;
      }
      if (source.charCodeAt(i) === 59 /* ; */) {
        i += 1;
        while (i < len && source.charCodeAt(i) !== 10) i += 1;
        continue;
      }
      break;
    }
    return i;
  };
  const readString = (pos: number): { readonly value: string; readonly end: number } | null => {
    if (pos >= len || source.charCodeAt(pos) !== 34 /* " */) return null;
    let i = pos + 1;
    let out = "";
    while (i < len) {
      const ch = source.charCodeAt(i);
      if (ch === 92 /* \ */ && i + 1 < len) {
        out += source[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === 34 /* " */) return { value: out, end: i + 1 };
      out += source[i]!;
      i += 1;
    }
    return null;
  };

  let i = 0;
  while (i < len) {
    i = skipTrivia(i);
    if (i >= len) break;
    const ch = source.charCodeAt(i);
    if (ch === 34 /* " */) {
      const str = readString(i);
      if (!str) break;
      // Font names can also come from a string parameter.
      if (includeAssets && /\.(ttf|otf)$/i.test(str.value)) imports.push(str.value);
      i = str.end;
      continue;
    }
    if (ch === 40 /* ( */) {
      const headStart = skipTrivia(i + 1);
      const head =
        (includeAssets &&
          ["read-json", "import-stl"].find((word) => source.startsWith(word, headStart))) ||
        "import";
      if (source.startsWith(head, headStart)) {
        const afterHead = headStart + head.length;
        const delim = afterHead < len ? source.charCodeAt(afterHead) : -1;
        if (isWhitespaceAt(afterHead) || delim === 59 /* ; */ || delim === 34 /* " */) {
          const pathStart = skipTrivia(afterHead);
          const str = readString(pathStart);
          if (str) {
            if (str.value) imports.push(str.value);
            i = str.end;
            continue;
          }
        }
      }
    }
    i += 1;
  }
  return imports;
}

/**
 * A source file's bytes. An import can name anything on the computer, and a pipe never answers and
 * a device never ends, so only a regular file of a sane size is read. Null for anything else.
 */
export function readSourceBytes(file: string, limit = MAX_SOURCE_BYTES): Buffer | null {
  let handle: number | null = null;
  try {
    // Without `O_NONBLOCK`, opening a pipe already waits.
    const { O_RDONLY, O_NONBLOCK } = NodeFS.constants;
    handle = NodeFS.openSync(file, O_RDONLY | O_NONBLOCK);
    const stat = NodeFS.fstatSync(handle);
    return stat.isFile() && stat.size <= limit ? NodeFS.readFileSync(handle) : null;
  } catch {
    return null;
  } finally {
    if (handle !== null) NodeFS.closeSync(handle);
  }
}

function readInkSource(real: string, stat: NodeFS.Stats, includeAssets: boolean): InkSourceFile {
  const bytes = readSourceBytes(real);
  if (!bytes) return { rawImports: [], contentHash: `unread ${stat.size} ${stat.mtimeMs}` };
  return {
    rawImports: /\.json$/i.test(real)
      ? []
      : extractInkImports(bytes.toString("utf8"), includeAssets),
    contentHash: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
  };
}

/** Catalogs the kernel discovers when INK_PATH has no entries, in search order. */
export function defaultInkCatalogDirs(env: NodeJS.ProcessEnv, inkCli?: string): string[] {
  const dirs = new Set<string>();
  const home = (env.HOME || env.USERPROFILE || "").trim();
  if (home && env.INK_NO_PLUGINS !== "1" && env.INK_NO_PLUGINS !== "true") {
    const marker = NodePath.join(home, ".ink", "plugins", "parts", "catalog-dir");
    try {
      const installed = NodeFS.readFileSync(marker, "utf8").trim();
      if (installed && isDir(installed)) dirs.add(canonicalizePath(installed));
    } catch {
      // No plugin catalog marker installed.
    }
  }
  if (inkCli) {
    const bin = NodePath.dirname(canonicalizePath(inkCli));
    for (const base of [bin, NodePath.dirname(bin)]) {
      const catalog = NodePath.join(base, "catalog");
      if (isDir(NodePath.join(catalog, "parts"))) dirs.add(canonicalizePath(catalog));
    }
  }
  return [...dirs];
}

/** Where a folder's project is published. Its presence makes the folder a published project. */
export const PROJECT_ORIGIN_FILE = ".ink/origin.json";

/**
 * The published project `file` is in, or null. It may be a stranger's, so Ink reads for it only
 * what is in its folder and the catalog (ink/platform/SPEC.md, section 5).
 */
export function openedProjectRoot(file: string): string | null {
  for (let dir = NodePath.dirname(NodePath.resolve(file)); ; dir = NodePath.dirname(dir)) {
    if (isFile(NodePath.join(dir, PROJECT_ORIGIN_FILE))) return dir;
    if (NodePath.dirname(dir) === dir) return null;
  }
}

/**
 * Search directories Ink uses for imports not beside the importing file: `INK_PATH` (or the
 * installed parts plugin's `catalog-dir` marker when unset), then ancestor `parts/` and
 * `catalog/parts/` roots.
 */
export function resolveInkImportDirs(
  rootFile: string,
  env: NodeJS.ProcessEnv,
  inkCli?: string,
): readonly string[] {
  const dirs: string[] = [];
  const seen = new Set<string>();
  const addDir = (candidate: string) => {
    const trimmed = candidate.trim();
    if (!trimmed || !isDir(trimmed)) return;
    const canonical = canonicalizePath(trimmed);
    if (seen.has(canonical)) return;
    seen.add(canonical);
    dirs.push(canonical);
  };

  const rawInkPath = env.INK_PATH ?? "";
  for (const entry of rawInkPath.split(NodePath.delimiter)) {
    addDir(entry);
  }
  if (dirs.length === 0) {
    for (const dir of defaultInkCatalogDirs(env, inkCli)) addDir(dir);
  }

  const opened = openedProjectRoot(rootFile);
  let dir = NodePath.dirname(NodePath.resolve(rootFile));
  while (true) {
    if (isDir(NodePath.join(dir, "parts"))) addDir(dir);
    const catalog = NodePath.join(dir, "catalog");
    if (isDir(NodePath.join(catalog, "parts"))) addDir(catalog);
    const parent = NodePath.dirname(dir);
    if (parent === dir || dir === opened) break;
    dir = parent;
  }
  return dirs;
}

// A catalog refresh can replace a file while preserving its size and modification time.
// Use the same version for import resolution and for the files it selects.
function sourceStamp(real: string, stat: NodeFS.Stats): string {
  return `${real}\0${stat.mtimeMs}\0${stat.size}\0${stat.ctimeMs}\0${stat.ino}`;
}

/** Each `families.json` version's member-to-family map, so virtual catalog lookups stay stat-only when warm. */
const familyIndexByStamp = new Map<string, ReadonlyMap<string, string>>();

function collectFamilyMembers(group: unknown, family: string, out: Map<string, string>): void {
  if (!isRecord(group)) return;
  if (isRecord(group.members)) {
    for (const member of Object.keys(group.members)) {
      if (!out.has(member)) out.set(member, family);
    }
  }
  if (Array.isArray(group.groups)) {
    for (const child of group.groups) collectFamilyMembers(child, family, out);
  }
}

function readFamilyIndex(indexPath: string): ReadonlyMap<string, string> | null {
  let real: string;
  let stat: NodeFS.Stats;
  try {
    real = NodeFS.realpathSync(indexPath);
    stat = NodeFS.statSync(real);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const stamp = sourceStamp(real, stat);
  const cached = familyIndexByStamp.get(stamp);
  if (cached) return cached;
  const members = new Map<string, string>();
  try {
    const parsed: unknown = JSON.parse(readSourceBytes(real)?.toString("utf8") ?? "");
    if (isRecord(parsed)) {
      for (const [family, table] of Object.entries(parsed)) {
        collectFamilyMembers(table, family, members);
      }
    }
  } catch {
    // The source scan tracks even a malformed table. Ink reports the parse error.
  }
  rememberBounded(familyIndexByStamp, stamp, members, MAX_SOURCE_MEMO_ENTRIES);
  return members;
}

export function familyTable(file: string) {
  return NodePath.join(NodePath.dirname(file), "families.json");
}

/**
 * The files an import reads. For a published project (`opened`) there are none outside its folder
 * and `importDirs`, and those are not even looked at: on Windows a look at `//host/share` signs in
 * to that host.
 */
export function resolveImportTargets(
  fromFile: string,
  spec: string,
  importDirs: readonly string[],
  opened: string | null = null,
  onDependency?: (path: string) => void,
): readonly string[] {
  const allowed = (path: string) =>
    opened === null || [opened, ...importDirs].some((dir) => isLexicallyInside(dir, path));
  const bases = NodePath.isAbsolute(spec)
    ? [NodePath.dirname(fromFile)]
    : [NodePath.dirname(fromFile), ...importDirs];
  for (const base of bases) {
    const candidate = NodePath.resolve(base, spec);
    if (!allowed(candidate)) continue;
    const { dir, name, ext } = NodePath.parse(candidate);
    const index = ext === ".ink" || ext === ".json" ? familyTable(candidate) : null;
    // Ink can stop here even when the table is broken or conflicts with a file.
    if (index) onDependency?.(index);
    if (isFile(candidate)) return [candidate];
    if (!index) continue;
    const family = readFamilyIndex(index)?.get(name);
    if (!family) continue;
    // A virtual part cannot also have its own model or record. Only an import
    // of the model reads the template. A JSON lookup reads the table alone.
    onDependency?.(NodePath.join(dir, name + (ext === ".ink" ? ".json" : ".ink")));
    return ext === ".json" ? [index] : [index, NodePath.join(dir, family + ".ink")];
  }
  const missing = NodePath.resolve(NodePath.dirname(fromFile), spec);
  return allowed(missing) ? [missing] : [];
}

export interface InkSourceFingerprint {
  /** File versions change on a touch or replacement, even a byte-identical one. */
  readonly identity: string;
  /**
   * Content of every file, named relative to the model's folder: survives `git pull`, checkouts
   * and copies that rewrite file times without changing what `ink render` would draw.
   */
  readonly content: string;
  /** Newest file modification timestamp across the root file and every reached import. */
  readonly latestMtimeMs: number;
}

export interface InkSourceFingerprintOptions {
  readonly inkCli?: string;
  readonly onPartImport?: (path: string) => void;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Fingerprints an `.ink` file as `ink` sees it: the file plus every file its `(import "...")`
 * forms reach (relative, `INK_PATH`/catalog, virtual `families.json` members, and sibling `.json`
 * part records), so caches go stale when any imported part changes. Files are read and hashed
 * once per file version. Null when the file itself is unreadable.
 */
export function inkSourceFingerprint(
  file: string,
  options: InkSourceFingerprintOptions = {},
): InkSourceFingerprint | null {
  return scanInkSources(file, options, false);
}

/** `realpathSync` keeps the asked spelling; only the native one gives the disk's own. */
function nameOnDisk(real: string): string {
  try {
    return NodeFS.realpathSync.native(real);
  } catch {
    return real;
  }
}

function scanInkSources(
  file: string,
  options: InkSourceFingerprintOptions,
  stampAssets: boolean,
): InkSourceFingerprint | null {
  const env = options.env ?? process.env;
  const stamps: string[] = [];
  const content = NodeCrypto.createHash("sha256");
  const root = NodePath.resolve(file);
  let rootDir = NodePath.dirname(root);
  let latestMtimeMs = 0;
  let importDirs: readonly string[] | null = null;
  let opened: string | null = null;
  let catalog: string | undefined;
  // A Set also visits what is added while it is walked, each path once. There is no cutoff: an
  // edit past one would go unseen.
  const paths = new Set([root]);
  // Many imports consult the same table. Probe each path once per scan.
  const probed = new Set<string>();
  const watch = (path: string) => {
    if (probed.has(path)) return;
    probed.add(path);
    if (isFile(path)) paths.add(path);
  };
  // On a disk that ignores case, one file has many spellings, and each would spell every file it
  // imports again. So a file's imports are followed once, by its name on disk.
  const followed = new Set<string>();
  for (const next of paths) {
    let real: string;
    let stat: NodeFS.Stats;
    try {
      real = NodeFS.realpathSync(next);
      stat = NodeFS.statSync(real);
    } catch {
      if (stamps.length === 0) return null;
      stamps.push(`${next}\0absent`);
      content.update(`${NodePath.relative(rootDir, next)}\0absent\n`);
      continue;
    }
    if (stamps.length === 0) {
      rootDir = NodePath.dirname(real);
      opened = openedProjectRoot(real);
      importDirs = resolveInkImportDirs(real, env, options.inkCli);
      watch(familyTable(root));
      if (options.onPartImport)
        catalog = importDirs.find((dir) => isDir(NodePath.join(dir, "parts")));
    }
    // A link inside the folder may lead out of it.
    if (opened && ![opened, ...(importDirs ?? [])].some((dir) => isLexicallyInside(dir, real)))
      continue;
    if (stat.mtimeMs > latestMtimeMs) latestMtimeMs = stat.mtimeMs;
    const stamp = sourceStamp(real, stat);
    stamps.push(stamp);
    // Checks only need to notice asset writes. Let the kernel hash large meshes off the server thread.
    if (stampAssets && /\.(?:json|stl|ttf|otf)$/i.test(real)) continue;
    const cacheKey = stampAssets ? `assets\0${stamp}` : stamp;
    let source = sourcesByStamp.get(cacheKey);
    if (!source) {
      source = readInkSource(real, stat, stampAssets);
      rememberBounded(sourcesByStamp, cacheKey, source, MAX_SOURCE_MEMO_ENTRIES);
    }
    content.update(`${NodePath.relative(rootDir, real)}\0${source.contentHash}\n`);
    const onDisk = nameOnDisk(real);
    if (followed.has(onDisk)) continue;
    followed.add(onDisk);
    const ext = NodePath.extname(real).toLowerCase();
    if (ext === ".ink") {
      const siblingRecord = `${real.slice(0, -ext.length)}.json`;
      if (isFile(siblingRecord)) paths.add(siblingRecord);
    }
    const searchDirs = importDirs ?? [];
    for (const spec of source.rawImports) {
      const targets = resolveImportTargets(real, spec, searchDirs, opened, watch);
      for (const target of targets) paths.add(target);
      const first = targets[0];
      if (catalog && first && spec.endsWith(".ink")) {
        // A family resolves to its index and template. Keep the imported member name.
        // Helpers without a record would make "parts info" reject the entire batch.
        const member = targets.length === 2;
        const path = member
          ? NodePath.join(NodePath.dirname(first), NodePath.basename(spec))
          : first;
        const relative = NodePath.relative(catalog, path).replaceAll("\\", "/");
        if (
          relative.startsWith("parts/") &&
          (member || (isFile(path) && isFile(path.slice(0, -4) + ".json")))
        ) {
          options.onPartImport?.(relative);
        }
      }
    }
  }
  return { identity: stamps.join("\0"), content: content.digest("hex"), latestMtimeMs };
}

/** `inkSourceFingerprint(file).identity`: changes whenever any reached file is touched. */
export function inkSourceIdentity(
  file: string,
  options: InkSourceFingerprintOptions & { readonly includeAssets?: boolean } = {},
): string | null {
  return scanInkSources(file, options, options.includeAssets === true)?.identity ?? null;
}

/**
 * Parallel background `ink render` slots per thumbnail pool (Home cards, part cards). Kept small on
 * every host so thumbnails never compete with the foreground build or Verify for cores.
 */
export const BACKGROUND_RENDER_CONCURRENCY = 2;

function detectLogicalCores(): number {
  const parallelism =
    typeof NodeOS.availableParallelism === "function"
      ? NodeOS.availableParallelism()
      : NodeOS.cpus().length;
  return Number.isFinite(parallelism) && parallelism > 0 ? Math.floor(parallelism) : 1;
}

/**
 * Returns a `RAYON_NUM_THREADS` cap for Ink worker processes on machines with `<= 8` cores so at
 * least 1 core stays free for the Node/Electron event loop and WebSocket heartbeats. Returns
 * `null` on larger workstations (`> 8` cores).
 */
export function computeInkWorkerRayonThreads(cores: number = detectLogicalCores()): number | null {
  if (!Number.isFinite(cores) || cores <= 0) return 1;
  const rounded = Math.floor(cores);
  if (rounded > LOW_CORE_THRESHOLD) return null;
  return Math.max(1, rounded - 1);
}

const CLOUD_AND_SUPPLIER_SECRETS = new Set([
  "INK_CLOUD_API_KEY",
  "INK_CLOUD_API_URL",
  "INK_CLOUD_PROXY_URL",
  "INK_CLOUD_TOKEN",
  "FABWORKS_API_KEY",
  "FABWORKS_OAUTH_TOKEN",
  "DIGIKEY_CLIENT_ID",
  "DIGIKEY_CLIENT_SECRET",
  "MOUSER_API_KEY",
  "CRAFTCLOUD_API_KEY",
]);

/** `env` for a tool that has no business with Ink Cloud or a supplier. Windows names match in any case. */
export function withoutSupplierSecrets(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const secret = (name: string) => CLOUD_AND_SUPPLIER_SECRETS.has(name.toUpperCase());
  if (!Object.keys(env).some(secret)) return env;
  return Object.fromEntries(Object.entries(env).filter(([name]) => !secret(name)));
}

/**
 * Builds the child-process environment for local Ink workers (`ink-engine`, `ink`, `ink-verify`,
 * `ink bom`, `ink buy`, `ink export`, `ink render`, `ink doctor`), applying a conservative
 * `RAYON_NUM_THREADS` cap on low-core hosts unless the user already configured `RAYON_NUM_THREADS`,
 * and without any Ink Cloud or supplier credential.
 */
export function buildInkSubprocessEnv(
  env: NodeJS.ProcessEnv = process.env,
  cores: number = detectLogicalCores(),
): NodeJS.ProcessEnv {
  const baseEnv = withoutSupplierSecrets(env);
  if (baseEnv.RAYON_NUM_THREADS?.trim()) {
    return baseEnv;
  }
  const cap = computeInkWorkerRayonThreads(cores);
  if (cap === null) {
    return baseEnv;
  }
  return {
    ...baseEnv,
    RAYON_NUM_THREADS: String(cap),
  };
}

/**
 * `RAYON_NUM_THREADS` for background jobs on every host, including big workstations
 * where foreground workers run uncapped: 4 cores → 1, 8 → 2, 12 → 3, 16+ → 4.
 */
export function computeInkBackgroundRayonThreads(cores: number = detectLogicalCores()): number {
  if (!Number.isFinite(cores) || cores <= 0) return 1;
  return Math.max(1, Math.min(4, Math.floor(cores / 4)));
}

/** Child env for background work; an explicit user `RAYON_NUM_THREADS` wins. */
export function buildInkBackgroundSubprocessEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  cores: number = detectLogicalCores(),
): NodeJS.ProcessEnv {
  if (baseEnv.RAYON_NUM_THREADS?.trim()) return baseEnv;
  return { ...baseEnv, RAYON_NUM_THREADS: String(computeInkBackgroundRayonThreads(cores)) };
}

/**
 * Whether to spawn a child `detached` so {@link stopInkTree} can stop its process group. POSIX
 * only: on Windows `detached` would open a console window, and taskkill walks the tree instead.
 */
export const inkTreeDetached = (platform: NodeJS.Platform = HostProcess.Platform.defaultValue()) =>
  platform !== "win32";

export interface StopInkTreeOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  /** Tests observe the taskkill launch. */
  readonly spawn?: typeof NodeChildProcess.spawn;
}

/**
 * Stops a child spawned with `detached: inkTreeDetached()` and every process it started, so the
 * children holding its pipes cannot keep a cancelled run open. POSIX kills the process group;
 * Windows runs `taskkill /T /F` on the tree. Either way a failure still ends the child itself.
 */
export function stopInkTree(
  child: NodeChildProcess.ChildProcess,
  {
    platform = HostProcess.Platform.defaultValue(),
    env = process.env,
    spawn = NodeChildProcess.spawn,
  }: StopInkTreeOptions = {},
): void {
  const pid = child.pid;
  const killChild = () => {
    try {
      child.kill("SIGKILL");
    } catch {
      // Already gone.
    }
  };
  if (pid === undefined) return killChild();
  if (platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // The group is gone; fall back to the direct child.
      killChild();
    }
    return;
  }
  // Once the child has exited its pid may belong to another process; leave it alone. A plugin it
  // started may still hold the pipes, out of taskkill's reach, so let go of our ends: the run
  // settles on `close`, which waits for them.
  if (child.exitCode !== null || child.signalCode !== null) {
    for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe?.destroy();
    return;
  }
  let done = false;
  const finish = (killed: boolean) => {
    if (done) return;
    done = true;
    if (!killed) killChild();
  };
  try {
    spawn(windowsSystem32Path(env, "taskkill.exe"), ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    })
      .once("error", () => finish(false))
      .once("exit", (code) => finish(code === 0));
  } catch {
    finish(false);
  }
}

/**
 * The `ink` runs under way. Each is its own process group and its timeout is this process's, so
 * without this one outlived the app by minutes, at two cores, for an answer nobody would read.
 */
const liveRuns = new Set<NodeChildProcess.ChildProcess>();
let stopsRunsOnExit = false;

function trackRun(child: NodeChildProcess.ChildProcess): void {
  if (!stopsRunsOnExit) {
    stopsRunsOnExit = true;
    process.once("exit", () => {
      for (const live of liveRuns) stopInkTree(live);
    });
  }
  liveRuns.add(child);
}

/**
 * Runs an `ink` CLI subprocess with bounded timeout, bounded output, hidden Windows console, and
 * Rayon core cap. `ink` runs plugins as child processes, so a timeout, cancel or output overflow
 * stops the whole tree (see {@link stopInkTree}), not just `ink`, as does this process's exit.
 */
export const runInkCli: RunCli = (
  cli,
  args,
  { cwd, timeoutMs, stdin, env, supplierEnv, maxBuffer, signal, background },
) =>
  new Promise((resolve) => {
    const limit = maxBuffer ?? DEFAULT_CLI_MAX_BUFFER;
    // macOS schedules by quality of service, which a nice value leaves as it is.
    const clamped = background && HostProcess.Platform.defaultValue() === "darwin";
    const [file, argv] = clamped
      ? ["/usr/sbin/taskpolicy", ["-c", "background", cli, ...args]]
      : [cli, [...args]];
    const child = NodeChildProcess.spawn(file, argv, {
      cwd,
      env: { ...buildInkSubprocessEnv(env), ...supplierEnv },
      stdio: ["pipe", "pipe", "pipe"],
      detached: inkTreeDetached(),
      windowsHide: true,
    });
    trackRun(child);
    if (background && !clamped && child.pid !== undefined) {
      try {
        NodeOS.setPriority(child.pid, NodeOS.constants.priority.PRIORITY_LOW);
      } catch {
        // It has ended, or this system does not allow it.
      }
    }
    const output = { stdout: "", stderr: "" };
    let failure = "";
    let timedOut = false;
    let settled = false;
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      stopInkTree(child);
    };
    for (const name of ["stdout", "stderr"] as const) {
      child[name]?.setEncoding("utf8");
      child[name]?.on("data", (text: string) => {
        if (failure) return;
        const room = limit - output[name].length;
        output[name] += text.slice(0, room);
        if (text.length > room) {
          failure = `${name} maxBuffer length exceeded`;
          stop();
        }
      });
    }
    // oxlint-disable-next-line effecttsgo/global-timers -- Cleared when the run settles.
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    // Settle on close, once every process holding our pipes has exited, so callers never
    // release an export directory a plugin still has open.
    const settle = (code: number | null, error?: Error) => {
      if (settled) return;
      settled = true;
      liveRuns.delete(child);
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (error) failure ||= error.message;
      resolve({
        code: failure ? null : code,
        stdout: output.stdout,
        stderr: output.stderr || failure,
        timedOut,
      });
    };
    child.once("close", (code) => settle(code));
    // A failed spawn has no process to wait for; a failed kill leaves the run to close.
    child.on("error", (error) => {
      if (child.pid === undefined) settle(null, error);
    });
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
    // A CLI that exits before reading its input breaks the pipe; its exit status says why.
    child.stdin?.on("error", () => undefined);
    if (stdin !== undefined) child.stdin?.end(stdin);
  });

/** Mechanical capabilities the unified `ink` binary ships as built-in subcommands. */
export const BUILTIN_MECHANICAL_CAPABILITIES = [
  "verify",
  "bom",
  "buy",
  "draw",
  "step",
  "parts",
  "print",
] as const;
export type BuiltinMechanicalCapability = (typeof BUILTIN_MECHANICAL_CAPABILITIES)[number];

function executableStem(binaryPath: string): string {
  const base = NodePath.basename(binaryPath.replaceAll("\\", "/")).toLowerCase();
  return base.replace(/\.(?:exe|cmd|bat)$/, "");
}

/** True when `binaryPath` names the `ink` CLI itself (`ink`, `ink.exe`, `INK.CMD`, ...). */
export function isInkCliBinaryName(binaryPath: string): boolean {
  return executableStem(binaryPath) === "ink";
}

/** Normalizes a plugin name or manifest filename (`ink-drawings.ink-plugin.json` -> `drawings`). */
export function normalizeInkPluginName(nameOrFilename: string): string {
  const base = NodePath.basename(nameOrFilename.trim().replaceAll("\\", "/")).toLowerCase();
  return base.replace(/\.ink-plugin\.json$/, "").replace(/^ink-/, "");
}

export interface InkBundleManifest {
  readonly unified: boolean;
  readonly builtins?: readonly string[];
}

/**
 * Reads a packaged Ink bundle `manifest.json` from `<binDir>/manifest.json` or its parent
 * directory. Returns `null` when no readable manifest exists.
 */
export function readInkBundleManifest(dirOrBinaryPath: string): InkBundleManifest | null {
  const resolved = NodePath.resolve(dirOrBinaryPath);
  const binDir = isFile(resolved) ? NodePath.dirname(resolved) : resolved;
  for (const dir of [binDir, NodePath.dirname(binDir)]) {
    const candidate = NodePath.join(dir, "manifest.json");
    if (!isFile(candidate)) continue;
    try {
      const parsed: unknown = JSON.parse(NodeFS.readFileSync(candidate, "utf8"));
      if (!isRecord(parsed)) return null;
      const unified =
        parsed.unified === true || (isRecord(parsed.binaries) && parsed.binaries.unified === true);
      const builtins = Array.isArray(parsed.builtins)
        ? parsed.builtins.filter((entry): entry is string => typeof entry === "string")
        : undefined;
      return builtins ? { unified, builtins } : { unified };
    } catch {
      return null;
    }
  }
  return null;
}
