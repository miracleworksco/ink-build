// oxlint-disable effecttsgo/node-builtin-import -- Stats the open model and runs `ink check` to read its joints.
/**
 * Interactive joints of the open model from `ink check --load --imports`. Each joint's anchor,
 * rotation and translation are in its parent assembly's frame, so walking down from the root
 * while composing `p_world = R * p_local + t` places every anchor in world space.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";

import {
  BUILTIN_CONSTANTS,
  BUILTIN_OPS,
  evalSexpNode,
  isJointAngleUnit,
  MAX_SEXP_NODES,
  parseSexp,
  resolveJointAngles,
  type InkCoupledJointDescriptor,
  type InkJointDescriptor,
  type InkJointsResponse,
  type InkParamDescriptor,
  type InkParamSource,
  type SExpr,
} from "@t3tools/shared/inkJoints";

import type { InkProjectEngineHandle } from "./engine/types.ts";
import {
  formatInkError,
  isRecord,
  parseJsonEnvelope,
  rememberBounded,
  runInkCli,
  type RunCli,
} from "./inkUtil.ts";

type Vec3 = readonly [number, number, number];
/** Row-major 3x3 rotation. */
type Mat3 = readonly [Vec3, Vec3, Vec3];

const IDENTITY: Mat3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const UNIT_AXES: Record<"x" | "y" | "z", Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
/** Guards pathological nesting; real robots are well under 20 levels deep. */
const MAX_DEPTH = 64;
/** Range offered for a parameter-driven joint that declares no `limits`. */
const DEFAULT_PARAM_RANGE = { turn: [-180, 180], slide: [-100, 100] } as const;
/** Range offered for a time-driven joint that declares no `speed-limits`. */
const DEFAULT_SPEED_RANGE = { turn: [-360, 360], slide: [-100, 100] } as const;
/**
 * Fastest default playback speed. A flywheel rated 6000 rpm (36000 deg/s) would turn ~300 degrees
 * per 60 fps frame and strobe backwards on screen, so the default speed is capped at a pace the
 * eye can follow; the full `speedLimits` range stays available to the control.
 */
const MAX_DEFAULT_SPEED = { turn: 360, slide: 250 } as const;
const CHECK_TIMEOUT_MS = 10_000;
const CACHE_ENTRIES = 32;
/** How close to one to one a unitless parameter must move its joint to read in the joint's unit. */
const UNIT_SLOPE_EPSILON = 1e-6;
/** Tolerance between kernel-evaluated `joint.value` and our JS evaluation at default params. */
const VERIFY_VALUE_EPSILON = 1e-3;
/** Known mechanical coupling relation kinds (in addition to any relation carrying a `couple` clause). */
const COUPLING_RELATION_KINDS = new Set([
  "gear-mesh",
  "belt-drive",
  "belt-span",
  "chain-drive",
  "pin-in-slot",
  "shaft-coupling",
  "cable-span",
  "lumped-reduction",
  "swerve-drive",
  "lead-screw",
  "rack-and-pinion",
]);

interface CheckJoint {
  readonly kind: "turn" | "slide";
  readonly axis: "x" | "y" | "z";
  readonly origin: Vec3;
  readonly axisLocal: Vec3;
  readonly drive: string | null;
  readonly value: number;
  readonly params: readonly string[];
  readonly readsT: boolean;
  readonly limits: readonly [number, number] | null;
  readonly speedLimits: readonly [number, number] | null;
}

interface CheckInstance {
  readonly name: string;
  readonly child: string;
  readonly kind: "body" | "assembly";
  readonly rotation: Mat3;
  readonly translation: Vec3;
  readonly joint: CheckJoint | null;
  readonly parentJoint: string | null | undefined;
}

interface CheckAssemblyParam {
  readonly name: string;
  readonly value: string;
}

interface CheckRelation {
  readonly kind: string;
  readonly pair: readonly [string, string];
  readonly isCoupling: boolean;
}

interface CheckAssembly {
  readonly name: string;
  readonly of: string | null;
  readonly params: readonly CheckAssemblyParam[];
  readonly instances: readonly CheckInstance[];
  readonly relations: readonly CheckRelation[];
  /** The parts that what a wiring brings goes along with, by its path: one, or those at a wire's two ends. */
  readonly rides: ReadonlyMap<string, readonly string[]>;
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function readVec3(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [x, y, z] = value as unknown[];
  return finite(x) && finite(y) && finite(z) ? [x, y, z] : null;
}

function readMat3(value: unknown): Mat3 {
  if (!Array.isArray(value) || value.length !== 3) return IDENTITY;
  const rows = value.map(readVec3);
  return rows[0] && rows[1] && rows[2] ? [rows[0], rows[1], rows[2]] : IDENTITY;
}

function readRange(value: unknown): readonly [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [lo, hi] = value;
  return finite(lo) && finite(hi) && hi > lo ? [lo, hi] : null;
}

function readJoint(value: unknown): CheckJoint | null {
  if (!isRecord(value)) return null;
  const kind = value.kind === "turn" || value.kind === "slide" ? value.kind : null;
  const axis = value.axis === "x" || value.axis === "y" || value.axis === "z" ? value.axis : null;
  if (!kind || !axis) return null;
  const anchor = isRecord(value.anchor) ? value.anchor : {};
  return {
    kind,
    axis,
    origin: readVec3(anchor.origin) ?? [0, 0, 0],
    axisLocal: readVec3(anchor[axis]) ?? UNIT_AXES[axis],
    drive: typeof value.drive === "string" && value.drive.trim() ? value.drive : null,
    value: finite(value.value) ? value.value : 0,
    params: Array.isArray(value.params)
      ? value.params.filter((p): p is string => typeof p === "string")
      : [],
    readsT: value.reads_t === true,
    limits: readRange(value.limits),
    speedLimits: readRange(value.speed_limits),
  };
}

function readInstance(value: unknown): CheckInstance | null {
  if (!isRecord(value) || typeof value.name !== "string" || typeof value.child !== "string") {
    return null;
  }
  return {
    name: value.name,
    child: value.child,
    kind: value.kind === "assembly" ? "assembly" : "body",
    rotation: readMat3(value.rotation),
    translation: readVec3(value.translation) ?? [0, 0, 0],
    joint: value.joint === undefined ? null : readJoint(value.joint),
    parentJoint:
      value.parent_joint === undefined
        ? undefined
        : typeof value.parent_joint === "string" && value.parent_joint
          ? value.parent_joint
          : null,
  };
}

function readAssemblyParams(value: unknown): readonly CheckAssemblyParam[] {
  if (!Array.isArray(value)) return [];
  const out: CheckAssemblyParam[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.name !== "string" || !item.name) continue;
    if (typeof item.value === "string") out.push({ name: item.name, value: item.value });
    else if (finite(item.value)) out.push({ name: item.name, value: String(item.value) });
  }
  return out;
}

function readRides(value: unknown): ReadonlyMap<string, readonly string[]> {
  if (typeof value !== "object" || value === null) return new Map();
  return new Map(
    Object.entries(value).map(([body, parts]) => [
      body,
      Array.isArray(parts) ? parts.filter((part): part is string => typeof part === "string") : [],
    ]),
  );
}

function readRelations(value: unknown): readonly CheckRelation[] {
  if (!Array.isArray(value)) return [];
  const out: CheckRelation[] = [];
  for (const item of value) {
    if (!isRecord(item) || !Array.isArray(item.pair) || item.pair.length !== 2) continue;
    const [a, b] = item.pair;
    if (typeof a !== "string" || typeof b !== "string" || !a || !b) continue;
    const kind = typeof item.kind === "string" ? item.kind : "";
    const hasCoupleClause =
      Array.isArray(item.clauses) && item.clauses.some((c) => isRecord(c) && c.head === "couple");
    out.push({
      kind,
      pair: [a, b],
      isCoupling: hasCoupleClause || COUPLING_RELATION_KINDS.has(kind),
    });
  }
  return out;
}

/** Shared subtrees (see `withinNodeBudget`) are visited once, so this stays linear in distinct nodes. */
function collectVarKeys(node: SExpr, out: Set<string>, seen = new Set<SExpr>()): void {
  if (node.kind === "var") {
    out.add(node.key);
  } else if (node.kind === "list" && !seen.has(node)) {
    seen.add(node);
    for (const item of node.items) collectVarKeys(item, out, seen);
  }
}

function collectBoundLocals(node: SExpr, out: Set<string>): void {
  if (node.kind !== "list") return;
  const [head, ...rest] = node.items;
  if (
    head?.kind === "sym" &&
    head.name === "let" &&
    rest.length === 2 &&
    rest[0]!.kind === "list"
  ) {
    for (const binding of rest[0]!.items) {
      if (binding.kind === "list" && binding.items.length === 2) {
        if (binding.items[0]!.kind === "sym") out.add(binding.items[0]!.name);
        collectBoundLocals(binding.items[1]!, out);
      }
    }
    collectBoundLocals(rest[1]!, out);
    return;
  }
  for (const item of rest) collectBoundLocals(item, out);
}

function substituteVars(node: SExpr, replacements: ReadonlyMap<string, SExpr>): SExpr {
  if (node.kind === "var") return replacements.get(node.key) ?? node;
  if (node.kind === "list") {
    return { kind: "list", items: node.items.map((item) => substituteVars(item, replacements)) };
  }
  return node;
}

function serializeSexp(node: SExpr, varNames: ReadonlyMap<string, string>): string {
  switch (node.kind) {
    case "num":
      return Object.is(node.value, -0) ? "0" : String(node.value);
    case "sym":
      return node.name;
    case "var":
      return varNames.get(node.key) ?? node.key;
    case "str":
      return JSON.stringify(node.value);
    case "list":
      return `(${node.items.map((item) => serializeSexp(item, varNames)).join(" ")})`;
  }
}

function isAstEvaluable(node: SExpr, boundLocals: ReadonlySet<string> = new Set()): boolean {
  switch (node.kind) {
    case "num":
      return Number.isFinite(node.value);
    case "var":
      return true;
    case "str":
      return false;
    case "sym":
      return boundLocals.has(node.name) || Object.hasOwn(BUILTIN_CONSTANTS, node.name);
    case "list": {
      const [head, ...rest] = node.items;
      if (!head || head.kind !== "sym" || !BUILTIN_OPS.has(head.name)) return false;
      if (head.name === "let") {
        if (rest.length !== 2 || rest[0]!.kind !== "list") return false;
        const nextLocals = new Set(boundLocals);
        for (const binding of rest[0]!.items) {
          if (binding.kind !== "list" || binding.items.length !== 2) return false;
          const [nameNode, valNode] = binding.items;
          if (nameNode!.kind !== "sym") return false;
          if (!isAstEvaluable(valNode!, nextLocals)) return false;
          nextLocals.add(nameNode!.name);
        }
        return isAstEvaluable(rest[1]!, nextLocals);
      }
      return rest.every((arg) => isAstEvaluable(arg, boundLocals));
    }
  }
}

/**
 * Whether `node` has at most `MAX_SEXP_NODES` nodes. Nested assemblies substitute parent parameter
 * expressions into children by reference, so a parameter used twice per level doubles the tree each
 * level: twenty levels make a million-node drive that every slider probe would walk.
 */
function withinNodeBudget(node: SExpr): boolean {
  let left = MAX_SEXP_NODES;
  const visit = (n: SExpr): boolean => {
    if (--left < 0) return false;
    return n.kind !== "list" || n.items.every(visit);
  };
  return visit(node);
}

function namespaceOfAssembly(asm: Pick<CheckAssembly, "name" | "of">): string {
  const source = asm.of ?? asm.name;
  if (source.includes("/")) return "";
  const dot = source.lastIndexOf(".");
  return dot >= 0 ? source.slice(0, dot + 1) : "";
}

function lookupNumericDef(
  defs: ReadonlyMap<string, SExpr>,
  name: string,
  namespace: string,
): SExpr | null {
  let prefix = namespace;
  while (prefix.length > 0) {
    const candidate = `${prefix}${name}`;
    const value = defs.get(candidate);
    if (value !== undefined) return value;
    const withoutTrailing = prefix.slice(0, -1);
    const prevDot = withoutTrailing.lastIndexOf(".");
    prefix = prevDot >= 0 ? withoutTrailing.slice(0, prevDot + 1) : "";
  }
  return defs.get(name) ?? null;
}

interface CanonicalParam {
  readonly key: string;
  readonly name: string;
  readonly scopePath: string;
  readonly isTopLevel: boolean;
  defaultValue: number | null;
}

interface ResolveContext {
  readonly bindings: ReadonlyMap<string, SExpr>;
  readonly namespace: string;
  readonly topParams: ReadonlyMap<string, number>;
  readonly topDefs: ReadonlyMap<string, SExpr>;
  readonly ensureTopParam: (name: string) => CanonicalParam;
  readonly extraParamNames?: ReadonlySet<string> | undefined;
}

function resolveSexpInScope(
  node: SExpr,
  ctx: ResolveContext,
  boundLocals: ReadonlySet<string> = new Set(),
): SExpr {
  switch (node.kind) {
    case "num":
    case "var":
    case "str":
      return node;
    case "sym": {
      if (boundLocals.has(node.name) || Object.hasOwn(BUILTIN_CONSTANTS, node.name)) return node;
      const bound = ctx.bindings.get(node.name);
      if (bound) return bound;
      if (ctx.topParams.has(node.name) || ctx.extraParamNames?.has(node.name)) {
        return { kind: "var", key: ctx.ensureTopParam(node.name).key };
      }
      return lookupNumericDef(ctx.topDefs, node.name, ctx.namespace) ?? node;
    }
    case "list": {
      const [head, ...rest] = node.items;
      if (!head) return node;
      if (
        head.kind === "sym" &&
        head.name === "let" &&
        rest.length === 2 &&
        rest[0]!.kind === "list"
      ) {
        const nextLocals = new Set(boundLocals);
        const resolvedBindings: SExpr[] = [];
        for (const binding of rest[0]!.items) {
          if (
            binding.kind === "list" &&
            binding.items.length === 2 &&
            binding.items[0]!.kind === "sym"
          ) {
            const valResolved = resolveSexpInScope(binding.items[1]!, ctx, nextLocals);
            resolvedBindings.push({ kind: "list", items: [binding.items[0]!, valResolved] });
            nextLocals.add(binding.items[0]!.name);
          } else {
            resolvedBindings.push(binding);
          }
        }
        return {
          kind: "list",
          items: [
            head,
            { kind: "list", items: resolvedBindings },
            resolveSexpInScope(rest[1]!, ctx, nextLocals),
          ],
        };
      }
      return {
        kind: "list",
        items: [head, ...rest.map((arg) => resolveSexpInScope(arg, ctx, boundLocals))],
      };
    }
  }
}

const mulMV = (m: Mat3, v: Vec3): Vec3 => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];

const mulMM = (a: Mat3, b: Mat3): Mat3 => {
  const col = (j: 0 | 1 | 2): Vec3 => mulMV(a, [b[0][j], b[1][j], b[2][j]]);
  const [c0, c1, c2] = [col(0), col(1), col(2)];
  return [
    [c0[0], c1[0], c2[0]],
    [c0[1], c1[1], c2[1]],
    [c0[2], c1[2], c2[2]],
  ];
};

const addV = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** Rounds away float noise (6e-17, -0) so the payload reads cleanly. */
const clean = (x: number): number => {
  const r = Math.round(x * 1e9) / 1e9;
  return r === 0 ? 0 : r;
};
const cleanV = (v: Vec3): Vec3 => [clean(v[0]), clean(v[1]), clean(v[2])];

function normalize(v: Vec3, fallback: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-12)) return fallback;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** `intake-deploy`, `intake_deploy`, `intakeDeploy` -> `Intake Deploy`. */
export function humanizeJointName(raw: string): string {
  const words = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s\-_./:]+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) return raw;
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

/**
 * Half the fastest declared speed, capped at a pace the eye can follow, then clamped back inside
 * the declared range: a `100–140` slide previews at 100, never an illegal 70.
 */
function defaultContinuousSpeed(kind: "turn" | "slide", [lo, hi]: readonly [number, number]) {
  const cap = MAX_DEFAULT_SPEED[kind];
  const half = hi > 0 ? Math.min(hi * 0.5, cap) : Math.max(lo * 0.5, -cap);
  return Math.min(Math.max(Math.round(half) || half, lo), hi);
}

interface Classified {
  readonly controlKind: "bounded" | "continuous";
  readonly limits: readonly [number, number] | null;
  /** The limits are a guess around the joint's value, not stops the model declares. */
  readonly guessed?: boolean;
  readonly speedLimits: readonly [number, number] | null;
  readonly defaultSpeed: number;
}

/** Null when the joint is fixed: no limits, no speed range, no time drive and no parameters. */
function classify(joint: CheckJoint): Classified | null {
  if (joint.limits) {
    return {
      controlKind: "bounded",
      limits: joint.limits,
      speedLimits: joint.speedLimits,
      defaultSpeed: 0,
    };
  }
  const speedLimits = joint.speedLimits ?? (joint.readsT ? DEFAULT_SPEED_RANGE[joint.kind] : null);
  if (speedLimits) {
    return {
      controlKind: "continuous",
      limits: null,
      speedLimits,
      defaultSpeed: defaultContinuousSpeed(joint.kind, speedLimits),
    };
  }
  if (joint.params.length === 0) return null;
  const [lo, hi] = DEFAULT_PARAM_RANGE[joint.kind];
  return {
    controlKind: "bounded",
    // Widen the default range so the model's own value is always reachable.
    limits: [Math.min(lo, joint.value), Math.max(hi, joint.value)],
    guessed: true,
    speedLimits: null,
    defaultSpeed: 0,
  };
}

/** Samples across a declared parameter range when mapping it onto a lone joint's values. */
const REACH_SAMPLES = 256;

/**
 * A lone joint's control held to `reach`, the values its parameter's declared limits allow:
 * stops narrow to it, a spinning drive (which would turn past it) becomes a bounded slider over
 * it, and the guessed default range gives way to it. Null when no value is left to pose.
 */
function withinDeclaredReach(
  classified: Classified | null,
  reach: readonly [number, number] | null,
): Classified | null {
  if (!classified || !reach) return classified;
  if (classified.controlKind === "continuous" || classified.limits === null || classified.guessed)
    return { ...classified, controlKind: "bounded", limits: reach, defaultSpeed: 0 };
  const limits = intersectRanges(classified.limits, reach);
  return limits ? { ...classified, limits } : null;
}

/** Picks distinct labels: colliding leaf labels get their subsystem prefix, then a counter. */
function disambiguateLabels(
  drafts: ReadonlyArray<Omit<InkJointDescriptor, "label"> & { readonly baseLabel: string }>,
): InkJointDescriptor[] {
  const counts = new Map<string, number>();
  for (const d of drafts) counts.set(d.baseLabel, (counts.get(d.baseLabel) ?? 0) + 1);
  const prefixed = drafts.map((d) =>
    (counts.get(d.baseLabel) ?? 0) > 1 && d.subsystem
      ? `${d.subsystem} ${d.baseLabel}`
      : d.baseLabel,
  );
  const totals = new Map<string, number>();
  for (const label of prefixed) totals.set(label, (totals.get(label) ?? 0) + 1);
  const seen = new Map<string, number>();
  return drafts.map(({ baseLabel: _baseLabel, id, name, ...rest }, index) => {
    const label = prefixed[index]!;
    let unique = label;
    if ((totals.get(label) ?? 0) > 1) {
      const n = (seen.get(label) ?? 0) + 1;
      seen.set(label, n);
      unique = `${label} ${n}`;
    }
    return { id, name, label: unique, ...rest };
  });
}

function affineSlope(
  ast: SExpr,
  paramKey: string,
  p0: number,
  baseEnv: Readonly<Record<string, number>>,
): { readonly y0: number; readonly slope: number } | null {
  const f = (p: number) => evalSexpNode(ast, { ...baseEnv, [paramKey]: p });
  const y0 = f(p0);
  const yPlus = f(p0 + 1);
  const yMinus = f(p0 - 1);
  const y10 = f(p0 + 10);
  if (y0 === null || yPlus === null || yMinus === null || y10 === null) return null;
  const slope = (yPlus - yMinus) / 2;
  if (
    Math.abs(slope) > 1e-12 &&
    Math.abs(yPlus - (y0 + slope)) < 1e-6 &&
    Math.abs(yMinus - (y0 - slope)) < 1e-6 &&
    Math.abs(y10 - (y0 + 10 * slope)) < 1e-5
  ) {
    return { y0, slope };
  }
  return null;
}

function estimateSlope(
  ast: SExpr,
  paramKey: string,
  p0: number,
  baseEnv: Readonly<Record<string, number>>,
): number | null {
  const linear = affineSlope(ast, paramKey, p0, baseEnv);
  if (linear) return linear.slope;
  for (const eps of [1e-4, 1e-2, 1]) {
    const yPlus = evalSexpNode(ast, { ...baseEnv, [paramKey]: p0 + eps });
    const yMinus = evalSexpNode(ast, { ...baseEnv, [paramKey]: p0 - eps });
    if (yPlus !== null && yMinus !== null) {
      const slope = (yPlus - yMinus) / (2 * eps);
      if (Number.isFinite(slope)) return slope;
    }
  }
  return null;
}

/** How far a slider may reach from its default before the search stops (deg or mm). */
const SCAN_REACH = 10_000;
/**
 * Samples per doubling of the reach. Probing only at 1, 2, 4 ... lets a stop that is crossed and
 * re-entered between two probes (a crank-rocker past its swing, a cam lobe) hide, so each new
 * octave is swept densely: at 90 deg the spacing is 0.25 deg.
 */
const SCAN_SAMPLES_PER_OCTAVE = 256;
/** Window over which a spinning (continuous) control's slopes are sampled, either side of its default. */
const SPIN_SLOPE_WINDOW = 720;
const SPIN_SLOPE_SAMPLES = 4096;
/** Grid budget for checking a multi-parameter joint across every combination of its controls. */
const BOX_GRID_POINTS = 4096;
const LIMIT_TOLERANCE = 1e-6;

/**
 * Walks from `p0` in `dir` and returns the farthest point reached before `ok` first fails (or
 * `reach`). Each octave is swept densely, then the first failing gap is bisected.
 */
function scanBoundary(ok: (p: number) => boolean, p0: number, dir: 1 | -1, reach: number): number {
  let inside = p0;
  let from = 0;
  for (let to = Math.min(1, reach); ; to = Math.min(to * 2, reach)) {
    for (let i = 1; i <= SCAN_SAMPLES_PER_OCTAVE; i += 1) {
      const probe = p0 + dir * (from + ((to - from) * i) / SCAN_SAMPLES_PER_OCTAVE);
      if (ok(probe)) {
        inside = probe;
        continue;
      }
      let a = inside;
      let b = probe;
      for (let k = 0; k < 60; k += 1) {
        const mid = 0.5 * (a + b);
        if (ok(mid)) a = mid;
        else b = mid;
      }
      return a;
    }
    if (to >= reach) return inside;
    from = to;
  }
}

/** A joint's value as `paramKey` alone moves from the component's default pose. */
function driveAt(
  raw: RawPhysicalJoint,
  paramKey: string,
  baseEnv: Readonly<Record<string, number>>,
) {
  return (p: number) => evalSexpNode(raw.driveAst!, { ...baseEnv, [paramKey]: p });
}

const withinLimits = (value: number | null, limits: readonly [number, number] | null): boolean =>
  value !== null &&
  (!limits || (value >= limits[0] - LIMIT_TOLERANCE && value <= limits[1] + LIMIT_TOLERANCE));

/**
 * The interval around `p0` over which every joint `paramKey` drives is defined and inside its
 * declared stops. Affine stops are snapped to their exact analytic value. Null when `p0` itself
 * is infeasible or the interval is empty.
 */
function solveParamDomain(
  driven: readonly RawPhysicalJoint[],
  paramKey: string,
  p0: number,
  baseEnv: Readonly<Record<string, number>>,
): {
  readonly range: readonly [number, number];
  readonly open: readonly [boolean, boolean];
} | null {
  const evaluators = driven.map((raw) => ({
    f: driveAt(raw, paramKey, baseEnv),
    limits: raw.joint.limits,
  }));
  const ok = (p: number) => evaluators.every(({ f, limits }) => withinLimits(f(p), limits));
  if (!ok(p0)) return null;
  const exact: number[] = [];
  for (const raw of driven) {
    if (!raw.joint.limits) continue;
    const linear = affineSlope(raw.driveAst!, paramKey, p0, baseEnv);
    if (!linear) continue;
    for (const stop of raw.joint.limits) exact.push(p0 + (stop - linear.y0) / linear.slope);
  }
  const snap = (p: number) => {
    const hit = exact.find((c) => Math.abs(c - p) <= 1e-6 * Math.max(1, Math.abs(p)) && ok(c));
    return hit ?? p;
  };
  const lo = scanBoundary(ok, p0, -1, SCAN_REACH);
  const hi = scanBoundary(ok, p0, 1, SCAN_REACH);
  const range = [clean(snap(lo)), clean(snap(hi))] as const;
  if (!(range[1] > range[0])) return null;
  return { range, open: [lo <= p0 - SCAN_REACH, hi >= p0 + SCAN_REACH] };
}

/**
 * The control speeds (per second of `paramKey`) that keep `raw` inside its speed limits at every
 * sampled point of `[lo, hi]`: the slope of a nonlinear linkage changes along its travel, so the
 * slope at the default pose alone (zero at a crank's dead centre) says nothing about the rest.
 * Null when `raw` never moves with `paramKey`; "empty" when no nonzero speed satisfies it everywhere.
 */
function solveParamSpeedLimits(
  raw: RawPhysicalJoint,
  paramKey: string,
  baseEnv: Readonly<Record<string, number>>,
  [lo, hi]: readonly [number, number],
): readonly [number, number] | null | "empty" {
  const [sLo, sHi] = raw.joint.speedLimits!;
  const f = driveAt(raw, paramKey, baseEnv);
  const p0 = baseEnv[paramKey]!;
  // An affine drive (gears, belts, screws) has one exact slope; keep its ratio exact.
  let linear = affineSlope(raw.driveAst!, paramKey, p0, baseEnv);
  const h = Math.max(1e-6, (hi - lo) * 1e-7);
  let range: readonly [number, number] | null = null;
  for (let i = 0; i <= SPIN_SLOPE_SAMPLES; i += 1) {
    const p = lo + ((hi - lo) * i) / SPIN_SLOPE_SAMPLES;
    if (linear) {
      const y = f(p);
      const line = linear.y0 + linear.slope * (p - p0);
      if (y === null || Math.abs(y - line) > 1e-6 * Math.max(1, Math.abs(line))) linear = null;
    }
    const yPlus = f(p + h);
    const yMinus = f(p - h);
    if (yPlus === null || yMinus === null) continue;
    const slope = (yPlus - yMinus) / (2 * h);
    if (!Number.isFinite(slope) || Math.abs(slope) <= 1e-9) continue;
    const a = sLo / slope;
    const b = sHi / slope;
    const here = [Math.min(a, b), Math.max(a, b)] as const;
    range = range ? [Math.max(range[0], here[0]), Math.min(range[1], here[1])] : here;
    if (!(range[1] > range[0])) return "empty";
  }
  if (linear) {
    const a = sLo / linear.slope;
    const b = sHi / linear.slope;
    return [clean(Math.min(a, b)), clean(Math.max(a, b))];
  }
  return range ? [clean(range[0]), clean(range[1])] : null;
}

/**
 * Shrinks the ranges of every multi-parameter joint's controls (each scaled toward its default)
 * until the joint stays defined and inside its stops for every combination of control positions,
 * not just with the other controls held at home. False when no usable box exists.
 */
function fitMultiParamBoxes(
  joints: readonly RawPhysicalJoint[],
  ranges: Map<string, readonly [number, number]>,
  baseEnv: Readonly<Record<string, number>>,
): boolean {
  const boxOk = (raw: RawPhysicalJoint, keys: readonly string[], scale: number): boolean => {
    const n = Math.max(2, Math.floor(BOX_GRID_POINTS ** (1 / keys.length)));
    const axes = keys.map((key) => {
      const [lo, hi] = ranges.get(key)!;
      const p0 = baseEnv[key]!;
      const a = p0 + scale * (lo - p0);
      const b = p0 + scale * (hi - p0);
      return Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
    });
    const env: Record<string, number> = { ...baseEnv };
    const visit = (d: number): boolean => {
      if (d === keys.length)
        return withinLimits(evalSexpNode(raw.driveAst!, env), raw.joint.limits);
      for (const v of axes[d]!) {
        env[keys[d]!] = v;
        if (!visit(d + 1)) return false;
      }
      return true;
    };
    return visit(0);
  };
  const boxed = joints
    .map((raw) => ({ raw, keys: [...raw.referencedParams].filter((key) => ranges.has(key)) }))
    .filter(({ keys }) => keys.length >= 2);
  for (const { raw, keys } of boxed) {
    if (BOX_GRID_POINTS ** (1 / keys.length) < 2) return false;
    if (boxOk(raw, keys, 1)) continue;
    let feasible = 0;
    let infeasible = 1;
    for (let k = 0; k < 50; k += 1) {
      const mid = 0.5 * (feasible + infeasible);
      if (boxOk(raw, keys, mid)) feasible = mid;
      else infeasible = mid;
    }
    if (feasible < 1e-9) return false;
    for (const key of keys) {
      const [lo, hi] = ranges.get(key)!;
      const p0 = baseEnv[key]!;
      ranges.set(key, [clean(p0 + feasible * (lo - p0)), clean(p0 + feasible * (hi - p0))]);
    }
  }
  // Shrinking one joint's box only shrinks the others', but sampling is not a proof: re-check all.
  return boxed.every(({ raw, keys }) => boxOk(raw, keys, 1));
}

function intersectRanges(
  a: readonly [number, number] | null,
  b: readonly [number, number] | null,
): readonly [number, number] | null {
  if (!a) return b;
  if (!b) return a;
  const lo = Math.max(a[0], b[0]);
  const hi = Math.min(a[1], b[1]);
  return hi > lo ? [lo, hi] : null;
}

function parentPathOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : path;
}

function lowestCommonAncestor(paths: readonly string[]): string {
  if (paths.length === 0) return "";
  let parts = paths[0]!.split("/");
  for (let i = 1; i < paths.length; i += 1) {
    const next = paths[i]!.split("/");
    let shared = 0;
    while (shared < parts.length && shared < next.length && parts[shared] === next[shared]) {
      shared += 1;
    }
    parts = parts.slice(0, shared);
  }
  return parts.join("/");
}

function buildVarNames(
  ast: SExpr,
  paramKeys: readonly string[],
  canonicalParams: ReadonlyMap<string, CanonicalParam>,
): Map<string, string> {
  const reserved = new Set<string>([...BUILTIN_OPS, ...Object.keys(BUILTIN_CONSTANTS)]);
  collectBoundLocals(ast, reserved);
  const used = new Set<string>(reserved);
  const out = new Map<string, string>();
  for (const key of paramKeys) {
    const base = canonicalParams.get(key)?.name || "p";
    let candidate = base;
    let suffix = 1;
    while (used.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    out.set(key, candidate);
  }
  return out;
}

interface RawPhysicalJoint {
  readonly id: string;
  readonly name: string;
  readonly subsystem: string | null;
  readonly joint: CheckJoint;
  readonly worldOrigin: Vec3;
  readonly worldAxis: Vec3;
  readonly affectedParts: string[];
  readonly aliasedFromPrefix: string | null;
  readonly ownPrefix: string;
  driveAst: SExpr | null;
  referencedParams: Set<string>;
  isEvaluable: boolean;
}

interface RecordedRelation {
  readonly kind: string;
  readonly a: string;
  readonly b: string;
}

/** Pure: turns `ink check --load --imports` JSON into physics-respecting interactive joint descriptors. */
export function extractJointsFromCheckJson(
  checkJson: unknown,
  targetAssembly?: string | null,
): readonly InkJointDescriptor[] {
  return extractJointControls(checkJson, targetAssembly).joints;
}

interface JointControls {
  readonly joints: readonly InkJointDescriptor[];
  /** Each top-level parameter's name to the joint controls whose pose it sets. */
  readonly jointsByParam: ReadonlyMap<string, readonly string[]>;
}

const NO_JOINT_CONTROLS: JointControls = { joints: [], jointsByParam: new Map() };

function extractJointControls(checkJson: unknown, targetAssembly?: string | null): JointControls {
  if (!isRecord(checkJson) || !Array.isArray(checkJson.assemblies)) return NO_JOINT_CONTROLS;
  const assemblies = new Map<string, CheckAssembly>();
  for (const asm of checkJson.assemblies) {
    if (!isRecord(asm) || typeof asm.name !== "string") continue;
    const instances = Array.isArray(asm.instances) ? asm.instances : [];
    assemblies.set(asm.name, {
      name: asm.name,
      of: typeof asm.of === "string" && asm.of ? asm.of : null,
      params: readAssemblyParams(asm.params),
      instances: instances.map(readInstance).filter((inst): inst is CheckInstance => inst !== null),
      relations: readRelations(asm.relations),
      rides: readRides(asm.rides),
    });
  }
  if (assemblies.size === 0) return NO_JOINT_CONTROLS;

  const names = [...assemblies.keys()];
  const rootName =
    targetAssembly && assemblies.has(targetAssembly)
      ? targetAssembly
      : assemblies.has("root")
        ? "root"
        : names[names.length - 1]!;

  const topParams = new Map<string, number>();
  const angleParams = new Set<string>();
  /** Each top-level parameter's canonical unit as `ink check` reports it (`deg`, `mm`, `s`, ...). */
  const paramUnits = new Map<string, string>();
  /** Each top-level parameter's declared `(limits lo hi)`: no pose may move it past them. */
  const paramLimits = new Map<string, readonly [number, number]>();
  if (Array.isArray(checkJson.params)) {
    for (const p of checkJson.params) {
      if (!isRecord(p) || typeof p.name !== "string" || !p.name) continue;
      if (finite(p.value)) topParams.set(p.name, p.value);
      else if (finite(p.default)) topParams.set(p.name, p.default);
      const declared = readRange(p.limits);
      if (declared) paramLimits.set(`${rootName}#${p.name}`, declared);
      if (isJointAngleUnit(p.unit)) angleParams.add(`${rootName}#${p.name}`);
      if (typeof p.unit === "string" && p.unit && p.unit !== "?")
        paramUnits.set(`${rootName}#${p.name}`, p.unit);
    }
  }
  const topDefs = new Map<string, SExpr>();
  if (Array.isArray(checkJson.defs)) {
    for (const d of checkJson.defs) {
      if (!isRecord(d) || typeof d.name !== "string" || !d.name) continue;
      if (!finite(d.value)) continue;
      topDefs.set(
        d.name,
        isJointAngleUnit(d.unit)
          ? { kind: "num", value: d.value, angle: true }
          : { kind: "num", value: d.value },
      );
    }
  }

  const canonicalParams = new Map<string, CanonicalParam>();
  const ensureTopParam = (name: string): CanonicalParam => {
    const key = `${rootName}#${name}`;
    let entry = canonicalParams.get(key);
    if (!entry) {
      entry = {
        key,
        name,
        scopePath: rootName,
        isTopLevel: true,
        defaultValue: topParams.get(name) ?? null,
      };
      canonicalParams.set(key, entry);
    }
    return entry;
  };

  const parents = new Map<string, string | null>();
  const leaves: Array<{ id: string; carrier: string | null }> = [];
  const leafCarrier = new Map<string, string | null>();
  const carrierOf = new Map<string, string | null>();
  const ridesOf = new Map<string, readonly string[]>();
  const partsByJointId = new Map<string, string[]>();
  const rawJoints: RawPhysicalJoint[] = [];
  const rawJointById = new Map<string, RawPhysicalJoint>();
  const recordedRelations: RecordedRelation[] = [];
  const firstInstanceBySpecAsm = new Map<string, string>();
  const motorContainerPaths = new Set<string>();

  const buildChildScope = (
    asm: CheckAssembly,
    instancePath: string,
    parentBindings: ReadonlyMap<string, SExpr>,
    parentNamespace: string,
  ): { readonly bindings: Map<string, SExpr>; readonly usesParentParam: boolean } => {
    const bindings = new Map<string, SExpr>();
    let usesParentParam = false;
    const parentCtx: ResolveContext = {
      bindings: parentBindings,
      namespace: parentNamespace,
      topParams,
      topDefs,
      ensureTopParam,
    };
    for (const param of asm.params) {
      const parsed = parseSexp(param.value);
      if (!parsed) continue;
      const resolved = resolveSexpInScope(parsed, parentCtx);
      const referenced = new Set<string>();
      collectVarKeys(resolved, referenced);
      if (referenced.size > 0) {
        usesParentParam = true;
        bindings.set(param.name, resolved);
      } else {
        const { node, power } = resolveJointAngles(resolved, angleParams);
        const defaultValue = isAstEvaluable(node) ? evalSexpNode(node, {}) : null;
        const key = `${instancePath}#${param.name}`;
        if (power === 1) angleParams.add(key);
        canonicalParams.set(key, {
          key,
          name: param.name,
          scopePath: instancePath,
          isTopLevel: false,
          defaultValue,
        });
        bindings.set(param.name, { kind: "var", key });
      }
    }
    return { bindings, usesParentParam };
  };

  const verifyDriveAst = (
    ast: SExpr | null,
    expectedValue: number,
  ): { readonly referenced: Set<string>; readonly isEvaluable: boolean } => {
    const referenced = new Set<string>();
    if (!ast) return { referenced, isEvaluable: false };
    collectVarKeys(ast, referenced);
    if (!withinNodeBudget(ast) || !isAstEvaluable(ast)) return { referenced, isEvaluable: false };
    if (referenced.size === 1) {
      const onlyKey = [...referenced][0]!;
      const p = canonicalParams.get(onlyKey);
      if (p && p.defaultValue === null) {
        if (ast.kind === "var" && ast.key === onlyKey) {
          p.defaultValue = expectedValue;
        } else if (
          ast.kind === "list" &&
          ast.items.length === 2 &&
          ast.items[0]!.kind === "sym" &&
          (ast.items[0]!.name === "neg" || ast.items[0]!.name === "-") &&
          ast.items[1]!.kind === "var" &&
          ast.items[1]!.key === onlyKey
        ) {
          p.defaultValue = -expectedValue;
        }
      }
    }
    const env: Record<string, number> = {};
    for (const key of referenced) {
      const defVal = canonicalParams.get(key)?.defaultValue ?? null;
      if (defVal === null) return { referenced, isEvaluable: false };
      env[key] = defVal;
    }
    const evaluated = evalSexpNode(ast, env);
    if (evaluated === null || Math.abs(evaluated - expectedValue) > VERIFY_VALUE_EPSILON) {
      return { referenced, isEvaluable: false };
    }
    return { referenced, isEvaluable: true };
  };

  const walk = (
    asmName: string,
    rotation: Mat3,
    translation: Vec3,
    path: string,
    parentJointId: string | null,
    subsystem: string | null,
    bindings: ReadonlyMap<string, SExpr>,
    aliasedFromPrefix: string | null,
    stack: Set<string>,
  ) => {
    if (stack.has(asmName) || stack.size >= MAX_DEPTH) return;
    const asm = assemblies.get(asmName);
    if (!asm) return;
    stack.add(asmName);
    const namespace = namespaceOfAssembly(asm);

    for (const [body, parts] of asm.rides) {
      ridesOf.set(
        `${path}/${body}`,
        parts.map((part) => `${path}/${part}`),
      );
    }

    for (const rel of asm.relations) {
      if (rel.isCoupling) {
        recordedRelations.push({
          kind: rel.kind,
          a: `${path}/${rel.pair[0]}`,
          b: `${path}/${rel.pair[1]}`,
        });
      }
    }

    for (const inst of asm.instances) {
      const id = `${path}/${inst.name}`;
      // Omitted on older runtimes and for structural inheritance. Explicit null means unresolved.
      const carrier =
        inst.parentJoint === undefined
          ? parentJointId
          : inst.parentJoint === null
            ? null
            : `${path}/${inst.parentJoint}`;
      if (inst.joint) {
        parents.set(id, carrier);
        if (inst.name === "rotor" && path !== rootName) motorContainerPaths.add(path);
        const affectedParts: string[] = [];
        partsByJointId.set(id, affectedParts);
        const worldAxisRaw = mulMV(rotation, inst.joint.axisLocal);
        let driveAst: SExpr | null = null;
        let referenced = new Set<string>();
        let isEvaluable = false;
        if (!aliasedFromPrefix && inst.joint.drive) {
          const parsed = parseSexp(inst.joint.drive);
          if (parsed) {
            const extraParamNames =
              inst.joint.params.length > 0 ? new Set(inst.joint.params) : undefined;
            const resolved = resolveSexpInScope(parsed, {
              bindings,
              namespace,
              topParams,
              topDefs,
              ensureTopParam,
              extraParamNames,
            });
            // Bound the expanded tree before walking potentially shared assembly bindings.
            driveAst = withinNodeBudget(resolved)
              ? resolveJointAngles(resolved, angleParams).node
              : resolved;
            const verified = verifyDriveAst(driveAst, inst.joint.value);
            referenced = verified.referenced;
            isEvaluable = verified.isEvaluable;
          }
        }
        const raw: RawPhysicalJoint = {
          id,
          name: inst.name,
          subsystem,
          joint: inst.joint,
          worldOrigin: cleanV(addV(mulMV(rotation, inst.joint.origin), translation)),
          worldAxis: cleanV(normalize(worldAxisRaw, UNIT_AXES[inst.joint.axis])),
          affectedParts,
          aliasedFromPrefix,
          ownPrefix: path,
          driveAst,
          referencedParams: referenced,
          isEvaluable,
        };
        rawJoints.push(raw);
        rawJointById.set(id, raw);
      }
      const nearestJoint = inst.joint ? id : carrier;
      carrierOf.set(id, nearestJoint);
      if (inst.kind === "body") {
        leaves.push({ id, carrier: nearestJoint });
        leafCarrier.set(id, nearestJoint);
      } else {
        const childAsm = assemblies.get(inst.child);
        const childScope = childAsm
          ? buildChildScope(childAsm, id, bindings, namespace)
          : { bindings: new Map<string, SExpr>(), usesParentParam: false };
        let childAliasedFrom = aliasedFromPrefix;
        if (!childAliasedFrom && childAsm?.of) {
          const existingOwner = firstInstanceBySpecAsm.get(childAsm.name);
          if (!existingOwner) {
            firstInstanceBySpecAsm.set(childAsm.name, id);
          } else if (existingOwner !== id && childScope.usesParentParam) {
            childAliasedFrom = existingOwner;
          }
        }
        const start = leaves.length;
        walk(
          inst.child,
          mulMM(rotation, inst.rotation),
          addV(mulMV(rotation, inst.translation), translation),
          id,
          nearestJoint,
          humanizeJointName(inst.name),
          childScope.bindings,
          childAliasedFrom,
          stack,
        );
        if (leaves.length === start) partsByJointId.get(id)?.push(id);
      }
    }
    stack.delete(asmName);
  };

  const rootAsm = assemblies.get(rootName)!;
  const rootScope = buildChildScope(rootAsm, rootName, new Map(), namespaceOfAssembly(rootAsm));
  walk(rootName, IDENTITY, [0, 0, 0], rootName, null, null, rootScope.bindings, null, new Set());

  // Resolve full physical joint ancestor chains and assign every leaf body to its carrying joints.
  const fullChain = (start: string | null): string[] => {
    const seen = new Set<string>();
    const result: string[] = [];
    let id = start;
    while (id !== null && parents.has(id)) {
      if (seen.has(id)) return [];
      seen.add(id);
      result.push(id);
      id = parents.get(id) ?? null;
    }
    return result;
  };
  /** The one joint that carries all a wiring's part rides; none (undefined) where those move apart. */
  const riddenJoint = (id: string, depth = 0): string | null | undefined => {
    const parts = ridesOf.get(id);
    if (!parts?.length || depth > MAX_DEPTH) return carrierOf.get(id);
    const joints = new Set(
      // (A crimp is on a pin of its plug, which rides a part itself.)
      parts.map((part) => (ridesOf.has(part) ? riddenJoint(part, depth + 1) : carrierOf.get(part))),
    );
    return joints.size === 1 ? [...joints][0] : undefined;
  };
  for (const { id, carrier } of leaves) {
    const owners = fullChain(ridesOf.has(id) ? (riddenJoint(id) ?? carrier) : carrier);
    if (!owners.length) partsByJointId.get(id)?.push(id);
    for (const owner of owners) partsByJointId.get(owner)?.push(id);
  }

  // Resolve mechanical `(relate ...)` endpoints to their nearest carrying physical joint.
  const resolveEndpointToJoint = (endpointPath: string): string | null => {
    if (rawJointById.has(endpointPath)) return endpointPath;
    if (leafCarrier.has(endpointPath)) {
      const c = leafCarrier.get(endpointPath) ?? null;
      return c && rawJointById.has(c) ? c : null;
    }
    let current = endpointPath;
    while (current.includes("/")) {
      current = parentPathOf(current);
      if (rawJointById.has(current)) return current;
    }
    return null;
  };

  interface CouplingEdge {
    readonly a: string;
    readonly b: string;
    readonly kind: string;
  }
  const couplingEdges: CouplingEdge[] = [];
  const relNeighbors = new Map<
    string,
    Array<{ readonly partner: string; readonly kind: string }>
  >();
  for (const rel of recordedRelations) {
    const ja = resolveEndpointToJoint(rel.a);
    const jb = resolveEndpointToJoint(rel.b);
    if (!ja || !jb || ja === jb) continue;
    couplingEdges.push({ a: ja, b: jb, kind: rel.kind });
    const listA = relNeighbors.get(ja) ?? [];
    listA.push({ partner: jb, kind: rel.kind });
    relNeighbors.set(ja, listA);
    const listB = relNeighbors.get(jb) ?? [];
    listB.push({ partner: ja, kind: rel.kind });
    relNeighbors.set(jb, listB);
  }

  // Recover exact kinematics for kernel-deduplicated specializations (e.g. swerve motors whose
  // default pose evaluates to 0) by matching their `(relate ...)` partner chains to their canonical twin.
  for (const raw of rawJoints) {
    if (!raw.aliasedFromPrefix || raw.isEvaluable) continue;
    const relSuffix = raw.id.slice(raw.ownPrefix.length);
    const twinId = `${raw.aliasedFromPrefix}${relSuffix}`;
    const twin = rawJointById.get(twinId);
    if (!twin?.isEvaluable || !twin.driveAst || twin.referencedParams.size === 0) continue;
    const myRels = relNeighbors.get(raw.id) ?? [];
    const twinRels = relNeighbors.get(twin.id) ?? [];
    const matchedRel = myRels.find((r) => twinRels.some((tr) => tr.kind === r.kind));
    if (!matchedRel) continue;
    const twinRel = twinRels.find((tr) => tr.kind === matchedRel.kind)!;
    const myChain = fullChain(matchedRel.partner)
      .map((id) => rawJointById.get(id))
      .filter((j): j is RawPhysicalJoint => Boolean(j?.isEvaluable));
    const twinChain = fullChain(twinRel.partner)
      .map((id) => rawJointById.get(id))
      .filter((j): j is RawPhysicalJoint => Boolean(j?.isEvaluable));
    if (myChain.length !== twinChain.length || myChain.length === 0) continue;
    const replacements = new Map<string, SExpr>();
    let matchedAll = true;
    for (let i = 0; i < myChain.length; i += 1) {
      const twinParams = [...twinChain[i]!.referencedParams];
      const myParams = [...myChain[i]!.referencedParams];
      if (twinParams.length !== 1 || myParams.length !== 1) {
        matchedAll = false;
        break;
      }
      const p1Key = twinParams[0]!;
      const p2Key = myParams[0]!;
      const d1 = canonicalParams.get(p1Key)?.defaultValue ?? null;
      const d2 = canonicalParams.get(p2Key)?.defaultValue ?? null;
      if (d1 === null || d2 === null) {
        matchedAll = false;
        break;
      }
      // Shift p2 about its own default so `(- p1 d1)` maps identically to `(- p2 d2)`.
      replacements.set(p1Key, {
        kind: "list",
        items: [
          { kind: "sym", name: "+" },
          {
            kind: "list",
            items: [
              { kind: "sym", name: "-" },
              { kind: "var", key: p2Key },
              { kind: "num", value: d2 },
            ],
          },
          { kind: "num", value: d1 },
        ],
      });
    }
    if (!matchedAll) continue;
    let coversAll = true;
    for (const key of twin.referencedParams) {
      if (!replacements.has(key)) {
        coversAll = false;
        break;
      }
    }
    if (!coversAll) continue;
    const recoveredAst = substituteVars(twin.driveAst, replacements);
    const verified = verifyDriveAst(recoveredAst, raw.joint.value);
    if (verified.isEvaluable) {
      raw.driveAst = recoveredAst;
      raw.referencedParams = verified.referenced;
      raw.isEvaluable = true;
    }
  }

  // Build undirected mechanical coupling graph: edges from `(relate ...)` and shared parameters.
  const adjacency = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (a === b) return;
    let sa = adjacency.get(a);
    if (!sa) {
      sa = new Set();
      adjacency.set(a, sa);
    }
    sa.add(b);
    let sb = adjacency.get(b);
    if (!sb) {
      sb = new Set();
      adjacency.set(b, sb);
    }
    sb.add(a);
  };
  for (const edge of couplingEdges) link(edge.a, edge.b);
  const jointsByParam = new Map<string, RawPhysicalJoint[]>();
  for (const raw of rawJoints) {
    for (const key of raw.referencedParams) {
      let list = jointsByParam.get(key);
      if (!list) {
        list = [];
        jointsByParam.set(key, list);
      }
      list.push(raw);
    }
  }
  for (const group of jointsByParam.values()) {
    for (let i = 1; i < group.length; i += 1) link(group[0]!.id, group[i]!.id);
  }

  // Find connected components in first-seen joint order.
  const visited = new Set<string>();
  const components: RawPhysicalJoint[][] = [];
  for (const raw of rawJoints) {
    if (visited.has(raw.id)) continue;
    const comp: RawPhysicalJoint[] = [];
    const queue = [raw.id];
    visited.add(raw.id);
    while (queue.length > 0) {
      const current = queue.shift()!;
      const node = rawJointById.get(current);
      if (node) comp.push(node);
      for (const next of adjacency.get(current) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    components.push(comp);
  }

  type DraftControl = Omit<InkJointDescriptor, "label"> & { readonly baseLabel: string };
  const draftControls: DraftControl[] = [];
  const activePhysicalIds = new Set<string>();
  const controlsByParam = new Map<string, string[]>();
  /** Records that top-level parameter `key` poses control `controlId`. */
  const linkParam = (key: string, controlId: string) => {
    const param = canonicalParams.get(key);
    if (!param?.isTopLevel) return;
    const ids = controlsByParam.get(param.name);
    if (!ids) controlsByParam.set(param.name, [controlId]);
    else if (!ids.includes(controlId)) ids.push(controlId);
  };

  /**
   * The joint values a lone joint reaches with the one parameter driving it inside that
   * parameter's declared `(limits lo hi)`: posing it further would show what the kernel refuses
   * to build. Null when nothing is declared, or the drive reads more than that one parameter.
   */
  const declaredReach = (raw: RawPhysicalJoint): readonly [number, number] | null => {
    const keys = [...raw.referencedParams];
    const declared = keys.length === 1 ? paramLimits.get(keys[0]!) : undefined;
    if (!declared || !raw.driveAst || !raw.isEvaluable) return null;
    const ast = raw.driveAst;
    const key = keys[0]!;
    const [lo, hi] = declared;
    // The joint's own value is reached at the parameter's default, inside its limits.
    let min = raw.joint.value;
    let max = raw.joint.value;
    // The image of an interval: exact at both ends of an affine drive, sampled finely otherwise.
    for (let i = 0; i <= REACH_SAMPLES; i += 1) {
      const y = evalSexpNode(ast, { [key]: lo + ((hi - lo) * i) / REACH_SAMPLES });
      if (y === null || !Number.isFinite(y)) continue;
      min = Math.min(min, y);
      max = Math.max(max, y);
    }
    return max > min ? [min, max] : null;
  };

  for (const comp of components) {
    // Standalone uncoupled joint: preserve exact legacy 1:1 behavior.
    if (comp.length === 1) {
      const raw = comp[0]!;
      const classified = withinDeclaredReach(classify(raw.joint), declaredReach(raw));
      if (!classified) continue;
      activePhysicalIds.add(raw.id);
      for (const key of raw.referencedParams) linkParam(key, raw.id);
      draftControls.push({
        id: raw.id,
        name: raw.name,
        baseLabel: humanizeJointName(raw.name),
        subsystem: raw.subsystem,
        kind: raw.joint.kind,
        axis: raw.joint.axis,
        worldOrigin: raw.worldOrigin,
        worldAxis: raw.worldAxis,
        controlKind: classified.controlKind,
        defaultValue: raw.joint.value,
        limits: classified.limits,
        speedLimits: classified.speedLimits,
        defaultSpeed: classified.defaultSpeed,
        readsT: raw.joint.readsT,
        affectedParts: raw.affectedParts,
        parentJointId: null,
      });
      continue;
    }

    // Coupled component: fail safe if any moving joint cannot be evaluated cleanly.
    const isFixedConstantJoint = (raw: RawPhysicalJoint): boolean =>
      raw.isEvaluable &&
      raw.referencedParams.size === 0 &&
      !raw.joint.readsT &&
      raw.joint.limits === null &&
      raw.joint.speedLimits === null;
    const movingJoints = comp.filter((raw) => !isFixedConstantJoint(raw));
    if (movingJoints.length === 0) continue;
    const componentValid = movingJoints.every(
      (raw) => raw.isEvaluable && raw.driveAst !== null && raw.referencedParams.size > 0,
    );
    if (!componentValid) continue;

    // Collect distinct canonical parameters driving this coupled component in first-seen order.
    const paramOrder: string[] = [];
    const seenParams = new Set<string>();
    for (const raw of movingJoints) {
      for (const key of raw.referencedParams) {
        if (!seenParams.has(key)) {
          seenParams.add(key);
          paramOrder.push(key);
        }
      }
    }

    // Base default environment for all parameters in this component.
    const baseEnv: Record<string, number> = {};
    let defaultsComplete = true;
    for (const key of paramOrder) {
      const defVal = canonicalParams.get(key)?.defaultValue ?? null;
      if (defVal === null) {
        defaultsComplete = false;
        break;
      }
      baseEnv[key] = defVal;
    }
    if (!defaultsComplete) continue;

    // Identify interactive parameters.
    const interactiveParamKeys = paramOrder.filter((key) => {
      const param = canonicalParams.get(key);
      if (!param) return false;
      const driven = movingJoints.filter((raw) => raw.referencedParams.has(key));
      return driven.some(
        (raw) =>
          raw.joint.limits !== null ||
          raw.joint.speedLimits !== null ||
          raw.joint.readsT ||
          raw.joint.params.length > 0 ||
          param.isTopLevel,
      );
    });
    if (interactiveParamKeys.length === 0) continue;

    const interactiveSet = new Set(interactiveParamKeys);
    const controlIdByParam = new Map<string, string>();
    for (const key of interactiveParamKeys) controlIdByParam.set(key, key);

    // Precompute each control's properties; if any control has no physically valid range, fail safe.
    interface PendingControl {
      readonly paramKey: string;
      readonly param: CanonicalParam;
      readonly driven: readonly RawPhysicalJoint[];
      readonly primary: RawPhysicalJoint;
      readonly primaryPool: readonly RawPhysicalJoint[];
      readonly subsystem: string | null;
      readonly controlKind: "bounded" | "continuous";
      readonly limits: readonly [number, number] | null;
      readonly speedLimits: readonly [number, number] | null;
      readonly defaultSpeed: number;
      readonly readsT: boolean;
    }
    const pendingControls: PendingControl[] = [];
    let componentAborted = false;

    for (const paramKey of interactiveParamKeys) {
      const param = canonicalParams.get(paramKey)!;
      const p0 = baseEnv[paramKey]!;
      const driven = movingJoints.filter((raw) => raw.referencedParams.has(paramKey));
      const exclusive = driven.filter((raw) => raw.referencedParams.size === 1);
      const primaryPool = exclusive.length > 0 ? exclusive : driven;

      // Where every joint this parameter drives is defined and inside its stops, and the
      // parameter inside its own declared `(limits lo hi)`: the kernel refuses a value past them.
      const domain = solveParamDomain(driven, paramKey, p0, baseEnv);
      const declared = paramLimits.get(paramKey) ?? null;
      const reach = domain && intersectRanges(domain.range, declared);
      if (!domain || !reach) {
        componentAborted = true;
        break;
      }
      const hasLimits = driven.some((raw) => raw.joint.limits !== null) || declared !== null;
      const solvedLimits = hasLimits ? reach : null;

      // Pick primary joint (for kind/axis/anchor): prefer explicit limits, else non-rotor, slope ~ 1.
      const slopeDistToOne = (raw: RawPhysicalJoint): number => {
        const slope = estimateSlope(raw.driveAst!, paramKey, p0, baseEnv);
        return slope === null ? Number.POSITIVE_INFINITY : Math.abs(Math.abs(slope) - 1);
      };
      const limitedPool = primaryPool.filter((raw) => raw.joint.limits !== null);
      const nonRotorPool = primaryPool.filter((raw) => raw.name !== "rotor");
      const pickFrom =
        limitedPool.length > 0 ? limitedPool : nonRotorPool.length > 0 ? nonRotorPool : primaryPool;
      const primary = [...pickFrom].sort((a, b) => slopeDistToOne(a) - slopeDistToOne(b))[0]!;

      const readsT = driven.some((raw) => raw.joint.readsT);
      const declaresSpeed = driven.some((raw) => raw.joint.speedLimits !== null);
      let controlKind: "bounded" | "continuous";
      let limits: readonly [number, number] | null;
      if (solvedLimits) {
        controlKind = "bounded";
        limits = solvedLimits;
      } else if (declaresSpeed || readsT) {
        // A spinning control must keep every slave defined wherever it turns.
        if (!domain.open[0] || !domain.open[1]) {
          componentAborted = true;
          break;
        }
        controlKind = "continuous";
        limits = null;
      } else {
        controlKind = "bounded";
        const [lo, hi] = DEFAULT_PARAM_RANGE[primary.joint.kind];
        limits = intersectRanges([Math.min(lo, p0), Math.max(hi, p0)], reach);
        if (!limits) {
          componentAborted = true;
          break;
        }
      }

      pendingControls.push({
        paramKey,
        param,
        driven,
        primary,
        primaryPool,
        subsystem: null,
        controlKind,
        limits,
        speedLimits: null,
        defaultSpeed: 0,
        readsT,
      });
    }
    if (componentAborted) continue;

    // Multi-parameter joints must hold for every combination of their controls, not one at a time.
    const boundedRanges = new Map<string, readonly [number, number]>();
    for (const ctrl of pendingControls) {
      if (ctrl.controlKind === "bounded" && ctrl.limits)
        boundedRanges.set(ctrl.paramKey, ctrl.limits);
    }
    if (!fitMultiParamBoxes(movingJoints, boundedRanges, baseEnv)) continue;

    for (let index = 0; index < pendingControls.length; index += 1) {
      const ctrl = pendingControls[index]!;
      const { paramKey, driven, primary, primaryPool } = ctrl;
      const p0 = baseEnv[paramKey]!;
      const limits = boundedRanges.get(paramKey) ?? ctrl.limits;

      // Speed limits from every driven joint, sampled along the control's travel.
      const travel: readonly [number, number] = limits ?? [
        p0 - SPIN_SLOPE_WINDOW,
        p0 + SPIN_SLOPE_WINDOW,
      ];
      let speedLimits: readonly [number, number] | null = null;
      for (const sj of driven) {
        if (!sj.joint.speedLimits) continue;
        const solved = solveParamSpeedLimits(sj, paramKey, baseEnv, travel);
        if (solved === null) continue;
        speedLimits = solved === "empty" ? null : intersectRanges(speedLimits, solved);
        if (!speedLimits) {
          componentAborted = true;
          break;
        }
      }
      if (componentAborted) break;
      let defaultSpeed = 0;
      if (ctrl.controlKind === "continuous") {
        speedLimits ??= DEFAULT_SPEED_RANGE[primary.joint.kind];
        defaultSpeed = defaultContinuousSpeed(primary.joint.kind, speedLimits);
      }

      // Subsystem from the LCA of the primary mechanism joints, stepping out of joint/motor containers.
      let lca = lowestCommonAncestor(primaryPool.map((raw) => parentPathOf(raw.id)));
      while (
        lca !== rootName &&
        lca.includes("/") &&
        (rawJointById.has(lca) || motorContainerPaths.has(lca))
      ) {
        lca = parentPathOf(lca);
      }
      const subsystem =
        lca && lca !== rootName ? humanizeJointName(lca.slice(lca.lastIndexOf("/") + 1)) : null;

      pendingControls[index] = { ...ctrl, subsystem, limits, speedLimits, defaultSpeed };
    }
    if (componentAborted) continue;

    // Inline any non-interactive parameters to their numeric defaults so every emitted
    // `coupledJoint` is closed over the emitted control IDs.
    const fixedParamReplacements = new Map<string, SExpr>();
    for (const key of paramOrder) {
      if (!interactiveSet.has(key)) {
        fixedParamReplacements.set(key, { kind: "num", value: baseEnv[key]! });
      }
    }

    // A parameter control's slider moves the parameter, not its primary joint, so it reads in the
    // parameter's own unit. A unitless one reads as its joint only where it moves it one to one
    // (a bare `(turn z a)`); a normalized stroke driving a linkage is dimensionless.
    const paramControlUnit = (paramKey: string, primary: RawPhysicalJoint): string | null => {
      const unit = paramUnits.get(paramKey) ?? (angleParams.has(paramKey) ? "deg" : null);
      if (unit) return unit;
      const linear = affineSlope(primary.driveAst!, paramKey, baseEnv[paramKey]!, baseEnv);
      return linear && Math.abs(Math.abs(linear.slope) - 1) <= UNIT_SLOPE_EPSILON
        ? primary.joint.kind === "turn"
          ? "deg"
          : "mm"
        : null;
    };

    for (const ctrl of pendingControls) {
      const coupledJoints: InkCoupledJointDescriptor[] = [];
      const allParts = new Set<string>();
      for (const raw of ctrl.driven) {
        activePhysicalIds.add(raw.id);
        for (const p of raw.affectedParts) allParts.add(p);
        const closedAst =
          fixedParamReplacements.size > 0
            ? substituteVars(raw.driveAst!, fixedParamReplacements)
            : raw.driveAst!;
        const activeKeys = [...raw.referencedParams].filter((k) => interactiveSet.has(k));
        const varNames = buildVarNames(closedAst, activeKeys, canonicalParams);
        const paramControlIds: Record<string, string> = {};
        for (const key of activeKeys) {
          paramControlIds[varNames.get(key)!] = controlIdByParam.get(key)!;
        }
        coupledJoints.push({
          id: raw.id,
          kind: raw.joint.kind,
          worldOrigin: raw.worldOrigin,
          worldAxis: raw.worldAxis,
          defaultValue: clean(raw.joint.value),
          driveExpr: serializeSexp(closedAst, varNames),
          paramControlIds,
          affectedParts: raw.affectedParts,
          parentJointId: null,
          ...(raw.joint.speedLimits ? { speedLimits: raw.joint.speedLimits } : {}),
        });
      }
      linkParam(ctrl.paramKey, controlIdByParam.get(ctrl.paramKey)!);
      draftControls.push({
        id: controlIdByParam.get(ctrl.paramKey)!,
        unit: paramControlUnit(ctrl.paramKey, ctrl.primary),
        name: ctrl.param.name,
        baseLabel: humanizeJointName(ctrl.param.name),
        subsystem: ctrl.subsystem,
        kind: ctrl.primary.joint.kind,
        axis: ctrl.primary.joint.axis,
        worldOrigin: ctrl.primary.worldOrigin,
        worldAxis: ctrl.primary.worldAxis,
        controlKind: ctrl.controlKind,
        defaultValue: clean(baseEnv[ctrl.paramKey]!),
        limits: ctrl.limits,
        speedLimits: ctrl.speedLimits,
        defaultSpeed: ctrl.defaultSpeed,
        readsT: ctrl.readsT,
        affectedParts: [...allParts],
        parentJointId: null,
        coupledJoints,
      });
    }
  }

  // Resolve `parentJointId` across active physical joints (skipping fixed/suppressed joints).
  const activeAncestorOf = (physicalId: string): string | null => {
    const chain = fullChain(physicalId);
    for (let i = 1; i < chain.length; i += 1) {
      if (activePhysicalIds.has(chain[i]!)) return chain[i]!;
    }
    return null;
  };

  const joints = disambiguateLabels(
    draftControls.map((draft) => {
      if (!draft.coupledJoints) {
        return { ...draft, parentJointId: activeAncestorOf(draft.id) };
      }
      return {
        ...draft,
        coupledJoints: draft.coupledJoints.map((cj) => ({
          ...cj,
          parentJointId: activeAncestorOf(cj.id),
        })),
      };
    }),
  );
  return { joints, jointsByParam: controlsByParam };
}

/** Where the catalog keeps the parts one buys, in a checkout and in an installed app. */
const CATALOG_PART = /[\\/]catalog[\\/]parts[\\/]/;

/** Slider steps across a parameter's range: fine enough to feel continuous. */
const PARAM_STEPS = 400;

/** 1, 2 or 5 times a power of ten, at or below `x`. */
function niceStep(x: number): number {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const power = 10 ** Math.floor(Math.log10(x));
  const mantissa = x / power;
  return clean((mantissa >= 5 ? 5 : mantissa >= 2 ? 2 : 1) * power);
}

/**
 * A slider range for a parameter that declares no `(limits ...)`: zero to twice the value (an
 * angle turns a whole revolution, zero gets ±1), stretched over its tolerance band and cases.
 */
function deriveParamLimits(
  value: number,
  unit: string | null,
  reach: readonly number[],
): readonly [number, number] {
  const base: readonly [number, number] = isJointAngleUnit(unit)
    ? [-180, 180]
    : value > 0
      ? [0, 2 * value]
      : value < 0
        ? [2 * value, 0]
        : [-1, 1];
  return [Math.min(base[0], value, ...reach), Math.max(base[1], value, ...reach)];
}

/**
 * Pure: sliders for the params `ink check` says the viewer can preview (`live: "sweep" | "rebuild"`),
 * none for pose-only, claims-only, text, measured, solved or importer-given ones, nor for the
 * insides of a bought part (a motor's length, a shaft's chamfer), nor for one whose `targets` leave
 * out the `target` in view. `jointsByParam` names the joints each one also poses.
 */
export function extractParamsFromCheckJson(
  checkJson: unknown,
  jointsByParam: ReadonlyMap<string, readonly string[]> = new Map(),
  target: string | null = null,
): readonly InkParamDescriptor[] {
  if (!isRecord(checkJson) || !Array.isArray(checkJson.params)) return [];
  const params: InkParamDescriptor[] = [];
  const seen = new Set<string>();
  for (const p of checkJson.params) {
    if (!isRecord(p) || typeof p.name !== "string" || !p.name || seen.has(p.name)) continue;
    if (p.live !== "sweep" && p.live !== "rebuild") continue;
    // A value given by an importing file belongs to that file's author (`set_at`).
    if (!finite(p.value) || (p.set_at !== undefined && p.set_at !== null)) continue;
    if (target && Array.isArray(p.targets) && !p.targets.includes(target)) continue;
    const source = readParamSource(p.source);
    // An imported param is named through its import, so a catalog part opened by itself keeps its own.
    if (p.name.includes(".") && source && CATALOG_PART.test(source.file)) continue;
    seen.add(p.name);
    // Canonical values exactly as the kernel holds them: a bound rounded for show (1/3 as
    // 0.333333333) would lie past the kernel's own and refuse the whole sweep. Labels round.
    const value = p.value;
    const unit = typeof p.unit === "string" && p.unit && p.unit !== "?" ? p.unit : null;
    const cases = Array.isArray(p.cases) ? p.cases.filter(finite) : [];
    const declared = readRange(p.limits);
    const tol = readRange(p.tol) ?? [];
    const limits = declared
      ? ([Math.min(declared[0], value), Math.max(declared[1], value)] as const)
      : deriveParamLimits(value, unit, [...tol, ...cases]);
    // A bare whole number read at load (a count, a mode) moves in whole steps. A sweep reaches
    // geometry smoothly, so even a whole default (a -1 stroke) slides finely.
    const whole =
      p.live === "rebuild" &&
      unit === null &&
      [value, ...limits, ...cases].every((n) => Number.isInteger(n));
    const why = typeof p.live_why === "string" && p.live_why.trim() ? p.live_why.trim() : null;
    const joints = jointsByParam.get(p.name);
    params.push({
      name: p.name,
      label: humanizeJointName(p.name),
      unit,
      defaultValue: value,
      limits: [limits[0], limits[1]],
      limitsDeclared: declared !== null,
      step: whole ? 1 : niceStep((limits[1] - limits[0]) / PARAM_STEPS),
      live: p.live,
      ...(why && p.live === "rebuild" ? { why } : {}),
      ...(cases.length > 1 ? { cases } : {}),
      ...(source ? { source } : {}),
      ...(joints?.length ? { joints: [...joints] } : {}),
    });
  }
  return params;
}

function readParamSource(value: unknown): InkParamSource | null {
  if (!isRecord(value)) return null;
  const { file, line, col, text } = value;
  return typeof file === "string" &&
    file &&
    Number.isInteger(line) &&
    Number.isInteger(col) &&
    typeof text === "string" &&
    text
    ? { file, line: line as number, col: col as number, text }
    : null;
}

export interface JointsModelState {
  readonly fileAbs: string | null;
  readonly target: string | null;
  readonly bundleRevision: number | null;
  /** The engine's hash of every source the built model read; absent while it builds or fails. */
  readonly sourceFingerprint?: string;
}

/** The open model from the engine's `/state` JSON; only an absolute `.ink` path is used. */
export function readJointsModelState(state: unknown): JointsModelState {
  let parsed = state;
  if (typeof state === "string") {
    try {
      parsed = JSON.parse(state);
    } catch {
      parsed = null;
    }
  }
  if (!isRecord(parsed)) return { fileAbs: null, target: null, bundleRevision: null };
  const fileAbs = typeof parsed.fileAbs === "string" ? parsed.fileAbs : "";
  return {
    fileAbs: fileAbs.endsWith(".ink") && NodePath.isAbsolute(fileAbs) ? fileAbs : null,
    target: typeof parsed.target === "string" && parsed.target ? parsed.target : null,
    bundleRevision: finite(parsed.bundleRevision) ? parsed.bundleRevision : null,
    ...(typeof parsed.sourceFingerprint === "string" && parsed.sourceFingerprint
      ? { sourceFingerprint: parsed.sourceFingerprint }
      : {}),
  };
}

/** The `error` (string or `{ message }`) of a JSON envelope, if any. */
function readJsonError(text: string): string | null {
  const error = parseJsonEnvelope(text)?.error;
  if (typeof error === "string") return error;
  return isRecord(error) && typeof error.message === "string" ? error.message : null;
}

function checkFailure(stdout: string, stderr: string, code: number | null): string {
  const fromEnvelope = readJsonError(stdout);
  if (fromEnvelope) return fromEnvelope;
  const tail = stderr.trim().split("\n").slice(-3).join(" ").trim();
  return tail || `ink check exited with code ${code ?? "unknown"}.`;
}

export interface LoadProjectJointsInput {
  /** Supplies `/state` (when `state` is omitted) and the `ink` CLI path (when `inkBin` is omitted). */
  readonly engineHandle?: Pick<InkProjectEngineHandle, "proxyJson" | "getToolbelt" | "status">;
  readonly state?: JointsModelState | null;
  readonly inkBin?: string | null;
  /** The request's: once every request waiting on a check has gone, the check is stopped. */
  readonly signal?: AbortSignal;
}

export interface JointsLoader {
  readonly load: (input: LoadProjectJointsInput) => Promise<InkJointsResponse>;
  readonly cacheSize: () => number;
}

/**
 * Loads joints for the open model, caching by the engine's source fingerprint (or, from an engine
 * without one, by bundle revision and mtime) so repeat requests for unchanged sources never re-run
 * `ink check`. Concurrent requests share one check, which stops once all of them are gone.
 * Never rejects: failures answer `ok: false`.
 */
export function makeJointsLoader(
  options: { readonly runCheck?: RunCli; readonly timeoutMs?: number } = {},
): JointsLoader {
  const runCheck = options.runCheck ?? runInkCli;
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  const cache = new Map<string, Promise<InkJointsResponse>>();
  /** Checks still running, with how many requests wait on each. */
  const running = new Map<Promise<InkJointsResponse>, { waiters: number; stop: () => void }>();

  const runAndParse = async (
    inkBin: string,
    state: JointsModelState & { readonly fileAbs: string },
    signal: AbortSignal,
  ): Promise<InkJointsResponse> => {
    const base = { file: state.fileAbs, bundleRevision: state.bundleRevision };
    const run = await runCheck(inkBin, ["check", state.fileAbs, "--load", "--imports"], {
      cwd: NodePath.dirname(state.fileAbs),
      timeoutMs,
      signal,
    });
    if (signal.aborted) {
      return { ok: false, ...base, joints: [], error: "The joints request was cancelled." };
    }
    if (run.timedOut) {
      return {
        ok: false,
        ...base,
        joints: [],
        error: `ink check timed out after ${timeoutMs} ms.`,
      };
    }
    const parsed = parseJsonEnvelope(run.stdout);
    if (!parsed || parsed.ok === false || !Array.isArray(parsed.assemblies)) {
      return {
        ok: false,
        ...base,
        joints: [],
        error: checkFailure(run.stdout, run.stderr, run.code),
      };
    }
    const { joints, jointsByParam } = extractJointControls(parsed, state.target);
    const params = extractParamsFromCheckJson(parsed, jointsByParam, state.target);
    return { ok: true, ...base, joints, ...(params.length > 0 ? { params } : {}) };
  };

  const load = async (input: LoadProjectJointsInput): Promise<InkJointsResponse> => {
    let state = input.state ?? null;
    if (input.state === undefined && input.engineHandle) {
      const result = await Effect.runPromise(input.engineHandle.proxyJson("GET", "/state"));
      if (result.status !== 200) {
        const reason = readJsonError(new TextDecoder().decode(result.body));
        return {
          ok: false,
          file: null,
          bundleRevision: null,
          joints: [],
          error: reason ?? `ink-engine state is unavailable (HTTP ${result.status}).`,
        };
      }
      state = readJointsModelState(new TextDecoder().decode(result.body));
    }
    if (!state?.fileAbs) return { ok: true, file: null, bundleRevision: null, joints: [] };
    const modelState = { ...state, fileAbs: state.fileAbs };
    const base = { file: modelState.fileAbs, bundleRevision: modelState.bundleRevision };

    const inkBin =
      input.inkBin !== undefined
        ? input.inkBin
        : (input.engineHandle?.getToolbelt().inkBin ?? input.engineHandle?.status().inkCli ?? null);
    if (!inkBin) {
      return {
        ok: false,
        ...base,
        joints: [],
        error: "The ink CLI was not found, so joint controls are unavailable.",
      };
    }

    // The fingerprint names every source the model read, imports included, so a rebuild of
    // unchanged sources (a preview, a new engine revision) reuses the answer.
    const mtimeMs = () => {
      try {
        return NodeFS.statSync(modelState.fileAbs).mtimeMs;
      } catch {
        // A missing file still gets a clean answer from `ink check`.
        return -1;
      }
    };
    const readBefore = mtimeMs();
    const version = modelState.sourceFingerprint
      ? `src:${modelState.sourceFingerprint}`
      : `rev:${modelState.bundleRevision ?? ""}|${readBefore}`;
    const key = `${modelState.fileAbs}|${version}|${modelState.target ?? ""}`;
    let pending = cache.get(key);
    if (!pending) {
      const controller = new AbortController();
      const started = runAndParse(inkBin, modelState, controller.signal).catch(
        (error: unknown): InkJointsResponse => ({
          ok: false,
          ...base,
          joints: [],
          error: formatInkError(error),
        }),
      );
      pending = started;
      running.set(started, { waiters: 0, stop: () => controller.abort() });
      rememberBounded(cache, key, started, CACHE_ENTRIES);
      void started.then((answer) => {
        running.delete(started);
        // Only successful answers stay cached; a failed check (timeout, broken model, every
        // request gone) retries next time. `ink check` reads the disk, not the engine's build, so
        // a save during the check answered for newer sources than the key names.
        if ((!answer.ok || mtimeMs() !== readBefore) && cache.get(key) === started)
          cache.delete(key);
      });
    }
    const job = running.get(pending);
    const signal = input.signal;
    if (job && signal) {
      if (signal.aborted) {
        if (job.waiters === 0) {
          job.stop();
          if (cache.get(key) === pending) cache.delete(key);
        }
      } else {
        job.waiters += 1;
        const leave = () => {
          job.waiters -= 1;
          if (job.waiters > 0 || !running.has(pending)) return;
          job.stop();
          if (cache.get(key) === pending) cache.delete(key);
        };
        signal.addEventListener("abort", leave, { once: true });
        void pending.finally(() => signal.removeEventListener("abort", leave));
      }
    } else if (job) {
      // A caller that cannot cancel keeps the check alive.
      job.waiters += 1;
    }
    return pending;
  };

  return { load, cacheSize: () => cache.size };
}
