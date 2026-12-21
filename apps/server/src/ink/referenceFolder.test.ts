// oxlint-disable effecttsgo/node-builtin-import -- Builds temp project folders with reference files on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { listReferenceFiles, resolveReferenceFile } from "./referenceFolder.ts";
import { createTempDirTracker, writeTestFile as write } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-ref-");
afterEach(cleanup);

/** Linux and macOS canonicalize `/tmp` differently (macOS resolves to `/private/tmp`). */
const canon = (path: string) => NodeFS.realpathSync(path);

describe("listReferenceFiles", () => {
  it("lists viewable files from reference/ and tdp/, sorted images-first, skipping metadata", () => {
    const proj = makeTempDir();
    write(proj, "reference/sheet-1.png", "PNG");
    write(proj, "reference/sheet-10.png", "PNG");
    write(proj, "reference/sheet-2.png", "PNG");
    write(proj, "reference/notes.pdf", "%PDF");
    write(proj, "reference/metadata.json", "{}");
    write(proj, "reference/SHA256SUMS", "deadbeef");
    write(proj, "reference/.hidden.png", "PNG");
    write(proj, "tdp/scan.jpg", "JPEG");

    const files = listReferenceFiles(proj);
    expect(files.map((file) => file.relPath)).toEqual([
      "reference/sheet-1.png",
      "reference/sheet-2.png",
      "reference/sheet-10.png",
      "tdp/scan.jpg",
      "reference/notes.pdf",
    ]);
    expect(files.map((file) => file.kind)).toEqual(["image", "image", "image", "image", "pdf"]);
    expect(files[0]?.sizeBytes).toBe(3);
  });

  it("ignores subdirectories inside reference/ — only top-level files are listed", () => {
    const proj = makeTempDir();
    write(proj, "reference/top.png", "PNG");
    write(proj, "reference/old/nested.png", "PNG");
    expect(listReferenceFiles(proj).map((file) => file.relPath)).toEqual(["reference/top.png"]);
  });
});

describe("resolveReferenceFile", () => {
  it("resolves a valid file inside reference/ to its canonical absolute path", () => {
    const proj = makeTempDir();
    const file = write(proj, "reference/sheet.png", "PNG");
    const resolved = resolveReferenceFile(proj, "reference/sheet.png");
    expect(resolved?.absPath).toBe(canon(file));
    expect(resolved?.contentType).toBe("image/png");
  });

  it("rejects traversal with ../", () => {
    const proj = makeTempDir();
    write(proj, "reference/ok.png", "PNG");
    write(NodePath.dirname(proj), "secret.png", "PNG");
    expect(resolveReferenceFile(proj, "reference/../../secret.png")).toBeNull();
    expect(resolveReferenceFile(proj, "../secret.png")).toBeNull();
  });

  it("rejects a file outside the reference folder (sibling files in project root)", () => {
    const proj = makeTempDir();
    write(proj, "reference/ok.png", "PNG");
    write(proj, "design.ink", "(assembly a)");
    expect(resolveReferenceFile(proj, "design.ink")).toBeNull();
  });

  it("rejects an absolute path", () => {
    const proj = makeTempDir();
    const file = write(proj, "reference/ok.png", "PNG");
    expect(resolveReferenceFile(proj, file)).toBeNull();
  });

  it("rejects an unviewable extension", () => {
    const proj = makeTempDir();
    write(proj, "reference/metadata.json", "{}");
    expect(resolveReferenceFile(proj, "reference/metadata.json")).toBeNull();
  });

  it("rejects a dotfile", () => {
    const proj = makeTempDir();
    write(proj, "reference/.secret.png", "PNG");
    expect(resolveReferenceFile(proj, "reference/.secret.png")).toBeNull();
  });

  it("keeps linked reference folders and intermediate directories inside their scope", () => {
    const base = makeTempDir();
    const proj = NodePath.join(base, "proj");
    const file = write(proj, "reference/real.png");
    write(base, "proj-evil/secret.png");
    NodeFS.symlinkSync("../proj-evil", NodePath.join(proj, "tdp"));
    NodeFS.symlinkSync("../tdp", NodePath.join(proj, "reference/linked"));
    NodeFS.symlinkSync("linked/secret.png", NodePath.join(proj, "reference/link.png"));
    NodeFS.symlinkSync("loop.png", NodePath.join(proj, "reference/loop.png"));
    expect(listReferenceFiles(proj).map((entry) => entry.name)).toEqual(["real.png"]);
    expect(resolveReferenceFile(proj, "reference/real.png")?.absPath).toBe(canon(file));
    expect(resolveReferenceFile(proj, "reference/linked/secret.png")).toBeNull();
    expect(resolveReferenceFile(proj, "tdp/secret.png")).toBeNull();
  });

  it("rejects a symlink that escapes the reference folder", () => {
    const proj = makeTempDir();
    const outside = makeTempDir();
    const secret = write(outside, "secret.png", "SHHH");
    write(proj, "reference/.keep", "");
    const link = NodePath.join(proj, "reference", "sneaky.png");
    try {
      NodeFS.symlinkSync(secret, link);
    } catch {
      // Filesystems without symlink support just skip this scenario.
      return;
    }
    expect(resolveReferenceFile(proj, "reference/sneaky.png")).toBeNull();
  });

  it("accepts a symlink that stays inside the reference folder", () => {
    const proj = makeTempDir();
    const target = write(proj, "reference/real.png", "PNG");
    const link = NodePath.join(proj, "reference", "alias.png");
    try {
      NodeFS.symlinkSync(target, link);
    } catch {
      return;
    }
    const resolved = resolveReferenceFile(proj, "reference/alias.png");
    expect(resolved?.absPath).toBe(canon(target));
  });

  it("rejects a path with a null byte", () => {
    const proj = makeTempDir();
    write(proj, "reference/ok.png", "PNG");
    expect(resolveReferenceFile(proj, "reference/ok.png\0")).toBeNull();
  });

  it("returns null for a non-existent reference file", () => {
    const proj = makeTempDir();
    write(proj, "reference/exists.png", "PNG");
    expect(resolveReferenceFile(proj, "reference/missing.png")).toBeNull();
  });
});
