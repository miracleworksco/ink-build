// oxlint-disable effecttsgo/node-builtin-import -- makes real repositories and folders on disk around each case.
// A failed or cancelled clone's folder, through the real tracker, service and git, in throwaway folders.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ProjectCloneTracker from "./ProjectCloneTracker.ts";

/** What someone else does in the instant before the finished clone is renamed into place. */
let beforePlacing = () => {};
/** The same, at the rename itself. On Windows the empty folder has just gone. */
let atRename = () => {};
/** A folder told to be on another disk than the one it is in. */
let ownDisk = "";
const layerRacingFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.map(FileSystem.FileSystem, (fs) => ({
    ...fs,
    stat: (path: string) =>
      fs
        .stat(path)
        .pipe(Effect.map((info) => (path === ownDisk ? { ...info, dev: -1 as never } : info))),
    // The last look at the clone's own folder before anything is done at the destination.
    chmod: (path: string, mode: number) =>
      fs.chmod(path, mode).pipe(Effect.tap(() => Effect.sync(() => beforePlacing()))),
    rename: (from: string, to: string) =>
      Effect.suspend(() => {
        if (to === destination) atRename();
        return fs.rename(from, to);
      }),
  })),
).pipe(Layer.provide(NodeServices.layer));

const layer = ProjectCloneTracker.layer.pipe(
  Layer.provideMerge(SourceControlRepositoryService.layer),
  Layer.provide(
    Layer.succeed(
      SourceControlProviderRegistry.SourceControlProviderRegistry,
      {} as SourceControlProviderRegistry.SourceControlProviderRegistry["Service"],
    ),
  ),
  // Git runs as on this system, whichever one placing a clone is told it is on.
  Layer.provide(
    Layer.effect(
      GitVcsDriver.GitVcsDriver,
      Effect.gen(function* () {
        const git = yield* GitVcsDriver.GitVcsDriver;
        const here = yield* HostProcess.Platform;
        return {
          ...git,
          execute: (input: GitVcsDriver.ExecuteGitInput) =>
            git.execute(input).pipe(Effect.provideService(HostProcess.Platform, here)),
        };
      }),
    ).pipe(Layer.provide(GitVcsDriver.layer), Layer.provide(VcsProcess.layer)),
  ),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-clone-recovery-" })),
  Layer.provide(layerRacingFileSystem),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const projectId = ProjectId.make("recovery");
let parent = "";
let origin = "";
let destination = "";
let gitConfig = "";
let realGitConfig: string | undefined;
const at = (...parts: ReadonlyArray<string>) => NodePath.join(destination, ...parts);
const git = (cwd: string, args: ReadonlyArray<string>, input?: string) =>
  NodeChildProcess.execFileSync("git", args, { cwd, input, encoding: "utf8" }).trim();

/** Points main at a commit of one file. A name too long for any disk clones and then cannot be checked out. */
const publish = (name: string) => {
  const blob = git(origin, ["hash-object", "-w", "--stdin"], "content\n");
  const tree = git(origin, ["mktree"], `100644 blob ${blob}\t${name}\n`);
  const author = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  const commit = git(origin, [...author, "commit-tree", tree, "-m", "one"]);
  git(origin, ["update-ref", "refs/heads/main", commit]);
};

beforeEach(() => {
  beforePlacing = () => {};
  atRename = () => {};
  ownDisk = "";
  parent = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-clone-recovery-"));
  origin = NodePath.join(parent, "origin");
  destination = NodePath.join(parent, "project");
  NodeFS.mkdirSync(origin);
  git(origin, ["init", "--quiet", "--bare", "--initial-branch=main"]);
  publish("x".repeat(300));
  gitConfig = NodePath.join(parent, "gitconfig");
  NodeFS.writeFileSync(gitConfig, "");
  realGitConfig = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = gitConfig;
});
afterEach(() => {
  if (realGitConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = realGitConfig;
  NodeFS.rmSync(parent, { recursive: true, force: true });
});

/** A clone that downloads whole, then waits in its post-checkout hook until told how to end. */
const pausedClone = Effect.gen(function* () {
  publish("README.md");
  const hooks = NodePath.join(parent, "hooks");
  const fifo = (name: string) => NodePath.join(parent, name);
  NodeFS.mkdirSync(hooks);
  for (const name of ["ready", "go"]) NodeChildProcess.execFileSync("mkfifo", [fifo(name)]);
  NodeFS.writeFileSync(
    NodePath.join(hooks, "post-checkout"),
    `#!/bin/sh\necho x > "${fifo("ready")}"\nread code < "${fifo("go")}"\nexit "$code"\n`,
    { mode: 0o755 },
  );
  NodeFS.writeFileSync(gitConfig, `[core]\n\thooksPath = ${hooks}\n`);
  const tracker = yield* startClone;
  yield* Effect.promise(() => NodeFS.promises.readFile(fifo("ready")));
  return {
    tracker,
    end: (code: 0 | 1) => Effect.promise(() => NodeFS.promises.writeFile(fifo("go"), `${code}\n`)),
  };
});

/** A whole checkout of someone's own, with work in it, where the clone was to go. */
const putOwnCheckout = () => {
  NodeFS.rmSync(destination, { recursive: true, force: true });
  NodeFS.mkdirSync(destination);
  git(destination, ["init", "--quiet"]);
  NodeFS.writeFileSync(at("work.txt"), "unsaved");
};
const work = () =>
  NodeFS.existsSync(at("work.txt")) ? NodeFS.readFileSync(at("work.txt"), "utf8") : "deleted";

const settle = (tracker: ProjectCloneTracker.ProjectCloneTracker["Service"], phase: string) =>
  tracker.stream.pipe(
    Stream.filter((clones) =>
      clones.some((clone) => clone.projectId === projectId && clone.phase === phase),
    ),
    Stream.runHead,
  );

const startInput = () => ({
  projectId,
  title: "project",
  createdAt: "2026-01-01T00:00:00.000Z",
  remoteUrl: origin,
  destinationPath: destination,
});
const startClone = Effect.gen(function* () {
  const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
  yield* tracker.start(startInput(), {
    // As the server does for a new project.
    createProject: () => Effect.sync(() => void NodeFS.mkdirSync(destination, { recursive: true })),
    onCloned: () => Effect.void,
  });
  return tracker;
});
const failedClone = startClone.pipe(Effect.tap((tracker) => settle(tracker, "failed")));

it.live("retry keeps a checkout put where the clone failed, and works once it is moved away", () =>
  Effect.gen(function* () {
    const tracker = yield* failedClone;
    putOwnCheckout();
    const refused = yield* Effect.result(tracker.retry(projectId));
    expect(work()).toBe("unsaved");
    expect(Result.isFailure(refused) && refused.failure.detail).toContain("not from the clone");

    NodeFS.renameSync(destination, NodePath.join(parent, "mine"));
    publish("README.md");
    expect(yield* tracker.retry(projectId)).toBe(true);
    yield* settle(tracker, "done");
    expect(NodeFS.readFileSync(at("README.md"), "utf8")).toBe("content\n");
  }).pipe(Effect.provide(layer)),
);

it.live("removing the project keeps a checkout put where the clone failed", () =>
  Effect.gen(function* () {
    const tracker = yield* failedClone;
    putOwnCheckout();
    yield* tracker.discard(projectId);
    expect(work()).toBe("unsaved");
    expect(yield* tracker.get(projectId)).toBeNull();
  }).pipe(Effect.provide(layer)),
);

it.live("a clone that failed half made is cleared, and its retry succeeds", () =>
  Effect.gen(function* () {
    const tracker = yield* failedClone;
    // Cleared before the failure shows, with none of Git's advice about what was there.
    expect(NodeFS.readdirSync(destination)).toEqual([]);
    const failure = (yield* tracker.get(projectId))?.error;
    expect(failure).toContain("checkout failed");
    expect(failure).not.toContain("git restore");

    // So any file there is someone's, a checkout or not.
    NodeFS.writeFileSync(at("work.txt"), "unsaved");
    expect(Result.isFailure(yield* Effect.result(tracker.retry(projectId)))).toBe(true);
    expect(work()).toBe("unsaved");
    NodeFS.rmSync(at("work.txt"));

    publish("README.md");
    expect(yield* tracker.retry(projectId)).toBe(true);
    yield* settle(tracker, "done");
    expect(NodeFS.readdirSync(destination).sort()).toEqual([".git", "README.md"]);
    expect(git(destination, ["status", "--porcelain"])).toBe("");
  }).pipe(Effect.provide(layer)),
);

it.live.each(["fails", "is cancelled", "is removed"] as const)(
  "work saved in the folder while the clone runs stays when it %s",
  (ending) =>
    Effect.gen(function* () {
      const { tracker, end } = yield* pausedClone;
      NodeFS.writeFileSync(at("work.txt"), "unsaved");
      if (ending === "fails") {
        yield* end(1);
        yield* settle(tracker, "failed");
      } else if (ending === "is cancelled") yield* tracker.cancel(projectId);
      else yield* tracker.discard(projectId);
      expect(NodeFS.readdirSync(destination)).toEqual(["work.txt"]);
      expect(work()).toBe("unsaved");
    }).pipe(Effect.provide(layer)),
);

it.live("a clone that succeeds is not put among files saved meanwhile", () =>
  Effect.gen(function* () {
    const { tracker, end } = yield* pausedClone;
    NodeFS.writeFileSync(at("README.md"), "unsaved");
    yield* end(0);
    yield* settle(tracker, "failed");
    expect((yield* tracker.get(projectId))?.error).toContain("not from the clone");
    expect(NodeFS.readdirSync(destination)).toEqual(["README.md"]);
    expect(NodeFS.readFileSync(at("README.md"), "utf8")).toBe("unsaved");
  }).pipe(Effect.provide(layer)),
);

it.live("a checkout that takes the folder's place while the clone runs stays", () =>
  Effect.gen(function* () {
    const { tracker, end } = yield* pausedClone;
    NodeFS.renameSync(destination, NodePath.join(parent, "moved"));
    putOwnCheckout();
    yield* end(1);
    yield* settle(tracker, "failed");
    yield* tracker.discard(projectId);
    expect(NodeFS.readdirSync(destination).sort()).toEqual([".git", "work.txt"]);
  }).pipe(Effect.provide(layer)),
);

const appearing = {
  "a .git": () => NodeFS.mkdirSync(at(".git")),
  "a file": () => NodeFS.writeFileSync(at("README.md"), "unsaved"),
  "a folder": () => NodeFS.mkdirSync(at("src")),
  "a file in the folder's place": () => {
    NodeFS.rmdirSync(destination);
    NodeFS.writeFileSync(destination, "unsaved");
  },
  "a folder that cannot be listed": () => {
    NodeFS.writeFileSync(at("work.txt"), "unsaved");
    NodeFS.chmodSync(destination, 0o300);
  },
};
it.live.each(
  (["linux", "win32"] as const).flatMap((platform) =>
    (["before placing", "at the rename"] as const).flatMap((when) =>
      Object.entries(appearing).map(([what, appear]) => ({ platform, when, what, appear })),
    ),
  ),
)("$what made $when of a clone stays ($platform)", (scenario) =>
  Effect.gen(function* () {
    publish("README.md");
    const look = () => {
      const stat = NodeFS.lstatSync(destination);
      if (!stat.isDirectory()) return NodeFS.readFileSync(destination, "utf8");
      NodeFS.chmodSync(destination, 0o755);
      return NodeFS.readdirSync(destination).map((name) => [
        name,
        NodeFS.lstatSync(at(name)).isFile() && NodeFS.readFileSync(at(name), "utf8"),
      ]);
    };
    let made: unknown;
    let raced = false;
    const race = () => {
      if (raced) return;
      raced = true;
      NodeFS.mkdirSync(destination, { recursive: true });
      scenario.appear();
      if (scenario.what === "a folder that cannot be listed") made = [["work.txt", "unsaved"]];
      else made = look();
    };
    if (scenario.when === "at the rename") atRename = race;
    else beforePlacing = race;
    const tracker = yield* failedClone;
    expect(made).toBeTruthy();
    expect(look()).toEqual(made);
    expect(NodeFS.readdirSync(parent).filter((name) => name.startsWith("."))).toEqual([]);

    NodeFS.rmSync(destination, { recursive: true });
    expect(yield* tracker.retry(projectId)).toBe(true);
    yield* settle(tracker, "done");
    expect(git(destination, ["status", "--porcelain"])).toBe("");
  }).pipe(Effect.provideService(HostProcess.Platform, scenario.platform), Effect.provide(layer)),
);

it.live(
  "a folder its owner may not write to is refused, and leaves nothing that blocks Retry",
  () =>
    Effect.gen(function* () {
      publish("README.md");
      NodeFS.mkdirSync(destination);
      NodeFS.chmodSync(destination, 0o555);
      beforePlacing = () => {
        beforePlacing = () => {};
        NodeFS.chmodSync(destination, 0o755);
        NodeFS.writeFileSync(at("work.txt"), "unsaved");
      };
      const tracker = yield* failedClone;
      expect(work()).toBe("unsaved");
      NodeFS.rmSync(at("work.txt"));
      expect(yield* tracker.retry(projectId)).toBe(true);
      yield* settle(tracker, "done");
    }).pipe(Effect.provide(layer)),
);

it.live("a link broken while the clone runs is not taken for done", () =>
  Effect.gen(function* () {
    const real = NodePath.join(parent, "elsewhere");
    NodeFS.mkdirSync(real);
    NodeFS.symlinkSync(real, destination);
    const { tracker, end } = yield* pausedClone;
    NodeFS.rmdirSync(real);
    yield* end(0);
    yield* settle(tracker, "failed");
    expect(NodeFS.existsSync(real)).toBe(false);
    expect(NodeFS.lstatSync(destination).isSymbolicLink()).toBe(true);
  }).pipe(Effect.provide(layer)),
);

it.live("a cancelled clone leaves an empty folder, and its retry succeeds", () =>
  Effect.gen(function* () {
    const { tracker } = yield* pausedClone;
    yield* tracker.cancel(projectId);
    expect((yield* tracker.get(projectId))?.phase).toBe("cancelled");
    expect(NodeFS.readdirSync(destination)).toEqual([]);
    NodeFS.writeFileSync(gitConfig, "");
    expect(yield* tracker.retry(projectId)).toBe(true);
    yield* settle(tracker, "done");
    expect(NodeFS.readdirSync(destination).sort()).toEqual([".git", "README.md"]);
  }).pipe(Effect.provide(layer)),
);

it.live("a clone's files, folders and links arrive whole, with the folder's own permissions", () =>
  Effect.gen(function* () {
    const blob = git(origin, ["hash-object", "-w", "--stdin"], "content\n");
    const link = git(origin, ["hash-object", "-w", "--stdin"], "src/a.txt");
    const src = git(origin, ["mktree"], `100755 blob ${blob}\ta.txt\n`);
    const top = [
      `120000 blob ${link}\tlink`,
      `040000 tree ${src}\tsrc`,
      `100755 blob ${blob}\trun`,
    ];
    const tree = git(origin, ["mktree"], `${top.join("\n")}\n`);
    const author = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    const commit = git(origin, [...author, "commit-tree", tree, "-m", "two"]);
    git(origin, ["update-ref", "refs/heads/main", commit]);
    NodeFS.mkdirSync(destination);
    NodeFS.chmodSync(destination, 0o2770);

    const tracker = yield* startClone;
    yield* settle(tracker, "done");
    expect(NodeFS.readdirSync(destination).sort()).toEqual([".git", "link", "run", "src"]);
    expect(NodeFS.statSync(destination).mode & 0o7777).toBe(0o2770);
    expect(NodeFS.readdirSync(parent).filter((name) => name.startsWith("."))).toEqual([]);
    expect(NodeFS.readlinkSync(at("link"))).toBe("src/a.txt");
    expect(git(destination, ["status", "--porcelain"])).toBe("");
    expect(git(destination, ["remote", "get-url", "origin"])).toBe(origin);
  }).pipe(Effect.provide(layer)),
);

/** Each makes it impossible to clone beside the destination, and possible again. */
const unstageable = {
  "in a folder that may not be written": {
    why: "parent folder can't be written to",
    block: () => NodeFS.chmodSync(NodePath.dirname(destination), 0o555),
    free: () => NodeFS.chmodSync(NodePath.dirname(destination), 0o755),
  },
  "that is a disk of its own": {
    why: "disk of its own",
    block: () => void (ownDisk = destination),
    free: () => void (ownDisk = ""),
  },
};
const inLockableFolder = Effect.acquireRelease(
  Effect.sync(() => {
    publish("README.md");
    destination = NodePath.join(parent, "holder", "project");
    NodeFS.mkdirSync(destination, { recursive: true });
  }),
  () => Effect.sync(() => NodeFS.chmodSync(NodePath.dirname(destination), 0o755)),
);

it.live.each(Object.entries(unstageable).map(([where, how]) => ({ where, ...how })))(
  "a folder $where is refused before there is a project, and one inside it is not",
  ({ why, block }) =>
    Effect.gen(function* () {
      yield* inLockableFolder;
      block();
      let projects = 0;
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      const start = (destinationPath: string) =>
        tracker.start(
          { ...startInput(), destinationPath },
          {
            createProject: () => Effect.sync(() => void projects++),
            onCloned: () => Effect.void,
          },
        );
      const refused = yield* Effect.flip(start(destination));
      expect(refused).toMatchObject({ detail: expect.stringContaining(why) });
      expect(refused).toMatchObject({ detail: expect.stringContaining("Choose another location") });
      expect(projects).toBe(0);
      expect(NodeFS.readdirSync(destination)).toEqual([]);
      expect(yield* tracker.get(projectId)).toBeNull();

      yield* start(at("inside"));
      yield* settle(tracker, "done");
      expect(NodeFS.readdirSync(destination)).toEqual(["inside"]);
      expect(git(at("inside"), ["status", "--porcelain"])).toBe("");
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live.each(
  Object.entries(unstageable).flatMap(([where, how]) =>
    (["retried", "cancelled", "removed"] as const).map((next) => ({ where, ...how, next })),
  ),
)("a folder $where only once the project exists is never cloned into, then $next", (scenario) =>
  Effect.gen(function* () {
    yield* inLockableFolder;
    const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
    yield* tracker.start(startInput(), {
      createProject: () =>
        Effect.sync(() => {
          scenario.block();
        }),
      onCloned: () => Effect.void,
    });
    yield* settle(tracker, "failed");
    expect((yield* tracker.get(projectId))?.error).toContain(scenario.why);
    // Git was never let into the folder, so nothing it cleans up can be the user's.
    expect(NodeFS.readdirSync(destination)).toEqual([]);
    NodeFS.writeFileSync(at("work.txt"), "unsaved");

    if (scenario.next === "cancelled") yield* tracker.cancel(projectId);
    if (scenario.next === "removed") yield* tracker.discard(projectId);
    if (scenario.next === "retried") {
      expect(Result.isFailure(yield* Effect.result(tracker.retry(projectId)))).toBe(true);
    }
    expect(work()).toBe("unsaved");
    expect(NodeFS.readdirSync(destination)).toEqual(["work.txt"]);
    if (scenario.next !== "retried") return;

    NodeFS.rmSync(at("work.txt"));
    yield* tracker.retry(projectId);
    yield* settle(tracker, "failed");
    expect(NodeFS.readdirSync(destination)).toEqual([]);
    scenario.free();
    expect(yield* tracker.retry(projectId)).toBe(true);
    yield* settle(tracker, "done");
    expect(git(destination, ["status", "--porcelain"])).toBe("");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("a relative URL is read from beside the project, and a link to a folder is followed", () =>
  Effect.gen(function* () {
    publish("README.md");
    const real = NodePath.join(parent, "elsewhere");
    NodeFS.mkdirSync(real);
    NodeFS.symlinkSync(real, destination);
    origin = "./origin";
    const tracker = yield* startClone;
    yield* settle(tracker, "done");
    expect(NodeFS.lstatSync(destination).isSymbolicLink()).toBe(true);
    expect(NodeFS.readdirSync(real).sort()).toEqual([".git", "README.md"]);
  }).pipe(Effect.provide(layer)),
);

/** What an agent's tool and the older clone request call: a clone that no project tracks. */
const cloneAlone = (options?: SourceControlRepositoryService.SourceControlCloneOptions) =>
  Effect.flatMap(SourceControlRepositoryService.SourceControlRepositoryService, (repositories) =>
    repositories.cloneRepository({ remoteUrl: origin, destinationPath: destination }, options),
  );

/** A repository whose download starts, then waits until told how to end. */
const pausedDownload = Effect.sync(() => {
  publish("README.md");
  const fifo = (name: string) => NodePath.join(parent, name);
  for (const name of ["ready", "go"]) NodeChildProcess.execFileSync("mkfifo", [fifo(name)]);
  const hook = NodePath.join(parent, "pack-hook");
  NodeFS.writeFileSync(
    hook,
    `#!/bin/sh\necho x > "${fifo("ready")}"\nread code < "${fifo("go")}"\n[ "$code" = 0 ] || exit 1\nexec "$@"\n`,
    { mode: 0o755 },
  );
  NodeFS.writeFileSync(gitConfig, `[uploadpack]\n\tpackObjectsHook = ${hook}\n`);
  origin = `file://${origin}`;
  NodeFS.mkdirSync(destination);
  return {
    started: Effect.promise(() => NodeFS.promises.readFile(fifo("ready"))),
    end: (code: 0 | 1) => Effect.promise(() => NodeFS.promises.writeFile(fifo("go"), `${code}\n`)),
  };
});

it.live.each(["fails", "is cancelled", "times out", "succeeds"] as const)(
  "work saved in the folder during the download of an untracked clone stays when it %s",
  (ending) =>
    Effect.gen(function* () {
      const { started, end } = yield* pausedDownload;
      const clone = yield* cloneAlone(
        ending === "times out" ? { timeoutMs: 1_000 } : { timeoutMs: null },
      ).pipe(Effect.result, Effect.forkChild({ startImmediately: true }));
      yield* started;
      NodeFS.writeFileSync(at("work.txt"), "unsaved");
      if (ending === "is cancelled") yield* Fiber.interrupt(clone);
      else {
        if (ending !== "times out") yield* end(ending === "succeeds" ? 0 : 1);
        expect(Result.isFailure(yield* Fiber.join(clone))).toBe(true);
      }
      expect(work()).toBe("unsaved");
      expect(NodeFS.readdirSync(destination)).toEqual(["work.txt"]);
      expect(NodeFS.readdirSync(parent).filter((name) => name.startsWith("."))).toEqual([]);
    }).pipe(Effect.provide(layer)),
);

it.live("an untracked clone makes a folder that was not there, and leaves none when it fails", () =>
  Effect.gen(function* () {
    const failed = yield* Effect.flip(cloneAlone());
    expect(failed.detail).toContain("checkout failed");
    expect(failed.detail).not.toContain("git restore");
    expect(NodeFS.readdirSync(parent).sort()).toEqual(["gitconfig", "origin"]);

    publish("README.md");
    const made = yield* cloneAlone();
    expect(made).toMatchObject({ cwd: destination, remoteUrl: origin });
    expect(NodeFS.readdirSync(destination).sort()).toEqual([".git", "README.md"]);
    expect(git(destination, ["status", "--porcelain"])).toBe("");
    expect(NodeFS.readdirSync(parent).sort()).toEqual(["gitconfig", "origin", "project"]);
  }).pipe(Effect.provide(layer)),
);

it.live("an untracked clone keeps to an empty folder, which may be a link", () =>
  Effect.gen(function* () {
    publish("README.md");
    const real = NodePath.join(parent, "elsewhere");
    NodeFS.mkdirSync(real);
    NodeFS.symlinkSync(real, destination);
    yield* cloneAlone();
    expect(NodeFS.lstatSync(destination).isSymbolicLink()).toBe(true);
    expect(NodeFS.readdirSync(real).sort()).toEqual([".git", "README.md"]);

    const again = yield* Effect.flip(cloneAlone());
    expect(again.detail).toContain("not empty");
    expect(NodeFS.readdirSync(real).sort()).toEqual([".git", "README.md"]);
  }).pipe(Effect.provide(layer)),
);

it.live.each(Object.entries(unstageable).map(([where, how]) => ({ where, ...how })))(
  "an untracked clone into a folder $where is refused, and into one inside it is not",
  ({ why, block }) =>
    Effect.gen(function* () {
      yield* inLockableFolder;
      block();
      const refused = yield* Effect.flip(cloneAlone());
      expect(refused.detail).toContain(why);
      expect(refused.detail).toContain("Choose another location");
      expect(NodeFS.readdirSync(destination)).toEqual([]);
      const holder = destination;
      destination = at("inside");
      yield* cloneAlone();
      destination = holder;
      expect(git(at("inside"), ["status", "--porcelain"])).toBe("");
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live.each(
  [
    { depth: "deeper", link: "way", real: "a/b/c/real" },
    { depth: "higher up", link: "a/b/c/way", real: "real" },
  ].flatMap((way) =>
    (["an untracked clone", "a project's clone"] as const).flatMap((what) =>
      (["succeeds", "fails", "is cancelled"] as const).map((ending) => ({ ...way, what, ending })),
    ),
  ),
)(
  "$what that $ending through a parent linking to a folder $depth is where it was asked for, or nowhere",
  ({ link, real, what, ending }) =>
    Effect.gen(function* () {
      for (const folder of [NodePath.dirname(link), real]) {
        NodeFS.mkdirSync(NodePath.join(parent, folder), { recursive: true });
      }
      NodeFS.symlinkSync(NodePath.join(parent, real), NodePath.join(parent, link));
      destination = NodePath.join(parent, link, "project");
      // Every repository and staging folder there is, wherever it is. Links are not followed.
      const find = ["-name", ".git", "-o", "-name", ".t3-clone-*"];
      const checkouts = () =>
        NodeChildProcess.execFileSync("find", [parent, ...find], { encoding: "utf8" })
          .split("\n")
          .filter(Boolean)
          .map((path) => NodePath.relative(parent, path));
      const tracked = what === "a project's clone";

      if (ending === "is cancelled") {
        const { started } = yield* pausedDownload;
        if (tracked) {
          const tracker = yield* startClone;
          yield* started;
          yield* tracker.cancel(projectId);
        } else {
          const clone = yield* cloneAlone().pipe(Effect.forkChild({ startImmediately: true }));
          yield* started;
          yield* Fiber.interrupt(clone);
        }
      } else {
        if (ending === "succeeds") publish("README.md");
        if (tracked) {
          yield* settle(yield* startClone, ending === "succeeds" ? "done" : "failed");
        } else {
          const result = yield* Effect.result(cloneAlone());
          expect(Result.isSuccess(result)).toBe(ending === "succeeds");
        }
      }

      if (ending !== "succeeds") return expect(checkouts()).toEqual([]);
      expect(checkouts()).toEqual([NodePath.join(real, "project", ".git")]);
      expect(NodeFS.readdirSync(destination).sort()).toEqual([".git", "README.md"]);
      expect(git(destination, ["status", "--porcelain"])).toBe("");
    }).pipe(Effect.provide(layer)),
);

it.live("removing a project whose clone failed leaves another clone into its folder running", () =>
  Effect.gen(function* () {
    const tracker = yield* failedClone;
    NodeFS.rmdirSync(destination);
    const { started, end } = yield* pausedDownload;
    const clone = yield* cloneAlone().pipe(Effect.forkChild({ startImmediately: true }));
    yield* started;
    yield* tracker.discard(projectId);
    yield* end(0);
    yield* Fiber.join(clone);
    expect(git(destination, ["status", "--porcelain"])).toBe("");
  }).pipe(Effect.provide(layer)),
);

it.live("a link that leads nowhere is refused before anything is downloaded", () =>
  Effect.gen(function* () {
    NodeFS.symlinkSync(NodePath.join(parent, "missing"), destination);
    // Asked for, this repository would be another error.
    origin = NodePath.join(parent, "no-such-repository");
    const refused = yield* Effect.flip(cloneAlone());
    expect(refused.detail).toContain("a link that leads nowhere");
    expect(NodeFS.lstatSync(destination).isSymbolicLink()).toBe(true);
  }).pipe(Effect.provide(layer)),
);
