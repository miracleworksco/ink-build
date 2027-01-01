// oxlint-disable effecttsgo/node-builtin-import -- A private, per-quote copy of the files the CAD exporter reads.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  canonicalizePath,
  extractInkImports,
  familyTable,
  openedProjectRoot,
  readSourceBytes,
  isDir,
  isFile,
  resolveImportTargets,
  resolveInkImportDirs,
  type BridgeAnswer,
  type RunCli,
} from "./inkUtil.ts";
import { checkModelSources, isEngineBuildHealthy, modelCliEnv } from "./requirements.ts";
import type { ProcurementContext } from "./procurement.ts";
import type { ConfirmedModel } from "./procurementPacket.ts";

export type LiveWork = (file: string, env: NodeJS.ProcessEnv) => Promise<BridgeAnswer>;

/** Why the open model is not the one the buyer confirmed, or null when it is. */
export function mismatch(ctx: ProcurementContext, confirmed: ConfirmedModel) {
  if (!isEngineBuildHealthy(ctx)) return "Wait for the model to build successfully.";
  if (ctx.fileAbs !== confirmed.fileAbs) return "The open model file changed.";
  if (ctx.bundleRevision !== confirmed.revision) return "The model revision changed.";
  if ((ctx.instanceId || null) !== confirmed.instanceId) return "The engine restarted.";
  if ((ctx.sourceFingerprint || null) !== confirmed.sourceFingerprint)
    return "The displayed source fingerprint changed.";
  return null;
}

/** The model on screen is no longer the one this order was planned from; clients drop the order. */
export function stalePlan(reason: string) {
  return { status: 409, body: { error: reason, stalePlan: true } };
}

/**
 * A refusal that repeats for the same files (an absolute import, an unreadable input, an Ink too
 * old to hash sources), so it says nothing about the order on screen. Clients keep the order and
 * report the failure where it was asked. Hash failures and mismatches stay `stalePlan`: a file
 * saved mid-check looks the same, and only the disk check below could tell them apart.
 */
function unverified(reason: string) {
  return { status: 409, body: { error: reason } };
}

/** The BOM also looks up stock by SKU, including records no geometry imported. */
async function copyStockRecords(
  roots: readonly string[],
  mirror: (path: string) => string,
  copied: Set<string>,
) {
  for (const root of roots) {
    const parts = NodePath.join(root, "parts");
    if (!isDir(parts)) continue;
    const entries = await NodeFSP.readdir(parts, { withFileTypes: true, recursive: true });
    const records = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => NodePath.join(entry.parentPath, entry.name))
      .filter((file) => !copied.has(file));
    // Keep file descriptors bounded even for a whole catalog.
    for (let i = 0; i < records.length; i += 32) {
      const batch = await Promise.allSettled(
        records.slice(i, i + 32).map(async (file) => {
          const dest = mirror(file);
          await NodeFSP.mkdir(NodePath.dirname(dest), { recursive: true });
          await NodeFSP.copyFile(file, dest, NodeFSP.constants.COPYFILE_FICLONE);
          await NodeFSP.chmod(dest, 0o400);
          copied.add(file);
        }),
      );
      const failed = batch.find((entry) => entry.status === "rejected");
      if (failed) throw failed.reason;
    }
  }
}

/** Meshes are inputs too, and bigger than any source. */
const MAX_INPUT_BYTES = 512 * 1024 * 1024;

/** Mirror only reached inputs, including family tables and part records. Never link back to editable originals. */
async function copyInputs(
  file: string,
  roots: readonly string[],
  mirror: (file: string) => string,
) {
  const stamps = new Map<string, string>();
  const stamp = async (path: string) => {
    const stat = await NodeFSP.stat(path, { bigint: true });
    return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(":");
  };
  const todo = new Set([file]);
  const opened = openedProjectRoot(file);
  for (const path of todo) {
    const dest = mirror(path);
    stamps.set(path, await stamp(path));
    const bytes = readSourceBytes(path, MAX_INPUT_BYTES);
    if (!bytes) throw new Error("A model's input can't be read.");
    await NodeFSP.mkdir(NodePath.dirname(dest), { recursive: true });
    await NodeFSP.writeFile(dest, bytes, { flag: "wx", mode: 0o400 });
    if (NodePath.extname(path).toLowerCase() !== ".ink") continue;
    // Opening a template directly reads its first member from the adjacent table.
    const stem = path.slice(0, -4);
    for (const record of [stem + ".json", stem + ".circuit.json", familyTable(path)]) {
      if (isFile(record)) todo.add(record);
    }
    for (const spec of extractInkImports(bytes.toString("utf8"), true)) {
      // An absolute reference in a copied model would still read the original at upload time.
      if (NodePath.isAbsolute(spec) || NodePath.parse(spec).root) return null;
      // Excess parent components could otherwise leave the private tree on the copied lookup.
      for (const base of [NodePath.dirname(path), ...roots]) {
        if (NodePath.resolve(mirror(base), spec) !== mirror(NodePath.resolve(base, spec)))
          return null;
      }
      for (const dep of resolveImportTargets(path, spec, roots, opened)) {
        if (isFile(dep)) todo.add(dep);
      }
    }
  }
  await copyStockRecords(roots, mirror, todo);
  // A save and revert during the two differently labelled kernel reads must fail too.
  return async () => {
    for (const [path, before] of stamps) {
      if ((await stamp(path).catch(() => null)) !== before) return false;
    }
    return true;
  };
}

/** A live buy can generate several files over many seconds. One save must never split that order across revisions. */
export async function withLiveModel(
  runCli: RunCli,
  ctx: ProcurementContext,
  confirmed: ConfirmedModel | null,
  work: LiveWork,
  purpose: "pricing" | "export" = "export",
): Promise<BridgeAnswer> {
  if (!confirmed) return stalePlan("Reopen the model to confirm its file and revision.");
  if (!ctx.fileAbs || !ctx.inkCli) return stalePlan("Open a model with Ink installed.");
  const initial = mismatch(ctx, confirmed);
  if (initial) return stalePlan(initial);
  // Ink hashes paths relative to canonical catalog roots. Mirror a symlinked
  // bundle under that same root or identical bytes acquire a different name.
  const originalFile = ctx.fileAbs;
  const file = canonicalizePath(originalFile);
  const cli = ctx.inkCli;
  const env = modelCliEnv(file, cli, process.env);
  const hash = (path: string, env: NodeJS.ProcessEnv) =>
    checkModelSources(runCli, cli, path, { cwd: NodePath.dirname(path), env });

  const temp = await NodeFSP.mkdtemp(
    NodePath.join(await NodeFSP.realpath(NodeOS.tmpdir()), "ink-quote-"),
  );
  try {
    const drives = new Map<string, number>();
    const mirror = (path: string) => {
      const root = NodePath.parse(path).root;
      if (!drives.has(root)) drives.set(root, drives.size);
      return NodePath.join(temp, String(drives.get(root)), NodePath.relative(root, path));
    };
    const roots = resolveInkImportDirs(file, env, cli);
    // The kernel names sources outside INK_PATH by absolute path. Compare using the
    // same relative names on each drive, after all real catalog roots. An absolute
    // asset still pointing outside the copy then hashes differently and fails closed.
    const normalized = [
      ...new Set([
        ...roots,
        ctx.project ? canonicalizePath(ctx.project) : NodePath.dirname(file),
        NodePath.parse(file).root,
      ]),
    ];
    const original = { ...env, INK_PATH: normalized.join(NodePath.delimiter) };
    const snapshot = { ...env, INK_PATH: normalized.map(mirror).join(NodePath.delimiter) };
    const copy = mirror(file);
    let unchanged;
    try {
      unchanged = await copyInputs(file, roots, mirror);
      if (!unchanged) {
        return unverified("Use relative imports before requesting a live quote.");
      }
    } catch {
      return unverified(
        "Could not copy the model inputs for a live quote. Check the project files and try again.",
      );
    }
    const [expected, copied] = await Promise.all([hash(file, original), hash(copy, snapshot)]);
    if (!expected.ok) return stalePlan("Original model: " + expected.reason);
    if (!copied.ok) return stalePlan("Private copy: " + copied.reason);
    if (!expected.sources || !copied.sources)
      return unverified("Update Ink to verify the model files before requesting a live quote.");
    if (expected.sources !== copied.sources)
      return stalePlan("The private copy differs from the original model. Check imported files.");
    if (ctx.sourceFingerprint) {
      const disk = await hash(file, env);
      if (!disk.ok) return stalePlan("Displayed model: " + disk.reason);
      if (disk.sources !== ctx.sourceFingerprint)
        return stalePlan("Files on disk differ from the displayed model. Rebuild before quoting.");
    }
    const checkCurrent = async () => {
      if (!(await unchanged()) || canonicalizePath(originalFile) !== file)
        return stalePlan("Model file metadata changed during verification. Retry after saving.");
      if (!ctx.current) return null;
      const latest = await ctx.current();
      if (!latest) return stalePlan("Could not read the final engine state.");
      if (latest.engineInstance !== ctx.engineInstance)
        return stalePlan("The engine process changed during verification.");
      const final = mismatch(latest, confirmed);
      return final ? stalePlan("Final engine check: " + final) : null;
    };
    const conflict = await checkCurrent();
    if (conflict) return conflict;
    const result = await work(copy, snapshot);
    // A save during a slow quote invalidates both a new cart and the one a failed refresh
    // would leave on screen. An export has already written its verified snapshot to disk.
    return purpose === "pricing" ? ((await checkCurrent()) ?? result) : result;
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
}
