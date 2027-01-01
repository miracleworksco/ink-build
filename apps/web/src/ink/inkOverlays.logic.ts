import { formatStudyDescriptors, type InkStudyDescriptor } from "@t3tools/shared/inkStudies";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../i18n/messages";
import type { InkEngineStateSummary } from "./viewer/types";
import type {
  Colormap,
  ScalarVolume,
  SimOverlay,
  SlicePlane,
  WitnessOverlay,
  WitnessSeverity,
} from "./vendor/ink-viewport.js";

/** `ink-engine`'s `ScalarSummary` (the colorbar range, without the grid). */
export interface InkScalarSummary {
  readonly units: string;
  readonly min: number;
  readonly max: number;
  readonly center?: number | null;
  readonly colormap: Colormap;
  readonly opacity: number;
}

/** `ink-engine`'s `OverlaySummary`: what SSE carries about an overlay. Witnesses stay snake_case. */
export interface InkOverlaySummary {
  readonly id: string;
  readonly title: string;
  readonly visible: boolean;
  readonly scalar?: InkScalarSummary | null;
  readonly vectorCount: number;
  readonly polylineCount: number;
  readonly witnesses?: readonly WitnessOverlay[];
}

export type { InkStudyDescriptor };

/** Read studies from the same project-scoped scene as the overlays, including after an edit. */
export function modelStudies(state: InkEngineStateSummary | null) {
  return state?.fileAbs?.endsWith(".ink") ? formatStudyDescriptors(state.studies) : [];
}

export type InkFlowField = "velocity" | "pressure";

export type InkFlowPresentation = "streamlines" | "slice";

/** The check fields matching needs (a subset of `InkCheckSummary`). */
export interface InkCheckRef {
  readonly name: string;
  readonly status: string;
  readonly part?: string | null;
  readonly subsystem?: string | null;
}

export interface InkWitnessMatch {
  readonly overlayId: string;
  readonly witness: WitnessOverlay;
}

const VERIFY_OVERLAY_PREFIX = "verify:";

const SEVERITY_RANK: Record<WitnessSeverity, number> = { error: 0, warning: 1, info: 2 };

function normalizePart(value: string): string {
  return value.trim().toLowerCase();
}

function lastSegment(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] ?? path;
}

/** 0 = the same part, 1 = one names the other's subtree or leaf, null = unrelated. */
function partMatchTier(query: string, witnessPart: string): number | null {
  const a = normalizePart(query);
  const b = normalizePart(witnessPart);
  if (!a || !b) return null;
  if (a === b) return 0;
  if (a.startsWith(`${b}/`) || b.startsWith(`${a}/`) || lastSegment(a) === lastSegment(b)) {
    return 1;
  }
  return null;
}

function labelMentions(label: string, token: string): boolean {
  const needle = normalizePart(lastSegment(token));
  return needle.length >= 3 && label.toLowerCase().includes(needle);
}

/**
 * The witness a check row points at: the exact part first, then a related part, then the
 * subsystem or a label naming the part; ties go to the more severe witness.
 */
export function findWitnessForCheck(
  check: InkCheckRef,
  overlays: readonly InkOverlaySummary[],
): InkWitnessMatch | null {
  const part = check.part?.trim() || null;
  const subsystem = check.subsystem?.trim() || null;
  if (!part && !subsystem) return null;
  let best: { readonly match: InkWitnessMatch; readonly score: number } | null = null;
  for (const overlay of overlays) {
    for (const witness of overlay.witnesses ?? []) {
      const parts = witness.parts ?? [];
      let tier: number | null = null;
      if (part) {
        for (const candidate of parts) {
          const t = partMatchTier(part, candidate);
          if (t !== null && (tier === null || t < tier)) tier = t;
        }
      }
      if (tier === null && subsystem && parts.some((p) => partMatchTier(subsystem, p) !== null)) {
        tier = 2;
      }
      if (
        tier === null &&
        ((part && labelMentions(witness.label, part)) ||
          (subsystem && labelMentions(witness.label, subsystem)))
      ) {
        tier = 3;
      }
      if (tier === null) continue;
      const score = tier * 10 + (SEVERITY_RANK[witness.severity] ?? 3);
      if (!best || score < best.score) {
        best = { match: { overlayId: overlay.id, witness }, score };
      }
    }
  }
  return best?.match ?? null;
}

function studyForOverlay(
  overlayId: string,
  studies: readonly InkStudyDescriptor[],
): InkStudyDescriptor | null {
  return (
    studies.find(
      (study) =>
        (study.kind === "flow" && overlayId.startsWith(`flow:${study.name}:`)) ||
        (study.kind !== "flow" && overlayId.startsWith(`sim:${study.name}:`)),
    ) ?? null
  );
}

/** Whether `overlays` already holds the solved overlay of `study`. */
export function overlayForStudy(
  study: string,
  overlays: readonly InkOverlaySummary[],
): InkOverlaySummary | null {
  return overlays.find((overlay) => overlay.id.startsWith(`sim:${study}:`)) ?? null;
}

/** Whether `overlays` already holds the solved `velocity` or `pressure` overlay of `flow`. */
export function overlayForFlowField(
  flowName: string,
  field: InkFlowField,
  overlays: readonly InkOverlaySummary[],
): InkOverlaySummary | null {
  const target = `flow:${flowName}:${field}`;
  return overlays.find((overlay) => overlay.id === target) ?? null;
}

function flowOverlayField(overlay: InkOverlaySummary): InkFlowField | null {
  const id = overlay.id.toLowerCase();
  if (!id.startsWith("flow:")) return null;
  if (id.endsWith(":velocity")) return "velocity";
  if (id.endsWith(":pressure")) return "pressure";
  return null;
}

export function isFlowOverlay(overlay: InkOverlaySummary | null | undefined): boolean {
  if (!overlay) return false;
  return overlay.id.toLowerCase().startsWith("flow:");
}

/** Default 3D presentation for a flow field: streamlines in Velocity, section cut-plane in Pressure. */
export function defaultFlowPresentation(overlay: InkOverlaySummary): InkFlowPresentation {
  return flowOverlayField(overlay) === "pressure" ? "slice" : "streamlines";
}

/** Trilinear sample of a scalar volume at a world-space point (mm), ignoring NaN cells. */
function sampleVolumeAt(volume: ScalarVolume, p: readonly [number, number, number]): number | null {
  const [nx, ny, nz] = volume.dims;
  if (!(nx > 0 && ny > 0 && nz > 0)) return null;
  const rx = (p[0] - volume.origin_mm[0]) / volume.step_mm[0] - 0.5;
  const ry = (p[1] - volume.origin_mm[1]) / volume.step_mm[1] - 0.5;
  const rz = (p[2] - volume.origin_mm[2]) / volume.step_mm[2] - 0.5;
  const ux = Math.min(Math.max(rx, 0), Math.max(nx - 1, 0));
  const uy = Math.min(Math.max(ry, 0), Math.max(ny - 1, 0));
  const uz = Math.min(Math.max(rz, 0), Math.max(nz - 1, 0));
  const x0 = Math.floor(ux);
  const y0 = Math.floor(uy);
  const z0 = Math.floor(uz);
  const x1 = Math.min(x0 + 1, nx - 1);
  const y1 = Math.min(y0 + 1, ny - 1);
  const z1 = Math.min(z0 + 1, nz - 1);
  const fx = nx > 1 ? ux - x0 : 0;
  const fy = ny > 1 ? uy - y0 : 0;
  const fz = nz > 1 ? uz - z0 : 0;
  const nxy = nx * ny;
  const vals = volume.values;
  let sumV = 0;
  let sumW = 0;
  for (let dz = 0; dz < 2; dz += 1) {
    const wz = dz === 0 ? 1 - fz : fz;
    const iz = dz === 0 ? z0 : z1;
    for (let dy = 0; dy < 2; dy += 1) {
      const wy = dy === 0 ? 1 - fy : fy;
      const iy = dy === 0 ? y0 : y1;
      for (let dx = 0; dx < 2; dx += 1) {
        const wx = dx === 0 ? 1 - fx : fx;
        const ix = dx === 0 ? x0 : x1;
        const v = vals[ix + nx * iy + nxy * iz];
        if (v !== undefined && Number.isFinite(v)) {
          const w = wx * wy * wz;
          sumV += v * w;
          sumW += w;
        }
      }
    }
  }
  return sumW > 1e-6 ? sumV / sumW : null;
}

/**
 * Prepares a decoded fluid `SimOverlay` for the chosen presentation:
 * - `"slice"`: pure anti-aliased fluid section cut-plane (no 3D tubes fighting the cut plane).
 * - `"streamlines"`: full 3D streamlines; if a pressure overlay stripped per-vertex values for
 *   cut-plane contrast, restores scalar colormap values from the volume so 3D tubes carry data.
 */
export function prepareFluidOverlayForMode(
  overlay: SimOverlay,
  mode: InkFlowPresentation,
): SimOverlay {
  if (!overlay.scalar?.fluid) return overlay;
  if (mode === "slice") {
    return { ...overlay, polylines: [] };
  }
  const scalar = overlay.scalar;
  const volume = scalar.volume;
  const polylines = overlay.polylines ?? [];
  if (!volume || polylines.length === 0) return overlay;
  const needsColoring = polylines.some(
    (line) => !line.values || line.values.length !== line.points_mm.length,
  );
  if (!needsColoring) return overlay;
  const fallback = 0.5 * (scalar.min + scalar.max);
  return {
    ...overlay,
    polylines: polylines.map((line) => {
      if (line.values && line.values.length === line.points_mm.length) return line;
      const values = line.points_mm.map((pt) => sampleVolumeAt(volume, pt) ?? fallback);
      return {
        ...line,
        values,
        colormap: scalar.colormap,
        min: scalar.min,
        max: scalar.max,
        radius_mm: Math.max((line.radius_mm ?? 0.1) * 1.35, 0.1),
      };
    }),
  };
}

/** Auto-pick a clean midplane through a fluid volume's thinnest axis facing the default iso camera. */
export function computeAutoSlicePlane(volume: ScalarVolume | null | undefined): SlicePlane | null {
  if (!volume) return null;
  const [ox, oy, oz] = volume.origin_mm;
  const [sx, sy, sz] = volume.step_mm;
  const [dx, dy, dz] = volume.dims;
  if (
    !(dx > 0 && dy > 0 && dz > 0) ||
    ![ox, oy, oz, sx, sy, sz, dx, dy, dz].every((n) => Number.isFinite(n))
  ) {
    return null;
  }
  const ex = dx * sx;
  const ey = dy * sy;
  const ez = dz * sz;
  const origin: [number, number, number] = [ox + 0.5 * ex, oy + 0.5 * ey, oz + 0.5 * ez];
  // Prefer horizontal Z midplane (facing +Z toward the top-iso camera) whenever Z is thinnest or near-tied.
  if (ez <= ey * 1.05 && ez <= ex * 1.05) {
    return { origin, normal: [0, 0, -1] };
  }
  if (ey <= ex * 1.05) {
    return { origin, normal: [0, 1, 0] };
  }
  return { origin, normal: [-1, 0, 0] };
}

export function verifyOverlay(overlays: readonly InkOverlaySummary[]): InkOverlaySummary | null {
  return overlays.find((overlay) => overlay.id.startsWith(VERIFY_OVERLAY_PREFIX)) ?? null;
}

const MAX_LABEL_LENGTH = 24;

const KIND_LABELS = {
  verify: msg("Verify"),
  thermal: msg("Thermal"),
  stress: msg("Stress"),
  flow: msg("Flow"),
  flowVelocity: msg("Flow (Velocity)"),
  flowPressure: msg("Flow (Pressure)"),
  velocity: msg("Velocity"),
  pressure: msg("Pressure"),
};

function middleEllipsis(text: string, budget: number): string {
  if (text.length <= budget) return text;
  if (budget <= 1) return "…";
  const head = Math.ceil((budget - 1) / 2);
  const tail = budget - 1 - head;
  return tail > 0 ? `${text.slice(0, head)}…${text.slice(-tail)}` : `${text.slice(0, head)}…`;
}

/**
 * Shortens every sibling flow suffix to fit `budget` while guaranteeing every distinct suffix
 * maps to a distinct label: drops global shared namespace prefixes, middle-ellipsizes long
 * names to preserve both leading namespace and leaf, and disambiguates any remaining collisions.
 */
function shortenFlowSuffixes(
  allFlowSuffixes: readonly string[],
  budget: number,
): ReadonlyMap<string, string> {
  const unique = [...new Set(allFlowSuffixes)];
  const result = new Map<string, string>();
  if (unique.length === 0) return result;
  if (unique.length === 1) {
    result.set(unique[0]!, middleEllipsis(unique[0]!, budget));
    return result;
  }

  // Drop leading dotted segments shared by every flow (e.g. `Imported.manifold.`).
  const split = unique.map((s) => s.split("."));
  let sharedDots = 0;
  const firstSegs = split[0]!;
  while (
    sharedDots < firstSegs.length - 1 &&
    split.every(
      (segs) => segs.length - 1 > sharedDots && segs[sharedDots] === firstSegs[sharedDots],
    )
  ) {
    sharedDots += 1;
  }

  const shortened = unique.map((raw, idx) => {
    const base = sharedDots > 0 ? `…${split[idx]!.slice(sharedDots).join(".")}` : raw;
    return { raw, base, label: middleEllipsis(base, budget) };
  });

  // Resolve any remaining collisions across distinct suffixes.
  const buckets = new Map<string, typeof shortened>();
  for (const item of shortened) {
    const group = buckets.get(item.label);
    if (group) group.push(item);
    else buckets.set(item.label, [item]);
  }
  const used = new Set<string>();
  // Reserve all singleton labels first so resolving an earlier collision cannot steal a later one.
  for (const group of buckets.values()) {
    if (group.length === 1) {
      used.add(group[0]!.label);
      result.set(group[0]!.raw, group[0]!.label);
    }
  }
  for (const group of buckets.values()) {
    if (group.length === 1) continue;
    // Find first index where the colliding entries diverge and build a window around it.
    let diffAt = 0;
    const ref = group[0]!.base;
    while (diffAt < ref.length && group.every((item) => item.base[diffAt] === ref[diffAt])) {
      diffAt += 1;
    }
    const localUsed = new Set<string>();
    for (const [index, item] of group.entries()) {
      const start = Math.max(0, diffAt - 2);
      const focused = start > 0 ? `…${item.base.slice(start)}` : item.base;
      let candidate =
        focused.length <= budget ? focused : `${focused.slice(0, Math.max(1, budget - 1))}…`;
      if (used.has(candidate) || localUsed.has(candidate)) {
        let n = index + 1;
        do {
          const tag = ` #${n}`;
          const headRoom = Math.max(1, budget - tag.length);
          candidate = `${middleEllipsis(item.base, headRoom)}${tag}`;
          n += 1;
        } while (used.has(candidate) || localUsed.has(candidate));
      }
      localUsed.add(candidate);
      used.add(candidate);
      result.set(item.raw, candidate);
    }
  }
  return result;
}

function flowFieldLabel(
  study: InkStudyDescriptor | null,
  field: InkFlowField,
  studies: readonly InkStudyDescriptor[],
  resolve: MessageResolver,
): string {
  const suffix = study?.label?.startsWith("Flow · ") ? study.label.slice("Flow · ".length) : null;
  if (suffix) {
    const fieldName =
      field === "pressure" ? resolve(KIND_LABELS.pressure) : resolve(KIND_LABELS.velocity);
    const fieldTail = ` · ${fieldName}`;
    const budget = Math.max(2, MAX_LABEL_LENGTH - fieldTail.length);
    const allFlowSuffixes = studies.flatMap((entry) =>
      entry.kind === "flow" && entry.label.startsWith("Flow · ")
        ? [entry.label.slice("Flow · ".length)]
        : [],
    );
    if (allFlowSuffixes.every((entry) => entry.length <= budget) && suffix.length <= budget) {
      return `${suffix}${fieldTail}`;
    }
    const map = shortenFlowSuffixes(allFlowSuffixes, budget);
    return `${map.get(suffix) ?? middleEllipsis(suffix, budget)}${fieldTail}`;
  }
  return field === "pressure"
    ? resolve(KIND_LABELS.flowPressure)
    : resolve(KIND_LABELS.flowVelocity);
}

function studyLabel(study: InkStudyDescriptor, resolve: MessageResolver): string {
  // We label a lone study of a kind by the kind alone ("Thermal"); that one we translate.
  if (study.kind === "thermal" && (!study.label || study.label === "Thermal")) {
    return resolve(KIND_LABELS.thermal);
  }
  if (study.kind === "stress" && (!study.label || study.label === "Stress")) {
    return resolve(KIND_LABELS.stress);
  }
  if (study.kind === "flow" && (!study.label || study.label === "Flow")) {
    return resolve(KIND_LABELS.flow);
  }
  return study.label || study.name;
}

/** A short human label: `Verify`, `Thermal`, `Stress`, `Flow (Velocity)`, `Flow (Pressure)`, or the overlay's own title. */
export function overlayDisplayLabel(
  item: InkOverlaySummary | InkStudyDescriptor,
  studies: readonly InkStudyDescriptor[] = [],
  resolve: MessageResolver = m,
): string {
  if ("kind" in item) return studyLabel(item, resolve);
  const study = studyForOverlay(item.id, studies);
  const flowField = flowOverlayField(item);
  if (flowField) return flowFieldLabel(study, flowField, studies, resolve);
  if (study) return studyLabel(study, resolve);
  const id = item.id.toLowerCase();
  const title = item.title.trim();
  const lowerTitle = title.toLowerCase();
  if (id.startsWith(VERIFY_OVERLAY_PREFIX)) return resolve(KIND_LABELS.verify);
  if (id.endsWith(":temperature") || lowerTitle === "temperature") {
    return resolve(KIND_LABELS.thermal);
  }
  if (
    id.endsWith(":von-mises") ||
    lowerTitle.includes("von mises") ||
    lowerTitle.includes("stress")
  ) {
    return resolve(KIND_LABELS.stress);
  }
  if (id.startsWith("flow:") || /\b(velocity|speed|pressure)\b/.test(lowerTitle)) {
    return resolve(KIND_LABELS.flow);
  }
  if (!title) return item.id;
  return title.length > MAX_LABEL_LENGTH ? `${title.slice(0, MAX_LABEL_LENGTH - 1)}…` : title;
}

function formatReadoutNumber(value: number, span: number): string {
  const decimals = span >= 10 ? 0 : span >= 1 ? 1 : 2;
  const text =
    Math.abs(value) < 0.5 * 10 ** -decimals ? (0).toFixed(decimals) : value.toFixed(decimals);
  return text.startsWith("-") ? `\u2212${text.slice(1)}` : text;
}

/** The active overlay reports its scalar range or the number of 3D witnesses. */
export function overlayReadout(
  overlay: InkOverlaySummary,
  resolve: MessageResolver = m,
): string | null {
  const scalar = overlay.scalar;
  if (scalar && Number.isFinite(scalar.min) && Number.isFinite(scalar.max)) {
    const span = Math.abs(scalar.max - scalar.min);
    const range = [
      formatReadoutNumber(scalar.min, span),
      formatReadoutNumber(scalar.max, span),
    ].join("\u2013");
    return scalar.units ? `${range} ${scalar.units}` : range;
  }
  const count = overlay.witnesses?.length ?? 0;
  if (count === 1) return resolve(msg("1 witness"));
  if (count > 1 || overlay.id.startsWith(VERIFY_OVERLAY_PREFIX)) {
    return resolve(msg`${{ count }} witnesses`);
  }
  return null;
}

export type InkOverlayChoice =
  | { readonly kind: "none" }
  | { readonly kind: "overlay"; readonly id: string }
  | { readonly kind: "study"; readonly name: string }
  | { readonly kind: "flow"; readonly name: string; readonly field: InkFlowField }
  | { readonly kind: "verify" };

export interface InkOverlayOption {
  readonly key: string;
  /** Shared by a study's unsolved row and the overlay it solves into, so focus can follow it. */
  readonly rowId: string;
  readonly label: string;
  readonly choice: InkOverlayChoice;
  /** The loaded overlay behind this option, when there is one. */
  readonly overlay: InkOverlaySummary | null;
}

const FLOW_FIELDS: readonly InkFlowField[] = ["velocity", "pressure"];

/** An overlay row's identity: the study or flow field it solved, else the overlay itself. */
function overlayRowId(overlay: InkOverlaySummary, studies: readonly InkStudyDescriptor[]): string {
  if (overlay.id.startsWith(VERIFY_OVERLAY_PREFIX)) return "verify";
  const study = studyForOverlay(overlay.id, studies);
  if (!study) return `overlay:${overlay.id}`;
  if (study.kind !== "flow") return `study:${study.name}`;
  const field = flowOverlayField(overlay);
  return field ? `flow:${study.name}:${field}` : `overlay:${overlay.id}`;
}

/** Loaded overlays first (in engine order), then studies/flows not yet solved. */
export function overlaySwitcherOptions(
  overlays: readonly InkOverlaySummary[],
  studies: readonly InkStudyDescriptor[],
  resolve: MessageResolver = m,
  modelOpen = false,
): InkOverlayOption[] {
  const options: InkOverlayOption[] = overlays.map((overlay) => ({
    key: `overlay:${overlay.id}`,
    rowId: overlayRowId(overlay, studies),
    label: overlayDisplayLabel(overlay, studies, resolve),
    choice: { kind: "overlay", id: overlay.id },
    overlay,
  }));
  for (const study of studies) {
    if (study.kind === "flow") {
      for (const field of FLOW_FIELDS) {
        if (overlayForFlowField(study.name, field, overlays)) continue;
        options.push({
          key: `flow:${study.name}:${field}`,
          rowId: `flow:${study.name}:${field}`,
          label: flowFieldLabel(study, field, studies, resolve),
          choice: { kind: "flow", name: study.name, field },
          overlay: null,
        });
      }
      continue;
    }
    if (overlayForStudy(study.name, overlays)) continue;
    options.push({
      key: `study:${study.name}`,
      rowId: `study:${study.name}`,
      label: overlayDisplayLabel(study, studies, resolve),
      choice: { kind: "study", name: study.name },
      overlay: null,
    });
  }
  if (modelOpen && !verifyOverlay(overlays)) {
    options.push({
      key: "verify",
      rowId: "verify",
      label: resolve(KIND_LABELS.verify),
      choice: { kind: "verify" },
      overlay: null,
    });
  }
  return options;
}

/** Engine visibility is metadata. Only a local inspection can select a layer. */
export type InkOverlaySelection = string | null;

export function activeOverlayIds(
  overlays: readonly InkOverlaySummary[],
  selection: InkOverlaySelection,
): string[] {
  return selection !== null && overlays.some((o) => o.id === selection) ? [selection] : [];
}

/** Cache key for a decoded overlay: changes whenever the payload behind the summary changes. */
export function overlaySignature(summary: InkOverlaySummary): string {
  const scalar = summary.scalar
    ? [
        summary.scalar.units,
        summary.scalar.min,
        summary.scalar.max,
        summary.scalar.center ?? "",
        summary.scalar.colormap,
        summary.scalar.opacity,
      ].join(",")
    : "";
  const witnesses = (summary.witnesses ?? [])
    .map((w) => `${w.id}:${w.severity}:${w.radius_mm}:${JSON.stringify(w.geometry)}`)
    .join(";");
  return [
    summary.id,
    summary.title,
    summary.visible ? 1 : 0,
    scalar,
    summary.vectorCount,
    summary.polylineCount,
    witnesses,
  ].join("|");
}

/** Identifies one check row (and its busy state) across SSE ticks. */
export function inkCheckKey(check: InkCheckRef & { readonly detail?: string }): string {
  return `${check.name}:${check.part ?? ""}:${check.detail ?? ""}`;
}
