/** A generated ID can survive a change in which hand was placed first. */
export function placementsAgree(saved: unknown, current: unknown): boolean {
  return (
    !Array.isArray(saved) ||
    !saved.length ||
    (Array.isArray(current) &&
      saved.length === current.length &&
      saved.every((path, i) => path === current[i]))
  );
}

/**
 * A generated part's ID comes from its first placement, possibly the other hand.
 * Older lists and order packets lack the CAD choice. They still need the first
 * placement on this line, or a named body in its own coordinates.
 */
export function fabricationTarget(part: {
  readonly id?: unknown;
  readonly instance_paths?: unknown;
  readonly cad?: unknown;
}): string | undefined {
  if (typeof part.id !== "string" || !part.id.startsWith("custom:")) return;
  const body = part.id.slice("custom:".length);
  const placement = Array.isArray(part.instance_paths) ? part.instance_paths[0] : undefined;
  const target = body.includes("/") ? placement : body;
  if (typeof target !== "string" || !target || target.startsWith("-")) return;
  if (body.includes("/") && !target.includes("/")) return;
  if (part.cad !== undefined) {
    const cad = part.cad;
    if (!cad || typeof cad !== "object" || !("target" in cad) || cad.target !== target) return;
  }
  return target;
}
