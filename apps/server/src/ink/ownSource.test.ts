// oxlint-disable effecttsgo/node-builtin-import -- Builds temp checkouts on disk.
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { isInkBuildSourcePackage } from "./ownSource.ts";
import { summarizeProject } from "./projectsHome.ts";
import { createTempDirTracker, writeTestFile as write } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-own-source-");
afterEach(cleanup);

const manifest = (name: string) => JSON.stringify({ name });

/** A fake Ink Build checkout with the package layout `vp run dev` starts in. */
function checkout(): string {
  const repo = makeTempDir();
  write(repo, "package.json", manifest("@t3tools/monorepo"));
  write(repo, "apps/server/package.json", manifest("t3"));
  write(repo, "apps/mobile-nitro/package.json", manifest("@t3tools/mobile-nitro"));
  write(repo, "apps/mobile-nitro/Modules/audio/package.json", manifest("audio"));
  return repo;
}

describe("isInkBuildSourcePackage", () => {
  it("recognises the server package a dev boot starts in, and nested workspace packages", () => {
    const repo = checkout();
    expect(isInkBuildSourcePackage(NodePath.join(repo, "apps/server"))).toBe(true);
    expect(isInkBuildSourcePackage(NodePath.join(repo, "apps/mobile-nitro/Modules/audio"))).toBe(
      true,
    );
  });

  it("is this very package when run from the real checkout", () => {
    expect(isInkBuildSourcePackage(NodePath.resolve(import.meta.dirname, "../.."))).toBe(true);
  });

  it("keeps the checkout root and plain folders inside it as projects", () => {
    const repo = checkout();
    expect(isInkBuildSourcePackage(repo)).toBe(false);
    write(repo, "examples/bracket/bracket.ink");
    expect(isInkBuildSourcePackage(NodePath.join(repo, "examples/bracket"))).toBe(false);
  });

  it("never matches a user's own code project, even an empty one named server", () => {
    const home = makeTempDir();
    write(home, "Projects/package.json", manifest("my-monorepo"));
    write(home, "Projects/server/package.json", manifest("server"));
    expect(isInkBuildSourcePackage(NodePath.join(home, "Projects/server"))).toBe(false);
    const empty = NodePath.join(makeTempDir(), "server");
    write(empty, ".gitignore");
    expect(isInkBuildSourcePackage(empty)).toBe(false);
    expect(isInkBuildSourcePackage(NodePath.join(home, "missing"))).toBe(false);
  });

  it("flags only Ink Build's own packages in Home summaries", () => {
    const repo = checkout();
    expect(summarizeProject(NodePath.join(repo, "apps/server"))).toMatchObject({
      exists: true,
      modelCount: 0,
      inkBuildSource: true,
    });
    const user = makeTempDir();
    expect(summarizeProject(user)).not.toHaveProperty("inkBuildSource");
  });
});
