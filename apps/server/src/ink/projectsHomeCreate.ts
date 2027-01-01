// oxlint-disable effecttsgo/node-builtin-import -- Creates project folders and copies bundled examples on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";

import * as ProcessRunner from "../processRunner.ts";
import { gitCommand } from "./gitCommand.ts";
import {
  bridgeFailure,
  canonicalizePath,
  existingPathInside,
  isDir,
  isFile,
  isPathInsideDir,
  isRecord,
  parseJsonEnvelope,
  type BridgeAnswer,
} from "./inkUtil.ts";
import { releaseFilesProblem, writeProjectOrigin, type ProjectOrigin } from "./publishedFiles.ts";
import { isInkFile, readDirNames, readText, type StarterExample } from "./projectsHome.ts";

/**
 * Creating a project folder or copying a starter example into one, then putting it under Git.
 * Examples are only ever named by id; the client never hands us a source path.
 */

/** Never copied out of an example: VCS metadata and build output. */
const SKIPPED_COPY_NAMES = new Set(["node_modules", "target", "__pycache__"]);

const MAX_FOLDER_NAME_CHARS = 64;
const GIT_COMMAND_TIMEOUT_MS = 10_000;
const GIT_OUTPUT_BYTES = 64 * 1024;
const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** Default `.gitignore` written to newly created or copied Ink projects. */
const DEFAULT_PROJECT_GITIGNORE = [
  "# Ink Build caches, renders, and generated outputs",
  // Ignore contents, leaving Git free to descend into folders containing models.
  ...["renders", "exports", "artifacts", "generated", "prints", "sweeps"].flatMap((name) => [
    `**/${name}/**`,
    `!**/${name}/**/`,
    `!**/${name}/**/*.[iI][nN][kK]`,
  ]),
  "target/",
  "cache/",
  ".ink/origin.json",
  "tmp/",
  ".DS_Store",
  "Thumbs.db",
  "*.tmp",
  "*.bak",
  "",
].join("\n");

interface GitOptions {
  readonly gitBin?: string;
  readonly gitTimeoutMs?: number;
  /** For tests: the `xcode-select` the macOS developer-tools check runs. */
  readonly xcodeSelectBin?: string;
  /** The first commit's message. */
  readonly message?: string;
  /** Commits every file there, even one the project's own `.gitignore` names. */
  readonly everyFile?: boolean;
}

interface ProjectCreationOptions extends GitOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** A safe single folder name from what the user typed: `FRC 2026 Robot` → `frc-2026-robot`. */
export function projectFolderName(raw: string): string | null {
  const slug = raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_FOLDER_NAME_CHARS)
    .replace(/-+$/g, "");
  if (!slug) return null;
  return WINDOWS_RESERVED_NAMES.test(slug) ? `${slug}-project` : slug;
}

function expandHomePath(raw: string, homeDir: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return NodePath.join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

/**
 * Ink Build's managed projects directory: `INK_PROJECTS_DIR` when set, otherwise
 * `~/.ink-build/projects` (auto-created on first project creation). Never mingles with `~/Projects`.
 */
export function defaultProjectsParent(
  homeDir: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const override = env.INK_PROJECTS_DIR?.trim();
  if (override && !override.includes("\0")) {
    return NodePath.resolve(expandHomePath(override, homeDir));
  }
  return NodePath.join(homeDir, ".ink-build", "projects");
}

/** An absolute parent folder from `parentDir` (with `~` expanded), or the managed default. */
function resolveParentDir(
  raw: unknown,
  homeDir: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
    return defaultProjectsParent(homeDir, env);
  }
  if (typeof raw !== "string" || raw.includes("\0")) return null;
  const expanded = expandHomePath(raw, homeDir);
  return NodePath.isAbsolute(expanded) ? NodePath.resolve(expanded) : null;
}

function writeDefaultGitignore(projectDir: string): void {
  const gitignorePath = NodePath.join(projectDir, ".gitignore");
  if (NodeFS.existsSync(gitignorePath)) return;
  try {
    NodeFS.writeFileSync(gitignorePath, DEFAULT_PROJECT_GITIGNORE, "utf8");
  } catch {
    // Non-fatal: continue attempting git init.
  }
}

/**
 * Whether `command` is macOS's `/usr/bin/git`, a stub that opens a "requires the command line
 * developer tools" dialog until they are installed. A Homebrew or Xcode git earlier on PATH is real.
 */
const isMacGitStub = (command: string, platform: NodeJS.Platform) =>
  platform === "darwin" && command === "/usr/bin/git";

/**
 * Puts `projectDir` under Git with a default `.gitignore` and an initial commit; false when Git is
 * unavailable. Runs off the event loop through `ProcessRunner`, which ends a timed-out git's whole
 * process group (hooks and filters included) with SIGTERM, then SIGKILL.
 */
export const initializeProjectGitRepo = Effect.fn("ink.projectsHome.initializeProjectGitRepo")(
  function* (projectDir: string, options: GitOptions = {}) {
    if (!isDir(projectDir)) return false;
    const gitDir = NodePath.join(projectDir, ".git");
    if (NodeFS.existsSync(gitDir)) return true;

    writeDefaultGitignore(projectDir);
    const runner = yield* ProcessRunner.ProcessRunner;
    const platform = yield* HostProcess.Platform;
    const command = options.gitBin ?? gitCommand(projectDir, platform);
    if (command === null) return false;
    const run = (bin: string, args: readonly string[]) =>
      runner
        .run({
          command: bin,
          args,
          cwd: projectDir,
          env: { GIT_TERMINAL_PROMPT: "0" },
          timeout: Duration.millis(options.gitTimeoutMs ?? GIT_COMMAND_TIMEOUT_MS),
          timeoutBehavior: "timedOutResult",
          outputMode: "truncate",
          maxOutputBytes: GIT_OUTPUT_BYTES,
        })
        .pipe(Effect.result);
    const git = (args: readonly string[]) => run(command, args);
    type GitResult = Effect.Success<ReturnType<typeof git>>;
    const ok = (result: GitResult) =>
      Result.isSuccess(result) && !result.success.timedOut && result.success.code === 0;
    /**
     * Only git refusing the command (a nonzero exit) can be helped by retrying it another way; a
     * timeout, a signal or a failed spawn cannot.
     */
    const refused = (result: GitResult) =>
      Result.isSuccess(result) &&
      !result.success.timedOut &&
      result.success.code !== null &&
      result.success.code !== 0;

    // Without the developer tools, never call the stub: it would raise a dialog on a first open.
    if (
      isMacGitStub(command, platform) &&
      !ok(yield* run(options.xcodeSelectBin ?? "/usr/bin/xcode-select", ["-p"]))
    ) {
      return false;
    }
    // Older Git has no `-b`.
    const init = yield* git(["init", "-b", "main"]);
    if (!ok(init) && !(refused(init) && ok(yield* git(["init"])))) return false;
    // Never run add/commit unless this directory itself now holds a `.git` repo.
    if (!NodeFS.existsSync(gitDir)) return false;
    if (!ok(yield* git(["add", "-A", ...(options.everyFile ? ["--force"] : [])]))) return false;
    const message = options.message ?? "Initial Ink project";
    const commit = yield* git(["commit", "--quiet", "--no-gpg-sign", "-m", message]);
    if (ok(commit)) return true;
    if (!refused(commit)) return false;
    // Fresh machines / CI runners may not have global git user.name or user.email configured.
    return ok(
      yield* git([
        "-c",
        "user.name=Ink Build",
        "-c",
        "user.email=ink-build@local",
        "commit",
        "--quiet",
        "--no-gpg-sign",
        "-m",
        message,
      ]),
    );
  },
);

function displayName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, 120);
}

function ensureParent(parent: string): string | null {
  try {
    NodeFS.mkdirSync(parent, { recursive: true });
    return isDir(parent) ? null : "That location is not a folder.";
  } catch {
    return "Couldn’t create the parent folder.";
  }
}

/** The folder part of creating a project; `created` names the folder to put under Git. */
function makeProjectFolder(
  body: unknown,
  homeDir: string,
  options: ProjectCreationOptions,
): { readonly answer: BridgeAnswer; readonly created?: string } {
  const input: Record<string, unknown> = isRecord(body) ? body : {};
  const name = typeof input.name === "string" ? displayName(input.name) : "";
  const folder = projectFolderName(name);
  if (!folder) return { answer: bridgeFailure(400, "Give the project a name.") };
  const parent = resolveParentDir(input.parentDir, homeDir, options.env);
  if (!parent) return { answer: bridgeFailure(400, "Choose a full folder path for the project.") };
  const parentError = ensureParent(parent);
  if (parentError) return { answer: bridgeFailure(400, parentError) };
  const target = NodePath.join(parent, folder);
  if (NodePath.dirname(target) !== parent)
    return { answer: bridgeFailure(400, "That name isn’t a valid folder.") };
  if (NodeFS.existsSync(target)) {
    if (!existingPathInside(parent, target) || !isDir(target)) {
      return { answer: bridgeFailure(409, `A file named ${folder} already exists there.`) };
    }
    if (readDirNames(target).length > 0) {
      // The exact folder, so Home can offer to open it rather than guess the path.
      return {
        answer: {
          status: 409,
          body: {
            error: `A folder named ${folder} already exists there.`,
            existingPath: target,
            existingName: folder,
          },
        },
      };
    }
  } else {
    try {
      NodeFS.mkdirSync(target);
    } catch {
      return { answer: bridgeFailure(500, "Couldn’t create the project folder.") };
    }
  }
  return { answer: { status: 200, body: { path: target, name } }, created: target };
}

/** Git setup still running for a new project folder, by folder. */
const pendingGit = new Map<string, Fiber.Fiber<boolean>>();

/**
 * Starts Git setup without waiting for it, so a new project opens before three git processes run.
 * Detached, so an HTTP disconnect cannot cancel it between init and commit.
 */
const startProjectGitRepo = Effect.fn("ink.projectsHome.startProjectGitRepo")(function* (
  projectDir: string,
  options: ProjectCreationOptions,
) {
  const fiber = yield* Effect.forkDetach(initializeProjectGitRepo(projectDir, options));
  pendingGit.set(projectDir, fiber);
  yield* Effect.forkDetach(
    Fiber.await(fiber).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (pendingGit.get(projectDir) === fiber) pendingGit.delete(projectDir);
        }),
      ),
    ),
  );
});

/** Waits for background Git setup still running for `projectDir`, or for every folder. */
export function projectGitSettled(projectDir?: string) {
  const fibers = projectDir === undefined ? [...pendingGit.values()] : [pendingGit.get(projectDir)];
  return Effect.forEach(
    fibers.filter((fiber) => fiber !== undefined),
    (fiber) => Fiber.await(fiber),
    { discard: true },
  );
}

/** `POST /api/ink/home/create-project` `{ name, parentDir? }` → `{ path, name }`. */
export const createProjectFolder = Effect.fn("ink.projectsHome.createProjectFolder")(function* (
  body: unknown,
  homeDir: string,
  options: ProjectCreationOptions = {},
) {
  const { answer, created } = makeProjectFolder(body, homeDir, options);
  if (created) yield* startProjectGitRepo(created, options);
  return answer;
});

/** `<parent>/<folder>`, else the first free `<folder>-2`, `<folder>-3`, …; null past 999. */
function uniqueTarget(parent: string, folder: string, reserved?: string): string | null {
  for (let suffix = 1; suffix < 1000; suffix++) {
    const candidate = NodePath.join(parent, suffix === 1 ? folder : `${folder}-${suffix}`);
    // A dangling link also occupies the name. Retrying mkdir on it would never make progress.
    if (candidate !== reserved && !NodeFS.lstatSync(candidate, { throwIfNoEntry: false }))
      return candidate;
  }
  return null;
}

/**
 * Rewrites relative parent imports (`(import "../../parts/...")`, `(import "../../lib/...")`) in a
 * copied example so the new project builds cleanly from any directory via `INK_PATH` (for catalog
 * parts) and bundled local copies (for shared helper libraries outside the example folder).
 */
function rewriteCopiedExampleImports(sourceRoot: string, targetRoot: string): void {
  const copiedExternal = new Map<string, string>();

  const copyExternalFile = (absSource: string): string | null => {
    const key = canonicalizePath(absSource);
    const existing = copiedExternal.get(key);
    if (existing) return existing;
    if (!isFile(absSource)) return null;
    const base = NodePath.basename(absSource);
    const libDir = NodePath.join(targetRoot, "lib");
    NodeFS.mkdirSync(libDir, { recursive: true });
    const dest = NodePath.join(libDir, base);
    if (!NodeFS.existsSync(dest)) {
      NodeFS.copyFileSync(absSource, dest);
    }
    copiedExternal.set(key, dest);
    rewriteFile(absSource, dest);
    return dest;
  };

  const rewriteFile = (origFilePath: string, copiedFilePath: string): void => {
    const raw = readText(copiedFilePath);
    if (raw === null) return;
    const origDir = NodePath.dirname(origFilePath);
    const copiedDir = NodePath.dirname(copiedFilePath);
    let changed = false;

    const updated = raw.replace(
      /(\((?:import|read-json|import-stl)\s+")(\.\.\/[^"]+)(")/g,
      (full, prefix: string, relImport: string, suffix: string) => {
        const resolved = NodePath.resolve(origDir, relImport);
        if (isPathInsideDir(sourceRoot, resolved)) return full;

        const normalized = relImport.replace(/\\/g, "/");
        const partsMatch = normalized.match(/(?:^|\/)(?:catalog\/)?(parts\/.+)$/);
        if (partsMatch?.[1]) {
          changed = true;
          return `${prefix}${partsMatch[1]}${suffix}`;
        }

        const copiedHelper = copyExternalFile(resolved);
        if (copiedHelper) {
          const nextRel = NodePath.relative(copiedDir, copiedHelper).replace(/\\/g, "/");
          changed = true;
          return `${prefix}${nextRel}${suffix}`;
        }
        return full;
      },
    );

    if (changed) {
      NodeFS.writeFileSync(copiedFilePath, updated, "utf8");
    }
  };

  const walk = (origDir: string, copiedDir: string): void => {
    for (const name of readDirNames(copiedDir)) {
      if (name.startsWith(".")) continue;
      const origChild = NodePath.join(origDir, name);
      const copiedChild = NodePath.join(copiedDir, name);
      if (isDir(copiedChild)) {
        if (name !== "lib" || isDir(origChild)) {
          walk(origChild, copiedChild);
        }
      } else if (isInkFile(copiedChild)) {
        rewriteFile(origChild, copiedChild);
      }
    }
  };

  walk(sourceRoot, targetRoot);
}

function copyStarterFiles(example: StarterExample, target: string): void {
  const root = NodeFS.realpathSync.native(example.dirPath);
  NodeFS.cpSync(root, target, {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter: (source) => {
      if (source === root) return true;
      const base = NodePath.basename(source);
      if (base.startsWith(".") || SKIPPED_COPY_NAMES.has(base)) return false;
      if (!NodeFS.lstatSync(source).isSymbolicLink()) return true;
      // Preserve in-tree file aliases as independent files. A copied link could
      // send the import rewriter back into the starter or outside the project.
      const file = existingPathInside(root, source);
      if (file && isFile(file)) {
        NodeFS.copyFileSync(file, NodePath.join(target, NodePath.relative(root, source)));
      }
      return false;
    },
  });
  rewriteCopiedExampleImports(example.dirPath, target);
}

/** A packaged Ink runtime folder (`…/resources/ink`) and the hash of the catalog it ships. */
interface BundledInkRoot {
  readonly root: string;
  readonly hash: string;
}

/**
 * The Ink runtime folders an installer or updater owns: each `INK_PATH` catalog whose parent holds
 * the bundle's `release.json`, plus an AppImage's current mount. A developer checkout has none.
 */
export function bundledInkRoots(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): BundledInkRoot[] {
  const candidates = (env.INK_PATH ?? "")
    .split(platform === "win32" ? ";" : ":")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => NodePath.dirname(NodePath.resolve(entry)));
  if (env.APPIMAGE && env.APPDIR) candidates.push(NodePath.join(env.APPDIR, "resources", "ink"));
  const roots: BundledInkRoot[] = [];
  for (const root of new Set(candidates)) {
    const release = readText(NodePath.join(root, "release.json"));
    const catalog = release ? parseJsonEnvelope(release)?.catalog : null;
    const hash = isRecord(catalog) ? catalog.sha256 : null;
    if (typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)) roots.push({ root, hash });
  }
  return roots;
}

/** Errors Windows gives while antivirus or the search indexer briefly holds a new file open. */
const TRANSIENT_FS_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
/** Waits between tries: about 1.5 s in all, like graceful-fs on Windows. */
const RENAME_BACKOFF_MS = [20, 40, 80, 160, 250, 250, 250, 250, 250];

function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export interface BundledStarterOptions {
  /** Tests stand in for the filesystem's rename and the wait between tries. */
  readonly rename?: (from: string, to: string) => void;
  readonly sleep?: (ms: number) => void;
  /** An example that could not be copied this time; the next listing tries again. */
  readonly skipped?: (example: StarterExample, error: unknown) => void;
}

/**
 * Lists each bundled example as a stable, writable copy keyed by its catalog, never the installed
 * folder: an update replaces it, macOS seals it, a `.deb` is read-only and an AppImage moves.
 * "Copy to project" still reads the original. One example that cannot be copied is left out (and
 * reported to `skipped`) rather than costing the whole list.
 */
export function bundledStarterExamples(
  examples: StarterExample[],
  stateDir: string,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
  { rename = NodeFS.renameSync, sleep = sleepSync, skipped }: BundledStarterOptions = {},
): StarterExample[] {
  const roots = bundledInkRoots(env, platform);
  if (roots.length === 0) return examples;
  const renameSoon = (from: string, to: string) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return rename(from, to);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        const wait = RENAME_BACKOFF_MS[attempt];
        if (wait === undefined || !code || !TRANSIENT_FS_CODES.has(code)) throw error;
        sleep(wait);
      }
    }
  };
  return examples.flatMap((example) => {
    const bundle = roots.find((root) => isPathInsideDir(root.root, example.dirPath));
    if (!bundle) return [example];
    const parent = NodePath.join(stateDir, "ink-starters", bundle.hash);
    const dirPath = NodePath.join(parent, example.id);
    if (!isDir(dirPath)) {
      try {
        NodeFS.mkdirSync(parent, { recursive: true });
        const temp = NodeFS.mkdtempSync(NodePath.join(parent, ".copy-"));
        try {
          const staged = NodePath.join(temp, "example");
          copyStarterFiles(example, staged);
          renameSoon(staged, dirPath);
        } finally {
          NodeFS.rmSync(temp, { recursive: true, force: true });
        }
      } catch (error) {
        // A concurrent listing may have finished the same copy first.
        if (!isDir(dirPath)) {
          skipped?.(example, error);
          return [];
        }
      }
    }
    return [
      {
        ...example,
        dirPath,
        modelPath: NodePath.join(dirPath, NodePath.relative(example.dirPath, example.modelPath)),
      },
    ];
  });
}

/** The copying part of starting from an example; `created` names the folder to put under Git. */
function copyExampleFolder(
  body: unknown,
  examples: readonly StarterExample[],
  homeDir: string,
  options: ProjectCreationOptions,
): { readonly answer: BridgeAnswer; readonly created?: string } {
  const input: Record<string, unknown> = isRecord(body) ? body : {};
  const example = examples.find((candidate) => candidate.id === input.exampleId);
  if (!example) return { answer: bridgeFailure(404, "That example isn’t available.") };
  const name =
    typeof input.name === "string" && input.name.trim() ? displayName(input.name) : example.name;
  const folder = projectFolderName(name) ?? example.id;
  const parent = resolveParentDir(input.parentDir, homeDir, options.env);
  if (!parent) return { answer: bridgeFailure(400, "Choose a full folder path for the project.") };
  const parentError = ensureParent(parent);
  if (parentError) return { answer: bridgeFailure(400, parentError) };
  const target = uniqueTarget(parent, folder);
  if (!target) return { answer: bridgeFailure(409, `Too many folders named ${folder} there.`) };
  try {
    copyStarterFiles(example, target);
  } catch {
    try {
      NodeFS.rmSync(target, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup; still return a clean JSON failure.
    }
    return { answer: bridgeFailure(500, "Couldn’t copy the example.") };
  }
  return {
    created: target,
    answer: {
      status: 200,
      body: {
        path: target,
        name,
        primaryModelPath: NodePath.join(
          target,
          NodePath.relative(example.dirPath, example.modelPath),
        ),
      },
    },
  };
}

/** `POST /api/ink/home/copy-example` `{ exampleId, name?, parentDir? }` → `{ path, name, primaryModelPath }`. */
export const copyExampleToProject = Effect.fn("ink.projectsHome.copyExampleToProject")(function* (
  body: unknown,
  examples: readonly StarterExample[],
  homeDir: string,
  options: ProjectCreationOptions = {},
) {
  const { answer, created } = copyExampleFolder(body, examples, homeDir, options);
  if (created) yield* startProjectGitRepo(created, options);
  return answer;
});

/** Makes `<parent>/<folder>`, or the first free `<folder>-2`, …, never one that was there. */
export function claimNewFolder(parent: string, folder: string, reserved?: string): string | null {
  for (
    let target = uniqueTarget(parent, folder, reserved);
    target;
    target = uniqueTarget(parent, folder, reserved)
  ) {
    try {
      NodeFS.mkdirSync(target);
      return target;
    } catch (error) {
      // Another project took the name first.
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return null;
    }
  }
  return null;
}

function writeNewFiles(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    const to = NodePath.join(root, path);
    NodeFS.mkdirSync(NodePath.dirname(to), { recursive: true });
    // `wx`: a disk that folds two names together fails here instead of losing one.
    NodeFS.writeFileSync(to, text, { flag: "wx" });
  }
}

/**
 * Writes a published release into a new folder in the projects directory, under Git with a first
 * commit, and remembers where it came from. Whatever stops it partway, the folder goes; a Git that
 * is missing or fails does not, since the design is as useful without (`underGit` says which).
 */
export const createPublishedProject = Effect.fn("ink.projectsHome.createPublishedProject")(
  function* (
    release: {
      readonly title: string;
      readonly files: Readonly<Record<string, string>>;
      readonly file: string;
      readonly origin: ProjectOrigin;
    },
    homeDir: string,
    options: ProjectCreationOptions = {},
  ) {
    const { title, files, file, origin } = release;
    const problem = releaseFilesProblem(files);
    if (problem) return bridgeFailure(422, problem);
    const parent = defaultProjectsParent(homeDir, options.env);
    const parentError = ensureParent(parent);
    if (parentError) return bridgeFailure(400, parentError);
    const failed = bridgeFailure(500, "Couldn’t write the project. Nothing was kept.");
    return yield* Effect.acquireUseRelease(
      Effect.sync(() =>
        claimNewFolder(parent, projectFolderName(origin.project) ?? "published-project"),
      ),
      (target) =>
        target === null
          ? Effect.succeed(bridgeFailure(500, "Couldn’t create the project folder."))
          : Effect.gen(function* () {
              yield* Effect.sync(() => writeNewFiles(target, files));
              const underGit = yield* initializeProjectGitRepo(target, {
                ...options,
                everyFile: true,
                message: `Open ${origin.owner}/${origin.project} release ${origin.release}`,
              });
              // Half a repository would pass for one; publishing sets up a whole one.
              if (!underGit)
                NodeFS.rmSync(NodePath.join(target, ".git"), { recursive: true, force: true });
              yield* writeProjectOrigin(target, origin);
              return {
                status: 200,
                body: {
                  path: target,
                  name: title,
                  primaryModelPath: NodePath.join(target, file),
                  underGit,
                },
              };
            }),
      (target, exit) =>
        Effect.sync(() => {
          if (target && exit._tag === "Failure")
            NodeFS.rmSync(target, { recursive: true, force: true });
        }),
    ).pipe(
      Effect.tapCause((cause) => Effect.logWarning("Could not write a published project", cause)),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        () => Effect.succeed<BridgeAnswer>(failed),
      ),
    );
  },
);
