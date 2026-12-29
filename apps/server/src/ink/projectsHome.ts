// oxlint-disable effecttsgo/node-builtin-import -- Scans project folders and resolves bundled examples on disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { canonicalizePath, existingPathInside, isDir, isFile, isRecord } from "./inkUtil.ts";
import { isInkBuildSourcePackage } from "./ownSource.ts";
import oshcutStarters from "./oshcutStarters.json" with { type: "json" };

/**
 * Projects Home: what each project folder holds (mirroring `ink-engine`'s
 * `catalog::list_project_models`) and the bundled starter examples. Creating or copying a project
 * folder lives in `projectsHomeCreate.ts`.
 */

/** Directory names `ink-engine` never scans for project models (plus every hidden directory). */
const IGNORED_PROJECT_DIRS = new Set([
  "target",
  "node_modules",
  "dist",
  "build",
  "out",
  "vendor",
  "third_party",
  "__pycache__",
  "tmp",
  "cache",
  "exports",
  "artifacts",
  "custom",
  "prints",
  "sweeps",
  "renders",
  "generated",
  // Original aerospace or legacy blueprint folders the in-sidebar Blueprint viewer surfaces
  // separately. Ink files there would just confuse the Model picker.
  "reference",
  "tdp",
]);

/** Flagship examples lead the gallery in this order; any others follow alphabetically. */
const FLAGSHIP_EXAMPLES = [
  ...oshcutStarters,
  "avionics-harness",
  "frc-limestone",
  "pan-tilt-gimbal",
  "corexy",
  "bench-fan-station",
  "desktop-cnc",
  "robot-arm",
  "planetary-gearhead",
  "linear-axis",
  "strandbeest",
] as const;

const MAX_DESCRIPTION_CHARS = 110;
const MAX_PROJECTS_PER_REQUEST = 200;

interface InkModelEntry {
  readonly name: string;
  readonly path: string;
}

interface ProjectSummary {
  readonly root: string;
  readonly canonicalRoot: string | null;
  readonly exists: boolean;
  readonly primaryModelPath: string | null;
  readonly primaryModelName: string | null;
  readonly modelCount: number;
  /** STEP files the project holds, counted only while it has no model of its own. */
  readonly stepCount?: number;
  readonly lastModifiedMs: number | null;
  /** A package of Ink Build's own source, such as `apps/server` left by an older dev boot. */
  readonly inkBuildSource?: true;
}

interface DiscoveredProject extends ProjectSummary {
  readonly title: string;
  readonly canonicalRoot: string;
  readonly managed: true;
  readonly hasGit: boolean;
}

export interface StarterExample {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly modelPath: string;
  readonly dirPath: string;
}

export function readText(file: string): string | null {
  try {
    return NodeFS.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

export function readDirNames(dir: string): string[] {
  try {
    return NodeFS.readdirSync(dir);
  } catch {
    return [];
  }
}

// ── Project models (mirrors ink-engine `catalog.rs`) ────────────────────────────────────────

/** Keep aliases for display, but only read and deduplicate their checked targets. */
interface ProjectEntry {
  readonly path: string;
  readonly target: string;
}

function projectFile(root: string, path: string): ProjectEntry | null {
  const target = existingPathInside(root, path);
  return target && isFile(target) ? { path, target } : null;
}

function projectText(root: string, path: string): string | null {
  const file = projectFile(root, path);
  return file ? readText(file.target) : null;
}

function readmeTitle(dir: string, root = dir): string | null {
  return titleFromReadme(projectText(root, NodePath.join(dir, "README.md")) ?? "");
}

export function titleFromReadme(markdown: string): string | null {
  const first = markdown.split(/\r?\n/, 1)[0] ?? "";
  const title = first.startsWith("# ") ? first.slice(2).trim() : "";
  return title.length > 0 ? title : null;
}

/** Every run of a name's `-` parts, the longest first: `desktop-cnc` is one of `desktop-cnc-router`. */
function nameRuns(name: string): string[] {
  const parts = name.split("-");
  return parts.flatMap((_, cut) =>
    parts.slice(0, cut + 1).map((__, at) => parts.slice(at, at + parts.length - cut).join("-")),
  );
}

/**
 * `demo.ink`, `<folder>.ink`, `main.ink`, then a file named after part of the folder's name or of
 * its README's title, which a copy keeps whatever its folder is called.
 */
const entryStems = (folder: string, title: string | null = null) => [
  "demo",
  folder,
  "main",
  ...nameRuns(folder),
  ...nameRuns((title ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-")),
];

function folderEntryFile(dir: string, folder: string, root = dir): ProjectEntry | null {
  for (const name of entryStems(folder)) {
    if (!name) continue;
    const file = projectFile(root, NodePath.join(dir, `${name}.ink`));
    if (file) return file;
  }
  return null;
}

/** A file's place in its folder's list: the entry files in their order, a robot or an assembly, the rest. */
function stemRank(stem: string, entries: readonly string[]): number {
  const rank = [...entries, "robot", "assembly"].indexOf(stem);
  return rank === -1 ? Infinity : rank;
}

function fileLooksLikeAssembly(file: string): boolean {
  const text = readText(file);
  return text !== null && (text.includes("(assembly ") || text.includes("(assembly\n"));
}

/**
 * A file reads as a pure constants module — safe to hide from the model picker — only when it has
 * at least one `(def …)`, `(const …)`, or `(let …)` binding and no `(body …)`, `(assembly …)`, or
 * `(shape …)` form. Everything else (imports-only loaders, scaffolds, or unreadable files) keeps
 * the benefit of the doubt so the engine can decide.
 */
const RENDERABLE_FORM_RE = /\((?:assembly|body|shape)[\s(]/i;
const CONSTANT_FORM_RE = /\(\s*(?:def|const|let)\s/;
function hasRenderableGeometry(text: string | null): boolean {
  if (text === null || text.trim() === "") return true;
  if (RENDERABLE_FORM_RE.test(text)) return true;
  return !CONSTANT_FORM_RE.test(text);
}

/**
 * The sibling `.ink` files a top-level `.ink` file pulls in with `(import "name.ink")`. Only plain
 * siblings count: imports under a subfolder or above the project root stay off the exclusion list
 * so a multi-folder project keeps every assembly on screen.
 */
function siblingInkImports(text: string | null, siblingNames: ReadonlySet<string>): string[] {
  if (text === null) return [];
  const imports: string[] = [];
  const IMPORT_RE = /\(\s*import\s+"([^"\n]+)"/g;
  for (const match of text.matchAll(IMPORT_RE)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    const normalized = raw.replaceAll("\\", "/").replace(/^\.\//, "");
    if (!normalized.endsWith(".ink") || normalized.includes("/")) continue;
    if (siblingNames.has(normalized)) imports.push(normalized);
  }
  return imports;
}

export const isInkFile = (name: string) =>
  !name.startsWith(".") && NodePath.extname(name) === ".ink";

/** The `.ink` models `ink-engine` lists for a project: top-level files first, then subfolders. */
export function listProjectModels(projectDir: string): InkModelEntry[] {
  if (!isDir(projectDir)) return [];
  const topFiles: ProjectEntry[] = [];
  const subdirs: ProjectEntry[] = [];
  for (const name of readDirNames(projectDir)) {
    if (name.startsWith(".")) continue;
    if (IGNORED_PROJECT_DIRS.has(name.toLowerCase())) continue;
    const path = NodePath.join(projectDir, name);
    const target = existingPathInside(projectDir, path);
    if (!target) continue;
    if (isInkFile(name) && isFile(target)) topFiles.push({ path, target });
    else if (isDir(target)) subdirs.push({ path, target });
  }
  const projectTitle = readmeTitle(projectDir);
  const entries = entryStems(NodePath.basename(projectDir), projectTitle);
  const stem = (file: ProjectEntry) => NodePath.basename(file.path, ".ink");
  const isPrimary = (file: ProjectEntry) => stemRank(stem(file), entries) !== Infinity;
  topFiles.sort((a, b) => {
    const [ra, rb] = [stemRank(stem(a), entries), stemRank(stem(b), entries)];
    if (ra !== rb) return ra < rb ? -1 : 1;
    return stem(a) < stem(b) ? -1 : stem(a) > stem(b) ? 1 : 0;
  });
  const byPath = (a: ProjectEntry, b: ProjectEntry) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  subdirs.sort(byPath);

  // A `.ink` sibling imported by another top-level `.ink` is a helper, not a model to list on its
  // own. A constants-only file (no body/assembly/shape forms) is also hidden so the picker shows
  // only files the viewport can open.
  const topNames = new Set(topFiles.map((file) => NodePath.basename(file.path)));
  const importedSiblings = new Set<string>();
  const candidates: ProjectEntry[] = [];
  for (const file of topFiles) {
    const text = readText(file.target);
    for (const name of siblingInkImports(text, topNames)) importedSiblings.add(name);
    if (hasRenderableGeometry(text)) candidates.push(file);
  }
  let visibleTopFiles = candidates.filter(
    (file) => !importedSiblings.has(NodePath.basename(file.path)),
  );
  // Studies of a design import it (its access, its assembly order): with no other main model, the
  // file named after the project is the one, not the first study.
  const [own] = topFiles;
  if (own && isPrimary(own) && !visibleTopFiles.some(isPrimary)) {
    visibleTopFiles = [own, ...visibleTopFiles];
  }

  const seen = new Set<string>();
  const models: InkModelEntry[] = [];
  const push = (name: string, { path, target }: ProjectEntry) => {
    if (seen.has(target)) return;
    seen.add(target);
    models.push({ name, path });
  };

  visibleTopFiles.forEach((file, index) => {
    const isMain = index === 0 && (visibleTopFiles.length === 1 || isPrimary(file));
    push((isMain && projectTitle) || stem(file), file);
  });

  for (const sub of subdirs) {
    const folder = NodePath.basename(sub.path);
    const entry = folderEntryFile(sub.path, folder, projectDir);
    if (entry) {
      push(readmeTitle(sub.target, projectDir) ?? folder, entry);
      continue;
    }
    let subFiles = readDirNames(sub.target)
      .filter(isInkFile)
      .map((name) => projectFile(projectDir, NodePath.join(sub.path, name)))
      .filter((file) => file !== null)
      .toSorted(byPath);
    // A big folder without an entry file (a parts library) only exposes its assemblies.
    if (subFiles.length > 12)
      subFiles = subFiles.filter((file) => fileLooksLikeAssembly(file.target));
    for (const file of subFiles) push(`${folder}/${stem(file)}`, file);
  }
  return models;
}

/** The STEP files at the top of a project folder, by name. */
export function listStepFiles(projectDir: string): string[] {
  return readDirNames(projectDir)
    .filter(
      (name) =>
        /^[^.].*\.(?:step|stp)$/i.test(name) &&
        projectFile(projectDir, NodePath.join(projectDir, name)) !== null,
    )
    .toSorted();
}

/** What one project folder holds, for its card on Home. */
export function summarizeProject(root: string): ProjectSummary {
  let dirMtime: number;
  try {
    const stat = NodeFS.statSync(root);
    if (!stat.isDirectory()) throw new Error("not a directory");
    dirMtime = stat.mtimeMs;
  } catch {
    return {
      root,
      canonicalRoot: null,
      exists: false,
      primaryModelPath: null,
      primaryModelName: null,
      modelCount: 0,
      lastModifiedMs: null,
    };
  }
  const models = listProjectModels(root);
  let lastModifiedMs = dirMtime;
  for (const model of models) {
    try {
      lastModifiedMs = Math.max(lastModifiedMs, NodeFS.statSync(model.path).mtimeMs);
    } catch {
      // A model deleted mid-scan just drops out of the timestamp.
    }
  }
  const primary = models[0] ?? null;
  const stepCount = primary ? 0 : listStepFiles(root).length;
  return {
    root,
    canonicalRoot: canonicalizePath(root),
    exists: true,
    primaryModelPath: primary?.path ?? null,
    primaryModelName: primary?.name ?? null,
    modelCount: models.length,
    ...(stepCount > 0 ? { stepCount } : {}),
    lastModifiedMs: Math.round(lastModifiedMs),
    ...(isInkBuildSourcePackage(root) ? { inkBuildSource: true as const } : {}),
  };
}

/**
 * Scans the managed projects folder (`~/.ink-build/projects` or `INK_PROJECTS_DIR`) for project
 * subdirectories: any non-hidden directory containing `.git`, `.ink` models, or `.gitignore`
 * (created by Ink Build, cloned from GitHub/Ink Cloud, or dropped in by an agent).
 */
export function discoverManagedProjects(managedDir: string): DiscoveredProject[] {
  if (!isDir(managedDir)) return [];
  const seenCanonical = new Set<string>();
  const projects: DiscoveredProject[] = [];
  for (const name of readDirNames(managedDir).toSorted()) {
    if (!name || name.startsWith(".")) continue;
    const childPath = NodePath.join(managedDir, name);
    const canonicalRoot = existingPathInside(managedDir, childPath);
    if (!canonicalRoot || seenCanonical.has(canonicalRoot) || !isDir(canonicalRoot)) continue;
    const summary = summarizeProject(childPath);
    if (!summary.exists) continue;
    const hasGit = existingPathInside(canonicalRoot, NodePath.join(childPath, ".git")) !== null;
    const isInkProject =
      hasGit ||
      summary.modelCount > 0 ||
      summary.stepCount !== undefined ||
      projectFile(canonicalRoot, NodePath.join(childPath, ".gitignore")) !== null;
    if (!isInkProject) continue;
    seenCanonical.add(canonicalRoot);
    projects.push({
      ...summary,
      canonicalRoot,
      title: readmeTitle(childPath) ?? prettifySlug(name),
      managed: true,
      hasGit,
    });
  }
  return projects.toSorted(
    (a, b) => (b.lastModifiedMs ?? 0) - (a.lastModifiedMs ?? 0) || a.title.localeCompare(b.title),
  );
}

/** Reads `{ path: string }`; null unless it is a clean absolute path. */
export function parseRevealPath(body: unknown): { readonly path: string } | null {
  if (!isRecord(body)) return null;
  const raw = body.path;
  if (typeof raw !== "string" || raw.includes("\0")) return null;
  const trimmed = raw.trim();
  if (!trimmed || !NodePath.isAbsolute(trimmed)) return null;
  return { path: NodePath.resolve(trimmed) };
}

/** Reads `{ roots: string[] }`; null for anything else. Only absolute paths are kept. */
export function parseProjectRoots(body: unknown): string[] | null {
  if (!isRecord(body)) return null;
  const roots = body.roots;
  if (!Array.isArray(roots)) return null;
  const unique = new Set<string>();
  for (const root of roots) {
    if (typeof root !== "string" || root.includes("\0")) continue;
    const trimmed = root.trim();
    if (!NodePath.isAbsolute(trimmed)) continue;
    unique.add(trimmed);
    if (unique.size >= MAX_PROJECTS_PER_REQUEST) break;
  }
  return [...unique];
}

// ── Starter examples ─────────────────────────────────────────────────────────────────────────

function cleanMarkdown(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|\*|_)(\S[^*_]*?)\1/g, "$2")
    .replace(/\s*\([^()]*\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
}

function truncateAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:]+$/, "")}…`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * One plain-English line from a README's first paragraph: its first sentence, cut at the first
 * `: ` or `; ` when that leaves a real phrase, with markdown and parentheticals removed.
 */
export function describeFromReadme(markdown: string): string | null {
  const lines = markdown.split(/\r?\n/);
  let index = 0;
  while (index < lines.length && (lines[index]!.trim() === "" || lines[index]!.startsWith("#"))) {
    index += 1;
  }
  const paragraph: string[] = [];
  for (; index < lines.length; index++) {
    const line = lines[index]!.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("|") || line.startsWith("```")) {
      break;
    }
    paragraph.push(line.replace(/^[-*>]\s+/, ""));
  }
  let text = cleanMarkdown(paragraph.join(" "));
  // Showcase guides open with "Open the arm in Ink Build and press Play." That tells someone
  // already looking at the gallery nothing, so describe the model with the sentence after it.
  for (;;) {
    const lead = /^.+?[.!?](?=\s|$)/.exec(text)?.[0];
    if (!lead || lead === text || !/^Open\b.*\b(?:Ink Build|press Play)\b/i.test(lead)) break;
    text = text.slice(lead.length).trim();
  }
  if (!text) return null;
  const sentence = /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
  const clause = /^(.+?)[:;] /.exec(sentence)?.[1];
  const line = (clause && clause.length >= 24 ? `${clause}.` : sentence).replace(
    /\b(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\b/g,
    "$1 × $2",
  );
  return truncateAtWord(line, MAX_DESCRIPTION_CHARS);
}

export function prettifySlug(slug: string): string {
  return capitalize(slug.replace(/[-_]+/g, " ").trim());
}

/** Converts Title Case sheet headings to sentence case while keeping acronyms (e.g. ESP32, CNC). */
function toSentenceCaseHeading(raw: string): string {
  const cleaned = cleanMarkdown(raw);
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((word, index) => {
      if (index === 0) return word;
      if (/^[A-Z0-9-]{2,}$/.test(word) || /\d/.test(word)) return word;
      if (/^[A-Z][a-z]+$/.test(word)) return word.toLowerCase();
      return word;
    })
    .join(" ");
}

/** Splits a generated sheet heading such as `Name (details) — Kind` into name and kind. */
function splitSheetHeading(heading: string): { name: string; kind: string | null } {
  const [head, ...rest] = heading.split(/\s+[\u2014\u2013-]\s+/);
  const rawKind =
    rest.length > 0
      ? capitalize(
          cleanMarkdown(rest.join(" "))
            .toLowerCase()
            .replace(/\s+sheet$/, ""),
        )
      : "";
  const kind = rawKind ? (/[.!?]$/.test(rawKind) ? rawKind : `${rawKind}.`) : null;
  return {
    name: toSentenceCaseHeading(head ?? heading),
    kind,
  };
}

/** Name and one-line description of an example folder. */
function describeExampleFolder(
  dir: string,
  id: string,
): { name: string; description: string | null } {
  const readme = projectText(dir, NodePath.join(dir, "README.md"));
  if (readme !== null) {
    return {
      name: titleFromReadme(readme) ?? prettifySlug(id),
      description: describeFromReadme(readme),
    };
  }
  // Generated examples (e.g. electronics toppers) carry a `<id>-*.md` sheet instead.
  const sheet = readDirNames(dir)
    .filter((name) => name.startsWith(id) && name.endsWith(".md"))
    .toSorted()[0];
  const heading = sheet
    ? (projectText(dir, NodePath.join(dir, sheet))
        ?.split(/\r?\n/, 1)[0]
        ?.replace(/^#\s+/, "")
        .trim() ?? "")
    : "";
  if (heading) {
    const { name, kind } = splitSheetHeading(heading);
    return { name: name || prettifySlug(id), description: kind };
  }
  return { name: prettifySlug(id), description: null };
}

function splitPathList(value: string | undefined, delimiter: string): string[] {
  return (value ?? "")
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function ancestors(start: string, limit = 16): string[] {
  const out: string[] = [];
  let current = NodePath.resolve(start);
  for (let depth = 0; depth < limit; depth++) {
    out.push(current);
    const parent = NodePath.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return out;
}

/** Folders that hold example subfolders: env first, then near the project, CLI and checkout. */
export function resolveExampleDirs(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly near: ReadonlyArray<string | null | undefined>;
  readonly inkCli: string | null;
  readonly homeDir: string;
  readonly delimiter?: string;
  /** An installed app never browses a developer checkout that happens to sit in the home folder. */
  readonly packaged?: boolean;
}): string[] {
  const delimiter = input.delimiter ?? NodePath.delimiter;
  const dirs: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    if (!isDir(candidate)) return;
    const key = canonicalizePath(candidate);
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(NodePath.resolve(candidate));
  };
  const addCheckout = (base: string) => {
    add(NodePath.join(base, "catalog", "assemblies"));
    add(NodePath.join(base, "electronics", "examples"));
    add(NodePath.join(base, "ink", "catalog", "assemblies"));
    add(NodePath.join(base, "ink", "electronics", "examples"));
  };

  for (const entry of splitPathList(input.env.INK_EXAMPLES_DIR, delimiter)) add(entry);
  for (const entry of splitPathList(input.env.INK_PATH, delimiter)) {
    add(NodePath.join(entry, "assemblies"));
    add(NodePath.join(NodePath.dirname(entry), "assemblies"));
    add(NodePath.join(NodePath.dirname(entry), "electronics", "examples"));
  }
  for (const seed of input.near) {
    if (seed) for (const dir of ancestors(seed)) addCheckout(dir);
  }
  if (input.inkCli) {
    for (const dir of ancestors(NodePath.dirname(input.inkCli), 4)) addCheckout(dir);
  }
  if (!input.packaged) addCheckout(NodePath.join(input.homeDir, "Projects", "miracleworks"));
  return dirs;
}

function exampleRank(id: string): number {
  const index = (FLAGSHIP_EXAMPLES as readonly string[]).indexOf(id);
  return index === -1 ? FLAGSHIP_EXAMPLES.length : index;
}

/**
 * Every example folder with an entry `.ink` file, from the engine's list and the folders above,
 * one per id (the first source wins), flagships first.
 */
export function listStarterExamples(input: {
  readonly engineExamples: readonly InkModelEntry[];
  readonly exampleDirs: readonly string[];
}): StarterExample[] {
  const byId = new Map<string, StarterExample>();
  const add = (dirPath: string, modelPath: string) => {
    const id = NodePath.basename(dirPath);
    if (!id || id.startsWith(".") || byId.has(id) || !projectFile(dirPath, modelPath)) return;
    byId.set(id, { id, ...describeExampleFolder(dirPath, id), modelPath, dirPath });
  };
  for (const entry of input.engineExamples) {
    if (NodePath.isAbsolute(entry.path)) add(NodePath.dirname(entry.path), entry.path);
  }
  for (const dir of input.exampleDirs) {
    for (const folder of readDirNames(dir).toSorted()) {
      if (folder.startsWith(".")) continue;
      const folderPath = NodePath.join(dir, folder);
      if (!existingPathInside(dir, folderPath) || !isDir(folderPath)) continue;
      const entry = folderEntryFile(folderPath, folder);
      if (entry) add(folderPath, entry.path);
    }
  }
  return [...byId.values()].toSorted(
    (a, b) => exampleRank(a.id) - exampleRank(b.id) || a.id.localeCompare(b.id),
  );
}

/** Reads `ink-engine`'s `GET /examples` body (`{ examples }` or a bare array). */
export function parseEngineExamples(json: string): InkModelEntry[] {
  try {
    const parsed: unknown = JSON.parse(json);
    const list = Array.isArray(parsed) ? parsed : isRecord(parsed) ? parsed.examples : null;
    if (!Array.isArray(list)) return [];
    return list.flatMap((entry: unknown) =>
      isRecord(entry) && typeof entry.name === "string" && typeof entry.path === "string"
        ? [{ name: entry.name, path: entry.path }]
        : [],
    );
  } catch {
    return [];
  }
}

export function homeDirectory(): string {
  return NodeOS.homedir();
}
