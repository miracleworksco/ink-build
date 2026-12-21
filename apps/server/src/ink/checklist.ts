// oxlint-disable effecttsgo/node-builtin-import -- Userdata files are keyed by project.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { readPrivate, savePrivate } from "./printersStore.ts";
import { isRecord } from "./inkUtil.ts";

/**
 * Each project's build checklist: where each part stands, keyed by the Parts panel's part id.
 * Nothing stored means still to do. The Parts panel also records which parts the project has, so
 * bots can count progress and find parts by name.
 */
const CHECKLIST_STATES = ["ordered", "printed", "onHand"] as const;
export type ChecklistState = (typeof CHECKLIST_STATES)[number];

export interface ChecklistPart {
  readonly key: string;
  readonly name: string;
  readonly vendor: string | null;
  readonly quantity: number;
  readonly printable: boolean;
}

const MAX_KEY = 512;
const MAX_PARTS = 2000;

function files(base: string, project: string) {
  const stem = NodePath.join(
    base,
    "ink",
    "checklists",
    NodeCrypto.createHash("sha256").update(project).digest("hex"),
  );
  return { states: stem + ".json", parts: stem + ".parts.json" };
}

function isState(value: unknown): value is ChecklistState {
  return CHECKLIST_STATES.includes(value as ChecklistState);
}

export function readChecklistStates(base: string, project: string): Map<string, ChecklistState> {
  const rows = readPrivate(files(base, project).states);
  if (!Array.isArray(rows)) throw Error();
  const entries = new Map<string, ChecklistState>();
  for (const row of rows)
    if (isRecord(row) && typeof row.part === "string" && isState(row.state))
      entries.set(row.part, row.state);
  return entries;
}

/** Sets or clears (null) several parts at once and returns every stored state. */
export function writeChecklistStates(
  base: string,
  project: string,
  updates: ReadonlyArray<{ readonly part: string; readonly state: ChecklistState | null }>,
): Map<string, ChecklistState> {
  const entries = readChecklistStates(base, project);
  for (const { part, state } of updates) {
    if (!part || part.length > MAX_KEY) throw Error();
    if (state === null) entries.delete(part);
    else entries.set(part, state);
  }
  savePrivate(
    files(base, project).states,
    Array.from(entries, ([part, state]) => ({ part, state })),
  );
  return entries;
}

/** The parts the Parts panel last listed for this project, or null before it has. */
export function readChecklistParts(base: string, project: string): ChecklistPart[] | null {
  const file = files(base, project).parts;
  if (!NodeFS.existsSync(file)) return null;
  const rows = readPrivate(file);
  if (!Array.isArray(rows)) return null;
  return rows.flatMap((row) => {
    const part = parseChecklistPart(row);
    return part ? [part] : [];
  });
}

function parseChecklistPart(row: unknown): ChecklistPart | null {
  if (!isRecord(row)) return null;
  const { key, name, vendor, quantity, printable } = row;
  if (typeof key !== "string" || !key || key.length > MAX_KEY) return null;
  if (typeof name !== "string" || !name.trim()) return null;
  return {
    key,
    name: name.trim().slice(0, 200),
    vendor: typeof vendor === "string" && vendor.trim() ? vendor.trim().slice(0, 80) : null,
    quantity:
      typeof quantity === "number" && Number.isFinite(quantity) && quantity > 0
        ? Math.round(quantity)
        : 1,
    printable: printable === true,
  };
}

/** Records the project's current parts. Returns false when nothing changed. */
export function writeChecklistParts(base: string, project: string, value: unknown): boolean {
  if (!Array.isArray(value) || value.length > MAX_PARTS) throw Error();
  const parts = new Map<string, ChecklistPart>();
  for (const row of value) {
    const part = parseChecklistPart(row);
    if (!part) throw Error();
    parts.set(part.key, part);
  }
  const next = [...parts.values()];
  const file = files(base, project).parts;
  if (JSON.stringify(readPrivate(file)) === JSON.stringify(next)) return false;
  savePrivate(file, next);
  return true;
}

/** The Parts panel's own request: read one part's state, or set it (null clears). */
export function checklist(base: string, project: string, part: unknown, state?: unknown) {
  if (typeof part !== "string" || !part || part.length > MAX_KEY) throw Error();
  if (state !== undefined) {
    if (state !== null && !isState(state)) throw Error();
    return { state: writeChecklistStates(base, project, [{ part, state }]).get(part) ?? null };
  }
  return { state: readChecklistStates(base, project).get(part) ?? null };
}

export interface ChecklistProgress {
  /** Printed or on hand. */
  readonly ready: number;
  /** Ordered and not yet here. */
  readonly ordered: number;
  /** Every listed part, or null before the Parts panel has listed them. */
  readonly total: number | null;
}

export function checklistProgress(base: string, project: string): ChecklistProgress {
  return progressOf(readChecklistStates(base, project), readChecklistParts(base, project));
}

export function progressOf(
  states: ReadonlyMap<string, ChecklistState>,
  parts: readonly ChecklistPart[] | null,
): ChecklistProgress {
  const counted = parts
    ? parts.flatMap((part) => {
        const state = states.get(part.key);
        return state ? [state] : [];
      })
    : [...states.values()];
  return {
    ready: counted.filter((state) => state !== "ordered").length,
    ordered: counted.filter((state) => state === "ordered").length,
    total: parts?.length ?? null,
  };
}
