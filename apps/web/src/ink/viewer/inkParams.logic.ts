import type { InkParamDescriptor, InkParamSource, JointNumbers } from "@t3tools/shared/inkJoints";

import type { SweepDto } from "../vendor/engine-dto";
import { formatUnitValue, widestReadout } from "./inkJoints.logic";
import type { InkEngineStateSummary } from "./types";

export type { InkParamDescriptor };

/** Below this a parameter sits at the file's value. */
const VALUE_EPSILON = 1e-9;

/**
 * A parameter the engine sweeps as the timeline (`state.sweep`): at moment `u` of `[0, 1]` it is
 * `lo * (1 - u) + hi * u`. `t` is the file's own time, held while the sweep lasts.
 */
export type InkParamSweepAxis = Readonly<SweepDto>;

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The values the engine previews (`state.params`); empty means the file's own. */
export function engineParamValues(
  state: Pick<InkEngineStateSummary, "params"> | null | undefined,
): JointNumbers {
  const values = state?.params;
  return values && Object.keys(values).length > 0 ? values : NO_VALUES;
}

const NO_VALUES: JointNumbers = {};

function readSource(value: unknown): InkParamSource | null {
  if (!isRecord(value)) return null;
  const { file, line, col, text } = value;
  return typeof file === "string" &&
    Number.isInteger(line) &&
    Number.isInteger(col) &&
    typeof text === "string"
    ? { file, line: line as number, col: col as number, text }
    : null;
}

function asParam(raw: unknown): InkParamDescriptor | null {
  if (!isRecord(raw) || typeof raw.name !== "string" || !raw.name) return null;
  if (raw.live !== "sweep" && raw.live !== "rebuild") return null;
  if (!finite(raw.defaultValue) || !Array.isArray(raw.limits) || raw.limits.length !== 2)
    return null;
  const [lo, hi] = raw.limits as unknown[];
  if (!finite(lo) || !finite(hi) || !(lo < hi)) return null;
  const step = finite(raw.step) && raw.step > 0 ? raw.step : (hi - lo) / 100;
  const cases = Array.isArray(raw.cases) ? raw.cases.filter(finite) : [];
  const joints = Array.isArray(raw.joints)
    ? raw.joints.filter((id): id is string => typeof id === "string" && id !== "")
    : [];
  const source = readSource(raw.source);
  return {
    name: raw.name,
    label: typeof raw.label === "string" && raw.label ? raw.label : raw.name,
    unit: typeof raw.unit === "string" && raw.unit ? raw.unit : null,
    defaultValue: raw.defaultValue,
    limits: [lo, hi],
    limitsDeclared: raw.limitsDeclared === true,
    step,
    live: raw.live,
    ...(typeof raw.why === "string" && raw.why ? { why: raw.why } : {}),
    ...(cases.length > 1 ? { cases } : {}),
    ...(source ? { source } : {}),
    ...(joints.length > 0 ? { joints } : {}),
  };
}

/**
 * Whether a drag sweeps `param`: as `ink check` has it, or as the engine does that drew the model
 * (`state.liveParams`), where wires hang between its moving parts and follow it.
 */
export function paramSweeps(
  param: Pick<InkParamDescriptor, "name" | "live">,
  liveParams: readonly string[] | undefined,
): boolean {
  return param.live === "sweep" || liveParams?.includes(param.name) === true;
}

/** The geometry parameters of a `GET /api/ink/joints` reply, dropping any the viewer cannot drive. */
export function parseParamsResponse(body: unknown): readonly InkParamDescriptor[] {
  if (!isRecord(body) || body.ok === false || !Array.isArray(body.params)) return [];
  const seen = new Set<string>();
  return body.params.flatMap((raw) => {
    const param = asParam(raw);
    if (!param || seen.has(param.name)) return [];
    seen.add(param.name);
    return [param];
  });
}

/** The value a parameter shows: the one previewed, else the file's. */
export function paramValueOf(param: InkParamDescriptor, values: JointNumbers): number {
  const value = values[param.name];
  return finite(value) ? value : param.defaultValue;
}

export function clampParamValue(param: InkParamDescriptor, value: number): number {
  const [lo, hi] = param.limits;
  return Math.min(Math.max(finite(value) ? value : param.defaultValue, lo), hi);
}

export function isParamModified(param: InkParamDescriptor, value: number): boolean {
  return Math.abs(value - param.defaultValue) > VALUE_EPSILON;
}

/** True while any parameter is previewed away from the file. */
export function hasParamPreview(
  params: readonly InkParamDescriptor[],
  values: JointNumbers,
): boolean {
  return params.some((param) => isParamModified(param, paramValueOf(param, values)));
}

/** The sweep's playhead (`u` in `[0, 1]`) where its parameter reads `value`. */
export function sweepTime(axis: Pick<InkParamSweepAxis, "lo" | "hi">, value: number): number {
  const u = (value - axis.lo) / (axis.hi - axis.lo);
  return Number.isFinite(u) ? Math.min(Math.max(u, 0), 1) : 0;
}

/** Enough decimals to tell every slider step apart, and no more than four. */
function paramDecimals(param: InkParamDescriptor): number {
  if (param.step >= 1) return 0;
  return Math.min(4, Math.ceil(-Math.log10(param.step) - 1e-9));
}

/** `2.40 mm`, `15.0°`, `3` for a count, at the slider step's precision. */
export function formatParamValue(param: InkParamDescriptor, value: number): string {
  return formatUnitValue(param.unit, value, paramDecimals(param));
}

/** A readout width (in `ch`) wide enough for any value, so drags never jostle the row. */
export function paramReadoutMinCh(param: InkParamDescriptor): number {
  return widestReadout(param.limits, param.defaultValue, (n) => formatParamValue(param, n));
}

/**
 * `POST /api/ink/params`: every previewed value, canonical, each with its canonical unit so a
 * param written in another unit reads it right. `settle` once the value stands (a release), so
 * the engine draws no preview over a picture that is already right.
 */
export function paramsRequestBody(
  params: readonly InkParamDescriptor[],
  values: JointNumbers,
  settle: boolean,
): { values: Record<string, number>; units?: Record<string, string>; settle: boolean } {
  const sent: Record<string, number> = {};
  const units: Record<string, string> = {};
  for (const param of params) {
    const value = values[param.name];
    if (!finite(value)) continue;
    sent[param.name] = value;
    if (param.unit) units[param.name] = param.unit;
  }
  return { values: sent, ...(Object.keys(units).length > 0 ? { units } : {}), settle };
}

/** The previewed values the engine reports, kept to parameters this scene has. */
export function knownParamValues(
  params: readonly InkParamDescriptor[],
  values: JointNumbers,
): JointNumbers {
  const kept: Record<string, number> = {};
  for (const param of params) {
    const value = values[param.name];
    if (finite(value) && isParamModified(param, value)) kept[param.name] = value;
  }
  return Object.keys(kept).length > 0 ? kept : NO_VALUES;
}

export function sameParamValues(a: JointNumbers, b: JointNumbers): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/**
 * Joint controls a previewed or held parameter poses. The engine's picture already holds that
 * pose, and joint overrides add to it, so those joints sit at home and out of reach meanwhile.
 */
export function paramPosedJoints(
  params: readonly InkParamDescriptor[],
  values: JointNumbers,
  held: string | null,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const param of params) {
    if (!param.joints?.length) continue;
    if (param.name !== held && !isParamModified(param, paramValueOf(param, values))) continue;
    for (const id of param.joints) ids.add(id);
  }
  return ids;
}
