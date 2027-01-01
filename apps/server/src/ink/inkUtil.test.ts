// oxlint-disable effecttsgo/node-builtin-import -- Real source files, links and edits.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { inkSourceFingerprint, inkSourceIdentity } from "./inkUtil.ts";
import { createTempDirTracker, writeTestFile } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-util-");
afterEach(cleanup);

const env = { INK_NO_PLUGINS: "1" };

describe("the files a design reads", () => {
  it("follows a newly available family member even when a catalog update preserves file times", () => {
    const project = makeTempDir();
    const catalog = makeTempDir();
    const model = writeTestFile(project, "model.ink", '(import "parts/pin.ink")');
    writeTestFile(catalog, "parts/pin.ink", "fallback");
    writeTestFile(project, "parts/pins.ink", "local");
    const table = (name: string) => JSON.stringify({ pins: { members: { [name]: {} } } });
    const index = writeTestFile(project, "parts/families.json", table("nut"));
    const replacement = writeTestFile(project, "update.json", table("pin"));
    for (const file of [index, replacement]) NodeFS.utimesSync(file, 1700000000, 1700000000);
    const read = () =>
      inkSourceIdentity(model, { env: { ...env, INK_PATH: catalog }, includeAssets: true });
    const fallback = read();
    expect(fallback).toContain("pin.ink");
    // A broken table at an earlier location stops Ink before it reaches the fallback.
    NodeFS.writeFileSync(index, "{");
    expect(read()).not.toBe(fallback);
    NodeFS.renameSync(replacement, index);
    const member = read();
    expect(member).toContain("pins.ink");
    // The kernel refuses a virtual part with a second record beside it.
    writeTestFile(project, "parts/pin.json", "{}");
    expect(read()).not.toBe(member);
  });

  it("tracks the virtual record ahead of a fallback and notices a conflicting model", () => {
    const dir = makeTempDir();
    const catalog = makeTempDir();
    const model = writeTestFile(dir, "model.ink", '(def spec (read-json "parts/pin.json"))');
    writeTestFile(catalog, "parts/pin.json", '{"size":50}');
    writeTestFile(dir, "parts/families.json", '{"pins":{"members":{"pin":{"size":10}}}}');
    const read = () =>
      inkSourceIdentity(model, { env: { ...env, INK_PATH: catalog }, includeAssets: true });
    const before = read();
    expect(before).toContain("families.json");
    expect(before).not.toContain("pin.json");
    writeTestFile(dir, "parts/pin.ink", "pin");
    expect(read()).not.toBe(before);
  });

  it("drops an ordinary import's cached result when a family claims the same name", () => {
    const dir = makeTempDir();
    const model = writeTestFile(dir, "model.ink", '(import "parts/pin.ink")');
    writeTestFile(dir, "parts/pin.ink", "pin");
    const before = inkSourceFingerprint(model, { env })!;
    writeTestFile(dir, "parts/families.json", '{"pins":{"members":{"pin":{}}}}');
    const after = inkSourceFingerprint(model, { env })!;
    expect(after.identity).not.toBe(before.identity);
    expect(after.content).not.toBe(before.content);
  });

  it.each([300, 1100])("notices an edit to the last of %i", (count) => {
    const dir = makeTempDir();
    const parts = Array.from({ length: count }, (_, i) => `part-${i}.ink`);
    for (const part of parts) writeTestFile(dir, part, "cube");
    const model = writeTestFile(dir, "a.ink", parts.map((part) => `(import "${part}")`).join("\n"));
    const read = () => [
      inkSourceIdentity(model, { env }),
      inkSourceIdentity(model, { env, includeAssets: true }),
      inkSourceFingerprint(model, { env })!.content,
    ];
    const before = read();
    expect(read()).toEqual(before);
    writeTestFile(dir, parts.at(-1)!, "long bar");
    for (const [i, after] of read().entries()) expect(after).not.toBe(before[i]);
  });

  // Only a disk that ignores case (macOS, Windows) can fail this: 2^30 spellings of 31 files.
  it("are each followed once, however their folders are spelled", () => {
    const dir = makeTempDir();
    const folder = (depth: number) => "x/".repeat(depth);
    for (let depth = 0; depth < 30; depth++)
      writeTestFile(dir, `${folder(depth)}a.ink`, '(import "x/a.ink") (import "X/a.ink")');
    const last = writeTestFile(dir, `${folder(30)}a.ink`, "cube");
    const read = () => inkSourceIdentity(NodePath.join(dir, "a.ink"), { env });
    const before = read();
    expect(before!.length).toBeLessThan(100_000);
    NodeFS.writeFileSync(last, "long bar");
    expect(read()).not.toBe(before);
  });

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "are each visited once, nearest first, through cycles, repeats and links",
    () => {
      const dir = NodeFS.realpathSync.native(makeTempDir());
      // `loop` is this folder again, so `loop/loop/a.ink` would never end if links were followed as named.
      NodeFS.symlinkSync(".", NodePath.join(dir, "loop"));
      const model = writeTestFile(
        dir,
        "a.ink",
        `(import "b.ink") (import "./lib/../b.ink") (import "${dir}/b.ink") (import "c.ink") (import "a.ink")`,
      );
      writeTestFile(dir, "b.ink", '(import "d.ink") (import "loop/a.ink") (import "gone.ink")');
      writeTestFile(dir, "c.ink", '(import "b.ink") (import "loop/b.ink") (import "d.ink")');
      writeTestFile(dir, "d.ink", '(import "a.ink") (import "loop/loop/a.ink")');
      const files = inkSourceIdentity(model, { env })!
        .split("\0")
        .filter((part) => part.endsWith(".ink"))
        .map((file) => NodePath.relative(dir, file));
      // A linked name is its own path, listed under the file it leads to.
      expect(files.join(" ")).toBe("a.ink b.ink c.ink d.ink a.ink gone.ink b.ink a.ink");
    },
  );
});
