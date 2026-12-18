/** Zero-dependency pure helpers shared across Ink Build's web layer and logic modules. */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatInkError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Case- and accent-blind, and `×` reads as `x`, so "m3 x 8" finds "M3 × 8". */
export function searchable(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").replaceAll("×", "x").toLowerCase();
}
