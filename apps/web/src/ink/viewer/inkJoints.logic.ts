import {
  evaluateJointDriveExpr,
  jointSpeedOf,
  jointValueOf,
  parseSexp,
  type JointFlags,
  type JointNumbers,
} from "@t3tools/shared/inkJoints";

import type { PartOverride } from "../vendor/ink-viewport.js";
import type {
  InkCoupledJointDescriptor,
  InkEngineStateSummary,
  InkJointDescriptor,
  PartOverrideRecord,
} from "./types";

export {
  advanceSpinningJoints,
  jointSpeedOf,
  jointValueOf,
  type JointFlags,
  type JointNumbers,
} from "@t3tools/shared/inkJoints";

/** Row-major 3x4 rigid transform: `[r00 r01 r02 tx, r10 r11 r12 ty, r20 r21 r22 tz]`. */
export type Mat34 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

const IDENTITY: Mat34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
/** Below this a joint sits at its default: no override, no "modified" dot. */
const VALUE_EPSILON = 1e-9;

function clampTo(value: number, range: readonly [number, number] | null): number {
  if (!range) return value;
  const lo = Math.min(range[0], range[1]);
  const hi = Math.max(range[0], range[1]);
  return Math.min(Math.max(value, lo), hi);
}

/** A bounded joint stays inside its limits; a drive's position is free. */
export function clampJointValue(joint: InkJointDescriptor, value: number): number {
  if (!Number.isFinite(value)) return joint.defaultValue;
  return joint.controlKind === "bounded" ? clampTo(value, joint.limits) : value;
}

export function clampJointSpeed(joint: InkJointDescriptor, speed: number): number {
  if (!Number.isFinite(speed)) return joint.defaultSpeed;
  return clampTo(speed, joint.speedLimits);
}

function compose(a: Mat34, b: Mat34): Mat34 {
  const [a0, a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11] = a;
  const [b0, b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11] = b;
  return [
    a0 * b0 + a1 * b4 + a2 * b8,
    a0 * b1 + a1 * b5 + a2 * b9,
    a0 * b2 + a1 * b6 + a2 * b10,
    a0 * b3 + a1 * b7 + a2 * b11 + a3,
    a4 * b0 + a5 * b4 + a6 * b8,
    a4 * b1 + a5 * b5 + a6 * b9,
    a4 * b2 + a5 * b6 + a6 * b10,
    a4 * b3 + a5 * b7 + a6 * b11 + a7,
    a8 * b0 + a9 * b4 + a10 * b8,
    a8 * b1 + a9 * b5 + a10 * b9,
    a8 * b2 + a9 * b6 + a10 * b10,
    a8 * b3 + a9 * b7 + a10 * b11 + a11,
  ];
}

function unitAxis(axis: readonly [number, number, number]): [number, number, number] | null {
  const length = Math.hypot(axis[0], axis[1], axis[2]);
  if (!Number.isFinite(length) || length <= 0) return null;
  return [axis[0] / length, axis[1] / length, axis[2] / length];
}

interface PhysicalJoint {
  readonly id: string;
  readonly kind: "turn" | "slide";
  readonly worldOrigin: readonly [number, number, number];
  readonly worldAxis: readonly [number, number, number];
  readonly affectedParts: readonly string[];
  readonly parentJointId: string | null;
  readonly delta: number;
}

/** The physical joint's own motion by `delta` from its default, in the default pose's world frame. */
function physicalJointLocalTransform(joint: PhysicalJoint): Mat34 {
  const { delta } = joint;
  const axis = unitAxis(joint.worldAxis);
  if (!axis || Math.abs(delta) <= VALUE_EPSILON) return IDENTITY;
  const [x, y, z] = axis;
  if (joint.kind === "slide") return [1, 0, 0, x * delta, 0, 1, 0, y * delta, 0, 0, 1, z * delta];
  // Rodrigues about the axis through the pivot: T(origin) · R · T(-origin).
  const radians = (delta * Math.PI) / 180;
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  const t = 1 - c;
  const r00 = t * x * x + c;
  const r01 = t * x * y - s * z;
  const r02 = t * x * z + s * y;
  const r10 = t * x * y + s * z;
  const r11 = t * y * y + c;
  const r12 = t * y * z - s * x;
  const r20 = t * x * z - s * y;
  const r21 = t * y * z + s * x;
  const r22 = t * z * z + c;
  const [ox, oy, oz] = joint.worldOrigin;
  return [
    r00,
    r01,
    r02,
    ox - (r00 * ox + r01 * oy + r02 * oz),
    r10,
    r11,
    r12,
    oy - (r10 * ox + r11 * oy + r12 * oz),
    r20,
    r21,
    r22,
    oz - (r20 * ox + r21 * oy + r22 * oz),
  ];
}

/** Each physical joint's ancestors, root first, ending with the joint itself. Cycles stop at the repeat. */
function physicalJointChains(
  byId: ReadonlyMap<string, PhysicalJoint>,
): Map<string, readonly PhysicalJoint[]> {
  const chains = new Map<string, readonly PhysicalJoint[]>();
  for (const joint of byId.values()) {
    const chain: PhysicalJoint[] = [];
    const seen = new Set<string>();
    let current: PhysicalJoint | undefined = joint;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      chain.unshift(current);
      current = current.parentJointId ? byId.get(current.parentJointId) : undefined;
    }
    chains.set(joint.id, chain);
  }
  return chains;
}

function coupledJointDelta(
  coupled: InkCoupledJointDescriptor,
  controlValues: ReadonlyMap<string, number>,
  controlDefaults: ReadonlyMap<string, number>,
  movedControlIds: ReadonlySet<string>,
): number {
  const entries = Object.entries(coupled.paramControlIds);
  if (entries.length === 0) return 0;
  let anyMoved = false;
  for (const [, controlId] of entries) {
    if (movedControlIds.has(controlId)) {
      anyMoved = true;
      break;
    }
  }
  if (!anyMoved) return 0;
  const currentEnv: Record<string, number> = {};
  const defaultEnv: Record<string, number> = {};
  for (const [varName, controlId] of entries) {
    const current = controlValues.get(controlId);
    const home = controlDefaults.get(controlId);
    if (current === undefined || home === undefined) return 0;
    currentEnv[varName] = current;
    defaultEnv[varName] = home;
  }
  const currentVal = evaluateJointDriveExpr(coupled.driveExpr, currentEnv);
  const homeVal = evaluateJointDriveExpr(coupled.driveExpr, defaultEnv);
  if (currentVal === null || homeVal === null) return 0;
  const delta = currentVal - homeVal;
  return Number.isFinite(delta) ? delta : 0;
}

/**
 * Poses each moved joint's parts by its deepest listing physical joint composed with its ancestors,
 * evaluating coupled kinematic formulas (including nonlinear linkages and multi-parameter couplings).
 * Sends `transform` alone (the viewport adds `offset` on top, so both would move a slide twice);
 * without transform support a pure slide falls back to `offset`. Empty when every control is home.
 */
export function computeJointPartOverrides(
  joints: readonly InkJointDescriptor[],
  values: JointNumbers,
  supportsTransformOverrides = true,
): ReadonlyMap<string, PartOverride> {
  const controlValues = new Map<string, number>();
  const controlDefaults = new Map<string, number>();
  const movedControlIds = new Set<string>();
  for (const joint of joints) {
    const val = jointValueOf(joint, values);
    controlValues.set(joint.id, val);
    controlDefaults.set(joint.id, joint.defaultValue);
    if (Math.abs(val - joint.defaultValue) > VALUE_EPSILON) movedControlIds.add(joint.id);
  }
  if (movedControlIds.size === 0) return new Map();

  const physicalById = new Map<string, PhysicalJoint>();
  for (const control of joints) {
    if (control.coupledJoints && control.coupledJoints.length > 0) {
      for (const coupled of control.coupledJoints) {
        if (physicalById.has(coupled.id)) continue;
        physicalById.set(coupled.id, {
          id: coupled.id,
          kind: coupled.kind,
          worldOrigin: coupled.worldOrigin,
          worldAxis: coupled.worldAxis,
          affectedParts: coupled.affectedParts,
          parentJointId: coupled.parentJointId,
          delta: coupledJointDelta(coupled, controlValues, controlDefaults, movedControlIds),
        });
      }
    } else if (!physicalById.has(control.id)) {
      physicalById.set(control.id, {
        id: control.id,
        kind: control.kind,
        worldOrigin: control.worldOrigin,
        worldAxis: control.worldAxis,
        affectedParts: control.affectedParts,
        parentJointId: control.parentJointId,
        delta: (controlValues.get(control.id) ?? control.defaultValue) - control.defaultValue,
      });
    }
  }

  const chains = physicalJointChains(physicalById);
  const owner = new Map<string, { readonly jointId: string; readonly depth: number }>();
  for (const joint of physicalById.values()) {
    const depth = chains.get(joint.id)?.length ?? 1;
    for (const part of joint.affectedParts) {
      const current = owner.get(part);
      if (!current || depth > current.depth) owner.set(part, { jointId: joint.id, depth });
    }
  }
  const poses = new Map<string, PartOverride | null>();
  const poseFor = (jointId: string): PartOverride | null => {
    const cached = poses.get(jointId);
    if (cached !== undefined) return cached;
    const contributing = (chains.get(jointId) ?? []).filter(
      (joint) => Math.abs(joint.delta) > VALUE_EPSILON,
    );
    let pose: PartOverride | null = null;
    if (contributing.length > 0) {
      const matrix = contributing.reduce<Mat34>(
        (total, joint) => compose(total, physicalJointLocalTransform(joint)),
        IDENTITY,
      );
      pose =
        !supportsTransformOverrides && contributing.every((joint) => joint.kind === "slide")
          ? { offset: [matrix[3], matrix[7], matrix[11]] }
          : { transform: [...matrix] };
    }
    poses.set(jointId, pose);
    return pose;
  };
  const entries = [...owner.entries()]
    .map(([part, { jointId, depth }]) => ({ part, depth, pose: poseFor(jointId) }))
    .filter((entry) => entry.pose !== null)
    .toSorted((a, b) => a.depth - b.depth);
  return new Map(entries.map((entry) => [entry.part, entry.pose as PartOverride]));
}

export function inspectionKeep(state?: InkEngineStateSummary | null): readonly string[] {
  if (!state?.ghosting) return [];
  if (state.keepParts?.length) return state.keepParts;
  return state.focus ? [state.focus] : [];
}

/** Resolve whole path components on the displayed scene. An unknown keep must never fade everything. */
function keptPaths(state: InkEngineStateSummary, paths: readonly string[]): Set<string> {
  const keep = inspectionKeep(state);
  const kept = new Set<string>();
  if (!keep.length) return kept;
  const selectors = keep.filter(Boolean).map((key) => `/${key}/`);
  const subsystems = new Set(
    state.parts
      ?.filter((part) => part.subsystem && keep.includes(part.subsystem))
      .map((part) => part.id),
  );
  for (const path of paths) {
    const full = `/${path}/`;
    if (subsystems.has(path) || selectors.some((selector) => full.includes(selector))) {
      kept.add(path);
    }
  }
  return kept;
}

/**
 * The viewport keeps the last override per body. Compose flow ghosting, joint poses and
 * inspection colors and ghosting so replacing any one layer preserves the others.
 */
export function mergePartOverrides(
  visual: PartOverrideRecord | null,
  joints: ReadonlyMap<string, PartOverride>,
  inspection?: InkEngineStateSummary,
  paths?: readonly string[],
): Map<string | number, PartOverride> | null {
  const merged = new Map<string | number, PartOverride>(visual ? Object.entries(visual) : []);
  const everyPart = visual?.["*"];
  for (const [part, pose] of joints) {
    const ownVisual = merged.get(part);
    merged.delete(part);
    merged.set(part, { ...everyPart, ...ownVisual, ...pose });
  }
  // String keys are fuzzy viewport queries. Resolve against the displayed bundle instead:
  // a removed path must never recolor a sibling, and repeated paths can have multiple indices.
  if (inspection && paths) {
    const kept = keptPaths(inspection, paths);
    for (const [index, path] of paths.entries()) {
      const ghost = kept.size > 0 && !kept.has(path);
      const rgb = inspection.partColors?.[path];
      const colored =
        Array.isArray(rgb) &&
        rgb.length === 3 &&
        rgb.every((channel) => Number.isFinite(channel) && channel >= 0 && channel <= 1);
      if (ghost || colored) {
        merged.set(index, {
          ...everyPart,
          ...merged.get(path),
          ...(ghost ? { ghost: true } : {}),
          ...(colored ? { color: [rgb[0], rgb[1], rgb[2]] } : {}),
        });
      }
    }
  }
  return merged.size > 0 ? merged : null;
}

/** Keeps a re-fetched scene's pose: values and speeds of joints that still exist, clamped anew. */
export function carryJointState(
  joints: readonly InkJointDescriptor[],
  values: JointNumbers,
  spins: JointFlags,
  speeds: JointNumbers,
): { values: JointNumbers; spins: JointFlags; speeds: JointNumbers } {
  const nextValues: Record<string, number> = {};
  const nextSpins: Record<string, boolean> = {};
  const nextSpeeds: Record<string, number> = {};
  for (const joint of joints) {
    if (joint.id in values)
      nextValues[joint.id] = clampJointValue(joint, jointValueOf(joint, values));
    if (spins[joint.id] && joint.controlKind === "continuous") nextSpins[joint.id] = true;
    if (joint.id in speeds)
      nextSpeeds[joint.id] = clampJointSpeed(joint, jointSpeedOf(joint, speeds));
  }
  return { values: nextValues, spins: nextSpins, speeds: nextSpeeds };
}

/** Below this a dialed drive speed counts as its default. */
const SPEED_EPSILON = 1e-4;

/** Moved, spinning, or (given `speed`) a drive dialed off its default speed. */
export function isJointModified(
  joint: InkJointDescriptor,
  value: number,
  spinning: boolean,
  speed?: number,
): boolean {
  if (spinning || Math.abs(value - joint.defaultValue) > VALUE_EPSILON) return true;
  return (
    speed !== undefined &&
    joint.controlKind === "continuous" &&
    Math.abs(speed - joint.defaultSpeed) > SPEED_EPSILON
  );
}

export function hasAnyActiveJointOverride(
  joints: readonly InkJointDescriptor[],
  values: JointNumbers,
  spins: JointFlags,
): boolean {
  return joints.some((joint) =>
    isJointModified(joint, jointValueOf(joint, values), Boolean(spins[joint.id])),
  );
}

/** True once the viewport applies `transform` overrides, so turning joints move live in 3D. */
export function viewportSupportsTransformOverrides(viewport: unknown): boolean {
  return (
    typeof viewport === "object" &&
    viewport !== null &&
    (viewport as { supportsTransformOverrides?: unknown }).supportsTransformOverrides === true
  );
}

function stepForRange(range: number): number {
  if (!(range > 0)) return 1;
  if (range >= 100) return 1;
  if (range >= 10) return 0.1;
  return 0.01;
}

function decimalsForStep(step: number): number {
  return step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
}

/** 1 for ranges of 100 and up, 0.1 from 10, else 0.01: crisp without losing precision. */
export function jointSliderStep(joint: InkJointDescriptor): number {
  return joint.limits ? stepForRange(Math.abs(joint.limits[1] - joint.limits[0])) : 1;
}

/** A speed step that moves the readout: whole RPM for fast drives, else by the range like positions. */
export function jointSpeedStep(joint: InkJointDescriptor): number {
  if (!joint.speedLimits) return 1;
  const span = Math.abs(joint.speedLimits[1] - joint.speedLimits[0]);
  return jointSpeedInRpm(joint) ? stepForRange(span / 6) * 6 : stepForRange(span);
}

const MINUS = "\u2212";
const numberFormats = new Map<string, Intl.NumberFormat>();

/**
 * Fixed or capped decimals with a true minus sign; `signDisplay: "negative"` keeps a value that
 * rounds to zero (`-0.004`) from printing `-0`.
 */
function formatNumber(value: number, decimals: number, fixedDecimals: boolean, grouping: boolean) {
  const key = `${decimals}|${fixedDecimals}|${grouping}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat("en-US", {
      maximumFractionDigits: decimals,
      minimumFractionDigits: fixedDecimals ? decimals : 0,
      useGrouping: grouping,
      signDisplay: "negative",
    });
    numberFormats.set(key, format);
  }
  return format.format(value).replace("-", MINUS);
}

/**
 * What a control's numbers are in: its parameter's unit, null for a dimensionless stroke, or for
 * a joint's own control deg (turn) or mm (slide).
 */
function jointValueUnit(joint: InkJointDescriptor): string | null {
  if (joint.unit !== undefined) return joint.unit;
  return joint.kind === "turn" ? "deg" : "mm";
}

/** `42°`, `125 mm`, `0.35` for a bare number, at `decimals` fixed places. */
export function formatUnitValue(unit: string | null, value: number, decimals: number): string {
  const text = formatNumber(value, decimals, true, false);
  return unit === "deg" ? `${text}°` : unit ? `${text} ${unit}` : text;
}

/** `42°`, `125 mm`, `0.35` for a dimensionless stroke, at the slider step's precision. */
export function formatJointValue(joint: InkJointDescriptor, value: number): string {
  return formatUnitValue(jointValueUnit(joint), value, decimalsForStep(jointSliderStep(joint)));
}

/** True for drives fast enough (60 RPM and up) that RPM reads better than degrees per second. */
function jointSpeedInRpm(joint: InkJointDescriptor): boolean {
  if (jointValueUnit(joint) !== "deg" || !joint.speedLimits) return false;
  return Math.max(Math.abs(joint.speedLimits[0]), Math.abs(joint.speedLimits[1])) >= 360;
}

/** `3,000 RPM` for fast drives, else `180 °/s`, `120 mm/s` or `0.5/s`, fine enough to show every step. */
export function formatJointSpeed(joint: InkJointDescriptor, speed: number): string {
  const rpm = jointSpeedInRpm(joint);
  const stepDecimals = decimalsForStep(jointSpeedStep(joint) / (rpm ? 6 : 1));
  const format = (n: number) =>
    formatNumber(n, Math.max(Math.abs(n) < 10 ? 1 : 0, stepDecimals), false, true);
  if (rpm) return `${format(speed / 6)} RPM`;
  const unit = jointValueUnit(joint);
  return `${format(speed)}${unit === "deg" ? " °/s" : unit ? ` ${unit}/s` : "/s"}`;
}

const READOUT_SAMPLES = 128;

/** The longest readout `format` gives anywhere in `[lo, hi]`, in characters. */
export function widestReadout(
  range: readonly [number, number] | null,
  extra: number,
  format: (n: number) => string,
): number {
  const candidates = [extra];
  if (range) {
    const lo = Math.min(range[0], range[1]);
    const hi = Math.max(range[0], range[1]);
    for (let i = 0; i <= READOUT_SAMPLES; i += 1)
      candidates.push(lo + ((hi - lo) * i) / READOUT_SAMPLES);
  }
  return Math.max(...candidates.map((n) => format(n).length));
}

/** A bounded joint's readout width (in `ch`) wide enough for any position, so drags never jostle. */
export function jointReadoutMinCh(joint: InkJointDescriptor): number {
  return widestReadout(joint.limits, joint.defaultValue, (n) => formatJointValue(joint, n));
}

/** A drive's speed readout width (in `ch`) wide enough for any speed it can be dialed to. */
export function driveReadoutMinCh(joint: InkJointDescriptor): number {
  return widestReadout(joint.speedLimits, joint.defaultSpeed, (n) => formatJointSpeed(joint, n));
}

/** Within this share of the track a pointer drag clicks onto a detent. */
const DETENT_FRACTION = 0.015;

/** A pointer drag near a detent (home, zero) lands exactly on it; keyboard steps never snap. */
export function snapJointDragValue(
  value: number,
  min: number,
  max: number,
  targets: readonly number[],
): number {
  const reach = (max - min) * DETENT_FRACTION;
  if (!(reach > 0)) return value;
  let best = value;
  let bestDistance = reach;
  for (const target of targets) {
    if (!(target >= min && target <= max)) continue;
    const distance = Math.abs(value - target);
    if (distance <= bestDistance) {
      best = target;
      bestDistance = distance;
    }
  }
  return best;
}

/** Zero and the default, the drag detents of a track spanning `[min, max]`. */
export function jointDetents(defaultValue: number, min: number, max: number): readonly number[] {
  return min < 0 && max > 0 && defaultValue !== 0 ? [defaultValue, 0] : [defaultValue];
}

/** Where `value` sits along `[lo, hi]`, from 0 to 1. */
export function jointProgress(value: number, lo: number, hi: number): number {
  if (!(hi > lo) || !Number.isFinite(value)) return 0;
  return Math.min(Math.max((value - lo) / (hi - lo), 0), 1);
}

/** A tick this close to either end would hide under the thumb's resting place, so it is dropped. */
const TICK_END_MARGIN = 0.005;

function inTrackTick(value: number, lo: number, hi: number): number | null {
  const min = Math.min(lo, hi);
  const max = Math.max(lo, hi);
  if (!(max > min) || !(value >= min && value <= max)) return null;
  const progress = jointProgress(value, min, max);
  return progress < TICK_END_MARGIN || progress > 1 - TICK_END_MARGIN ? null : progress;
}

/** Where the home tick sits on a bounded joint's track; null without limits or at either end. */
export function defaultValueProgress(joint: InkJointDescriptor): number | null {
  if (!joint.limits) return null;
  return inTrackTick(joint.defaultValue, joint.limits[0], joint.limits[1]);
}

/** Ticks on a drive's speed track: zero when it runs both ways, and its default speed. */
export function driveSpeedTicks(joint: InkJointDescriptor): readonly number[] {
  if (!joint.speedLimits) return [];
  const [lo, hi] = joint.speedLimits;
  return (joint.defaultSpeed === 0 ? [0] : [0, joint.defaultSpeed]).flatMap((value) => {
    const tick = inTrackTick(value, lo, hi);
    return tick === null ? [] : [tick];
  });
}

/**
 * The filled stretch of a slider, as fractions of the track: from the start to the value, or,
 * for a range spanning zero (a reversible drive), outward from zero to the value.
 */
export function rangeFill(value: number, min: number, max: number): { start: number; end: number } {
  const progress = jointProgress(value, min, max);
  if (!(min < 0 && max > 0)) return { start: 0, end: progress };
  const zero = jointProgress(0, min, max);
  return { start: Math.min(zero, progress), end: Math.max(zero, progress) };
}

/** Groups joints by subsystem in first-seen order; a single group when there is only one. */
export function groupJointsBySubsystem(joints: readonly InkJointDescriptor[]): readonly {
  readonly subsystem: string | null;
  readonly joints: readonly InkJointDescriptor[];
}[] {
  const groups = new Map<string | null, InkJointDescriptor[]>();
  for (const joint of joints) {
    const key = joint.subsystem?.trim() || null;
    const group = groups.get(key);
    if (group) group.push(joint);
    else groups.set(key, [joint]);
  }
  return [...groups.entries()].map(([subsystem, members]) => ({ subsystem, joints: members }));
}

function isVec3(value: unknown): value is [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
  );
}

function isRange(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
  );
}

function asCoupledJoint(value: unknown): InkCoupledJointDescriptor | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || !raw.id) return null;
  if (raw.kind !== "turn" && raw.kind !== "slide") return null;
  if (!isVec3(raw.worldOrigin) || !isVec3(raw.worldAxis)) return null;
  if (typeof raw.defaultValue !== "number" || !Number.isFinite(raw.defaultValue)) return null;
  if (typeof raw.driveExpr !== "string" || !raw.driveExpr.trim()) return null;
  if (
    !raw.paramControlIds ||
    typeof raw.paramControlIds !== "object" ||
    Array.isArray(raw.paramControlIds)
  ) {
    return null;
  }
  const paramControlIds: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.paramControlIds as Record<string, unknown>)) {
    if (!k || typeof v !== "string" || !v) return null;
    paramControlIds[k] = v;
  }
  if (Object.keys(paramControlIds).length === 0) return null;
  if (!parseSexp(raw.driveExpr)) return null;
  return {
    id: raw.id,
    kind: raw.kind,
    worldOrigin: raw.worldOrigin,
    worldAxis: raw.worldAxis,
    defaultValue: raw.defaultValue,
    driveExpr: raw.driveExpr,
    paramControlIds,
    affectedParts: Array.isArray(raw.affectedParts)
      ? raw.affectedParts.filter((part): part is string => typeof part === "string" && part !== "")
      : [],
    parentJointId: typeof raw.parentJointId === "string" ? raw.parentJointId : null,
    ...(isRange(raw.speedLimits) ? { speedLimits: raw.speedLimits } : {}),
  };
}

function asJoint(value: unknown): InkJointDescriptor | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || !raw.id) return null;
  if (raw.kind !== "turn" && raw.kind !== "slide") return null;
  if (!isVec3(raw.worldOrigin) || !isVec3(raw.worldAxis)) return null;
  const limits = isRange(raw.limits) ? raw.limits : null;
  const speedLimits = isRange(raw.speedLimits) ? raw.speedLimits : null;
  const controlKind =
    raw.controlKind === "continuous" || raw.controlKind === "bounded"
      ? raw.controlKind
      : speedLimits && !limits
        ? "continuous"
        : "bounded";
  // A bounded joint without limits has no slider to show.
  if (controlKind === "bounded" && !limits) return null;
  let coupledJoints: readonly InkCoupledJointDescriptor[] | undefined;
  if (raw.coupledJoints !== undefined) {
    if (!Array.isArray(raw.coupledJoints) || raw.coupledJoints.length === 0) return null;
    const parsed: InkCoupledJointDescriptor[] = [];
    for (const item of raw.coupledJoints) {
      const entry = asCoupledJoint(item);
      // Fail safe: never silently drop a coupled slave joint and expose an uncoupled control.
      if (!entry) return null;
      parsed.push(entry);
    }
    coupledJoints = parsed;
  }
  const name = typeof raw.name === "string" ? raw.name : raw.id;
  const number = (n: unknown, fallback: number) =>
    typeof n === "number" && Number.isFinite(n) ? n : fallback;
  const base: InkJointDescriptor = {
    id: raw.id,
    // A parameter control's own unit; anything else reads as the joint's deg or mm.
    ...(raw.unit === null || (typeof raw.unit === "string" && raw.unit) ? { unit: raw.unit } : {}),
    name,
    label: typeof raw.label === "string" && raw.label.trim() ? raw.label : name,
    subsystem: typeof raw.subsystem === "string" && raw.subsystem ? raw.subsystem : null,
    kind: raw.kind,
    axis: raw.axis === "x" || raw.axis === "y" || raw.axis === "z" ? raw.axis : "z",
    worldOrigin: raw.worldOrigin,
    worldAxis: raw.worldAxis,
    controlKind,
    defaultValue: number(raw.defaultValue, 0),
    limits,
    speedLimits,
    defaultSpeed: number(raw.defaultSpeed, 0),
    readsT: raw.readsT === true,
    affectedParts: Array.isArray(raw.affectedParts)
      ? raw.affectedParts.filter((part): part is string => typeof part === "string" && part !== "")
      : [],
    parentJointId: typeof raw.parentJointId === "string" ? raw.parentJointId : null,
  };
  return coupledJoints ? { ...base, coupledJoints } : base;
}

/** The joints of a `GET /api/ink/joints` reply, dropping any entry the stage cannot drive. */
export function parseJointsResponse(body: unknown): readonly InkJointDescriptor[] {
  if (!body || typeof body !== "object") return [];
  const reply = body as { ok?: unknown; joints?: unknown };
  if (reply.ok === false || !Array.isArray(reply.joints)) return [];
  return reply.joints.flatMap((joint) => {
    const parsed = asJoint(joint);
    return parsed ? [parsed] : [];
  });
}
