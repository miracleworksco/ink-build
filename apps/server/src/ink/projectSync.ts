// oxlint-disable effecttsgo/node-builtin-import -- Operation IDs and canonical folder names at the working-copy boundary.
import * as NodeCrypto from "node:crypto";
import {
  canonicalizePath,
  createConcurrencyLimiter,
  isRecord,
  parseJsonEnvelope,
  runInkCli,
  type RunCli,
} from "./inkUtil.ts";
import { foldPath, ProjectSize, type ProjectLimits } from "./publishedFiles.ts";
import { SyncError, type Identity, type Snapshot, type SyncCloud } from "./syncCloud.ts";
import {
  applyFiles,
  checkMarker,
  folderBranch,
  isOutputModel,
  newFolder,
  protectFolder,
  recoverForReview,
  scanFolder,
  type Files,
} from "./syncFiles.ts";
import {
  digest,
  folderIdentity,
  SyncState,
  type Base,
  type Link,
  type SaveRequest,
} from "./syncState.ts";

type Disk = Awaited<ReturnType<typeof scanFolder>>;
type Action = Record<string, unknown>;
const invalid = (message: string) => new SyncError(message, 400, "invalid");
const changed = () =>
  new SyncError(
    "The files or project changed. Review them again before continuing.",
    409,
    "changed",
  );
const quietMs = 4_000;
const isSyncError = (e: unknown): e is SyncError =>
  e instanceof Error &&
  "status" in e &&
  typeof e.status === "number" &&
  "code" in e &&
  typeof e.code === "string";
const names = (files: Files) => Object.keys(files).sort();
const edits = (from: Files, to: Files) =>
  [...new Set([...Object.keys(from), ...Object.keys(to)])].filter((p) => from[p] !== to[p]).sort();

function patch(paths: string[], files: Files) {
  return {
    files: Object.fromEntries(
      paths.filter((p) => Object.hasOwn(files, p)).map((p) => [p, files[p]!]),
    ),
    delete: paths.filter((p) => !Object.hasOwn(files, p)),
  };
}

// Check a new save before journaling it. Replays must reach the cloud even if its
// limits have since changed. Only the cloud knows the contents of excluded files.
function checkSave(limits: ProjectLimits, target: Base | undefined, paths: string[], disk: Files) {
  const files = { ...target?.files };
  for (const path of paths) {
    if (Object.hasOwn(disk, path)) files[path] = disk[path]!;
    else delete files[path];
  }
  const size = new ProjectSize();
  for (const [path, text] of Object.entries(files)) size.add(path, text);
  for (const path of target?.excluded ?? []) size.add(path, "");
  const problem = size.problem(limits);
  if (problem) throw new SyncError(problem, 413, "too-large");
}

function identity(input: Action | Identity): Identity {
  const { installationId, accountId } = input;
  if (typeof installationId !== "string" || typeof accountId !== "string")
    throw invalid("Choose your Ink Cloud account.");
  return { installationId, accountId };
}

function id(value: unknown): string {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,18}$/.test(value))
    throw invalid("Choose an Ink Cloud project.");
  return value;
}

function number(value: unknown, min = 0) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min)
    throw invalid("Choose a valid save or release.");
  return value;
}

function requireOwner(who: Identity, actual: Identity) {
  if (actual.installationId !== who.installationId || actual.accountId !== who.accountId) {
    throw new SyncError(
      "Switch back to the original Ink Cloud installation and account.",
      403,
      "identity",
    );
  }
}

function base(snapshot: Snapshot): Base {
  const { save, version, files, excluded } = snapshot;
  return { save, version, files, excluded, cloudOutputModels: !!snapshot.outputModels };
}

function fields(link: Link) {
  return {
    linked: true,
    ...identity(link),
    name: link.name,
    ...(link.projectId && { projectId: link.projectId }),
    ...(link.base && { save: link.base.save, cloudOnly: link.base.excluded }),
  };
}

type Folder = Pick<Link, "root" | "folder">;

function matchesFolder(link: Folder) {
  try {
    return folderIdentity(link.root) === link.folder;
  } catch (error) {
    if (isSyncError(error)) return false;
    throw error;
  }
}

function checkFolder(link: Folder) {
  if (!matchesFolder(link)) {
    throw new SyncError(
      "The folder was replaced. Reopen the original or disconnect this folder before linking it.",
      409,
    );
  }
}

// Excluding a file (or its parent) must never be interpreted as a deletion.
function checkExclusions(tracked: Files, excluded: readonly string[]) {
  if (!excluded.length) return;
  const blocked = new Set(excluded.map((p) => foldPath(p.replace(/\/$/, ""))));
  for (const p of Object.keys(tracked)) {
    const parts = foldPath(p).split("/");
    if (parts.some((_, i) => blocked.has(parts.slice(0, i + 1).join("/")))) {
      throw new SyncError(
        `Sync paused because “${p}” can no longer be synced safely. Check the file and its folder.`,
        409,
      );
    }
  }
}

// Ask the kernel about the reviewed bytes, without loading geometry or fetching catalog parts.
export function checkProjectImports(getCli: () => string | null, run: RunCli = runInkCli) {
  return async (root: string, files: Files) => {
    if (!Object.keys(files).some((p) => p.toLowerCase().endsWith(".ink"))) return;
    const cli = getCli();
    const result =
      cli &&
      (await run(cli, ["--project-imports"], {
        cwd: root,
        stdin: JSON.stringify(files),
        timeoutMs: 15_000,
      }));
    const problem =
      result && result.code === 0 ? parseJsonEnvelope(result.stdout)?.problem : undefined;
    if (!result || result.timedOut || (problem !== null && typeof problem !== "string")) {
      throw new SyncError(
        "Ink couldn’t check this project’s imports. Check that Ink Build and its Ink runtime are up to date.",
        409,
        "imports",
      );
    }
    if (problem !== null) throw new SyncError(problem, 409, "imports");
  };
}

function reviewKey(link: Link, disk: Disk, target: Base) {
  return digest([
    link.root,
    identity(link),
    link.projectId,
    link.base?.save,
    target.save,
    target.version,
    target.cloudOutputModels,
    disk,
  ]);
}

function requireReview(body: Action, review: string) {
  if (body.review !== review) throw changed();
}

/**
 * The profile owns the journal. A client or the operator supplies a fresh credential.
 * Every action for a folder (including a second tab's poll) goes through the same queue.
 */
export class ProjectSync {
  private readonly state: SyncState;
  private readonly homeDir: string;
  private readonly now: () => number;
  private readonly checkImports: ReturnType<typeof checkProjectImports>;
  private readonly linking = createConcurrencyLimiter(1);
  private readonly queues = new Map<string, Promise<void>>();
  private readonly dirty = new Map<string, { hash: string; since: number }>();

  constructor(
    stateDir: string,
    homeDir: string,
    checkImports: ReturnType<typeof checkProjectImports>,
    now: () => number = Date.now,
  ) {
    this.state = new SyncState(stateDir);
    this.homeDir = homeDir;
    this.now = now;
    this.checkImports = checkImports;
  }

  private async serial<T>(root: string, work: () => Promise<T>) {
    const previous = this.queues.get(root);
    const result = previous ? previous.then(work) : work();
    const done = result.then(
      () => {},
      () => {},
    );
    this.queues.set(root, done);
    try {
      return await result;
    } finally {
      if (this.queues.get(root) === done) this.queues.delete(root);
    }
  }

  async list(cloud: SyncCloud, expected?: Identity) {
    const { projects, limits, accountId, installationId } = await cloud.list(expected);
    return { projects, limits, accountId, installationId, managed: cloud.managed };
  }

  async status(root: string, managed: boolean) {
    const link = this.state.get(canonicalizePath(root));
    return link
      ? { ...fields(link), managed, state: "pending" }
      : { managed, linked: false, state: "local" };
  }

  linkedRoot(project: Identity & { projectId: string }) {
    return this.state.find(project, project.projectId)?.root;
  }

  async open(cloud: SyncCloud, body: unknown) {
    if (!isRecord(body)) throw invalid("Choose an Ink Cloud project.");
    const who = identity(body);
    const projectId = id(body.projectId);
    const expected = number(body.expectedSave);
    const release = expected ? undefined : number(body.release, 1);
    const { project: current } = await cloud.head(projectId, who);
    return this.linking(async () => {
      const existing = this.state.find(who, projectId);
      if (existing && matchesFolder(existing)) {
        // Reopening a folder must not bypass its active-turn guard. The first sync resumes it.
        return { path: existing.root, name: current.name };
      }
      if (current.save !== expected) throw changed();
      const snapshot = await cloud.snapshot(projectId, expected, who, release);
      if (snapshot.project.save !== expected) throw changed();
      const review = digest([
        who,
        projectId,
        expected,
        release,
        snapshot.version,
        !!snapshot.outputModels,
        snapshot.project.name,
        existing && digest(existing),
      ]);
      const name = snapshot.project.name;
      if (body.confirm === undefined)
        return {
          name,
          files: names(snapshot.files),
          excluded: snapshot.excluded,
          review,
          ...(existing && {
            warning:
              "The previous folder is missing or was replaced. Opening a new copy stops sync for the old folder. Its files stay where they are and Ink Build keeps its sync record for recovery.",
          }),
        };
      if (body.confirm !== review) throw changed();
      const root = canonicalizePath(newFolder(this.homeDir, name, existing?.root));
      this.state.checkNewRoot(root);
      const folder = { root, folder: folderIdentity(root) };
      const disk = await scanFolder(root, !!snapshot.outputModels);
      checkFolder(folder);
      if (names(disk.files).length) throw changed();
      if (existing) {
        if (
          this.queues.has(existing.root) ||
          matchesFolder(existing) ||
          digest(this.state.get(existing.root)) !== digest(existing)
        )
          throw changed();
        this.state.archive(existing);
        this.dirty.delete(existing.root);
      }
      const entry = this.start(folder, cloud, disk, !!snapshot.outputModels, who, name, projectId, {
        ...who,
        expectedSave: expected,
        opId: NodeCrypto.randomUUID(),
        link: true,
        ...(release && { release }),
      });
      await this.finish(entry, cloud);
      return { path: root, name };
    });
  }

  private start(
    folder: Folder,
    cloud: SyncCloud,
    disk: Disk,
    outputModels: boolean,
    who: Identity,
    name: string,
    projectId: string | null,
    body: SaveRequest,
  ) {
    return this.state.put({
      ...folder,
      service: cloud.baseUrl,
      ...who,
      name,
      projectId,
      branch: disk.branch,
      base: null,
      outputModels,
      pending: { kind: "push", body, before: disk.files },
    });
  }

  private async connect(root: string, cloud: SyncCloud, body: Action) {
    this.state.checkNewRoot(root);
    const linking =
      body.action === "link" || (body.action === "preview" && body.projectId !== undefined);
    const { outputModels: supported, ...list } = await cloud.list(
      body.action !== "preview" || linking ? identity(body) : undefined,
    );
    if (body.action !== "preview" || linking) requireOwner(identity(body), list);
    const who = identity(list);
    const projectId = linking ? id(body.projectId) : null;
    const project = list.projects.find((p) => p.id === projectId);
    if (linking && !project?.save)
      throw invalid("Open this project from Ink Cloud to start private work from a release.");
    if (projectId && this.state.find(who, projectId)) {
      throw new SyncError("This project already has a folder here. Open it from Ink Cloud.", 409);
    }
    const remote = project && (await cloud.snapshot(project.id, project.save, who));
    if (remote && remote.project.save !== project!.save) throw changed();
    const folder = { root, folder: folderIdentity(root) };
    const outputModels = !!(remote ? remote.outputModels : supported);
    const disk = await scanFolder(root, outputModels);
    checkExclusions(remote?.files ?? {}, disk.excluded);
    checkExclusions(disk.files, remote?.excluded ?? []);
    const review = digest([
      folder,
      who,
      projectId,
      project?.save,
      remote?.version,
      outputModels,
      disk,
    ]);
    const files = names(disk.files);
    const localChanges = files.filter((p) => disk.files[p] !== remote?.files[p]);
    checkSave(list.limits, remote, localChanges, disk.files);
    if (body.action === "preview") {
      return {
        ...list,
        linked: false,
        state: "local",
        files,
        excluded: disk.excluded,
        review,
        localChanges,
        ...(remote && {
          projectId,
          cloudSave: remote.save,
          cloudOnly: remote.excluded,
          cloudChanges: names(remote.files).filter(
            (path) => remote.files[path] !== disk.files[path],
          ),
        }),
      };
    }
    requireReview(body, review);
    if (project && project.save !== body.expectedSave) throw changed();
    const name = project?.name ?? (typeof body.name === "string" ? body.name.trim() : "");
    if (!name || (!project && !files.length))
      throw invalid("Choose a project name and include at least one design file.");
    if (!project && cloud.managed)
      throw invalid("This workspace can only open its assigned project.");
    checkMarker(root);
    await this.checkImports(root, disk.files);
    checkFolder(folder);
    const entry = this.start(folder, cloud, disk, outputModels, who, name, projectId, {
      ...who,
      opId: NodeCrypto.randomUUID(),
      expectedSave: project?.save ?? 0,
      ...(project
        ? { link: true, ...patch(localChanges, disk.files) }
        : { name, files: disk.files }),
    });
    return this.finish(entry, cloud);
  }

  // Save the request before sending. A lost answer is retried with these bytes, even if the user
  // has since edited the file again. A definitive refusal leaves the folder as the source of edits.
  private async confirm(link: Link, cloud: SyncCloud) {
    const pending = link.pending;
    if (pending?.kind !== "push") return link;
    let receipt;
    try {
      receipt = await cloud.write(link.projectId, pending.body);
    } catch (error) {
      if (isSyncError(error) && [400, 409, 413, 422].includes(error.status)) {
        if (link.base)
          this.state.put({
            ...link,
            pending: null,
            needsReview: link.needsReview || error.status === 409,
            autoPaused: !!link.autoPaused || error.status !== 409,
          });
        else this.state.remove(link.root);
      }
      throw error;
    }
    // The committed save may include other devices' changes. Never call it our base until
    // those changes have landed here, even on a replay after the cloud has advanced again.
    const target = await cloud.snapshot(receipt.projectId, receipt.save, identity(link));
    if (receipt.version !== target.version) throw changed();
    return this.pull(
      { ...link, projectId: receipt.projectId, name: target.project.name },
      pending.before,
      base(target),
    );
  }

  private pull(link: Link, before: Files, target: Base) {
    return this.state.put({ ...link, pending: { kind: "pull", before, target } });
  }

  private async finish(entry: Link, cloud: SyncCloud, body: Action = {}) {
    checkFolder(entry);
    const link = await this.confirm(entry, cloud);
    const pending = link.pending;
    if (pending?.kind !== "pull") throw changed();
    const { before, target } = pending;
    const outputModels = !!target.cloudOutputModels;
    checkFolder(link);
    // An excluded dependency can appear during a lost reply without changing any synced file.
    if (!checkMarker(link.root)) {
      const disk = await scanFolder(link.root, outputModels);
      await this.checkImports(link.root, disk.files);
      checkFolder(link);
    }
    await protectFolder(link.root);
    checkExclusions(before, target.excluded);
    try {
      if (folderBranch(link.root) !== link.branch) throw changed();
      if (edits(before, target.files).length)
        await applyFiles(link.root, before, target.files, outputModels);
    } catch (cause) {
      // If an editor touched a file while the download was in flight, offer the same review
      // as an ordinary conflict. Completed paths of an interrupted pull are not new edits.
      checkFolder(link);
      const disk = await recoverForReview(
        link.root,
        before,
        target.files,
        link.branch,
        outputModels,
      );
      checkExclusions(before, disk.excluded);
      checkExclusions(target.files, disk.excluded);
      checkExclusions(disk.files, target.excluded);
      const local = edits(before, disk.files).filter((p) => disk.files[p] !== target.files[p]);
      if (!local.length && disk.branch === link.branch) throw cause;
      const { project: latest, limits } = await cloud.head(id(link.projectId), identity(link));
      const current =
        latest.save === target.save
          ? target
          : base(await cloud.snapshot(latest.id, latest.save, identity(link)));
      checkExclusions(disk.files, current.excluded);
      checkExclusions(current.files, disk.excluded);
      return this.review(
        link,
        cloud,
        body,
        disk,
        current,
        limits,
        local,
        edits(before, current.files),
        "This folder changed while Ink Build was updating it.",
      );
    }
    checkFolder(link);
    const disk = await scanFolder(link.root, outputModels);
    checkExclusions(target.files, disk.excluded);
    const saved = this.state.put({
      ...link,
      base: target,
      outputModels: outputModels && !!link.outputModels,
      pending: null,
      needsReview: false,
      autoPaused: false,
      service: cloud.baseUrl,
    });
    this.dirty.delete(link.root);
    const localChanges = edits(target.files, disk.files);
    return {
      ...fields(saved),
      managed: cloud.managed,
      state: localChanges.length ? "pending" : "saved",
      localChanges,
      excluded: disk.excluded,
    };
  }

  private async push(
    link: Link,
    cloud: SyncCloud,
    disk: Disk,
    expectedSave: number,
    change: Partial<SaveRequest>,
  ) {
    // A previously linked model can depend on a local binary. Saving notes neither
    // changes that model nor removes any of its inputs.
    if (
      change.delete?.length ||
      Object.keys(change.files ?? {}).some((p) => !/\.(md|txt)$/i.test(p))
    ) {
      await this.checkImports(link.root, disk.files);
    }
    checkFolder(link);
    const body = { ...identity(link), opId: NodeCrypto.randomUUID(), expectedSave, ...change };
    const sending = this.state.put({
      ...link,
      branch: disk.branch,
      pending: { kind: "push", body, before: disk.files },
    });
    return this.finish(sending, cloud);
  }

  // History is a view of the current status. Going back must keep any outstanding review,
  // including one caused by an interrupted download.
  private async withHistory(cloud: SyncCloud, body: Action, status: Record<string, unknown>) {
    if (body.action !== "history") return status;
    const { rows, total } = await cloud.history(
      id(status.projectId),
      number(body.offset ?? 0),
      identity(status),
    );
    if (total !== status.cloudSave) throw changed();
    return { ...status, history: rows, total };
  }

  private async review(
    link: Link,
    cloud: SyncCloud,
    body: Action,
    disk: Disk,
    target: Base,
    limits: ProjectLimits,
    local: string[],
    remote: string[],
    message: string,
  ): Promise<Record<string, unknown>> {
    const review = reviewKey(link, disk, target);
    if (body.action !== "resolve") {
      return this.withHistory(cloud, body, {
        ...fields(link),
        state: "review",
        managed: cloud.managed,
        review,
        message,
        cloudSave: target.save,
        localChanges: local,
        cloudChanges: remote,
        localRemoved: local.filter((p) => !Object.hasOwn(disk.files, p)),
        cloudRemoved: remote.filter((p) => !Object.hasOwn(target.files, p)),
        cloudOnly: target.excluded,
        excluded: disk.excluded,
      });
    }
    requireReview(body, review);
    link = { ...link, outputModels: !!target.cloudOutputModels };
    if (body.choice === "reapply") {
      checkSave(limits, target, local, disk.files);
      return this.push(link, cloud, disk, target.save, patch(local, disk.files));
    }
    if (body.choice !== "copy") throw invalid("Choose how to keep your changes.");
    await this.checkImports(link.root, disk.files);
    const copyPath = newFolder(this.homeDir, link.name + "-local");
    this.state.checkNewRoot(copyPath);
    await protectFolder(copyPath);
    await applyFiles(copyPath, {}, disk.files);
    const result = await this.finish(
      this.pull({ ...link, branch: disk.branch }, disk.files, target),
      cloud,
    );
    return { ...result, copyPath };
  }

  private async reconcile(link: Link, cloud: SyncCloud, body: Action) {
    const projectId = id(link.projectId);
    if (!link.base) throw changed();
    const previous = link.base;
    const { project: head, limits, outputModels } = await cloud.head(projectId, identity(link));
    if (
      !head.linked ||
      head.save < previous.save ||
      (head.save === previous.save && previous.version !== head.version)
    ) {
      throw new SyncError(
        "The cloud history no longer matches this folder. Review the project before reconnecting.",
        409,
      );
    }
    if (link.name !== head.name || link.service !== cloud.baseUrl)
      link = this.state.put({ ...link, name: head.name, service: cloud.baseUrl });
    const expanded = !!outputModels;
    if (!expanded && names(previous.files).some(isOutputModel)) {
      throw new SyncError("Update Ink Cloud to resume syncing models in output folders.", 409);
    }
    checkFolder(link);
    const disk = await scanFolder(link.root, expanded);
    // Keep the pre-download scan for conflict recovery. A service upgrade can
    // change which files are visible at the same save, even between requests.
    const target =
      head.save === previous.save && expanded === !!previous.cloudOutputModels
        ? previous
        : base(await cloud.snapshot(projectId, head.save, identity(link)));
    if (expanded !== !!target.cloudOutputModels) throw changed();
    checkFolder(link);
    checkExclusions(previous.files, disk.excluded);
    checkExclusions(disk.files, target.excluded);
    checkExclusions(target.files, disk.excluded);
    const local = edits(previous.files, disk.files);
    const remote = edits(previous.files, target.files);
    const upgrading = expanded && !link.outputModels;
    if (upgrading) {
      if (local.some((p) => isOutputModel(p) && disk.files[p] !== target.files[p])) {
        return this.review(
          link,
          cloud,
          body,
          disk,
          target,
          limits,
          local,
          remote,
          "Sync now includes Ink models in output folders. Review the files before uploading.",
        );
      }
      link = { ...link, outputModels: true };
    }
    const managed = cloud.managed;
    if (body.action === "restore") {
      if (local.length || disk.branch !== link.branch)
        throw new SyncError("Save your local edits before restoring a cloud save.", 409);
      if (body.expectedSave !== previous.save || previous.save !== head.save) throw changed();
      return this.push(link, cloud, disk, head.save, { restore: number(body.save, 1) });
    }
    const lost = local.filter((p) => !Object.hasOwn(disk.files, p)).length;
    const deleting =
      lost > 0 &&
      (lost >= 10 ||
        (lost * 2 >= names(previous.files).length &&
          names(disk.files).length < names(previous.files).length));
    const remoteKeys = remote.map(foldPath);
    const overlap = local.some((p) => {
      if (disk.files[p] === target.files[p]) return false;
      const key = foldPath(p);
      return remoteKeys.some(
        (other) => key === other || key.startsWith(other + "/") || other.startsWith(key + "/"),
      );
    });
    const repeated =
      head.save !== previous.save && head.version === previous.version && local.length;
    if (disk.branch !== link.branch || deleting || overlap || repeated || link.needsReview) {
      const message =
        disk.branch !== link.branch
          ? "The Git branch changed. Review this folder before syncing."
          : deleting
            ? "Review the files removed from this folder before deleting them in Ink Cloud."
            : overlap
              ? "Some files changed both here and in Ink Cloud."
              : "A newer save arrived. Review your edits before applying them.";
      return this.review(link, cloud, body, disk, target, limits, local, remote, message);
    }
    if (body.action === "resolve") throw changed();
    if (body.action === "history")
      return this.withHistory(cloud, body, {
        ...fields(link),
        managed,
        cloudSave: target.save,
        localChanges: local,
        excluded: disk.excluded,
        state: local.length || remote.length || head.save !== previous.save ? "pending" : "saved",
      });
    if (!local.length || !edits(disk.files, target.files).length) {
      this.dirty.delete(link.root);
      if (target !== previous) return this.finish(this.pull(link, disk.files, target), cloud);
      if (upgrading || link.autoPaused) this.state.put({ ...link, autoPaused: false });
      return { ...fields(link), managed, state: "saved", excluded: disk.excluded };
    }
    const auto = body.action === "auto";
    if (auto) {
      // Don't keep uploading a rejected bundle or filling up the manual-save reserve.
      if (link.autoPaused)
        return {
          ...fields(link),
          managed,
          state: "paused",
          localChanges: local,
          message:
            "Ink Cloud declined the last save. Check the files and storage limit, then choose Save now to resume.",
        };
      const hash = digest(disk.files);
      const seen = this.dirty.get(link.root);
      if (!seen || hash !== seen.hash) this.dirty.set(link.root, { hash, since: this.now() });
      if (this.now() - this.dirty.get(link.root)!.since < quietMs) {
        return { ...fields(link), managed, state: "pending", localChanges: local };
      }
    }
    checkSave(limits, target, local, disk.files);
    return this.push(link, cloud, disk, previous.save, {
      ...patch(local, disk.files),
      ...(auto && { auto: true }),
    });
  }

  async run(folder: string, cloud: SyncCloud, body: unknown) {
    if (!isRecord(body) || typeof body.action !== "string") throw invalid("Choose a sync action.");
    const root = canonicalizePath(folder);
    return this.serial(root, async () => {
      let link = this.state.get(root);
      const managed = cloud.managed;
      if (body.action === "disconnect") {
        if (link?.pending && body.review !== digest(link)) {
          return {
            ...fields(link),
            managed,
            state: "paused",
            review: digest(link),
            message:
              "A save was interrupted. Disconnecting stops retries and keeps a recovery copy on this machine.",
          };
        }
        if (link) this.state.disconnect(link);
        this.dirty.delete(root);
        return { managed, state: "local", linked: false };
      }
      if (["preview", "link", "create"].includes(body.action as string)) {
        if (link) throw new SyncError("This folder is already linked.", 409);
        return this.linking(() => this.connect(root, cloud, body));
      }
      if (!["save", "auto", "restore", "history", "resolve"].includes(body.action as string))
        throw invalid("Choose a sync action.");
      if (!link) return { managed, state: "local", linked: false };
      try {
        if (body.action === "restore") {
          if (
            body.projectId !== link.projectId ||
            body.accountId !== link.accountId ||
            body.installationId !== link.installationId ||
            link.pending
          )
            throw changed();
        }
        checkFolder(link);
        if (link.pending) {
          if (link.pending.kind === "pull") await cloud.head(id(link.projectId), identity(link));
          const result = await this.finish(link, cloud, body);
          if (result.state === "review" || (body.action !== "save" && body.action !== "history"))
            return result;
          link = this.state.get(root)!;
        }
        return await this.reconcile(link, cloud, body);
      } catch (error) {
        if (!isSyncError(error)) throw error;
        const entry = this.state.get(root);
        if (body.action !== "auto" && body.action !== "save") throw error;
        if (!entry) return { linked: false, managed, state: "local", message: error.message };
        if (error.code === "conflict" && entry.needsReview && entry.base) {
          checkFolder(entry);
          return this.reconcile(entry, cloud, { action: "conflict" });
        }
        const offline = error.code === "unreachable" || error.status === 429;
        return {
          ...fields(entry),
          managed,
          state: offline ? "offline" : "paused",
          message: error.message,
        };
      }
    });
  }
}
