import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

// The stock SDK only searches up to the repository root. Read explicit ancestor
// instructions under the user's home without granting the agent extra workspace roots.
export const cursorAncestorRules = Effect.fn("Cursor.ancestorRules")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  cwd: string,
  home: string,
) {
  const root = yield* fs.realPath(home).pipe(Effect.orElseSucceed(() => ""));
  const workspace = yield* fs.realPath(cwd).pipe(Effect.orElseSucceed(() => ""));
  if (!root || root === path.dirname(root) || !workspace.startsWith(root + path.sep)) return "";
  const result: string[] = [];
  let remaining = 128n * 1024n;
  const isDirect = (file: string) =>
    fs.realPath(file).pipe(
      Effect.map((resolved) => resolved === file),
      Effect.orElseSucceed(() => false),
    );
  const read = Effect.fnUntraced(function* (file: string) {
    if (!(yield* isDirect(file))) return;
    const info = yield* fs.stat(file);
    if (info.type !== "File" || info.size > remaining) return;
    remaining -= info.size;
    const text = yield* fs.readFileString(file);
    if (file.endsWith(".mdc")) {
      const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
      if (!front || !/^alwaysApply:[ \t]*true[ \t]*\r?$/m.test(front[1] ?? "")) return;
    }
    result.push(`Instructions from ${file}:\n${text}`);
  });
  const parents: string[] = [];
  for (let dir = path.dirname(workspace); parents.length < 32; dir = path.dirname(dir)) {
    parents.push(dir);
    if (dir === root) break;
  }
  for (const dir of parents.reverse()) {
    const rules = path.join(dir, ".cursor", "rules");
    const files = [path.join(dir, "AGENTS.md"), path.join(dir, ".cursorrules")];
    if (yield* isDirect(rules)) {
      const names = yield* fs.readDirectory(rules).pipe(Effect.orElseSucceed(() => []));
      for (const name of names
        .filter((n) => n.endsWith(".mdc"))
        .sort()
        .slice(0, 128)) {
        files.push(path.join(rules, name));
      }
    }
    for (const file of files) yield* read(file).pipe(Effect.ignore);
  }
  return result.join("\n\n");
});
