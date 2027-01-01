// oxlint-disable effecttsgo/node-builtin-import -- Exercises real local binary probing, zip archive staging, and cross-repo producer output contracts.
/** Cross-repo producer-output and local binary capability contract tests. */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  buildInkBinaryEnv,
  extractAndStageInkArchive,
  INK_UNIFIED_LICENSE_NOTICES,
  resolveBinPaths,
  verifyStagedInkBundle,
} from "../../../../scripts/lib/ink-binaries.mjs";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { parseEngineReadyLine, resolveInkEngineLaunch } from "./engine/spawn.ts";
import { makeInkHttpLayer } from "./http.ts";
import { fetchInkCloudStatus, resolveInkCloudConfig } from "./inkCloud.ts";
import { InkEngineService } from "./InkEngineService.ts";
import type { RunCli } from "./inkUtil.ts";
import {
  cliRun,
  createTempDirTracker,
  inkTestProcessRunnerLayer,
  ownerSession,
} from "./testHelpers.ts";
import {
  clearLocalInkCapabilitiesCache,
  parseInkHelpCapabilities,
  parseInkPluginsJsonCapabilities,
  probeLocalInkCapabilities,
} from "./localCapabilities.ts";
import { resolveInkToolbeltEnv, type InkToolbeltEnv } from "./toolbelt.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-producer-contracts-");
const disposers: Array<() => Promise<void>> = [];

afterEach(async () => {
  clearLocalInkCapabilitiesCache();
  while (disposers.length > 0) await disposers.pop()?.();
  cleanup();
});

const KERNEL_HELP_OUTPUT = [
  "ink - an implicit geometry kernel for AI agents",
  "",
  "usage: ink <command> <file.ink> [options]; ink help <command>: one command and its options; ink --version.",
  "Answers are JSON; help, spec and std print text.",
  "",
  "commands:",
  "  check       Load the model: its own params, defs, fns, bodies, assemblies with frames, claims and warnings.",
  "              --load --imports --name",
  "  eval        The field's value, inside or not, gradient, and rates of change.",
  "              --target --points --keys --all-params",
  "  bounds      Each target's proven bounding box.",
  "  mass        Mass, volume and centre of mass, estimated to 2%.",
  "  slice       Cross-section loops in a plane: kind, area, perimeter, bounds.",
  "  mesh        Write STL or 3MF (to print) or GLB (to view).",
  "  components  Count cavities by proof.",
  "  interfere   Overlaps between an assembly's instances outside contact zones.",
  "  require     What the file's requirements answer.",
  "  ray         Where rays first hit each target.",
  "  distance    Minimum distance between two targets.",
  "  render      Labelled PNG from iso, top, front and right.",
  "  print-check FDM advice from each target's print mesh as placed.",
  "  spec        The language reference.",
  "  std         The standard library.",
  "  shop        The user's Shop Profile.",
  "  plugins     External plugins: list what is built in and found.",
  "  doctor      Diagnose local ink installation.",
  "  mcp         Serve these commands over MCP (stdio).",
  "  help        This text.",
  "",
  "options (every command on a file takes --param and --t):",
  "  --param               Set a param (repeatable).",
  "  --compact             No whitespace.",
].join("\n");

const SIM_PACKAGE_SECTION = [
  "",
  "package commands:",
  "  effort      The effort each actuator supplies along the written motion.",
  "                example: ink effort examples/arm.ink",
  "  flow        Run a (flow ...): incompressible flow and conjugate heat.",
  "                [--name NAME] [--res MM]",
  "  solve       Run a (study ...): finite elements on the implicit shape, no mesh.",
  "                [--study NAME] [--res MM]",
  "  topology    Run a (topology ...): a stiff layout of a study's shape.",
].join("\n");

const HOSTED_PACKAGE_SECTION = [
  SIM_PACKAGE_SECTION,
  "  parts       Search the installed parts catalog by WORDS.",
  "  share       Write the GLB inkbuild.com shows.",
].join("\n");

const UNIFIED_BUILTINS_SECTION = [
  "",
  "built-in tools (ink help COMMAND: its guide):",
  "  engine      Run Ink Build's headless engine daemon; prints one ready JSON line.",
  "  verify      Exact-SDF assembly verification.",
  "  bom         Buyable BOM of an .ink assembly.",
  "  bench       The user's Shop Profile (~/.ink/profiles/<id>.md).",
  "  buy         4-rung external vendor procurement & quoting.",
  "  drawing     Engineering drawing of an .ink part or assembly.",
  "  step        STEP interop (SolidCore): verify, inspect, import, export.",
].join("\n");

const PLUGINS_HELP_SECTION = [
  "",
  "plugins (ink help COMMAND: where each comes from):",
  "  pcb         Custom PCBs (powered by tscircuit): search, check, build, import, inspect, export, contract.",
].join("\n");

const SIM_HELP_OUTPUT = KERNEL_HELP_OUTPUT.replace(
  "\noptions (",
  `${SIM_PACKAGE_SECTION}\n\noptions (`,
);

const UNIFIED_HELP_NO_PLUGINS = KERNEL_HELP_OUTPUT.replace(
  "\noptions (",
  `${HOSTED_PACKAGE_SECTION}${UNIFIED_BUILTINS_SECTION}\n\noptions (`,
);

const UNIFIED_HELP_WITH_ELECTRONICS = KERNEL_HELP_OUTPUT.replace(
  "\noptions (",
  `${HOSTED_PACKAGE_SECTION}${UNIFIED_BUILTINS_SECTION}${PLUGINS_HELP_SECTION}\n\noptions (`,
);

const UNIFIED_PLUGINS_JSON = JSON.stringify({
  ok: true,
  action: "list",
  builtin: [
    { name: "engine", commands: ["engine"], aliases: [] },
    { name: "verify", commands: ["verify"], aliases: [] },
    { name: "bom", commands: ["bom"], aliases: [] },
    { name: "bench", commands: ["bench"], aliases: [] },
    { name: "buy", commands: ["buy"], aliases: [] },
    { name: "drawing", commands: ["drawing"], aliases: ["draw"] },
    { name: "step", commands: ["step"], aliases: [] },
  ],
  plugins: [
    {
      name: "bom",
      commands: [],
      shadowed: ["bom"],
      health: "shadowed",
      fix: "ink or an earlier plugin answers every command it names (bom)",
    },
    {
      name: "electronics",
      commands: ["pcb"],
      shadowed: [],
      health: "ok",
      fix: null,
    },
  ],
  broken: [],
  disabled: false,
  install_dir: "/home/u/.ink/plugins",
  search_dirs: ["/home/u/.local/bin/plugins", "/home/u/.ink/plugins"],
});

const KERNEL_PLUGINS_JSON = JSON.stringify({
  ok: true,
  action: "list",
  builtin: [],
  plugins: [],
  broken: [],
  disabled: false,
  install_dir: "/home/u/.ink/plugins",
  search_dirs: ["/home/u/.ink/plugins"],
});

const CLOUD = resolveInkCloudConfig({ INK_CLOUD_API_URL: "https://ink.build" })!;
const SESSION = "Bearer local-session";
const WORKOS_TOKEN = "workos_tok_producer_789";

function platformCapabilitiesReply(options: { readonly staff: boolean }) {
  const inkCommands = [
    "check",
    "eval",
    "bounds",
    "mass",
    "mesh",
    "interfere",
    "require",
    "render",
    "print-check",
    "effort",
    ...(options.staff ? ["flow"] : []),
    "solve",
    "topology",
    "parts",
    "share",
    "verify",
    "bom",
    "buy",
    "drawing",
    "step",
  ];
  return {
    ink: {
      available: true,
      configured: true,
      identity: "ink-runtime 0.3.0 share 25 +step",
      commands: inkCommands,
      readCommands: ["check", "eval", "bounds", "mass", "require", "verify", "bom", "parts"],
      writeCommands: ["mesh", "render", "drawing", "step", "share"],
      comingSoon: options.staff ? [] : ["flow"],
      limits: {
        cpus: 6,
        wallS: 600,
      },
    },
    electronics: {
      available: true,
      configured: true,
      commands: ["pcb"],
    },
    buy: {
      readOnly: true,
      configuredVendors: ["oshcut"],
      keylessVendors: ["sendcutsend"],
      liveQuotableVendors: ["oshcut"],
    },
    plan: "pro",
    credits: {
      balance: 4_600_000,
      weeklyLimit: 5_000_000,
      used: 400_000,
      usedPercent: "8.0%",
      resetsAt: "2026-12-18T00:00:00.000Z",
    },
  };
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function manifestResult(digest: string, commands: readonly string[], operations: unknown[] = []) {
  return cliRun(
    JSON.stringify({
      ok: true,
      schema_version: 1,
      manifest_digest: digest,
      binary_version: "0.3.0",
      mcp_profiles: ["default", "full", "minimal"],
      commands,
      operations,
    }),
  );
}

function legacyProbe(respond: RunCli) {
  return vi.fn<RunCli>(async (cli, args, options) =>
    args[0] === "capabilities"
      ? {
          code: 1,
          stdout: JSON.stringify({
            ok: false,
            error: { message: "unknown command 'capabilities'" },
          }),
          stderr: "",
          timedOut: false,
        }
      : respond(cli, args, options),
  );
}

function makeStubProbeRunner(helpStdout: string, pluginsStdout?: string): RunCli {
  return legacyProbe(async (_cli, args) => {
    if (args[0] === "--help") return cliRun(helpStdout);
    if (args[0] === "plugins" && args[1] === "list" && args[2] === "--json") {
      return pluginsStdout !== undefined
        ? cliRun(pluginsStdout)
        : cliRun("", 1, "unknown command 'plugins'");
    }
    return {
      code: 1,
      stdout: "",
      stderr: `unexpected probe args: ${args.join(" ")}`,
      timedOut: false,
    };
  });
}

function makeFakeBinary(name = "ink", content = "#!/bin/sh\nexit 0\n"): string {
  const dir = makeTempDir("bin-");
  const binPath = NodePath.join(dir, name);
  NodeFS.writeFileSync(binPath, content, { mode: 0o755 });
  return binPath;
}

function makeToolbelt(
  inkBin: string | null,
  pluginManifests: readonly string[] = [],
): InkToolbeltEnv {
  return {
    path: inkBin ? NodePath.dirname(inkBin) : "/usr/bin",
    inkBin,
    inkPath: null,
    inkPlugins: pluginManifests.length > 0 ? pluginManifests.join(":") : null,
    skillPath: null,
    builderAltitude: "adaptive",
    pluginManifests,
  };
}

function makeProject(): string {
  const root = makeTempDir("proj-");
  NodeFS.writeFileSync(NodePath.join(root, "model.ink"), "(body box (cube 10 10 10))\n");
  NodeFS.mkdirSync(NodePath.join(root, "my parts"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(root, "my parts", "arm v2.ink"), "(body arm (cube 5 5 20))\n");
  NodeFS.writeFileSync(NodePath.join(root, "board.tsx"), "export default () => <board />\n");
  return root;
}

describe("local binary capability probing", () => {
  it("caches the manifest and digest until the selected executable changes", async () => {
    const bin = makeFakeBinary();
    const toolbelt = makeToolbelt(bin);
    const runCli = vi
      .fn<RunCli>()
      .mockResolvedValueOnce(
        manifestResult(
          "first",
          ["check", "inspect"],
          [
            { available: true, mcp_tool: "ink_help" },
            { available: false, mcp_tool: "ink_inspect" },
            { mcp_tool: "ink_parts_info" },
          ],
        ),
      )
      .mockResolvedValueOnce(manifestResult("second", ["check", "solve"]));
    const probe = () => probeLocalInkCapabilities({ toolbelt, runCli });
    const first = await probe();
    expect(first).toMatchObject({
      manifestDigest: "first",
      mcpTools: ["ink_help"],
      binaryVersion: "0.3.0",
      commands: ["check", "inspect"],
    });
    expect(await probe()).toBe(first);
    NodeFS.appendFileSync(bin, "# upgraded");
    expect(await probe()).toMatchObject({
      manifestDigest: "second",
      mcpTools: [],
      commands: ["check", "solve"],
    });
    expect(runCli.mock.calls.map(([, args]) => args)).toEqual([
      ["capabilities", "--json"],
      ["capabilities", "--json"],
    ]);
  });

  it("keeps unhealthy external commands out of a flat manifest and preserves plugin ownership", async () => {
    const runCli = vi
      .fn<RunCli>()
      .mockResolvedValueOnce(
        manifestResult("digest", ["check", "plugins", "pcb", "faulty", "pcb_extra"]),
      )
      .mockResolvedValueOnce(
        cliRun(
          JSON.stringify({
            ok: true,
            disabled: false,
            builtin: [],
            plugins: [
              { name: "electronics", commands: ["pcb", "pcb_extra"], health: "ok" },
              { name: "other", commands: ["faulty"], health: "not executable" },
            ],
          }),
        ),
      );
    const caps = await probeLocalInkCapabilities({
      toolbelt: makeToolbelt(makeFakeBinary()),
      runCli,
    });
    expect(caps).toMatchObject({
      commands: ["check", "plugins", "pcb"],
      coreCommands: ["check", "plugins"],
      pluginOwners: { pcb: "electronics" },
    });
  });

  it("only falls back to help for a missing command, never a broken or future manifest", async () => {
    const toolbelt = makeToolbelt(makeFakeBinary());
    const runner = vi
      .fn<RunCli>()
      .mockResolvedValueOnce(cliRun("broken"))
      .mockResolvedValueOnce(
        cliRun(JSON.stringify({ ok: true, schema_version: 2, commands: ["check"] })),
      )
      .mockResolvedValueOnce({ ...cliRun(""), code: 1, stderr: "failed to load plugin" });
    for (let i = 0; i < 3; i++) {
      expect((await probeLocalInkCapabilities({ toolbelt, runCli: runner }))?.probed).toBe(false);
    }
    expect(runner.mock.calls.map(([, args]) => args)).toEqual(
      Array.from({ length: 3 }, () => ["capabilities", "--json"]),
    );
    const legacy = makeStubProbeRunner(KERNEL_HELP_OUTPUT, KERNEL_PLUGINS_JSON);
    expect((await probeLocalInkCapabilities({ toolbelt, runCli: legacy }))?.commands).toContain(
      "check",
    );
    expect(vi.mocked(legacy).mock.calls.map(([, args]) => args)).toEqual([
      ["capabilities", "--json"],
      ["--help"],
      ["plugins", "list", "--json"],
    ]);
  });

  it("parses public kernel, sim, and unified private --help + plugins JSON outputs cleanly", () => {
    const kernel = parseInkHelpCapabilities(KERNEL_HELP_OUTPUT);
    expect(kernel.coreCommands).toContain("check");
    expect(kernel.coreCommands).toContain("print-check");
    expect(kernel.coreCommands).not.toContain("--param");
    expect(kernel.packageCommands).toEqual([]);
    expect(kernel.builtinTools).toEqual([]);
    expect(kernel.pluginCommands).toEqual([]);

    const sim = parseInkHelpCapabilities(SIM_HELP_OUTPUT);
    expect(sim.packageCommands).toEqual(["effort", "flow", "solve", "topology"]);
    expect(sim.builtinTools).toEqual([]);

    const unified = parseInkHelpCapabilities(UNIFIED_HELP_WITH_ELECTRONICS);
    expect(unified.packageCommands).toEqual([
      "effort",
      "flow",
      "solve",
      "topology",
      "parts",
      "share",
    ]);
    expect(unified.builtinTools).toEqual([
      "engine",
      "verify",
      "bom",
      "bench",
      "buy",
      "drawing",
      "step",
    ]);
    expect(unified.pluginCommands).toEqual(["pcb"]);

    const plugins = parseInkPluginsJsonCapabilities(UNIFIED_PLUGINS_JSON);
    expect(plugins).toEqual({
      builtinTools: ["engine", "verify", "bom", "bench", "buy", "drawing", "draw", "step"],
      pluginCommands: ["pcb"],
      pluginOwners: { pcb: "electronics" },
      declaredCommands: new Set(["pcb"]),
      disabled: false,
    });
  });

  it("ignores disabled or broken electronics plugins even when a manifest file exists", async () => {
    const projectRoot = makeProject();
    const bin = makeFakeBinary("ink");
    const pluginDir = makeTempDir("plugins-");
    const manifest = NodePath.join(pluginDir, "ink-electronics.ink-plugin.json");
    NodeFS.writeFileSync(
      manifest,
      JSON.stringify({ name: "electronics", commands: [{ name: "pcb" }] }),
    );
    const disabledPluginsJson = JSON.stringify({
      ok: true,
      action: "list",
      builtin: [{ name: "verify", commands: ["verify"], aliases: [] }],
      plugins: [{ name: "electronics", commands: ["pcb"], health: "ok" }],
      broken: [],
      disabled: true,
    });
    const probe = makeStubProbeRunner(UNIFIED_HELP_WITH_ELECTRONICS, disabledPluginsJson);

    const caps = await probeLocalInkCapabilities({
      toolbelt: makeToolbelt(bin, [manifest]),
      projectRoot,
      runCli: probe,
      env: { INK_NO_PLUGINS: "1" },
    });
    expect(caps?.pluginCommands).toEqual([]);
    expect(caps?.commands).not.toContain("pcb");
  });

  it("reports local and authenticated cloud capabilities separately", async () => {
    const projectRoot = makeProject();
    const bin = makeFakeBinary("ink");
    const probe = vi
      .fn<RunCli>()
      .mockResolvedValueOnce(manifestResult("local", ["flow", "verify", "plugins"]))
      .mockResolvedValueOnce(cliRun(UNIFIED_PLUGINS_JSON));
    const fetchImpl = vi.fn<typeof globalThis.fetch>(async () =>
      jsonResponse(platformCapabilitiesReply({ staff: true })),
    );
    const handle = { projectRoot, getToolbelt: () => makeToolbelt(bin) };
    const appLayer = makeInkHttpLayer({
      cloud: {
        probeRunCli: probe,
        fetch: fetchImpl,
        resolveCloud: () => CLOUD,
      },
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          inkTestProcessRunnerLayer,
          Layer.succeed(
            EnvironmentAuth.EnvironmentAuth,
            EnvironmentAuth.EnvironmentAuth.of({
              getSessionState: (req: { readonly headers: Record<string, string | undefined> }) =>
                Effect.succeed(
                  (req.headers.authorization === SESSION
                    ? ownerSession
                    : { authenticated: false }) as never,
                ),
            } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
          ),
          Layer.succeed(
            ServerConfig.ServerConfig,
            ServerConfig.ServerConfig.of({
              cwd: projectRoot,
              baseDir: makeTempDir("state-"),
            } as unknown as ServerConfig.ServerConfig["Service"]),
          ),
          Layer.succeed(
            InkEngineService,
            InkEngineService.of({ ...handle, forProject: () => handle } as never),
          ),
        ),
      ),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(appLayer);
    disposers.push(dispose);

    const signedOut = await handler(new Request("http://localhost/api/ink/cloud/status"));
    expect(signedOut.status).toBe(401);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();

    // Status exposes compiled local capability (`flow` IS compiled into the unified binary)
    const statusRes = await handler(
      new Request("http://localhost/api/ink/cloud/status", {
        headers: { authorization: SESSION, "x-ink-cloud-token": WORKOS_TOKEN },
      }),
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      readonly local: { readonly commands: readonly string[] };
    };
    expect(statusBody.local).toMatchObject({ manifestDigest: "local", binaryVersion: "0.3.0" });
    expect(statusBody.local.commands).toContain("flow");
    expect(fetchImpl).toHaveBeenCalledOnce();
    for (const prefix of ["/api/ink", "/api/ink/p/proj-a"]) {
      for (const path of ["/run", "/electronics/run"]) {
        const response = await handler(
          new Request("http://localhost" + prefix + path, {
            method: "POST",
            headers: { authorization: SESSION },
          }),
        );
        expect(response.status).toBe(404);
      }
    }
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("uses the default cloud for a personal client but never on a managed or opted-out host", async () => {
    const projectRoot = makeProject();
    const bin = makeFakeBinary("ink", "#!/bin/sh\n");
    const probe = vi.fn<RunCli>(async () =>
      cliRun(
        JSON.stringify({
          ok: true,
          schema_version: 1,
          manifest_digest: "local",
          binary_version: "0.3.0",
          commands: ["check"],
          operations: [],
        }),
      ),
    );
    const seenUrls: string[] = [];
    const fetchImpl = vi.fn<typeof globalThis.fetch>(async (url) => {
      seenUrls.push(String(url));
      return jsonResponse(platformCapabilitiesReply({ staff: false }));
    });
    const handle = { projectRoot, getToolbelt: () => makeToolbelt(bin) };
    const makeHandler = (env: Record<string, string | undefined>) => {
      const appLayer = makeInkHttpLayer({
        cloud: { probeRunCli: probe, fetch: fetchImpl, env },
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            inkTestProcessRunnerLayer,
            Layer.succeed(
              EnvironmentAuth.EnvironmentAuth,
              EnvironmentAuth.EnvironmentAuth.of({
                getSessionState: (req: { readonly headers: Record<string, string | undefined> }) =>
                  Effect.succeed(
                    (req.headers.authorization === SESSION
                      ? ownerSession
                      : { authenticated: false }) as never,
                  ),
              } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
            ),
            Layer.succeed(
              ServerConfig.ServerConfig,
              ServerConfig.ServerConfig.of({
                cwd: projectRoot,
                baseDir: makeTempDir("state-"),
              } as unknown as ServerConfig.ServerConfig["Service"]),
            ),
            Layer.succeed(
              InkEngineService,
              InkEngineService.of({ ...handle, forProject: () => handle } as never),
            ),
          ),
        ),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(appLayer);
      disposers.push(dispose);
      return handler;
    };

    const bareHost = makeHandler({});
    const withToken = await bareHost(
      new Request("http://localhost/api/ink/cloud/status", {
        headers: { authorization: SESSION, "x-ink-cloud-token": WORKOS_TOKEN },
      }),
    );
    expect(withToken.status).toBe(200);
    expect(await withToken.json()).toMatchObject({
      configured: true,
      authenticated: true,
      authSource: "token",
      status: "ready",
      endpoint: "https://inkbuild.com/api/v1",
    });
    expect(seenUrls).toEqual(["https://inkbuild.com/api/v1/capabilities"]);

    const optedOutHost = makeHandler({ INK_CLOUD_API_URL: "off" });
    const optedOut = await optedOutHost(
      new Request("http://localhost/api/ink/cloud/status", {
        headers: { authorization: SESSION, "x-ink-cloud-token": WORKOS_TOKEN },
      }),
    );
    expect(optedOut.status).toBe(200);
    expect(await optedOut.json()).toMatchObject({
      configured: false,
      status: "not-configured",
    });

    for (const env of [
      { INK_PROJECT_SYNC_API_URL: "" },
      { INK_PROJECT_SYNC_GRANT_FILE: "/run/project/grant.json" },
      {
        INK_PROJECT_SYNC_API_URL: "http://127.0.0.1:9030",
        INK_PROJECT_SYNC_GRANT_FILE: "/run/project/grant.json",
        INK_CLOUD_API_URL: "https://cloud.example",
      },
    ]) {
      const managed = makeHandler({ ...env, INK_CLOUD_API_KEY: "host-key" });
      for (const token of ["", WORKOS_TOKEN]) {
        const response = await managed(
          new Request("http://localhost/api/ink/cloud/status", {
            headers: { authorization: SESSION, "x-ink-cloud-token": token },
          }),
        );
        expect(await response.json()).toMatchObject({
          configured: false,
          authenticated: false,
          authSource: "none",
          status: "not-configured",
        });
      }
    }
    expect(seenUrls).toHaveLength(1);
  });
  it("caches probes by binary + plugin stamps, invalidates on replacement, never caches failures, and strips INK_CLOUD_API_KEY", async () => {
    const projectRoot = makeProject();
    const bin = makeFakeBinary("ink", "#!/bin/sh\n# v1\n");
    const pluginDir = NodePath.join(NodePath.dirname(bin), "plugins");
    NodeFS.mkdirSync(pluginDir, { recursive: true });
    let helpText = KERNEL_HELP_OUTPUT;
    let failProbe = true;
    const seenEnvs: Array<NodeJS.ProcessEnv | undefined> = [];

    const runner = legacyProbe(async (_cli, args, opts) => {
      seenEnvs.push(opts.env);
      if (failProbe) {
        return { code: null, stdout: "", stderr: "timed out", timedOut: true };
      }
      if (args[0] === "--help") return cliRun(helpText);
      return cliRun(KERNEL_PLUGINS_JSON);
    });

    const toolbelt = makeToolbelt(bin);
    const env = { HOME: makeTempDir("home-"), INK_CLOUD_API_KEY: "secret_cloud_key_999" };

    // 1. Transient failure is NOT cached and never sees INK_CLOUD_API_KEY.
    const failed = await probeLocalInkCapabilities({ toolbelt, projectRoot, env, runCli: runner });
    expect(failed?.probed).toBe(false);
    expect(JSON.stringify(seenEnvs[0])).not.toContain("secret_cloud_key_999");

    // 2. Subsequent healthy probe succeeds and caches (concurrent calls dedupe).
    failProbe = false;
    runner.mockClear();
    const [first, second] = await Promise.all([
      probeLocalInkCapabilities({ toolbelt, projectRoot, env, runCli: runner }),
      probeLocalInkCapabilities({ toolbelt, projectRoot, env, runCli: runner }),
    ]);
    expect(first?.commands).toContain("check");
    expect(second).toBe(first);
    expect(runner).toHaveBeenCalledTimes(3); // One manifest miss, help and plugin list for both callers.

    // Third sequential call hits cache with zero subprocess invocations.
    const third = await probeLocalInkCapabilities({ toolbelt, projectRoot, env, runCli: runner });
    expect(third).toBe(first);
    expect(runner).toHaveBeenCalledTimes(3);

    // 3. Replacing binary on disk invalidates cache (kernel -> unified).
    helpText = UNIFIED_HELP_NO_PLUGINS;
    NodeFS.writeFileSync(bin, "#!/bin/sh\n# v2 unified binary with new size\n", { mode: 0o755 });
    const upgraded = await probeLocalInkCapabilities({
      toolbelt,
      projectRoot,
      env,
      runCli: runner,
    });
    expect(upgraded?.commands).toContain("verify");
    expect(runner).toHaveBeenCalledTimes(6);

    // 4. Adding a plugin manifest under <binDir>/plugins invalidates cache.
    const execPath = NodePath.join(pluginDir, "ink-elec");
    NodeFS.writeFileSync(execPath, "#!/bin/sh\n", { mode: 0o755 });
    NodeFS.writeFileSync(
      NodePath.join(pluginDir, "ink-electronics.ink-plugin.json"),
      JSON.stringify({
        name: "electronics",
        executable: "./ink-elec",
        commands: [{ name: "pcb" }],
      }),
    );
    await probeLocalInkCapabilities({ toolbelt, projectRoot, env, runCli: runner });
    expect(runner).toHaveBeenCalledTimes(9);
  });

  it("never caches transient `plugins list --json` timeouts or trusts unverified help plugins", async () => {
    const projectRoot = makeProject();
    const bin = makeFakeBinary("ink");
    let timeoutPluginsOnce = true;
    const runner = legacyProbe(async (_cli, args) => {
      if (args[0] === "--help") return cliRun(UNIFIED_HELP_WITH_ELECTRONICS);
      if (timeoutPluginsOnce) {
        timeoutPluginsOnce = false;
        return { code: null, stdout: "", stderr: "timed out", timedOut: true };
      }
      return cliRun(
        JSON.stringify({
          ok: true,
          action: "list",
          builtin: [{ name: "drawing", commands: ["drawing"], aliases: ["draw"] }],
          plugins: [{ name: "electronics", commands: ["pcb"], health: "not executable" }],
          broken: [],
          disabled: false,
        }),
      );
    });

    const first = await probeLocalInkCapabilities({
      toolbelt: makeToolbelt(bin),
      projectRoot,
      runCli: runner,
    });
    expect(first?.probed).toBe(false);
    expect(first?.commands).not.toContain("pcb");

    const second = await probeLocalInkCapabilities({
      toolbelt: makeToolbelt(bin),
      projectRoot,
      runCli: runner,
    });
    expect(second?.probed).toBe(true);
    expect(second?.commands).toContain("draw");
    expect(second?.commands).not.toContain("pcb");
  });

  it("invalidates cache on Bun node_modules creation and chmod -x through symlinked manifests", async () => {
    const projectRoot = makeProject();
    const bin = makeFakeBinary("ink");
    const homeDir = makeTempDir("home-health-");
    const realPluginRoot = makeTempDir("real-elec-");
    const realExecDir = NodePath.join(realPluginRoot, "bin");
    NodeFS.mkdirSync(realExecDir, { recursive: true });
    const realExec = NodePath.join(realExecDir, "ink-elec");
    NodeFS.writeFileSync(realExec, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    NodeFS.writeFileSync(NodePath.join(realPluginRoot, "package.json"), '{"name":"elec"}\n');
    const realManifest = NodePath.join(realPluginRoot, "ink-electronics.ink-plugin.json");
    NodeFS.writeFileSync(
      realManifest,
      JSON.stringify({
        name: "electronics",
        executable: "./bin/ink-elec",
        commands: [{ name: "pcb" }],
      }),
    );

    const installedDir = NodePath.join(homeDir, ".ink", "plugins");
    NodeFS.mkdirSync(installedDir, { recursive: true });
    const linkedManifest = NodePath.join(installedDir, "ink-electronics.ink-plugin.json");
    NodeFS.symlinkSync(realManifest, linkedManifest);

    let pcbHealth = "packages missing";
    const runner = legacyProbe(async (_cli, args) => {
      if (args[0] === "--help") return cliRun(UNIFIED_HELP_WITH_ELECTRONICS);
      return cliRun(
        JSON.stringify({
          ok: true,
          action: "list",
          builtin: [{ name: "verify", commands: ["verify"], aliases: [] }],
          plugins: [{ name: "electronics", commands: ["pcb"], health: pcbHealth }],
          broken: [],
          disabled: false,
        }),
      );
    });
    const env = { HOME: homeDir };
    const toolbelt = makeToolbelt(bin, [linkedManifest]);

    const beforeDeps = await probeLocalInkCapabilities({
      toolbelt,
      projectRoot,
      env,
      runCli: runner,
    });
    expect(beforeDeps?.commands).not.toContain("pcb");
    expect(runner).toHaveBeenCalledTimes(3);

    // Creating `node_modules` changes the package-health stamp and invalidates cache.
    pcbHealth = "ok";
    NodeFS.mkdirSync(NodePath.join(realPluginRoot, "node_modules"));
    const afterDeps = await probeLocalInkCapabilities({
      toolbelt,
      projectRoot,
      env,
      runCli: runner,
    });
    expect(afterDeps?.commands).toContain("pcb");
    expect(runner).toHaveBeenCalledTimes(6);

    // Removing execute permission on the executable behind the symlinked manifest invalidates cache.
    pcbHealth = "not executable";
    NodeFS.chmodSync(realExec, 0o644);
    const afterChmod = await probeLocalInkCapabilities({
      toolbelt,
      projectRoot,
      env,
      runCli: runner,
    });
    expect(afterChmod?.commands).not.toContain("pcb");
    expect(runner).toHaveBeenCalledTimes(9);
  });

  it("retries against the new binary when a symlink is retargeted mid-probe instead of returning a torn snapshot", async () => {
    const projectRoot = makeProject();
    const unifiedBin = makeFakeBinary("ink-unified", "#!/bin/sh\n# unified\n");
    const kernelBin = makeFakeBinary("ink-kernel", "#!/bin/sh\n# kernel binary\n");
    const linkDir = makeTempDir("ink-link-");
    const linkPath = NodePath.join(linkDir, "ink");
    NodeFS.symlinkSync(unifiedBin, linkPath);

    let retargeted = false;
    const probeRunner = legacyProbe(async (_cli, args) => {
      const target = NodeFS.realpathSync(linkPath);
      const isUnified = target === NodeFS.realpathSync(unifiedBin);
      if (args[0] === "--help") {
        if (!retargeted) {
          retargeted = true;
          NodeFS.unlinkSync(linkPath);
          NodeFS.symlinkSync(kernelBin, linkPath);
        }
        return cliRun(isUnified ? UNIFIED_HELP_NO_PLUGINS : KERNEL_HELP_OUTPUT);
      }
      return cliRun(KERNEL_PLUGINS_JSON);
    });
    const result = await probeLocalInkCapabilities({
      projectRoot,
      toolbelt: makeToolbelt(linkPath),
      runCli: probeRunner,
    });
    expect(result?.commands).toContain("check");
    expect(result?.commands).not.toContain("solve");
  });
  it("strips mixed-case Ink_Cloud_Api_Key from probe environments", async () => {
    const projectRoot = makeProject();
    const bin = makeFakeBinary("ink");
    const probeEnvs: Array<NodeJS.ProcessEnv | undefined> = [];
    const probeRunner = legacyProbe(async (_cli, args, opts) => {
      probeEnvs.push(opts.env);
      return cliRun(args[0] === "--help" ? KERNEL_HELP_OUTPUT : KERNEL_PLUGINS_JSON);
    });
    await probeLocalInkCapabilities({
      projectRoot,
      toolbelt: makeToolbelt(bin),
      runCli: probeRunner,
      platform: "win32",
      env: { HOME: makeTempDir("win-env-"), Ink_Cloud_Api_Key: "mixed_case_secret_value" },
    });
    expect(probeEnvs.length).toBeGreaterThan(0);
    expect(JSON.stringify(probeEnvs)).not.toContain("mixed_case_secret_value");
  });
  it("rejects malformed plugin listings and never caches them or accepts entries missing health", async () => {
    expect(parseInkPluginsJsonCapabilities('{"ok":true}')).toBeNull();
    expect(parseInkPluginsJsonCapabilities('{"ok":true,"plugins":{}}')).toBeNull();
    expect(
      parseInkPluginsJsonCapabilities(
        JSON.stringify({
          ok: true,
          builtin: [],
          plugins: [{ name: "electronics", commands: ["pcb"] }],
          disabled: false,
        }),
      ),
    ).toBeNull();

    const projectRoot = makeProject();
    const bin = makeFakeBinary("ink");
    const replies = ['{"ok":true}', '{"ok":true,"plugins":{}}', UNIFIED_PLUGINS_JSON];
    let idx = 0;
    const runner = legacyProbe(async (_cli, args) => {
      if (args[0] === "--help") return cliRun(UNIFIED_HELP_WITH_ELECTRONICS);
      const reply = replies[Math.min(idx, replies.length - 1)]!;
      idx += 1;
      return cliRun(reply);
    });

    const first = await probeLocalInkCapabilities({
      toolbelt: makeToolbelt(bin),
      projectRoot,
      runCli: runner,
    });
    expect(first?.commands).not.toContain("pcb");

    const second = await probeLocalInkCapabilities({
      toolbelt: makeToolbelt(bin),
      projectRoot,
      runCli: runner,
    });
    expect(second?.commands).not.toContain("pcb");

    const third = await probeLocalInkCapabilities({
      toolbelt: makeToolbelt(bin),
      projectRoot,
      runCli: runner,
    });
    expect(third?.commands).toContain("pcb");
    expect(runner).toHaveBeenCalledTimes(9);

    // Once valid, the fourth probe hits the cache.
    const fourth = await probeLocalInkCapabilities({
      toolbelt: makeToolbelt(bin),
      projectRoot,
      runCli: runner,
    });
    expect(fourth?.commands).toContain("pcb");
    expect(runner).toHaveBeenCalledTimes(9);
  });

  it("invalidates cache for backslash executables, parent-relative executables, and >10-level nested plugins", async () => {
    const projectRoot = makeProject();
    const bin = makeFakeBinary("ink");
    const homeDir = makeTempDir("home-paths-");
    const rootDir = makeTempDir("plugin-paths-");

    // 1. Backslash separator `bin\runner` on Linux: chmod -x must invalidate.
    const bsDir = NodePath.join(rootDir, "bs");
    const bsExec = NodePath.join(bsDir, "bin", "runner");
    NodeFS.mkdirSync(NodePath.dirname(bsExec), { recursive: true });
    NodeFS.writeFileSync(bsExec, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const bsManifest = NodePath.join(bsDir, "ink-bs.ink-plugin.json");
    NodeFS.writeFileSync(
      bsManifest,
      JSON.stringify({
        name: "electronics",
        executable: "bin\\runner",
        commands: [{ name: "pcb" }],
      }),
    );

    // 2. Parent-relative `../bin/runner`: creating node_modules in parent must invalidate.
    const relParent = NodePath.join(rootDir, "rel");
    const relManifestDir = NodePath.join(relParent, "plugins");
    const relExec = NodePath.join(relParent, "bin", "runner");
    NodeFS.mkdirSync(relManifestDir, { recursive: true });
    NodeFS.mkdirSync(NodePath.dirname(relExec), { recursive: true });
    NodeFS.writeFileSync(relExec, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    NodeFS.writeFileSync(NodePath.join(relParent, "package.json"), '{"name":"rel"}\n');
    const relManifest = NodePath.join(relManifestDir, "ink-rel.ink-plugin.json");
    NodeFS.writeFileSync(
      relManifest,
      JSON.stringify({
        name: "rel-tools",
        executable: "../bin/runner",
        commands: [{ name: "relcmd" }],
      }),
    );

    // 3. Deeply nested (>10 levels) executable: creating node_modules at plugin root must invalidate.
    const deepRoot = NodePath.join(rootDir, "deep");
    const deepSub = NodePath.join(
      deepRoot,
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "g",
      "h",
      "i",
      "j",
      "k",
      "l",
    );
    NodeFS.mkdirSync(deepSub, { recursive: true });
    const deepExec = NodePath.join(deepSub, "runner");
    NodeFS.writeFileSync(deepExec, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    NodeFS.writeFileSync(NodePath.join(deepRoot, "package.json"), '{"name":"deep"}\n');
    const deepManifest = NodePath.join(deepRoot, "ink-deep.ink-plugin.json");
    NodeFS.writeFileSync(
      deepManifest,
      JSON.stringify({
        name: "deep-tools",
        executable: "a/b/c/d/e/f/g/h/i/j/k/l/runner",
        commands: [{ name: "deepcmd" }],
      }),
    );

    const runner = makeStubProbeRunner(UNIFIED_HELP_WITH_ELECTRONICS, UNIFIED_PLUGINS_JSON);
    const toolbelt = makeToolbelt(bin, [bsManifest, relManifest, deepManifest]);
    const env = { HOME: homeDir };

    await probeLocalInkCapabilities({ toolbelt, projectRoot, env, runCli: runner });
    expect(runner).toHaveBeenCalledTimes(3);

    NodeFS.chmodSync(bsExec, 0o644);
    await probeLocalInkCapabilities({ toolbelt, projectRoot, env, runCli: runner });
    expect(runner).toHaveBeenCalledTimes(6);

    NodeFS.mkdirSync(NodePath.join(relParent, "node_modules"));
    await probeLocalInkCapabilities({ toolbelt, projectRoot, env, runCli: runner });
    expect(runner).toHaveBeenCalledTimes(9);

    NodeFS.mkdirSync(NodePath.join(deepRoot, "node_modules"));
    await probeLocalInkCapabilities({ toolbelt, projectRoot, env, runCli: runner });
    expect(runner).toHaveBeenCalledTimes(12);
  });

  it("rejects non-string entries in plugin/builtin command or alias arrays without caching", async () => {
    expect(
      parseInkPluginsJsonCapabilities(
        JSON.stringify({
          ok: true,
          builtin: [],
          plugins: [{ name: "electronics", commands: [{ name: "pcb" }], health: "ok" }],
          disabled: false,
        }),
      ),
    ).toBeNull();
    expect(
      parseInkPluginsJsonCapabilities(
        JSON.stringify({
          ok: true,
          builtin: [{ name: "drawing", commands: ["drawing"], aliases: [42] }],
          plugins: [],
          disabled: false,
        }),
      ),
    ).toBeNull();

    const projectRoot = makeProject();
    const bin = makeFakeBinary("ink");
    let badOnce = true;
    const runner = legacyProbe(async (_cli, args) => {
      if (args[0] === "--help") return cliRun(UNIFIED_HELP_WITH_ELECTRONICS);
      if (badOnce) {
        badOnce = false;
        return cliRun(
          JSON.stringify({
            ok: true,
            builtin: [],
            plugins: [{ name: "electronics", commands: [{ name: "pcb" }], health: "ok" }],
            disabled: false,
          }),
        );
      }
      return cliRun(UNIFIED_PLUGINS_JSON);
    });

    const first = await probeLocalInkCapabilities({
      toolbelt: makeToolbelt(bin),
      projectRoot,
      runCli: runner,
    });
    expect(first?.commands).not.toContain("pcb");

    const second = await probeLocalInkCapabilities({
      toolbelt: makeToolbelt(bin),
      projectRoot,
      runCli: runner,
    });
    expect(second?.commands).toContain("pcb");
    expect(runner).toHaveBeenCalledTimes(6);
  });

  it("invalidates cache when a parent-relative executable crosses a symlink (`current/../bin/runner`)", async () => {
    const projectRoot = makeProject();
    const bin = makeFakeBinary("ink");
    const homeDir = makeTempDir("home-symrel-");
    const pluginRoot = makeTempDir("symrel-root-");
    const targetParent = makeTempDir("symrel-target-");
    const targetVersion = NodePath.join(targetParent, "version");
    const targetBinDir = NodePath.join(targetParent, "bin");
    NodeFS.mkdirSync(targetVersion, { recursive: true });
    NodeFS.mkdirSync(targetBinDir, { recursive: true });
    const runnerExec = NodePath.join(targetBinDir, "runner");
    NodeFS.writeFileSync(runnerExec, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    NodeFS.writeFileSync(NodePath.join(targetParent, "package.json"), '{"name":"symrel"}\n');
    NodeFS.symlinkSync(targetVersion, NodePath.join(pluginRoot, "current"));

    const manifest = NodePath.join(pluginRoot, "ink-electronics.ink-plugin.json");
    NodeFS.writeFileSync(
      manifest,
      JSON.stringify({
        name: "electronics",
        executable: "current/../bin/runner",
        commands: [{ name: "pcb" }],
      }),
    );

    let health = "packages missing";
    const runner = legacyProbe(async (_cli, args) => {
      if (args[0] === "--help") return cliRun(UNIFIED_HELP_WITH_ELECTRONICS);
      return cliRun(
        JSON.stringify({
          ok: true,
          builtin: [{ name: "verify", commands: ["verify"], aliases: [] }],
          plugins: [{ name: "electronics", commands: ["pcb"], health }],
          disabled: false,
        }),
      );
    });
    const toolbelt = makeToolbelt(bin, [manifest]);
    const env = { HOME: homeDir };

    const before = await probeLocalInkCapabilities({ toolbelt, projectRoot, env, runCli: runner });
    expect(before?.commands).not.toContain("pcb");
    expect(runner).toHaveBeenCalledTimes(3);

    // Adding `node_modules` beside `targetParent/package.json` (reached via `current/..`) must invalidate cache.
    health = "ok";
    NodeFS.mkdirSync(NodePath.join(targetParent, "node_modules"));
    const after = await probeLocalInkCapabilities({ toolbelt, projectRoot, env, runCli: runner });
    expect(after?.commands).toContain("pcb");
    expect(runner).toHaveBeenCalledTimes(6);
  });

  it("smoke-probes the real local `ink` binary when installed on this host", async () => {
    const installedInk = "/home/example/.local/bin/ink";
    if (!NodeFS.existsSync(installedInk)) return;
    const caps = await probeLocalInkCapabilities({
      toolbelt: makeToolbelt(installedInk),
      projectRoot: makeProject(),
    });
    expect(caps?.probed).toBe(true);
    expect(caps?.commands).toContain("check");
    expect(caps?.commands).toContain("print-check");
    expect(caps?.commands).toContain("require");
    expect(caps?.commands).toContain("mass");
  });
});

describe("ink-engine stdout ready-line contract", () => {
  it("parses verbatim ink-engine ready JSON for unified and separate binaries, ignoring log noise", () => {
    const verbatimUnifiedLine = JSON.stringify({
      ready: true,
      instanceId: "e8a1b2c3-4d5e-6f70-8a9b-0c1d2e3f4a5b",
      version: "0.3.0",
      pid: 41234,
      startupMs: 84,
      apiUrl: "http://127.0.0.1:45821",
      apiToken: "tok_api_a1b2c3d4",
      mcpUrl: "http://127.0.0.1:45822/mcp",
      mcpToken: "tok_mcp_e5f6a7b8",
      inkCli: "/home/example/.local/bin/ink",
      project: "/home/example/Projects/My Robot Arm",
    });

    expect(
      parseEngineReadyLine(verbatimUnifiedLine, {
        binary: "/home/example/.local/bin/ink",
        project: "/fallback",
        runtimeMode: "unified",
        elapsedMs: 120,
      }),
    ).toEqual({
      apiUrl: "http://127.0.0.1:45821",
      apiToken: "tok_api_a1b2c3d4",
      mcpUrl: "http://127.0.0.1:45822/mcp",
      mcpToken: "tok_mcp_e5f6a7b8",
      inkCli: "/home/example/.local/bin/ink",
      project: "/home/example/Projects/My Robot Arm",
      version: "0.3.0",
      startupMs: 84,
      instanceId: "e8a1b2c3-4d5e-6f70-8a9b-0c1d2e3f4a5b",
    });

    // When `inkCli` is null in the ready line, unified mode falls back to the launched binary,
    // while separate mode preserves `null`. Also covers Windows paths with backslashes and spaces.
    const windowsNullCliLine = JSON.stringify({
      ready: true,
      instanceId: "win-inst-01",
      version: "0.3.0",
      pid: 9812,
      startupMs: 142,
      apiUrl: "http://127.0.0.1:50112",
      apiToken: "win_api_tok",
      mcpUrl: "http://127.0.0.1:50113/mcp",
      mcpToken: "win_mcp_tok",
      inkCli: null,
      project: "C:\\Users\\Alice\\My Projects\\Drone Frame",
    });

    const unifiedFallback = parseEngineReadyLine(windowsNullCliLine, {
      binary: "C:\\Program Files\\Ink Build\\resources\\ink\\bin\\ink.exe",
      project: "C:\\fallback",
      runtimeMode: "unified",
      elapsedMs: 210,
    });
    expect(unifiedFallback?.inkCli).toBe(
      "C:\\Program Files\\Ink Build\\resources\\ink\\bin\\ink.exe",
    );
    expect(unifiedFallback?.project).toBe("C:\\Users\\Alice\\My Projects\\Drone Frame");

    const separateNull = parseEngineReadyLine(windowsNullCliLine, {
      binary: "C:\\Program Files\\Ink Build\\resources\\ink\\bin\\ink-engine.exe",
      project: "C:\\fallback",
      runtimeMode: "separate",
      elapsedMs: 210,
    });
    expect(separateNull?.inkCli).toBeNull();

    // Non-JSON log lines, `ready: false`, and missing required tokens are ignored.
    const ctx = {
      binary: "/opt/ink/ink",
      project: "/p",
      runtimeMode: "unified" as const,
      elapsedMs: 10,
    };
    expect(parseEngineReadyLine("[ink-engine] ready api=http://127.0.0.1:45821", ctx)).toBeNull();
    expect(parseEngineReadyLine("{not-json", ctx)).toBeNull();
    expect(
      parseEngineReadyLine(JSON.stringify({ ready: false, apiUrl: "http://127.0.0.1:1" }), ctx),
    ).toBeNull();
    expect(
      parseEngineReadyLine(
        JSON.stringify({
          ready: true,
          apiUrl: "http://127.0.0.1:1",
          apiToken: "",
          mcpUrl: "http://127.0.0.1:2/mcp",
          mcpToken: "m",
        }),
        ctx,
      ),
    ).toBeNull();
  });
});

describe("Platform API nested reply contracts", () => {
  it("parses nested /api/v1/capabilities for regular (flow comingSoon) vs staff users", async () => {
    const regular = await fetchInkCloudStatus({
      config: CLOUD,
      auth: { token: WORKOS_TOKEN, source: "token" },
      fetch: vi.fn<typeof globalThis.fetch>(async () =>
        jsonResponse(platformCapabilitiesReply({ staff: false })),
      ),
    });
    expect(regular).toMatchObject({
      status: "ready",
      reachable: true,
      electronicsAvailable: true,
      balance: {
        remainingMicros: 4_600_000,
        weeklyLimitMicros: 5_000_000,
        remainingPercent: 92,
        plan: "pro",
      },
    });
    expect(regular.commands).toContain("verify");
    expect(regular.commands).toContain("pcb");
    expect(regular.commands).not.toContain("flow");
    expect(regular.commands).not.toContain("ray");
    expect(regular.commands).not.toContain("slice");
    expect(regular.commands).not.toContain("components");
    expect(regular.commands).not.toContain("distance");

    const staff = await fetchInkCloudStatus({
      config: CLOUD,
      auth: { token: WORKOS_TOKEN, source: "token" },
      fetch: vi.fn<typeof globalThis.fetch>(async () =>
        jsonResponse(platformCapabilitiesReply({ staff: true })),
      ),
    });
    expect(staff.status).toBe("ready");
    expect(staff.commands).toContain("flow");
  });
});
describe("Windows unified release archive contract", () => {
  const WINDOWS_SHIMS = [
    ["ink-engine", "engine"],
    ["ink-verify", "verify"],
    ["ink-bom", "bom"],
    ["ink-bench", "bench"],
    ["ink-buy", "buy"],
    ["ink-draw", "draw"],
    ["ink-step", "step"],
    ["ink-slicer", "print"],
    ["ink-catalog", ""],
  ] as const;

  it("stages, verifies, and resolves a unified Windows archive with STEP notices", () => {
    const root = makeTempDir("win-unified-");
    const tag = "internal-dev-3dbc0c5ba1";
    const target = "windows-x86_64" as const;
    const stem = `ink-binaries-${tag}-${target}`;
    const contentRoot = NodePath.join(root, "content");
    const stageRoot = NodePath.join(contentRoot, stem);
    const srcBinDir = NodePath.join(stageRoot, "bin");
    NodeFS.mkdirSync(srcBinDir, { recursive: true });

    const exeBytes = Buffer.from("MZ-unified-ink-runtime-0.3.0");
    const exePath = NodePath.join(srcBinDir, "ink.exe");
    NodeFS.writeFileSync(exePath, exeBytes);
    const exeSha = NodeCrypto.createHash("sha256").update(exeBytes).digest("hex");

    const checksumLines = [`${exeSha}  bin/ink.exe`];
    const notices = [...INK_UNIFIED_LICENSE_NOTICES].sort();
    for (const rel of notices) {
      const file = NodePath.join(stageRoot, rel);
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
      const body = `Notice for ${rel}\n`;
      NodeFS.writeFileSync(file, body);
      checksumLines.push(`${NodeCrypto.createHash("sha256").update(body).digest("hex")}  ${rel}`);
    }
    const aliases: Array<{ name: string; path: string; runs: string }> = [];
    for (const [alias, command] of WINDOWS_SHIMS) {
      const shimBody = command ? `@"%~dp0ink.exe" ${command} %*\r\n` : '@"%~dp0ink.exe" %*\r\n';
      const shimPath = NodePath.join(srcBinDir, `${alias}.cmd`);
      NodeFS.writeFileSync(shimPath, shimBody, "utf8");
      const shimSha = NodeCrypto.createHash("sha256").update(shimBody, "utf8").digest("hex");
      checksumLines.push(`${shimSha}  bin/${alias}.cmd`);
      aliases.push({
        name: alias,
        path: `bin/${alias}.cmd`,
        runs: command ? `ink ${command}` : "ink",
      });
    }

    const producerManifest = {
      private: true,
      unified: true,
      repository: "example/runtime",
      tag,
      git_sha: "3dbc0c5ba1",
      target,
      profile: "release",
      portable_rustflags: true,
      resources: { notices },
      capabilities: [
        "core",
        "sim",
        "engine",
        "verify",
        "bom",
        "bench",
        "buy",
        "draw",
        "drawing",
        "print",
        "step",
        "parts",
        "share",
        "shop",
      ],
      aliases,
      binaries: [
        {
          name: "ink",
          path: "bin/ink.exe",
          workspace: "ink/runtime",
          package: "ink-runtime",
          features: ["step"],
          size_bytes: exeBytes.length,
          sha256: exeSha,
          smoke: { ink: "ink-runtime 0.3.0 share 25 +step" },
        },
      ],
    };
    NodeFS.writeFileSync(
      NodePath.join(stageRoot, "SHA256SUMS.txt"),
      `${checksumLines.join("\n")}\n`,
      "utf8",
    );
    NodeFS.writeFileSync(
      NodePath.join(stageRoot, "manifest.json"),
      `${JSON.stringify(producerManifest, null, 2)}\n`,
      "utf8",
    );

    const archivePath = NodePath.join(root, `${stem}.zip`);
    const zipped = NodeChildProcess.spawnSync(
      "python3",
      ["-m", "zipfile", "-c", archivePath, stem],
      {
        cwd: contentRoot,
      },
    );
    expect(zipped.status).toBe(0);
    const archiveSha = NodeCrypto.createHash("sha256")
      .update(NodeFS.readFileSync(archivePath))
      .digest("hex");
    const checksumPath = NodePath.join(root, `${stem}.sha256`);
    NodeFS.writeFileSync(checksumPath, `${archiveSha}  ${NodePath.basename(archivePath)}\n`);

    // 1. Stage and verify via scripts/lib/ink-binaries.mjs
    const inkDir = NodePath.join(root, "resources", "ink");
    const destBinDir = NodePath.join(inkDir, "bin");
    const staged = extractAndStageInkArchive({
      archivePath,
      checksumPath,
      target,
      destBinDir,
      silent: true,
    });
    expect(staged.unified).toBe(true);
    expect(staged.stagedBinaries).toEqual(["ink.exe"]);
    expect(staged.stagedNotices).toEqual(notices);

    for (const [alias, command] of WINDOWS_SHIMS) {
      const expected = command ? `@"%~dp0ink.exe" ${command} %*\r\n` : '@"%~dp0ink.exe" %*\r\n';
      expect(NodeFS.readFileSync(NodePath.join(destBinDir, `${alias}.cmd`), "utf8")).toBe(expected);
    }

    const verification = verifyStagedInkBundle({ inkDir, isWindows: true });
    expect(verification.ok).toBe(true);
    expect(verification.unified).toBe(true);
    expect(verification.duplicateBinaries).toEqual([]);

    // 2. Build launch env & resolve engine + toolbelt on win32
    const bins = resolveBinPaths(destBinDir, true, tag);
    expect(bins).not.toBeNull();
    const launchEnv = buildInkBinaryEnv(bins!, {});
    expect(launchEnv.INK_BIN).toBe(NodePath.join(destBinDir, "ink.exe"));
    expect(launchEnv.INK_ENGINE_BIN).toBeUndefined();

    const engineViaInkBin = resolveInkEngineLaunch(root, "win32", launchEnv);
    expect(engineViaInkBin).toEqual({
      binary: NodePath.join(destBinDir, "ink.exe"),
      baseArgs: ["engine"],
      runtimeMode: "unified",
    });

    // Even when only PATH is set (no INK_BIN), unified manifest selects `ink.exe engine`
    // rather than treating `ink-engine.cmd` as a separate legacy engine binary.
    const engineViaPath = resolveInkEngineLaunch(root, "win32", { PATH: destBinDir });
    expect(engineViaPath).toEqual({
      binary: NodePath.join(destBinDir, "ink.exe"),
      baseArgs: ["engine"],
      runtimeMode: "unified",
    });

    const toolbelt = resolveInkToolbeltEnv({
      inkCli: null,
      inkEngineBin: engineViaInkBin!.binary,
      projectDir: root,
      cwd: root,
      homeDir: makeTempDir("win-home-"),
      platform: "win32",
      env: launchEnv,
    });
    expect(toolbelt.inkBin).toBe(NodePath.join(destBinDir, "ink.exe"));
    expect(toolbelt.runtimeMode).toBe("unified");
  });
});
