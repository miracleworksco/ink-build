type StudyKind = "thermal" | "stress" | "flow" | "sim";

export interface EngineStudyEntry {
  readonly name: string;
  readonly kind: StudyKind;
}

export interface InkStudyDescriptor extends EngineStudyEntry {
  readonly label: string;
}

export const VALID_STUDY = /^[^\s()";]{1,128}$/;
const KIND_LABELS: Record<StudyKind, string | null> = {
  thermal: "Thermal",
  stress: "Stress",
  flow: "Flow",
  sim: null,
};

export function isEngineStudy(entry: unknown): entry is EngineStudyEntry {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "name" in entry &&
    typeof entry.name === "string" &&
    VALID_STUDY.test(entry.name) &&
    "kind" in entry &&
    typeof entry.kind === "string" &&
    Object.hasOwn(KIND_LABELS, entry.kind)
  );
}

function humanizeName(name: string): string {
  const spaced = name.replace(/[-_]+/g, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : name;
}

/**
 * Switcher entries for the engine's studies, in its order: one per `(study|flow, name)`, labelled
 * by kind, with the name added when several share a kind. Colliding humanized names fall back to
 * the raw name so distinct entries never share a label.
 */
export function formatStudyDescriptors(studies: unknown): InkStudyDescriptor[] {
  if (!Array.isArray(studies) || studies.length === 0) return [];
  const seen = new Set<string>();
  const unique = studies.filter((entry: unknown): entry is EngineStudyEntry => {
    if (!isEngineStudy(entry)) return false;
    const { name, kind } = entry;
    const key = `${kind === "flow" ? "flow" : "study"}:${name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const kindCounts = new Map<StudyKind, number>();
  for (const study of unique) kindCounts.set(study.kind, (kindCounts.get(study.kind) ?? 0) + 1);
  const draft = unique.map(({ name, kind }) => {
    const kindLabel = KIND_LABELS[kind];
    const multi = (kindCounts.get(kind) ?? 0) > 1;
    const label = !kindLabel
      ? humanizeName(name)
      : multi
        ? `${kindLabel} · ${humanizeName(name)}`
        : kindLabel;
    return { name, kind, kindLabel, multi, label };
  });
  const labelCounts = new Map<string, number>();
  for (const entry of draft) {
    labelCounts.set(entry.label, (labelCounts.get(entry.label) ?? 0) + 1);
  }
  return draft.map(({ name, kind, kindLabel, label }) => {
    if ((labelCounts.get(label) ?? 0) <= 1) return { name, kind, label };
    const disambiguated = !kindLabel ? name : `${kindLabel} · ${name}`;
    return { name, kind, label: disambiguated };
  });
}
