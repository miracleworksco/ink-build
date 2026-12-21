// oxlint-disable effecttsgo/node-builtin-import -- Creates project folders and copies bundled examples on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";

import * as ProcessRunner from "../processRunner.ts";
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
  "target/",
  "renders/",
  "exports/",
  "artifacts/",
  "generated/",
  "prints/",
  "sweeps/",
  "cache/",
  "tmp/",
  ".DS_Store",
  "Thumbs.db",
  "*.tmp",
  "*.bak",
  "",
].join("\n");

interface ProjectCreationOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly gitBin?: string;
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
 * Puts `projectDir` under Git with a default `.gitignore` and an initial commit; false when Git is
 * unavailable. Runs off the event loop through `ProcessRunner`, which ends a timed-out git's whole
 * process group (hooks and filters included) with SIGTERM, then SIGKILL.
 */
export const initializeProjectGitRepo = Effect.fn("ink.projectsHome.initializeProjectGitRepo")(
  function* (
    projectDir: string,
    options: { readonly gitBin?: string; readonly gitTimeoutMs?: number } = {},
  ) {
    if (!isDir(projectDir)) return false;
    const gitDir = NodePath.join(projectDir, ".git");
    if (NodeFS.existsSync(gitDir)) return true;

    writeDefaultGitignore(projectDir);
    const runner = yield* ProcessRunner.ProcessRunner;
    const git = (args: readonly string[]) =>
      runner
        .run({
          command: options.gitBin ?? "git",
          args,
          cwd: projectDir,
          env: { GIT_TERMINAL_PROMPT: "0" },
          timeout: Duration.millis(options.gitTimeoutMs ?? GIT_COMMAND_TIMEOUT_MS),
          timeoutBehavior: "timedOutResult",
          outputMode: "truncate",
          maxOutputBytes: GIT_OUTPUT_BYTES,
        })
        .pipe(Effect.result);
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

    // Older Git has no `-b`.
    const init = yield* git(["init", "-b", "main"]);
    if (!ok(init) && !(refused(init) && ok(yield* git(["init"])))) return false;
    // Never run add/commit unless this directory itself now holds a `.git` repo.
    if (!NodeFS.existsSync(gitDir)) return false;
    if (!ok(yield* git(["add", "-A"]))) return false;
    const commit = yield* git(["commit", "--quiet", "--no-gpg-sign", "-m", "Initial Ink project"]);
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
        "Initial Ink project",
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

/** Detaches Git init so an HTTP disconnect cannot cancel it between init and commit. */
function finishProjectGitRepo(projectDir: string, options: ProjectCreationOptions) {
  return Effect.forkDetach(initializeProjectGitRepo(projectDir, options)).pipe(
    Effect.flatMap((fiber) => Fiber.await(fiber)),
  );
}

/** `POST /api/ink/home/create-project` `{ name, parentDir? }` → `{ path, name }`. */
export const createProjectFolder = Effect.fn("ink.projectsHome.createProjectFolder")(function* (
  body: unknown,
  homeDir: string,
  options: ProjectCreationOptions = {},
) {
  const { answer, created } = makeProjectFolder(body, homeDir, options);
  if (created) yield* finishProjectGitRepo(created, options);
  return answer;
});

/** `<parent>/<folder>`, else the first free `<folder>-2`, `<folder>-3`, …; null past 999. */
function uniqueTarget(parent: string, folder: string): string | null {
  for (let suffix = 1; suffix < 1000; suffix++) {
    const candidate = NodePath.join(parent, suffix === 1 ? folder : `${folder}-${suffix}`);
    if (!NodeFS.existsSync(candidate)) return candidate;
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
      /(\(import\s+")(\.\.\/[^"]+)(")/g,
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

/**
 * An AppImage gets a different mount point on each launch. Home saves the folder it opens,
 * so expose a stable copy of each bundled starter. Imports still use the mounted parts library.
 * Keep "Copy to project" reading the original, even if the opened copy was edited.
 */
export function appImageStarterExamples(
  examples: StarterExample[],
  stateDir: string,
  env: Readonly<Record<string, string | undefined>>,
): StarterExample[] {
  if (!env.APPIMAGE || !env.APPDIR) return examples;
  const ink = NodePath.join(env.APPDIR, "resources", "ink");
  const assemblies = NodePath.join(ink, "catalog", "assemblies");
  const release = readText(NodePath.join(ink, "release.json"));
  if (!release) return examples;
  const catalog = parseJsonEnvelope(release)?.catalog;
  const hash = isRecord(catalog) ? catalog.sha256 : null;
  if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) return examples;

  return examples.map((example) => {
    if (NodePath.dirname(example.dirPath) !== assemblies) return example;
    const parent = NodePath.join(stateDir, "ink-starters", hash);
    const dirPath = NodePath.join(parent, NodePath.basename(example.dirPath));
    if (!isDir(dirPath)) {
      NodeFS.mkdirSync(parent, { recursive: true });
      const temp = NodeFS.mkdtempSync(NodePath.join(parent, ".copy-"));
      try {
        const staged = NodePath.join(temp, "example");
        copyStarterFiles(example, staged);
        NodeFS.renameSync(staged, dirPath);
      } finally {
        NodeFS.rmSync(temp, { recursive: true, force: true });
      }
    }
    return {
      ...example,
      dirPath,
      modelPath: NodePath.join(dirPath, NodePath.basename(example.modelPath)),
    };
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
  if (created) yield* finishProjectGitRepo(created, options);
  return answer;
});
