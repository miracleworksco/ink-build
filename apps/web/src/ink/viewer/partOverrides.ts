import type { PartOverride, ViewportHandle } from "../vendor/ink-viewport.js";
import type { InkEngineStateSummary } from "./types";

type Offset = [number, number, number];

/**
 * Everything that can change how a part is drawn, one named layer each. No layer writes over
 * another: `composePartOverrides` is the only place they meet. Every key here is also a viewer
 * mode (`viewerModes.ts`), so a layer cannot be added without a label and a way out of it.
 */
export interface OverrideLayers {
  /** A flow drawn as streamlines sees through its housing. */
  readonly overlay: boolean;
  /** Joint poses keyed by part path, parents before children so a child's pose wins. */
  readonly pose: ReadonlyMap<string, PartOverride>;
  readonly agent: AgentHighlight | null;
  /** Instances of the part open in Parts. */
  readonly inspect: readonly number[] | null;
  /** Instances the user isolated. */
  readonly isolate: readonly number[] | null;
  readonly hidden: readonly number[];
  readonly explode: ReadonlyMap<number, Offset> | null;
}

/** What an engine state says of the agent's fade and colors. */
export type AgentHighlight = Pick<
  InkEngineStateSummary,
  "ghosting" | "keepParts" | "focus" | "parts" | "partColors"
>;

export function agentKeep(state?: AgentHighlight | null): readonly string[] {
  if (!state?.ghosting) return [];
  if (state.keepParts?.length) return state.keepParts;
  return state.focus ? [state.focus] : [];
}

/** True while the agent has faded or painted the model. */
export function agentHighlights(state?: AgentHighlight | null): boolean {
  return agentKeep(state).length > 0 || Object.keys(state?.partColors ?? {}).length > 0;
}

/** Resolve whole path components on the displayed scene, never the viewport's fuzzy queries. */
function keptInstances(state: AgentHighlight | null, paths: readonly string[]): number[] {
  const keep = agentKeep(state);
  const selectors = keep.filter(Boolean).map((key) => `/${key}/`);
  const subsystems = new Set(
    state?.parts
      ?.filter((part) => part.subsystem && keep.includes(part.subsystem))
      .map((part) => part.id),
  );
  return paths.flatMap((path, index) =>
    subsystems.has(path) || selectors.some((selector) => `/${path}/`.includes(selector))
      ? [index]
      : [],
  );
}

function agentColor(state: AgentHighlight | null, path: string): Offset | null {
  const rgb = state?.partColors?.[path];
  return Array.isArray(rgb) &&
    rgb.length === 3 &&
    rgb.every((channel) => Number.isFinite(channel) && channel >= 0 && channel <= 1)
    ? [rgb[0], rgb[1], rgb[2]]
    : null;
}

/**
 * One override map from every layer, or null for the plain model. In the viewport an instance's
 * entry replaces the text entries that match it, so it carries those too.
 */
export function composePartOverrides(
  layers: OverrideLayers,
  player: Pick<ViewportHandle["player"], "getInstancePaths" | "matchParts">,
  context: "shell" | "full" = "full",
): Map<string | number, PartOverride> | null {
  const housing: PartOverride | null = layers.overlay ? { ghost: true } : null;
  const merged = new Map<string | number, PartOverride>(housing ? [["*", housing]] : []);
  for (const [part, pose] of layers.pose) merged.set(part, { ...housing, ...pose });

  const { inspect, isolate, explode } = layers;
  const agent = agentHighlights(layers.agent) ? layers.agent : null;
  if (agent || inspect || isolate || layers.hidden.length || explode) {
    const paths = player.getInstancePaths();
    const text = [...merged];
    const matches = new Map<string | number, ReadonlySet<number>>();
    const matched = (key: string | number, index: number) => {
      if (key === "*" || key === paths[index]) return true;
      let hit = matches.get(key);
      if (!hit) matches.set(key, (hit = new Set(player.matchParts(String(key)))));
      return hit.has(index);
    };
    const hidden = new Set(layers.hidden);
    const onScreen = (instances: readonly number[] | null) => {
      const shown = new Set(instances?.filter((index) => !hidden.has(index)));
      return shown.size > 0 ? shown : null;
    };
    // A look whose own parts are hidden or gone fades nothing, and the user's look overrules the
    // agent's and a flow's, so layers never ghost the whole model between them.
    const kept = onScreen(keptInstances(agent, paths));
    const focus = onScreen(isolate) ?? onScreen(inspect);
    for (const [index, path] of paths.entries()) {
      const own: PartOverride = {};
      const color = agentColor(agent, path);
      if (color) own.color = color;
      if (focus) {
        own.ghost = !focus.has(index);
        if (own.ghost && context === "shell") own.shellContext = true;
      } else if (kept && !kept.has(index)) own.ghost = true;
      if (hidden.has(index)) own.hidden = true;
      // The viewport adds `offset` after a joint's `transform`, so a posed part stays posed.
      const offset = explode?.get(index);
      if (offset) own.offset = offset;
      if (Object.keys(own).length === 0) continue;
      const below = text.flatMap(([key, override]) => (matched(key, index) ? [override] : []));
      merged.set(index, Object.assign({}, ...below, own) as PartOverride);
    }
  }
  return merged.size > 0 ? merged : null;
}
