// oxlint-disable effecttsgo/node-builtin-import -- Uses temp folders to test project sheet discovery.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { resolveProjectArtifact, scanProjectArtifacts } from "./exportFiles.ts";
import { createTempDirTracker } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-export-files-");
afterEach(cleanup);

function write(path: string, text: string) {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, text, "utf8");
}

describe("project sheets", () => {
  it("lists the sheet `ink drawing --out drawings` wrote, preferring this model's", () => {
    const dir = makeTempDir();
    const modelFile = NodePath.join(dir, "plate.ink");
    write(modelFile, "(body root (box 1 1 1))\n");
    write(NodePath.join(dir, "drawings", "bracket.svg"), "<svg/>");
    write(NodePath.join(dir, "drawings", "plate.svg"), "<svg/>");
    // The DXF beside it is a CAD download, not a sheet to read.
    write(NodePath.join(dir, "drawings", "plate.dxf"), "0\nEOF\n");

    const found = scanProjectArtifacts(modelFile, "plate");
    expect(found.map((entry) => entry.artifact)).toEqual([
      expect.objectContaining({ kind: "drawing", label: "2D drawing", filename: "plate.svg" }),
    ]);
    const served = resolveProjectArtifact(modelFile, "plate", found[0]!.artifact.id);
    expect(served).toMatchObject({
      absPath: NodePath.join(dir, "drawings", "plate.svg"),
      contentType: "image/svg+xml; charset=utf-8",
      openInline: true,
    });
  });

  it("keeps a wiring sheet and a drawing side by side, and ignores SVGs outside drawings/", () => {
    const dir = makeTempDir();
    const modelFile = NodePath.join(dir, "bench.ink");
    write(modelFile, "(body root (box 1 1 1))\n");
    write(NodePath.join(dir, "bench-wiring.html"), "<title>wiring sheet</title>");
    write(NodePath.join(dir, "drawings", "bench-root-arm.svg"), "<svg/>");
    write(NodePath.join(dir, "exports", "bench.svg"), "<svg/>");

    expect(
      scanProjectArtifacts(modelFile, "bench")
        .map((entry) => [entry.artifact.kind, entry.artifact.filename])
        .toSorted(),
    ).toEqual([
      ["drawing", "bench-root-arm.svg"],
      ["wiring-sheet", "bench-wiring.html"],
    ]);
  });

  it("ignores a drawings/ symlink escaping the model folder", () => {
    const dir = makeTempDir();
    const outside = makeTempDir();
    const modelFile = NodePath.join(dir, "demo.ink");
    write(modelFile, "(body root (box 1 1 1))\n");
    write(NodePath.join(outside, "demo.svg"), "<svg/>");
    try {
      NodeFS.symlinkSync(outside, NodePath.join(dir, "drawings"));
    } catch {
      return;
    }
    expect(scanProjectArtifacts(modelFile, "demo")).toEqual([]);
  });
});
