/**
 * Public facade for the local `ink-engine` pool. The implementation lives in `./engine/`:
 * `types.ts` (contracts), `spawn.ts` (binary discovery + startup), `slot.ts` (one project's engine
 * lifecycle and proxying) and `pool.ts` (default + lazy per-project engines with idle reaping).
 */
import type { ResolvedMcpServer } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { createInkEnginePool } from "./engine/pool.ts";
import {
  ENGINE_NOT_FOUND_REASON,
  buildMcpServers,
  configuredInkEngineBin,
  resolveInkEngineLaunch,
  resolveProjectDir,
  spawnInkEngine,
} from "./engine/spawn.ts";
import type {
  InkEngineEndpoint,
  InkProjectEngineHandle,
  InkEngineLaunchSpec,
  InkEnginePoolOptions,
  InkEngineServiceShape,
  SpawnInkEngineFn,
} from "./engine/types.ts";
import { probeLocalInkCapabilities } from "./localCapabilities.ts";
import { canonicalizePath } from "./inkUtil.ts";
import { makeInkToolbeltRefresh } from "./toolbelt.ts";

export {
  BUNDLE_REVISION_HEADER,
  InkEngineStartupError,
  createStderrRingBuffer,
  type InkEngineDiagnosticsSnapshot,
  type InkEngineServiceShape,
  type InkEngineStatus,
  type InkProjectEngineHandle,
  type InkProxyRequest,
  type InkProxyResult,
  type InkRuntimeMode,
  type SpawnedInkEngine,
} from "./engine/types.ts";
export {
  classifyEngineFailureHint,
  resolveInkEngineLaunch,
  spawnInkEngine,
} from "./engine/spawn.ts";
export { createInkEnginePool } from "./engine/pool.ts";

export class InkEngineService extends Context.Service<InkEngineService, InkEngineServiceShape>()(
  "t3/ink/InkEngineService",
) {}

let activePool: ReturnType<typeof createInkEnginePool> | undefined;

export const acquireInkEnginePool = (options: InkEnginePoolOptions) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const pool = createInkEnginePool(options);
      activePool = pool;
      return pool;
    }),
    (pool) =>
      Effect.sync(() => {
        if (activePool === pool) activePool = undefined;
        pool.dispose();
      }),
  );

/** Only probe the command supplied by Ink Build, never a custom server called ink. */
export async function installedInkTools(command: string, projectRoot: string | null) {
  const toolbelt = activePool?.service.getToolbelt();
  if (!toolbelt) return [];
  const capabilities = await probeLocalInkCapabilities({
    toolbelt: { ...toolbelt, inkBin: command },
    ...(projectRoot ? { projectRoot } : {}),
  });
  return capabilities?.mcpTools ?? [];
}

/** The engine already running for a project, or null: an agent's view command never starts one. */
export const runningInkEngineFor = (projectRoot: string): InkProjectEngineHandle | null => {
  const activeInkEngine = activePool?.service;
  if (!activeInkEngine) return null;
  return activeInkEngine.activeProjectRoots().includes(canonicalizePath(projectRoot))
    ? activeInkEngine.forProject(projectRoot)
    : null;
};

export const getActiveInkMcpServers = (
  projectRoot?: string | null,
): ReadonlyArray<ResolvedMcpServer> => {
  const activeInkEngine = activePool?.service;
  if (!activeInkEngine) return [];
  // Never spawn an engine just to prepare an agent workspace.
  if (projectRoot && activeInkEngine.activeProjectRoots().includes(canonicalizePath(projectRoot))) {
    return activeInkEngine.forProject(projectRoot).getMcpServers();
  }
  return buildMcpServers(null, activeInkEngine.getToolbelt());
};

// Join only a matching in-flight start. A stalled viewer must not block a CLI session.
export const sessionInkMcpServers = Effect.fn("InkEngineService.sessionInkMcpServers")(function* (
  projectRoot: string | null,
) {
  const startup = activePool?.defaultStartup;
  if (startup && projectRoot && canonicalizePath(projectRoot) === activePool?.service.projectRoot) {
    yield* Effect.promise(() => startup).pipe(Effect.timeoutOption("5 seconds"));
  }
  return getActiveInkMcpServers(projectRoot);
});

export function mergeInkMcpServers<
  T extends { readonly servers: ReadonlyArray<ResolvedMcpServer> },
>(
  tools: T,
  rebuild: (
    servers: ReadonlyArray<ResolvedMcpServer>,
    added: ReadonlyArray<ResolvedMcpServer>,
  ) => T,
  inkServers: ReadonlyArray<ResolvedMcpServer>,
  threadId: string,
): T {
  if (inkServers.length === 0) return tools;
  const existingNames = new Set(tools.servers.map((server) => server.name));
  // Label only Ink Build's own viewer connection. Custom servers keep their configured headers.
  const added = inkServers
    .filter((server) => !existingNames.has(server.name))
    .map((server) => {
      const { transport } = server;
      if (
        server.name !== "ink-viewer" ||
        transport.type !== "http" ||
        !/^[!-~]{1,4096}$/.test(threadId)
      )
        return server;
      const headers = [
        ...transport.headers,
        { name: "X-Ink-Thread", value: threadId, sensitive: false },
      ];
      return { ...server, transport: { ...transport, headers } };
    });
  if (added.length === 0) return tools;
  return rebuild(
    [...tools.servers, ...added].toSorted((left, right) => left.name.localeCompare(right.name)),
    added,
  );
}

/** The toolbelt exports INK_BIN into process.env, so rediscovery only honors a user-set INK_BIN. */
function makeLaunchDiscovery(
  cwd: string,
  platform: NodeJS.Platform,
): () => InkEngineLaunchSpec | null {
  const userInkBin = process.env.INK_BIN;
  return () => resolveInkEngineLaunch(cwd, platform, { ...process.env, INK_BIN: userInkBin });
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const platform = yield* HostProcess.Platform;
  const project = resolveProjectDir(config);
  const discoverLaunch = makeLaunchDiscovery(config.cwd, platform);
  let launch: InkEngineLaunchSpec | null = discoverLaunch();
  const binary = () => launch?.binary ?? null;
  const runtimeMode = () => launch?.runtimeMode ?? "separate";

  const refresh = makeInkToolbeltRefresh();
  const refreshToolbelt = (endpoint: InkEngineEndpoint | null) =>
    refresh({
      inkCli: endpoint?.inkCli ?? null,
      inkEngineBin: binary(),
      projectDir: endpoint?.project ?? project,
      cwd: config.cwd,
      platform,
      ...(launch ? { runtimeMode: launch.runtimeMode } : {}),
    });
  let toolbelt = refreshToolbelt(null);

  const makeSpawner = (spec: InkEngineLaunchSpec | null): SpawnInkEngineFn | null =>
    spec
      ? (projectRoot, isDefault, stderrBuffer, signal, resumeModel) =>
          spawnInkEngine(spec.binary, projectRoot, {
            platform,
            extraArgs: spec.baseArgs,
            runtimeMode: spec.runtimeMode,
            ...(stderrBuffer ? { stderrBuffer } : {}),
            ...(signal ? { signal } : {}),
            includeInitialModel: isDefault && config.mode !== "desktop",
            ...(resumeModel !== undefined ? { resumeModel } : {}),
          })
      : null;

  const configuredBin = configuredInkEngineBin();
  const unavailableReason = !launch
    ? configuredBin
      ? `INK_ENGINE_BIN is set to '${configuredBin}' but is not an executable file.`
      : ENGINE_NOT_FOUND_REASON
    : null;

  if (unavailableReason) {
    yield* Effect.logWarning(unavailableReason);
  }

  const pool = yield* acquireInkEnginePool({
    defaultProject: project,
    platform,
    getBinaryPath: binary,
    getRuntimeMode: runtimeMode,
    rediscoverBinary: () => {
      launch = discoverLaunch();
      toolbelt = refreshToolbelt(null);
      return makeSpawner(launch);
    },
    spawnEngine: makeSpawner(launch),
    unavailableReason,
    getToolbelt: () => toolbelt,
    onEndpointStarted: (endpoint, isDefault) => {
      if (isDefault) toolbelt = refreshToolbelt(endpoint);
    },
  });

  if (launch) {
    // HTTP route registration waits for this layer. Engine requests already share
    // the slot's in-flight start, so a slow project must not hold up the whole server.
    const spec = launch;
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        yield* Effect.promise(() => pool.startDefault());
        const st = pool.service.status();
        if (st.available) {
          yield* Effect.logInfo("ink-engine started", {
            binary: spec.binary,
            runtimeMode: spec.runtimeMode,
            mcpUrl: st.mcpUrl,
            inkCli: st.inkCli ?? toolbelt.inkBin,
            inkPath: toolbelt.inkPath,
            pluginCount: toolbelt.pluginManifests.length,
            skillPath: toolbelt.skillPath,
            startupMs: st.startupMs,
          });
        } else {
          yield* Effect.logWarning("Failed to start ink-engine", {
            reason: st.reason,
            hint: st.lastErrorHint,
            stderrTail: st.stderrTail.slice(-6),
          });
        }
      }),
      { startImmediately: true },
    );
  }

  return InkEngineService.of(pool.service);
});

export const layer = Layer.effect(InkEngineService, make);
