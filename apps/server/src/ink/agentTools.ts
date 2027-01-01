// oxlint-disable effecttsgo/node-builtin-import -- Work on the same private working copy as the viewer.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { z } from "zod";

import {
  inkSourceIdentity,
  isRecord,
  runInkCli,
  writeFileAtomic,
  type CliRun,
  type RunCli,
} from "./inkUtil.ts";
import { refusedPath } from "./publishedFiles.ts";
import { applyFiles, scanFolder } from "./syncFiles.ts";

interface Invocation {
  readonly signal: AbortSignal | undefined;
  readonly remember: (name: string, value: string) => Promise<string>;
}

function tool<T extends z.ZodRawShape>(
  name: string,
  description: string,
  fields: T,
  run: (args: z.infer<z.ZodObject<T>>, invocation: Invocation) => Promise<unknown>,
) {
  const schema = z.strictObject(fields);
  return {
    name,
    description,
    parameters: z.toJSONSchema(schema, { target: "draft-7" }),
    execute: (input: unknown, invocation: Invocation) => run(schema.parse(input), invocation),
  };
}

function revision(source?: string) {
  return source === undefined
    ? "new"
    : NodeCrypto.createHash("sha256").update(source).digest("hex").slice(0, 16);
}

const path = z.string().describe("Project-relative .ink file name");
const expected = z.string().describe("The revision from read_ink, or new for a new file");

function checkPath(relative: string) {
  if (!relative.endsWith(".ink") || refusedPath(relative))
    throw new Error("Choose a project-relative .ink file.");
}

// A later model call can become durable as soon as a tool returns. Persist
// the finished file and directory entries before saying that it was saved.
function flush(root: string, file: string) {
  for (let entry = file; ; entry = NodePath.dirname(entry)) {
    const fd = NodeFS.openSync(entry, NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW);
    try {
      NodeFS.fsyncSync(fd);
    } finally {
      NodeFS.closeSync(fd);
    }
    if (entry === root) break;
  }
}

function report(result: CliRun) {
  try {
    const body: unknown = JSON.parse(result.stdout);
    if (isRecord(body)) {
      const {
        ok,
        verdict,
        counts,
        blockers,
        not_checked,
        watertight,
        warnings,
        print_check,
        error,
        next_action,
      } = body;
      return {
        exit: result.code,
        ok,
        verdict,
        counts,
        requirements:
          isRecord(body.checks) && isRecord(body.checks.requirements)
            ? {
                all_proven: body.checks.requirements.all_proven,
                counts: body.checks.requirements.counts,
              }
            : undefined,
        blockers,
        not_checked,
        watertight,
        warnings,
        print_check,
        error,
        next_action,
      };
    }
  } catch {
    /* Syntax errors may only produce a diagnostic. */
  }
  return { exit: result.code, diagnostic: (result.stderr || result.stdout).slice(0, 3000) };
}

// The runner only knows JSON schemas, cancellation and durable per-call values.
// Ink owns file admission, conflict detection, proof, and export semantics.
export function inkAgentWorkspace(
  root: string,
  projects: string,
  cli: string,
  run: RunCli = runInkCli,
) {
  if (
    NodeFS.realpathSync.native(root) !== root ||
    !root.startsWith(NodeFS.realpathSync.native(projects) + NodePath.sep)
  )
    throw new Error("Open a project in this private workspace before starting a design.");
  const sources = async () => (await scanFolder(root)).files;
  return {
    instructions: [
      "You are an Ink Build hardware design agent. Work on the user's project with the supplied tools.",
      "Read the current source before editing. Keep unrelated edits. If a revision changed, read again and reconcile.",
      'For new designs, use ink_reference to read the Tour or Claims. Start with (import "std"). Ink uses millimetres. Boxes and cylinder-z are centred. min unions shapes, max intersects them, subtract cuts them. move takes a shape and x y z.',
      'Use parametric dimensions and meaningful requirements. State assumptions, mark concepts, and specify the process when known, e.g. (attr process "fdm"). Check both the material and empty space at each changed feature.',
      "Check the saved revision. Report proof and printing separately, including warnings and unknowns. A watertight mesh alone does not establish printability. Never claim untested fit, strength or print success.",
    ].join("\n"),
    tools: [
      tool(
        "ink_reference",
        "Read the installed Ink language reference (spec, e.g. Tour or Claims) or standard library (std, e.g. box). Use an empty section for the contents.",
        {
          book: z.enum(["spec", "std"]),
          section: z
            .string()
            .trim()
            .max(80)
            .regex(/^(?:[A-Za-z0-9][A-Za-z0-9 ._()+/-]*)?$/),
        },
        async ({ book, section }, { signal }) => {
          const result = await run(
            cli,
            section ? [book, "--section", section] : [book, "--contents"],
            {
              cwd: root,
              timeoutMs: 10_000,
              maxBuffer: 64 * 1024,
              ...(signal ? { signal } : {}),
            },
          );
          if (result.code !== 0 || result.stdout.length > 20_000)
            throw new Error("Choose a more specific section from the contents.");
          return result.stdout;
        },
      ),
      tool(
        "read_ink",
        "Read a complete Ink source and its revision. An empty path lists Ink files.",
        { path },
        async ({ path }) => {
          const files = await sources();
          if (path === "")
            return { files: Object.keys(files).filter((name) => name.endsWith(".ink")) };
          checkPath(path);
          const source = files[path];
          if (source && source.length > 100_000)
            throw new Error("This source is too large for one read.");
          return { revision: revision(source), source: source ?? null };
        },
      ),
      tool(
        "save_ink",
        "Save complete new source, or replace one exact occurrence when find is nonempty. Return the saved revision.",
        {
          path,
          expected,
          find: z.string().describe("Exact text to replace, or empty to write the entire file"),
          source: z.string().max(100_000),
        },
        async ({ path, expected, find, source }, { remember, signal }) => {
          checkPath(path);
          // Journal the old bytes before touching disk. Replaying the exact pair can
          // finish an interrupted rename and never overwrites a third version.
          const before = await remember("before", JSON.stringify((await sources())[path] ?? null));
          const original = z.string().nullable().parse(JSON.parse(before)) ?? undefined;
          if (revision(original) !== expected)
            throw new Error("Revision changed. Read the current file again.");
          if (
            find &&
            (!original?.includes(find) || original.indexOf(find) !== original.lastIndexOf(find))
          )
            throw new Error("Use a unique, exact match for find.");
          const next = find ? original!.replace(find, () => source) : source;
          if (!next.trim()) throw new Error("Provide the design source.");
          if (next.length > 100_000)
            throw new Error("The edited source is too large for one read.");
          signal?.throwIfAborted();
          await applyFiles(root, original === undefined ? {} : { [path]: original }, {
            [path]: next,
          });
          if ((await sources())[path] !== next)
            throw new Error("Revision changed. Read the current file again.");
          flush(root, NodePath.join(root, path));
          return { path, revision: revision(next) };
        },
      ),
      tool(
        "check_ink",
        "Run ink check --stage proof --require-proven. If export_stl is true, also mesh at 0.25 mm with --strict --print-check beside the .ink file.",
        {
          path,
          expected,
          export_stl: z.boolean(),
        },
        async ({ path, expected, export_stl }, { signal, remember }) => {
          checkPath(path);
          const source = (await sources())[path];
          if (source === undefined || revision(source) !== expected)
            throw new Error("Revision changed. Read the current file again.");
          const file = NodePath.join(root, path);
          const fingerprint = () => inkSourceIdentity(file, { inkCli: cli, includeAssets: true });
          const identity = fingerprint();
          const options = {
            cwd: root,
            timeoutMs: 120_000,
            maxBuffer: 2 << 20,
            ...(signal ? { signal } : {}),
          };
          const verify = () => {
            signal?.throwIfAborted();
            if (!identity || fingerprint() !== identity)
              throw new Error("The design changed during the check. Read and verify it again.");
          };
          const proof = await run(
            cli,
            ["check", file, "--stage", "proof", "--require-proven", "--compact"],
            options,
          );
          verify();
          if (!export_stl) return { proof: report(proof) };
          const output = path.slice(0, -4) + ".stl";
          const target = NodePath.join(root, output);
          const previous = () => {
            const stat = NodeFS.lstatSync(target, { throwIfNoEntry: false });
            if (!stat) return "new";
            if (!stat.isFile() || stat.nlink !== 1)
              throw new Error("Choose an ordinary STL destination.");
            return [stat.ino, stat.size, stat.mtimeMs].join("/");
          };
          const prior = await remember("output", previous());
          const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ink-export-"));
          try {
            const mesh = NodePath.join(tmp, "model.stl");
            const result = await run(
              cli,
              ["mesh", file, "--res", "0.25", "--strict", "--print-check", "--out", mesh],
              options,
            );
            verify();
            if (result.code === 0) {
              if (NodeFS.statSync(mesh).size > 64 << 20) throw new Error("Export exceeds 64 MiB.");
              const bytes = NodeFS.readFileSync(mesh);
              if (previous() === prior) writeFileAtomic(target, bytes, { mode: 0o600 });
              else if (
                previous() === "new" ||
                NodeFS.statSync(target).size !== bytes.length ||
                !NodeFS.readFileSync(target).equals(bytes)
              )
                throw new Error("The STL changed. Check the project before exporting again.");
              flush(root, target);
            }
            return {
              proof: report(proof),
              mesh: report(result),
              output: result.code === 0 ? output : null,
            };
          } finally {
            NodeFS.rmSync(tmp, { recursive: true, force: true });
          }
        },
      ),
    ],
  };
}
