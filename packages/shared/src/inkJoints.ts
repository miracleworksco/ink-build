/**
 * The wire shape of Ink Build's interactive joints (`GET /api/ink/joints`), the one evaluator for
 * their kinematic drive formulas, and how spinning drives advance. The server works out each
 * control's physical limits with the evaluator and the viewer moves coupled joints with it, so
 * both agree on every operator and unit, and a server test can drive the viewer's own stepper.
 */

export interface InkCoupledJointDescriptor {
  /** Full physical joint instance path from the root assembly (e.g. "root/robot/intake/j-hopper"). */
  readonly id: string;
  readonly kind: "turn" | "slide";
  /** World-space anchor origin in mm. */
  readonly worldOrigin: readonly [number, number, number];
  /** World-space unit axis vector. */
  readonly worldAxis: readonly [number, number, number];
  /** Value at t=0 / default pose (deg for turn, mm for slide). */
  readonly defaultValue: number;
  /** Safe kinematic S-expression in terms of local variable names from `paramControlIds`. */
  readonly driveExpr: string;
  /** Maps local variable name used in `driveExpr` to the controlling `InkJointDescriptor.id`. */
  readonly paramControlIds: Readonly<Record<string, string>>;
  /** Every leaf body path that moves with this physical joint. */
  readonly affectedParts: readonly string[];
  /** Nearest ancestor physical joint id, or null. */
  readonly parentJointId: string | null;
  /**
   * The physical joint's own speed range (deg/s or mm/s). Each control's `speedLimits` holds with
   * the others at rest; this caps the joint when several controls drive it at once.
   */
  readonly speedLimits?: readonly [number, number] | null;
}

/** One movable joint or coupled mechanism control of the open model. */
export interface InkJointDescriptor {
  /** Full instance path from the root assembly (e.g. "root/shooter/hood"). */
  readonly id: string;
  /** Leaf instance name (e.g. "hood"). */
  readonly name: string;
  /** Human-readable label (e.g. "Hood"); prefixed with the subsystem when two joints collide. */
  readonly label: string;
  /** Parent instance display label when nested (e.g. "Shooter"), else null. */
  readonly subsystem: string | null;
  readonly kind: "turn" | "slide";
  readonly axis: "x" | "y" | "z";
  /** World-space anchor origin in mm. */
  readonly worldOrigin: readonly [number, number, number];
  /** World-space unit axis vector. */
  readonly worldAxis: readonly [number, number, number];
  /** `bounded` joints get a position slider; `continuous` ones are drives with a spin toggle. */
  readonly controlKind: "bounded" | "continuous";
  /**
   * The unit of a control that moves a parameter rather than one joint: `deg`, `mm` or another
   * canonical unit from `ink check`, or null for a dimensionless stroke. Absent for a joint's own
   * control, which reads in deg (turn) or mm (slide). Values, limits and speeds are in this unit.
   */
  readonly unit?: string | null;
  /** Value at t=0 (deg for turn, mm for slide). */
  readonly defaultValue: number;
  /** [lo, hi] in deg or mm when bounded. */
  readonly limits: readonly [number, number] | null;
  /** [lo, hi] in deg/s or mm/s. */
  readonly speedLimits: readonly [number, number] | null;
  /** Default spin/slide speed in deg/s or mm/s for continuous drives (0 when bounded). */
  readonly defaultSpeed: number;
  readonly readsT: boolean;
  /** Every leaf body path that moves with this joint. */
  readonly affectedParts: readonly string[];
  /** Nearest ancestor joint id, or null. */
  readonly parentJointId: string | null;
  /**
   * Physical joints driven in lockstep by this control (including nonlinear linkages and
   * multi-parameter couplings). Omitted for standalone 1:1 uncoupled joints.
   */
  readonly coupledJoints?: readonly InkCoupledJointDescriptor[];
}

/**
 * How the viewer shows a geometry parameter changed, as `ink check` classes it. `sweep`: the engine
 * can reopen once with it as the timeline, so a drag plays at frame rate. `rebuild`: something read
 * it at load (a count, a range, a solve), so each value is a fresh build. Parameters that only pose
 * joints stay joint controls; ones that reach only claims get no slider.
 */
export type InkParamLive = "sweep" | "rebuild";

/** Where a parameter's default is written: `text` is the literal there, byte for byte. */
export interface InkParamSource {
  readonly file: string;
  readonly line: number;
  readonly col: number;
  readonly text: string;
}

/** One geometry parameter of the open model the viewer can preview at another value. */
export interface InkParamDescriptor {
  readonly name: string;
  /** Human-readable label (e.g. "Wall Thickness"). */
  readonly label: string;
  /** Canonical unit from `ink check` (`mm`, `deg`, `s`, ...), or null for a bare number. */
  readonly unit: string | null;
  /** The file's value, in `unit`. */
  readonly defaultValue: number;
  /** Slider range in `unit`: declared with `(limits lo hi)`, else derived around the default. */
  readonly limits: readonly [number, number];
  readonly limitsDeclared: boolean;
  readonly step: number;
  readonly live: InkParamLive;
  /** Why it rebuilds (the site that read it at load), for a tooltip. */
  readonly why?: string;
  /** The values `(cases ...)` names, shown as a segmented control. */
  readonly cases?: readonly number[];
  readonly source?: InkParamSource;
  /**
   * Joint controls this parameter also poses. Their pose is part of the engine's picture while the
   * parameter is previewed, so the viewer homes them rather than posing the joint twice.
   */
  readonly joints?: readonly string[];
}

export interface InkJointsResponse {
  readonly ok: boolean;
  readonly file: string | null;
  readonly bundleRevision: number | null;
  readonly joints: readonly InkJointDescriptor[];
  /** Geometry parameters with a slider; absent from servers or kernels that report none. */
  readonly params?: readonly InkParamDescriptor[];
  readonly error?: string;
}

const MAX_SEXP_DEPTH = 64;
export const MAX_SEXP_NODES = 1024;
const MAX_PARSE_CACHE = 512;

/** A parsed drive formula. `var` nodes stand for resolved parameters and never come from text. */
export type SExpr =
  | { readonly kind: "num"; readonly value: number; readonly angle?: true }
  | { readonly kind: "sym"; readonly name: string }
  | { readonly kind: "var"; readonly key: string }
  | { readonly kind: "str"; readonly value: string }
  | { readonly kind: "list"; readonly items: readonly SExpr[] };

export const BUILTIN_CONSTANTS: Readonly<Record<string, number>> = {
  pi: Math.PI,
  tau: 2 * Math.PI,
  e: Math.E,
};

const UNIT_MULTIPLIERS: Readonly<Record<string, number>> = {
  "": 1,
  mm: 1,
  deg: 1,
  s: 1,
  "deg/s": 1,
  "mm/s": 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
  rad: 180 / Math.PI,
  "rad/s": 180 / Math.PI,
  rpm: 6,
  ms: 0.001,
  min: 60,
  h: 3600,
};

/** Every operator `evalSexpNode` understands. */
export const BUILTIN_OPS = new Set([
  "+",
  "-",
  "*",
  "/",
  "neg",
  "abs",
  "sqrt",
  "min",
  "max",
  "clamp",
  "pow",
  "expt",
  "mod",
  "floor",
  "ceil",
  "round",
  "sign",
  "exp",
  "ln",
  "log",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "atan2",
  "deg->rad",
  "rad->deg",
  "let",
]);

const NUMERIC_ATOM =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)([a-zA-Z°/%][a-zA-Z0-9°/_-]*)?$/;

/** Angle literals and check JSON values both use degrees after normalization. */
export function isJointAngleUnit(unit: unknown): boolean {
  return unit === "deg" || unit === "rad";
}

function parseNumericAtom(atom: string): SExpr | null {
  const match = NUMERIC_ATOM.exec(atom);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return null;
  const unit = match[2] ?? "";
  if (!Object.hasOwn(UNIT_MULTIPLIERS, unit)) return null;
  const value = num * UNIT_MULTIPLIERS[unit]!;
  if (!Number.isFinite(value)) return null;
  return isJointAngleUnit(unit) ? { kind: "num", value, angle: true } : { kind: "num", value };
}

function parseUncached(source: string): SExpr | null {
  const len = source.length;
  let pos = 0;
  let nodes = 0;

  const skipTrivia = () => {
    while (pos < len) {
      const ch = source.charCodeAt(pos);
      if (ch <= 32) {
        pos += 1;
        continue;
      }
      if (ch === 59 /* ; */) {
        while (pos < len && source.charCodeAt(pos) !== 10) pos += 1;
        continue;
      }
      break;
    }
  };

  const readExpr = (depth: number): SExpr | null => {
    if (depth > MAX_SEXP_DEPTH || ++nodes > MAX_SEXP_NODES) return null;
    skipTrivia();
    if (pos >= len) return null;
    const ch = source.charCodeAt(pos);
    if (ch === 40 /* ( */) {
      pos += 1;
      const items: SExpr[] = [];
      while (true) {
        skipTrivia();
        if (pos >= len) return null;
        if (source.charCodeAt(pos) === 41 /* ) */) {
          pos += 1;
          return { kind: "list", items };
        }
        const item = readExpr(depth + 1);
        if (!item) return null;
        items.push(item);
      }
    }
    if (ch === 41 /* ) */) return null;
    if (ch === 34 /* " */) {
      pos += 1;
      let out = "";
      while (pos < len) {
        const c = source.charCodeAt(pos);
        if (c === 92 /* \ */ && pos + 1 < len) {
          out += source[pos + 1]!;
          pos += 2;
          continue;
        }
        if (c === 34 /* " */) {
          pos += 1;
          return { kind: "str", value: out };
        }
        out += source[pos]!;
        pos += 1;
      }
      return null;
    }
    const start = pos;
    while (pos < len) {
      const c = source.charCodeAt(pos);
      if (c <= 32 || c === 40 || c === 41 || c === 59 || c === 34) break;
      pos += 1;
    }
    const atom = source.slice(start, pos);
    if (!atom) return null;
    const num = parseNumericAtom(atom);
    if (num !== null) return num;
    return { kind: "sym", name: atom };
  };

  const expr = readExpr(0);
  if (!expr) return null;
  skipTrivia();
  return pos === len ? expr : null;
}

/**
 * Ink stores both deg and rad in degrees. Keep rotations in those canonical units and
 * make the conversion at trig inputs explicit so the wire formula is self-contained.
 * Track powers through products so dividing one angle by another gives a bare number.
 */
export function resolveJointAngles(
  node: SExpr,
  angleParams: ReadonlySet<string>,
  locals: ReadonlyMap<string, number> = new Map(),
): { node: SExpr; power: number } {
  switch (node.kind) {
    case "num":
      return { node, power: node.angle ? 1 : 0 };
    case "var":
      return { node, power: angleParams.has(node.key) ? 1 : 0 };
    case "sym":
      return { node, power: locals.get(node.name) ?? 0 };
    case "str":
      return { node, power: 0 };
    case "list":
      break;
  }
  const [head, ...rest] = node.items;
  if (head?.kind !== "sym") return { node, power: 0 };
  if (head.name === "let" && rest.length === 2 && rest[0]!.kind === "list") {
    const scope = new Map(locals);
    const bindings: SExpr[] = [];
    for (const binding of rest[0]!.items) {
      if (binding.kind !== "list" || binding.items.length !== 2 || binding.items[0]?.kind !== "sym")
        return { node, power: 0 };
      const name = binding.items[0];
      const value = resolveJointAngles(binding.items[1]!, angleParams, scope);
      scope.set(name.name, value.power);
      bindings.push({ kind: "list", items: [name, value.node] });
    }
    const body = resolveJointAngles(rest[1]!, angleParams, scope);
    return {
      node: { kind: "list", items: [head, { kind: "list", items: bindings }, body.node] },
      power: body.power,
    };
  }
  const args = rest.map((arg) => resolveJointAngles(arg, angleParams, locals));
  const items = args.map((arg) => arg.node);
  let power = 0;
  switch (head.name) {
    case "sin":
    case "cos":
    case "tan":
      if (args[0]?.power === 1) {
        items[0] = { kind: "list", items: [{ kind: "sym", name: "deg->rad" }, items[0]!] };
      }
      break;
    case "rad->deg":
      // The kernel passes an angle through unchanged: its number is already in degrees.
      if (args.length === 1 && args[0]!.power === 1) return { node: items[0]!, power: 0 };
      break;
    case "*":
    case "/":
      power = args.reduce(
        (sum, arg, i) =>
          sum + (head.name === "/" && (i > 0 || args.length === 1) ? -arg.power : arg.power),
        0,
      );
      break;
    case "+":
    case "-":
    case "neg":
    case "abs":
    case "min":
    case "max":
    case "clamp":
    case "floor":
    case "ceil":
    case "round":
    case "mod":
      power = args.find((arg) => arg.power !== 0)?.power ?? 0;
      break;
    case "sqrt":
      power = (args[0]?.power ?? 0) / 2;
      break;
    case "pow":
    case "expt":
      if (items[1]?.kind === "num") power = (args[0]?.power ?? 0) * items[1].value;
      break;
  }
  return { node: { kind: "list", items: [head, ...items] }, power };
}

/** Evaluates `node` with `env` bound, or `null` if it is invalid or not finite. */
export function evalSexpNode(
  node: SExpr,
  env: Readonly<Record<string, number>>,
  depth = 0,
): number | null {
  if (depth > MAX_SEXP_DEPTH) return null;
  switch (node.kind) {
    case "num":
      return Number.isFinite(node.value) ? node.value : null;
    case "str":
      return null;
    case "var": {
      const v = env[node.key];
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    }
    case "sym": {
      if (Object.hasOwn(env, node.name)) {
        const v = env[node.name];
        return typeof v === "number" && Number.isFinite(v) ? v : null;
      }
      if (Object.hasOwn(BUILTIN_CONSTANTS, node.name)) return BUILTIN_CONSTANTS[node.name]!;
      return null;
    }
    case "list": {
      const [head, ...rest] = node.items;
      if (!head || head.kind !== "sym") return null;
      const op = head.name;
      if (op === "let") {
        if (rest.length !== 2 || rest[0]!.kind !== "list") return null;
        const nextEnv: Record<string, number> = { ...env };
        for (const binding of rest[0]!.items) {
          if (binding.kind !== "list" || binding.items.length !== 2) return null;
          const [nameNode, valNode] = binding.items;
          if (nameNode!.kind !== "sym") return null;
          const val = evalSexpNode(valNode!, nextEnv, depth + 1);
          if (val === null) return null;
          nextEnv[nameNode!.name] = val;
        }
        return evalSexpNode(rest[1]!, nextEnv, depth + 1);
      }
      const args: number[] = [];
      for (const arg of rest) {
        const val = evalSexpNode(arg, env, depth + 1);
        if (val === null) return null;
        args.push(val);
      }
      let result: number;
      switch (op) {
        case "+":
          result = args.reduce((a, b) => a + b, 0);
          break;
        case "-":
          if (args.length === 0) return null;
          result = args.length === 1 ? -args[0]! : args.slice(1).reduce((a, b) => a - b, args[0]!);
          break;
        case "*":
          result = args.reduce((a, b) => a * b, 1);
          break;
        case "/":
          if (args.length === 0) return null;
          if (args.length === 1) {
            if (args[0] === 0) return null;
            result = 1 / args[0]!;
          } else {
            result = args[0]!;
            for (let i = 1; i < args.length; i += 1) {
              if (args[i] === 0) return null;
              result /= args[i]!;
            }
          }
          break;
        case "neg":
          if (args.length !== 1) return null;
          result = -args[0]!;
          break;
        case "abs":
          if (args.length !== 1) return null;
          result = Math.abs(args[0]!);
          break;
        case "sqrt":
          if (args.length !== 1 || args[0]! < 0) return null;
          result = Math.sqrt(args[0]!);
          break;
        case "min":
          if (args.length === 0) return null;
          result = Math.min(...args);
          break;
        case "max":
          if (args.length === 0) return null;
          result = Math.max(...args);
          break;
        case "clamp":
          if (args.length !== 3) return null;
          result = Math.min(
            Math.max(args[0]!, Math.min(args[1]!, args[2]!)),
            Math.max(args[1]!, args[2]!),
          );
          break;
        case "pow":
        case "expt":
          if (args.length !== 2) return null;
          result = Math.pow(args[0]!, args[1]!);
          break;
        case "mod":
          if (args.length !== 2 || args[1] === 0) return null;
          result = ((args[0]! % args[1]!) + args[1]!) % args[1]!;
          break;
        case "floor":
          if (args.length !== 1) return null;
          result = Math.floor(args[0]!);
          break;
        case "ceil":
          if (args.length !== 1) return null;
          result = Math.ceil(args[0]!);
          break;
        case "round":
          if (args.length !== 1) return null;
          result = Math.round(args[0]!);
          break;
        case "sign":
          if (args.length !== 1) return null;
          result = Math.sign(args[0]!);
          break;
        case "exp":
          if (args.length !== 1) return null;
          result = Math.exp(args[0]!);
          break;
        case "ln":
        case "log":
          if (args.length !== 1 || args[0]! <= 0) return null;
          result = Math.log(args[0]!);
          break;
        case "sin":
          if (args.length !== 1) return null;
          result = Math.sin(args[0]!);
          break;
        case "cos":
          if (args.length !== 1) return null;
          result = Math.cos(args[0]!);
          break;
        case "tan":
          if (args.length !== 1) return null;
          result = Math.tan(args[0]!);
          break;
        case "asin":
          if (args.length !== 1) return null;
          result = Math.asin(args[0]!);
          break;
        case "acos":
          if (args.length !== 1) return null;
          result = Math.acos(args[0]!);
          break;
        case "atan":
          if (args.length !== 1) return null;
          result = Math.atan(args[0]!);
          break;
        case "atan2":
          if (args.length !== 2) return null;
          result = Math.atan2(args[0]!, args[1]!);
          break;
        case "deg->rad":
          if (args.length !== 1) return null;
          result = (args[0]! * Math.PI) / 180;
          break;
        case "rad->deg":
          if (args.length !== 1) return null;
          result = (args[0]! * 180) / Math.PI;
          break;
        default:
          return null;
      }
      return Number.isFinite(result) ? result : null;
    }
  }
}

const parseCache = new Map<string, SExpr | null>();
const compiledDrives = new WeakMap<SExpr, SExpr>();

/** Parses a drive formula, or `null` if it is malformed or too large. Results are shared: never mutate them. */
export function parseSexp(source: string): SExpr | null {
  const hit = parseCache.get(source);
  if (hit !== undefined) return hit;
  const parsed = parseUncached(source);
  if (parseCache.size >= MAX_PARSE_CACHE) {
    const oldest = parseCache.keys().next().value;
    if (oldest !== undefined) parseCache.delete(oldest);
  }
  parseCache.set(source, parsed);
  return parsed;
}

/** Pure, safe evaluator for serialized kinematic S-expressions. Returns `null` if invalid. */
export function evaluateJointDriveExpr(
  expr: string,
  env: Readonly<Record<string, number>>,
): number | null {
  const ast = parseSexp(expr);
  if (!ast) return null;
  // Compile literal units once per cached formula, outside the viewer's animation loop.
  let drive = compiledDrives.get(ast);
  if (!drive) {
    drive = resolveJointAngles(ast, new Set()).node;
    compiledDrives.set(ast, drive);
  }
  return evalSexpNode(drive, env);
}

/** Below this a joint sits at its default. */
const VALUE_EPSILON = 1e-9;

export type JointNumbers = Readonly<Record<string, number>>;
export type JointFlags = Readonly<Record<string, boolean>>;

export function jointValueOf(joint: InkJointDescriptor, values: JointNumbers): number {
  const value = values[joint.id];
  return typeof value === "number" && Number.isFinite(value) ? value : joint.defaultValue;
}

export function jointSpeedOf(joint: InkJointDescriptor, speeds: JointNumbers): number {
  const speed = speeds[joint.id];
  return typeof speed === "number" && Number.isFinite(speed) ? speed : joint.defaultSpeed;
}

/**
 * Advances each spinning drive by `speed · dt`. Standalone turns wrap to [0, 360) and bounded
 * slides wrap within limits; coupled drives accumulate continuously so non-integer gear and belt
 * ratios never jump on revolution boundaries.
 */
export function advanceSpinningJoints(
  joints: readonly InkJointDescriptor[],
  values: JointNumbers,
  spins: JointFlags,
  speeds: JointNumbers,
  dt: number,
): JointNumbers {
  if (!(dt > 0)) return values;
  const steps = new Map<string, number>();
  for (const joint of joints) {
    if (spins[joint.id] && joint.controlKind === "continuous")
      steps.set(joint.id, jointSpeedOf(joint, speeds) * dt);
  }
  limitSharedJointSpeeds(joints, values, steps, dt);
  let next: Record<string, number> | null = null;
  for (const joint of joints) {
    const step = steps.get(joint.id);
    if (step === undefined) continue;
    let value = jointValueOf(joint, values) + step;
    if (joint.kind === "turn" && !joint.coupledJoints?.length) {
      value = ((value % 360) + 360) % 360;
    } else if (joint.kind === "slide" && joint.limits) {
      const lo = Math.min(...joint.limits);
      const span = Math.max(...joint.limits) - lo;
      if (span > 0) value = lo + ((((value - lo) % span) + span) % span);
    }
    next ??= { ...values };
    next[joint.id] = value;
  }
  return next ?? values;
}

/**
 * Drives sharing a physical joint (a differential's two motors) each keep within their own limit,
 * but together they can push the joint past its own. Every drive linked through shared joints
 * slows by one factor, so the mechanism keeps its direction and no joint passes its limit.
 */
function limitSharedJointSpeeds(
  joints: readonly InkJointDescriptor[],
  values: JointNumbers,
  steps: Map<string, number>,
  dt: number,
): void {
  const byId = new Map(joints.map((joint) => [joint.id, joint]));
  const root = new Map<string, string>();
  const find = (id: string): string => {
    const parent = root.get(id) ?? id;
    return parent === id ? id : find(parent);
  };
  const scales = new Map<string, number>();
  const seen = new Set<string>();
  for (const control of joints) {
    for (const coupled of control.coupledJoints ?? []) {
      if (seen.has(coupled.id)) continue;
      seen.add(coupled.id);
      const driving = Object.values(coupled.paramControlIds).filter((id) => steps.has(id));
      if (!driving.length) continue;
      for (const id of driving.slice(1)) root.set(find(id), find(driving[0]!));
      const limits = coupled.speedLimits;
      if (!limits) continue;
      const now: Record<string, number> = {};
      const moved: Record<string, number> = {};
      let known = true;
      for (const [name, id] of Object.entries(coupled.paramControlIds)) {
        const owner = byId.get(id);
        if (!owner) known = false;
        else {
          now[name] = jointValueOf(owner, values);
          moved[name] = now[name] + (steps.get(id) ?? 0);
        }
      }
      const from = known ? evaluateJointDriveExpr(coupled.driveExpr, now) : null;
      const to = known ? evaluateJointDriveExpr(coupled.driveExpr, moved) : null;
      if (from === null || to === null) continue;
      const travel = to - from;
      const allowed = (travel > 0 ? Math.max(...limits) : Math.min(...limits)) * dt;
      if (Math.abs(travel) <= Math.abs(allowed) + VALUE_EPSILON) continue;
      const key = driving[0]!;
      scales.set(key, Math.min(scales.get(key) ?? 1, Math.max(0, allowed / travel)));
    }
  }
  if (!scales.size) return;
  const byGroup = new Map<string, number>();
  for (const [id, scale] of scales)
    byGroup.set(find(id), Math.min(byGroup.get(find(id)) ?? 1, scale));
  for (const [id, step] of steps) {
    const scale = byGroup.get(find(id));
    if (scale !== undefined) steps.set(id, step * scale);
  }
}
