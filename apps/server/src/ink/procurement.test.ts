// oxlint-disable effecttsgo/node-builtin-import -- Writes a temp model and part-thumbnail disk cache.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  makeProcurementBridge,
  readEngineModel,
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
import { buildInkBackgroundSubprocessEnv } from "./inkUtil.ts";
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
  it("passes the server's bench file explicitly, or --no-bench and --skip-volume when asked", async () => {
    const cli = fakeCli(() =>
      ok(JSON.stringify({ command: "bom", passed: true, buy_by_vendor: [] })),
    );
    const bridge = makeProcurementBridge(cli.run);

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
    const bridge = makeProcurementBridge(cli.run);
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
    const bridge = makeProcurementBridge(async (_, args, { signal }) => {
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
    const bridge = makeProcurementBridge(async (_, args, { signal }) => {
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

        const cli = fakeCli((args) =>
          args[0] === "bom" ? ok(JSON.stringify({ buy_by_vendor: [] })) : ok(packetEnvelope(true)),
        );
        const bridge = makeProcurementBridge(cli.run);
        yield* Effect.promise(() => bridge.plan(projectCtx, parsePlanRequest({})));
        yield* Effect.promise(() => bridge.bom(projectCtx, parseBomQuery(new URLSearchParams())));
        expect(cli.work().map((call) => call.args)).toEqual([
          ["buy", "plan", fileAbs, "--json", "--bench", shopPath],
          ["bom", fileAbs, "--json", "--bench", shopPath],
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
    const bridge = makeProcurementBridge(cli.run);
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
    expect(calls().slice(2)).toEqual([
      ["buy", "plan", fileAbs, "--json", "--bench", shop],
      ["bom", fileAbs, "--json", "--bench", shop],
    ]);
  });

  it("rejects a different profile between the plugin probe and pricing", async () => {
    const shop = NodePath.join(makeTempDir(), "shop.md");
    const model = { ...ctx, benchPath: shop };
    const probing = makeProcurementBridge(async (_, args) => {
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
    const bridge = makeProcurementBridge(cli.run);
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

    const pendingBoms: Array<(stock: string) => void> = [];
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
            pendingBoms.push((stock) => resolve(ok(JSON.stringify({ buy_by_vendor: [], stock }))));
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
    const bridge = makeProcurementBridge(cli.run);
    const model = { ...ctx, benchPath: shopPath };
    const query = parseBomQuery(new URLSearchParams());

    // 1. True BOM ABA (M3 -> M4 -> M3 while bom1 is still running): concurrent bom2 must NOT join bom1.
    const bom1 = bridge.bom(model, query);
    await expect.poll(() => pendingBoms.length).toBe(1);
    NodeFS.writeFileSync(shopPath, "- M4 screws\n");
    const bom1Read = readStock(shopPath);
    NodeFS.writeFileSync(shopPath, "- M3 screws\n");
    const bom2 = bridge.bom(model, query);
    pendingBoms.shift()!(bom1Read);
    const [resBom1, resBom2] = await Promise.all([bom1, bom2]);
    expect(resBom1.body).toMatchObject({ report: { stock: "- M4 screws" } });
    expect(resBom2.body).toMatchObject({ report: { stock: "- M3 screws" } });

    // 2. True offline-plan ABA + concurrent plan2 must NOT join plan1.
    const plan1 = bridge.plan(model, parsePlanRequest({}));
    await expect.poll(() => pendingPlans.length).toBe(1);
    NodeFS.writeFileSync(shopPath, "- M4 screws\n");
    const plan1Read = readStock(shopPath);
    NodeFS.writeFileSync(shopPath, "- M3 screws\n");
    const plan2 = bridge.plan(model, parsePlanRequest({}));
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
    const tempRead = readStock(absentPath);
    NodeFS.unlinkSync(absentPath);
    pendingBoms.shift()!(tempRead);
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
    const stockBRead = readStock(linkPath);
    NodeFS.unlinkSync(linkPath);
    NodeFS.symlinkSync(targetA, linkPath);
    pendingBoms.shift()!(stockBRead);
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
    const indReadB = readStock(indirectShop);
    NodeFS.unlinkSync(currentLink);
    NodeFS.symlinkSync(dirA, currentLink);
    const indBom2 = bridge.bom(indirectModel, query);
    pendingBoms.shift()!(indReadB);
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
    const dangRead = readStock(danglingLink);
    NodeFS.unlinkSync(otherTarget);
    const dangBom2 = bridge.bom(danglingModel, query);
    pendingBoms.shift()!(dangRead);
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
    await expect.poll(() => pendingBoms.length).toBe(1);
    NodeFS.renameSync(activeDir, backupDir);
    NodeFS.renameSync(otherSwapDir, activeDir);
    const swapReadB = readStock(swapShop);
    NodeFS.renameSync(activeDir, otherSwapDir);
    NodeFS.renameSync(backupDir, activeDir);
    const swapBom2 = bridge.bom(swapModel, query);
    pendingBoms.shift()!(swapReadB);
    const [resSwap1, resSwap2] = await Promise.all([swapBom1, swapBom2]);
    expect(resSwap1.body).toMatchObject({ report: { stock: "- stock B" } });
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
    await expect.poll(() => pendingBoms.length).toBe(1);
    NodeFS.renameSync(realDirA, realDirBak);
    NodeFS.renameSync(realDirB, realDirA);
    const symSwapReadB = readStock(symSwapShop);
    NodeFS.renameSync(realDirA, realDirB);
    NodeFS.renameSync(realDirBak, realDirA);
    const symSwapBom2 = bridge.bom(symSwapModel, query);
    pendingBoms.shift()!(symSwapReadB);
    const [resSymSwap1, resSymSwap2] = await Promise.all([symSwapBom1, symSwapBom2]);
    expect(resSymSwap1.body).toMatchObject({ report: { stock: "- sym stock B" } });
    expect(resSymSwap2.body).toMatchObject({ report: { stock: "- sym stock A" } });
  });

  it("never feeds a --skip-volume BOM into a plan", async () => {
    const cli = fakeCli((args) => {
      if (args[0] !== "bom") return ok(packetEnvelope(true));
      const volume = !args.includes("--skip-volume");
      return ok(JSON.stringify({ buy_by_vendor: [], volume }));
    });
    const bridge = makeProcurementBridge(cli.run);

    await bridge.bom(ctx, parseBomQuery(new URLSearchParams("volume=0")));
    await bridge.plan(ctx, parsePlanRequest({}));
    expect(cli.work()[1]).toEqual({
      args: ["buy", "plan", "/work/shade/shade.ink", "--json", "--bench", ctx.benchPath],
    });

    await bridge.bom(ctx, parseBomQuery(new URLSearchParams("volume=1")));
    await bridge.plan(ctx, parsePlanRequest({ liveCatalog: true }));
    expect(cli.work()[3]).toEqual({
      args: ["buy", "plan", "--bom", "-", "--json", "--bench", ctx.benchPath, "--live-catalog"],
      stdin: '{"buy_by_vendor":[],"volume":true}',
    });
  });

  it("prices the whole design: no --target, and every answer says so", async () => {
    const cli = fakeCli((args) =>
      args[0] === "bom" ? ok(JSON.stringify({ buy_by_vendor: [] })) : ok(packetEnvelope(true)),
    );
    const bridge = makeProcurementBridge(cli.run);
    const bom = await bridge.bom(ctx, parseBomQuery(new URLSearchParams()));
    const plan = await bridge.plan(ctx, parsePlanRequest({ liveCatalog: true }));
    expect(bom.body).toMatchObject({ scope: "whole-design" });
    expect(plan.body).toMatchObject({ scope: "whole-design" });
    expect(cli.work().some((call) => call.args.includes("--target"))).toBe(false);
  });

  it("answers 200 unavailable, not an error, when the CLI, plugin or model is missing", async () => {
    const cli = fakeCli(() => ok("{}"), ["bom"]);
    const bridge = makeProcurementBridge(cli.run);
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
    const bridge = makeProcurementBridge(fakeCli(() => next).run);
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
    const bridge = makeProcurementBridge(cli.run);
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

  it("asks one vendor live, and widens to the whole order only when no other shop gets files", async () => {
    const { model, body } = liveProject();
    const shop = (vendor: string, adapter: string) => ({
      vendor,
      adapter,
      workflow_kind: "automated_quote",
      pricing: { freshness: "quote_required" },
      handoff: { kind: "upload_bundle" },
      items: [],
    });
    let catalog = [shop("OSH Cut", "oshcut_mcp")];
    let knowsFlag = true;
    const cli = fakeCli((args) => {
      if (args.some((arg) => arg.startsWith("--live-vendor")) && !knowsFlag)
        return ok(
          JSON.stringify({
            command: "buy",
            passed: false,
            error: 'unknown option "--live-vendor"',
            exit_code: 2,
          }),
          2,
        );
      return ok(
        JSON.stringify({ ...JSON.parse(packetEnvelope(true)), custom_fabrication: catalog }),
      );
    });
    const bridge = makeProcurementBridge(cli.run);
    const onScreen = async () =>
      ((await bridge.plan(model, parsePlanRequest(CATALOG_REFRESH))).body as { planId: string })
        .planId;
    const ask = async (basePlanId?: string) =>
      bridge.plan(
        model,
        parsePlanRequest({ ...body, liveVendor: "OSH Cut", ...(basePlanId ? { basePlanId } : {}) }),
      );
    const buyRuns = () => cli.work().filter((call) => call.args[0] === "buy");

    const scoped = await ask(await onScreen());
    expect(scoped.body).toMatchObject({ live: true, liveVendor: "OSH Cut", liveScope: "vendor" });
    expect(buyRuns().at(-1)?.args).toEqual([
      "buy",
      "plan",
      expect.stringContaining("ink-quote-"),
      "--json",
      "--bench",
      ctx.benchPath,
      "--live-catalog",
      "--live-vendor=OSH Cut",
    ]);

    // An older ink: OSH Cut is the only shop the order sends files to, so asking all is the same ask.
    knowsFlag = false;
    let before = buyRuns().length;
    const fallback = await ask(await onScreen());
    expect(fallback.status).toBe(200);
    expect(fallback.body).toMatchObject({ liveVendor: "OSH Cut", liveScope: "order" });
    const liveRuns = buyRuns()
      .slice(before)
      .filter((call) =>
        call.args.some((arg) => arg === "--live" || arg.startsWith("--live-vendor")),
      );
    expect(liveRuns.map((call) => call.args.slice(-2))).toEqual([
      ["--live-catalog", "--live-vendor=OSH Cut"],
      [ctx.benchPath, "--live"],
    ]);

    // Another shop would get part files too, or the plan on screen is unknown: refuse, never widen.
    catalog = [shop("OSH Cut", "oshcut_mcp"), shop("Slant 3D", "slant3d_mcp")];
    for (const base of [await onScreen(), undefined]) {
      before = buyRuns().length;
      const refused = await ask(base);
      expect(refused.status).toBe(409);
      expect((refused.body as { error: string }).error).toContain("Check live prices");
      expect(
        buyRuns()
          .slice(before)
          .some((call) => call.args.includes("--live")),
      ).toBe(false);
    }

    // Any other failure is the vendor's answer, not a reason to ask every shop.
    const failing = fakeCli((args) =>
      args.some((arg) => arg.startsWith("--live-vendor"))
        ? ok(JSON.stringify({ command: "buy", error: "OSH Cut is not in this order" }), 2)
        : ok(packetEnvelope(true)),
    );
    const strict = makeProcurementBridge(failing.run);
    expect(await strict.plan(model, parsePlanRequest({ ...body, liveVendor: "OSH Cut" }))).toEqual({
      status: 502,
      body: { error: "OSH Cut is not in this order" },
    });
    expect(failing.work().filter((call) => call.args.includes("--live"))).toHaveLength(0);

    // A vendor name only rides along with a live ask; anything else is refused, never widened.
    expect(parsePlanRequest({ liveVendor: "OSH Cut" }).liveVendor).toBeUndefined();
    for (const name of ["-h", "--refresh", "Bob's Fab", ""]) {
      expect(
        await strict.plan(model, parsePlanRequest({ ...body, liveVendor: name })),
        name,
      ).toEqual({ status: 400, body: { error: "That is not a vendor name." } });
    }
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
    const bridge = makeProcurementBridge(cli.run);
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
  });

  it("runs a live check only for the built model the buyer confirmed", async () => {
    const { model, body } = liveProject();
    const cli = fakeCli(() => ok(packetEnvelope(true)));
    const bridge = makeProcurementBridge(cli.run);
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
    const bridge = makeProcurementBridge(cli.run);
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
    const bridge = makeProcurementBridge(cli.run);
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
    const bridge = makeProcurementBridge(cli.run);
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
    NodeFS.writeFileSync(fileAbs, '(import "parts/panel.ink" as panel)');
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
    const bridge = makeProcurementBridge(async (_cli, args, options) => {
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
        NodeFS.writeFileSync(json, JSON.stringify({ source_file: canonical }));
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
    expect(JSON.parse(NodeFS.readFileSync(json, "utf8")).source_file).toBe(fileAbs);
    expect(NodeFS.readFileSync(md, "utf8")).toContain(fileAbs);
    NodeFS.writeFileSync(panel, `(def mark (import-stl "${project}/mark.stl"))`);
    expect((await bridge.plan(shown, request)).status).toBe(409);
  });

  it("never touches the network unless live is requested", async () => {
    const cli = fakeCli(() => ok(packetEnvelope(true)));
    const bridge = makeProcurementBridge(cli.run);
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
    const bridge = makeProcurementBridge(cli.run);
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
    const timedOut = await makeProcurementBridge(timeout.run).plan(ctx, request);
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
              { id: "custom:plate", process: "laser_cut", envelope_mm: [80, 2, 30] },
              { id: "custom:bracket", process: "sheet_metal", bend_count: 2 },
              { id: "custom:unverified", process: "cnc_mill" },
            ],
          }),
        );
      if (args[0] === "slice") {
        expect(args).toContain("y");
        expect(args).toContain("--cut-only");
        NodeFS.writeFileSync(args.at(-1)!, "cut profile");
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
    const bridge = makeProcurementBridge(cli.run);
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
    const bridge = makeProcurementBridge(cli.run);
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
    const bridge = makeProcurementBridge(cli.run);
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

  it("feeds cached BOM JSON via stdin to --live-catalog plan and caches per revision", async () => {
    const cli = fakeCli((args) => {
      if (args[0] === "bom") {
        return ok(JSON.stringify({ command: "bom", passed: true, buy_by_vendor: [] }));
      }
      return ok(packetEnvelope(true));
    });
    const bridge = makeProcurementBridge(cli.run);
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
      "--live-catalog",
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
    const bridge = makeProcurementBridge(cli.run);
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
    const bridge = makeProcurementBridge(cli.run);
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
    const bridge = makeProcurementBridge(cli.run, Date.now, { baseDir });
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

    const restarted = makeProcurementBridge(cli.run, Date.now, { baseDir });
    const fromDisk = await restarted.partThumbnail({ ...model, bundleRevision: 1 }, "bracket");
    expect(fromDisk).toEqual(bracket);
    expect(renders()).toHaveLength(2);

    NodeFS.writeFileSync(fileAbs, "(assembly shade-v2)");
    await restarted.partThumbnail(model, "bracket");
    expect(renders()).toHaveLength(3);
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
    const bridge = makeProcurementBridge(cli.run, () => clock);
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

  it("rejects unsafe partThumbnail targets without spawning ink render", async () => {
    const cli = fakeCli(() => ok(""));
    const bridge = makeProcurementBridge(cli.run);
    expect(await bridge.partThumbnail(ctx, "../etc/passwd")).toBeNull();
    expect(await bridge.partThumbnail(ctx, "bad;rm -rf")).toBeNull();
    expect(await bridge.partThumbnail(ctx, "--out")).toBeNull();
    expect(await bridge.partThumbnail(ctx, "-v")).toBeNull();
    expect(cli.work()).toHaveLength(0);
  });
});
