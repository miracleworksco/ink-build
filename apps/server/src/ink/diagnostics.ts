import * as NodeOS from "node:os";

import * as DateTime from "effect/DateTime";

import type {
  InkEngineDiagnosticsSnapshot,
  InkEngineStatus,
  InkRuntimeMode,
} from "./InkEngineService.ts";
import {
  BUILTIN_MECHANICAL_CAPABILITIES,
  isInkCliBinaryName,
  normalizeInkPluginName,
  parseJsonEnvelope,
  runInkCli,
  type BuiltinMechanicalCapability,
} from "./inkUtil.ts";
import { probeLocalInkCapabilities, type LocalInkBinaryCapabilities } from "./localCapabilities.ts";
import type { InkToolbeltEnv } from "./toolbelt.ts";

const DEFAULT_DOCTOR_TIMEOUT_MS = 3_000;
const MAX_DOCTOR_BUFFER_BYTES = 1024 * 1024;

const SENSITIVE_KEY_PATTERN =
  /(?:token|secret|password|passwd|api[_-]?key|authorization|cookie|credential|private[_-]?key|bearer)/i;

const SECRET_STRING_PATTERNS: ReadonlyArray<{
  readonly regex: RegExp;
  readonly replacement: string;
}> = [
  { regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, replacement: "Bearer [REDACTED]" },
  { regex: /\bsk-[A-Za-z0-9_-]{12,}\b/g, replacement: "sk-[REDACTED]" },
  { regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g, replacement: "[REDACTED_GH_TOKEN]" },
  { regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replacement: "[REDACTED_GH_TOKEN]" },
  { regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: "[REDACTED_SLACK_TOKEN]" },
  { regex: /\bAKIA[0-9A-Z]{16}\b/g, replacement: "[REDACTED_AWS_KEY]" },
  {
    regex:
      /(\b(?:apiToken|mcpToken|access_token|refresh_token|auth_token|password|passwd|secret|api_key|apiKey)\s*[:=]\s*["']?)([^"'\s,&;}\]]+)/gi,
    replacement: "$1[REDACTED]",
  },
  { regex: /([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]+)(@)/gi, replacement: "$1[REDACTED]$3" },
];

export function redactString(input: string): string {
  let out = input;
  for (const { regex, replacement } of SECRET_STRING_PATTERNS) {
    out = out.replace(regex, replacement);
  }
  return out;
}

export function redactSecrets<T>(value: T): T {
  if (typeof value === "string") {
    return redactString(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item)) as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = redactSecrets(entry);
      }
    }
    return out as T;
  }
  return value;
}

export interface InkDoctorCheck {
  readonly id: string;
  readonly name: string;
  readonly status: "pass" | "warn" | "fail";
  readonly summary: string;
  readonly fix?: string;
  readonly details?: unknown;
}

export interface InkDoctorPayload {
  readonly ok: boolean;
  readonly status: "pass" | "warn" | "fail";
  readonly version?: string;
  readonly os?: string;
  readonly arch?: string;
  readonly ms?: number;
  readonly summary?: { readonly pass: number; readonly warn: number; readonly fail: number };
  readonly checks: readonly InkDoctorCheck[];
  readonly windows_hints?: Record<string, unknown> | null;
}

export interface InkDoctorRunResult {
  readonly available: boolean;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly report: InkDoctorPayload | null;
  readonly error: string | null;
}

export async function runInkDoctorJson(
  inkCli: string | null,
  options?: {
    readonly timeoutMs?: number;
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
  },
): Promise<InkDoctorRunResult> {
  const startedAt = performance.now();
  if (!inkCli) {
    return {
      available: false,
      timedOut: false,
      durationMs: 0,
      exitCode: null,
      report: null,
      error: "ink CLI binary not found",
    };
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_DOCTOR_TIMEOUT_MS;
  const run = await runInkCli(inkCli, ["doctor", "--json"], {
    cwd: options?.cwd ?? process.cwd(),
    timeoutMs,
    env: options?.env ?? process.env,
    maxBuffer: MAX_DOCTOR_BUFFER_BYTES,
  });
  const durationMs = Math.round(performance.now() - startedAt);
  const record = parseJsonEnvelope(run.stdout);
  if (record && Array.isArray(record.checks) && typeof record.ok === "boolean") {
    return {
      available: true,
      timedOut: false,
      durationMs,
      exitCode: run.code ?? 1,
      report: redactSecrets(record as unknown as InkDoctorPayload),
      error: null,
    };
  }

  const trimmedStdout = run.stdout.trim();
  const unknownCommand = `${trimmedStdout}\n${run.stderr}`.includes("unknown command 'doctor'");
  return {
    available: false,
    timedOut: run.timedOut,
    durationMs,
    // A clean exit without a report has no meaningful exit code.
    exitCode: run.code || null,
    report: null,
    error: run.timedOut
      ? `ink doctor timed out after ${timeoutMs}ms`
      : unknownCommand
        ? "Installed ink CLI does not include the 'doctor' subcommand yet"
        : redactString(run.stderr.trim() || trimmedStdout || "unknown error"),
  };
}

export interface InkBuiltinCapabilityReport {
  readonly id: BuiltinMechanicalCapability;
  readonly available: boolean;
  readonly source: "built-in" | "local-plugin" | "unavailable";
}

export interface InkExternalPluginReport {
  readonly id: string;
  readonly name: string;
  readonly status: "local" | "not-installed";
  readonly localManifestPath: string | null;
  /** The command that installs it locally, when there is one. */
  readonly installHint: string | null;
}

export interface InkDiagnosticsCapabilities {
  readonly runtimeMode: InkRuntimeMode;
  readonly builtinMechanical: readonly InkBuiltinCapabilityReport[];
  readonly externalPlugins: readonly InkExternalPluginReport[];
}

function mechanicalId(command: string) {
  if (command === "slicer") return "print";
  return command === "drawing" || command === "drawings" ? "draw" : command;
}

function isMechanical(command: string) {
  return BUILTIN_MECHANICAL_CAPABILITIES.some((id) => id === mechanicalId(command));
}

function buildInkDiagnosticsCapabilities(
  runtimeMode: InkRuntimeMode,
  local: LocalInkBinaryCapabilities | null,
  manifests: readonly string[],
): InkDiagnosticsCapabilities {
  const externalPlugins: InkExternalPluginReport[] = [];
  let electronicsManifest: string | null | undefined;
  const addPlugin = (name: string, manifest: string | null, owner: string) => {
    if (name === "electronics") {
      electronicsManifest = manifest;
    } else {
      const id = externalPlugins.some((plugin) => plugin.id === name) ? owner : name;
      externalPlugins.push({
        id,
        name,
        status: "local",
        localManifestPath: manifest,
        installHint: null,
      });
    }
  };
  const builtin = new Set<string>();
  const plugins = new Set<string>();
  if (local?.probed) {
    for (const command of local.commands) {
      const source = local.pluginCommands.includes(command) ? plugins : builtin;
      source.add(mechanicalId(command));
    }
    // The probe reports healthy command owners as name@manifest or name#index.
    const externalOwners = Object.entries(local.pluginOwners ?? {})
      .filter(([command]) => !isMechanical(command))
      .map(([, owner]) => owner);
    for (const owner of new Set(externalOwners)) {
      const [name = "", ...path] = owner.split("@");
      const id = normalizeInkPluginName(name.replace(/#\d+$/, ""));
      const manifest = path.join("@") || manifests.find((m) => normalizeInkPluginName(m) === id);
      addPlugin(id, manifest ?? null, owner);
    }
  } else if (runtimeMode === "separate") {
    // Legacy separate engines can predate both capability and plugin listings.
    if (local) builtin.add("parts");
    for (const manifest of manifests) {
      const id = normalizeInkPluginName(manifest);
      plugins.add(mechanicalId(id));
      if (!isMechanical(id)) addPlugin(id, manifest, manifest);
    }
  }

  const builtinMechanical = BUILTIN_MECHANICAL_CAPABILITIES.map(
    (id): InkBuiltinCapabilityReport => {
      if (builtin.has(id)) return { id, available: true, source: "built-in" };
      if (plugins.has(id)) return { id, available: true, source: "local-plugin" };
      return { id, available: false, source: "unavailable" };
    },
  );

  externalPlugins.unshift({
    id: "electronics",
    name: "Electronics / PCB",
    status: electronicsManifest === undefined ? "not-installed" : "local",
    localManifestPath: electronicsManifest ?? null,
    installHint: "ink plugins install electronics",
  });

  return { runtimeMode, builtinMechanical, externalPlugins };
}

export interface InkServerDiagnosticsReport {
  readonly generatedAt: string;
  readonly overallStatus: "healthy" | "degraded" | "error";
  readonly server: {
    readonly nodeVersion: string;
    readonly platform: NodeJS.Platform;
    readonly arch: string;
    readonly osRelease: string;
    readonly uptimeSeconds: number;
    readonly pid: number;
    readonly cwd: string;
  };
  readonly engine: {
    readonly available: boolean;
    readonly bootState: InkEngineStatus["bootState"];
    readonly runtimeMode: InkRuntimeMode;
    readonly binaryPath: string | null;
    readonly version: string | null;
    readonly project: string | null;
    readonly startupMs: number | null;
    readonly startupAttempts: number;
    readonly startedAt: string | null;
    readonly reason: string | null;
    readonly lastError: string | null;
    readonly lastErrorHint: string | null;
    readonly stderrTail: readonly string[];
    readonly health: Record<string, unknown> | null;
    readonly diagnostics: Record<string, unknown> | null;
  };
  readonly toolbelt: {
    readonly inkBin: string | null;
    readonly inkPath: string | null;
    readonly pluginCount: number;
    readonly pluginManifests: readonly string[];
    readonly skillPath: string | null;
    readonly builderAltitude: string;
  };
  readonly capabilities: InkDiagnosticsCapabilities;
  readonly doctor: InkDoctorRunResult;
  readonly hints: readonly string[];
}

export async function collectInkDiagnostics(input: {
  readonly snapshot: InkEngineDiagnosticsSnapshot;
  readonly toolbelt: InkToolbeltEnv;
  readonly cwd: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly generatedAt?: string;
  readonly probeEngineEndpoint?: (subpath: string) => Promise<Record<string, unknown> | null>;
  readonly runDoctor?: (inkCli: string | null) => Promise<InkDoctorRunResult>;
}): Promise<InkServerDiagnosticsReport> {
  const { platform, arch } = input;
  const { status } = input.snapshot;
  const inkCli = status.inkCli ?? input.toolbelt.inkBin;
  const runtimeMode: InkRuntimeMode =
    status.runtimeMode ??
    input.toolbelt.runtimeMode ??
    (status.binaryPath && isInkCliBinaryName(status.binaryPath) ? "unified" : "separate");
  const [local, engineHealth, engineDiagnostics, doctor] = await Promise.all([
    probeLocalInkCapabilities({
      toolbelt: { ...input.toolbelt, inkBin: inkCli },
      projectRoot: input.cwd,
      platform,
    }),
    status.available && input.probeEngineEndpoint
      ? input.probeEngineEndpoint("/health").catch(() => null)
      : Promise.resolve(null),
    status.available && input.probeEngineEndpoint
      ? input.probeEngineEndpoint("/diagnostics").catch(() => null)
      : Promise.resolve(null),
    (input.runDoctor ?? ((cli) => runInkDoctorJson(cli, { cwd: input.cwd })))(inkCli),
  ]);

  const engineFailed = status.bootState === "failed" || status.bootState === "unavailable";
  const hints: string[] = [];
  if (status.lastErrorHint) {
    hints.push(status.lastErrorHint);
  }
  if (engineFailed && !status.binaryPath) {
    hints.push(
      "Re-extract the Ink Build package cleanly or set INK_ENGINE_BIN to ink (or legacy ink-engine).",
    );
  }
  if (doctor.report) {
    for (const check of doctor.report.checks) {
      if (check.status !== "pass" && check.fix) {
        hints.push(`${check.name}: ${check.fix}`);
      }
    }
  }
  if (platform === "win32") {
    // The engine's own failure hint already names the binary and the fix; this covers the rest.
    if (engineFailed && !status.lastErrorHint) {
      hints.push(
        "Windows Security may have blocked or removed Ink Build's engine. Open Windows Security → Protection history, allow it, then Retry. If it keeps happening, reinstall Ink Build.",
      );
    }
    hints.push(
      "Windows WebGPU: ensure Chrome/Edge or Electron has hardware acceleration enabled and up-to-date DX12/Vulkan GPU drivers.",
    );
  }

  const engineBuildError =
    typeof (engineHealth as { readonly lastBuildError?: unknown } | null)?.lastBuildError ===
    "string"
      ? (engineHealth as { readonly lastBuildError: string }).lastBuildError
      : null;

  let overallStatus: "healthy" | "degraded" | "error" = "healthy";
  if (engineFailed || doctor.report?.status === "fail") {
    overallStatus = "error";
  } else if (
    doctor.report?.status === "warn" ||
    doctor.timedOut ||
    engineBuildError !== null ||
    !inkCli
  ) {
    overallStatus = "degraded";
  }

  const report: InkServerDiagnosticsReport = {
    generatedAt: input.generatedAt ?? DateTime.formatIso(DateTime.nowUnsafe()),
    overallStatus,
    server: {
      nodeVersion: process.version,
      platform,
      arch,
      osRelease: NodeOS.release(),
      uptimeSeconds: Math.round(process.uptime()),
      pid: process.pid,
      cwd: input.cwd,
    },
    engine: {
      available: status.available,
      bootState: status.bootState,
      runtimeMode,
      binaryPath: status.binaryPath,
      version:
        status.engineVersion ??
        (typeof engineHealth?.version === "string" ? engineHealth.version : null),
      project: status.project,
      startupMs: status.startupMs,
      startupAttempts: status.startupAttempts,
      startedAt: status.startedAt,
      reason: status.reason,
      lastError: status.lastError,
      lastErrorHint: status.lastErrorHint,
      stderrTail: status.stderrTail,
      health: engineHealth,
      diagnostics: engineDiagnostics,
    },
    toolbelt: {
      inkBin: input.toolbelt.inkBin,
      inkPath: input.toolbelt.inkPath,
      pluginCount: input.toolbelt.pluginManifests.length,
      pluginManifests: input.toolbelt.pluginManifests,
      skillPath: input.toolbelt.skillPath,
      builderAltitude: input.toolbelt.builderAltitude,
    },
    capabilities: buildInkDiagnosticsCapabilities(
      runtimeMode,
      local,
      input.toolbelt.pluginManifests,
    ),
    doctor,
    hints: [...new Set(hints)],
  };

  return redactSecrets(report);
}
