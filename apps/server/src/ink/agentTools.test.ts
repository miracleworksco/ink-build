// oxlint-disable effecttsgo/node-builtin-import -- Use a disposable project for interrupted writes.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "vite-plus/test";
import { inkAgentWorkspace } from "./agentTools.ts";
import type { RunCli } from "./inkUtil.ts";
import { cliRun, createTempDirTracker, writeTestFile } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-agent-tools-");
afterEach(cleanup);

const source = "(param size 10)\n";
const path = "part.ink";
const invocation = () => {
  const values = new Map<string, string>();
  return {
    signal: undefined,
    remember: async (name: string, value: string) => {
      if (!values.has(name)) values.set(name, value);
      return values.get(name)!;
    },
  };
};

async function project(run?: RunCli) {
  const projects = makeTempDir();
  const root = NodePath.join(projects, "gear");
  const file = writeTestFile(root, path, source);
  const workspace = inkAgentWorkspace(root, projects, "ink", run);
  const tool = (name: string) => workspace.tools.find((tool) => tool.name === name)!.execute;
  const read = tool("read_ink");
  const { revision } = (await read({ path }, invocation())) as { revision: string };
  return { file, root, revision, read, save: tool("save_ink"), check: tool("check_ink") };
}

it("can replay an exact edit but never overwrites a later save or deletion", async () => {
  const { file, save, revision } = await project();
  const args = { path, expected: revision, find: "10", source: "11" };
  const pending = invocation();
  const saved = await save(args, pending);
  await expect(save(args, pending)).resolves.toEqual(saved);
  await expect(save(args, invocation())).rejects.toThrow(/Revision changed/);
  NodeFS.writeFileSync(file, "different");
  await expect(save(args, pending)).rejects.toThrow(/changed/);
  expect(NodeFS.readFileSync(file, "utf8")).toBe("different");
  NodeFS.unlinkSync(file);
  await expect(save(args, pending)).rejects.toThrow(/changed/);
  expect(NodeFS.existsSync(file)).toBe(false);
});

it("refuses links and out-of-project names even for new files", async () => {
  const { root, read, save } = await project();
  const other = writeTestFile(makeTempDir(), "other.ink", source);
  NodeFS.symlinkSync(other, NodePath.join(root, "link.ink"));
  for (const name of ["../part.ink", ".ink/state.ink", "not.txt"]) {
    await expect(read({ path: name }, invocation())).rejects.toThrow(/project-relative/);
  }
  await expect(
    save({ path: "link.ink", expected: "new", find: "", source }, invocation()),
  ).rejects.toThrow();
  expect(NodeFS.readFileSync(other, "utf8")).toBe(source);
});

it("checks the requested revision and refuses to replace a newer STL or report a stale proof", async () => {
  let replaceSource = false;
  const { root, file, check, revision } = await project(async (_cli, args) => {
    if (replaceSource) NodeFS.writeFileSync(file, "changed");
    if (args[0] === "mesh") {
      expect(args).toEqual([
        "mesh",
        file,
        "--res",
        "0.25",
        "--strict",
        "--print-check",
        "--out",
        expect.any(String),
      ]);
      NodeFS.writeFileSync(args.at(-1)!, "mesh");
      return cliRun(JSON.stringify({ watertight: true, print_check: { status: "review" } }));
    }
    expect(args).toEqual(["check", file, "--stage", "proof", "--require-proven", "--compact"]);
    return cliRun(JSON.stringify({ verdict: "passed", not_checked: ["strength"] }));
  });
  const args = { path, expected: revision, export_stl: true };
  const pending = invocation();
  const result = await check(args, pending);
  expect(result).toMatchObject({
    proof: { verdict: "passed", not_checked: ["strength"] },
    mesh: { watertight: true, print_check: { status: "review" } },
    output: "part.stl",
  });
  await expect(check(args, pending)).resolves.toEqual(result);
  const output = writeTestFile(root, "part.stl", "newer");
  await expect(check(args, pending)).rejects.toThrow(/STL changed/);
  replaceSource = true;
  await expect(check(args, invocation())).rejects.toThrow(/changed during/);
  expect(NodeFS.readFileSync(output, "utf8")).toBe("newer");
});
