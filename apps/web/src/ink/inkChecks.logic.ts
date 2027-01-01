import type { useGT } from "gt-react";
import type { InkReadinessCoverage } from "./inkEvidence.logic";

/** How far the engine's checks or masses for the shown scene have got. */
export type InkEvidenceState = "unavailable" | "pending" | "ready" | "failed";

/**
 * Counts checks and picks their tone. Problems found so far always show, but nothing reads as
 * passing until the engine says the checks for the shown scene finished (`checksState`, which
 * older engines omit).
 */
export function summarizeChecks(
  checks: readonly InkCheckSummary[],
  checksState?: InkEvidenceState,
  coverage?: InkReadinessCoverage | null,
) {
  let pass = 0;
  let warn = 0;
  let fail = 0;
  let running = 0;
  const skipped: string[] = [];
  let total = 0;
  for (const check of checks) {
    if (check.status !== "fail" && isCheckDiagnostic(check)) continue;
    total += 1;
    if (check.status === "pass") pass += 1;
    else if (check.status === "warn") warn += 1;
    else if (check.status === "fail") fail += 1;
    else if (["running", "pending", "queued"].includes(check.status)) running += 1;
    else if (["skipped", "skip", "not_applicable"].includes(check.status)) skipped.push(check.name);
  }
  const failedToRun = checksState === "failed";
  const pending = checksState === "pending" || (!failedToRun && running > 0);
  const finished =
    !pending && !failedToRun && (checksState === undefined || checksState === "ready");
  const groups = Object.values(coverage ?? {});
  const notRunGroups = groups.filter(({ state }) => state === "not_run").length;
  const incomplete = groups.some(({ state }) => state === "not_run" || state === "incomplete");
  const passed = finished && pass > 0 && pass === total && !incomplete;
  const tone: "fail" | "warn" | "pass" | "idle" =
    fail > 0 || groups.some(({ state }) => state === "failed")
      ? "fail"
      : warn > 0 || groups.some(({ state }) => state === "warning")
        ? "warn"
        : passed
          ? "pass"
          : "idle";
  return { total, pass, warn, fail, skipped, pending, failedToRun, tone, incomplete, notRunGroups };
}

export interface InkCheckSummary {
  readonly id?: string | null;
  readonly name: string;
  readonly status: string;
  readonly detail: string;
  readonly subsystem?: string | null;
  readonly part?: string | null;
  readonly witnessT?: number | null;
  readonly witnessPair?: readonly [string, string] | null;
}

// Some engines omit the check id when serializing the viewer state.
export function isCheckDiagnostic(check: InkCheckSummary): boolean {
  return (
    check.id === "stderr" ||
    check.id === "check-timeout" ||
    /^ink check diagnostics$/i.test(check.name.trim()) ||
    /^\s*ink:\s*plugin\b/i.test(check.detail) ||
    /^\s*ink check (?:exited|did not return|failed to run|could not run)\b/i.test(check.detail)
  );
}

/** Display only. Keep the original names, paths and expressions for focus and repair. */
export function checkText(text: string): string {
  // In a read error the file name is the problem, not a source location.
  if (/^Ink could not read [^\\/\n]+\.ink\.$/i.test(text)) return text;
  return text
    .replace(/\(docs[/\\][^)]+\.md[^)]*\)/gi, " ")
    .replace(/(\d+ of \d+ sample points).*?An undefined case gives 0.*/gi, "$1.")
    .replace(/(?:\bat|\bin|\bfrom)\s+(?=(?:[A-Za-z]:)?(?:[\\/]|[^\s]+\.ink\b))/gi, " ")
    .replace(/^\s*\d*\s*\|.*$/gm, " ")
    .replace(/(?:^|[\s"'(`])(?:file:\/\/|[a-z]:|~|\.{1,2})?[/\\][^\n:]*?\.ink\b(?::\d+)*:?/gi, " ")
    .replace(/(?:^|\s)[^\s:]+\.ink\b(?::\d+)*:?/gi, " ")
    .replace(/(?:^|[\s"'(`])(?:file:\/\/|[a-z]:|~|\.{1,2})?[/\\][^\s,;)]*/gi, " ")
    .replace(/\b(?:[\w.-]+[/\\]){2,}([\w.-]+)/g, "$1")
    .replace(/\b[\w.-]+[/\\][\w.-]+\.(?:json|stl|step|dxf|svg|ttf|otf|rs|ts|js|py|md)\b/gi, " ")
    .replace(/\(value\s+([\w-]+)\s*([<>]=?)\s*([-\d.]+)\)/g, "$1 $2 $3")
    .replace(
      /\((?:require|assert|let|def|value|if|fn|import|instance|body|param|subtract|min|max|box|union)\b[^)\n]*\)/gi,
      " ",
    )
    .replace(
      /`ink\s+[^\n`]+`|\bink (?:check|mesh|require|verify|draw|step|buy|bom)\s+--[^\n`]*/gi,
      " ",
    )
    .replace(/--[a-z][\w-]*(?:=\S+)?/gi, " ")
    .replace(/<=/g, " ≤ ")
    .replace(/>=/g, " ≥ ")
    .replace(/</g, " below ")
    .replace(/>/g, " above ")
    .replace(/\b([a-z]+)([A-Z])/g, "$1 $2")
    .replace(/([a-z])-(?=[a-z0-9])/gi, "$1 ")
    .replace(/[_`"{}[\]();=<>|#$@^*]+/g, " ")
    .replace(/(^|\s)'|'(?=[\s:,.]|$)/g, " ")
    .replace(/\s+([:,.])/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/^[\s:,.]+/, "")
    .trim();
}

export function checkPart(path: string): string {
  return checkText(path.split(/[\\/]/).pop() ?? "");
}

export function checkCopy(check: InkCheckSummary, gt: ReturnType<typeof useGT>) {
  const part = checkPart(check.part ?? "");
  const name = checkText(check.name === "Model warning" ? part : check.name);
  // The kernel includes implementation notes and example expressions after these findings.
  const raw = check.detail ?? "";
  // Preserve exact part paths, parameter names and inequalities in a counterexample.
  if (check.id?.startsWith("require:")) return { name, detail: raw };
  if (/^body '.+' is not proven bounded\./i.test(raw))
    return {
      name,
      detail: gt`The part may extend beyond the 1 m area Ink checked. Its full size is unknown.`,
    };
  if (/^body '.+' (?:is empty|has no interior):/i.test(raw))
    return {
      name,
      detail: gt`Ink found no solid material here. Check the thickness and any cuts.`,
    };
  if (raw.includes("interval bounds of its field are"))
    return {
      name,
      detail: gt`Ink needs extra steps to locate this surface. Checks and mesh exports may take longer.`,
    };
  if (raw.includes("its field is 0 throughout a volume"))
    return {
      name,
      detail: gt`A cut may remove more material than intended. Check the shape of the cut.`,
    };
  if (raw.includes("union joins two shapes whose proven bounds both end near"))
    return {
      name,
      detail: gt`The rounded joint may add material past the ends of both shapes. Check the end faces.`,
    };
  const detail = checkText(raw);
  const prefix = name + ": ";
  return {
    name,
    detail: detail.toLowerCase().startsWith(prefix.toLowerCase())
      ? detail.slice(prefix.length)
      : detail,
  };
}
