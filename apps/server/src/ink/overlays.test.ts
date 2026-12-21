// oxlint-disable effecttsgo/node-builtin-import -- Fake ink-verify writes its report into a real temp dir.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import type { InkProxyRequest, InkProxyResult } from "./InkEngineService.ts";
import { inkSourceIdentity } from "./inkUtil.ts";
import {
  formatStudyDescriptors,
  makeOverlayBridge,
  overlayPathSegments,
  parseSolveRequest,
  readOverlayScene,
  type EngineRequest,
  type OverlayBridge,
  type OverlayContext,
} from "./overlays.ts";
import type { RunCli } from "./procurement.ts";
import { cliRun } from "./testHelpers.ts";

describe("formatStudyDescriptors", () => {
  it("labels studies by kind in engine order, naming them when a kind repeats", () => {
    expect(
      formatStudyDescriptors([
        { name: "cooling", kind: "thermal" },
        { name: "press", kind: "stress" },
        { name: "vib_modes", kind: "sim" },
        { name: "straight-oil", kind: "flow" },
        { name: "ubend-oil", kind: "flow" },
      ]),
    ).toEqual([
      { name: "cooling", kind: "thermal", label: "Thermal" },
      { name: "press", kind: "stress", label: "Stress" },
      { name: "vib_modes", kind: "sim", label: "Vib modes" },
      { name: "straight-oil", kind: "flow", label: "Flow · Straight oil" },
      { name: "ubend-oil", kind: "flow", label: "Flow · Ubend oil" },
    ]);
  });

  it("keeps the first study of a name, but a flow may share a study's name", () => {
    expect(
      formatStudyDescriptors([
        { name: "a", kind: "thermal" },
        { name: "a", kind: "stress" },
        { name: "a", kind: "flow" },
        { name: "a", kind: "flow" },
      ]),
    ).toEqual([
      { name: "a", kind: "thermal", label: "Thermal" },
      { name: "a", kind: "flow", label: "Flow" },
    ]);
  });

  it("disambiguates colliding humanized names, kind-only collisions, and drops invalid study names", () => {
    expect(
      formatStudyDescriptors([
        { name: "y.hot-side", kind: "stress" },
        { name: "y.hot_side", kind: "stress" },
        { name: "two words", kind: "thermal" },
        { name: "bad()", kind: "flow" },
        { name: "x".repeat(129), kind: "sim" },
      ]),
    ).toEqual([
      { name: "y.hot-side", kind: "stress", label: "Stress · y.hot-side" },
      { name: "y.hot_side", kind: "stress", label: "Stress · y.hot_side" },
    ]);

    expect(
      formatStudyDescriptors([
        { name: "Stress", kind: "sim" },
        { name: "y.bend", kind: "stress" },
      ]),
    ).toEqual([
      { name: "Stress", kind: "sim", label: "Stress" },
      { name: "y.bend", kind: "stress", label: "Stress · y.bend" },
    ]);
  });
});

describe("request parsing", () => {
  it("decodes overlay path segments", () => {
    const prefix = "/api/ink/overlay/";
    expect(overlayPathSegments("/api/ink/overlay/sim%3Acooling%3Atemperature", prefix)).toEqual([
      "sim:cooling:temperature",
    ]);
    expect(
      overlayPathSegments("/api/ink/overlay/verify%3Areport/focus/clash%2F1?x=1", prefix),
    ).toEqual(["verify:report", "focus", "clash/1"]);
    expect(overlayPathSegments("/api/ink/overlay/", prefix)).toBeNull();
    expect(overlayPathSegments("/api/ink/overlay/a//b", prefix)).toBeNull();
    expect(overlayPathSegments("/api/ink/overlay/%E0%A4%A", prefix)).toBeNull();
    expect(overlayPathSegments("/api/ink/other/a", prefix)).toBeNull();
  });

  it("validates solve bodies", () => {
    expect(parseSolveRequest(null)).toEqual({});
    expect(parseSolveRequest({})).toEqual({});
    expect(parseSolveRequest({ study: "" })).toEqual({});
    expect(parseSolveRequest({ study: "cooling" })).toEqual({ study: "cooling" });
    expect(parseSolveRequest({ flow: "feed", field: "Pressure", colormap: "Coolwarm" })).toEqual({
      flow: "feed",
      field: "pressure",
      colormap: "coolwarm",
    });
    expect(parseSolveRequest({ study: "a b" })).toBeNull();
    expect(parseSolveRequest({ flow: "a b" })).toBeNull();
    expect(parseSolveRequest({ flow: "feed", field: "vorticity" })).toBeNull();
    expect(parseSolveRequest({ flow: "feed", colormap: "rainbow" })).toBeNull();
    expect(parseSolveRequest({ study: 3 })).toBeNull();
    expect(parseSolveRequest([])).toBeNull();
  });

  it("reads overlay ids and scene identity from engine state", () => {
    expect(
      readOverlayScene(
        JSON.stringify({
          instanceId: "engine-a",
          caseRevision: 4,
          sourceFingerprint: FINGERPRINT,
          target: "bar",
          timeSpan: [0, 1],
          overlays: [{ id: "verify:report" }, { title: "x" }],
        }),
      ),
    ).toEqual({
      overlayIds: ["verify:report"],
      instanceId: "engine-a",
      caseRevision: 4,
      sourceFingerprint: FINGERPRINT,
      target: "bar",
      timeSpan: [0, 1],
      loading: false,
      buildState: null,
      buildError: null,
      studies: [],
      previewing: null,
    });
    const older = {
      overlayIds: [],
      instanceId: null,
      caseRevision: null,
      sourceFingerprint: null,
      target: null,
      timeSpan: null,
      loading: false,
      buildState: null,
      buildError: null,
      studies: [],
      previewing: null,
    };
    expect(readOverlayScene("{}")).toEqual(older);
    expect(readOverlayScene(JSON.stringify({ sourceFingerprint: null }))).toEqual(older);
    expect(readOverlayScene("not json")).toEqual(older);
  });

  it("names the values a scene previews, asked or drawn, so no file check lands on them", () => {
    const previewing = (state: Record<string, unknown>) =>
      readOverlayScene(JSON.stringify({ showsFile: true, ...state })).previewing;
    expect(previewing({})).toBeNull();
    const wall = previewing({ params: { wall: 6 }, showsFile: false });
    expect(wall).toBeTruthy();
    expect(previewing({ params: { wall: 7 }, showsFile: false })).not.toBe(wall);
    // A sweep asked, or still drawn while Reset rebuilds, is a preview too.
    expect(previewing({ sweep: { name: "lift", lo: 0, hi: 20, t: 4 } })).toBeTruthy();
    expect(previewing({ shownSweep: { name: "lift", lo: 0, hi: 20, t: 4 } })).toBeTruthy();
    expect(previewing({ showsFile: false })).toBeTruthy();
  });

  it("reads the loaded document's studies, skipping malformed and invalid entries", () => {
    const scene = readOverlayScene(
      JSON.stringify({
        studies: [
          { name: "mine", kind: "thermal" },
          { name: "", kind: "stress" },
          { name: "two words", kind: "stress" },
          { name: "bad()", kind: "thermal" },
          { name: "a".repeat(129), kind: "sim" },
          { name: "spin", kind: "modal" },
          { name: 7, kind: "sim" },
          { kind: "flow" },
          "y.x.bend",
          null,
          { name: "y.coolant", kind: "flow" },
        ],
      }),
    );
    expect(scene.studies).toEqual([
      { name: "mine", kind: "thermal" },
      { name: "y.coolant", kind: "flow" },
    ]);
    expect(readOverlayScene(JSON.stringify({ studies: "mine" })).studies).toEqual([]);
  });
});

const FINGERPRINT = "0123456789abcdef0123456789abcdef";

const REPORT = JSON.stringify({
  id: "verify:report",
  title: "Clearance",
  visible: true,
  witnesses: [],
});

const summaryOf = (json: string) => {
  const overlay = JSON.parse(json) as { id: string; title: string };
  return { id: overlay.id, title: overlay.title, visible: true, vectorCount: 0, polylineCount: 0 };
};

function fakeEngine(
  respond?: (request: InkProxyRequest) => { status: number; body: unknown } | undefined,
) {
  const calls: InkProxyRequest[] = [];
  const engine = async (request: InkProxyRequest): Promise<InkProxyResult> => {
    calls.push(request);
    const custom = respond?.(request);
    const answer =
      custom ??
      (request.subpath === "/overlay"
        ? { status: 200, body: summaryOf(String(request.body)) }
        : request.subpath === "/overlay/solve"
          ? {
              status: 200,
              body: {
                id: `sim:${(JSON.parse(String(request.body)) as { study?: string }).study ?? "first"}:temperature`,
                title: "Temperature",
              },
            }
          : { status: 404, body: { error: "not found" } });
    return {
      status: answer.status,
      contentType: "application/json",
      body: new TextEncoder().encode(JSON.stringify(answer.body)),
    };
  };
  return { engine, calls };
}

/** A fake ink-verify that writes `report` to its `--report` path and exits with `code`. */
function fakeVerify(report: string | null, code: number, stdout = "") {
  const calls: Array<{ cli: string; args: readonly string[]; cwd: string }> = [];
  const run: RunCli = async (cli, args, options) => {
    calls.push({ cli, args, cwd: options.cwd });
    const reportPath = args[args.indexOf("--report") + 1];
    if (report !== null && reportPath) NodeFS.writeFileSync(reportPath, report);
    return cliRun(stdout, code);
  };
  return { run, calls };
}

const ctx: OverlayContext = {
  inkCli: "/opt/ink/bin/ink",
  project: "/work/sink",
  fileAbs: "/work/sink/sink.ink",
  bundleRevision: 4,
  engineInstance: 1,
  instanceId: "engine-a",
  sourceFingerprint: FINGERPRINT,
};

/** The report as posted for `ctx`'s scene, carrying the engine's guard fields. */
const guarded = (report: string, scene: OverlayContext = ctx) =>
  JSON.stringify({
    ...(JSON.parse(report) as object),
    instanceId: scene.instanceId,
    bundleRevision: scene.bundleRevision,
    sourceFingerprint: scene.sourceFingerprint,
  });

interface VerifyOutcome {
  readonly status: number;
  readonly events: ReadonlyArray<Record<string, unknown>>;
  readonly overlay?: Record<string, unknown>;
  readonly error?: string;
  readonly cancelled?: boolean;
}

/**
 * Runs `startVerify` to its end. A cached or refused request answers at once; an accepted job ends
 * in `overlay_ready` (`{ overlay }`) or `overlay_failed` (`{ error, cancelled }`).
 */
async function verifyOnce(
  bridge: OverlayBridge,
  scene: OverlayContext,
  engine: EngineRequest,
): Promise<VerifyOutcome> {
  const events: Array<Record<string, unknown>> = [];
  const done = Promise.withResolvers<void>();
  const accepted = await bridge.startVerify(scene, engine, {
    emitEvent: (event) => events.push(event),
    trackJob: () => done.resolve,
  });
  if (accepted.status !== 202) {
    return { status: accepted.status, events, ...(accepted.body as Record<string, unknown>) };
  }
  await done.promise;
  const { type: _type, jobId: _jobId, ...outcome } = events.at(-1) ?? {};
  return { status: accepted.status, events, ...outcome };
}

describe("makeOverlayBridge", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ink-overlays-test-"));
  });
  afterEach(() => {
    NodeFS.rmSync(tmp, { recursive: true, force: true });
  });
  const leftovers = () => NodeFS.readdirSync(tmp);

  it("lists imported studies and flows from /state without reading the model's source", async () => {
    // The open file has no study forms (and is not on disk): every study comes from imports.
    const fileAbs = NodePath.join(tmp, "top.ink");
    const state = JSON.stringify({
      instanceId: "engine-a",
      studies: [
        { name: "mine", kind: "thermal" },
        { name: "y.x.bend", kind: "stress" },
        { name: "y.x.twist", kind: "stress" },
        { name: "y.own", kind: "sim" },
        { name: "y.coolant", kind: "flow" },
      ],
    });
    const expected = [
      { name: "mine", kind: "thermal", label: "Thermal" },
      { name: "y.x.bend", kind: "stress", label: "Stress · Y.x.bend" },
      { name: "y.x.twist", kind: "stress", label: "Stress · Y.x.twist" },
      { name: "y.own", kind: "sim", label: "Y.own" },
      { name: "y.coolant", kind: "flow", label: "Flow" },
    ];
    const bridge = makeOverlayBridge();
    const scene = { ...ctx, fileAbs, ...readOverlayScene(state) };
    expect(await bridge.available(scene)).toEqual({ status: 200, body: { studies: expected } });
    NodeFS.writeFileSync(fileAbs, "(import y)\n(def top (box 1 1 1))\n");
    expect(await bridge.available(scene)).toEqual({ status: 200, body: { studies: expected } });
  });

  it("lists no studies without an open model or from an engine that omits them", async () => {
    const bridge = makeOverlayBridge();
    const scene = readOverlayScene(
      JSON.stringify({ studies: [{ name: "mine", kind: "thermal" }] }),
    );
    expect(await bridge.available({ ...ctx, ...scene, fileAbs: null })).toEqual({
      status: 200,
      body: { studies: [] },
    });
    expect(await bridge.available({ ...ctx, ...readOverlayScene("{}") })).toEqual({
      status: 200,
      body: { studies: [] },
    });
    expect(await bridge.available(ctx)).toEqual({ status: 200, body: { studies: [] } });
  });

  it("runs ink verify through the ink CLI, registers the report and cleans up", async () => {
    const verify = fakeVerify(REPORT, 0);
    const bridge = makeOverlayBridge({ runCli: verify.run, env: {}, tmpDir: () => tmp });
    const { engine, calls } = fakeEngine();
    const answer = await verifyOnce(bridge, ctx, engine);
    expect(answer.overlay).toMatchObject({ id: "verify:report" });
    expect(verify.calls[0]?.cli).toBe("/opt/ink/bin/ink");
    expect(verify.calls[0]?.args.slice(0, 4)).toEqual(["verify", "report", "check", ctx.fileAbs]);
    expect(verify.calls[0]?.args.at(-1)).toBe("--json");
    expect(verify.calls[0]?.cwd).toBe("/work/sink");
    expect(calls).toEqual([
      {
        method: "POST",
        subpath: "/overlay",
        body: guarded(REPORT),
        contentType: "application/json",
      },
    ]);
    expect(leftovers()).toEqual([]);
  });

  it("keeps the clearance finding and contact exceptions on exit 1 without any 3D witnesses", async () => {
    const verify = fakeVerify(
      REPORT,
      1,
      JSON.stringify({
        command: "check",
        passed: false,
        n_undecided: 1,
        n_fasteners_skipped: 2,
        pairs: [
          { passed: true, decided_by: "auto_fastener_contact" },
          { passed: false, decided_by: "auto_fastener_contact" },
          { passed: true, decided_by: "contact_zone" },
        ],
      }),
    );
    const bridge = makeOverlayBridge({
      runCli: verify.run,
      env: { INK_VERIFY_BIN: "/dev/ink-verify" },
      tmpDir: () => tmp,
    });
    const answer = await verifyOnce(bridge, ctx, fakeEngine().engine);
    expect(answer.overlay).toMatchObject({
      title:
        "Clearance not verified · 1 undecided pair · 1 fastener contact allowed automatically · 2 fasteners skipped",
    });
    expect(verify.calls[0]?.cli).toBe("/dev/ink-verify");
    expect(verify.calls[0]?.args.slice(0, 3)).toEqual(["report", "check", ctx.fileAbs]);
  });

  it("re-attaches a report the same engine cleared from the same scene without re-running", async () => {
    const verify = fakeVerify(
      REPORT,
      0,
      JSON.stringify({
        command: "check",
        passed: true,
        pairs: [
          { passed: true, decided_by: "auto_fastener_contact" },
          { passed: true, decided_by: "auto_fastener_contact" },
        ],
      }),
    );
    const bridge = makeOverlayBridge({ runCli: verify.run, env: {}, tmpDir: () => tmp });
    const { engine, calls } = fakeEngine();
    await verifyOnce(bridge, ctx, engine);
    await verifyOnce(bridge, { ...ctx, overlayIds: ["verify:report"] }, engine);
    expect(verify.calls).toHaveLength(1);
    expect(calls).toHaveLength(1);
    await verifyOnce(bridge, { ...ctx, overlayIds: [] }, engine);
    expect(verify.calls).toHaveLength(1);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toBe(calls[0]?.body);
    expect(JSON.parse(String(calls[1]?.body))).toMatchObject({
      title: "Clearance check passed · 2 fastener contacts allowed automatically",
      bundleRevision: ctx.bundleRevision,
    });
    await verifyOnce(bridge, { ...ctx, bundleRevision: 5 }, engine);
    expect(verify.calls).toHaveLength(2);
  });

  it("never re-registers a report on a restarted engine or an edited source", async () => {
    const scenes: Array<[string, OverlayContext]> = [
      ["restarted engine", { ...ctx, instanceId: "engine-b", engineInstance: 2 }],
      ["restarted child, by Build's counter", { ...ctx, engineInstance: 2 }],
      ["restarted engine, by its instance id", { ...ctx, instanceId: "engine-b" }],
      ["same-file edit", { ...ctx, sourceFingerprint: "f".repeat(32) }],
    ];
    for (const [name, scene] of scenes) {
      const verify = fakeVerify(REPORT, 0);
      const bridge = makeOverlayBridge({ runCli: verify.run, env: {}, tmpDir: () => tmp });
      const { engine, calls } = fakeEngine();
      await verifyOnce(bridge, { ...ctx, bundleRevision: 1 }, engine);
      const next = { ...scene, bundleRevision: 1, overlayIds: [] };
      expect((await verifyOnce(bridge, next, engine)).overlay, name).toBeDefined();
      expect(verify.calls, name).toHaveLength(2);
      expect(calls.at(-1)?.body, name).toBe(guarded(REPORT, next));
    }
  });

  it("drops a report the engine refuses as stale, and runs fresh next time", async () => {
    const verify = fakeVerify(REPORT, 0);
    const bridge = makeOverlayBridge({ runCli: verify.run, env: {}, tmpDir: () => tmp });
    let conflict = true;
    const { engine, calls } = fakeEngine((request) =>
      request.subpath === "/overlay" && conflict
        ? { status: 409, body: { error: "overlay does not match the current model" } }
        : undefined,
    );
    const answer = await verifyOnce(bridge, ctx, engine);
    expect(answer).toMatchObject({
      error: expect.stringContaining("model changed"),
      cancelled: true,
    });
    expect(answer).not.toHaveProperty("overlay");
    conflict = false;
    expect((await verifyOnce(bridge, { ...ctx, overlayIds: [] }, engine)).overlay).toBeDefined();
    expect(verify.calls).toHaveLength(2);
    expect(calls).toHaveLength(2);
  });

  it("reports a stale async verify as superseded, never ready", async () => {
    const verify = fakeVerify(REPORT, 0);
    const bridge = makeOverlayBridge({ runCli: verify.run, env: {}, tmpDir: () => tmp });
    const { engine } = fakeEngine((request) =>
      request.subpath === "/overlay" ? { status: 409, body: { error: "stale" } } : undefined,
    );
    const first = await verifyOnce(bridge, ctx, engine);
    expect(first.status).toBe(202);
    expect(first.events.map((event) => event.type)).toEqual(["overlay_progress", "overlay_failed"]);
    expect(first.events[1]).toMatchObject({ cancelled: true });
    expect((await verifyOnce(bridge, { ...ctx, overlayIds: [] }, engine)).status).toBe(202);
    expect(verify.calls).toHaveLength(2);
  });

  it("passes the engine's resolved target to ink-verify and registration guards, and busts cache on target change", async () => {
    const verify = fakeVerify(REPORT, 0);
    const bridge = makeOverlayBridge({ runCli: verify.run, env: {}, tmpDir: () => tmp });
    const { engine, calls } = fakeEngine();
    const onRoot: OverlayContext = { ...ctx, target: "root" };
    const onBar: OverlayContext = { ...ctx, target: "bar", overlayIds: [] };

    expect((await verifyOnce(bridge, onRoot, engine)).overlay).toBeDefined();
    expect(verify.calls[0]?.args).toContain("--target");
    expect(verify.calls[0]?.args[verify.calls[0]!.args.indexOf("--target") + 1]).toBe("root");
    expect(JSON.parse(String(calls[0]!.body))).toMatchObject({
      instanceId: ctx.instanceId,
      bundleRevision: ctx.bundleRevision,
      sourceFingerprint: ctx.sourceFingerprint,
      target: "root",
    });

    // Switching target with the same file/fingerprint/revision must re-run verify with `--target bar`.
    expect((await verifyOnce(bridge, onBar, engine)).overlay).toBeDefined();
    expect(verify.calls).toHaveLength(2);
    expect(verify.calls[1]?.args[verify.calls[1]!.args.indexOf("--target") + 1]).toBe("bar");
    expect(JSON.parse(String(calls[1]!.body))).toMatchObject({ target: "bar" });
  });

  it("evicts a cached report when re-registration returns 409, so a retry runs ink verify fresh", async () => {
    const verify = fakeVerify(REPORT, 0);
    const bridge = makeOverlayBridge({ runCli: verify.run, env: {}, tmpDir: () => tmp });
    let failNext = false;
    const { engine } = fakeEngine((request) =>
      request.subpath === "/overlay" && failNext
        ? { status: 409, body: { error: "stale" } }
        : undefined,
    );
    expect((await verifyOnce(bridge, ctx, engine)).status).toBe(202);
    expect(verify.calls).toHaveLength(1);

    failNext = true;
    const rejected = await verifyOnce(bridge, { ...ctx, overlayIds: [] }, engine);
    expect(rejected.events.at(-1)).toMatchObject({ type: "overlay_failed", cancelled: true });
    expect(verify.calls).toHaveLength(1);

    failNext = false;
    const retried = await verifyOnce(bridge, { ...ctx, overlayIds: [] }, engine);
    expect(retried.events.at(-1)).toMatchObject({ type: "overlay_ready" });
    expect(verify.calls).toHaveLength(2);
  });

  it("evicts a cached report even when an async verify job is cancelled before 409 returns", async () => {
    const verify = fakeVerify(REPORT, 0);
    const bridge = makeOverlayBridge({ runCli: verify.run, env: {}, tmpDir: () => tmp });
    let releaseConflict: (() => void) | null = null;
    let blockNext = false;
    const base = fakeEngine();
    const engine = async (request: InkProxyRequest): Promise<InkProxyResult> => {
      if (request.subpath === "/overlay" && blockNext) {
        return await new Promise<InkProxyResult>((resolve) => {
          releaseConflict = () =>
            resolve({
              status: 409,
              contentType: "application/json",
              body: new TextEncoder().encode(JSON.stringify({ error: "stale" })),
            });
        });
      }
      return base.engine(request);
    };

    // Seed cache with an initial run.
    expect((await verifyOnce(bridge, ctx, engine)).overlay).toBeDefined();
    expect(verify.calls).toHaveLength(1);

    // Start async re-registration that will return 409, cancel it BEFORE the 409 resolves.
    blockNext = true;
    let finished!: () => void;
    const jobDone = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const accepted = await bridge.startVerify({ ...ctx, overlayIds: [] }, engine, {
      emitEvent: () => undefined,
      trackJob: () => finished,
    });
    expect(accepted.status).toBe(202);
    const jobId = (accepted.body as { jobId: string }).jobId;
    await expect.poll(() => releaseConflict !== null).toBe(true);
    await bridge.cancelJob(jobId, engine);
    releaseConflict!();
    await jobDone;

    // A subsequent retry must NOT replay the evicted cached JSON; it must run ink-verify fresh.
    blockNext = false;
    expect((await verifyOnce(bridge, { ...ctx, overlayIds: [] }, engine)).overlay).toBeDefined();
    expect(verify.calls).toHaveLength(2);
  });

  it("refuses to register a report if the model file changed on disk before or while ink-verify ran", async () => {
    const fileAbs = NodePath.join(tmp, "live-edit.ink");
    NodeFS.writeFileSync(fileAbs, "(body a (shape (box 10 10 10)))\n");
    const stateSourceIdentity = inkSourceIdentity(fileAbs);
    expect(stateSourceIdentity).not.toBeNull();

    // 1. Edit happens AFTER `/state` captured sourceIdentity, BEFORE verify starts.
    NodeFS.writeFileSync(fileAbs, "(body a (shape (box 15 10 10)))\n");
    const preEditVerify = fakeVerify(REPORT, 0);
    const bridge1 = makeOverlayBridge({ runCli: preEditVerify.run, env: {}, tmpDir: () => tmp });
    const eng1 = fakeEngine();
    const preEditAnswer = await verifyOnce(
      bridge1,
      { ...ctx, project: tmp, fileAbs, sourceIdentity: stateSourceIdentity },
      eng1.engine,
    );
    expect(preEditAnswer).toMatchObject({
      error: expect.stringContaining("model changed"),
      cancelled: true,
    });
    expect(preEditVerify.calls).toHaveLength(0);
    expect(eng1.calls).toHaveLength(0);

    // 2. Edit happens WHILE ink-verify is running (before the engine watcher reloads).
    const freshIdentity = inkSourceIdentity(fileAbs);
    const runCli: RunCli = async (_cli, args) => {
      const reportPath = args[args.indexOf("--report") + 1]!;
      NodeFS.writeFileSync(reportPath, REPORT);
      NodeFS.writeFileSync(fileAbs, "(body a (shape (box 20 10 10)))\n");
      return cliRun();
    };
    const bridge2 = makeOverlayBridge({ runCli, env: {}, tmpDir: () => tmp });
    const eng2 = fakeEngine();
    const midEditAnswer = await verifyOnce(
      bridge2,
      { ...ctx, project: tmp, fileAbs, sourceIdentity: freshIdentity },
      eng2.engine,
    );
    expect(midEditAnswer).toMatchObject({
      error: expect.stringContaining("model changed"),
      cancelled: true,
    });
    expect(eng2.calls).toHaveLength(0);
  });

  it("guards only by revision for an older engine that reports no scene identity", async () => {
    const verify = fakeVerify(REPORT, 0);
    const bridge = makeOverlayBridge({ runCli: verify.run, env: {}, tmpDir: () => tmp });
    const { engine, calls } = fakeEngine();
    const older: OverlayContext = {
      inkCli: ctx.inkCli,
      project: ctx.project,
      fileAbs: ctx.fileAbs,
      bundleRevision: 4,
    };
    expect((await verifyOnce(bridge, older, engine)).overlay).toBeDefined();
    expect(calls[0]?.body).toBe(JSON.stringify({ ...JSON.parse(REPORT), bundleRevision: 4 }));
  });

  it("shares one ink verify run between concurrent requests for the same scene", async () => {
    const verify = fakeVerify(REPORT, 0);
    const bridge = makeOverlayBridge({ runCli: verify.run, env: {}, tmpDir: () => tmp });
    const { engine, calls } = fakeEngine();
    const [a, b] = await Promise.all([
      verifyOnce(bridge, ctx, engine),
      verifyOnce(bridge, ctx, engine),
    ]);
    expect(a.overlay).toMatchObject({ id: "verify:report" });
    expect(b.overlay).toEqual(a.overlay);
    expect(verify.calls).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("keeps a shared run going while any job still wants it, and stops it when the last cancels", async () => {
    // Each `ink verify` run waits for its own gate, or for cancellation.
    const runs: Array<{ signal: AbortSignal; gate: PromiseWithResolvers<void> }> = [];
    const bridge = makeOverlayBridge({
      env: {},
      tmpDir: () => tmp,
      runCli: async (cli, args, options) => {
        const gate = Promise.withResolvers<void>();
        const signal = options.signal!;
        runs.push({ signal, gate });
        signal.addEventListener("abort", () => gate.resolve());
        await gate.promise;
        return fakeVerify(REPORT, 0).run(cli, args, options);
      },
    });
    const { engine } = fakeEngine();
    const start = (scene: OverlayContext) => {
      const events: Array<Record<string, unknown>> = [];
      const done = Promise.withResolvers<void>();
      const accepted = bridge.startVerify(scene, engine, {
        emitEvent: (event) => events.push(event),
        trackJob: () => done.resolve,
      });
      const jobId = accepted.then((answer) => (answer.body as { jobId: string }).jobId);
      return { jobId, events, done: done.promise };
    };

    // One of two jobs cancels: the run keeps going and the other job still gets the overlay.
    const [first, second] = [start(ctx), start(ctx)];
    await expect.poll(() => runs.length).toBe(1);
    await bridge.cancelJob(await first.jobId, engine);
    expect(runs[0]!.signal.aborted).toBe(false);
    runs[0]!.gate.resolve();
    await Promise.all([first.done, second.done]);
    expect(first.events.at(-1)).toMatchObject({ type: "overlay_failed", cancelled: true });
    expect(second.events.at(-1)).toMatchObject({
      type: "overlay_ready",
      overlay: { id: "verify:report" },
    });
    expect(runs).toHaveLength(1);

    // Both jobs of a new scene cancel: the run is killed, and a later request starts afresh.
    const next = { ...ctx, bundleRevision: 5 };
    const jobs = [start(next), start(next)];
    await expect.poll(() => runs.length).toBe(2);
    await bridge.cancelJob(await jobs[0]!.jobId, engine);
    expect(runs[1]!.signal.aborted).toBe(false);
    await bridge.cancelJob(await jobs[1]!.jobId, engine);
    expect(runs[1]!.signal.aborted).toBe(true);
    await Promise.all(jobs.map((job) => job.done));
    const retry = verifyOnce(bridge, next, engine);
    await expect.poll(() => runs.length).toBe(3);
    runs[2]!.gate.resolve();
    expect((await retry).overlay).toMatchObject({ id: "verify:report" });
    expect(leftovers()).toEqual([]);
  });

  it("answers 501 when Ink Verify is missing or cannot write JSON reports", async () => {
    const none = makeOverlayBridge({ env: {}, tmpDir: () => tmp });
    expect((await verifyOnce(none, { ...ctx, inkCli: null }, fakeEngine().engine)).status).toBe(
      501,
    );

    const old = fakeVerify(
      null,
      2,
      JSON.stringify({
        command: "report",
        passed: false,
        exit_code: 2,
        error: "--report path '/t/report.json' must end with .html, .htm, or .svg",
      }),
    );
    const bridge = makeOverlayBridge({ runCli: old.run, env: {}, tmpDir: () => tmp });
    const answer = await verifyOnce(bridge, ctx, fakeEngine().engine);
    expect(answer).toMatchObject({
      error: expect.stringContaining("Update the plugin"),
      cancelled: false,
    });
    expect(leftovers()).toEqual([]);
  });

  it("answers 422 with the verifier's error, and does not cache failures", async () => {
    const broken = fakeVerify(
      null,
      2,
      JSON.stringify({ passed: false, error: "sink.ink:3: unknown form" }),
    );
    const bridge = makeOverlayBridge({ runCli: broken.run, env: {}, tmpDir: () => tmp });
    const answer = await verifyOnce(bridge, ctx, fakeEngine().engine);
    expect(answer).toMatchObject({ error: "sink.ink:3: unknown form", cancelled: false });
    await verifyOnce(bridge, ctx, fakeEngine().engine);
    expect(broken.calls).toHaveLength(2);
  });

  it("passes an engine rejection through", async () => {
    const verify = fakeVerify(REPORT, 0);
    const bridge = makeOverlayBridge({ runCli: verify.run, env: {}, tmpDir: () => tmp });
    const { engine } = fakeEngine(() => ({ status: 400, body: { error: "bad overlay" } }));
    expect(await verifyOnce(bridge, ctx, engine)).toMatchObject({
      error: "bad overlay",
      cancelled: false,
    });
  });

  it("answers 404 without a model", async () => {
    const bridge = makeOverlayBridge({ env: {}, tmpDir: () => tmp });
    const noModel = { ...ctx, fileAbs: null };
    expect((await verifyOnce(bridge, noModel, fakeEngine().engine)).status).toBe(404);
    expect((await bridge.runSolve(noModel, fakeEngine().engine)).status).toBe(404);
  });

  it("solves a study through the engine, cached per study and revision", async () => {
    const bridge = makeOverlayBridge({ env: {}, tmpDir: () => tmp });
    const { engine, calls } = fakeEngine();
    const answer = await bridge.runSolve(ctx, engine, "cooling");
    expect(answer).toEqual({
      status: 200,
      body: { overlay: { id: "sim:cooling:temperature", title: "Temperature" } },
    });
    expect(calls[0]).toEqual({
      method: "POST",
      subpath: "/overlay/solve",
      body: JSON.stringify({ study: "cooling" }),
      contentType: "application/json",
    });
    await bridge.runSolve(ctx, engine, "cooling");
    expect(calls).toHaveLength(1);
    await bridge.runSolve(ctx, engine);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toBe("{}");
    await bridge.runSolve({ ...ctx, overlayIds: [] }, engine, "cooling");
    expect(calls).toHaveLength(3);
  });

  it("passes solve failures through and rejects bad study names", async () => {
    const bridge = makeOverlayBridge({ env: {}, tmpDir: () => tmp });
    const { engine } = fakeEngine(() => ({ status: 422, body: { error: "no study named x" } }));
    expect(await bridge.runSolve(ctx, engine, "x")).toEqual({
      status: 422,
      body: { error: "no study named x" },
    });
    expect((await bridge.runSolve(ctx, engine, "a (b)")).status).toBe(400);
  });

  it("solves a flow field through the engine and caches per flow, field, and revision", async () => {
    const bridge = makeOverlayBridge({ env: {}, tmpDir: () => tmp });
    const { engine, calls } = fakeEngine((request) => {
      if (request.subpath !== "/overlay/solve") return undefined;
      const body = JSON.parse(String(request.body)) as { flow?: string; field?: string };
      return {
        status: 200,
        body: {
          id: `flow:${body.flow ?? "feed"}:${body.field ?? "velocity"}`,
          title: body.field === "pressure" ? "Pressure" : "Velocity",
        },
      };
    });
    const vel = await bridge.runSolve(ctx, engine, { flow: "feed", field: "velocity" });
    expect(vel).toEqual({
      status: 200,
      body: { overlay: { id: "flow:feed:velocity", title: "Velocity" } },
    });
    expect(calls[0]).toEqual({
      method: "POST",
      subpath: "/overlay/solve",
      body: JSON.stringify({ flow: "feed", field: "velocity" }),
      contentType: "application/json",
    });
    await bridge.runSolve(ctx, engine, { flow: "feed", field: "velocity" });
    expect(calls).toHaveLength(1);
    const press = await bridge.runSolve(ctx, engine, { flow: "feed", field: "pressure" });
    expect(press).toEqual({
      status: 200,
      body: { overlay: { id: "flow:feed:pressure", title: "Pressure" } },
    });
    expect(calls).toHaveLength(2);
  });

  it("starts verification asynchronously with 202 + SSE events and supports cancellation", async () => {
    let signalCliStarted: () => void = () => undefined;
    const cliStarted = new Promise<void>((resolve) => {
      signalCliStarted = resolve;
    });
    let releaseCli: () => void = () => undefined;
    const cliGate = new Promise<void>((resolve) => {
      releaseCli = resolve;
    });
    let signalJobDone: () => void = () => undefined;
    const jobDone = new Promise<void>((resolve) => {
      signalJobDone = resolve;
    });
    const events: Array<Record<string, unknown>> = [];
    const bridge = makeOverlayBridge({
      env: {},
      tmpDir: () => tmp,
      runCli: async (_cli, args) => {
        const reportIdx = args.indexOf("--report");
        const reportPath = reportIdx >= 0 ? args[reportIdx + 1] : null;
        signalCliStarted();
        await cliGate;
        if (reportPath) {
          NodeFS.writeFileSync(
            reportPath,
            JSON.stringify({ id: "verify:clashes", title: "Checks" }),
          );
        }
        return cliRun();
      },
    });
    const { engine } = fakeEngine();
    let tracked = 0;
    const accepted = await bridge.startVerify(ctx, engine, {
      emitEvent: (ev) => events.push(ev),
      trackJob: () => {
        tracked += 1;
        return () => {
          tracked -= 1;
          signalJobDone();
        };
      },
    });
    expect(accepted.status).toBe(202);
    const jobId = (accepted.body as { jobId: string }).jobId;
    expect(jobId).toMatch(/^verify-/);
    expect(tracked).toBe(1);
    expect(events[0]).toMatchObject({ type: "overlay_progress", jobId, stage: "verifying" });

    await cliStarted;
    releaseCli();
    await jobDone;
    expect(tracked).toBe(0);
    expect(events.some((ev) => ev.type === "overlay_ready" && ev.jobId === jobId)).toBe(true);

    // Second call hits cache and returns 200 immediately without spawning another job.
    const cached = await bridge.startVerify({ ...ctx, overlayIds: ["verify:clashes"] }, engine, {
      emitEvent: (ev) => events.push(ev),
    });
    expect(cached.status).toBe(200);
  });

  it("kills a cancelled verify run instead of holding the job until it times out", async () => {
    let seen: AbortSignal | undefined;
    const bridge = makeOverlayBridge({
      env: {},
      tmpDir: () => tmp,
      runCli: (_cli, _args, { signal }) =>
        new Promise((resolve) => {
          seen = signal;
          signal?.addEventListener("abort", () => resolve(cliRun("", null)));
        }),
    });
    let released!: () => void;
    const jobDone = new Promise<void>((resolve) => {
      released = resolve;
    });
    const events: Array<Record<string, unknown>> = [];
    const accepted = await bridge.startVerify(ctx, fakeEngine().engine, {
      emitEvent: (ev) => events.push(ev),
      trackJob: () => released,
    });
    const jobId = (accepted.body as { jobId: string }).jobId;
    await expect.poll(() => seen !== undefined).toBe(true);
    await bridge.cancelJob(jobId, fakeEngine().engine);
    await jobDone;
    expect(seen?.aborted).toBe(true);
    expect(events.filter((ev) => ev.type === "overlay_failed")).toEqual([
      { type: "overlay_failed", jobId, error: "Verification cancelled.", cancelled: true },
    ]);
    expect(leftovers()).toEqual([]);
  });

  it.each(["reading the report", "registering the overlay"])(
    "discards a successful verify cancelled while %s",
    async (phase) => {
      const verify = fakeVerify(REPORT, 0);
      const done = Promise.withResolvers<void>();
      const events: Array<Record<string, unknown>> = [];
      const bridge = makeOverlayBridge({
        env: {},
        tmpDir: () => tmp,
        runCli: async (...args) => {
          const result = await verify.run(...args);
          // Let the CLI return success and the bridge start its asynchronous report read.
          if (phase === "reading the report" && verify.calls.length === 1) setImmediate(cancel);
          return result;
        },
      });
      const { engine, calls } = fakeEngine(() => {
        if (phase === "registering the overlay") cancel();
        return undefined;
      });
      const accepted = await bridge.startVerify(ctx, engine, {
        emitEvent: (event) => events.push(event),
        trackJob: () => done.resolve,
      });
      const jobId = (accepted.body as { jobId: string }).jobId;
      function cancel() {
        void bridge.cancelJob(jobId, engine);
      }
      await done.promise;
      expect(events).toEqual([
        expect.objectContaining({ type: "overlay_progress", jobId }),
        { type: "overlay_failed", jobId, error: "Verification cancelled.", cancelled: true },
      ]);
      expect(leftovers()).toEqual([]);
      expect(calls).toHaveLength(phase === "reading the report" ? 0 : 1);
      expect((await verifyOnce(bridge, ctx, fakeEngine().engine)).overlay).toBeDefined();
      expect(verify.calls).toHaveLength(2);
    },
  );

  it("passes through 202 Accepted from async ink-engine solve and proxies cancelJob", async () => {
    const bridge = makeOverlayBridge({ env: {}, tmpDir: () => tmp });
    const { engine, calls } = fakeEngine((request) => {
      if (request.subpath === "/overlay/solve") {
        return { status: 202, body: { jobId: "solve-99", status: "accepted" } };
      }
      if (request.subpath === "/overlay/solve/solve-99/cancel") {
        return { status: 200, body: { ok: true, cancelled: true } };
      }
      return undefined;
    });

    const solve = await bridge.runSolve(ctx, engine, { flow: "duct", field: "velocity" });
    expect(solve).toEqual({ status: 202, body: { jobId: "solve-99", status: "accepted" } });

    const cancel = await bridge.cancelJob("solve-99", engine);
    expect(cancel).toEqual({ status: 200, body: { ok: true, cancelled: true } });
    expect(calls.some((c) => c.subpath === "/overlay/solve/solve-99/cancel")).toBe(true);
  });
});
