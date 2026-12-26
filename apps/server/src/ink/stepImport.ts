// oxlint-disable effecttsgo/node-builtin-import -- Runs `ink step import` on a project file.
import * as NodePath from "node:path";

import {
  bridgeFailure,
  isFile,
  isRecord,
  parseTrailingJsonEnvelope,
  runInkCli,
  type BridgeAnswer,
  type RunCli,
} from "./inkUtil.ts";
import type { ProcurementContext } from "./procurement.ts";
import { listStepFiles } from "./projectsHome.ts";

const IMPORT_TIMEOUT_MS = 180_000;

/**
 * Writes `<name>.ink` beside a STEP file, which the viewer then opens like any model. Ink checks
 * the result against the STEP and writes nothing when it cannot match it.
 */
export async function importStepFile(
  ctx: Pick<ProcurementContext, "inkCli" | "project">,
  body: unknown,
  signal: AbortSignal,
  runCli: RunCli = runInkCli,
): Promise<BridgeAnswer> {
  const { inkCli, project } = ctx;
  if (!inkCli || !project) return bridgeFailure(409, "Open a project first");
  const name = isRecord(body) ? body.name : null;
  if (typeof name !== "string" || !listStepFiles(project).includes(name))
    return bridgeFailure(404, "That STEP file is not in this project");
  const file = NodePath.join(project, `${NodePath.parse(name).name}.ink`);
  if (isFile(file)) return { status: 200, body: { file } };
  const run = await runCli(
    inkCli,
    ["step", "import", NodePath.join(project, name), file, "--assembly", "--no-keep-step"],
    { cwd: project, timeoutMs: IMPORT_TIMEOUT_MS, signal },
  );
  if (run.code === 0 && isFile(file)) return { status: 200, body: { file } };
  const reason = parseTrailingJsonEnvelope(run.stdout)?.reason;
  return bridgeFailure(422, typeof reason === "string" ? reason : "Ink could not read this file");
}
