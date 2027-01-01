// oxlint-disable effecttsgo/node-builtin-import -- Writes a private order directory and reads only CAD generated there.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { fabricationTarget, placementsAgree } from "@t3tools/shared/inkFabrication";
import {
  bridgeFailure,
  describeRunFailure,
  isRecord,
  parseJsonEnvelope,
  type RunCli,
  type BridgeAnswer,
} from "./inkUtil.ts";
import { bomArgs, shellWord, slugifyAssembly } from "./procurementPacket.ts";

/** Older packets can use a bare body name, or a separate vendor and line ID.
 * Never take the first match when those identifiers disagree. */
function fabricationLine(parts: readonly Record<string, unknown>[], item: Record<string, unknown>) {
  const ids = [item.id, item.line_id].filter((id): id is string => typeof id === "string" && !!id);
  const matches = parts.filter((part) =>
    ids.some((id) => part.id === id || part.line_id === id || part.id === "custom:" + id),
  );
  const [part] = matches;
  if (!part || matches.length !== 1) return;
  if (ids.some((id) => /^(custom|mirror):/.test(id) && id !== part.id)) return;
  if (!placementsAgree(item.instance_paths, part.instance_paths)) return;
  return part;
}

/** A mirror has no body to manufacture. A drawing of the actual placement lets
 * the buyer review that hand without mistaking the other body's file for it. */
function mirrorNote(
  id: string,
  part: Record<string, unknown> | undefined,
  source: string | null,
  parts: readonly Record<string, unknown>[],
) {
  const paths = part?.instance_paths;
  const path = Array.isArray(paths) && paths.length === 1 ? paths[0] : null;
  if (
    !source ||
    part?.mirror_image_of !== "custom:" + id.slice("mirror:".length) ||
    typeof path !== "string" ||
    !path.includes("/") ||
    path.startsWith("-") ||
    parts.some(
      (row) =>
        row !== part && Array.isArray(row.instance_paths) && row.instance_paths.includes(path),
    ) ||
    /\p{Cc}/u.test(path + source)
  )
    return `${id}: Mirror image missing. Confirm its placement before making this part.`;
  return `${id}: Mirror image missing. Check its orientation in a drawing before making it. With the saved model unchanged, run in an empty folder.\nink drawing ${shellWord(source)} --target ${shellWord(path)}`;
}

/** Save exactly the server-held packet. Never call buy again or follow paths supplied by a client. */
export async function saveViewedPacket(
  run: RunCli,
  job: {
    cli: string;
    cwd: string;
    fileAbs: string;
    source: string;
    partsListTimeout: number;
    env: NodeJS.ProcessEnv;
  },
  packet: Record<string, unknown>,
): Promise<BridgeAnswer> {
  const { fileAbs, env, cli } = job;
  const cwd = NodePath.dirname(fileAbs);
  const orders = NodePath.join(job.cwd, "orders");
  await NodeFSP.mkdir(orders, { recursive: true, mode: 0o700 });
  const dir = await NodeFSP.mkdtemp(
    NodePath.join(orders, slugifyAssembly(String(packet.assembly_name ?? "assembly")) + "-"),
  );
  const relativeDir = NodePath.relative(job.cwd, dir);
  const downloads: Record<string, string> = {};
  const files: Record<string, string> = {};
  const omissions: string[] = [];
  let size = 0;
  let complete = false;
  try {
    const add = async (name: string, text?: string) => {
      const path = NodePath.join(dir, name);
      if (text !== undefined) await NodeFSP.writeFile(path, text, { flag: "wx", mode: 0o600 });
      const stat = await NodeFSP.lstat(path);
      size += stat.size;
      if (!stat.isFile() || !stat.size || size > 64 * 1024 * 1024)
        throw new Error("Invalid or oversized order file");
      downloads[name] = (await NodeFSP.readFile(path)).toString("base64");
      files[name] = path;
    };
    await add("order-packet.json", JSON.stringify(packet, null, 2));
    let n = 0;
    for (const h of Array.isArray(packet.handoffs) ? packet.handoffs : []) {
      if (
        isRecord(h) &&
        isRecord(h.handoff) &&
        typeof h.handoff.csv_content === "string" &&
        h.handoff.csv_content
      )
        await add(`${++n}-${slugifyAssembly(String(h.vendor))}.csv`, h.handoff.csv_content);
    }
    if (Array.isArray(packet.custom_fabrication) && packet.custom_fabrication.length) {
      // Resolve the target and slice axis from the same private model as the CAD.
      const bom = await run(
        cli,
        bomArgs({ fileAbs, benchPath: null }, { volume: false, bench: false }),
        {
          env,
          cwd,
          timeoutMs: job.partsListTimeout,
        },
      );
      const report = parseJsonEnvelope(bom.stdout);
      if (bom.code !== 0 || !report)
        return bridgeFailure(502, describeRunFailure("ink bom", bom, report));
      const parts = [
        ...(Array.isArray(report.cnc_laser) ? report.cnc_laser : []),
        ...(Array.isArray(report.print_3d) ? report.print_3d : []),
      ].filter(isRecord);
      const seen = new Set<string>();
      for (const h of packet.custom_fabrication) {
        if (!isRecord(h) || !Array.isArray(h.items)) continue;
        for (const item of h.items) {
          if (!isRecord(item) || typeof item.id !== "string") continue;
          const part = fabricationLine(parts, item);
          const target = part && fabricationTarget(part);
          if (!part || !target) {
            const id = typeof part?.id === "string" ? part.id : item.id;
            omissions.push(
              id.startsWith("mirror:")
                ? mirrorNote(id, part, packet.source_file === job.source ? job.source : null, parts)
                : `No unique fabrication target for ${item.id}. Check the part and its placement before exporting.`,
            );
            continue;
          }
          // Only the fresh BOM knows the proven through-cut in the chosen target's coordinates.
          // A flat-looking envelope can still hide a pocket. Older lists get verified solids.
          const axis = isRecord(part.cad) ? part.cad.dxf_axis : undefined;
          const print = Array.isArray(report.print_3d) && report.print_3d.includes(part);
          const cut =
            h.adapter !== "fabworks_mcp" && (axis === "x" || axis === "y" || axis === "z");
          const ext = print ? "stl" : cut ? "dxf" : "step";
          const key = `${target}.${ext}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const name = `${++n}-${slugifyAssembly(target)}.${ext}`;
          const path = NodePath.join(dir, name);
          const args =
            ext === "step"
              ? ["step", "export", fileAbs, path, "--target", target]
              : [
                  print ? "mesh" : "slice",
                  fileAbs,
                  "--target",
                  target,
                  ...(ext === "dxf" && typeof axis === "string"
                    ? ["--axis", axis, "--cut-only"]
                    : []),
                  "--out",
                  path,
                ];
          const cad = await run(cli, args, { cwd, env, timeoutMs: 90000 });
          if (cad.code !== 0 || cad.timedOut) {
            const response = parseJsonEnvelope(cad.stdout);
            omissions.push(
              `${target}: ${typeof response?.message === "string" ? response.message : describeRunFailure("Ink CAD export", cad, response)}`,
            );
            await NodeFSP.rm(path, { force: true });
            continue;
          }
          if (ext === "dxf") {
            const slice = parseJsonEnvelope(cad.stdout);
            const warnings = Array.isArray(slice?.warnings) ? slice.warnings.join(" ") : "";
            if (slice?.ok !== true || slice.axis !== axis || warnings) {
              omissions.push(`${target}: ${warnings || "Could not confirm the cutting plane."}`);
              await NodeFSP.rm(path, { force: true });
              continue;
            }
          }
          if (ext === "step") {
            const receiptPath = path.replace(/\.step$/, ".step-receipt.json");
            const receipt = parseJsonEnvelope(
              await NodeFSP.readFile(receiptPath, "utf8").catch(() => ""),
            );
            const hash = NodeCrypto.createHash("sha256")
              .update(await NodeFSP.readFile(path))
              .digest("hex");
            if (
              receipt?.verified !== true ||
              typeof receipt.step_sha256 !== "string" ||
              receipt.step_sha256.toLowerCase() !== hash
            ) {
              omissions.push(`${target}: Ink did not verify these STEP bytes against the model.`);
              await NodeFSP.rm(path, { force: true });
              await NodeFSP.rm(receiptPath, { force: true });
              continue;
            }
          }
          await add(name);
        }
      }
    }
    if (omissions.length) await add("MISSING-FILES.txt", omissions.join("\n"));
    complete = true;
    return {
      status: 200,
      body: { available: true, dir, relativeDir, files, downloads, omissions },
    };
  } finally {
    if (!complete) await NodeFSP.rm(dir, { recursive: true, force: true });
  }
}
