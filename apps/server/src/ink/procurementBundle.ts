// oxlint-disable effecttsgo/node-builtin-import -- Writes a private order directory and reads only CAD generated there.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  bridgeFailure,
  describeRunFailure,
  isRecord,
  parseJsonEnvelope,
  type RunCli,
  type BridgeAnswer,
} from "./inkUtil.ts";
import { bomArgs, slugifyAssembly } from "./procurementPacket.ts";

/** Save exactly the server-held packet. Never call buy again or follow paths supplied by a client. */
export async function saveViewedPacket(
  run: RunCli,
  job: { cli: string; cwd: string; fileAbs: string; benchPath: string; env: NodeJS.ProcessEnv },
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
      // Resolve the target, bend count and slice axis from the same verified inputs as the CAD.
      const bom = await run(cli, bomArgs(job, { volume: false, bench: true }), {
        env,
        cwd,
        timeoutMs: 60000,
      });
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
          const part = parts.find(
            (p) =>
              p.id === item.id ||
              p.id === "custom:" + item.id ||
              (item.line_id && p.line_id === item.line_id),
          );
          if (!part || typeof part.id !== "string") {
            omissions.push(`No fabrication target for ${item.id}. Check the BOM before exporting.`);
            continue;
          }
          const target = part.id.replace(/^custom:/, "");
          if (seen.has(target)) continue;
          seen.add(target);
          const flat =
            (part.process === "laser_cut" || part.process === "sheet_metal") &&
            !(Number(part.bend_count) > 0) &&
            !part.flat_blank_mm;
          const print = Array.isArray(report.print_3d) && report.print_3d.includes(part);
          const ext = print ? "stl" : flat ? "dxf" : "step";
          const name = `${++n}-${slugifyAssembly(target)}.${ext}`;
          const path = NodePath.join(dir, name);
          const dims = Array.isArray(part.envelope_mm) ? part.envelope_mm.map(Number) : [];
          const axis = part.cutting_axis ?? "xyz"[dims.indexOf(Math.min(...dims))];
          if (
            flat &&
            (typeof axis !== "string" ||
              !/^[xyz]$/.test(axis) ||
              target.includes("/") ||
              part.unresolved_fold ||
              dims.length !== 3 ||
              !dims.every((d) => Number.isFinite(d) && d > 0))
          ) {
            omissions.push(
              `Cannot verify the cutting plane for ${target}. Review the sheet body before exporting.`,
            );
            continue;
          }
          const args =
            ext === "step"
              ? ["step", "export", fileAbs, path, "--target", target]
              : [
                  print ? "mesh" : "slice",
                  fileAbs,
                  "--target",
                  target,
                  ...(flat && typeof axis === "string" ? ["--axis", axis, "--cut-only"] : []),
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
          if (ext === "step") {
            const receiptPath = path.replace(/\.step$/, ".step-receipt.json");
            const receipt = parseJsonEnvelope(
              await NodeFSP.readFile(receiptPath, "utf8").catch(() => ""),
            );
            const hash = NodeCrypto.createHash("sha256")
              .update(await NodeFSP.readFile(path))
              .digest("hex");
            if (receipt?.verified !== true || receipt.step_sha256 !== hash) {
              omissions.push(`${target}: Ink did not verify these STEP bytes against the model.`);
              await NodeFSP.rm(path, { force: true });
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
