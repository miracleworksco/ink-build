import type { ViewportHandle } from "./vendor/ink-viewport.js";
import type { InkSelectionSummary } from "./viewer/types";

export function animateCamera(): boolean {
  return (
    typeof window === "undefined" || !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Expands a BOM instance path into viewport match candidates. `ink bom` collapses multi-body
 * sub-assemblies into shorthand like `root/gimbal/yoke/tilt/(stator rotor)`, which the viewport
 * matches via the parent prefix `root/gimbal/yoke/tilt` (selecting both stator and rotor).
 */
export function focusQueryCandidates(query: string): readonly string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const candidates = [trimmed];
  const groupMatch = /^(.*)\/\(([^)]+)\)$/.exec(trimmed);
  if (groupMatch) {
    const parent = groupMatch[1]?.trim() ?? "";
    const firstChild = groupMatch[2]?.trim().split(/\s+/)[0] ?? "";
    if (parent && !candidates.includes(parent)) candidates.push(parent);
    if (parent && firstChild) {
      const childPath = `${parent}/${firstChild}`;
      if (!candidates.includes(childPath)) candidates.push(childPath);
    }
  }
  return candidates;
}

type PartLookup = Pick<ViewportHandle["player"], "getInstancePaths" | "matchParts">;

/** Whole path components, as in the viewport's first pass, without its substring fallback. */
export function matchesPlacement(candidate: string, picked: string): boolean {
  const path = picked.trim().toLowerCase();
  const key = candidate.toLowerCase();
  return path === key || path.startsWith(`${key}/`) || path.endsWith(`/${key}`);
}

/** What `query` names on the scene on screen: the lookup that found it, and its instances. */
export function resolvePart(player: PartLookup, query: string, match?: "placement") {
  const paths = match === "placement" ? player.getInstancePaths() : null;
  for (const candidate of focusQueryCandidates(query)) {
    if (candidate === "*") continue;
    const instances = paths
      ? paths.flatMap((path, i) => (matchesPlacement(candidate, path) ? [i] : []))
      : player.matchParts(candidate);
    if (instances.length) return { candidate, instances };
  }
  return null;
}

/** Each name's instances on screen, through the same lookups Show in 3D uses. */
export function resolveParts(player: PartLookup, queries: readonly string[]) {
  const paths = player.getInstancePaths();
  const found: (InkSelectionSummary & { readonly instance: number })[] = [];
  const unmatched: string[] = [];
  const seen = new Set<number>();
  for (const query of queries) {
    const matches = resolvePart(player, query)?.instances ?? [];
    if (!matches.length) unmatched.push(query);
    for (const index of matches) {
      if (seen.has(index) || paths[index] === undefined) continue;
      seen.add(index);
      found.push({ part: paths[index], instance: index, point: null });
    }
  }
  return { found, unmatched };
}

/** `shown`: framed and selected. `missing`: the scene on screen has no geometry for it. */
export type ShowPartOutcome = "shown" | "missing" | "pending";

/**
 * Show in 3D: reveals the stage, then frames and highlights the part. `select` records the
 * selection (the pill, and the engine, whose next state event would otherwise clear it); it runs
 * only when the viewport found the part, and a miss leaves the current selection alone. Before a
 * scene is on screen the answer is `pending`, since the part may well be in the model on its way.
 */
export function showPartInStage(
  query: string,
  viewport: Pick<ViewportHandle, "selectPart" | "focusPart"> | null,
  sceneLoaded: boolean,
  hooks: { readonly reveal: () => void; readonly select: (part: string) => void },
): ShowPartOutcome {
  hooks.reveal();
  if (!viewport || !sceneLoaded) return "pending";
  for (const candidate of focusQueryCandidates(query)) {
    // focusPart moves nothing on a miss; selectPart would clear the current highlight.
    if (!viewport.focusPart(candidate, animateCamera())) continue;
    if (viewport.selectPart(candidate).length === 0) continue;
    hooks.select(candidate);
    return "shown";
  }
  return "missing";
}
