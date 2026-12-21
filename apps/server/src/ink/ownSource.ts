// oxlint-disable effecttsgo/node-builtin-import -- Reads package manifests on disk, synchronously, at startup and for Home.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { existingPathInside, isFile } from "./inkUtil.ts";

/**
 * A dev server starts in `apps/server`, and web mode registers its startup folder as a project.
 * Workspace packages of the Ink Build monorepo are its own source, never a user's project; the
 * checkout root stays allowed so the repository itself can still be opened to work on.
 */
const MONOREPO_PACKAGE_NAME = "@t3tools/monorepo";
/** `apps/mobile-nitro/Modules/<name>` is the deepest workspace package today. */
const MAX_PACKAGE_DEPTH = 4;

function packageName(dir: string): string | null {
  try {
    const file = existingPathInside(dir, NodePath.join(dir, "package.json"));
    if (!file || !isFile(file)) return null;
    const manifest: unknown = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    if (typeof manifest !== "object" || manifest === null) return null;
    const name = (manifest as { readonly name?: unknown }).name;
    return typeof name === "string" ? name : "";
  } catch {
    return null;
  }
}

/** True when `root` is a workspace package of Ink Build's own source tree, such as `apps/server`. */
export function isInkBuildSourcePackage(root: string): boolean {
  const resolved = NodePath.resolve(root);
  if (packageName(resolved) === null) return false;
  let dir = resolved;
  for (let depth = 0; depth < MAX_PACKAGE_DEPTH; depth += 1) {
    const parent = NodePath.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
    const name = packageName(dir);
    if (name === MONOREPO_PACKAGE_NAME) return true;
  }
  return false;
}
