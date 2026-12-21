// oxlint-disable effecttsgo/node-builtin-import -- Builds temp project folders and fake git binaries on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  createProjectFolder,
  defaultProjectsParent,
  initializeProjectGitRepo,
  projectFolderName,
  projectGitSettled,
} from "./projectsHomeCreate.ts";
import {
  createTempDirTracker,
  gitOutput,
  inkTestProcessRunnerLayer,
  writeExecutableScript,
  writeTestFile as write,
} from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-home-");
afterEach(cleanup);

/** A git that only creates `.git` and succeeds at everything. */
function fakeGitThatInits(bin: string): string {
  const path = NodePath.join(bin, "fake-git");
  writeExecutableScript(path, "#!/bin/sh\nmkdir -p .git\nexit 0\n");
  return path;
}

/** Whether `pid` is a live process; an exited child its parent has not reaped yet is not. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^\d+ \(.*\) Z /.test(NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return true;
  }
}

describe("creating project folders", () => {
  it("slugs names into one safe folder", () => {
    expect(projectFolderName("FRC 2026 Robot")).toBe("frc-2026-robot");
    expect(projectFolderName("  Café / Gimbal!! ")).toBe("cafe-gimbal");
    expect(projectFolderName("../../etc")).toBe("etc");
    expect(projectFolderName("CON")).toBe("con-project");
    expect(projectFolderName("///")).toBeNull();
  });

  it.live(
    "defaults to ~/.ink-build/projects even when ~/Projects exists, and honors INK_PROJECTS_DIR",
    () =>
      Effect.gen(function* () {
        const home = makeTempDir();
        NodeFS.mkdirSync(NodePath.join(home, "Projects"));
        expect(defaultProjectsParent(home, {})).toBe(NodePath.join(home, ".ink-build", "projects"));
        expect(defaultProjectsParent(home, { INK_PROJECTS_DIR: "~/custom-ink" })).toBe(
          NodePath.join(home, "custom-ink"),
        );

        const answer = yield* createProjectFolder({ name: "FRC 2026 Robot" }, home, { env: {} });
        const path = NodePath.join(home, ".ink-build", "projects", "frc-2026-robot");
        expect(answer).toEqual({ status: 200, body: { path, name: "FRC 2026 Robot" } });
        expect(NodeFS.statSync(path).isDirectory()).toBe(true);
        // The answer comes first; Git setup finishes behind it.
        yield* projectGitSettled(path);
        expect(NodeFS.existsSync(NodePath.join(home, "Projects", "frc-2026-robot"))).toBe(false);
        expect(NodeFS.existsSync(NodePath.join(path, ".git"))).toBe(true);
        expect(NodeFS.readFileSync(NodePath.join(path, ".gitignore"), "utf8")).toContain(
          "renders/",
        );
        expect(gitOutput(path, ["log", "-1", "--pretty=%s"])).toBe("Initial Ink project");
        expect(gitOutput(path, ["status", "--porcelain"])).toBe("");
      }).pipe(Effect.provide(inkTestProcessRunnerLayer)),
  );

  it.live(
    "expands ~ in an explicit parent and degrades gracefully if git is unavailable or already initialized",
    () =>
      Effect.gen(function* () {
        const home = makeTempDir();
        const customAnswer = yield* createProjectFolder(
          { name: "No Git Bot", parentDir: "~/work" },
          home,
          {
            env: {},
            gitBin: "__definitely_missing_git_binary__",
          },
        );
        const customPath = NodePath.join(home, "work", "no-git-bot");
        expect(customAnswer).toEqual({
          status: 200,
          body: { path: customPath, name: "No Git Bot" },
        });
        yield* projectGitSettled(customPath);
        expect(NodeFS.existsSync(NodePath.join(customPath, ".gitignore"))).toBe(true);
        expect(NodeFS.existsSync(NodePath.join(customPath, ".git"))).toBe(false);

        // Calling initializeProjectGitRepo on an existing repo leaves its history untouched.
        const existing = makeTempDir();
        write(existing, "robot.ink", "(assembly robot)");
        expect(yield* initializeProjectGitRepo(existing)).toBe(true);
        const firstSha = gitOutput(existing, ["rev-parse", "HEAD"]);
        write(existing, "extra.ink", "(body pin)");
        expect(yield* initializeProjectGitRepo(existing)).toBe(true);
        expect(gitOutput(existing, ["rev-parse", "HEAD"])).toBe(firstSha);
      }).pipe(Effect.provide(inkTestProcessRunnerLayer)),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "retries git's compatibility fallbacks only after a clean nonzero exit",
    () =>
      Effect.gen(function* () {
        const bin = makeTempDir();
        /** A fake git that logs each call's arguments, then runs `body`. */
        const fakeGit = (name: string, body: string) => {
          const path = NodePath.join(bin, name);
          writeExecutableScript(path, `#!/bin/sh\necho "$*" >> "${path}.log"\n${body}\n`);
          return {
            path,
            calls: () => NodeFS.readFileSync(`${path}.log`, "utf8").trim().split("\n"),
          };
        };

        // Older Git rejects `-b` with an ordinary exit 1, so plain `init` is tried next.
        const oldGit = fakeGit("old-git", '[ "$2" = "-b" ] && exit 1\nexit 0');
        expect(yield* initializeProjectGitRepo(makeTempDir(), { gitBin: oldGit.path })).toBe(false);
        expect(oldGit.calls()).toEqual(["init -b main", "init"]);

        // A hung git is stopped by the timeout and not run again with other flags.
        const hungGit = fakeGit("hung-git", "exec sleep 30");
        expect(
          yield* initializeProjectGitRepo(makeTempDir(), {
            gitBin: hungGit.path,
            gitTimeoutMs: 200,
          }),
        ).toBe(false);
        expect(hungGit.calls()).toEqual(["init -b main"]);

        // Whatever git started (hooks, filters) ends with it at the deadline.
        const childPid = NodePath.join(bin, "child.pid");
        const parentGit = fakeGit("parent-git", `sleep 30 &\necho $! > "${childPid}"\nwait`);
        expect(
          yield* initializeProjectGitRepo(makeTempDir(), {
            gitBin: parentGit.path,
            gitTimeoutMs: 200,
          }),
        ).toBe(false);
        expect(isRunning(Number(NodeFS.readFileSync(childPid, "utf8")))).toBe(false);

        // A git that ignores SIGTERM is killed outright at the deadline, still without a retry.
        const stubbornGit = fakeGit("stubborn-git", "trap '' TERM\nexec sleep 30");
        expect(
          yield* initializeProjectGitRepo(makeTempDir(), {
            gitBin: stubbornGit.path,
            gitTimeoutMs: 200,
          }),
        ).toBe(false);
        expect(stubbornGit.calls()).toEqual(["init -b main"]);

        // A git ended by a signal did not refuse the flags, so they are not retried either.
        const signalledGit = fakeGit("signalled-git", "kill -TERM $$");
        expect(yield* initializeProjectGitRepo(makeTempDir(), { gitBin: signalledGit.path })).toBe(
          false,
        );
        expect(signalledGit.calls()).toEqual(["init -b main"]);

        // A clean commit failure (no user.name) retries with Ink Build's identity.
        const noIdentityGit = fakeGit(
          "no-identity-git",
          'mkdir -p .git\n[ "$1" = "commit" ] && exit 1\nexit 0',
        );
        expect(yield* initializeProjectGitRepo(makeTempDir(), { gitBin: noIdentityGit.path })).toBe(
          true,
        );
        expect(noIdentityGit.calls()).toEqual([
          "init -b main",
          "add -A",
          "commit --quiet --no-gpg-sign -m Initial Ink project",
          "-c user.name=Ink Build -c user.email=ink-build@local commit --quiet --no-gpg-sign -m Initial Ink project",
        ]);
      }).pipe(Effect.provide(inkTestProcessRunnerLayer)),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "never calls macOS's git stub without the developer tools, which would raise a dialog",
    () =>
      Effect.gen(function* () {
        const bin = makeTempDir();
        const calls = NodePath.join(bin, "calls.log");
        const xcodeSelect = (code: number) => {
          const path = NodePath.join(bin, `xcode-select-${code}`);
          writeExecutableScript(path, `#!/bin/sh\necho "$*" >> "${calls}"\nexit ${code}\n`);
          return path;
        };
        const onMac = Effect.provideService(HostProcess.Platform, "darwin");
        const missing = makeTempDir();
        expect(
          yield* initializeProjectGitRepo(missing, {
            gitBin: "/usr/bin/git",
            xcodeSelectBin: xcodeSelect(2),
          }).pipe(onMac),
        ).toBe(false);
        expect(NodeFS.existsSync(NodePath.join(missing, ".git"))).toBe(false);
        expect(NodeFS.readFileSync(calls, "utf8")).toBe("-p\n");

        // Any other git, or the stub once the tools exist, is real and runs as usual.
        const other = fakeGitThatInits(bin);
        expect(
          yield* initializeProjectGitRepo(makeTempDir(), {
            gitBin: other,
            xcodeSelectBin: xcodeSelect(2),
          }).pipe(onMac),
        ).toBe(true);
        expect(NodeFS.readFileSync(calls, "utf8")).toBe("-p\n");
      }).pipe(Effect.provide(inkTestProcessRunnerLayer)),
  );

  it.live(
    "reuses an empty folder but refuses a non-empty one, a bad name or a relative parent",
    () =>
      Effect.gen(function* () {
        const home = makeTempDir();
        const parent = makeTempDir();
        NodeFS.mkdirSync(NodePath.join(parent, "empty"));
        expect(
          (yield* createProjectFolder({ name: "Empty", parentDir: parent }, home, { env: {} }))
            .status,
        ).toBe(200);
        write(parent, "taken/file.txt");
        // A taken folder names itself exactly, so Home can open it instead.
        expect(
          yield* createProjectFolder({ name: "  Taken ", parentDir: parent }, home, { env: {} }),
        ).toEqual({
          status: 409,
          body: {
            error: "A folder named taken already exists there.",
            existingPath: NodePath.join(parent, "taken"),
            existingName: "taken",
          },
        });
        // A file in the way is no project to open.
        write(parent, "a-file", "not a folder");
        expect(
          yield* createProjectFolder({ name: "A file", parentDir: parent }, home, { env: {} }),
        ).toEqual({
          status: 409,
          body: { error: "A file named a-file already exists there." },
        });
        expect(
          (yield* createProjectFolder({ name: "  ", parentDir: parent }, home, { env: {} })).status,
        ).toBe(400);
        expect(
          (yield* createProjectFolder({ name: "X", parentDir: "relative/dir" }, home, { env: {} }))
            .status,
        ).toBe(400);
        yield* projectGitSettled();
      }).pipe(Effect.provide(inkTestProcessRunnerLayer)),
  );
});
