// oxlint-disable effecttsgo/node-builtin-import -- Discovers and spawns local loopback ink-engine child processes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";

import type { ServerConfig } from "../../config.ts";
import {
  buildInkBackgroundSubprocessEnv,
  buildInkSubprocessEnv,
  isDir,
  isInkCliBinaryName,
  isRecord,
  readInkBundleManifest,
} from "../inkUtil.ts";
import {
  buildInkMcpServerEnv,
  resolveExecutablePath,
  stripSurroundingQuotes,
  type InkToolbeltEnv,
} from "../toolbelt.ts";
import {
  InkEngineStartupError,
  createStderrRingBuffer,
  type InkEngineEndpoint,
  type InkEngineLaunchSpec,
  type InkRuntimeMode,
  type SpawnInkEngineOptions,
} from "./types.ts";

const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
// Real-time scanning of a freshly installed, unsigned engine can take most of a minute.
const WINDOWS_STARTUP_TIMEOUT_MS = 45_000;
const MIN_STARTUP_TIMEOUT_MS = 200;
const MAX_STARTUP_TIMEOUT_MS = 120_000;

export const ENGINE_NOT_FOUND_REASON =
  "No Ink viewer engine found. Install Ink 0.3.2 or later and put ink on PATH, or set INK_BIN to its path.";

/** What `ink engine` prints from an Ink CLI built without the viewer engine. */
const NO_ENGINE_COMMAND = "unknown command 'engine'";
const NO_ENGINE_HINT =
  "This ink CLI has no live viewer engine. Install Ink 0.3.2 or later and put ink on PATH, or set INK_BIN to its path.";

/**
 * True when this machine has no viewer engine at all: none found, or only an Ink CLI without one. Retrying cannot fix that.
 */
export function viewerEngineMissing(status: {
  readonly bootState: string;
  readonly lastErrorHint: string | null;
}): boolean {
  if (status.bootState === "unavailable") return true;
  return status.bootState !== "ready" && status.lastErrorHint === NO_ENGINE_HINT;
}

export const EMPTY_TOOLBELT: InkToolbeltEnv = {
  path: "",
  inkBin: null,
  inkPath: null,
  inkPlugins: null,
  skillPath: null,
  builderAltitude: "adaptive",
  pluginManifests: [],
};

export function resolveProjectDir({
  cwd,
  mode,
  stateDir,
}: Pick<ServerConfig["Service"], "cwd" | "mode" | "stateDir">): string {
  // The engine catalogs every visible child of its project on boot and every
  // two seconds. A desktop launch has no project until the user opens one.
  if (mode === "desktop") {
    const empty = NodePath.join(stateDir, "empty-workspace");
    NodeFS.mkdirSync(empty, { recursive: true });
    return empty;
  }
  const configured = process.env.INK_PROJECT_DIR;
  return configured ? stripSurroundingQuotes(configured) || cwd : cwd;
}

export function configuredInkEngineBin(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const raw = env.INK_ENGINE_BIN;
  if (!raw) return null;
  const cleaned = stripSurroundingQuotes(raw);
  return cleaned.length > 0 ? cleaned : null;
}

export function resolveStartupTimeoutMs(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): number {
  const fallback = platform === "win32" ? WINDOWS_STARTUP_TIMEOUT_MS : DEFAULT_STARTUP_TIMEOUT_MS;
  const raw = env.INK_ENGINE_STARTUP_TIMEOUT_MS?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(MIN_STARTUP_TIMEOUT_MS, Math.min(MAX_STARTUP_TIMEOUT_MS, Math.round(parsed)));
}

function newestExecutable(candidates: readonly string[], platform: NodeJS.Platform): string | null {
  let newest: { readonly path: string; readonly mtimeMs: number } | null = null;
  for (const candidate of candidates) {
    const resolved = resolveExecutablePath(candidate, platform);
    if (!resolved) continue;
    let mtimeMs: number;
    try {
      mtimeMs = NodeFS.statSync(resolved).mtimeMs;
    } catch {
      continue;
    }
    if (!newest || mtimeMs > newest.mtimeMs) {
      newest = { path: resolved, mtimeMs };
    }
  }
  return newest?.path ?? null;
}

const unifiedLaunch = (binary: string): InkEngineLaunchSpec => ({
  binary,
  baseArgs: ["engine"],
  runtimeMode: "unified",
});

const separateLaunch = (binary: string): InkEngineLaunchSpec => ({
  binary,
  baseArgs: [],
  runtimeMode: "separate",
});

/**
 * Resolves the engine launch for a unified `ink` (`ink engine ...`) or legacy `ink-engine`.
 * Order: INK_ENGINE_BIN (no fallback), INK_BIN, PATH (unified manifest, then ink-engine),
 * checkout runtime, legacy dev ink-engine, bare `ink` on PATH, legacy dev `ink`.
 */
export function resolveInkEngineLaunch(
  cwd: string,
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
): InkEngineLaunchSpec | null {
  const engineExe = platform === "win32" ? "ink-engine.exe" : "ink-engine";
  const inkExe = platform === "win32" ? "ink.exe" : "ink";
  const delimiter = platform === "win32" ? ";" : ":";

  const envBin = configuredInkEngineBin(env);
  if (envBin) {
    const resolved = resolveExecutablePath(envBin, platform, cwd);
    if (!resolved) return null;
    return isInkCliBinaryName(resolved) ? unifiedLaunch(resolved) : separateLaunch(resolved);
  }

  const envInkBin = env.INK_BIN ? stripSurroundingQuotes(env.INK_BIN) : "";
  if (envInkBin) {
    const inkResolved = resolveExecutablePath(envInkBin, platform, cwd);
    if (inkResolved) {
      const inkDir = NodePath.dirname(inkResolved);
      if (readInkBundleManifest(inkDir)?.unified === true) return unifiedLaunch(inkResolved);
      const siblingEngine = resolveExecutablePath(engineExe, platform, inkDir);
      if (siblingEngine) return separateLaunch(siblingEngine);
      return unifiedLaunch(inkResolved);
    }
  }

  const pathEnv = env.PATH ?? (platform === "win32" ? env.Path : undefined) ?? "";
  let firstPathEngine: string | null = null;
  let firstPathInk: string | null = null;
  for (const rawDir of pathEnv.split(delimiter)) {
    const dir = stripSurroundingQuotes(rawDir);
    if (!dir) continue;
    const ink = resolveExecutablePath(inkExe, platform, dir);
    if (ink) {
      if (readInkBundleManifest(dir)?.unified === true) return unifiedLaunch(ink);
      firstPathInk ??= ink;
    }
    firstPathEngine ??= resolveExecutablePath(engineExe, platform, dir);
  }
  if (firstPathEngine) return separateLaunch(firstPathEngine);

  // Desktop runs from ink/build, and the server can run from ink/build/apps/server.
  const checkout = NodePath.resolve(cwd).replace(
    /[\\/]ink[\\/]build(?:[\\/]apps[\\/]server)?$/,
    "",
  );
  for (const root of [checkout, NodePath.resolve(cwd, "../miracleworks")]) {
    for (const profile of ["release", "fast", "debug"]) {
      const runtime = resolveExecutablePath(
        NodePath.join(root, "ink/runtime/target", profile, inkExe),
        platform,
      );
      if (runtime) return unifiedLaunch(runtime);
    }
  }

  const devEngine = newestExecutable(
    [
      NodePath.resolve(cwd, "ink/app/target/release", engineExe),
      NodePath.resolve(cwd, "ink/app/target/debug", engineExe),
      NodePath.resolve(cwd, "../miracleworks/ink/app/target/release", engineExe),
      NodePath.resolve(cwd, "../miracleworks/ink/app/target/debug", engineExe),
    ],
    platform,
  );
  if (devEngine) return separateLaunch(devEngine);

  if (firstPathInk) return unifiedLaunch(firstPathInk);

  const devInk = newestExecutable(
    [
      NodePath.resolve(cwd, "ink/sim/target/release", inkExe),
      NodePath.resolve(cwd, "ink/sim/target/debug", inkExe),
      NodePath.resolve(cwd, "../miracleworks/ink/sim/target/release", inkExe),
      NodePath.resolve(cwd, "../miracleworks/ink/sim/target/debug", inkExe),
      NodePath.resolve(cwd, "ink/target/release", inkExe),
      NodePath.resolve(cwd, "ink/target/debug", inkExe),
      NodePath.resolve(cwd, "../miracleworks/ink/target/release", inkExe),
      NodePath.resolve(cwd, "../miracleworks/ink/target/debug", inkExe),
    ],
    platform,
  );
  return devInk ? unifiedLaunch(devInk) : null;
}

export function classifyEngineFailureHint(
  message: string,
  platform: NodeJS.Platform,
  binaryPath: string | null,
): string {
  const lower = message.toLowerCase();
  if (lower.includes(NO_ENGINE_COMMAND)) return NO_ENGINE_HINT;
  if (lower.includes("project folder no longer exists")) {
    return "The project folder may have been moved or deleted. Restore the folder or open another project from Home.";
  }
  if (platform === "win32") {
    // The installer writes `resources\ink\bin`; anything else is a downloaded or built binary.
    const installed =
      binaryPath !== null && /[\\/]resources[\\/]ink[\\/]bin[\\/]/i.test(binaryPath);
    const name = binaryPath ? NodePath.win32.basename(binaryPath) : "ink.exe";
    if (lower.includes("did not report ready") || lower.includes("timed out")) {
      return "The engine took too long to start. The first launch can take up to a minute while Windows scans it, so click Retry. If it keeps happening, copy diagnostics from Settings → Diagnostics.";
    }
    if (
      lower.includes("0xc0000135") ||
      lower.includes("3221225781") ||
      lower.includes("vcruntime") ||
      lower.includes("dll")
    ) {
      return "A required Windows runtime DLL (Visual C++ Redistributable) appears to be missing. Install the Microsoft Visual C++ 2015–2022 Redistributable (x64) and retry.";
    }
    if (
      lower.includes("enoent") ||
      lower.includes("eacces") ||
      lower.includes("eperm") ||
      lower.includes("blocked")
    ) {
      const blocked = `Windows Security may have blocked or removed ${name}. Open Windows Security → Protection history, allow it, then Retry.`;
      return installed
        ? `${blocked} If it keeps happening, reinstall Ink Build.`
        : `${blocked} If you unzipped Ink yourself, run Unblock-File on ${name} in PowerShell.`;
    }
  }
  if (lower.includes("enoent")) {
    return "The ink-engine binary could not be executed. Re-extract the Ink Build package or verify INK_ENGINE_BIN points to an existing executable.";
  }
  if (lower.includes("did not report ready") || lower.includes("timed out")) {
    return "ink-engine timed out during startup. Check the stderr log in Diagnostics or run `ink doctor` from a terminal.";
  }
  return "Check the engine stderr log in Settings → Diagnostics (or run `ink doctor`) and click Copy diagnostics to share a report.";
}

export interface ParseEngineReadyLineContext {
  readonly binary: string;
  readonly project: string;
  readonly runtimeMode: InkRuntimeMode;
  readonly elapsedMs: number;
}

/**
 * Parses one stdout line from `ink-engine` (or `ink engine`) into an `InkEngineEndpoint`.
 * Returns null for non-JSON log lines or incomplete ready payloads.
 */
export function parseEngineReadyLine(
  line: string,
  context: ParseEngineReadyLineContext,
): InkEngineEndpoint | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (
    parsed.ready !== true ||
    typeof parsed.apiUrl !== "string" ||
    parsed.apiUrl.length === 0 ||
    typeof parsed.apiToken !== "string" ||
    parsed.apiToken.length === 0 ||
    typeof parsed.mcpUrl !== "string" ||
    parsed.mcpUrl.length === 0 ||
    typeof parsed.mcpToken !== "string" ||
    parsed.mcpToken.length === 0
  ) {
    return null;
  }
  return {
    apiUrl: parsed.apiUrl,
    apiToken: parsed.apiToken,
    mcpUrl: parsed.mcpUrl,
    mcpToken: parsed.mcpToken,
    inkCli:
      typeof parsed.inkCli === "string" && parsed.inkCli.length > 0
        ? parsed.inkCli
        : context.runtimeMode === "unified"
          ? context.binary
          : null,
    project:
      typeof parsed.project === "string" && parsed.project.length > 0
        ? parsed.project
        : context.project,
    version: typeof parsed.version === "string" ? parsed.version : null,
    startupMs:
      typeof parsed.startupMs === "number" && Number.isFinite(parsed.startupMs)
        ? parsed.startupMs
        : Math.round(context.elapsedMs),
    ...(typeof parsed.instanceId === "string" && parsed.instanceId.length > 0
      ? { instanceId: parsed.instanceId }
      : {}),
  };
}

export function spawnInkEngine(
  binary: string,
  project: string,
  options: SpawnInkEngineOptions,
): Promise<{
  readonly child: NodeChildProcess.ChildProcess;
  readonly endpoint: InkEngineEndpoint;
}> {
  const { platform } = options;
  const base = options.env ?? process.env;
  const env: NodeJS.ProcessEnv = {
    ...buildInkSubprocessEnv(base, options.logicalCores),
    // Only automatic checks and mass share the background budget. Keep the
    // viewer's own threads available for opening and editing the model.
    INK_BACKGROUND_RAYON_THREADS: buildInkBackgroundSubprocessEnv(base, options.logicalCores)
      .RAYON_NUM_THREADS,
  };
  const startupTimeoutMs = options.startupTimeoutMs ?? resolveStartupTimeoutMs(env, platform);
  const stderrBuffer = options.stderrBuffer ?? createStderrRingBuffer();
  const startedAt = performance.now();
  const effectiveMode =
    options.runtimeMode ??
    (options.extraArgs?.[0] === "engine" ||
    (options.extraArgs === undefined && isInkCliBinaryName(binary))
      ? "unified"
      : "separate");
  const prefixArgs =
    options.extraArgs !== undefined
      ? [...options.extraArgs]
      : effectiveMode === "unified"
        ? ["engine"]
        : [];

  return new Promise((resolve, reject) => {
    const fail = (
      message: string,
      fields: { timedOut: boolean; exitCode: number | null; signal: string | null },
    ) =>
      reject(
        new InkEngineStartupError({
          reason: message,
          stderrTail: stderrBuffer.lines(),
          ...fields,
          hint: classifyEngineFailureHint(message, platform, binary),
        }),
      );

    if (options.signal?.aborted) {
      fail("ink-engine startup was cancelled", { timedOut: false, exitCode: null, signal: null });
      return;
    }

    if (!isDir(project)) {
      fail(`Project folder no longer exists on disk: ${project}`, {
        timedOut: false,
        exitCode: null,
        signal: null,
      });
      return;
    }

    const args = [...prefixArgs, "--project", project, "--port", "0", "--exit-on-stdin-eof"];
    const initialModel =
      options.resumeModel === undefined && options.includeInitialModel !== false
        ? env.INK_INITIAL_MODEL?.trim()
        : options.resumeModel;
    if (initialModel) {
      args.push("--model", stripSurroundingQuotes(initialModel));
    }

    // Desktop signals the whole backend process group on quit. Give the engine
    // its own group so it sees EOF and can stop its checks and mass workers.
    const child = NodeChildProcess.spawn(binary, args, {
      detached: platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
      env,
      windowsHide: true,
      cwd: project,
    });

    let settled = false;

    const killChild = () => {
      try {
        child.kill(platform === "win32" ? undefined : "SIGKILL");
      } catch {
        // Ignore kill failures on already-exited processes.
      }
    };

    const onAbort = () => {
      finish(() => {
        killChild();
        fail("ink-engine startup was cancelled", {
          timedOut: false,
          exitCode: null,
          signal: platform === "win32" ? null : "SIGKILL",
        });
      });
    };

    // oxlint-disable-next-line effecttsgo/global-timers -- Plain Promise timeout wrapping child process startup outside Effect.
    const timer = setTimeout(() => {
      finish(() => {
        killChild();
        const tail = stderrBuffer.lines();
        const tailSuffix = tail.length > 0 ? `: stderr: ${tail.slice(-6).join(" | ")}` : "";
        fail(
          `ink-engine did not report ready within ${(startupTimeoutMs / 1000).toFixed(1)}s${tailSuffix}`,
          { timedOut: true, exitCode: null, signal: "SIGKILL" },
        );
      });
    }, startupTimeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      fn();
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });

    NodeReadline.createInterface({ input: child.stderr }).on("line", (line) => {
      stderrBuffer.push(line);
    });

    child.on("error", (error) => {
      finish(() =>
        fail(`Failed to launch ink-engine (${binary}): ${error.message}`, {
          timedOut: false,
          exitCode: null,
          signal: null,
        }),
      );
    });

    // An Ink CLI without the engine reports the unknown command as JSON on stdout.
    let missingEngineCommand = false;
    // The exit event can arrive before the last stdout and stderr lines are read.
    const outputRead = Promise.all(
      [child.stdout, child.stderr].map(
        (stream) =>
          new Promise<void>((done) => {
            if (!stream || stream.destroyed) done();
            else stream.once("close", () => done());
          }),
      ),
    );
    child.on("exit", (code, signal) => {
      // oxlint-disable-next-line effecttsgo/global-timers -- Same plain Promise startup path as the timer above.
      const grace = new Promise<void>((done) => setTimeout(done, 250).unref());
      void Promise.race([outputRead, grace]).then(() =>
        finish(() => {
          const tail = stderrBuffer.lines();
          const tailText = missingEngineCommand
            ? `${binary} has no engine command (${NO_ENGINE_COMMAND})`
            : tail.length > 0
              ? tail.slice(-8).join(" | ")
              : "no stderr output";
          fail(
            `ink-engine exited before ready (code=${code ?? "null"}, signal=${signal ?? "null"}): ${tailText}`,
            { timedOut: false, exitCode: code, signal },
          );
        }),
      );
    });

    const rl = NodeReadline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      const endpoint = parseEngineReadyLine(line, {
        binary,
        project,
        runtimeMode: effectiveMode,
        elapsedMs: performance.now() - startedAt,
      });
      if (endpoint) {
        finish(() => resolve({ child, endpoint }));
      } else if (line.includes(NO_ENGINE_COMMAND)) {
        missingEngineCommand = true;
      }
    });
  });
}

export function buildMcpServers(
  endpoint: InkEngineEndpoint | null,
  toolbelt: InkToolbeltEnv,
): ReadonlyArray<ResolvedMcpServer> {
  const servers: ResolvedMcpServer[] = [];
  if (endpoint) {
    servers.push({
      name: "ink-viewer",
      transport: {
        type: "http",
        url: endpoint.mcpUrl,
        headers: [
          {
            name: "Authorization",
            value: `Bearer ${endpoint.mcpToken}`,
            sensitive: true,
          },
        ],
      },
    });
  }
  const inkCli = endpoint?.inkCli ?? toolbelt.inkBin;
  if (inkCli) {
    servers.push({
      name: "ink",
      transport: {
        type: "stdio",
        command: inkCli,
        args: ["mcp"],
        env: buildInkMcpServerEnv(toolbelt),
      },
    });
  }
  return servers;
}
