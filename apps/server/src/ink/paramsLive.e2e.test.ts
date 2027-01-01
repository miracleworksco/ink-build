// oxlint-disable effecttsgo/node-builtin-import -- Writes .ink fixtures for a real ink-engine process.
/**
 * Geometry sliders through Ink Build's routes to a real `ink-engine` and `ink`, asked as the viewer
 * asks. Runs when `INK_E2E_BIN_DIR` holds both binaries (a cargo `target/release`).
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import type { InkJointsResponse, InkParamDescriptor } from "@t3tools/shared/inkJoints";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { spawnInkEngine } from "./engine/spawn.ts";
import { makeInkHttpLayer } from "./http.ts";
import { InkEngineService, createInkEnginePool } from "./InkEngineService.ts";
import { createTempDirTracker, inkTestProcessRunnerLayer, ownerSession } from "./testHelpers.ts";

const BIN_DIR = process.env.INK_E2E_BIN_DIR ?? "";
const { makeTempDir, cleanup } = createTempDirTracker("ink-params-e2e-");

const MODELS: Record<string, string> = {
  // A wall and a lift that sweep, and a count read at load.
  "dims.ink": `(import "std")
(param wall 4 (limits 2 8))
(param lift 0 (limits 0 20))
(param n 2 (limits 1 5))
(body plate (shape (box 20 20 wall)))
(body peg (shape (box 2 2 2)))
(assembly root (instance p plate) (instance q peg (at (move 0 0 (+ 12 lift))))
  (for i (range n) (instance r-$i peg (at (move (* 5 i) 30 0)))))
`,
  // Written in inches and degrees; \`ink check\` and the engine both speak mm and deg.
  "units.ink": `(import "std")
(param wall 0.2in (limits 0.1in 0.4in))
(param tilt 15deg (limits 0deg 45deg))
(body plate (shape (box 20 20 wall)))
(body arm (shape (box 30 2 2)))
(assembly root (instance p plate) (instance a arm (at (rot-z tilt))))
`,
  // The file's own 2 s of motion beside a geometry param and a count.
  "motion.ink": `(import "std")
(t-span 0 2s)
(param wall 4 (limits 2 8))
(param n 2 (limits 1 5))
(body plate (shape (box 20 20 wall)))
(body slider (shape (box 4 1 1)))
(assembly root (instance p plate) (instance s slider (at (move (* 10 (/ t 1s)) 15 0)))
  (for i (range n) (instance r-$i slider (at (move (* 5 i) 30 0)))))
`,
};

type Json = Record<string, any>;
interface Reply {
  readonly status: number;
  readonly body: Json;
}

/** What `paramsRequestBody` (web/src/ink/viewer/inkParams.logic.ts) sends for `values`. */
function viewerParamsBody(
  params: readonly InkParamDescriptor[],
  values: Record<string, number>,
  settle = true,
) {
  const units: Record<string, string> = {};
  for (const param of params)
    if (param.name in values && param.unit) units[param.name] = param.unit;
  return { values, ...(Object.keys(units).length > 0 ? { units } : {}), settle };
}

const depth = (state: Json) => state.bounds.hi[2] - state.bounds.lo[2];

describe.skipIf(!BIN_DIR)("geometry sliders against a real ink-engine", () => {
  const base = "/api/ink";
  let call: (method: string, path: string, body?: unknown) => Promise<Reply>;
  let dispose: () => Promise<void>;

  beforeAll(async () => {
    const fixtures = makeTempDir("fixtures-");
    for (const [name, text] of Object.entries(MODELS))
      NodeFS.writeFileSync(NodePath.join(fixtures, name), text);
    const pool = createInkEnginePool({
      defaultProject: fixtures,
      idleReapMs: 0,
      spawnEngine: (root, _isDefault, stderrBuffer, signal) =>
        spawnInkEngine(NodePath.join(BIN_DIR, "ink-engine"), root, {
          platform: "linux",
          env: { ...process.env, INK_BIN: NodePath.join(BIN_DIR, "ink") },
          ...(stderrBuffer ? { stderrBuffer } : {}),
          ...(signal ? { signal } : {}),
        }),
    });
    await pool.startDefault();
    const auth = "Bearer e2e";
    const layer = makeInkHttpLayer({ resolveProjectRoot: () => Effect.succeed(null) }).pipe(
      Layer.provide(
        Layer.mergeAll(
          inkTestProcessRunnerLayer,
          Layer.succeed(
            EnvironmentAuth.EnvironmentAuth,
            EnvironmentAuth.EnvironmentAuth.of({
              getSessionState: (req: { readonly headers: Record<string, string | undefined> }) =>
                Effect.succeed(
                  req.headers.authorization === auth
                    ? (ownerSession as never)
                    : ({ authenticated: false } as never),
                ),
            } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
          ),
          Layer.succeed(
            AssetSigner.AssetSigner,
            AssetSigner.AssetSigner.of({
              sign: () => Effect.succeed("sig"),
              verify: () => Effect.succeed(true),
            }),
          ),
          Layer.succeed(
            ServerConfig.ServerConfig,
            ServerConfig.ServerConfig.of({
              cwd: fixtures,
              baseDir: fixtures,
            } as unknown as ServerConfig.ServerConfig["Service"]),
          ),
          Layer.succeed(InkEngineService, InkEngineService.of(pool.service)),
        ),
      ),
    );
    const web = HttpRouter.toWebHandler(layer);
    call = async (method, path, body) => {
      const res = await web.handler(
        new Request(`http://localhost${path}`, {
          method,
          headers: { authorization: auth, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
      const text = await res.text();
      return { status: res.status, body: text ? (JSON.parse(text) as Json) : {} };
    };
    dispose = async () => {
      await web.dispose();
      await pool.dispose();
    };
  });

  afterAll(async () => {
    await dispose?.();
    cleanup();
  });

  const state = async () => (await call("GET", `${base}/state`)).body;
  /** The first state past bundle revision `since` whose scene is exact: no preview, nothing to refine. */
  const settled = async (since: number): Promise<Json> => {
    let latest: Json = {};
    await expect
      .poll(async () => {
        latest = await state();
        return (
          latest.build?.state !== "building" &&
          !latest.refining &&
          !latest.buildProgress &&
          latest.bundleRevision > since
        );
      })
      .toBe(true);
    return latest;
  };
  /** Sends a request and answers with its reply and, once it is drawn exactly, the state. */
  const send = async (method: string, path: string, body?: unknown) => {
    const before = (await state()).bundleRevision as number;
    const reply = await call(method, `${base}${path}`, body);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return { reply, state: await settled(before) };
  };
  const reopened = async () =>
    (await call("GET", `${base}/diagnostics`)).body.engine.diagnostics.build
      .reopenedCount as number;
  const open = async (file: string) => {
    const { state: own } = await send("POST", "/open", { file });
    expect(own.build.state, JSON.stringify(own.build)).toBe("ok");
    const reply = await call("GET", `${base}/joints`);
    const answer = reply.body as InkJointsResponse;
    expect(answer.ok, JSON.stringify(answer)).toBe(true);
    return { own, params: answer.params ?? [] };
  };

  it("previews, sweeps, refuses and resets a model with sweep and rebuild params", async () => {
    const { own, params } = await open("dims.ink");
    expect(params.map((p) => [p.name, p.live, p.unit, p.limits, p.defaultValue])).toEqual([
      ["wall", "sweep", null, [2, 8], 4],
      ["lift", "sweep", null, [0, 20], 0],
      ["n", "rebuild", null, [1, 5], 2],
    ]);

    // Grabbing the wall arms it as the timeline, the playhead where the slider stands.
    const armed = await send("POST", "/params/sweep", { name: "wall", lo: 2, hi: 8, value: 4 });
    expect(armed.reply.body.sweep).toEqual({ name: "wall", lo: 2, hi: 8, t: 0 });
    expect(armed.state.timeSpan).toEqual([0, 1]);
    expect(armed.state.t).toBeCloseTo(1 / 3, 12);
    expect(armed.state.params).toBeUndefined();

    // Letting go at 6 builds it exactly and ends the sweep; `ink check` still answers the file's.
    const thick = await send("POST", "/params", viewerParamsBody(params, { wall: 6 }));
    expect([thick.state.params, thick.state.sweep]).toEqual([{ wall: 6 }, undefined]);
    expect(depth(thick.state)).toBeGreaterThan(depth(own));
    // The file's checks and mass describe the wall of 4, not this one of 6: none is shown.
    expect([thick.state.showsFile, thick.state.massState, thick.state.mass]).toEqual([
      false,
      "unavailable",
      null,
    ]);
    const reply = (await call("GET", `${base}/joints`)).body as InkJointsResponse;
    expect(reply.params?.map((p) => p.defaultValue)).toEqual([4, 0, 2]);

    // The lift sweeps over the wall held; letting it go where it was grabbed disarms. Each write
    // names its tab and place in that tab's order, and the model it was made against.
    const expect_ = { instanceId: own.instanceId, file: own.fileAbs, target: own.target };
    const writer = (seq: number, tab = "a") => ({ writer: { tab, seq }, expect: expect_ });
    const lift = await send("POST", "/params/sweep", {
      name: "lift",
      lo: 0,
      hi: 20,
      value: 0,
      values: { wall: 6 },
      units: { wall: "mm" },
      ...writer(2),
    });
    expect([lift.reply.body.arm, lift.reply.body.sweep.owner]).toEqual(["accepted", "a"]);
    expect(lift.state.params).toEqual({ wall: 6 });
    // A late key step from before the grab, and another tab's cleanup, change nothing.
    const late = await call("POST", `${base}/params`, {
      ...viewerParamsBody(params, { wall: 5 }),
      ...writer(1),
    });
    expect([late.status, late.body.stale]).toEqual([409, true]);
    const otherTab = await call("DELETE", `${base}/params/sweep`, writer(1, "b"));
    expect([otherTab.status, otherTab.body.sweep?.name]).toEqual([200, "lift"]);
    const disarmed = await send("DELETE", "/params/sweep", writer(3));
    expect([disarmed.state.sweep, disarmed.state.params]).toEqual([undefined, { wall: 6 }]);

    // A count is read at load: the viewer rebuilds it on the 409's fallback.
    const refused = await call("POST", `${base}/params/sweep`, {
      name: "n",
      lo: 1,
      hi: 5,
      value: 2,
    });
    expect([refused.status, refused.body.fallback]).toEqual([409, "rebuild"]);
    expect(refused.body.why).toMatch(/^sweep: 'n' is read at load \(/);
    expect(refused.body.error).toBe(refused.body.why);
    const counted = await send("POST", "/params", viewerParamsBody(params, { wall: 6, n: 4 }));
    expect(counted.state.params).toEqual({ n: 4, wall: 6 });
    expect(counted.state.parts.length).toBe(own.parts.length + 2);

    // A long session over every slider, more values than the engine keeps: Reset is still kept.
    for (const values of [{ wall: 3 }, { wall: 5, lift: 4 }, { lift: 9 }, { n: 5 }])
      await send("POST", "/params", viewerParamsBody(params, values));
    const hits = await reopened();
    const reset = await send("POST", "/params", viewerParamsBody(params, {}));
    expect([reset.state.params, reset.state.bounds]).toEqual([undefined, own.bounds]);
    expect(reset.state.showsFile).toBe(true);
    expect(await reopened(), "Reset shows the kept scene").toBe(hits + 1);

    // A value past its limits is dropped and said why; a backwards sweep is refused.
    const beyond = await send("POST", "/params", viewerParamsBody(params, { wall: 9 }));
    expect(beyond.state.params).toBeUndefined();
    expect(beyond.state.droppedParams?.[0]?.name).toBe("wall");
    const backwards = await call("POST", `${base}/params/sweep`, { name: "wall", lo: 8, hi: 2 });
    expect(backwards.status).toBe(400);
  });

  it("takes params written in inches and degrees in canonical mm and deg", async () => {
    const { own, params } = await open("units.ink");
    expect(params.map((p) => [p.name, p.live, p.unit, p.limits, p.defaultValue])).toEqual([
      ["wall", "sweep", "mm", [2.54, 10.16], 5.08],
      ["tilt", "sweep", "deg", [0, 45], 15],
    ]);
    // 10 mm, not 10 in: under twice as deep as at 5.08 mm.
    const thick = await send("POST", "/params", viewerParamsBody(params, { wall: 10 }));
    expect([thick.state.params, thick.state.droppedParams]).toEqual([{ wall: 10 }, undefined]);
    expect(depth(thick.state) / depth(own)).toBeGreaterThan(1.5);
    expect(depth(thick.state) / depth(own)).toBeLessThan(2.2);

    const armed = await send("POST", "/params/sweep", { name: "tilt", lo: 0, hi: 45, value: 30 });
    expect(armed.state.t).toBeCloseTo(30 / 45, 12);
    // 45 degrees, not radians: the centred arm's footprint is square, and past the plate's.
    const turned = await send("POST", "/params", viewerParamsBody(params, { wall: 10, tilt: 45 }));
    expect([turned.state.params, turned.state.sweep]).toEqual([{ tilt: 45, wall: 10 }, undefined]);
    const [x, y] = turned.state.bounds.hi as [number, number];
    expect(x).toBeCloseTo(y, 4);
    expect(y).toBeGreaterThan(thick.state.bounds.hi[1] + 1);
    const reset = await send("POST", "/params", viewerParamsBody(params, {}));
    expect(reset.state.bounds).toEqual(own.bounds);
  });

  it("borrows a moving model's timeline and gives it back where it was", async () => {
    const { own, params } = await open("motion.ink");
    expect(own.timeSpan).toEqual([0, 2]);
    expect(params.map((p) => [p.name, p.live])).toEqual([
      ["wall", "sweep"],
      ["n", "rebuild"],
    ]);
    const armed = await send("POST", "/params/sweep", { name: "wall", lo: 2, hi: 8, value: 5 });
    expect(armed.state.timeSpan).toEqual([0, 1]);
    expect(armed.state.sweep).toEqual({ name: "wall", lo: 2, hi: 8, t: own.t });
    expect(armed.state.t).toBeCloseTo(0.5, 12);
    const disarmed = await send("DELETE", "/params/sweep");
    expect([disarmed.state.timeSpan, disarmed.state.t, disarmed.state.sweep]).toEqual([
      [0, 2],
      own.t,
      undefined,
    ]);
    // A count beside the motion rebuilds and keeps the file's own timeline.
    const refused = await call("POST", `${base}/params/sweep`, {
      name: "n",
      lo: 1,
      hi: 5,
      value: 2,
    });
    expect([refused.status, refused.body.fallback]).toEqual([409, "rebuild"]);
    const counted = await send("POST", "/params", viewerParamsBody(params, { n: 4 }));
    expect(counted.state.timeSpan).toEqual([0, 2]);
    expect(counted.state.parts.length).toBe(own.parts.length + 2);
  });
});
