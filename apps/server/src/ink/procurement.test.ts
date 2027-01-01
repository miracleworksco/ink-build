// oxlint-disable effecttsgo/node-builtin-import -- Writes a temp model and part-thumbnail disk cache.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  makeProcurementBridge,
  readEngineModel,
  type ProcurementBridge,
  type CliRun,
  type ProcurementContext,
  type RunCli,
} from "./procurement.ts";
import {
  keepEarlierLiveQuotes,
  parseBomQuery,
  parsePlanRequest,
  slugifyAssembly,
} from "./procurementPacket.ts";
import { procurementContext, type EngineHandle } from "./http/shared.ts";
import { resolveInkCloudConfig } from "./inkCloud.ts";
import { buildInkBackgroundSubprocessEnv, buildInkSubprocessEnv } from "./inkUtil.ts";
import { supplierAccess } from "./supplierAccess.ts";
import { cliRun as ok, createTempDirTracker } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-procurement-");
afterEach(cleanup);
afterEach(() => {
  vi.unstubAllEnvs();
});

const ctx: ProcurementContext = {
  inkCli: "/opt/ink/bin/ink",
  project: "/work/shade",
  fileAbs: "/work/shade/shade.ink",
  modelName: "Window shade",
  bundleRevision: 7,
  benchPath: "/home/me/.ink/bench.json",
};

const CATALOG_REFRESH = { liveCatalog: true, refresh: true };

const ACCOUNT_TOKEN = "account-token-0123456789";
const signedIn = (token = ACCOUNT_TOKEN) =>
  supplierAccess({
    cloud: resolveInkCloudConfig({ INK_CLOUD_API_URL: "https://cloud.example" }),
    cloudAuth: { token, source: "token" },
  });

/** A bridge whose caller has an Ink account, which only a live request reads. */
function signedInBridge(...args: Parameters<typeof makeProcurementBridge>): ProcurementBridge {
  const bridge = makeProcurementBridge(...args);
  return {
    ...bridge,
    plan: (ctx, req, access = signedIn) => bridge.plan(ctx, req, access),
    exportPacket: (ctx, req, access = signedIn) => bridge.exportPacket(ctx, req, access),
  };
}

/** A live plan request from a client that sees the model `ctx` describes. */
const LIVE = { live: true, expectedFileAbs: ctx.fileAbs, expectedRevision: ctx.bundleRevision };

function liveProject() {
  const project = makeTempDir();
  vi.stubEnv("INK_PATH", project);
  const fileAbs = NodePath.join(project, "shade.ink");
  NodeFS.writeFileSync(fileAbs, '(import "std")');
  return { model: { ...ctx, project, fileAbs }, body: { ...LIVE, expectedFileAbs: fileAbs } };
}

const packetEnvelope = (passed: boolean) =>
  JSON.stringify({
    command: "buy",
    passed,
    action: "plan",
    schema_version: "1.0.0",
    assembly_name: "Window shade",
    source_file: "shade.ink",
    live_network_used: false,
    handoffs: [],
    summary: { preflight_failures: passed ? 0 : 1 },
    safety: { order_placed: false, payment_submitted: false, human_approval_required: true },
  });

interface Call {
  readonly args: readonly string[];
  readonly stdin?: string;
  readonly rayonThreads?: string | undefined;
}

/** A fake `ink` whose plugins answer `--version` and whose commands answer from `respond`. */
function fakeCli(
  respond: (args: readonly string[], stdin?: string) => CliRun | Promise<CliRun>,
  installed: readonly string[] = ["bom", "buy"],
  check = () => ok(JSON.stringify({ ok: true, sources: "example" })),
) {
  const calls: Call[] = [];
  const run: RunCli = async (_cli, args, options) => {
    calls.push({
      args,
      rayonThreads: options.env?.RAYON_NUM_THREADS,
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
    });
    if (args[1] === "--version") {
      return installed.includes(args[0] ?? "") ? ok("ink-x 0.1.0") : ok("", 2);
    }
    if (args[0] === "check") return check();
    return respond(args, options.stdin);
  };
  return { run, calls, work: () => calls.filter((c) => c.args[1] !== "--version") };
}

describe("procurement bridge", () => {
  beforeEach(() => {
    vi.stubEnv("INK_OFFLINE", undefined);
  });

  it("opens Parts offline without contacting stores and refuses live price checks", async () => {
    vi.stubEnv("INK_OFFLINE", "1");
    const cli = fakeCli(() => ok(packetEnvelope(true)));
    const access = vi.fn(signedIn);
    const bridge = makeProcurementBridge(cli.run);
    const initial = await bridge.plan(ctx, parsePlanRequest({ live: false, liveCatalog: true }));
    expect(initial.body).toMatchObject({
      live: false,
      liveCatalog: false,
      packet: { live_network_used: false },
    });
    expect(cli.work()[0]?.args).toEqual([
      "buy",
      "plan",
      ctx.fileAbs,
      "--json",
      "--bench",
      ctx.benchPath,
    ]);

    const offline = {
      status: 409,
      body: { error: expect.stringContaining("offline"), code: "offline" },
    };
    for (const request of [CATALOG_REFRESH, LIVE, { ...LIVE, liveVendor: "oshcut" }]) {
      expect(await bridge.plan(ctx, parsePlanRequest(request), access)).toMatchObject(offline);
    }
    expect(await bridge.exportPacket(ctx, parsePlanRequest(LIVE), access)).toMatchObject(offline);
    expect(cli.work()).toHaveLength(1);
    expect(access).not.toHaveBeenCalled();
  });

  it("passes the server's bench file explicitly, or --no-bench and --skip-volume when asked", async () => {
    const cli = fakeCli(() =>
      ok(JSON.stringify({ command: "bom", passed: true, buy_by_vendor: [] })),
    );
    const bridge = signedInBridge(cli.run);

    const on = await bridge.bom(ctx, parseBomQuery(new URLSearchParams("bench=1&volume=1")));
    expect(on.status).toBe(200);
    expect(on.body).toEqual({
      available: true,
      revision: 7,
      scope: "whole-design",
      report: { buy_by_vendor: [] },
    });
    expect(cli.work()[0]?.args).toEqual([
      "bom",
      "/work/shade/shade.ink",
      "--json",
      "--bench",
      "/home/me/.ink/bench.json",
    ]);

    await bridge.bom(ctx, parseBomQuery(new URLSearchParams("bench=0&volume=0")));
    expect(cli.work()[1]?.args).toEqual([
      "bom",
      "/work/shade/shade.ink",
      "--json",
      "--no-bench",
      "--skip-volume",
    ]);
  });

  it("caches the BOM per model revision and shares one run between identical requests", async () => {
    const cli = fakeCli(() => ok(JSON.stringify({ buy_by_vendor: [] })));
    const bridge = signedInBridge(cli.run);
    const query = parseBomQuery(new URLSearchParams());
    await Promise.all([bridge.bom(ctx, query), bridge.bom(ctx, query)]);
    await bridge.bom(ctx, query);
    expect(cli.work()).toHaveLength(1);
    await bridge.bom({ ...ctx, bundleRevision: 8 }, query);
    expect(cli.work()).toHaveLength(2);
  });

  it("retires a shared Parts run without another request and releases the wait", async () => {
    const started = Promise.withResolvers<AbortSignal | undefined>();
    const finish = Promise.withResolvers<void>();
    const bridge = signedInBridge(async (_, args, { signal }) => {
      if (args[1] === "--version") return ok();
      started.resolve(signal);
      await finish.promise;
      return ok(JSON.stringify({ buy_by_vendor: [] }));
    });
    const release = vi.fn();
    const watch = vi.fn((_engine: number, _revision: number, _retire: () => void) => release);
    const request = () =>
      bridge.bom({ ...ctx, engineInstance: 3 }, parseBomQuery(new URLSearchParams()), watch);
    const pair = Promise.all([request(), request()]);
    const signal = await started.promise;
    expect(watch).toHaveBeenCalledExactlyOnceWith(3, 7, expect.any(Function));
    watch.mock.calls[0]![2]();
    expect(signal?.aborted).toBe(true);
    finish.resolve();
    expect((await pair).map((answer) => answer.status)).toEqual([409, 409]);
    expect(release).toHaveBeenCalledOnce();
    expect((await request()).status).toBe(200);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("stops a superseded Parts list only for the engine that moved on", async () => {
    const started = Promise.withResolvers<AbortSignal | undefined>();
    const finish = Promise.withResolvers<void>();
    const bridge = signedInBridge(async (_, args, { signal }) => {
      if (args[1] === "--version") return ok();
      if (args[1] === ctx.fileAbs) {
        started.resolve(signal);
        await finish.promise;
      }
      return ok(JSON.stringify({ buy_by_vendor: [] }));
    });
    const query = parseBomQuery(new URLSearchParams());
    const old = bridge.bom({ ...ctx, engineInstance: 1 }, query);
    const signal = await started.promise;
    const next = { ...ctx, fileAbs: "/work/other.ink", bundleRevision: 8 };
    await bridge.bom({ ...next, engineInstance: 2 }, query);
    const late = await bridge.bom({ ...next, engineInstance: 1, bundleRevision: 6 }, query);
    expect(late.status).toBe(409);
    expect(signal?.aborted).toBe(false);
    const current = await bridge.bom({ ...next, engineInstance: 1 }, query);
    expect(signal?.aborted).toBe(true);
    // Even a successful exit racing the cancellation cannot publish an obsolete report.
    finish.resolve();
    expect((await old).status).toBe(409);
    expect(current.body).toMatchObject({ revision: 8, report: { buy_by_vendor: [] } });
  });

  it.effect(
    "hands ink buy and ink bom the open project's own Shop Profile, not the global one",
    () =>
      Effect.gen(function* () {
        vi.stubEnv("INK_SHOP_PROFILE", "");
        vi.stubEnv("INK_BENCH", "");
        const project = makeTempDir();
        const shopPath = NodePath.join(project, ".ink", "shop.md");
        NodeFS.mkdirSync(NodePath.dirname(shopPath), { recursive: true });
        NodeFS.writeFileSync(shopPath, "# Project shop\n\n- M3 screws\n");
        const fileAbs = NodePath.join(project, "shade.ink");
        const state = new TextEncoder().encode(
          JSON.stringify({ fileAbs, modelName: "Shade", bundleRevision: 3 }),
        );
        const engine = {
          status: () => ({ inkCli: "/opt/ink/bin/ink", project }),
          proxyRequest: () =>
            Effect.succeed({ status: 200, contentType: "application/json", body: state }),
        } as unknown as EngineHandle;

        const projectCtx = yield* procurementContext(engine);
        expect(projectCtx.benchPath).toBe(shopPath);

        // Switching projects on an existing engine uses `/state`'s project, not the startup project.
        const projectB = makeTempDir();
        const shopB = NodePath.join(projectB, ".ink", "shop.md");
        NodeFS.mkdirSync(NodePath.dirname(shopB), { recursive: true });
        NodeFS.writeFileSync(shopB, "# Project B shop\n\n- M5 bolts\n");
        const fileB = NodePath.join(projectB, "gimbal.ink");
        const stateB = new TextEncoder().encode(
          JSON.stringify({
            project: projectB,
            fileAbs: fileB,
            modelName: "Gimbal",
            bundleRevision: 4,
          }),
        );
        const switchedEngine = {
          status: () => ({ inkCli: "/opt/ink/bin/ink", project }),
          proxyRequest: () =>
            Effect.succeed({ status: 200, contentType: "application/json", body: stateB }),
        } as unknown as EngineHandle;
        const switchedCtx = yield* procurementContext(switchedEngine);
        expect(switchedCtx.project).toBe(projectB);
        expect(switchedCtx.benchPath).toBe(shopB);

        const cli = fakeCli((args) => {
          if (args[0] !== "bom") return ok(packetEnvelope(true));
          const copy = args.at(-1)!;
          expect(NodePath.basename(copy)).toBe("shop.md");
          expect(NodeFS.readFileSync(copy, "utf8")).toBe(NodeFS.readFileSync(shopPath, "utf8"));
          return ok(JSON.stringify({ buy_by_vendor: [], bench: { profile_path: copy } }));
        });
        const bridge = signedInBridge(cli.run);
        yield* Effect.promise(() => bridge.plan(projectCtx, parsePlanRequest({})));
        const answer = yield* Effect.promise(() =>
          bridge.bom(projectCtx, parseBomQuery(new URLSearchParams())),
        );
        expect(answer.body).toMatchObject({ report: { bench: { profile_path: shopPath } } });
        const copy = cli.work()[1]!.args.at(-1)!;
        expect(NodeFS.existsSync(copy)).toBe(false);
        expect(cli.work().map((call) => call.args)).toEqual([
          ["buy", "plan", fileAbs, "--json", "--bench", shopPath],
          ["bom", fileAbs, "--json", "--bench", copy],
        ]);
      }),
  );

  it("pins an unselected profile to no stock even if the home directory changes", async () => {
    const home = makeTempDir();
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("INK_SHOP_PROFILE", "");
    vi.stubEnv("INK_BENCH", "");
    const project = makeTempDir();
    const fileAbs = NodePath.join(project, "shade.ink");
    const shop = NodePath.join(home, ".ink", "profiles", "default.md");
    const model = { ...ctx, project, fileAbs, benchPath: shop };
    NodeFS.mkdirSync(NodePath.dirname(shop), { recursive: true });
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const cli = fakeCli(async (args) => {
      if (args[0] === "buy") return ok(packetEnvelope(true));
      started.resolve();
      await finish.promise;
      return ok(JSON.stringify({ buy_by_vendor: [] }));
    });
    const bridge = signedInBridge(cli.run);
    const query = parseBomQuery(new URLSearchParams());
    const first = bridge.bom(model, query);
    await started.promise;
    NodeFS.writeFileSync(NodePath.join(home, ".history"), "echo hello");
    const again = bridge.bom(model, query);
    finish.resolve();
    await Promise.all([first, again]);
    await bridge.bom(model, query);
    await bridge.plan(model, parsePlanRequest({}));
    const calls = () => cli.work().map((call) => call.args);
    expect(calls()).toEqual([
      ["bom", fileAbs, "--json", "--no-bench"],
      ["buy", "plan", "--bom", "-", "--json", "--no-bench"],
    ]);

    NodeFS.writeFileSync(shop, "- M3 screws\n");
    await bridge.plan(model, parsePlanRequest({}));
    await bridge.bom(model, query);
    const copy = calls()[3]!.at(-1)!;
    expect(NodePath.basename(copy)).toBe("default.md");
    expect(NodeFS.existsSync(copy)).toBe(false);
    expect(calls().slice(2)).toEqual([
      ["buy", "plan", fileAbs, "--json", "--bench", shop],
      ["bom", fileAbs, "--json", "--bench", copy],
    ]);
  });

  it("shares the selected stock across unrelated writes while a list builds", async () => {
    const home = makeTempDir();
    const shop = NodePath.join(home, "profiles", "shop.md");
    NodeFS.mkdirSync(NodePath.dirname(shop));
    NodeFS.writeFileSync(shop, "- M3 screws");
    const model = { ...ctx, benchPath: shop };
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const cli = fakeCli(async (args) => {
      if (args[0] === "buy") return ok(packetEnvelope(true));
      started.resolve();
      await finish.promise;
      const stock = NodeFS.readFileSync(args.at(-1)!, "utf8");
      return ok(JSON.stringify({ buy_by_vendor: [], stock }));
    });
    const bridge = signedInBridge(cli.run);
    const query = parseBomQuery(new URLSearchParams());
    const first = bridge.bom(model, query);
    await started.promise;
    NodeFS.writeFileSync(NodePath.join(home, ".history"), "echo hello");
    const second = bridge.bom(model, query);
    finish.resolve();
    expect(await first).toBe(await second);
    await bridge.plan(model, parsePlanRequest({}));
    expect(cli.work().map((call) => call.args[0])).toEqual(["bom", "buy"]);
    expect(cli.work()[1]?.args).toContain("--bom");
    expect(JSON.parse(cli.work()[1]!.stdin!).stock).toBe("- M3 screws");
    NodeFS.writeFileSync(shop, "- M4 screws");
    expect((await bridge.bom(model, query)).body).toMatchObject({
      report: { stock: "- M4 screws" },
    });
  });

  it("keeps a legacy profile’s name, reports the real path and removes failed copies", async () => {
    const benchPath = NodePath.join(makeTempDir(), "old.json");
    NodeFS.writeFileSync(benchPath, "{");
    const cli = fakeCli((args) => ok(JSON.stringify({ error: `Invalid file ${args.at(-1)}` }), 1));
    const answer = await signedInBridge(cli.run).bom(
      { ...ctx, benchPath },
      parseBomQuery(new URLSearchParams()),
    );
    const copy = cli.work()[0]!.args.at(-1)!;
    expect(NodePath.basename(copy)).toBe("old.json");
    expect(NodeFS.existsSync(NodePath.dirname(copy))).toBe(false);
    expect(answer).toMatchObject({ status: 502, body: { error: `Invalid file ${benchPath}` } });
  });

  it("rejects a different profile between the plugin probe and pricing", async () => {
    const shop = NodePath.join(makeTempDir(), "shop.md");
    const model = { ...ctx, benchPath: shop };
    const probing = signedInBridge(async (_, args) => {
      if (args[1] === "--version") {
        NodeFS.writeFileSync(shop, "- M3 screws\n");
        return ok();
      }
      // Reading transient stock here would leave the original path absent again.
      NodeFS.unlinkSync(shop);
      return ok(packetEnvelope(true));
    });
    expect(await probing.plan(model, parsePlanRequest({}))).toMatchObject({
      status: 409,
      body: { stalePlan: true },
    });
  });

  it("keys BOMs and plans by the effective Shop Profile's path and content", async () => {
    const dir = makeTempDir();
    const globalPath = NodePath.join(dir, "home.md");
    const projectPath = NodePath.join(dir, "shop.md");
    NodeFS.writeFileSync(globalPath, "- M3 screws\n");
    NodeFS.writeFileSync(projectPath, "- M3 screws\n");
    const cli = fakeCli((args) =>
      args[0] === "bom" ? ok(JSON.stringify({ buy_by_vendor: [] })) : ok(packetEnvelope(true)),
    );
    const bridge = signedInBridge(cli.run);
    const query = parseBomQuery(new URLSearchParams());
    const catalog = parsePlanRequest({ liveCatalog: true });
    const onGlobal = { ...ctx, benchPath: globalPath };
    const onProject = { ...ctx, benchPath: projectPath };
    const runs = (kind: string) => cli.work().filter((call) => call.args[0] === kind).length;

    await bridge.bom(onGlobal, query);
    await bridge.plan(onGlobal, catalog);
    await bridge.bom(onGlobal, query);
    await bridge.plan(onGlobal, catalog);
    expect([runs("bom"), runs("buy")]).toEqual([1, 1]);

    // Same size, so only the content tells the edit apart.
    NodeFS.writeFileSync(globalPath, "- M4 screws\n");
    await bridge.bom(onGlobal, query);
    await bridge.plan(onGlobal, catalog);
    expect([runs("bom"), runs("buy")]).toEqual([2, 2]);

    // Identical content at another path is a different project's stock.
    await bridge.bom(onProject, query);
    await bridge.plan(onProject, catalog);
    expect([runs("bom"), runs("buy")]).toEqual([3, 3]);
  });

  it("does not cache or deduplicate stale stock across mid-run ABA, absent-file, or symlink edits", async () => {
    const dir = makeTempDir();
    const shopPath = NodePath.join(dir, "shop.md");
    NodeFS.writeFileSync(shopPath, "- M3 screws\n");

    // Sample the CLI's actual input mid-edit and deliver it only after a second request.
    const pendingBoms: Array<() => () => void> = [];
    const pendingPlans: Array<(stock: string) => void> = [];
    let holdNextBom = true;
    let holdNextPlan = true;
    const readStock = (p: string) =>
      NodeFS.existsSync(p) ? NodeFS.readFileSync(p, "utf8").trim() : "absent";

    const cli = fakeCli((args) => {
      const benchIdx = args.indexOf("--bench");
      const targetBench = benchIdx >= 0 ? args[benchIdx + 1]! : shopPath;
      if (args[0] === "bom") {
        if (holdNextBom) {
          holdNextBom = false;
          return new Promise<CliRun>((resolve) => {
            pendingBoms.push(() => {
              const stock = readStock(targetBench);
              return () => resolve(ok(JSON.stringify({ buy_by_vendor: [], stock })));
            });
          });
        }
        return ok(JSON.stringify({ buy_by_vendor: [], stock: readStock(targetBench) }));
      }
      if (args[0] === "buy" && !args.includes("--live") && holdNextPlan) {
        holdNextPlan = false;
        return new Promise<CliRun>((resolve) => {
          pendingPlans.push((stock) =>
            resolve(ok(JSON.stringify({ ...JSON.parse(packetEnvelope(true)), stock }))),
          );
        });
      }
      return ok(
        JSON.stringify({ ...JSON.parse(packetEnvelope(true)), stock: readStock(targetBench) }),
      );
    });
    const bridge = signedInBridge(cli.run);
    const model = { ...ctx, benchPath: shopPath };
    const query = parseBomQuery(new URLSearchParams());

    // 1. The CLI reads its copy while the actual stock has changed. Only the
    // initial bytes can supply the original list, even after the file changes back.
    const bom1 = bridge.bom(model, query);
    await expect.poll(() => pendingBoms.length).toBe(1);
    NodeFS.writeFileSync(shopPath, "- M4 screws\n");
    expect(readStock(shopPath)).toBe("- M4 screws");
    const finishFirst = pendingBoms.shift()!();
    NodeFS.writeFileSync(shopPath, "- M3 screws\n");
    const bom2 = bridge.bom(model, query);
    finishFirst();
    const [resBom1, resBom2] = await Promise.all([bom1, bom2]);
    expect(resBom1.body).toMatchObject({ report: { stock: "- M3 screws" } });
    expect(resBom2.body).toMatchObject({ report: { stock: "- M3 screws" } });
    expect(cli.work()).toHaveLength(1);

    // 2. True offline-plan ABA + concurrent plan2 must NOT join plan1.
    const planCount = () => cli.work().filter((call) => call.args[0] === "buy").length;
    const plan1 = bridge.plan(model, parsePlanRequest({}));
    await expect.poll(() => pendingPlans.length).toBe(1);
    NodeFS.writeFileSync(shopPath, "- M4 screws\n");
    const plan1Read = readStock(shopPath);
    NodeFS.writeFileSync(shopPath, "- M3 screws\n");
    const plan2 = bridge.plan(model, parsePlanRequest({}));
    await expect.poll(planCount).toBe(2);
    pendingPlans.shift()!(plan1Read);
    const [resPlan1, resPlan2] = await Promise.all([plan1, plan2]);
    expect(resPlan1.body).toMatchObject({ packet: { stock: "- M4 screws" } });
    expect(resPlan2.body).toMatchObject({ packet: { stock: "- M3 screws" } });

    // 3. Absent profile created during execution and removed before completion must not poison cache or BOM JSON.
    const absentDir = makeTempDir();
    const absentPath = NodePath.join(absentDir, "shop.md");
    const absentModel = { ...ctx, benchPath: absentPath };
    holdNextBom = true;
    const absentBom = bridge.bom(absentModel, query);
    await expect.poll(() => pendingBoms.length).toBe(1);
    NodeFS.writeFileSync(absentPath, "- temp stock\n");
    const finishAbsent = pendingBoms.shift()!();
    NodeFS.unlinkSync(absentPath);
    finishAbsent();
    expect((await absentBom).body).toMatchObject({ report: { stock: "- temp stock" } });
    const catalogAfterAbsent = await bridge.plan(
      absentModel,
      parsePlanRequest({ liveCatalog: true }),
    );
    expect(catalogAfterAbsent.status).toBe(200);
    expect(cli.work().at(-1)?.args).not.toContain("--bom");
    expect((await bridge.bom(absentModel, query)).body).toMatchObject({
      report: { stock: "absent" },
    });

    // 4. Symlink switched and restored during execution must not poison cache or BOM JSON.
    const linkDir = makeTempDir();
    const targetA = NodePath.join(linkDir, "a.md");
    const targetB = NodePath.join(linkDir, "b.md");
    const linkPath = NodePath.join(linkDir, "shop.md");
    NodeFS.writeFileSync(targetA, "- stock A\n");
    NodeFS.writeFileSync(targetB, "- stock B\n");
    NodeFS.symlinkSync(targetA, linkPath);
    const linkModel = { ...ctx, benchPath: linkPath };
    holdNextBom = true;
    const linkBom = bridge.bom(linkModel, query);
    await expect.poll(() => pendingBoms.length).toBe(1);
    NodeFS.unlinkSync(linkPath);
    NodeFS.symlinkSync(targetB, linkPath);
    const finishLink = pendingBoms.shift()!();
    NodeFS.unlinkSync(linkPath);
    NodeFS.symlinkSync(targetA, linkPath);
    finishLink();
    expect((await linkBom).body).toMatchObject({ report: { stock: "- stock B" } });
    const catalogAfterLink = await bridge.plan(linkModel, parsePlanRequest({ liveCatalog: true }));
    expect(catalogAfterLink.status).toBe(200);
    expect(cli.work().at(-1)?.args).not.toContain("--bom");
    expect((await bridge.bom(linkModel, query)).body).toMatchObject({
      report: { stock: "- stock A" },
    });

    // 5. Indirect symlink (`shop.md -> current/shop.md`, `current` switched A -> B -> A) bypasses cache & dedupe.
    const indirectDir = makeTempDir();
    const dirA = NodePath.join(indirectDir, "dirA");
    const dirB = NodePath.join(indirectDir, "dirB");
    NodeFS.mkdirSync(dirA);
    NodeFS.mkdirSync(dirB);
    NodeFS.writeFileSync(NodePath.join(dirA, "shop.md"), "- M3 indirect\n");
    NodeFS.writeFileSync(NodePath.join(dirB, "shop.md"), "- M4 indirect\n");
    const currentLink = NodePath.join(indirectDir, "current");
    const indirectShop = NodePath.join(indirectDir, "shop.md");
    NodeFS.symlinkSync(dirA, currentLink);
    NodeFS.symlinkSync(NodePath.join(currentLink, "shop.md"), indirectShop);
    const indirectModel = { ...ctx, benchPath: indirectShop };
    holdNextBom = true;
    const indBom1 = bridge.bom(indirectModel, query);
    await expect.poll(() => pendingBoms.length).toBe(1);
    NodeFS.unlinkSync(currentLink);
    NodeFS.symlinkSync(dirB, currentLink);
    const finishInd = pendingBoms.shift()!();
    NodeFS.unlinkSync(currentLink);
    NodeFS.symlinkSync(dirA, currentLink);
    const beforeInd = cli.work().length;
    const indBom2 = bridge.bom(indirectModel, query);
    await expect.poll(() => cli.work().length).toBe(beforeInd + 1);
    finishInd();
    const [resInd1, resInd2] = await Promise.all([indBom1, indBom2]);
    expect(resInd1.body).toMatchObject({ report: { stock: "- M4 indirect" } });
    expect(resInd2.body).toMatchObject({ report: { stock: "- M3 indirect" } });
    const catalogAfterIndirect = await bridge.plan(
      indirectModel,
      parsePlanRequest({ liveCatalog: true }),
    );
    expect(catalogAfterIndirect.status).toBe(200);
    expect(cli.work().at(-1)?.args).not.toContain("--bom");

    // 6. Dangling symlink whose missing target in another directory is created and deleted mid-run.
    const danglingDir = makeTempDir();
    const otherDir = makeTempDir();
    const otherTarget = NodePath.join(otherDir, "shop.md");
    const danglingLink = NodePath.join(danglingDir, "shop.md");
    NodeFS.symlinkSync(otherTarget, danglingLink);
    const danglingModel = { ...ctx, benchPath: danglingLink };
    holdNextBom = true;
    const dangBom1 = bridge.bom(danglingModel, query);
    await expect.poll(() => pendingBoms.length).toBe(1);
    NodeFS.writeFileSync(otherTarget, "- M4 dangling\n");
    const finishDang = pendingBoms.shift()!();
    NodeFS.unlinkSync(otherTarget);
    const beforeDang = cli.work().length;
    const dangBom2 = bridge.bom(danglingModel, query);
    await expect.poll(() => cli.work().length).toBe(beforeDang + 1);
    finishDang();
    const [resDang1, resDang2] = await Promise.all([dangBom1, dangBom2]);
    expect(resDang1.body).toMatchObject({ report: { stock: "- M4 dangling" } });
    expect(resDang2.body).toMatchObject({ report: { stock: "absent" } });
    const catalogAfterDangling = await bridge.plan(
      danglingModel,
      parsePlanRequest({ liveCatalog: true }),
    );
    expect(catalogAfterDangling.status).toBe(200);
    expect(cli.work().at(-1)?.args).not.toContain("--bom");

    // 7. Ordinary ancestor directory renamed away, swapped with another directory, then restored mid-run.
    const swapDir = makeTempDir();
    const activeDir = NodePath.join(swapDir, "active");
    const backupDir = NodePath.join(swapDir, "active-bak");
    const otherSwapDir = NodePath.join(swapDir, "other");
    NodeFS.mkdirSync(activeDir);
    NodeFS.mkdirSync(otherSwapDir);
    NodeFS.writeFileSync(NodePath.join(activeDir, "shop.md"), "- stock A\n");
    NodeFS.writeFileSync(NodePath.join(otherSwapDir, "shop.md"), "- stock B\n");
    const swapShop = NodePath.join(activeDir, "shop.md");
    const swapModel = { ...ctx, benchPath: swapShop };
    holdNextBom = true;
    const swapBom1 = bridge.bom(swapModel, query);
    holdNextPlan = true;
    const swapPlan = bridge.plan(swapModel, parsePlanRequest({}));
    await expect.poll(() => pendingPlans.length).toBe(1);
    await expect.poll(() => pendingBoms.length).toBe(1);
    NodeFS.renameSync(activeDir, backupDir);
    NodeFS.renameSync(otherSwapDir, activeDir);
    expect(readStock(swapShop)).toBe("- stock B");
    const finishSwap = pendingBoms.shift()!();
    const swapStock = readStock(swapShop);
    NodeFS.renameSync(activeDir, otherSwapDir);
    NodeFS.renameSync(backupDir, activeDir);
    const swapBom2 = bridge.bom(swapModel, query);
    const beforeSwap = planCount();
    const afterSwap = bridge.plan(swapModel, parsePlanRequest({}));
    await expect.poll(planCount).toBe(beforeSwap + 1);
    finishSwap();
    pendingPlans.shift()!(swapStock);
    expect((await swapPlan).body).toMatchObject({ packet: { stock: "- stock B" } });
    expect((await afterSwap).body).toMatchObject({ packet: { stock: "- stock A" } });
    const [resSwap1, resSwap2] = await Promise.all([swapBom1, swapBom2]);
    expect(resSwap1.body).toMatchObject({ report: { stock: "- stock A" } });
    expect(resSwap2.body).toMatchObject({ report: { stock: "- stock A" } });

    // 8. Fixed directory symlink whose target directory is renamed away, swapped, then restored mid-run.
    const symSwapDir = makeTempDir();
    const realDirA = NodePath.join(symSwapDir, "realA");
    const realDirBak = NodePath.join(symSwapDir, "realA-bak");
    const realDirB = NodePath.join(symSwapDir, "realB");
    NodeFS.mkdirSync(realDirA);
    NodeFS.mkdirSync(realDirB);
    NodeFS.writeFileSync(NodePath.join(realDirA, "shop.md"), "- sym stock A\n");
    NodeFS.writeFileSync(NodePath.join(realDirB, "shop.md"), "- sym stock B\n");
    const fixedLink = NodePath.join(symSwapDir, "fixed-link");
    NodeFS.symlinkSync(realDirA, fixedLink);
    const symSwapShop = NodePath.join(fixedLink, "shop.md");
    const symSwapModel = { ...ctx, benchPath: symSwapShop };
    holdNextBom = true;
    const symSwapBom1 = bridge.bom(symSwapModel, query);
    holdNextPlan = true;
    const symSwapPlan = bridge.plan(symSwapModel, parsePlanRequest({}));
    await expect.poll(() => pendingPlans.length).toBe(1);
    await expect.poll(() => pendingBoms.length).toBe(1);
    NodeFS.renameSync(realDirA, realDirBak);
    NodeFS.renameSync(realDirB, realDirA);
    expect(readStock(symSwapShop)).toBe("- sym stock B");
    const finishSymSwap = pendingBoms.shift()!();
    const symSwapStock = readStock(symSwapShop);
    NodeFS.renameSync(realDirA, realDirB);
    NodeFS.renameSync(realDirBak, realDirA);
    const symSwapBom2 = bridge.bom(symSwapModel, query);
    const beforeSymSwap = planCount();
    const afterSymSwap = bridge.plan(symSwapModel, parsePlanRequest({}));
    await expect.poll(planCount).toBe(beforeSymSwap + 1);
    finishSymSwap();
    pendingPlans.shift()!(symSwapStock);
    expect((await symSwapPlan).body).toMatchObject({ packet: { stock: "- sym stock B" } });
    expect((await afterSymSwap).body).toMatchObject({ packet: { stock: "- sym stock A" } });
    const [resSymSwap1, resSymSwap2] = await Promise.all([symSwapBom1, symSwapBom2]);
    expect(resSymSwap1.body).toMatchObject({ report: { stock: "- sym stock A" } });
    expect(resSymSwap2.body).toMatchObject({ report: { stock: "- sym stock A" } });
  });

  it("never feeds a --skip-volume BOM into a plan", async () => {
    const cli = fakeCli((args) => {
      if (args[0] !== "bom") return ok(packetEnvelope(true));
      const volume = !args.includes("--skip-volume");
      return ok(JSON.stringify({ buy_by_vendor: [], volume }));
    });
    const bridge = signedInBridge(cli.run);

    await bridge.bom(ctx, parseBomQuery(new URLSearchParams("volume=0")));
    await bridge.plan(ctx, parsePlanRequest({}));
    expect(cli.work()[1]).toEqual({
      args: ["buy", "plan", "/work/shade/shade.ink", "--json", "--bench", ctx.benchPath],
    });

    await bridge.bom(ctx, parseBomQuery(new URLSearchParams("volume=1")));
    await bridge.plan(ctx, parsePlanRequest(CATALOG_REFRESH));
    expect(cli.work()[3]).toEqual({
      args: [
        "buy",
        "plan",
        "--bom",
        "-",
        "--json",
        "--bench",
        ctx.benchPath,
        "--via-ink-cloud",
        "--live-catalog",
        "--refresh",
      ],
      stdin: '{"buy_by_vendor":[],"volume":true}',
    });
  });

  it("prices the whole design: no --target, and every answer says so", async () => {
    const cli = fakeCli((args) =>
      args[0] === "bom" ? ok(JSON.stringify({ buy_by_vendor: [] })) : ok(packetEnvelope(true)),
    );
    const bridge = signedInBridge(cli.run);
    const bom = await bridge.bom(ctx, parseBomQuery(new URLSearchParams()));
    const plan = await bridge.plan(ctx, parsePlanRequest({ liveCatalog: true }));
    expect(bom.body).toMatchObject({ scope: "whole-design" });
    expect(plan.body).toMatchObject({ scope: "whole-design" });
    expect(cli.work().some((call) => call.args.includes("--target"))).toBe(false);
  });

  it("answers 200 unavailable, not an error, when the CLI, plugin or model is missing", async () => {
    const cli = fakeCli(() => ok("{}"), ["bom"]);
    const bridge = signedInBridge(cli.run);
    expect(
      (await bridge.bom({ ...ctx, inkCli: null }, parseBomQuery(new URLSearchParams()))).body,
    ).toMatchObject({
      available: false,
      reason: "ink-cli-missing",
    });
    expect((await bridge.plan(ctx, parsePlanRequest({}))).body).toMatchObject({
      available: false,
      reason: "plugin-missing",
      plugin: "buy",
    });
    const noModel = await bridge.bom(
      { ...ctx, fileAbs: null },
      parseBomQuery(new URLSearchParams()),
    );
    expect(noModel).toMatchObject({ status: 200, body: { available: false, reason: "no-model" } });
    expect(cli.work()).toHaveLength(0);
  });

  it("treats exit 1 with a valid packet as a failed preflight, and anything else as a 502", async () => {
    const { model, body } = liveProject();
    let next: CliRun = ok(packetEnvelope(false), 1);
    const bridge = signedInBridge(fakeCli(() => next).run);
    const failedPreflight = await bridge.plan(model, parsePlanRequest(body));
    expect(failedPreflight.status).toBe(200);
    expect(failedPreflight.body).toMatchObject({ available: true, live: true, passed: false });
    expect((failedPreflight.body as { packet: Record<string, unknown> }).packet).not.toHaveProperty(
      "command",
    );

    next = ok(
      JSON.stringify({ command: "buy", passed: false, error: "no such vendor", exit_code: 1 }),
      1,
    );
    expect(await bridge.plan(model, parsePlanRequest(body))).toEqual({
      status: 502,
      body: { error: "no such vendor" },
    });

    next = ok("not json", 2);
    expect((await bridge.plan(model, parsePlanRequest(body))).status).toBe(502);
  });

  it("keeps the saved source in quoted commands after the private model is gone", async () => {
    const { model, body } = liveProject();
    const fileAbs = NodePath.join(model.project, "John's $15 shade.ink");
    NodeFS.renameSync(model.fileAbs, fileAbs);
    const instruction = (file: string) =>
      "ink mesh '" +
      NodePath.dirname(file) +
      "/John'\\''s $15 shade.ink' --target root/right --out part.stl";
    const cli = fakeCli((args) =>
      ok(
        JSON.stringify({
          ...JSON.parse(packetEnvelope(true)),
          source_file: args[2],
          custom_fabrication: [{ handoff: { instructions: instruction(args[2]!) } }],
        }),
      ),
    );
    const quoted = await signedInBridge(cli.run).plan(
      { ...model, fileAbs },
      parsePlanRequest({ ...body, expectedFileAbs: fileAbs }),
    );
    expect(quoted.body).toMatchObject({
      packet: {
        source_file: fileAbs,
        custom_fabrication: [{ handoff: { instructions: instruction(fileAbs) } }],
      },
    });
  });

  it("allows one live call per project at a time and never caches live answers", async () => {
    const { model, body } = liveProject();
    let release: (() => void) | null = null;
    const cli = fakeCli(
      (args) =>
        new Promise<CliRun>((resolve) => {
          if (args.includes("--live")) {
            release = () => resolve(ok(packetEnvelope(true)));
          } else {
            resolve(ok(packetEnvelope(true)));
          }
        }),
    );
    const bridge = signedInBridge(cli.run);
    const first = bridge.plan(model, parsePlanRequest({ ...body, refresh: true }));
    await expect.poll(() => release !== null).toBe(true);
    expect(await bridge.plan(model, parsePlanRequest(body))).toEqual({
      status: 409,
      body: { error: "A live check is already running." },
    });
    release!();
    expect((await first).status).toBe(200);
    expect(cli.work().at(-1)?.args).toEqual([
      "buy",
      "plan",
      expect.stringContaining("ink-quote-"),
      "--json",
      "--bench",
      "/home/me/.ink/bench.json",
      "--via-ink-cloud",
      "--live",
      "--refresh",
    ]);

    release = null;
    const second = bridge.plan(model, parsePlanRequest(body));
    await expect.poll(() => release !== null).toBe(true);
    release!();
    await second;
    expect(cli.work().filter((c) => c.args.includes("--live"))).toHaveLength(2);
  });

  it("contacts only the vendor asked, and never widens to another", async () => {
    const { model, body } = liveProject();
    const ask = { ...body, liveVendor: "OSH Cut" };
    let answer = ok(packetEnvelope(true));
    const cli = fakeCli(() => answer);
    const bridge = signedInBridge(cli.run);

    const scoped = await bridge.plan(model, parsePlanRequest(ask));
    expect(scoped.body).toMatchObject({ live: true, liveVendor: "OSH Cut", liveScope: "vendor" });
    const buyRuns = () => cli.work().filter((call) => call.args[0] === "buy");
    expect(buyRuns().map((call) => call.args)).toEqual([
      [
        "buy",
        "plan",
        expect.stringContaining("ink-quote-"),
        "--json",
        "--bench",
        ctx.benchPath,
        "--via-ink-cloud",
        "--live-vendor=OSH Cut",
      ],
    ]);

    // A whole order whose one shop only estimates: stores and that shop, never every shop.
    const whole = await bridge.plan(
      model,
      parsePlanRequest({ ...body, liveVendor: "SSG MFG", liveCatalog: true, refresh: true }),
    );
    expect(whole.body).toMatchObject({ liveVendor: "SSG MFG", liveScope: "order" });
    expect(buyRuns().pop()?.args.slice(-4)).toEqual([
      "--via-ink-cloud",
      "--live-catalog",
      "--live-vendor=SSG MFG",
      "--refresh",
    ]);
    cli.calls.length = 0;

    // Any other failure is the vendor's answer, not a reason to ask every shop.
    answer = ok(JSON.stringify({ command: "buy", error: "OSH Cut is not in this order" }), 2);
    expect(await bridge.plan(model, parsePlanRequest(ask))).toEqual({
      status: 502,
      body: { error: "OSH Cut is not in this order" },
    });
    expect(buyRuns()).toHaveLength(1);

    // A vendor name only rides along with a live ask; anything else is refused, never widened.
    expect(parsePlanRequest({ liveVendor: "OSH Cut" }).liveVendor).toBeUndefined();
    for (const name of ["-h", "--refresh", "Bob's Fab", ""]) {
      expect(
        await bridge.plan(model, parsePlanRequest({ ...body, liveVendor: name })),
        name,
      ).toEqual({ status: 400, body: { error: "That is not a vendor name." } });
    }
  });

  it("never lets an older buyer contact shops directly, and keeps its offline orders", async () => {
    const { model, body } = liveProject();
    // The buyer shipped before Ink Cloud suppliers: same version, and it parses every option first.
    const known =
      /^--(json|no-bench|refresh|live|live-catalog|bench|out|bom|live-vendor=.*)$|^[^-]|^-$/;
    const contacted: string[][] = [];
    const cli = fakeCli((args) => {
      if (args[0] === "bom") return ok(JSON.stringify({ buy_by_vendor: [] }));
      const unknown = args.find((arg) => !known.test(arg));
      if (unknown)
        return ok(JSON.stringify({ command: "buy", error: `unknown option "${unknown}"` }), 2);
      if (args.some((arg) => arg.startsWith("--live"))) contacted.push([...args]);
      return ok(JSON.stringify({ ...JSON.parse(packetEnvelope(true)), files: {} }));
    });
    const bridge = signedInBridge(cli.run);
    const outdated = { status: 409, body: { error: expect.stringContaining("Update Ink") } };
    for (const ask of [
      CATALOG_REFRESH,
      body,
      { ...body, liveVendor: "WestCoast Products" },
      { ...body, liveVendor: "OSH Cut", liveCatalog: true, refresh: true },
    ])
      expect(await bridge.plan(model, parsePlanRequest(ask)), JSON.stringify(ask)).toEqual(
        outdated,
      );
    expect(await bridge.exportPacket(model, parsePlanRequest(body))).toEqual(outdated);
    // Each was refused by the buyer itself, once, with no retry that drops the option.
    expect(cli.work().filter(({ args }) => args[0] === "buy")).toHaveLength(5);
    expect(contacted).toEqual([]);

    expect((await bridge.plan(model, parsePlanRequest({}))).status).toBe(200);
    expect((await bridge.exportPacket(model, parsePlanRequest({}))).status).toBe(200);
    expect(contacted).toEqual([]);
  });

  it("asks suppliers only when a signed-in person asks, with the account on that run alone", async () => {
    vi.stubEnv("INK_CLOUD_API_KEY", "host-key");
    vi.stubEnv("Mouser_Api_Key", "from-the-shell");
    const { model, body } = liveProject();
    const seen: Array<{ args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
    const caches: string[] = [];
    let reply = ok(packetEnvelope(true));
    const run: RunCli = async (_cli, args, options) => {
      // What `runInkCli` gives the process.
      seen.push({
        args,
        env: { ...buildInkSubprocessEnv(options.env), ...options.supplierEnv },
      });
      if (options.supplierEnv) {
        const cache = options.supplierEnv.XDG_CACHE_HOME!;
        expect(NodeFS.readdirSync(cache)).toEqual([]);
        NodeFS.writeFileSync(NodePath.join(cache, "price.json"), "{}");
        caches.push(cache);
        return reply;
      }
      if (args[1] === "--version") return ok("ink 0.1.0");
      if (args[0] === "check") return ok(JSON.stringify({ ok: true, sources: "example" }));
      return ok(args[0] === "bom" ? '{"buy_by_vendor":[]}' : packetEnvelope(true));
    };
    const bridge = makeProcurementBridge(run);
    const live = () => seen.filter(({ args }) => args.some((arg) => arg.startsWith("--live")));

    // Opening Parts, an older client's automatic price request and a saved packet need no account.
    const access = vi.fn(signedIn);
    await bridge.bom(model, parseBomQuery(new URLSearchParams()));
    await bridge.plan(model, parsePlanRequest({ liveCatalog: true }), access);
    await bridge.exportPacket(model, parsePlanRequest({}), access);
    expect(access).not.toHaveBeenCalled();
    expect(live()).toEqual([]);

    const cloudOff = () =>
      supplierAccess({ cloud: null, cloudAuth: { token: ACCOUNT_TOKEN, source: "token" } });
    const signedOut = () => signedIn("");
    for (const request of [CATALOG_REFRESH, body, { ...body, liveVendor: "OSH Cut" }]) {
      const ask = parsePlanRequest(request);
      for (const [who, status, code] of [
        [undefined, 401, "signed-out"],
        [signedOut, 401, "signed-out"],
        [cloudOff, 503, "not-configured"],
      ] as const)
        expect(await bridge.plan(model, ask, who)).toMatchObject({ status, body: { code } });
    }
    expect(await bridge.exportPacket(model, parsePlanRequest(body))).toMatchObject({ status: 401 });
    expect(live()).toEqual([]);

    // The same price check from two accounts runs twice, each in a cache of its own.
    for (const token of ["first-account", "second-account"]) {
      const answer = await bridge.plan(model, parsePlanRequest(CATALOG_REFRESH), () =>
        signedIn(token),
      );
      expect(answer.status).toBe(200);
      expect(live().at(-1)?.env).toMatchObject({
        INK_CLOUD_API_KEY: token,
        INK_CLOUD_API_URL: "https://cloud.example/api/v1",
      });
    }
    expect((await bridge.plan(model, parsePlanRequest(body), signedIn)).status).toBe(200);
    expect(live()).toHaveLength(3);
    expect(new Set(caches).size).toBe(3);
    expect(caches.some((cache) => NodeFS.existsSync(cache))).toBe(false);

    // Neither the parts list, the source checks nor the offline plans hold anyone's credential.
    for (const { args, env } of seen.filter((call) => !live().includes(call)))
      expect(
        Object.keys(env).filter((name) => /^(INK_CLOUD_|MOUSER_)/i.test(name)),
        args.join(" "),
      ).toEqual([]);
    expect(live().every(({ env }) => !("Mouser_Api_Key" in env))).toBe(true);

    // Ink Cloud can still turn the account away, and what the CLI prints never carries it back.
    reply = ok(JSON.stringify({ code: "unauthorized", error: `Bad key ${ACCOUNT_TOKEN}` }), 1);
    expect(await bridge.plan(model, parsePlanRequest(body), signedIn)).toEqual({
      status: 403,
      body: { code: "unauthorized", error: expect.stringContaining("Sign in again") },
    });
    reply = ok(JSON.stringify({ error: `Refused ${ACCOUNT_TOKEN}` }), 2);
    expect(await bridge.plan(model, parsePlanRequest(body), signedIn)).toEqual({
      status: 502,
      body: { error: "Refused [REDACTED]" },
    });
  });

  it("keeps the live quotes other vendors gave the plan on screen", async () => {
    const { model, body } = liveProject();
    const handoff = (vendor: string, live: boolean, total: number | null) => ({
      vendor,
      adapter: "x",
      pricing: {
        freshness: live ? "live_quote" : "quote_required",
        currency: "USD",
        order_total: total,
        unpriced_items: live ? 0 : 1,
      },
      handoff: live
        ? { kind: "open_cart_url", url: `https://${vendor}.example/cart`, is_private_link: true }
        : { kind: "upload_bundle" },
      items: [{ id: `${vendor}-panel`, quantity: 1 }],
      preflight: { status: "pass" },
    });
    const packet = (shops: unknown[], summary: Record<string, unknown>) =>
      JSON.stringify({
        command: "buy",
        passed: true,
        schema_version: "1.0.0",
        handoffs: [{ vendor: "McMaster-Carr", pricing: { freshness: "observed_catalog" } }],
        custom_fabrication: shops,
        summary,
      });
    let answer = "";
    const cli = fakeCli((args) =>
      args[0] === "buy" ? ok(answer) : ok(JSON.stringify({ cnc_laser: [] })),
    );
    const bridge = signedInBridge(cli.run);
    const plan = async (request: Record<string, unknown>) => {
      const result = await bridge.plan(model, parsePlanRequest(request));
      return result.body as { planId: string; packet: Record<string, unknown> };
    };

    answer = packet([handoff("OSH Cut", true, 62.86), handoff("SendCutSend", false, null)], {
      live_priced_usd: 62.86,
      observed_catalog_usd: 10,
      quote_required_handoffs: 1,
      unpriced_lines: 1,
      unclassified_parts: 0,
      budgetary_handoffs: 0,
      pricing_complete: false,
    });
    const osh = await plan({ ...body, liveVendor: "OSH Cut" });

    // The SendCutSend ask comes back with OSH Cut at catalog again.
    answer = packet([handoff("OSH Cut", false, null), handoff("SendCutSend", true, 40)], {
      live_priced_usd: 40,
      observed_catalog_usd: 10,
      quote_required_handoffs: 1,
      unpriced_lines: 1,
      unclassified_parts: 0,
      budgetary_handoffs: 0,
      pricing_complete: false,
    });
    const both = await plan({ ...body, liveVendor: "SendCutSend", basePlanId: osh.planId });
    expect(both.packet.custom_fabrication).toEqual([
      handoff("OSH Cut", true, 62.86),
      handoff("SendCutSend", true, 40),
    ]);
    expect(both.packet.summary).toEqual({
      live_priced_usd: 102.86,
      observed_catalog_usd: 10,
      quote_required_handoffs: 0,
      unpriced_lines: 0,
      unclassified_parts: 0,
      budgetary_handoffs: 0,
      pricing_complete: true,
    });
    // The saved packet is the merged one the buyer sees.
    const saved = await bridge.exportPacket(
      model,
      parsePlanRequest({ ...body, live: false, planId: both.planId }),
    );
    const downloads = (saved.body as { downloads?: Record<string, string> }).downloads ?? {};
    expect(Buffer.from(downloads["order-packet.json"] ?? "", "base64").toString()).toContain(
      "https://OSH Cut.example/cart",
    );

    // An unknown or other-revision plan merges nothing.
    const alone = await plan({ ...body, liveVendor: "SendCutSend", basePlanId: "gone" });
    expect(alone.packet.summary).toMatchObject({ live_priced_usd: 40 });

    // Nor does another account's plan, while a refreshed token is still the same account.
    const jwt = (sub: string, exp: number) =>
      `h.${Buffer.from(JSON.stringify({ sub, exp })).toString("base64url")}.s`;
    const as = async (token: string, request: Record<string, unknown>) =>
      (await bridge.plan(model, parsePlanRequest({ ...body, ...request }), () => signedIn(token)))
        .body as { planId: string; packet: Record<string, unknown> };
    answer = packet([handoff("OSH Cut", true, 62.86), handoff("SendCutSend", false, null)], {
      live_priced_usd: 62.86,
    });
    const mine = await as(jwt("me", 1), { liveVendor: "OSH Cut" });
    answer = packet([handoff("OSH Cut", false, null), handoff("SendCutSend", true, 40)], {
      live_priced_usd: 40,
    });
    const next = { liveVendor: "SendCutSend", basePlanId: mine.planId };
    expect((await as(jwt("me", 2), next)).packet.summary).toEqual({ live_priced_usd: 102.86 });
    expect((await as(jwt("you", 2), next)).packet.summary).toEqual({ live_priced_usd: 40 });
  });

  it("merges only vendors the fresh answer did not quote itself", () => {
    const shop = (vendor: string, freshness: string, url?: string) => ({
      vendor,
      pricing: { freshness, currency: "USD", order_total: 5 },
      handoff: url ? { kind: "open_cart_url", url } : { kind: "upload_bundle" },
      items: [],
    });
    const base = {
      custom_fabrication: [
        shop("OSH Cut", "live_quote", "old"),
        shop("Fabworks", "quote_required"),
      ],
      summary: { live_priced_usd: 5 },
    };
    // An older ink priced the whole order live: its newer OSH Cut quote wins.
    const whole = {
      custom_fabrication: [
        shop("OSH Cut", "live_quote", "new"),
        shop("Fabworks", "live_quote", "f"),
      ],
      summary: { live_priced_usd: 10 },
    };
    expect(keepEarlierLiveQuotes(base, whole, "Fabworks")).toEqual(whole);
    // The vendor just asked is always the fresh answer, even when it no longer quotes.
    const declined = {
      custom_fabrication: [shop("OSH Cut", "quote_required"), shop("Fabworks", "quote_required")],
      summary: { live_priced_usd: 0 },
    };
    expect(keepEarlierLiveQuotes(base, declined, "OSH Cut")).toEqual(declined);
    // Live store prices stay too, unless the parts have moved between vendors.
    const store = (freshness: string, ...ids: string[]) => ({
      handoffs: [{ vendor: "AndyMark", pricing: { freshness }, items: ids.map((id) => ({ id })) }],
    });
    const priced = store("live_store_price", "hub", "belt");
    const { handoffs } = keepEarlierLiveQuotes(
      priced,
      store("observed_catalog", "belt", "hub"),
      "OSH Cut",
    );
    expect(handoffs).toEqual(priced.handoffs);
    const moved = store("observed_catalog", "hub");
    expect(keepEarlierLiveQuotes(priced, moved, "OSH Cut")).toEqual(moved);
  });

  describe("a merged packet's readiness", () => {
    const store = (vendor: string, live: boolean, item: Record<string, unknown> = {}) => ({
      rung: 4,
      vendor,
      preflight: {
        status: "not_applicable",
        credentials_required: !live,
        missing_export: false,
      },
      partial_coverage: false,
      pricing: {
        freshness: live ? "live_store_price" : "observed_catalog",
        currency: "USD",
        order_total: live ? 12 : 10,
        unpriced_items: 0,
      },
      items: [
        {
          id: `${vendor}-chip`,
          currency: "USD",
          order_cost: live ? 12 : 10,
          price_freshness: live ? "live_store_price" : "observed_catalog",
          in_stock: live ? true : null,
          ...item,
        },
      ],
    });
    /** As `ink buy plan --live-vendor` answers: only the vendor asked is live. */
    const answer = (handoffs: unknown[], summary: Record<string, unknown> = {}) => ({
      handoffs,
      optimization: { suggestions: [] },
      summary: {
        vendor_handoffs: 2,
        custom_fab_handoffs: 0,
        rung_counts: { 4: 2 },
        live_priced_usd: 12,
        observed_catalog_usd: 10,
        budgetary_estimate_usd: 0,
        quote_required_handoffs: 0,
        budgetary_handoffs: 0,
        unpriced_lines: 0,
        unclassified_parts: 0,
        out_of_stock_lines: 0,
        preflight_failures: 0,
        preflight_warnings: 0,
        sheet_lines_to_review: 0,
        stock_warnings: [],
        order_complete: true,
        pricing_complete: true,
        ready_to_order: false,
        ready_to_procure: false,
        sourcing_readiness: { ready: false },
        category_breakdown: [{ category: "electronics", known_usd: 22 }],
        ...summary,
      },
    });
    const merge = (
      digikey: Record<string, unknown> = {},
      summary: Record<string, unknown> = {},
      mouser: Record<string, unknown> = {},
    ) =>
      keepEarlierLiveQuotes(
        answer([{ ...store("DigiKey", true), ...digikey }, store("Mouser", false)]),
        answer([store("DigiKey", false), { ...store("Mouser", true), ...mouser }], summary),
        "Mouser",
      ) as { summary: Record<string, unknown> };

    it("is ready once DigiKey and then Mouser have both answered", () => {
      const merged = merge();
      expect(merged.summary).toMatchObject({
        live_priced_usd: 24,
        observed_catalog_usd: 0,
        vendor_handoffs: 2,
        rung_counts: { 4: 2 },
        pricing_complete: true,
        ready_to_order: true,
        ready_to_procure: true,
      });
      // Line-by-line reports were worked out for the handoffs just replaced.
      expect(merged.summary).not.toHaveProperty("sourcing_readiness");
      expect(merged.summary).not.toHaveProperty("category_breakdown");
      expect(merged).not.toHaveProperty("optimization");
    });

    it("keeps an earlier answer's out-of-stock line and other currencies", () => {
      const { items } = store("DigiKey", true, {
        in_stock: false,
        currency: "eur",
        order_cost: 9.5,
      });
      expect(merge({ items }).summary).toMatchObject({
        out_of_stock_lines: 1,
        live_priced_usd: 12,
        observed_catalog_usd: 0,
        non_usd_subtotals: { EUR: 9.5 },
        ready_to_order: false,
        ready_to_procure: false,
      });
      // A live dollar price replaces the catalog's euro one.
      const merged = keepEarlierLiveQuotes(
        answer([store("DigiKey", true), store("Mouser", false)]),
        answer(
          [store("DigiKey", false, { currency: "EUR", order_cost: 9 }), store("Mouser", true)],
          { observed_catalog_usd: 0, non_usd_subtotals: { EUR: 9 } },
        ),
        "Mouser",
      );
      expect(merged.summary).toMatchObject({ live_priced_usd: 24 });
      expect(merged.summary).not.toHaveProperty("non_usd_subtotals");
    });

    const preflight = store("DigiKey", true).preflight;
    it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
      ["a hold or missing part number", {}, { order_complete: false }],
      ["a sheet part to review", {}, { sheet_lines_to_review: 1 }],
      ["an offcut that may be too short", {}, { stock_warnings: ["Required 400 mm > 300 mm"] }],
      ["a failed check", { preflight: { ...preflight, status: "fail" } }, {}],
      ["a missing export", { preflight: { ...preflight, missing_export: true } }, {}],
      ["a cart missing lines", { partial_coverage: true }, {}],
      ["a report without its stock count", {}, { out_of_stock_lines: undefined }],
    ])("still blocks %s", (_, digikey, summary) => {
      expect(merge(digikey, summary).summary).toMatchObject({
        ready_to_order: false,
        ready_to_procure: false,
      });
    });

    it("still blocks the vendor just asked when it needs an account", () => {
      expect(merge({}, {}, store("Mouser", false)).summary).toMatchObject({
        ready_to_order: false,
      });
    });

    it.each([
      ["wires with no known length", { not_laid: ["red 18 AWG"] }],
      ["an unpriced line", { unpriced_lines: 1 }],
    ])("never calls prices complete with %s", (_, summary) => {
      expect(merge({}, summary).summary).toMatchObject({
        pricing_complete: false,
        ready_to_procure: false,
      });
    });
  });

  it("runs a live check only for the built model the buyer confirmed", async () => {
    const { model, body } = liveProject();
    const cli = fakeCli(() => ok(packetEnvelope(true)));
    const bridge = signedInBridge(cli.run);
    const shown: ProcurementContext = {
      ...model,
      instanceId: "engine-a",
      buildState: "ok",
    };
    const confirmed = { ...body, expectedInstanceId: "engine-a" };
    const stale = {
      status: 409,
      body: { error: expect.any(String), stalePlan: true },
    };
    const live = (model: ProcurementContext, body: Record<string, unknown>) =>
      bridge.plan(model, parsePlanRequest(body));

    // The engine moved on (or never built) before the buyer's client heard of it.
    const moved: ReadonlyArray<Partial<ProcurementContext>> = [
      { fileAbs: "/work/shade/bracket.ink" },
      { bundleRevision: 8 },
      { instanceId: "engine-b" },
      { sourceFingerprint: "edited" },
      { loading: true },
      { buildState: "building" },
      { buildState: "error" },
    ];
    for (const change of moved) {
      expect(await live({ ...shown, ...change }, confirmed), JSON.stringify(change)).toEqual(stale);
    }
    // A request that names no model, or leaves out what this engine reports, confirms nothing.
    expect(await live(shown, { live: true })).toEqual(stale);
    expect(await live(shown, { live: true, expectedRevision: 7 })).toEqual(stale);
    expect(await live(shown, body)).toEqual(stale);
    expect(cli.work()).toHaveLength(0);

    // Catalog and offline plans send no part files, so they still follow whatever is open.
    for (const change of moved) {
      const offline = await live({ ...shown, ...change }, { liveCatalog: true });
      expect(offline.status, JSON.stringify(change)).toBe(200);
    }
    expect(cli.work().some((call) => call.args.includes("--live"))).toBe(false);

    expect((await live(shown, confirmed)).status).toBe(200);
    expect(cli.work().at(-1)?.args).toEqual([
      "buy",
      "plan",
      expect.stringContaining("ink-quote-"),
      "--json",
      "--bench",
      ctx.benchPath,
      "--via-ink-cloud",
      "--live",
    ]);
  });

  it("retires carts when the model changes while the vendor is pricing", async () => {
    const { model, body } = liveProject();
    let current: ProcurementContext = model;
    const cli = fakeCli(() => {
      current = { ...model, bundleRevision: 8 };
      return ok(packetEnvelope(true));
    });
    const bridge = signedInBridge(cli.run);
    expect(
      await bridge.plan({ ...model, current: async () => current }, parsePlanRequest(body)),
    ).toMatchObject({
      status: 409,
      body: { stalePlan: true },
    });
  });

  it("reads the parts and the order again once the files on disk differ from the model", async () => {
    let disk = "shown";
    const cli = fakeCli(
      (args) =>
        args[0] === "bom"
          ? ok(JSON.stringify({ buy_by_vendor: [], assembly_name: disk }))
          : ok(packetEnvelope(false)),
      undefined,
      () => ok(JSON.stringify({ ok: true, sources: disk })),
    );
    const bridge = signedInBridge(cli.run);
    const { model, body } = liveProject();
    // The engine has yet to notice the edit, so it names the same revision throughout.
    const shown: ProcurementContext = { ...model, buildState: "ok", sourceFingerprint: "shown" };
    const query = parseBomQuery(new URLSearchParams("bench=1&volume=1"));
    const parts = async () =>
      ((await bridge.bom(shown, query)).body as { report: { assembly_name: string } }).report
        .assembly_name;
    const plans = () => cli.work().filter((call) => call.args[0] === "buy").length;
    const catalog = parsePlanRequest({ live: false });
    expect(await parts()).toBe("shown");
    await bridge.plan(shown, catalog);

    disk = "edited";
    expect(await parts()).toBe("shown");
    const before = plans();
    const live = parsePlanRequest({ ...body, expectedSourceFingerprint: "shown" });
    expect((await bridge.plan(shown, live)).body).toMatchObject({ stalePlan: true });
    expect(await parts()).toBe("edited");
    await bridge.plan(shown, catalog);
    expect(plans()).toBe(before + 1);
  });

  it("holds the files on disk to the source hash the buyer confirmed before a live check", async () => {
    let disk = "shown";
    const cli = fakeCli(
      () => ok(packetEnvelope(true)),
      undefined,
      () => ok(JSON.stringify({ ok: disk !== "broken", sources: disk })),
    );
    const bridge = signedInBridge(cli.run);
    const { model, body } = liveProject();
    const shown: ProcurementContext = {
      ...model,
      buildState: "ok",
      sourceFingerprint: "shown",
    };
    const request = parsePlanRequest({
      ...body,
      expectedSourceFingerprint: "shown",
    });
    const planned = () =>
      cli.work().filter((call) => call.args[0] === "buy" && call.args.includes("--live"));

    const catalog = await bridge.plan(shown, parsePlanRequest(CATALOG_REFRESH));
    const { planId } = catalog.body as { planId: string };
    expect(
      await bridge.exportPacket(
        { ...shown, sourceFingerprint: "edited" },
        parsePlanRequest({ ...body, expectedSourceFingerprint: "edited", planId }),
      ),
    ).toMatchObject({ status: 409, body: { stalePlan: true } });
    // Saved after the engine's last build: `ink buy` would upload files nobody was shown.
    disk = "edited";
    expect(await bridge.plan(shown, request)).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining("Files on disk differ"), stalePlan: true },
    });
    disk = "broken";
    expect((await bridge.exportPacket(shown, request)).status).toBe(409);
    expect(planned()).toHaveLength(0);

    // The refusals left the project free for the next live check.
    disk = "shown";
    expect((await bridge.plan(shown, request)).status).toBe(200);
    const checks = () => cli.work().filter((call) => call.args[0] === "check");
    const before = checks().length;
    expect(planned()).toHaveLength(1);
    expect(planned()[0]?.args).toContain("--live");

    // An offline plan never asks the disk.
    expect((await bridge.plan(shown, parsePlanRequest({}))).status).toBe(200);
    expect(checks()).toHaveLength(before);
  });

  it("pins live CAD and its local parts and JSON to the checked bytes until buy finishes", async () => {
    const project = makeTempDir();
    const fileAbs = NodePath.join(project, "tray.ink");
    vi.stubEnv("INK_PATH", project);
    const parts = NodePath.join(project, "parts");
    NodeFS.mkdirSync(parts);
    const panel = NodePath.join(parts, "panel.ink");
    const dimensions = NodePath.join(parts, "size.json");
    const family = '{"tray":{"members":{"small":{"width":10}}}}';
    NodeFS.writeFileSync(NodePath.join(project, "families.json"), family);
    NodeFS.writeFileSync(fileAbs, '(members spec) (import "parts/panel.ink" as panel)');
    NodeFS.writeFileSync(
      panel,
      '(def s (read-json "size.json")) (def mark (import-stl "part.stl")) (def face (font "label.ttf"))',
    );
    const assets = ["part.stl", "label.ttf", "only-by-sku.json"];
    NodeFS.writeFileSync(NodePath.join(project, "tray.circuit.json"), "board");
    // macOS temporary folders can have a different spelling in the CLI's output.
    const tempAlias = NodePath.join(project, "tmp-link");
    NodeFS.symlinkSync(makeTempDir(), tempAlias, "dir");
    vi.stubEnv("TMPDIR", tempAlias);
    for (const name of assets) NodeFS.writeFileSync(NodePath.join(parts, name), name);
    const out = NodePath.join(project, "orders", "window-shade");
    const json = NodePath.join(out, "order-packet.json");
    const md = NodePath.join(out, "order-packet.md");
    NodeFS.writeFileSync(dimensions, '{"width":10}');
    const shown = { ...ctx, project, fileAbs, sourceFingerprint: "approved" };
    const request = parsePlanRequest({
      ...LIVE,
      expectedFileAbs: fileAbs,
      expectedSourceFingerprint: "approved",
    });
    let copied = "";
    let copiedHash = "wrong";
    const bridge = signedInBridge(async (_cli, args, options) => {
      if (args[1] === "--version") return ok("ink-buy");
      if (args[0] === "check")
        return ok(
          JSON.stringify({ ok: true, sources: args.at(-1) === fileAbs ? "approved" : copiedHash }),
        );
      if (args[0] === "bom") return ok(JSON.stringify({ buy_by_vendor: [], source_file: fileAbs }));
      if (args[0] !== "buy") return ok("", 1);
      expect(options.stdin).toBeUndefined();
      copied = args[2]!;
      NodeFS.writeFileSync(dimensions, '{"width":20}');
      expect(copied).not.toBe(fileAbs);
      const root = NodePath.dirname(copied);
      expect(NodeFS.readFileSync(NodePath.join(root, "families.json"), "utf8")).toBe(family);
      expect(NodeFS.readFileSync(NodePath.join(root, "tray.circuit.json"), "utf8")).toBe("board");
      for (const name of assets)
        expect(NodeFS.readFileSync(NodePath.join(root, "parts", name), "utf8")).toBe(name);
      expect(options.env?.INK_PATH?.split(NodePath.delimiter)[0]).toBe(root);
      expect(NodeFS.readFileSync(NodePath.join(root, "parts/size.json"), "utf8")).toBe(
        '{"width":10}',
      );
      if (args[1] === "export") {
        expect(args[4]).toBe(out);
        NodeFS.mkdirSync(out, { recursive: true });
        const canonical = NodeFS.realpathSync(copied);
        NodeFS.writeFileSync(
          json,
          JSON.stringify({
            source_file: canonical,
            instructions: "ink mesh " + canonical + " --target tray",
          }),
        );
        NodeFS.writeFileSync(md, "Source: " + canonical);
        return ok(JSON.stringify({ files: { json, md }, source_file: copied }));
      }
      return ok(packetEnvelope(true));
    });
    await bridge.bom(shown, { bench: true, volume: true });
    // A mismatch could be a file saved mid-check, so the order on screen is dropped.
    expect(await bridge.plan(shown, request)).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining("private copy differs"), stalePlan: true },
    });
    expect(copied).toBe("");
    copiedHash = "approved";
    // Buy used the verified copy, but the edit to size.json makes the resulting cart obsolete.
    expect(await bridge.plan(shown, request)).toMatchObject({
      status: 409,
      body: { stalePlan: true, error: expect.stringContaining("metadata changed") },
    });
    expect(copied).not.toBe("");
    expect(NodeFS.existsSync(copied)).toBe(false);
    NodeFS.writeFileSync(dimensions, '{"width":10}');
    expect((await bridge.exportPacket(shown, request)).status).toBe(200);
    expect(NodeFS.existsSync(copied)).toBe(false);
    const packet = JSON.parse(NodeFS.readFileSync(json, "utf8"));
    expect(packet.source_file).toBe(fileAbs);
    expect(packet.instructions).toBe("ink mesh " + fileAbs + " --target tray");
    expect(NodeFS.readFileSync(md, "utf8")).toContain(fileAbs);
    NodeFS.writeFileSync(panel, `(def mark (import-stl "${project}/mark.stl"))`);
    expect((await bridge.plan(shown, request)).status).toBe(409);
  });

  it("never touches the network unless live is requested", async () => {
    const cli = fakeCli(() => ok(packetEnvelope(true)));
    const bridge = signedInBridge(cli.run);
    await bridge.plan(ctx, parsePlanRequest({ refresh: true, vendor: "OSH Cut" }));
    await bridge.plan(ctx, parsePlanRequest({ live: "yes" }));
    for (const call of cli.work()) {
      expect(call.args).not.toContain("--live");
      expect(call.args).not.toContain("--refresh");
    }
  });

  it("mirrors symlinked bundles relative to the same catalog and reports timeouts separately", async () => {
    const { model } = liveProject();
    const root = model.project!;
    NodeFS.mkdirSync(NodePath.join(root, "parts"));
    const alias = NodePath.join(makeTempDir(), "bundle");
    NodeFS.symlinkSync(root, alias, "junction");
    const fileAbs = NodePath.join(alias, "shade.ink");
    const request = parsePlanRequest({ ...LIVE, expectedFileAbs: fileAbs });
    const ctx = { ...model, fileAbs, project: alias };
    const cli = fakeCli(() => ok(packetEnvelope(true)));
    const bridge = signedInBridge(cli.run);
    expect((await bridge.plan(ctx, request)).status).toBe(200);
    const paths = cli
      .work()
      .filter((c) => c.args[0] === "check")
      .map((c) => c.args.at(-1));
    expect(paths[0]).toBe(NodeFS.realpathSync(fileAbs));
    expect(paths[1]).toContain(NodePath.basename(root) + NodePath.sep + "shade.ink");
    const timeout = fakeCli(
      () => ok(""),
      ["buy"],
      () => ({ ...ok("", null), timedOut: true }),
    );
    const timedOut = await signedInBridge(timeout.run).plan(ctx, request);
    expect(timedOut).toMatchObject({
      status: 409,
      body: { error: expect.stringMatching(/Original model: .*timed out/) },
    });

    // An absolute import refuses the same way every time: the order on screen stays.
    NodeFS.writeFileSync(
      NodePath.join(root, "shade.ink"),
      `(import ${JSON.stringify(NodePath.join(makeTempDir(), "elsewhere.ink"))} as other)`,
    );
    const absolute = await bridge.plan(ctx, request);
    expect(absolute).toMatchObject({
      status: 409,
      body: { error: "Use relative imports before requesting a live quote." },
    });
    expect(absolute.body).not.toHaveProperty("stalePlan");
  });

  it("saves the viewed private cart and real CAD bytes without asking vendors again", async () => {
    const { model, body } = liveProject();
    const cli = fakeCli((args) => {
      if (args[0] === "buy")
        return ok(
          JSON.stringify({
            ...JSON.parse(packetEnvelope(true)),
            custom_fabrication: [
              {
                items: [{ id: "plate" }, { id: "bracket" }, { id: "unverified" }],
                handoff: { kind: "open_cart_url", url: "https://example.com/cart/private" },
              },
            ],
          }),
        );
      if (args[0] === "bom")
        return ok(
          JSON.stringify({
            cnc_laser: [
              {
                id: "custom:plate",
                process: "laser_cut",
                envelope_mm: [80, 2, 30],
                cad: { target: "plate", dxf_axis: "y" },
              },
              { id: "custom:bracket", process: "sheet_metal", bend_count: 2 },
              { id: "custom:unverified", process: "cnc_mill" },
            ],
          }),
        );
      if (args[0] === "slice") {
        expect(args).toContain("y");
        expect(args).toContain("--cut-only");
        NodeFS.writeFileSync(args.at(-1)!, "cut profile");
        return ok(JSON.stringify({ ok: true, axis: "y" }));
      } else if (args[0] === "step") {
        NodeFS.writeFileSync(args[3]!, "folded body");
        NodeFS.writeFileSync(
          args[3]!.replace(/\.step$/, ".step-receipt.json"),
          JSON.stringify({
            verified: true,
            step_sha256:
              args.at(-1) === "bracket"
                ? NodeCrypto.createHash("sha256").update("folded body").digest("hex")
                : "other",
          }),
        );
      }
      return ok("{}");
    });
    const bridge = signedInBridge(cli.run);
    const { planId, packet } = (await bridge.plan(model, parsePlanRequest(body))).body as {
      planId: string;
      packet: unknown;
    };
    const saved = await bridge.exportPacket(
      model,
      parsePlanRequest({ ...body, live: false, planId }),
    );
    expect(saved.status).toBe(200);
    const { downloads } = saved.body as { downloads: Record<string, string> };
    expect(JSON.parse(Buffer.from(downloads["order-packet.json"]!, "base64").toString())).toEqual(
      packet,
    );
    expect(Buffer.from(downloads["1-plate.dxf"]!, "base64").toString()).toBe("cut profile");
    expect(downloads["3-unverified.step"]).toBeUndefined();
    expect(Buffer.from(downloads["MISSING-FILES.txt"]!, "base64").toString()).toContain(
      "unverified",
    );
    expect(Buffer.from(downloads["2-bracket.step"]!, "base64").toString()).toBe("folded body");
    expect(cli.work().filter((c) => c.args[0] === "buy")).toHaveLength(1);
    expect(
      (
        await bridge.exportPacket(
          { ...model, benchPath: NodePath.join(model.project!, "other.json") },
          parsePlanRequest({ ...body, planId }),
        )
      ).status,
    ).toBe(409);
  });

  it("saves a placed sheet across its thickness and never fabricates the opposite hand", async () => {
    const { model, body } = liveProject();
    const web = {
      id: "custom:panel/web",
      process: "laser_cut",
      cutting_axis: "z",
      instance_paths: ["root/panel/web"],
      cad: { target: "root/panel/web", dxf_axis: "y" },
    };
    const cnc_laser = [
      web,
      { id: "custom:pocket", process: "laser_cut", envelope_mm: [80, 50, 3] },
      { id: "custom:warning", cad: { target: "warning", dxf_axis: "z" } },
      { id: "custom:old/missing" },
    ];
    const print_3d = [
      { id: "custom:root/left", instance_paths: ["root/right"], cad: { target: "root/right" } },
      {
        id: "mirror:root/left",
        instance_paths: ["root/left"],
        mirror_image_of: "custom:root/left",
        cad: null,
      },
      {
        id: "mirror:many",
        instance_paths: ["root/a", "root/b"],
        mirror_image_of: "custom:many",
        cad: null,
      },
    ];
    const cli = fakeCli((args) => {
      if (args[0] === "buy")
        return ok(
          JSON.stringify({
            ...JSON.parse(packetEnvelope(true)),
            source_file: model.fileAbs,
            custom_fabrication: [
              {
                items: [...cnc_laser, ...print_3d].map(({ id }) =>
                  id === "mirror:root/left" ? { id: "vendor-left", line_id: id } : { id },
                ),
              },
              {
                adapter: "fabworks_mcp",
                items: [{ id: web.id, instance_paths: web.instance_paths }],
              },
              { items: [{ id: "custom:root/left", instance_paths: ["root/left"] }] },
            ],
          }),
        );
      if (args[0] === "bom") return ok(JSON.stringify({ cnc_laser, print_3d }));
      const target = args[args.indexOf("--target") + 1]!;
      const out = args[0] === "step" ? args[3]! : args.at(-1)!;
      NodeFS.writeFileSync(out, target);
      if (args[0] === "step")
        NodeFS.writeFileSync(
          out.replace(/\.step$/, ".step-receipt.json"),
          JSON.stringify({
            verified: true,
            step_sha256: NodeCrypto.createHash("sha256").update(target).digest("hex"),
          }),
        );
      if (args[0] === "slice")
        return ok(
          JSON.stringify({
            ok: true,
            axis: args[args.indexOf("--axis") + 1],
            warnings: target === "warning" ? ["narrowing the hole"] : [],
          }),
        );
      return ok("{}");
    });
    const bridge = signedInBridge(cli.run);
    const { planId } = (await bridge.plan(model, parsePlanRequest({}))).body as { planId: string };
    const saved = await bridge.exportPacket(
      model,
      parsePlanRequest({ ...body, live: false, planId }),
    );
    const { downloads, omissions } = saved.body as {
      downloads: Record<string, string>;
      omissions: string[];
    };
    expect(omissions.join(" ")).toContain("narrowing the hole");
    expect(omissions.join(" ")).toContain("mirror:root/left");
    expect(omissions.filter((note) => note.includes("ink drawing"))).toEqual([
      expect.stringContaining("ink drawing " + model.fileAbs + " --target root/left"),
    ]);
    expect(omissions.join(" ")).toContain("mirror:many");
    expect(omissions.join(" ")).toContain("No unique fabrication target for custom:root/left");
    expect(omissions.join(" ")).toContain("old/missing");
    expect(Object.keys(downloads).filter((file) => /\.(stl|step|dxf)$/.test(file))).toEqual([
      "1-root-panel-web.dxf",
      "2-pocket.step",
      "4-root-right.stl",
      "5-root-panel-web.step",
    ]);
    expect(
      cli
        .work()
        .filter(({ args }) => args.includes("--target"))
        .map(({ args }) => [
          args[0],
          args[args.indexOf("--target") + 1],
          ...(args[0] === "slice" ? [args[args.indexOf("--axis") + 1]] : []),
        ]),
    ).toEqual([
      ["slice", "root/panel/web", "y"],
      ["step", "pocket"],
      ["slice", "warning", "z"],
      ["mesh", "root/right"],
      ["step", "root/panel/web"],
    ]);
  });

  it("exports into the project's orders folder named after the assembly", async () => {
    const cli = fakeCli(() =>
      ok(
        JSON.stringify({
          ...JSON.parse(packetEnvelope(true)),
          action: "export",
          files: { json: "/work/shade/orders/window-shade/order-packet.json" },
        }),
      ),
    );
    const bridge = signedInBridge(cli.run);
    const answer = await bridge.exportPacket(ctx, parsePlanRequest({}));
    expect(answer).toEqual({
      status: 200,
      body: {
        available: true,
        dir: "/work/shade/orders/window-shade",
        relativeDir: "orders/window-shade",
        files: { json: "/work/shade/orders/window-shade/order-packet.json" },
      },
    });
    expect(cli.work()[0]?.args.slice(0, 5)).toEqual([
      "buy",
      "export",
      "/work/shade/shade.ink",
      "--out",
      "/work/shade/orders/window-shade",
    ]);
  });

  it("runs overlapping exports into the same orders folder one after another", async () => {
    const events: string[] = [];
    const releases: Array<() => void> = [];
    const cli = fakeCli((args) => {
      if (args.includes("--live")) return ok(JSON.stringify({ files: {} }));
      const job = `job ${releases.length + 1}`;
      events.push(`${job} start ${args[4]}`);
      return new Promise<CliRun>((resolve) => {
        releases.push(() => {
          events.push(`${job} end`);
          resolve(ok(JSON.stringify({ ...JSON.parse(packetEnvelope(true)), files: {} })));
        });
      });
    });
    const bridge = signedInBridge(cli.run);
    const settle = async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    };

    const { model, body } = liveProject();
    const first = bridge.exportPacket(model, parsePlanRequest({}));
    let current: ProcurementContext = model;
    const queued = bridge.exportPacket(
      { ...model, current: async () => current },
      parsePlanRequest(body),
    );
    const second = bridge.exportPacket({ ...model, bundleRevision: 8 }, parsePlanRequest({}));
    await settle();
    expect(events).toEqual([`job 1 start ${model.project}/orders/window-shade`]);

    current = { ...ctx, fileAbs: "/work/shade/other.ink" };
    releases[0]!();
    expect((await queued).status).toBe(409);
    await settle();
    expect(events).toEqual([
      `job 1 start ${model.project}/orders/window-shade`,
      "job 1 end",
      `job 2 start ${model.project}/orders/window-shade`,
    ]);
    releases[1]!();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);

    // A different model writes to its own folder without waiting.
    const third = bridge.exportPacket(ctx, parsePlanRequest({}));
    const other = bridge.exportPacket({ ...ctx, modelName: "Desk lamp" }, parsePlanRequest({}));
    await settle();
    expect(events.slice(-2)).toEqual([
      "job 3 start /work/shade/orders/window-shade",
      "job 4 start /work/shade/orders/desk-lamp",
    ]);
    releases[2]!();
    releases[3]!();
    await Promise.all([third, other]);
  });

  it("reads only absolute .ink model paths and absolute project roots from the engine state", () => {
    expect(
      readEngineModel('{"project":"/w","fileAbs":"/w/a.ink","modelName":"A","bundleRevision":3}'),
    ).toEqual({
      project: "/w",
      fileAbs: "/w/a.ink",
      modelName: "A",
      bundleRevision: 3,
    });
    expect(readEngineModel('{"project":"rel/w","fileAbs":"/etc/passwd"}')).toEqual({
      project: null,
      fileAbs: null,
      modelName: null,
      bundleRevision: null,
    });
    expect(readEngineModel('{"fileAbs":"rel/a.ink"}').fileAbs).toBeNull();
    expect(
      readEngineModel(
        '{"fileAbs":"/w/a.ink","instanceId":"engine-a","sourceFingerprint":"abc","loading":true,"build":{"state":"building"}}',
      ),
    ).toMatchObject({
      instanceId: "engine-a",
      sourceFingerprint: "abc",
      loading: true,
      buildState: "building",
    });
    expect(readEngineModel("garbage")).toEqual({
      project: null,
      fileAbs: null,
      modelName: null,
      bundleRevision: null,
    });
    expect(slugifyAssembly("  Window Shade v2! ")).toBe("window-shade-v2");
  });

  it("feeds cached BOM JSON via stdin to the offline plan and caches per revision", async () => {
    const cli = fakeCli((args) => {
      if (args[0] === "bom") {
        return ok(JSON.stringify({ command: "bom", passed: true, buy_by_vendor: [] }));
      }
      return ok(packetEnvelope(true));
    });
    const bridge = signedInBridge(cli.run);
    await bridge.bom(ctx, parseBomQuery(new URLSearchParams()));
    const first = await bridge.plan(ctx, parsePlanRequest({ liveCatalog: true }));
    const second = await bridge.plan(ctx, parsePlanRequest({ liveCatalog: true }));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(cli.work()).toHaveLength(2);
    expect(cli.work()[1]?.args).toEqual([
      "buy",
      "plan",
      "--bom",
      "-",
      "--json",
      "--bench",
      ctx.benchPath,
    ]);
    expect(cli.work()[1]?.stdin).toBe('{"buy_by_vendor":[]}');
  });

  it("grades catalog rows once per revision and keeps the plan's BOM ungraded", async () => {
    const trust = {
      score: 6,
      provenance: {
        points: 3,
        best_source: "drawing",
        fields: { geometry: { tier: "drawing", source_index: 0 } },
        estimates: false,
        conflicts: false,
      },
      coverage: {
        points: 3,
        geometry: "has-dimension-citation",
        step_comparison: false,
        supplier: true,
        price: "recorded",
        mass: "missing",
        frames: false,
        rating_rules: false,
        missing_mass: ["root/n/p"],
      },
    };
    const root = makeTempDir();
    const dir = NodePath.join(root, "parts", "bearing");
    NodeFS.mkdirSync(dir, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(root, "assemblies"));
    const fileAbs = NodePath.join(root, "assemblies", "shade.ink");
    NodeFS.writeFileSync(fileAbs, '(import "../parts/bearing/608.ink")');
    NodeFS.writeFileSync(
      NodePath.join(dir, "families.json"),
      JSON.stringify({ bearings: { members: { "608": {} } } }),
    );
    NodeFS.writeFileSync(NodePath.join(dir, "bearings.ink"), '(import "parts/bearing/helper.ink")');
    NodeFS.writeFileSync(NodePath.join(dir, "helper.ink"), '(import "std")');
    const model = { ...ctx, fileAbs };
    const item = {
      id: "mcmaster:608",
      name: "608 bearing",
      vendor: "McMaster-Carr",
      sku: "5972K91",
    };
    const bom = { buy_by_vendor: [{ vendor: "McMaster-Carr", items: [item] }] };
    const cli = fakeCli((args) => {
      if (args[0] === "bom") return ok(JSON.stringify({ command: "bom", passed: true, ...bom }));
      if (args[0] === "parts") {
        return ok(
          JSON.stringify({
            parts: [
              {
                import: "parts/bearing/608.ink",
                suppliers: [{ supplier: "McMaster", number: "5972K91" }],
                trust,
              },
            ],
          }),
        );
      }
      return ok(packetEnvelope(true));
    });
    const bridge = signedInBridge(cli.run);
    const initial = await bridge.bom(model, parseBomQuery(new URLSearchParams()));
    expect(cli.work()).toHaveLength(1);
    const token = (initial.body as { trustToken: string }).trustToken;
    const first = await bridge.bom(model, parseBomQuery(new URLSearchParams({ trust: token })));
    const again = await bridge.bom(model, parseBomQuery(new URLSearchParams()));
    expect(again).toBe(first);
    expect(first.body).toEqual({
      available: true,
      revision: 7,
      scope: "whole-design",
      report: { buy_by_vendor: [{ vendor: "McMaster-Carr", items: [{ ...item, trust }] }] },
    });
    expect(cli.work().map((call) => call.args)).toEqual([
      ["bom", fileAbs, "--json", "--bench", "/home/me/.ink/bench.json"],
      ["parts", "info", "parts/bearing/608.ink"],
    ]);

    await bridge.plan(model, parsePlanRequest({ liveCatalog: true }));
    expect(cli.work()[2]?.stdin).toBe(JSON.stringify(bom));
  });

  it("still answers the Parts list when grading fails, and says so", async () => {
    const cli = fakeCli((args) =>
      args[0] === "parts"
        ? ok("", 1, "ink parts: no catalog on INK_PATH")
        : ok(
            JSON.stringify({
              command: "bom",
              buy_by_vendor: [{ vendor: "X", items: [{ id: "x", catalog_path: "parts/a/b.ink" }] }],
            }),
          ),
    );
    const bridge = signedInBridge(cli.run);
    const initial = await bridge.bom(ctx, parseBomQuery(new URLSearchParams()));
    const trust = (initial.body as { trustToken: string }).trustToken;
    const answer = await bridge.bom(ctx, parseBomQuery(new URLSearchParams({ trust })));
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      available: true,
      trustUnavailable: true,
      report: { buy_by_vendor: [{ items: [{ id: "x", catalog_path: "parts/a/b.ink" }] }] },
    });
  });

  it("renders custom part thumbnails only on demand and keeps them on disk across restarts", async () => {
    const dir = makeTempDir();
    const baseDir = makeTempDir();
    const fileAbs = NodePath.join(dir, "shade.ink");
    NodeFS.writeFileSync(fileAbs, "(assembly shade)");
    const report = {
      buy_by_vendor: [],
      make: [{ id: "custom:bracket" }, { id: "custom:bracket" }, { id: "custom:cap" }],
    };
    const cli = fakeCli((args) => {
      if (args[0] === "bom") return ok(JSON.stringify(report));
      if (args[0] === "buy") return ok(packetEnvelope(false));
      NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, `png:${args[3]}`);
      return ok("");
    });
    const model = { ...ctx, project: dir, fileAbs };
    const bridge = signedInBridge(cli.run, Date.now, { baseDir });
    await bridge.bom(model, parseBomQuery(new URLSearchParams()));
    await bridge.plan(model, parsePlanRequest({ liveCatalog: true }));
    const renders = () => cli.work().filter((call) => call.args[0] === "render");
    expect(renders()).toHaveLength(0);

    const [bracket, duplicate] = await Promise.all([
      bridge.partThumbnail(model, "bracket"),
      bridge.partThumbnail(model, "bracket"),
    ]);
    expect(bracket).toEqual(duplicate);
    expect(new TextDecoder().decode(bracket!.png)).toBe("png:bracket");
    expect(await bridge.partThumbnail(model, "cap")).not.toBeNull();
    expect(renders().map((call) => call.args[3])).toEqual(["bracket", "cap"]);
    expect(renders().map((call) => call.rayonThreads)).toEqual([
      buildInkBackgroundSubprocessEnv().RAYON_NUM_THREADS,
      buildInkBackgroundSubprocessEnv().RAYON_NUM_THREADS,
    ]);

    const restarted = signedInBridge(cli.run, Date.now, { baseDir });
    const fromDisk = await restarted.partThumbnail({ ...model, bundleRevision: 1 }, "bracket");
    expect(fromDisk).toEqual(bracket);
    expect(renders()).toHaveLength(2);

    NodeFS.writeFileSync(fileAbs, "(assembly shade-v2)");
    await restarted.partThumbnail(model, "bracket");
    expect(renders()).toHaveLength(3);
  });

  it("draws and tracks the project part when an installed catalog has the same name", async () => {
    const project = makeTempDir();
    const installed = makeTempDir();
    vi.stubEnv("INK_PATH", installed);
    for (const dir of [project, installed]) {
      NodeFS.mkdirSync(NodePath.join(dir, "parts"));
      NodeFS.writeFileSync(NodePath.join(dir, "parts", "bar.ink"), "(body bar)");
    }
    const fileAbs = NodePath.join(project, "models", "shade.ink");
    NodeFS.mkdirSync(NodePath.dirname(fileAbs));
    NodeFS.writeFileSync(fileAbs, '(import "parts/bar.ink" as bar)');
    const roots: Array<string | undefined> = [];
    const run: RunCli = async (_cli, args, { env }) => {
      roots.push(env?.INK_PATH?.split(NodePath.delimiter)[0]);
      NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, "png");
      return ok("");
    };
    const bridge = signedInBridge(run);
    const ask = () => bridge.partThumbnail({ ...ctx, fileAbs, project }, "bar");
    const first = await ask();
    expect(first).not.toBeNull();
    NodeFS.writeFileSync(NodePath.join(installed, "parts", "bar.ink"), "(body fallback)");
    expect((await ask())?.etag).toBe(first?.etag);
    NodeFS.writeFileSync(NodePath.join(project, "parts", "bar.ink"), "(body edited)");
    const edited = await ask();
    expect(edited).not.toBeNull();
    expect(edited?.etag).not.toBe(first?.etag);
    const local = NodeFS.realpathSync(project);
    expect(roots).toEqual([local, local]);
  });

  it("reuses a fingerprint only within one engine's revision and tile burst", async () => {
    const dir = makeTempDir();
    const fileAbs = NodePath.join(dir, "shade.ink");
    const part = NodePath.join(dir, "part.ink");
    NodeFS.writeFileSync(fileAbs, '(import "part.ink")\n(assembly shade)');
    let version = 0;
    // A different length each time, so the change shows even within one mtime tick.
    const editPart = () => NodeFS.writeFileSync(part, `(body part-${"v".repeat(++version)})`);
    editPart();
    const cli = fakeCli((args) => {
      NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, `png:${args[3]}`);
      return ok("");
    });
    let clock = 1_000_000;
    const bridge = signedInBridge(cli.run, () => clock);
    const model = { ...ctx, project: dir, fileAbs, engineInstance: 1, bundleRevision: 1 };
    const etag = async (context: ProcurementContext) =>
      (await bridge.partThumbnail(context, "bracket"))?.etag;
    let last = await etag(model);

    // An imported part changing inside the same engine revision and burst reuses the fingerprint...
    editPart();
    clock += 500;
    expect(await etag(model)).toBe(last);
    // ...but a restarted engine counting from revision 1 again sees the change,
    const restarted = { ...model, engineInstance: 2 };
    expect(await etag(restarted)).not.toBe(last);
    last = await etag(restarted);
    // as does a model the engine gives no revision,
    const unrevised = { ...model, bundleRevision: null };
    expect(await etag(unrevised)).toBe(last);
    editPart();
    expect(await etag(unrevised)).not.toBe(last);
    last = await etag(unrevised);
    // and the same revision once the burst is over.
    editPart();
    clock += 5_000;
    expect(await etag(model)).not.toBe(last);
  });

  it("stops a part render once nobody waits for it, and draws it afresh when asked again", async () => {
    const dir = makeTempDir();
    const fileAbs = NodePath.join(dir, "shade.ink");
    NodeFS.writeFileSync(fileAbs, "(assembly shade)");
    const renders: Array<{ target: string; signal: AbortSignal; exit: (run: CliRun) => void }> = [];
    const run: RunCli = (_cli, args, { signal }) =>
      new Promise((resolve) => {
        const exit = (result: CliRun) => {
          if (result.code === 0)
            NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, `png:${args[3]}`);
          resolve(result);
        };
        renders.push({ target: args[3]!, signal: signal!, exit });
      });
    const bridge = signedInBridge(run, Date.now, { maxConcurrentThumbnails: 1 });
    const model = { ...ctx, project: dir, fileAbs };
    const ask = (target: string) => {
      const request = new AbortController();
      return { request, picture: bridge.partThumbnail(model, target, request.signal) };
    };
    const [list, detail, queued] = [ask("bracket"), ask("bracket"), ask("cap")];
    await vi.waitFor(() => expect(renders).toHaveLength(1));

    list.request.abort();
    expect(renders[0]!.signal.aborted).toBe(false);
    detail.request.abort();
    queued.request.abort();
    expect(renders[0]!.signal.aborted).toBe(true);

    // Back before the stopped process has exited: neither joined to it nor held to a failure.
    const [back, again] = [ask("bracket"), ask("bracket")];
    renders[0]!.exit(ok("", null));
    expect(await detail.picture).toBeNull();
    expect(await queued.picture).toBeNull();
    await vi.waitFor(() => expect(renders).toHaveLength(2));
    expect(renders[1]!.target).toBe("bracket");
    again.request.abort();
    expect(renders[1]!.signal.aborted).toBe(false);
    renders[1]!.exit(ok(""));
    expect(new TextDecoder().decode((await back.picture)!.png)).toBe("png:bracket");
    expect(renders).toHaveLength(2);
  });

  it("never keeps a part picture drawn from other source files than its version's", async () => {
    const dir = makeTempDir();
    const fileAbs = NodePath.join(dir, "shade.ink");
    const part = NodePath.join(dir, "part.ink");
    NodeFS.writeFileSync(fileAbs, '(import "part.ink")\n(assembly shade)');
    NodeFS.writeFileSync(part, "cube");
    const edit = () => {
      NodeFS.renameSync(part, `${part}.kept`);
      NodeFS.writeFileSync(part, "long bar");
    };
    // Moving the old file back restores its contents and modified time.
    const undo = () => NodeFS.renameSync(`${part}.kept`, part);
    const exits: Array<(drawn: string) => void> = [];
    const run: RunCli = (_cli, args) =>
      new Promise((resolve) => {
        exits.push((drawn) => {
          NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, drawn);
          resolve(ok(""));
        });
      });
    const bridge = signedInBridge(run, Date.now, { maxConcurrentThumbnails: 1 });
    const model = { ...ctx, project: dir, fileAbs };
    const ask = async (target: string) => {
      const picture = await bridge.partThumbnail(model, target);
      return picture && new TextDecoder().decode(picture.png);
    };
    const started = (count: number) => vi.waitFor(() => expect(exits).toHaveLength(count));

    // Edited while one draws and another waits: the first is dropped, the second never starts.
    const [drawing, queued] = [ask("cap"), ask("bracket")];
    await started(1);
    edit();
    exits[0]!("long bar");
    expect(await drawing).toBeNull();
    expect(await queued).toBeNull();
    undo();

    const undone = ask("bracket");
    await started(2);
    edit();
    undo();
    exits[1]!("long bar");
    expect(await undone).toBeNull();

    const again = ask("bracket");
    await started(3);
    exits[2]!("cube");
    expect([await again, await ask("bracket")]).toEqual(["cube", "cube"]);
    expect(exits).toHaveLength(3);
  });

  it("redraws a part picture when a mesh, font or table it reads changes, and only then", async () => {
    const dir = makeTempDir();
    const baseDir = makeTempDir();
    const fileAbs = NodePath.join(dir, "shade.ink");
    const assets = ["part.stl", "label.ttf", "size.json"];
    NodeFS.writeFileSync(fileAbs, '(import "part.ink")\n(assembly shade)');
    NodeFS.writeFileSync(
      NodePath.join(dir, "part.ink"),
      '(import-stl "part.stl") (font "label.ttf") (read-json "size.json")',
    );
    for (const name of assets) NodeFS.writeFileSync(NodePath.join(dir, name), "old");
    const cli = fakeCli((args) => {
      NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, "png");
      return ok("");
    });
    // A restarted server each time, so only the picture on disk can answer.
    const ask = () =>
      signedInBridge(cli.run, Date.now, { baseDir }).partThumbnail(
        { ...ctx, project: dir, fileAbs },
        "bracket",
      );
    await ask();
    NodeFS.writeFileSync(NodePath.join(dir, "notes.txt"), "unrelated");
    await ask();
    expect(cli.work()).toHaveLength(1);
    for (const [index, name] of assets.entries()) {
      NodeFS.writeFileSync(NodePath.join(dir, name), "edited");
      await ask();
      await ask();
      expect(cli.work(), name).toHaveLength(index + 2);
    }
  });

  it("rejects unsafe partThumbnail targets without spawning ink render", async () => {
    const cli = fakeCli(() => ok(""));
    const bridge = signedInBridge(cli.run);
    expect(await bridge.partThumbnail(ctx, "../etc/passwd")).toBeNull();
    expect(await bridge.partThumbnail(ctx, "bad;rm -rf")).toBeNull();
    expect(await bridge.partThumbnail(ctx, "--out")).toBeNull();
    expect(await bridge.partThumbnail(ctx, "-v")).toBeNull();
    expect(cli.work()).toHaveLength(0);
  });
});
