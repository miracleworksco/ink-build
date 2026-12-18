import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { AdvancedSettings } from "../components/settings/AdvancedSettings";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { useOptionalSettingsScope } from "../components/settings/SettingsScopeContext";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { RefreshIcon } from "../components/ui/refresh-icon";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { inkFetch } from "./inkApi";
import { InkErrorDetail } from "./InkErrorDetail";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import {
  fetchCombinedDiagnostics,
  formatDiagnosticsBundle,
  type CombinedInkDiagnosticsBundle,
  type InkBuiltinMechanicalCapabilityId,
} from "./inkDiagnostics";

type Tone = "warn" | "fail";

const TONE_VARIANT = { warn: "warning", fail: "error" } as const;

function ToneBadge({ tone, children }: { readonly tone: Tone; readonly children: string }) {
  return (
    <Badge variant={TONE_VARIANT[tone]} size="sm">
      {children}
    </Badge>
  );
}

/** Runs one diagnostics request; an answer overtaken by a newer run, or by unmount, is dropped. */
function applyLatest(
  generation: { current: number },
  request: Promise<CombinedInkDiagnosticsBundle>,
  apply: (bundle: CombinedInkDiagnosticsBundle) => void,
  settle: () => void,
): Promise<void> {
  const id = ++generation.current;
  return request
    .then(
      (bundle) => {
        if (generation.current === id) apply(bundle);
      },
      () => undefined,
    )
    .finally(() => {
      if (generation.current === id) settle();
    });
}

/**
 * Settings → Maintenance → Ink engine: health of the selected environment's Ink engine and this
 * device's WebGPU viewport, with a secret-free bundle to copy for support.
 */
export function InkEngineSettingsSection() {
  const environmentId = useOptionalSettingsScope()?.target?.environmentId ?? null;
  return <EngineDiagnostics key={environmentId} environmentId={environmentId} />;
}

function EngineDiagnostics({ environmentId }: { readonly environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const [bundle, setBundle] = useState<CombinedInkDiagnosticsBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [restarting, setRestarting] = useState(false);
  const [restartFailed, setRestartFailed] = useState(false);
  const { copyToClipboard, isCopied, copyFailed } = useCopyToClipboard();
  const loadDiagnostics = () => fetchCombinedDiagnostics(8_000, { environmentId });
  const generation = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Runs the engine and `ink doctor` checks on the selected environment when the section mounts or the environment changes.
  useEffect(() => {
    void applyLatest(
      generation,
      fetchCombinedDiagnostics(8_000, { environmentId }),
      setBundle,
      () => setLoading(false),
    );
    return () => {
      generation.current += 1;
    };
  }, [environmentId]);

  function runChecks(): Promise<void> {
    setLoading(true);
    setRestartFailed(false);
    return applyLatest(generation, loadDiagnostics(), setBundle, () => setLoading(false));
  }

  async function handleRestartEngine() {
    const id = ++generation.current;
    setRestarting(true);
    setRestartFailed(false);
    const restarted = await inkFetch({ environmentId }, "/api/ink/restart", {
      method: "POST",
    }).then(
      (response) => response.ok,
      () => false,
    );
    if (generation.current !== id) return;
    setRestartFailed(!restarted);
    setLoading(true);
    await applyLatest(generation, loadDiagnostics(), setBundle, () => {
      setLoading(false);
      setRestarting(false);
    });
  }

  const server = bundle?.serverDiagnostics ?? null;
  const engine = server?.engine ?? null;
  const toolbelt = server?.toolbelt ?? null;
  const doctor = server?.doctor ?? null;
  const capabilities = server?.capabilities ?? null;
  const runtimeMode = engine?.runtimeMode ?? capabilities?.runtimeMode ?? null;
  const webgpu = bundle?.webgpu ?? null;

  const builtinLabels: Record<InkBuiltinMechanicalCapabilityId, string> = {
    verify: gt`Design checks`,
    bom: gt`Bill of materials`,
    buy: gt`Buying`,
    draw: gt`Drawings`,
    step: gt`STEP export`,
    parts: gt`Parts catalog`,
  };

  const engineDetails = engine
    ? [
        engine.version ? `v${engine.version}` : null,
        runtimeMode === "unified"
          ? gt`Unified binary`
          : runtimeMode === "separate"
            ? gt`Separate binaries`
            : null,
        engine.startupMs !== null ? gt`Started in ${{ ms: engine.startupMs }} ms` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const host = server?.server
    ? gt`${{ platform: server.server.platform }}/${{ arch: server.server.arch }} · Node ${{ version: server.server.nodeVersion }}`
    : null;
  const checks = doctor?.report?.checks ?? [];

  return (
    <SettingsSection
      id="ink-engine"
      title={gt`Ink engine`}
      headerAction={
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={loading || !bundle}
            onClick={() => bundle && copyToClipboard(formatDiagnosticsBundle(bundle))}
          >
            {isCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}
            {isCopied
              ? gt`Copied diagnostics`
              : copyFailed
                ? gt`Copy failed`
                : gt`Copy diagnostics`}
          </Button>
          <SharedTooltipTrigger
            label={gt`Re-run checks`}
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                disabled={loading || restarting}
                onClick={() => void runChecks()}
                aria-label={gt`Re-run checks`}
              >
                <RefreshIcon refreshing={loading} />
              </Button>
            }
          />
        </div>
      }
    >
      <SettingsRow
        title={gt`Engine`}
        description={
          !bundle
            ? gt`Running checks…`
            : (engineDetails ??
              (bundle.serverDiagnosticsError ? (
                <InkErrorDetail detail={bundle.serverDiagnosticsError}>
                  {gt`Couldn't read the engine's status from this host.`}
                </InkErrorDetail>
              ) : (
                gt`Engine not reported`
              )))
        }
        status={
          engine && !engine.available && (restartFailed || engine.lastError) ? (
            <span className="space-y-0.5">
              <span className="block text-destructive">
                {restartFailed ? gt`Couldn't restart the engine.` : gt`The engine didn't start.`}
              </span>
              {engine.lastErrorHint ? <span className="block">{engine.lastErrorHint}</span> : null}
            </span>
          ) : undefined
        }
        control={
          engine && !engine.available ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={restarting || loading}
                onClick={() => void handleRestartEngine()}
              >
                {restarting ? gt`Restarting…` : gt`Restart engine`}
              </Button>
              <ToneBadge tone={engine.bootState === "starting" ? "warn" : "fail"}>
                {engine.bootState === "starting" ? gt`Starting` : gt`Stopped`}
              </ToneBadge>
            </>
          ) : null
        }
      />

      {bundle ? (
        <SettingsRow
          title={gt`3D viewer`}
          description={
            webgpu?.adapterAvailable ? (
              [webgpu.vendor, webgpu.architecture, webgpu.description]
                .filter(Boolean)
                .join(" · ") || gt`Hardware adapter active`
            ) : webgpu?.error ? (
              <InkErrorDetail detail={webgpu.error}>
                {gt`WebGPU isn't available in this browser.`}
              </InkErrorDetail>
            ) : (
              gt`WebGPU adapter not detected`
            )
          }
          control={
            webgpu?.adapterAvailable ? null : (
              <ToneBadge tone="fail">
                {webgpu?.timedOut ? gt`Timed out` : gt`Unavailable`}
              </ToneBadge>
            )
          }
        />
      ) : null}

      {capabilities ? (
        <SettingsRow
          title={gt`Capabilities`}
          description={
            capabilities.builtinMechanical.length > 0
              ? capabilities.builtinMechanical
                  .map((capability) =>
                    capability.available
                      ? builtinLabels[capability.id]
                      : gt`${{ capability: builtinLabels[capability.id] }} (missing)`,
                  )
                  .join(" · ")
              : null
          }
        >
          {capabilities.externalPlugins.length > 0 ? (
            <ul className="space-y-1.5 pt-1 pb-2.5 text-xs">
              {capabilities.externalPlugins.map((plugin) => {
                const installHint = plugin.status === "local" ? null : (plugin.installHint ?? null);
                return (
                  <li key={plugin.id} className="flex items-start justify-between gap-3">
                    <span className="min-w-0 truncate text-foreground">{plugin.name}</span>
                    <span className="flex shrink-0 flex-col items-end gap-0.5 text-end text-muted-foreground">
                      {installHint ? (
                        <details>
                          <summary className="cursor-pointer">{gt`Optional · Install locally`}</summary>
                          <code className="font-mono text-2xs">{installHint}</code>
                        </details>
                      ) : plugin.status !== "local" ? (
                        gt`Optional · Install locally`
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </SettingsRow>
      ) : null}

      {bundle && (checks.length > 0 || doctor?.error || toolbelt || host || engine) ? (
        <AdvancedSettings
          targetIds={[]}
          label={
            checks.length > 0 ? gt`Details and ${{ count: checks.length }} checks` : gt`Details`
          }
        >
          {host || engine?.binaryPath || toolbelt ? (
            <SettingsRow
              title={gt`Setup`}
              description={[
                host,
                engine?.binaryPath,
                toolbelt
                  ? [
                      toolbelt.inkBin ? gt`Ink CLI found` : gt`Ink CLI missing`,
                      gt`Plugins: ${{ count: toolbelt.pluginCount }}`,
                      toolbelt.inkPath ? gt`Catalog configured` : gt`Catalog not set`,
                      toolbelt.skillPath ? gt`Skill found` : gt`Skill missing`,
                    ].join(" · ")
                  : null,
              ]
                .filter(Boolean)
                .join("\n")}
              className="[&_p]:whitespace-pre-line [&_p]:break-all"
            />
          ) : null}
          {checks.map((check) => (
            <SettingsRow
              key={check.id}
              title={check.name}
              description={check.summary}
              status={check.fix ? gt`Fix: ${{ fix: check.fix }}` : undefined}
              control={
                check.status === "pass" ? null : (
                  <ToneBadge tone={check.status}>
                    {check.status === "warn" ? gt`Warning` : gt`Fail`}
                  </ToneBadge>
                )
              }
            />
          ))}
          {engine?.lastError ? (
            <SettingsRow
              title={gt`Last engine error`}
              description={engine.lastError}
              className="[&_p]:break-all"
            />
          ) : null}
          {doctor?.error ? <SettingsRow title={gt`ink doctor`} description={doctor.error} /> : null}
          {engine && engine.stderrTail.length > 0 ? (
            <SettingsRow title={gt`Engine log`}>
              <pre className="mb-2.5 max-h-40 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-2xs leading-relaxed text-foreground">
                {engine.stderrTail.join("\n")}
              </pre>
            </SettingsRow>
          ) : null}
        </AdvancedSettings>
      ) : null}
    </SettingsSection>
  );
}
