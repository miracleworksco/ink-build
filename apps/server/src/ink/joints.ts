// oxlint-disable effecttsgo/node-builtin-import -- Stats the open model and runs `ink check` to read its joints.
/**
 * Interactive joints of the open model from `ink check --load --imports`. Each joint's anchor,
 * rotation and translation are in its parent assembly's frame, so walking down from the root
 * while composing `p_world = R * p_local + t` places every anchor in world space.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";

import type { InkProjectEngineHandle } from "./engine/types.ts";
import {
  formatInkError,
  isRecord,
  parseJsonEnvelope,
  rememberBounded,
  runInkCli,
  type RunCli,
} from "./inkUtil.ts";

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
  readonly controlKind: "bounded" | "continuous";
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
}

export interface InkJointsResponse {
  readonly ok: boolean;
  readonly file: string | null;
  readonly bundleRevision: number | null;
  readonly joints: readonly InkJointDescriptor[];
  readonly error?: string;
}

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

interface CheckJoint {
  readonly kind: "turn" | "slide";
  readonly axis: "x" | "y" | "z";
  readonly origin: Vec3;
  readonly axisLocal: Vec3;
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
    speedLimits: null,
    defaultSpeed: 0,
  };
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

/** Pure: turns `ink check --load --imports` JSON into interactive joint descriptors. */
export function extractJointsFromCheckJson(
  checkJson: unknown,
  targetAssembly?: string | null,
): readonly InkJointDescriptor[] {
  if (!isRecord(checkJson) || !Array.isArray(checkJson.assemblies)) return [];
  const assemblies = new Map<string, readonly CheckInstance[]>();
  for (const asm of checkJson.assemblies) {
    if (!isRecord(asm) || typeof asm.name !== "string") continue;
    const instances = Array.isArray(asm.instances) ? asm.instances : [];
    assemblies.set(
      asm.name,
      instances.map(readInstance).filter((inst): inst is CheckInstance => inst !== null),
    );
  }
  if (assemblies.size === 0) return [];
  const names = [...assemblies.keys()];
  const rootName =
    targetAssembly && assemblies.has(targetAssembly)
      ? targetAssembly
      : assemblies.has("root")
        ? "root"
        : names[names.length - 1]!;

  const parents = new Map<string, string | null>();
  const leaves: Array<{ id: string; carrier: string | null }> = [];
  const parts = new Map<string, string[]>();
  const drafts: Array<Omit<InkJointDescriptor, "label"> & { readonly baseLabel: string }> = [];
  const walk = (
    asmName: string,
    rotation: Mat3,
    translation: Vec3,
    path: string,
    parentJointId: string | null,
    subsystem: string | null,
    stack: Set<string>,
  ) => {
    if (stack.has(asmName) || stack.size >= MAX_DEPTH) return;
    stack.add(asmName);
    for (const inst of assemblies.get(asmName) ?? []) {
      const id = `${path}/${inst.name}`;
      // Omitted on older runtimes and for structural inheritance. Explicit null means unresolved.
      const carrier =
        inst.parentJoint === undefined
          ? parentJointId
          : inst.parentJoint === null
            ? null
            : `${path}/${inst.parentJoint}`;
      if (inst.joint) parents.set(id, carrier);
      const nearestJoint = inst.joint ? id : carrier;
      const classified = inst.joint ? classify(inst.joint) : null;
      if (inst.joint && classified) {
        const affectedParts: string[] = [];
        parts.set(id, affectedParts);
        const worldAxisRaw = mulMV(rotation, inst.joint.axisLocal);
        drafts.push({
          id,
          name: inst.name,
          baseLabel: humanizeJointName(inst.name),
          subsystem,
          kind: inst.joint.kind,
          axis: inst.joint.axis,
          worldOrigin: cleanV(addV(mulMV(rotation, inst.joint.origin), translation)),
          worldAxis: cleanV(normalize(worldAxisRaw, UNIT_AXES[inst.joint.axis])),
          controlKind: classified.controlKind,
          defaultValue: inst.joint.value,
          limits: classified.limits,
          speedLimits: classified.speedLimits,
          defaultSpeed: classified.defaultSpeed,
          readsT: inst.joint.readsT,
          affectedParts,
          parentJointId: null,
        });
      }
      if (inst.kind === "body") {
        leaves.push({ id, carrier: nearestJoint });
      } else {
        const start = leaves.length;
        walk(
          inst.child,
          mulMM(rotation, inst.rotation),
          addV(mulMV(rotation, inst.translation), translation),
          id,
          nearestJoint,
          humanizeJointName(inst.name),
          stack,
        );
        if (leaves.length === start) parts.get(id)?.push(id);
      }
    }
    stack.delete(asmName);
  };
  walk(rootName, IDENTITY, [0, 0, 0], rootName, null, null, new Set());
  // Frame references can point forward or through fixed joints. Resolve only after every
  // occurrence has a path, keeping world anchors in their original structural frame.
  const chain = (start: string | null): string[] => {
    const seen = new Set<string>();
    const result: string[] = [];
    let id = start;
    while (id !== null && parents.has(id)) {
      if (seen.has(id)) return [];
      seen.add(id);
      if (parts.has(id)) result.push(id);
      id = parents.get(id) ?? null;
    }
    return result;
  };
  for (const { id, carrier } of leaves) {
    const owners = chain(carrier);
    if (!owners.length) parts.get(id)?.push(id);
    for (const owner of owners) parts.get(owner)?.push(id);
  }
  return disambiguateLabels(
    drafts.map((draft) => ({
      ...draft,
      parentJointId: chain(draft.id)[1] ?? null,
    })),
  );
}

export interface JointsModelState {
  readonly fileAbs: string | null;
  readonly target: string | null;
  readonly bundleRevision: number | null;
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
}

export interface JointsLoader {
  readonly load: (input: LoadProjectJointsInput) => Promise<InkJointsResponse>;
  readonly cacheSize: () => number;
}

/**
 * Loads joints for the open model, caching by file, bundle revision and mtime so repeat requests
 * for an unchanged model never re-run `ink check`. Never rejects: failures answer `ok: false`.
 */
export function makeJointsLoader(
  options: { readonly runCheck?: RunCli; readonly timeoutMs?: number } = {},
): JointsLoader {
  const runCheck = options.runCheck ?? runInkCli;
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  const cache = new Map<string, Promise<InkJointsResponse>>();

  const runAndParse = async (
    inkBin: string,
    state: JointsModelState & { readonly fileAbs: string },
  ): Promise<InkJointsResponse> => {
    const base = { file: state.fileAbs, bundleRevision: state.bundleRevision };
    const run = await runCheck(inkBin, ["check", state.fileAbs, "--load", "--imports"], {
      cwd: NodePath.dirname(state.fileAbs),
      timeoutMs,
    });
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
    return { ok: true, ...base, joints: extractJointsFromCheckJson(parsed, state.target) };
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

    let mtimeMs = -1;
    try {
      mtimeMs = NodeFS.statSync(modelState.fileAbs).mtimeMs;
    } catch {
      // A missing file still gets a clean answer from `ink check`.
    }
    const key = `${modelState.fileAbs}|${modelState.bundleRevision ?? ""}|${mtimeMs}|${modelState.target ?? ""}`;
    const cached = cache.get(key);
    if (cached) return cached;

    const pending = runAndParse(inkBin, modelState).catch((error: unknown): InkJointsResponse => ({
      ok: false,
      ...base,
      joints: [],
      error: formatInkError(error),
    }));
    rememberBounded(cache, key, pending, CACHE_ENTRIES);
    const answer = await pending;
    // Only successful answers stay cached; a failed check (timeout, broken model) retries next time.
    if (!answer.ok && cache.get(key) === pending) cache.delete(key);
    return answer;
  };

  return { load, cacheSize: () => cache.size };
}
