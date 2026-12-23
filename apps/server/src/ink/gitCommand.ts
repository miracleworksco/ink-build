// oxlint-disable effecttsgo/node-builtin-import -- Finds Git on PATH before running it in a stranger's folder.
import * as NodePath from "node:path";

import { isPathInsideDir } from "./inkUtil.ts";
import { findOnPath } from "./toolbelt.ts";

/** An absolute path nothing is at, so starting it says Git is missing and looks nowhere else. */
export const NO_GIT = NodePath.resolve(
  NodePath.parse(process.execPath).root,
  "git-is-not-installed",
);

/**
 * Git by its full path, or null when PATH has none. A plain `git` started in a project's folder may
 * be the project's own: Windows looks there first, and so does a PATH with an empty or relative entry.
 */
export function gitCommand(
  projectDir: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const path = env.PATH ?? env.Path ?? "";
  const dirs = path
    .split(NodePath.delimiter)
    .map((dir) => dir.replace(/^"(.*)"$/, "$1"))
    .filter((dir) => NodePath.isAbsolute(dir) && !isPathInsideDir(projectDir, dir));
  return findOnPath("git", dirs, platform);
}
