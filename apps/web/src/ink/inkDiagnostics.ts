import { msg } from "gt-react";

import { m } from "../i18n/messages";
import {
  formatInkError,
  getInkCloudHeadersForHost,
  inkJsonRequest,
  type InkApiTarget,
} from "./inkApi";
import { isCheckDiagnostic, type InkCheckSummary } from "./inkChecks.logic";
import { useInkViewerStore } from "./viewer/viewerStore";

export interface WebGpuCapabilitySummary {
  readonly supported: boolean;
  readonly adapterAvailable: boolean;
  readonly timedOut: boolean;
  readonly vendor: string | null;
  readonly architecture: string | null;
  readonly device: string | null;
  readonly description: string | null;
  readonly error: string | null;
  readonly userAgent: string;
  readonly platform: string;
}

export interface InkDoctorCheckSummary {
  readonly id: string;
  readonly name: string;
  readonly status: "pass" | "warn" | "fail";
  readonly summary: string;
  readonly fix?: string;
}

export type InkRuntimeMode = "unified" | "separate";

export type InkBuiltinMechanicalCapabilityId =
  | "verify"
  | "bom"
  | "buy"
  | "draw"
  | "step"
  | "parts"
  | "print";

export interface InkBuiltinCapabilityReport {
  readonly id: InkBuiltinMechanicalCapabilityId;
  readonly available: boolean;
  readonly source: "built-in" | "local-plugin" | "unavailable";
}

export interface InkExternalPluginReport {
  readonly id: string;
  readonly name: string;
  readonly status: "local" | "not-installed";
  readonly localManifestPath: string | null;
  /** The command that installs it locally (absent from older servers). */
  readonly installHint?: string | null;
}

export interface InkDiagnosticsCapabilities {
  readonly runtimeMode: InkRuntimeMode;
  readonly builtinMechanical: readonly InkBuiltinCapabilityReport[];
  readonly externalPlugins: readonly InkExternalPluginReport[];
}

export interface InkDiagnosticsResponse {
  readonly generatedAt: string;
  readonly overallStatus: "healthy" | "degraded" | "error";
  readonly server?: {
    readonly nodeVersion: string;
    readonly platform: string;
    readonly arch: string;
    readonly osRelease: string;
    readonly uptimeSeconds: number;
    readonly pid: number;
    readonly cwd: string;
  };
  readonly engine?: {
    readonly available: boolean;
    readonly bootState: "idle" | "starting" | "ready" | "failed" | "unavailable";
    readonly runtimeMode?: InkRuntimeMode;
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
  readonly toolbelt?: {
    readonly inkBin: string | null;
    readonly inkPath: string | null;
    readonly pluginCount: number;
    readonly pluginManifests: readonly string[];
    readonly skillPath: string | null;
    readonly builderAltitude: string;
  };
  readonly doctor?: {
    readonly available: boolean;
    readonly timedOut: boolean;
    readonly durationMs: number;
    readonly exitCode: number | null;
    readonly report: {
      readonly ok: boolean;
      readonly status: "pass" | "warn" | "fail";
      readonly version?: string;
      readonly checks: readonly InkDoctorCheckSummary[];
      readonly summary?: { readonly pass: number; readonly warn: number; readonly fail: number };
      readonly windows_hints?: Record<string, unknown> | null;
    } | null;
    readonly error: string | null;
  };
  readonly capabilities?: InkDiagnosticsCapabilities;
  readonly hints?: readonly string[];
  readonly error?: string;
}

export interface CombinedInkDiagnosticsBundle {
  readonly copiedAt: string;
  readonly checkDiagnostics?: readonly InkCheckSummary[];
  readonly serverDiagnostics: InkDiagnosticsResponse | null;
  readonly serverDiagnosticsError: string | null;
  readonly webgpu: WebGpuCapabilitySummary;
}

interface NavigatorGpuLike {
  readonly requestAdapter: (options?: {
    readonly powerPreference?: "high-performance" | "low-power";
  }) => Promise<{
    readonly info?: {
      readonly vendor?: string;
      readonly architecture?: string;
      readonly device?: string;
      readonly description?: string;
    };
  } | null>;
}

export async function probeWebGpuCapability(timeoutMs = 3_000): Promise<WebGpuCapabilitySummary> {
  const userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "unknown";
  const platform = typeof navigator !== "undefined" ? navigator.platform || "unknown" : "unknown";
  /** A probe with no usable adapter; `overrides` fill in what is known. */
  const summary = (overrides: Partial<WebGpuCapabilitySummary>): WebGpuCapabilitySummary => ({
    supported: true,
    adapterAvailable: false,
    timedOut: false,
    vendor: null,
    architecture: null,
    device: null,
    description: null,
    error: null,
    userAgent,
    platform,
    ...overrides,
  });

  if (typeof navigator === "undefined" || !("gpu" in navigator)) {
    return summary({
      supported: false,
      error: m(msg`WebGPU (navigator.gpu) is not available in this browser or runtime.`),
    });
  }

  const gpu = (navigator as unknown as { readonly gpu?: NavigatorGpuLike }).gpu;
  if (!gpu || typeof gpu.requestAdapter !== "function") {
    return summary({ supported: false, error: m(msg`WebGPU API is disabled or unsupported.`) });
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const adapter = await Promise.race([
      gpu.requestAdapter({ powerPreference: "high-performance" }),
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), timeoutMs);
      }),
    ]);
    if (timer !== null) clearTimeout(timer);

    if (adapter === "timeout") {
      return summary({
        timedOut: true,
        error: m(
          msg`WebGPU adapter request timed out after ${{ timeoutMs }}ms (GPU process may be blocked or hung).`,
        ),
      });
    }

    if (!adapter) {
      return summary({
        error: m(
          msg`No compatible WebGPU adapter found (check GPU drivers or hardware acceleration).`,
        ),
      });
    }

    const info = adapter.info;
    return summary({
      adapterAvailable: true,
      vendor: info?.vendor ?? null,
      architecture: info?.architecture ?? null,
      device: info?.device ?? null,
      description: info?.description ?? null,
    });
  } catch (error) {
    if (timer !== null) clearTimeout(timer);
    return summary({ error: formatInkError(error) });
  }
}

export async function fetchCombinedDiagnostics(
  timeoutMs = 8_000,
  target?: InkApiTarget | null,
): Promise<CombinedInkDiagnosticsBundle> {
  const signal = AbortSignal.timeout(timeoutMs);
  const { activeTarget, engineState } = useInkViewerStore.getState();
  const checkDiagnostics =
    activeTarget &&
    (target?.environmentId ?? null) === (activeTarget.environmentId ?? null) &&
    (!target?.projectId || target.projectId === activeTarget.projectId)
      ? engineState?.checks?.filter(isCheckDiagnostic)
      : undefined;
  const [serverResult, webgpu] = await Promise.all([
    inkJsonRequest("/api/ink/diagnostics", undefined, target, { signal })
      .then((response) => {
        const payload = response.body as InkDiagnosticsResponse | null;
        if (response.ok && payload) return { data: payload, error: null };
        return {
          data: null,
          error:
            payload?.error ?? m(msg`Diagnostics request failed (${{ status: response.status }}).`),
        };
      })
      .catch((error) => ({ data: null, error: formatInkError(error) })),
    probeWebGpuCapability(),
  ]);

  return {
    copiedAt: new Date().toISOString(),
    ...(checkDiagnostics?.length ? { checkDiagnostics } : {}),
    serverDiagnostics: serverResult.data,
    serverDiagnosticsError: serverResult.error,
    webgpu,
  };
}

export interface InkCloudBalance {
  readonly remainingMicros: number | null;
  readonly availableMicros?: number | null;
  readonly heldMicros?: number | null;
  readonly weeklyLimitMicros: number | null;
  readonly remainingPercent: number | null;
  readonly summary: string | null;
  readonly resetsAt: string | null;
  readonly plan: string | null;
}

export type InkCloudStatusKind =
  | "ready"
  | "signed-out"
  | "unauthorized"
  | "unreachable"
  | "not-configured"
  | "error";

/** `GET /api/ink/cloud/status`: the host's Ink Cloud link as this viewer sees it. */
export interface InkCloudStatusPayload {
  readonly configured: boolean;
  readonly authenticated: boolean;
  readonly authSource: "token" | "api-key" | "none";
  readonly reachable: boolean;
  readonly endpoint: string | null;
  readonly status: InkCloudStatusKind;
  readonly commands: readonly string[];
  readonly electronicsAvailable: boolean;
  readonly balance: InkCloudBalance | null;
  readonly latencyMs: number | null;
  readonly error: string | null;
}

/**
 * Asks the selected host for its Ink Cloud status, using the viewer’s account on personal hosts.
 * Null when the host cannot answer (an older server without the route, or the host is offline).
 */
export async function fetchInkCloudStatus(
  target?: InkApiTarget | null,
): Promise<InkCloudStatusPayload | null> {
  try {
    const response = await inkJsonRequest("/api/ink/cloud/status", undefined, target, {
      headers: await getInkCloudHeadersForHost(target),
    });
    const payload = response.body as InkCloudStatusPayload | null;
    return response.ok && typeof payload?.status === "string" ? payload : null;
  } catch {
    return null;
  }
}

export function formatDiagnosticsBundle(bundle: CombinedInkDiagnosticsBundle): string {
  return `${JSON.stringify(bundle, null, 2)}\n`;
}
