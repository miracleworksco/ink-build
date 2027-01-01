// oxlint-disable effecttsgo/node-builtin-import -- Exercise the actual folders and restart with only the on-disk journal.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import type { RunCli } from "./inkUtil.ts";
import { checkProjectImports, ProjectSync } from "./projectSync.ts";
import { syncCloud, SyncError, type Project, type SyncCloud } from "./syncCloud.ts";
import type { Files } from "./syncFiles.ts";
import { digest, folderIdentity, SyncState } from "./syncState.ts";
import { createTempDirTracker } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-project-sync-");
afterEach(cleanup);
const who = { installationId: "d03f902b-8025-4c66-8497-91c5699ddd39", accountId: "1" };
const projectId = "27";
const first = { "gear.ink": "gear", "arm.ink": "arm" };

it("keeps managed folders tied to the persistent volume and inode across device renumbering", () => {
  const projects = makeTempDir();
  const root = NodePath.join(projects, "part");
  NodeFS.mkdirSync(root);
  const outside = makeTempDir();
  const original = folderIdentity(outside);
  const { ino } = NodeFS.lstatSync(root, { bigint: true });
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  vi.stubEnv("INK_PROJECTS_DIR", projects);
  vi.stubEnv("INK_WORKSPACE_VOLUME_ID", "disk-one");
  const linked = folderIdentity(root);
  expect(linked).toBe(`volume:disk-one/${ino}`);
  expect(folderIdentity(outside)).toBe(original);
  vi.stubEnv("INK_WORKSPACE_VOLUME_ID", "disk-two");
  expect(folderIdentity(root)).not.toBe(linked);
  vi.stubEnv("INK_WORKSPACE_VOLUME_ID", "disk-one");
  NodeFS.renameSync(root, root + "-original");
  NodeFS.mkdirSync(root);
  expect(folderIdentity(root)).not.toBe(linked);
});

async function fixture(outputModels = true) {
  const home = makeTempDir();
  const state = makeTempDir();
  const versions: Files[] = [{}, first];
  const receipts = new Map<unknown, number>();
  const writes: Record<string, unknown>[] = [];
  const faults = { lose: false, offline: false };
  let now = 0;
  const project = (): Project => ({
    name: "gear",
    id: projectId,
    linked: true,
    release: 0,
    save: versions.length - 1,
    updated: "2026-12-29",
    version: String(versions.length - 1),
  });
  const limits = { bytes: 8 << 20, files: 1000 };
  const policy = outputModels ? { outputModels: true } : {};
  const cloud: SyncCloud = {
    baseUrl: "https://design.example/api/v1",
    managed: false,
    list: async () => ({
      ...who,
      managed: false,
      projects: [project()],
      limits,
      ...policy,
    }),
    head: async () => {
      if (faults.offline) throw new SyncError("Offline", 502, "unreachable");
      return { project: project(), limits, ...policy };
    },
    snapshot: async (_, save) => ({
      project: project(),
      save,
      version: String(save),
      files: versions[save]!,
      excluded: ["AGENTS.md"],
      ...policy,
    }),
    history: async () => ({ rows: [], total: versions.length - 1 }),
    write: async (_, body) => {
      writes.push(body);
      expect(body).toMatchObject(who);
      let save = receipts.get(body.opId);
      if (!save) {
        if (!body.link) {
          const next = { ...versions.at(-1), ...(body.files as Files) };
          for (const file of (body.delete as string[]) ?? []) delete next[file];
          versions.push(body.restore ? versions[Number(body.restore)]! : next);
        }
        save = versions.length - 1;
        receipts.set(body.opId, save);
      }
      if (faults.lose) throw new SyncError("Lost reply", 502, "unreachable");
      return { projectId, save, version: String(save) };
    },
  };
  const inspect = vi.fn<RunCli>(async () => ({
    code: 0,
    stdout: '{"problem":null}',
    stderr: "",
    timedOut: false,
  }));
  const restart = () =>
    new ProjectSync(
      state,
      home,
      checkProjectImports(() => "ink", inspect),
      () => now,
    );
  const sync = restart();
  const open = { ...who, projectId, expectedSave: 1 };
  const preview = await sync.open(cloud, open);
  if (!("review" in preview)) throw new Error("Expected a review");
  expect(preview.excluded).toEqual(["AGENTS.md"]);
  const opened = await sync.open(cloud, { ...open, confirm: preview.review });
  if (!("path" in opened)) throw new Error("Expected a working copy");
  const root = opened.path;
  const file = (path: string) => NodePath.join(root, path);
  const write = (name: string, text: string) => NodeFS.writeFileSync(file(name), text);
  const read = (name: string) => NodeFS.readFileSync(file(name), "utf8");
  return {
    root,
    state,
    file,
    write,
    read,
    cloud,
    sync,
    restart,
    writes,
    limits,
    inspect,
    versions,
    faults,
    tick: () => {
      now += 5000;
    },
  };
}

it("checks merged saves before journaling, leaving history and lost receipts available", async () => {
  const { root, sync, cloud, versions, write, writes, limits, faults, restart } = await fixture();
  versions.push({ ...first, "cloud.txt": "remote" });
  write("arm.ink", '⚙️\n"\\');
  const save = { action: "save" };
  limits.files = 3; // The fourth path is kept only in Ink Cloud.
  expect(await sync.run(root, cloud, save)).toMatchObject({ state: "paused" });
  limits.files++;
  limits.bytes = 20;
  expect(await sync.run(root, cloud, save)).toMatchObject({ state: "paused" });
  expect(writes).toHaveLength(1);
  expect(await sync.run(root, cloud, { action: "history" })).toMatchObject({ total: 2 });
  limits.bytes = 1024;
  faults.lose = true;
  expect(await sync.run(root, cloud, save)).toMatchObject({ state: "offline" });
  faults.lose = false;
  limits.bytes = 20;
  expect(await restart().run(root, cloud, save)).toMatchObject({ state: "saved" });
  expect(writes[2]).toEqual(writes[1]);
});

it("reviews newly visible models on upgrade and pulls cloud-only models at the same save", async () => {
  const { root, state, file, write, read, cloud, restart, versions, writes } = await fixture();
  const records = new SyncState(state);
  const link = records.get(root)!;
  const { outputModels: _policy, ...legacy } = link;
  const remote = "sweeps/yaw.ink";
  const local = "prints/coupon.ink";
  const { cloudOutputModels: _filter, ...base } = link.base!;
  records.put({ ...legacy, base: { ...base, excluded: [remote] } });
  versions[1] = { ...first, [remote]: "cloud" };
  NodeFS.mkdirSync(file("prints"));
  write(local, "local");
  const sync = restart();
  const review = await sync.run(root, cloud, { action: "auto" });
  expect(review).toMatchObject({ state: "review", localChanges: [local], cloudChanges: [remote] });
  expect(writes).toHaveLength(1);
  expect(read(local)).toBe("local");
  write(".gitignore", "prints/\n");
  expect(await sync.run(root, cloud, { action: "history" })).toMatchObject({ state: "pending" });
  expect(await sync.run(root, cloud, { action: "auto" })).toMatchObject({ state: "saved" });
  expect(read(remote)).toBe("cloud");
  expect(read(local)).toBe("local");
  expect(writes).toHaveLength(1);
});

it("refreshes a filtered save once when the server upgrades after the client", async () => {
  const { root, state, cloud, restart, read, writes } = await fixture(false);
  const records = new SyncState(state);
  const { outputModels: _policy, ...legacy } = records.get(root)!;
  const model = "prints/coupon.ink";
  const hidden = "prints/binary.ink";
  const excluded = [model, hidden];
  records.put({ ...legacy, base: { ...legacy.base!, excluded } });
  const head = await cloud.head(projectId, who);
  const snapshot = await cloud.snapshot(projectId, 1, who);
  const download = vi.fn(async () => ({ ...snapshot, excluded }));
  cloud.snapshot = download;
  const poll = () => restart().run(root, cloud, { action: "auto" });
  await poll();
  download.mockClear();
  await poll();
  expect(download).not.toHaveBeenCalled();
  cloud.head = async () => ({ ...head, outputModels: true });
  cloud.snapshot = vi.fn(async () => ({
    ...snapshot,
    outputModels: true,
    files: { ...first, [model]: "cloud" },
    excluded: [hidden],
  }));
  expect(await poll()).toMatchObject({ state: "saved" });
  expect(read(model)).toBe("cloud");
  await poll();
  expect(cloud.snapshot).toHaveBeenCalledTimes(1);
  expect(writes).toHaveLength(1);
  cloud.head = async () => head;
  cloud.snapshot = download;
  expect(await poll()).toMatchObject({ state: "paused" });
  expect(read(model)).toBe("cloud");
  expect(writes).toHaveLength(1);
});

it("keeps local output models off an older server until the user reviews them after upgrade", async () => {
  const { root, cloud, file, write, read, restart, writes } = await fixture(false);
  const model = "prints/coupon.ink";
  NodeFS.mkdirSync(file("prints"));
  write(model, "local");
  write("gear.ink", "edit");
  const save = () => restart().run(root, cloud, { action: "save" });
  expect(await save()).toMatchObject({ state: "saved", excluded: ["prints"] });
  expect(writes.at(-1)?.files).toEqual({ "gear.ink": "edit" });
  const { head, snapshot } = cloud;
  cloud.head = async (...args) => ({ ...(await head(...args)), outputModels: true });
  cloud.snapshot = async (...args) => ({ ...(await snapshot(...args)), outputModels: true });
  const review = await save();
  expect(review).toMatchObject({ state: "review", localChanges: [model] });
  expect(read(model)).toBe("local");
  expect(writes).toHaveLength(2);
  if (!("review" in review)) throw new Error("Expected a review");
  expect(
    await restart().run(root, cloud, {
      action: "resolve",
      choice: "reapply",
      review: review.review,
    }),
  ).toMatchObject({ state: "saved" });
  expect(writes.at(-1)?.files).toEqual({ [model]: "local" });
});

it("only finds the linked working copy for the assigned project after restart", async () => {
  const { root, restart } = await fixture();
  const sync = restart();
  expect(sync.linkedRoot({ ...who, projectId })).toBe(root);
  expect(sync.linkedRoot({ ...who, projectId: "28" })).toBeUndefined();
  expect(sync.linkedRoot({ ...who, projectId, accountId: "2" })).toBeUndefined();
});

it("replays a lost save exactly after restart, then uploads newer edits and materializes changes made by others", async () => {
  const { root, write, read, cloud, sync, restart, writes, versions, faults } = await fixture();
  write("arm.ink", "first edit");
  versions.push({ ...first, "gear.ink": "other device" });
  faults.lose = true;
  const save = { action: "save" };
  expect(await sync.run(root, cloud, save)).toMatchObject({ state: "offline" });
  expect(versions).toHaveLength(4);
  write("arm.ink", "second edit");
  faults.lose = false;
  expect(await restart().run(root, cloud, save)).toMatchObject({ state: "saved", save: 4 });
  expect(writes[1]).toEqual(writes[2]);
  expect(writes[3]).toMatchObject({ expectedSave: 3, files: { "arm.ink": "second edit" } });
  expect(read("gear.ink")).toBe("other device");
  expect(versions.at(-1)).toEqual({ "arm.ink": "second edit", "gear.ink": "other device" });
});

it("holds a quiet window across tabs, never echoes a pull and pauses on excluded or replaced files", async () => {
  const { root, file, write, read, cloud, sync, tick, writes, versions, faults, restart } =
    await fixture();
  const auto = () => sync.run(root, cloud, { action: "auto" });
  write("arm.ink", "working");
  expect(await auto()).toMatchObject({ state: "pending" });
  tick();
  write("arm.ink", "finished");
  expect(await auto()).toMatchObject({ state: "pending" });
  expect(writes).toHaveLength(1);
  tick();
  await Promise.all([auto(), auto()]);
  expect(writes).toHaveLength(2);
  versions.push({ ...first, "gear.ink": "remote" });
  expect(await auto()).toMatchObject({ state: "saved", save: 3 });
  expect(read("gear.ink")).toBe("remote");
  expect(writes).toHaveLength(2);
  write("gear.ink", "binary\0");
  expect(await auto()).toMatchObject({ state: "paused" });
  expect(versions.at(-1)?.["gear.ink"]).toBe("remote");
  write("gear.ink", "offline edit");
  faults.offline = true;
  expect(await auto()).toMatchObject({ state: "offline" });
  faults.offline = false;
  expect(await restart().run(root, cloud, { action: "save" })).toMatchObject({ state: "saved" });
  expect(versions.at(-1)?.["gear.ink"]).toBe("offline edit");
  NodeFS.renameSync(root, root + "-moved");
  NodeFS.mkdirSync(root);
  NodeFS.writeFileSync(file("gear.ink"), "replacement");
  expect(await auto()).toMatchObject({ state: "paused" });
  expect(versions.at(-1)?.["gear.ink"]).toBe("offline edit");
});

it.each(["copy", "reapply"])(
  "binds %s to both reviewed copies, preserves new cloud files and refuses a dirty restore",
  async (choice) => {
    const { root, write, read, cloud, sync, versions } = await fixture();
    const run = (action: string, details = {}) =>
      sync.run(root, cloud, { action, ...details }) as Promise<Record<string, unknown>>;
    write("arm.ink", "local");
    await expect(run("restore", { ...who, projectId, expectedSave: 1, save: 1 })).rejects.toThrow(
      /local edits/,
    );
    versions.push({ ...first, "arm.ink": "remote", "new.ink": "new" });
    const review = await run("auto");
    expect(review).toMatchObject({
      state: "review",
      localChanges: ["arm.ink"],
      cloudChanges: ["arm.ink", "new.ink"],
    });
    expect(await run("history")).toMatchObject({ ...review, history: [], total: 2 });
    write("arm.ink", "newer local");
    await expect(run("resolve", { review: review.review, choice })).rejects.toThrow(/again/);
    const resolved = await run("resolve", { review: (await run("auto")).review, choice });
    expect(resolved.state).toBe("saved");
    expect(read("new.ink")).toBe("new");
    if (choice === "copy")
      expect(NodeFS.readFileSync(NodePath.join(String(resolved.copyPath), "arm.ink"), "utf8")).toBe(
        "newer local",
      );
    expect(read("arm.ink")).toBe(choice === "copy" ? "remote" : "newer local");
    expect(
      await run("restore", { ...who, projectId, save: 1, expectedSave: resolved.save }),
    ).toMatchObject({
      state: "saved",
      save: Number(resolved.save) + 1,
    });
    expect(read("arm.ink")).toBe("arm");
  },
);

it("does not even probe the public default when a private service address is lost, but permits a verified move", async () => {
  const { root, write, sync, cloud, versions } = await fixture();
  write("arm.ink", "pending");
  let contacted = false;
  const fallback = syncCloud(
    { headers: { "x-ink-cloud-token": "test-user" } },
    new AbortController().signal,
    {
      env: {},
      fetch: async () => {
        contacted = true;
        throw new Error("unexpected");
      },
    },
  );
  expect(await sync.run(root, fallback, { action: "auto" })).toMatchObject({ state: "paused" });
  expect(contacted).toBe(false);
  const moved = { ...cloud, baseUrl: "https://moved.example/api/v1" };
  expect(await sync.run(root, moved, { action: "save" })).toMatchObject({ state: "saved" });
  expect(versions.at(-1)?.["arm.ink"]).toBe("pending");
});

it("refuses nested links and a restore confirmed against a different project, even at the same save", async () => {
  const { root, sync, cloud, writes } = await fixture();
  const nested = NodePath.join(root, "second");
  NodeFS.mkdirSync(nested);
  for (const other of [nested, NodePath.dirname(root)]) {
    await expect(sync.run(other, cloud, { action: "preview" })).rejects.toThrow(/separate folders/);
  }
  await expect(
    sync.run(root, cloud, { action: "restore", ...who, projectId: "28", save: 1, expectedSave: 1 }),
  ).rejects.toThrow(/again/);
  expect(writes).toHaveLength(1);
});

it("requires review when a newer save wins mid-request, even if an undo restored the same contents", async () => {
  const { root, sync, cloud, writes, write, versions, restart } = await fixture();
  const edit = { action: "save" };
  write("arm.ink", "offline");
  const race = {
    ...cloud,
    write: async () => {
      versions.push({ ...first, "arm.ink": "other" }, first);
      throw new SyncError("Conflict", 409, "conflict");
    },
  };
  const conflict = await sync.run(root, race, edit);
  expect(conflict).toMatchObject({ state: "review", cloudSave: 3, localChanges: ["arm.ink"] });
  const resumed = restart();
  const review = (await resumed.run(root, cloud, { action: "auto" })) as Record<string, unknown>;
  expect(review.state).toBe("review");
  expect(writes).toHaveLength(1);
  expect(
    await resumed.run(root, cloud, { action: "resolve", choice: "reapply", review: review.review }),
  ).toMatchObject({ state: "saved", save: 4 });
  expect(versions.at(-1)?.["arm.ink"]).toBe("offline");
  expect(await resumed.run(root, cloud, edit)).toMatchObject({ state: "saved" });
});

it("never offers an ignored or binary file as a deletion when a download is interrupted", async () => {
  const { root, sync, cloud, write, read, versions, restart, writes } = await fixture();
  versions.push({ ...first, "arm.ink": "cloud" });
  const race: SyncCloud = {
    ...cloud,
    snapshot: async (...args) => {
      const next = await cloud.snapshot(...args);
      write("arm.ink", "\0excluded");
      return next;
    },
  };
  expect(await sync.run(root, race, { action: "auto" })).toMatchObject({ state: "paused" });
  const resumed = restart();
  expect(await resumed.run(root, cloud, { action: "auto" })).toMatchObject({ state: "paused" });
  expect(read("arm.ink")).toBe("\0excluded");
  expect(writes).toHaveLength(1);
  write("arm.ink", "arm");
  expect(await resumed.run(root, cloud, { action: "auto" })).toMatchObject({ state: "saved" });
  expect(read("arm.ink")).toBe("cloud");
});

it("keeps an interrupted journal and the current local files after confirmed disconnect", async () => {
  const { root, state, write, read, sync, cloud, faults } = await fixture();
  write("arm.ink", "unsent");
  faults.lose = true;
  expect(await sync.run(root, cloud, { action: "save" })).toMatchObject({ state: "offline" });
  const disconnect = { action: "disconnect" };
  const confirmation = (await sync.run(root, cloud, disconnect)) as Record<string, unknown>;
  expect(confirmation.linked).toBe(true);
  expect(await sync.run(root, cloud, { ...disconnect, review: confirmation.review })).toMatchObject(
    { state: "local" },
  );
  expect(read("arm.ink")).toBe("unsent");
  expect(
    NodeFS.readdirSync(NodePath.join(state, "project-sync")).some((name) =>
      name.endsWith(".interrupted"),
    ),
  ).toBe(true);
});

it("stops submitting a refused autosave across polls and restarts until a manual save succeeds", async () => {
  const { root, write, cloud, sync, tick, versions, restart } = await fixture();
  let attempts = 0;
  const limited: SyncCloud = {
    ...cloud,
    write: async (id, body) => {
      attempts++;
      if (body.auto) throw new SyncError("Storage limit", 413, "quota");
      return cloud.write(id, body);
    },
  };
  write("arm.ink", "unsent");
  const auto = { action: "auto" };
  await sync.run(root, limited, auto);
  tick();
  expect(await sync.run(root, limited, auto)).toMatchObject({ state: "paused" });
  const resumed = restart();
  for (let i = 0; i < 2; i++) {
    tick();
    expect(await resumed.run(root, limited, auto)).toMatchObject({ state: "paused" });
  }
  expect(attempts).toBe(1);
  expect(await resumed.run(root, limited, { action: "save" })).toMatchObject({ state: "saved" });
  expect(versions.at(-1)?.["arm.ink"]).toBe("unsent");
  write("arm.ink", "further edit");
  expect(await resumed.run(root, cloud, auto)).toMatchObject({ state: "pending" });
});

it.each(["copy", "reapply"])(
  "never offers a half-installed replacement as a deletion on %s",
  async (choice) => {
    const { root, file, write, read, cloud, sync, versions, restart } = await fixture();
    versions.push({ "gear.ink": "new gear", "arm.ink": "new arm" });
    const backup = file(".ink/sync-" + digest(["gear.ink", "gear", "new gear"]));
    const race = {
      ...cloud,
      snapshot: async (...args: Parameters<SyncCloud["snapshot"]>) => {
        const next = await cloud.snapshot(...args);
        NodeFS.renameSync(file("gear.ink"), backup);
        write("arm.ink", "local arm");
        return next;
      },
    };
    expect(await sync.run(root, race, { action: "auto" })).toMatchObject({ state: "review" });
    const resumed = restart();
    const review = (await resumed.run(root, cloud, { action: "auto" })) as Record<string, unknown>;
    expect(review.localChanges).toEqual(["arm.ink"]);
    const result = (await resumed.run(root, cloud, {
      action: "resolve",
      choice,
      review: review.review,
    })) as Record<string, unknown>;
    expect(result.state).toBe("saved");
    expect(read("gear.ink")).toBe("new gear");
    expect(versions.at(-1)?.["gear.ink"]).toBe("new gear");
    expect(read("arm.ink")).toBe(choice === "copy" ? "new arm" : "local arm");
    if (choice === "copy") {
      const copy = String(result.copyPath);
      expect(NodeFS.readFileSync(NodePath.join(copy, "gear.ink"), "utf8")).toBe("gear");
      expect(NodeFS.readFileSync(NodePath.join(copy, "arm.ink"), "utf8")).toBe("local arm");
    }
    expect(NodeFS.existsSync(backup)).toBe(false);
  },
);

it("can explicitly open a fresh copy after a move without abandoning the old journal silently", async () => {
  const { root, state, write, cloud, sync, faults, restart } = await fixture();
  write("arm.ink", "pending");
  faults.lose = true;
  await sync.run(root, cloud, { action: "save" });
  faults.lose = false;
  NodeFS.renameSync(root, root + "-moved");
  const resumed = restart();
  const open = { ...who, projectId, expectedSave: 2 };
  const preview = await resumed.open(cloud, open);
  if (!("review" in preview)) throw new Error("Expected a new folder review");
  expect(preview).toMatchObject({ review: expect.any(String), warning: expect.any(String) });
  expect((await resumed.status(root, false)).linked).toBe(true);
  const fresh = await resumed.open(cloud, { ...open, confirm: preview.review });
  if (!("path" in fresh)) throw new Error("Expected fresh folder");
  expect(fresh.path).not.toBe(root);
  expect(NodeFS.readFileSync(NodePath.join(fresh.path, "arm.ink"), "utf8")).toBe("pending");
  expect(NodeFS.existsSync(root)).toBe(false);
  expect(
    NodeFS.readdirSync(NodePath.join(state, "project-sync")).some((s) =>
      s.endsWith(".interrupted"),
    ),
  ).toBe(true);
});

it("a rejected creation leaves the local project's import rules unchanged", async () => {
  const { sync, cloud } = await fixture();
  const root = makeTempDir();
  NodeFS.writeFileSync(NodePath.join(root, "main.ink"), "design");
  const preview = (await sync.run(root, cloud, { action: "preview" })) as Record<string, unknown>;
  const rejected = {
    ...cloud,
    write: async () => {
      throw new SyncError("Reserved name", 400);
    },
  };
  await expect(
    sync.run(root, rejected, { action: "create", ...who, name: "parts", review: preview.review }),
  ).rejects.toThrow(/Reserved/);
  expect(NodeFS.readdirSync(root)).toEqual(["main.ink"]);
  expect((await sync.status(root, false)).linked).toBe(false);
});

const missingMesh = {
  code: 0,
  timedOut: false,
  stderr: "",
  stdout: JSON.stringify({ problem: "model.ink uses an excluded part.stl" }),
};

it.each(["create", "link"])(
  "checks the reviewed snapshot before %s touches either copy",
  async (action) => {
    const { sync, cloud, writes, inspect } = await fixture();
    const root = makeTempDir();
    const files = { "model.ink": '(def mesh (import-stl "part.stl"))' };
    NodeFS.writeFileSync(NodePath.join(root, "model.ink"), files["model.ink"]);
    NodeFS.writeFileSync(NodePath.join(root, "part.stl"), "binary\0");
    const project = action === "link" ? { projectId: "28", expectedSave: 1 } : { name: "new" };
    const list = await cloud.list();
    const other = {
      ...cloud,
      list: async () => ({ ...list, projects: [{ ...list.projects[0]!, id: "28" }] }),
    };
    const preview = await sync.run(root, other, { action: "preview", ...who, ...project });
    if (!("review" in preview)) throw new Error("Expected a review");
    inspect.mockResolvedValueOnce(missingMesh);
    await expect(
      sync.run(root, other, { action, ...who, ...project, review: preview.review }),
    ).rejects.toThrow(/model.ink.*part.stl/);
    expect(inspect).toHaveBeenCalledWith(
      "ink",
      ["--project-imports"],
      expect.objectContaining({ cwd: root, stdin: JSON.stringify(files) }),
    );
    expect(writes).toHaveLength(1);
    expect(NodeFS.readdirSync(root).sort()).toEqual(["model.ink", "part.stl"]);
    expect((await sync.status(root, false)).linked).toBe(false);
  },
);

it.each(["before confirmation", "during inspection"])(
  "rejects a folder replaced %s even with identical files",
  async (when) => {
    const { sync, cloud, writes, inspect, restart } = await fixture();
    const parent = makeTempDir();
    const root = NodePath.join(parent, "project");
    const populate = () => {
      NodeFS.mkdirSync(root);
      NodeFS.writeFileSync(NodePath.join(root, "model.ink"), "gear");
    };
    populate();
    const preview = await sync.run(root, cloud, { action: "preview" });
    if (!("review" in preview)) throw new Error("Expected a review");
    const replace = () => {
      NodeFS.renameSync(root, root + "-original");
      populate();
    };
    if (when === "before confirmation") replace();
    else
      inspect.mockImplementationOnce(async () => {
        replace();
        return { ...missingMesh, stdout: '{"problem":null}' };
      });
    await expect(
      sync.run(root, cloud, { action: "create", ...who, name: "gear", review: preview.review }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await restart().status(root, false)).linked).toBe(false);
    expect(writes).toHaveLength(1);
    expect(NodeFS.readdirSync(root)).toEqual(["model.ink"]);
  },
);

it("pauses a new upload when inspection fails and resumes after repair", async () => {
  const { root, sync, cloud, write, writes, inspect } = await fixture();
  write("model.ink", '(def mesh (import-stl "part.stl"))');
  write("part.stl", "binary\0");
  inspect
    .mockResolvedValueOnce(missingMesh)
    .mockResolvedValueOnce({ ...missingMesh, stdout: "{}" });
  const save = () => sync.run(root, cloud, { action: "save" });
  expect(await save()).toMatchObject({
    state: "paused",
    message: expect.stringContaining("part.stl"),
  });
  expect(await save()).toMatchObject({
    state: "paused",
    message: expect.stringContaining("runtime"),
  });
  expect(writes).toHaveLength(1);
  write("model.ink", "(def unfinished");
  expect(await save()).toMatchObject({ state: "saved" });
});

it("continues saving notes on a link with an old local-only mesh but checks design edits", async () => {
  const { root, sync, cloud, write, writes, inspect, versions } = await fixture();
  const source = '(def mesh (import-stl "part.stl"))';
  versions.push({ ...first, "model.ink": source });
  const save = () => sync.run(root, cloud, { action: "save" });
  expect(await save()).toMatchObject({ state: "saved" });
  write("part.stl", "binary\0");
  inspect.mockResolvedValue(missingMesh);
  write("notes.md", "Keep the original mesh.");
  expect(await save()).toMatchObject({ state: "saved", excluded: ["part.stl"] });
  expect(writes.at(-1)?.files).toEqual({ "notes.md": "Keep the original mesh." });
  write("model.ink", source + "\n(def size 4)");
  expect(await save()).toMatchObject({ state: "paused" });
  expect(writes).toHaveLength(2);
});

it.each(["model", "dependency"])(
  "rechecks a changed %s after a lost link reply before installing the marker",
  async (changed) => {
    const { sync, cloud, faults, restart, inspect } = await fixture();
    const root = makeTempDir();
    const model = NodePath.join(root, "model.ink");
    const source = '(def mesh (import-stl "part.stl"))';
    NodeFS.writeFileSync(model, changed === "model" ? "(def v 1)" : source);
    const preview = await sync.run(root, cloud, { action: "preview" });
    if (!("review" in preview)) throw new Error("Expected a review");
    faults.lose = true;
    await expect(
      sync.run(root, cloud, { action: "create", ...who, name: "gear", review: preview.review }),
    ).rejects.toThrow(/Lost reply/);
    faults.lose = false;
    if (changed === "model") NodeFS.writeFileSync(model, source);
    else NodeFS.writeFileSync(NodePath.join(root, "part.stl"), "binary\0");
    inspect.mockResolvedValueOnce(missingMesh);
    expect(await restart().run(root, cloud, { action: "save" })).toMatchObject({
      state: "paused",
      message: expect.stringContaining("part.stl"),
    });
    expect(NodeFS.readdirSync(root).sort()).toEqual(
      changed === "model" ? ["model.ink"] : ["model.ink", "part.stl"],
    );
  },
);
