// oxlint-disable effecttsgo/node-builtin-import -- Local working-copy journal under the Ink Build profile.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";

import { isPathInsideDir, writeFileAtomic } from "./inkUtil.ts";
import { SyncError, type Identity } from "./syncCloud.ts";

// A working copy has one durable base. While a save is in flight, keep the exact request and the
// files it saw. A pull has a different recovery rule: finish the recorded disk changes before
// considering anything on disk a new edit. Neither record includes a session or cloud credential.
const files = Schema.Record(Schema.String, Schema.String);
const identity = { installationId: Schema.String, accountId: Schema.String };
const base = Schema.Struct({
  save: Schema.Int,
  version: Schema.String,
  files,
  excluded: Schema.Array(Schema.String),
  cloudOutputModels: Schema.optionalKey(Schema.Boolean),
});
const write = Schema.Struct({
  ...identity,
  opId: Schema.String,
  expectedSave: Schema.Int,
  name: Schema.optionalKey(Schema.String),
  link: Schema.optionalKey(Schema.Boolean),
  files: Schema.optionalKey(files),
  delete: Schema.optionalKey(Schema.Array(Schema.String)),
  restore: Schema.optionalKey(Schema.Int),
  release: Schema.optionalKey(Schema.Int),
  auto: Schema.optionalKey(Schema.Boolean),
});
const link = Schema.Struct({
  ...identity,
  root: Schema.String,
  folder: Schema.String,
  service: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  name: Schema.String,
  branch: Schema.NullOr(Schema.String),
  base: Schema.NullOr(base),
  outputModels: Schema.optionalKey(Schema.Boolean),
  needsReview: Schema.optionalKey(Schema.Boolean),
  autoPaused: Schema.optionalKey(Schema.Boolean),
  pending: Schema.NullOr(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("push"), before: files, body: write }),
      Schema.Struct({ kind: Schema.Literal("pull"), before: files, target: base }),
    ]),
  ),
});
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(link));
export type Link = typeof link.Type;
export type Base = typeof base.Type;
export type SaveRequest = typeof write.Type;

export function digest(value: unknown): string {
  return NodeCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function folderIdentity(root: string): string {
  const stat = NodeFS.lstatSync(root, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.isSymbolicLink()) {
    throw new SyncError(
      "This project folder is missing or has moved. Reopen the original folder.",
      409,
    );
  }
  // Linux can renumber a retained disk at every boot. A workspace operator
  // can supply its persistent volume ID, scoped to projects on that volume.
  const volume = process.env.INK_WORKSPACE_VOLUME_ID;
  const projects = process.env.INK_PROJECTS_DIR;
  if (
    volume &&
    projects &&
    isPathInsideDir(projects, root) &&
    NodeFS.statSync(projects, { bigint: true }).dev === stat.dev
  ) {
    return `volume:${volume}/${stat.ino}`;
  }
  return `${stat.dev}/${stat.ino}`;
}

export class SyncState {
  private readonly dir: string;
  constructor(stateDir: string) {
    this.dir = NodePath.join(stateDir, "project-sync");
  }

  private file(root: string) {
    return NodePath.join(this.dir, digest(root) + ".json");
  }

  private read(path: string) {
    try {
      const entry = decode(NodeFS.readFileSync(path, "utf8"));
      if (this.file(entry.root) === path) return entry;
    } catch {
      // An unreadable or interrupted journal is never permission to start over.
    }
    throw new SyncError("Ink Build couldn't read the sync record. Your files are still here.", 409);
  }

  get(root: string): Link | null {
    const path = this.file(root);
    return NodeFS.existsSync(path) ? this.read(path) : null;
  }

  private *entries() {
    if (!NodeFS.existsSync(this.dir)) return;
    for (const name of NodeFS.readdirSync(this.dir)) {
      if (name.endsWith(".json")) yield this.read(NodePath.join(this.dir, name));
    }
  }

  find(who: Identity, id: string) {
    for (const entry of this.entries()) {
      if (
        entry.installationId === who.installationId &&
        entry.accountId === who.accountId &&
        entry.projectId === id
      )
        return entry;
    }
    return null;
  }

  // Check before scanning or writing the confinement marker. The outer project would otherwise
  // eventually upload files from its child, possibly to a different account or installation.
  checkNewRoot(root: string) {
    if (isPathInsideDir(root, this.dir) || isPathInsideDir(this.dir, root)) {
      throw new SyncError("Keep your project folder separate from Ink Build's sync records.", 409);
    }
    for (const entry of this.entries()) {
      if (isPathInsideDir(root, entry.root) || isPathInsideDir(entry.root, root))
        throw new SyncError(
          "Keep cloud projects in separate folders. Choose a folder outside the other linked project.",
          409,
        );
    }
  }

  disconnect(entry: Link) {
    if (!entry.pending) return this.remove(entry.root);
    this.archive(entry);
  }

  archive(entry: Link) {
    // Do not retry an abandoned operation, but preserve the complete recovery record privately.
    const file = this.file(entry.root);
    NodeFS.renameSync(file, `${file}.${NodeCrypto.randomUUID()}.interrupted`);
  }

  put(entry: Link) {
    NodeFS.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileAtomic(this.file(entry.root), JSON.stringify(entry), { mode: 0o600 });
    return entry;
  }

  remove(root: string) {
    NodeFS.rmSync(this.file(root), { force: true });
  }
}
