import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { needsCredentials } from "./inkProcurement.quote";
import type { ProcurementHandoff } from "./inkProcurement.types";

// Cart issues must stay visible even when advisory warnings are folded.
type OrderProblemTone = "error" | "cart" | "credentials" | "warning";

/** One thing a vendor's check said about an order, in the vendor's own words. */
export interface OrderProblem {
  readonly tone: OrderProblemTone;
  /** The parts the check names. Empty when it is about the whole cart or vendor. */
  readonly parts: readonly string[];
  readonly text: string;
}

interface Finding {
  readonly tone: OrderProblemTone;
  readonly part: string | null;
  readonly text: string;
}

/** `ink buy` names the part a finding belongs to as `[part] text` or `'part': text`. */
function splitPart(raw: string): { readonly part: string | null; readonly text: string } {
  const tagged = /^\[([^\]]+)\]\s+(.*)$/s.exec(raw) ?? /^'([^']+)':\s+(.*)$/s.exec(raw);
  return tagged ? { part: tagged[1]!, text: tagged[2]! } : { part: null, text: raw };
}

/** Drops the adapter's own labels (`Cart DFM warning:`, `(sheet_id=305)`) around the vendor's words. */
export function cleanVendorText(text: string): string {
  return text
    .replace(/^Cart (?:DFM )?(?:error|warning):\s*/i, "")
    .replace(/\s*\(sheet_id=\d+\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** `ink buy`'s hold and readiness codes, in words. Null for a code it has not been seen to send. */
function codeWords(code: string): string | null {
  switch (code) {
    case "quote_required":
      return m(msg("Needs a quote"));
    case "credentials_required":
      return m(msg("Needs a vendor key"));
    case "sheet_ops_review":
      return m(msg("Check sheet operations"));
    case "out_of_stock":
      return m(msg("Out of stock"));
    case "missing_sku":
      return m(msg("Missing part number"));
    case "partial_coverage":
      return m(msg("Partial cart"));
    case "budget_estimate":
      return m(msg("Budget estimate"));
    case "preflight_failed":
      return m(msg("A vendor check failed."));
    case "short_stock":
      return m(msg("Stock too short"));
    case "on_hold":
      return m(msg("On hold"));
    case "conditional":
      return m(msg("Ready with conditions"));
    case "blocked":
      return m(msg("Can’t order yet"));
    default:
      return null;
  }
}

/**
 * A hold or readiness in words. A known code reads as its words; an unknown bare code
 * (`some_state`) as a sentence; a `code: detail` hold keeps the vendor's detail after the code's
 * words; anything else is already prose and stays as written.
 */
export function holdText(hold: string): string {
  const known = codeWords(hold);
  if (known) return known;
  const asSentence = (code: string) => {
    const text = code.replaceAll("_", " ");
    return text.charAt(0).toUpperCase() + text.slice(1);
  };
  if (/^[a-z]+(?:_[a-z]+)*$/.test(hold)) return asSentence(hold);
  const prefixed = /^([a-z]+(?:_[a-z]+)+):\s+(.+)$/s.exec(hold);
  if (prefixed)
    return `${(codeWords(prefixed[1]!) ?? asSentence(prefixed[1]!)).replace(/[.。]$/, "")}: ${prefixed[2]}`;
  return hold;
}

function finding(tone: OrderProblemTone, raw: string): Finding {
  const { part, text } = splitPart(raw);
  return { tone, part, text: cleanVendorText(text) };
}

function handoffFindings(handoff: ProcurementHandoff): Finding[] {
  const { preflight } = handoff;
  const action = handoff.handoff;
  const errors = (preflight.errors ?? []).map((text) => finding("error", text));
  const blamed = new Set(errors.map((error) => error.part));
  // A failed rule repeats what its part's own error already says in plainer words.
  const failedRules = (preflight.cited_rules ?? [])
    .filter((rule) => !rule.passed)
    .map((rule) => {
      const { part, text } = splitPart(rule.detail ?? rule.rule);
      return { tone: "error" as const, part, text: `${cleanVendorText(text)} (${rule.limit})` };
    })
    .filter((rule) => !blamed.has(rule.part));
  // Legacy adapters repeat structured pricing and pending-cart state as diagnostics.
  const missingKey = needsCredentials(handoff);
  const warnings = (preflight.warnings ?? [])
    // Ink Buy also writes its CLI setup instructions for the same missing key.
    .filter((text) => !missingKey || !text.startsWith(`${handoff.vendor} needs credentials: Set `))
    .map((text) => finding("warning", text))
    .map((entry) => {
      if (
        entry.text.startsWith(
          "Offline mode: live SendCutSend CDN catalog/specs feeds were not fetched.",
        )
      )
        return { ...entry, text: m(msg("Stock and fabrication limits unchecked")) };
      if (
        entry.text.startsWith("OSH Cut batch quote failed (") &&
        entry.text.endsWith("quoted separately with SendCutSend instead.")
      )
        return { ...entry, text: m(msg("OSH Cut unavailable. Quoted with SendCutSend.")) };
      return entry;
    })
    .filter(
      ({ text }) =>
        !/^\d+ of \d+ line\(s\) have no observed catalog price; check live pricing on .+\.$/.test(
          text,
        ),
    )
    .filter(
      ({ text }) =>
        !(
          action.kind === "open_cart_url" &&
          handoff.pricing.freshness === "quote_required" &&
          text.startsWith("OSH Cut quote_cart reported complete=false (quote still processing)")
        ),
    );
  const unresolved = action.kind === "open_cart_url" ? (action.unresolved_skus ?? []) : [];
  const findings: Finding[] = [...errors, ...failedRules, ...warnings];
  const warn = (text: string, part: string | null = null) =>
    findings.push({ tone: "cart", text, part });
  const block = (text: string, part: string | null = null) =>
    findings.push({ tone: "error", text, part });
  if (preflight.missing_export && !errors.length) block(m(msg("Export the missing CAD files.")));
  for (const hold of handoff.holds ?? []) {
    if (
      ![
        "quote_required",
        "credentials_required",
        "sheet_ops_review",
        "out_of_stock",
        "missing_sku",
        "partial_coverage",
        "budget_estimate",
        "preflight_failed",
      ].includes(hold) &&
      !handoff.items.some((item) => item.purchase_hold === hold)
    )
      block(holdText(hold));
  }
  for (const item of handoff.items) {
    for (const hold of item.holds ?? []) block(holdText(hold), item.name);
    if (item.purchase_hold) block(holdText(item.purchase_hold), item.name);
  }
  if (handoff.missing_sku_count)
    warn(m(msg`Missing part numbers: ${{ count: handoff.missing_sku_count }}`));
  else if (handoff.holds?.includes("missing_sku")) warn(m(msg("Missing part numbers")));
  if (
    handoff.holds?.includes("out_of_stock") &&
    !handoff.items.some((item) => item.in_stock === false)
  )
    warn(m(msg("Out of stock")));
  if (handoff.partial_coverage || handoff.holds?.includes("partial_coverage"))
    warn(m(msg("Partial cart")));
  if (missingKey)
    findings.push({
      tone: "credentials",
      part: null,
      text: m(msg`Add a ${{ vendor: handoff.vendor }} key in Vendor accounts.`),
    });
  else if (
    handoff.readiness &&
    handoff.readiness !== "ready" &&
    (handoff.readiness !== "on_hold" || !handoff.holds?.length)
  )
    warn(holdText(handoff.readiness));
  if (unresolved.length > 0) {
    findings.push({
      tone: "cart",
      part: null,
      text: m(msg`Add by hand at checkout: ${{ skus: unresolved.join(", ") }}`),
    });
  }
  if (
    (preflight.status === "fail" || handoff.holds?.includes("preflight_failed")) &&
    findings.every((entry) => entry.tone !== "error")
  ) {
    findings.unshift({ tone: "error", part: null, text: m(msg("A vendor check failed.")) });
  }
  // Some per-part adapters report a refusal without repeating the part name.
  const only = handoff.items.length === 1 ? handoff.items[0] : null;
  return only
    ? findings.map((entry) =>
        entry.tone === "error" && !entry.part ? { ...entry, part: only.name } : entry,
      )
    : findings;
}

/**
 * What a vendor's checks said about its handoffs, errors first. The same words about several
 * parts become one problem naming them all, and a repeated finding is said once.
 */
export function vendorProblems(handoffs: readonly ProcurementHandoff[]): OrderProblem[] {
  const merged = new Map<string, { tone: OrderProblemTone; parts: string[]; text: string }>();
  for (const { tone, part, text } of handoffs.flatMap(handoffFindings)) {
    if (!text) continue;
    const key = `${tone}\0${text}`;
    const known = merged.get(key);
    if (!known) merged.set(key, { tone, parts: part ? [part] : [], text });
    else if (part && !known.parts.includes(part)) known.parts.push(part);
  }
  const problems = [...merged.values()];
  return [
    ...problems.filter((problem) => problem.tone === "error"),
    ...problems.filter((problem) => problem.tone === "cart" || problem.tone === "credentials"),
    ...problems.filter((problem) => problem.tone === "warning"),
  ];
}

export function uploadReminder(handoffs: readonly ProcurementHandoff[]): string | null {
  const files: string[] = [];
  let sheet = false;
  for (const { adapter, handoff } of handoffs) {
    if (handoff.kind !== "upload_bundle") continue;
    for (const file of handoff.files ?? []) {
      if (file.exists) continue;
      files.push(file.path.split(/[\\/]/).pop() ?? file.path);
      if (adapter === "sendcutsend_preflight") sheet = true;
    }
  }
  if (!files.length) return null;
  const reminder =
    files.length > 3
      ? m(msg`Export ${{ count: files.length }} files before uploading`)
      : m(msg`Export before uploading: ${{ files: files.join(", ") }}`);
  return sheet
    ? `${reminder}. ${m(msg("Use folded STEP for bent parts and a 1:1 cut-only DXF for flat parts."))}`
    : reminder;
}
