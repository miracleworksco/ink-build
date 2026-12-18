import { decodePartTrust, partImportPath, type PartTrust } from "@t3tools/contracts";

import { inkSourceIdentity, isRecord, parseJsonEnvelope, type CliRun } from "./inkUtil.ts";

export type PartsInfo = (imports: readonly string[]) => Promise<CliRun>;

export interface GradedReport {
  readonly report: Record<string, unknown>;
  /** Why some catalog rows could not be graded, when `ink parts info` failed for them. */
  readonly error?: string;
}

function buyItems(report: Record<string, unknown>): Record<string, unknown>[] {
  const groups = Array.isArray(report.buy_by_vendor) ? report.buy_by_vendor : [];
  return groups.flatMap((group) =>
    isRecord(group) && Array.isArray(group.items) ? group.items.filter(isRecord) : [],
  );
}

// Wave 6 emits these keys even when a purchase has no catalog identity. Never
// infer a path for a custom purchase from a neighboring catalog row.
function hasProvenance(items: readonly Record<string, unknown>[]) {
  return items.some((item) => "catalog_path" in item || "trust" in item);
}

/** The imports whose grade a Parts list still needs, in first-seen order. */
export function ungradedImports(report: Record<string, unknown>): string[] {
  const imports = new Set<string>();
  for (const item of buyItems(report)) {
    if (item.trust !== undefined) continue;
    const path = partImportPath(item.catalog_path);
    if (path) imports.add(path);
  }
  return [...imports];
}

/** Only pre-Wave-6 BOMs need an import scan to infer missing catalog paths. */
export function modelPartImports(
  report: Record<string, unknown>,
  file: string,
  env: NodeJS.ProcessEnv,
  inkCli: string,
) {
  const items = buyItems(report);
  if (hasProvenance(items)) return ungradedImports(report);
  const imports = new Set<string>();
  if (items.some((item) => identities(item).length > 0)) {
    inkSourceIdentity(file, {
      env,
      inkCli,
      onPartImport: (spec) => {
        const path = partImportPath(spec);
        if (path) imports.add(path);
      },
    });
  }
  return [...imports];
}

// A bare part number, display name or search hit doesn't identify the model's part.
function catalogKey(row: Record<string, unknown>) {
  if (
    typeof row.family !== "string" ||
    !row.family.trim() ||
    typeof row.name !== "string" ||
    !row.name.trim()
  )
    return null;
  return JSON.stringify([
    "catalog",
    row.family,
    row.name,
    row.mpn ?? null,
    row.manufacturer ?? null,
  ]);
}

function identities(row: Record<string, unknown>) {
  const keys: string[] = [];
  function add(kind: string, maker: unknown, number: unknown) {
    if (typeof maker === "string" && maker.trim() && typeof number === "string" && number.trim()) {
      const name = maker.trim().toLowerCase();
      const vendor = name.replace(/[^a-z0-9]/g, "");
      const alias =
        vendor === "mcmaster" ? "mcmastercarr" : vendor === "vex" ? "vexrobotics" : vendor;
      const owner = kind === "offer" ? alias : name;
      if (owner) keys.push(JSON.stringify([kind, owner, number.trim()]));
    }
  }
  add("maker", row.manufacturer, row.mpn);
  add("offer", row.vendor, row.sku);
  if (Array.isArray(row.suppliers)) {
    for (const offer of row.suppliers)
      if (isRecord(offer)) add("offer", offer.supplier, offer.number ?? offer.sku);
  }
  const catalog = catalogKey(row);
  if (catalog && (row.source === "catalog_scope" || row.import)) keys.push(catalog);
  return keys;
}

type Matches = Map<string, Set<string>>;

function matchedPath(item: Record<string, unknown>, matches: Matches) {
  if (item.catalog_path !== undefined) return partImportPath(item.catalog_path);
  if (matches.size === 0) return null;
  if (
    item.source &&
    !["catalog_scope", "shape_node_match", "source_ref", "attr_spec"].includes(String(item.source))
  )
    return null;
  const keys = identities(item);
  const paths = new Set(keys.flatMap((key) => [...(matches.get(key) ?? [])]));
  if (paths.size !== 1) return null;
  const [path] = paths;
  if (!path) return null;
  // Explicit specifications can override an imported part. Require its catalog record
  // and order number to agree. A catalog-only row may have no order number at all.
  const catalog = catalogKey(item);
  if (item.source === "attr_spec" && (!catalog || !matches.get(catalog)?.has(path))) return null;
  if (
    catalog &&
    keys.includes(catalog) &&
    keys.length > 1 &&
    !keys.some((key) => key !== catalog && matches.get(key)?.has(path))
  )
    return null;
  return path;
}

/** Reads `ink parts info` JSON into grades by import. Unknown or malformed parts are left out. */
export function readPartsInfo(
  input: string | Record<string, unknown> | null,
  matches?: Matches,
  requested?: ReadonlySet<string>,
): Map<string, PartTrust> | null {
  const answer = typeof input === "string" ? parseJsonEnvelope(input) : input;
  if (!answer || !Array.isArray(answer.parts)) return null;
  const grades = new Map<string, PartTrust>();
  for (const part of answer.parts) {
    if (!isRecord(part)) continue;
    const path = partImportPath(part.import);
    if (!path || (requested && !requested.has(path))) continue;
    if (matches) {
      for (const key of identities(part)) {
        const paths = matches.get(key) ?? new Set<string>();
        paths.add(path);
        matches.set(key, paths);
      }
    }
    const trust = decodePartTrust(part.trust);
    if (trust) grades.set(path, trust);
  }
  return grades;
}

/** A copy of the report with each row's `trust` decoded or attached. The input is untouched. */
export function attachPartTrust(
  report: Record<string, unknown>,
  grades: ReadonlyMap<string, PartTrust>,
  matches: Matches = new Map(),
): Record<string, unknown> {
  if (!Array.isArray(report.buy_by_vendor)) return report;
  const gradeItem = (item: unknown): unknown => {
    if (!isRecord(item)) return item;
    const { trust: given, ...rest } = item;
    const path = given === undefined ? matchedPath(item, matches) : null;
    const trust =
      given !== undefined ? decodePartTrust(given) : path ? (grades.get(path) ?? null) : null;
    return trust ? { ...rest, trust } : rest;
  };
  return {
    ...report,
    buy_by_vendor: report.buy_by_vendor.map((group) =>
      isRecord(group) && Array.isArray(group.items)
        ? { ...group, items: group.items.map(gradeItem) }
        : group,
    ),
  };
}

function failure(run: CliRun): string {
  if (run.timedOut) return "ink parts info timed out.";
  const stderr = run.stderr.trim().split("\n").slice(-3).join(" ").trim();
  return stderr || `ink parts info exited with code ${run.code ?? "unknown"}.`;
}

// Delete with pre-Wave-6 support. Only the old all-or-nothing envelope names a
// missing helper in prose. Never retry a structured response or guess a path.
function legacyMissingPart(answer: Record<string, unknown> | null, paths: readonly string[]) {
  if (!answer || "errors" in answer || "parts" in answer || !isRecord(answer.error)) return -1;
  const message = answer.error.message;
  return paths.findIndex((path) => message === `the catalog has no part ${path}`);
}

// Bound the argument length for Windows, leaving space for the executable and quoting.
function* infoBatches(imports: readonly string[]) {
  let batch: string[] = [];
  let length = 0;
  for (const path of imports) {
    if (batch.length && length + path.length + 3 > 24_000) {
      yield batch;
      batch = [];
      length = 0;
    }
    batch.push(path);
    length += path.length + 3;
  }
  if (batch.length) yield batch;
}

export async function gradeReport(
  report: Record<string, unknown>,
  info: PartsInfo,
  imports: readonly string[] = ungradedImports(report),
): Promise<GradedReport> {
  const matches: Matches | undefined = hasProvenance(buyItems(report)) ? undefined : new Map();
  const grades = new Map<string, PartTrust>();
  const failed: string[] = [];
  for (const batch of infoBatches(imports)) {
    while (batch.length) {
      const run = await info(batch);
      const answer = parseJsonEnvelope(run.stdout);
      const errors = answer?.errors;
      if (run.timedOut || (run.code !== 0 && !Array.isArray(errors))) {
        const index = run.timedOut ? -1 : legacyMissingPart(answer, batch);
        if (index < 0) return { report: attachPartTrust(report, grades), error: failure(run) };
        batch.splice(index, 1);
        continue;
      }
      const requested = new Set(batch);
      if (Array.isArray(errors)) {
        for (const error of errors) {
          const path = isRecord(error) && partImportPath(error.path);
          if (path && requested.delete(path)) failed.push(path);
        }
      }
      const read = readPartsInfo(answer, matches, requested);
      if (!read)
        return {
          report: attachPartTrust(report, grades),
          error: "ink parts info answered without parts.",
        };
      for (const [path, trust] of read) grades.set(path, trust);
      break;
    }
  }
  const graded = attachPartTrust(report, grades, matches);
  return failed.length
    ? { report: graded, error: `No part information for ${failed.join(", ")}.` }
    : { report: graded };
}
