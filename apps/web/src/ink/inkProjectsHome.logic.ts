/** Pure helpers behind the Projects Home screen and the project-scoped Model menu. */
import { isRecord, searchable } from "./inkUtil";

export interface InkProjectSummary {
  readonly root: string;
  readonly canonicalRoot?: string | null;
  readonly exists: boolean;
  readonly primaryModelPath: string | null;
  readonly primaryModelName: string | null;
  readonly modelCount: number;
  /** STEP files the project holds, counted only while it has no model of its own. */
  readonly stepCount?: number;
  readonly lastModifiedMs: number | null;
  /** A package of Ink Build's own source, such as `apps/server` registered by an older dev boot. */
  readonly inkBuildSource?: true;
}

export interface InkDiscoveredProject extends InkProjectSummary {
  readonly title: string;
  readonly canonicalRoot: string;
  readonly managed: boolean;
  readonly hasGit: boolean;
}

export interface RegisteredHomeProjectInput<TProject> {
  readonly key: string;
  readonly project: TProject;
  readonly root: string;
  readonly title: string;
  readonly summary: InkProjectSummary | null;
  readonly activityMs: number | null;
  /** A folder on another machine can't stand in for one on the machine being scanned. */
  readonly onScannedHost?: boolean;
}

export type MergedHomeProject<TProject> =
  | ({ readonly kind: "registered" } & RegisteredHomeProjectInput<TProject>)
  | {
      readonly kind: "discovered";
      readonly key: string;
      readonly root: string;
      readonly title: string;
      readonly summary: InkDiscoveredProject;
      readonly activityMs: number | null;
    };

export interface InkStarterExample {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly modelPath: string;
  readonly dirPath: string;
}

/** Forward slashes, no trailing slash, and drive letters lower-cased so paths compare. */
export function normalizePath(path: string): string {
  const slashed = path.replace(/\\/g, "/").replace(/\/+/g, "/");
  const trimmed = slashed.length > 1 ? slashed.replace(/\/$/, "") : slashed;
  return /^[A-Za-z]:/.test(trimmed) ? trimmed.charAt(0).toLowerCase() + trimmed.slice(1) : trimmed;
}

// Bundled and source catalogs can live at different roots. A user's own copy stays distinct.
function starterKey(path: string): string {
  const root = normalizePath(path);
  return root.match(/(?:^|\/)(catalog\/assemblies\/[^/]+)$/)?.[1] ?? root;
}

export function unopenedExamples(
  examples: readonly InkStarterExample[],
  projects: readonly {
    readonly root: string;
    readonly summary?: Pick<InkProjectSummary, "canonicalRoot"> | null;
  }[],
) {
  const seen = new Set<string>();
  for (const project of projects) {
    seen.add(starterKey(project.root));
    if (project.summary?.canonicalRoot) seen.add(starterKey(project.summary.canonicalRoot));
  }
  return examples.filter((example) => {
    const key = starterKey(example.dirPath);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Whether the app shell shows the left bot sidebar on `pathname`. Bots belong to a project, so
 * Projects Home (`/`) has none; Welcome has none because setup starts with no workspace.
 */
export function showsAppSidebar(pathname: string, projectsHome: boolean): boolean {
  if (/^\/welcome\/?$/.test(pathname)) return false;
  return !(projectsHome && pathname === "/");
}

/** True when `path` is `root` itself or lies under it. */
export function isPathInside(root: string, path: string): boolean {
  const base = normalizePath(root);
  const candidate = normalizePath(path);
  if (!base || !candidate) return false;
  return candidate === base || candidate.startsWith(base === "/" ? "/" : `${base}/`);
}

/** Same file, whichever separator or drive-letter case each side uses. */
export function isSamePath(left: string | null | undefined, right: string | null | undefined) {
  return Boolean(left && right && normalizePath(left) === normalizePath(right));
}

export function modelNameFromFile(file: string): string {
  return (
    file
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.ink$/i, "") || file
  );
}

export interface InkEngineSceneIdentity {
  readonly project?: string | null;
  readonly file?: string | null;
  readonly fileAbs?: string | null;
  readonly bundleRevision?: number | null;
  /** The project's own `.ink` models, as the engine lists them. */
  readonly catalog?: readonly unknown[] | null;
}

export interface LoadedViewportScene {
  readonly bundleKey: string | null;
  readonly file: string | null;
  readonly project: string | null;
  /** It is a first picture, of what was ready: the whole model is to follow. */
  readonly partial?: boolean;
  /** Nothing of the model was ready for it. */
  readonly bare?: boolean;
}

export const EMPTY_LOADED_VIEWPORT_SCENE: LoadedViewportScene = {
  bundleKey: null,
  file: null,
  project: null,
};

/**
 * True only when an engine state snapshot belongs to `projectRoot`. Prevents another project's
 * model, checks, overlays, or BOM from ever appearing while switching projects.
 */
export function engineStateBelongsToProject(
  state: InkEngineSceneIdentity | null | undefined,
  projectRoot: string | null | undefined,
): boolean {
  if (!state) return false;
  if (!projectRoot) return true;
  const hasProject = typeof state.project === "string" && state.project.length > 0;
  const hasFileAbs = typeof state.fileAbs === "string" && state.fileAbs.length > 0;
  if (!hasProject && !hasFileAbs) return false;
  if (hasProject && !isSamePath(state.project, projectRoot)) return false;
  if (hasFileAbs && !isPathInside(projectRoot, state.fileAbs!)) return false;
  return true;
}

/** True when an engine state has an open model with a built scene bundle ready to render. */
export function hasRenderableScene(state: InkEngineSceneIdentity | null | undefined): boolean {
  return state != null && Boolean(state.fileAbs || state.file) && (state.bundleRevision ?? 0) > 0;
}

/**
 * True only once the engine has settled on `projectRoot` and positively reports no model there:
 * nothing open, nothing built, and no `.ink` files. Null or another project's state is not empty.
 */
export function isSettledEmptyProject(
  state: InkEngineSceneIdentity | null | undefined,
  projectRoot: string | null | undefined,
): boolean {
  if (!projectRoot || !engineStateBelongsToProject(state, projectRoot)) return false;
  return (
    !(state!.fileAbs || state!.file) &&
    !((state!.bundleRevision ?? 0) > 0) &&
    (state!.catalog?.length ?? 0) === 0
  );
}

/** True only when the WebGPU viewport currently holds a loaded bundle from `projectRoot`. */
export function isLoadedSceneForProject(
  loaded: LoadedViewportScene,
  projectRoot: string | null | undefined,
): boolean {
  if (!loaded.bundleKey) return false;
  if (!projectRoot) return true;
  const hasProject = typeof loaded.project === "string" && loaded.project.length > 0;
  const hasFile = typeof loaded.file === "string" && loaded.file.length > 0;
  if (!hasProject && !hasFile) return false;
  if (hasProject && !isSamePath(loaded.project, projectRoot)) return false;
  if (hasFile && !isPathInside(projectRoot, loaded.file!)) return false;
  return true;
}

/**
 * Resolves what the 3D viewer and empty-project banner may show for `activeProjectRoot`.
 * While switching projects or building a new project's first bundle, the canvas stays hidden
 * so the previous project's rendered frame never leaks through.
 */
export function resolveProjectSceneVisibility<T extends InkEngineSceneIdentity>(input: {
  readonly engineState: T | null;
  readonly loadedScene: LoadedViewportScene;
  readonly activeProjectRoot: string;
  readonly covered: boolean;
}): {
  readonly scopedEngineState: T | null;
  readonly canvasVisible: boolean;
  readonly showEmptyPrompt: boolean;
} {
  const scopedEngineState = engineStateBelongsToProject(input.engineState, input.activeProjectRoot)
    ? input.engineState
    : null;
  const renderable = hasRenderableScene(scopedEngineState);
  const canvasVisible =
    !input.covered &&
    renderable &&
    isLoadedSceneForProject(input.loadedScene, input.activeProjectRoot);
  const showEmptyPrompt =
    !input.covered && isSettledEmptyProject(scopedEngineState, input.activeProjectRoot);
  return { scopedEngineState, canvasVisible, showEmptyPrompt };
}

/** The project workspace the live 3D viewer belongs to; a new `key` boots a fresh stage. */
export interface InkStageSession<TEnvironmentId extends string = string> {
  readonly key: string;
  readonly environmentId: TEnvironmentId;
  readonly projectId: string;
  readonly projectRoot: string;
}

/**
 * The stage runs only while a project's thread or draft is on screen, directly or beneath
 * Settings. Home, Welcome, utility pages, a modal opened from Home, and a thread still resolving
 * its project have none, so no stage boots there and the previous project's unloads. Settings
 * over a thread and switching bots keep the same key, so WebGPU stays warm.
 */
export function resolveInkStageSession<TEnvironmentId extends string>(input: {
  /** Whether a thread or draft is shown (beneath the modal, when one is open). */
  readonly hasShownTarget: boolean;
  readonly routeProjectResolved: boolean;
  readonly activeProject: {
    readonly environmentId: TEnvironmentId;
    readonly id: string;
    readonly workspaceRoot: string;
  } | null;
}): InkStageSession<TEnvironmentId> | null {
  const project = input.activeProject;
  if (!input.hasShownTarget || !input.routeProjectResolved || !project) return null;
  return {
    key: `${project.environmentId}:${project.id}:${normalizePath(project.workspaceRoot)}`,
    environmentId: project.environmentId,
    projectId: project.id,
    projectRoot: project.workspaceRoot,
  };
}

/**
 * The Model menu lists only this project's models. The engine already scopes its catalog; this
 * also drops anything outside the project when the client knows the project root.
 */
export function scopeCatalogToProject<T extends { readonly path: string }>(
  catalog: readonly T[],
  projectRoot: string | null | undefined,
): readonly T[] {
  if (!projectRoot) return catalog;
  return catalog.filter((entry) => isPathInside(projectRoot, entry.path));
}

/** Mirrors the server's folder naming so the dialog previews the exact folder it will make. */
export function projectFolderName(raw: string): string | null {
  const slug = raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  if (!slug) return null;
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(slug) ? `${slug}-project` : slug;
}

/** `/home/me/Projects/robot` → `~/Projects/robot` when `homeDir` is `/home/me`. */
export function abbreviateHome(path: string, homeDir: string | null | undefined): string {
  if (!homeDir || !isPathInside(homeDir, path)) return path;
  const rest = normalizePath(path).slice(normalizePath(homeDir).length);
  return `~${rest}`;
}

/** Joins a parent folder and a child name with the parent's own separator. */
export function joinPath(parent: string, child: string): string {
  const separator = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return `${parent.replace(/[\\/]+$/, "")}${separator}${child}`;
}

/** Latest of the files' own time and the project's thread activity; null when neither is known. */
export function projectActivityMs(
  summary: Pick<InkProjectSummary, "lastModifiedMs"> | null | undefined,
  threadUpdatedAt: readonly string[],
): number | null {
  let latest = summary?.lastModifiedMs ?? null;
  for (const iso of threadUpdatedAt) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && (latest === null || ms > latest)) latest = ms;
  }
  return latest;
}

export type RelativeTime =
  | { readonly kind: "just-now" }
  | { readonly kind: "ago"; readonly value: number; readonly unit: Intl.RelativeTimeFormatUnit };

/** Each unit and how many of it make the next one. */
const RELATIVE_STEPS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
  ["minute", 60],
  ["hour", 24],
  ["day", 7],
  ["week", 4.345],
  ["month", 12],
  ["year", Number.POSITIVE_INFINITY],
];

/** Coarse age for a card's metadata line: under a minute is "just now". */
export function relativeAge(thenMs: number, nowMs: number): RelativeTime {
  const seconds = Math.max(0, (nowMs - thenMs) / 1000);
  if (seconds < 60) return { kind: "just-now" };
  let value = seconds / 60;
  for (const [unit, size] of RELATIVE_STEPS) {
    if (value < size) return { kind: "ago", value: Math.max(1, Math.floor(value)), unit };
    value /= size;
  }
  return { kind: "ago", value: Math.floor(value), unit: "year" };
}

export function modelThumbnailUrl(modelPath: string): string {
  return `/api/ink/model-thumbnail?path=${encodeURIComponent(modelPath)}`;
}

/** The model facts both project listings report. */
function modelFields(
  entry: Record<string, unknown>,
): Pick<
  InkProjectSummary,
  "primaryModelPath" | "primaryModelName" | "modelCount" | "stepCount" | "lastModifiedMs"
> {
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    primaryModelPath: text(entry.primaryModelPath),
    primaryModelName: text(entry.primaryModelName),
    modelCount: typeof entry.modelCount === "number" ? entry.modelCount : 0,
    ...(typeof entry.stepCount === "number" ? { stepCount: entry.stepCount } : {}),
    lastModifiedMs: typeof entry.lastModifiedMs === "number" ? entry.lastModifiedMs : null,
  };
}

/** Reads `POST /api/ink/home/projects`; malformed entries are dropped. */
export function parseProjectSummaries(body: unknown): InkProjectSummary[] {
  const list = isRecord(body) ? body.projects : null;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry): InkProjectSummary[] => {
    if (!isRecord(entry) || typeof entry.root !== "string") return [];
    const canonicalRoot = typeof entry.canonicalRoot === "string" ? entry.canonicalRoot : null;
    return [
      {
        root: entry.root,
        ...(canonicalRoot !== null ? { canonicalRoot } : {}),
        exists: entry.exists === true,
        ...modelFields(entry),
        ...(entry.inkBuildSource === true ? { inkBuildSource: true as const } : {}),
      },
    ];
  });
}

/** Reads `GET /api/ink/home/discovered`; malformed entries are dropped. */
export function parseDiscoveredProjects(body: unknown): {
  readonly managedDir: string | null;
  readonly projects: InkDiscoveredProject[];
} {
  if (!isRecord(body)) return { managedDir: null, projects: [] };
  const managedDir = typeof body.managedDir === "string" ? body.managedDir : null;
  const list = body.projects;
  if (!Array.isArray(list)) return { managedDir, projects: [] };
  const projects = list.flatMap((entry): InkDiscoveredProject[] => {
    if (
      !isRecord(entry) ||
      typeof entry.root !== "string" ||
      typeof entry.title !== "string" ||
      entry.exists !== true
    ) {
      return [];
    }
    const canonicalRoot =
      typeof entry.canonicalRoot === "string" && entry.canonicalRoot.length > 0
        ? entry.canonicalRoot
        : entry.root;
    return [
      {
        root: entry.root,
        canonicalRoot,
        exists: true,
        title: entry.title,
        managed: entry.managed !== false,
        hasGit: entry.hasGit === true,
        ...modelFields(entry),
      },
    ];
  });
  return { managedDir, projects };
}

/**
 * Merges explicitly registered projects with auto-discovered managed projects, deduplicating
 * cleanly by both raw normalized path and canonical (realpath) path, and excluding explicitly
 * archived projects and Ink Build's own source packages. Newly discovered projects interleave
 * smoothly by recent activity.
 */
export function mergeHomeProjects<TProject>(input: {
  readonly registered: readonly RegisteredHomeProjectInput<TProject>[];
  readonly discovered: readonly InkDiscoveredProject[];
  readonly archivedRoots?: readonly string[];
  readonly summariesByRoot?: Readonly<Record<string, InkProjectSummary>>;
}): MergedHomeProject<TProject>[] {
  const seenPaths = new Set<string>();
  const markPath = (root: string, canonicalRoot?: string | null) => {
    const normRoot = normalizePath(root);
    if (normRoot) seenPaths.add(normRoot);
    if (canonicalRoot) {
      const normCanonical = normalizePath(canonicalRoot);
      if (normCanonical) seenPaths.add(normCanonical);
    }
  };

  for (const root of input.archivedRoots ?? []) {
    markPath(root, input.summariesByRoot?.[root]?.canonicalRoot);
  }

  const combined: Array<{
    readonly item: MergedHomeProject<TProject>;
    readonly order: number;
  }> = [];

  input.registered.forEach((entry, index) => {
    // Ink Build's own source folders are never design projects; real empty projects still show.
    if (entry.summary?.inkBuildSource) return;
    if (entry.onScannedHost !== false) markPath(entry.root, entry.summary?.canonicalRoot);
    combined.push({
      item: { kind: "registered", ...entry },
      order: index,
    });
  });

  input.discovered.forEach((entry, index) => {
    const normRoot = normalizePath(entry.root);
    const normCanonical = normalizePath(entry.canonicalRoot);
    if (seenPaths.has(normRoot) || seenPaths.has(normCanonical)) return;
    markPath(entry.root, entry.canonicalRoot);
    combined.push({
      item: {
        kind: "discovered",
        key: `discovered:${normCanonical || normRoot}`,
        root: entry.root,
        title: entry.title,
        summary: entry,
        activityMs: entry.lastModifiedMs,
      },
      order: input.registered.length + index,
    });
  });

  combined.sort((a, b) => {
    const aMs = a.item.activityMs;
    const bMs = b.item.activityMs;
    if (aMs !== null && bMs !== null && aMs !== bMs) return bMs - aMs;
    if (aMs !== null && bMs === null) return -1;
    if (aMs === null && bMs !== null) return 1;
    return a.order - b.order;
  });

  return combined.map((entry) => entry.item);
}

/** Reads `GET /api/ink/examples`; malformed entries are dropped. */
export function parseStarterExamples(body: unknown): InkStarterExample[] {
  const list = isRecord(body) ? body.examples : null;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry): InkStarterExample[] => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" ||
      typeof entry.name !== "string" ||
      typeof entry.modelPath !== "string" ||
      typeof entry.dirPath !== "string"
    ) {
      return [];
    }
    return [
      {
        id: entry.id,
        name: entry.name,
        description: typeof entry.description === "string" ? entry.description : null,
        modelPath: entry.modelPath,
        dirPath: entry.dirPath,
      },
    ];
  });
}

/** Home offers its Find field once the projects outgrow two rows of the widest grid. */
export const HOME_FIND_MIN_PROJECTS = 7;

function folderBaseName(root: string): string {
  return normalizePath(root).split("/").pop() ?? "";
}

/**
 * Projects matching what was typed into Home's Find field: every word must appear in the title,
 * folder name or main model. Titles that start with the first word lead, then titles with a word
 * starting with it; otherwise the gallery's own order holds. An empty query keeps every project.
 */
export function findHomeProjects<
  T extends {
    readonly title: string;
    readonly root: string;
    readonly summary: Pick<InkProjectSummary, "primaryModelName"> | null;
    readonly example?: InkStarterExample;
  },
>(projects: readonly T[], query: string): readonly T[] {
  const words = searchable(query).split(/\s+/).filter(Boolean);
  const first = words[0];
  if (first === undefined) return projects;
  const ranked: Array<{ readonly project: T; readonly rank: number; readonly order: number }> = [];
  projects.forEach((project, order) => {
    const title = searchable(project.title);
    const model = project.example
      ? modelNameFromFile(project.example.modelPath)
      : project.summary?.primaryModelName;
    const haystack = [
      title,
      searchable(folderBaseName(project.root)),
      searchable(model ?? ""),
    ].join(" ");
    if (!words.every((word) => haystack.includes(word))) return;
    const rank = title.startsWith(first)
      ? 0
      : title.split(/[^\p{L}\p{N}]+/u).some((part) => part.startsWith(first))
        ? 1
        : 2;
    ranked.push({ project, rank, order });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return ranked.map((entry) => entry.project);
}

export type GridKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";

/**
 * Where an arrow key moves focus in a card grid laid out `columns` wide: left and right walk the
 * reading order, up and down keep the column, Home and End jump to the ends. `"before"` means up
 * from the first row (Home hands focus back to its Find field there); `null` means stay put.
 */
export function gridFocusTarget(
  key: GridKey,
  index: number,
  count: number,
  columns: number,
): number | "before" | null {
  const width = Math.max(1, columns);
  const next =
    key === "ArrowLeft"
      ? index - 1
      : key === "ArrowRight"
        ? index + 1
        : key === "ArrowUp"
          ? index - width
          : key === "ArrowDown"
            ? Math.min(index + width, count - 1)
            : key === "Home"
              ? 0
              : count - 1;
  if (key === "ArrowUp" && next < 0) return "before";
  // Down from a row with nothing below it in this column (a short last row) stays put.
  if (key === "ArrowDown" && Math.floor(next / width) === Math.floor(index / width)) return null;
  if (next < 0 || next >= count || next === index) return null;
  return next;
}
