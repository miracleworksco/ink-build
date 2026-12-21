import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BoxIcon, ChevronDownIcon } from "lucide-react";
import { useEffect, type ComponentProps, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { INK_UI_FEATURES } from "../features";
import { IDLE_REQUIREMENTS, isInkBuildReady } from "../inkEvidence.logic";
import type { InkModelDetailsSections } from "../InkModelCard";
import { motionSpan } from "../inkMotion.logic";
import { activeOverlayIds, type InkFlowPresentation } from "../inkOverlays.logic";
import {
  engineStateBelongsToProject,
  hasRenderableScene,
  scopeCatalogToProject,
} from "../inkProjectsHome.logic";
import { useInkExportSync } from "../useInkExport";
import { useInkBomKey, useInkProcurementSync } from "../useInkProcurement";
import { useInkModelStudies } from "./overlayController";
import { engineModelName } from "./stageActions";
import { NO_OVERLAYS } from "./types";
import {
  enginePreviewsValues,
  modelCheckKey,
  selectManualJointsActive,
  selectParamsPreviewing,
  useInkViewerStore,
} from "./viewerStore";

/**
 * Main workspace pane wrapper so empty space passes pointer events to the 3D world in 3D mode.
 * Pages with no live stage behind them (Home, Welcome) always keep their own clicks.
 */
export function InkStagePane({ children }: { readonly children: ReactNode }) {
  const stageActive = useInkViewerStore((state) => state.open);
  const stageMounted = useInkViewerStore((state) => state.activeTarget !== null);
  if (!INK_UI_FEATURES.stageBackdrop) {
    return <>{children}</>;
  }
  return (
    <div
      className={cn(
        "relative z-10 flex min-h-0 min-w-0 flex-1 overflow-hidden bg-transparent",
        stageActive && stageMounted ? "pointer-events-none" : "pointer-events-auto",
      )}
    >
      {children}
    </div>
  );
}
/** Traveling chevron toggle pill that glides between topbar center and right above the composer. */
export function InkChatShadeToggle({
  minimized,
  bottomOffsetPx,
  isWorking,
  needsAttention,
  hasError,
  onToggle,
}: {
  readonly minimized: boolean;
  readonly bottomOffsetPx: number;
  readonly isWorking: boolean;
  readonly needsAttention: boolean;
  readonly hasError: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "viewer.toggle");
  const label = minimized ? gt`Show chat` : gt`Show 3D viewer`;

  return (
    <div
      className="pointer-events-none absolute inset-x-0 z-30"
      style={{
        top: "calc(-1 * (var(--workspace-topbar-height) + 1.75rem) / 2)",
        bottom: `${bottomOffsetPx}px`,
      }}
    >
      <div
        className="relative h-full w-full [[data-panel-animations=true]_&]:motion-safe:transition-[translate] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out"
        style={{
          translate: minimized ? "0 calc(100% - 1.75rem)" : "0 0px",
        }}
      >
        <div className="chat-composer-lane @container/shade flex w-full justify-center [-webkit-app-region:no-drag]">
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="sm-pill"
                variant="glass"
                className="pointer-events-auto max-w-full"
                data-ink-chat-toggle={minimized ? "minimized" : "open"}
                aria-label={label}
                onClick={onToggle}
              />
            }
            label={
              !shortcutLabel
                ? label
                : minimized
                  ? gt`Show chat (${{ shortcut: shortcutLabel }})`
                  : gt`Show 3D viewer (${{ shortcut: shortcutLabel }})`
            }
            side={minimized ? "top" : "bottom"}
          >
            {minimized ? (
              <ChevronDownIcon
                aria-hidden
                className="size-3.5 rotate-180 [[data-panel-animations=true]_&]:motion-safe:transition-[rotate] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out"
              />
            ) : (
              <BoxIcon aria-hidden className="size-3.5" />
            )}
            <span className="text-xs font-medium">{minimized ? gt`Chat` : gt`3D viewer`}</span>
            {shortcutLabel ? (
              <kbd
                aria-hidden
                className="rounded bg-foreground/5 px-1 font-mono text-2xs leading-4 text-foreground/80 @max-[14rem]/shade:hidden"
              >
                {shortcutLabel}
              </kbd>
            ) : null}
            {!minimized ? (
              <ChevronDownIcon
                aria-hidden
                className="size-3.5 opacity-70 [[data-panel-animations=true]_&]:motion-safe:transition-[rotate] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out"
              />
            ) : null}
            {minimized && hasError ? (
              <span className="text-xs font-medium text-destructive-foreground">· {gt`Error`}</span>
            ) : minimized && needsAttention ? (
              <span className="text-xs font-medium text-warning-foreground">
                · {gt`Needs input`}
              </span>
            ) : minimized && isWorking ? (
              <span className="text-xs text-muted-foreground">· {gt`Working`}</span>
            ) : null}
          </SharedTooltipTrigger>
        </div>
      </div>
    </div>
  );
}

/** Subscribes to "Ask about part" clicks from the 3D viewer and hands the part path to the composer. */
export function useInkPartMentionBridge(enabled: boolean, onInsert: (part: string) => void) {
  const pending = useInkViewerStore((store) => store.pendingPartPrompt);
  const clear = useInkViewerStore((store) => store.clearPendingPartPrompt);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hand off picked 3D part path from the viewer into the active composer
  useEffect(() => {
    if (!enabled || !pending) return;
    onInsert(pending.part);
    clear(pending.nonce);
  }, [clear, enabled, onInsert, pending]);
}

/** Subscribes to prompts the model card hands the chat (Ask bot) and gives them to the composer. */
export function useInkChatPromptBridge(
  enabled: boolean,
  onInsert: (text: string, checkReport?: string) => void,
) {
  const pending = useInkViewerStore((store) => store.pendingChatPrompt);
  const clear = useInkViewerStore((store) => store.clearPendingChatPrompt);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hand off a prompt from the model card into the active composer
  useEffect(() => {
    if (!enabled || !pending) return;
    onInsert(pending.text, pending.checkReport);
    clear(pending.nonce);
  }, [clear, enabled, onInsert, pending]);
}

const NO_FLOW_PRESENTATION: Readonly<Record<string, InkFlowPresentation>> = {};

/** What T3's Thread Details card needs to compose Ink's model sections above its own. */
export interface InkThreadDetailsSection {
  /** Changes whenever the sections' rows change, so the card measures its height again. */
  readonly contentKey: string;
  readonly props: ComponentProps<typeof InkModelDetailsSections>;
}

/**
 * Ink's model sections for T3's Thread Details card. Disabled, every selector reads a constant and
 * the procurement and export syncs see no revision, so plain T3 pays no renders or fetches.
 */
export function useInkThreadDetailsSection(
  enabled: boolean,
  threadRef: ScopedThreadRef,
  projectRoot: string | null,
): InkThreadDetailsSection | null {
  const gt = useGT();
  const engineState = useInkViewerStore((state) => (enabled ? state.engineState : null));
  const displayMass = useInkViewerStore((state) => (enabled ? state.displayMass : null));
  const scopedEngineState =
    projectRoot !== null && engineStateBelongsToProject(engineState, projectRoot)
      ? engineState
      : null;
  const overlaySelection = useInkViewerStore((state) => (enabled ? state.overlaySelection : null));
  const busyOverlayKey = useInkViewerStore((state) => (enabled ? state.busyOverlayKey : null));
  const flowPresentationByOverlay = useInkViewerStore((state) =>
    enabled ? state.flowPresentationByOverlay : NO_FLOW_PRESENTATION,
  );
  const actions = useInkViewerStore((state) => state.actions);
  const setFlowPresentation = useInkViewerStore((state) => state.setFlowPresentation);
  const askInChat = useInkViewerStore((state) => state.askInChat);
  const activeTarget = useInkViewerStore((state) => (enabled ? state.activeTarget : null));
  const openingModelPath = useInkViewerStore((state) => (enabled ? state.openingModelPath : null));
  const storedRequirements = useInkViewerStore((state) =>
    enabled ? state.requirements : IDLE_REQUIREMENTS,
  );
  const previewingValues = useInkViewerStore(
    (state) =>
      enabled && (enginePreviewsValues(state.engineState) || selectParamsPreviewing(state)),
  );
  const manualJointPoseActive = useInkViewerStore((state) =>
    enabled ? selectManualJointsActive(state) : false,
  );
  const stageOpen = useInkViewerStore((state) => enabled && state.open);
  const studies = useInkModelStudies(scopedEngineState?.fileAbs ?? null);
  const revision = enabled && !openingModelPath ? scopedEngineState?.bundleRevision : null;
  const buildReady = isInkBuildReady(scopedEngineState);
  useInkProcurementSync(INK_UI_FEATURES.procurement && buildReady ? revision : null, activeTarget);
  useInkExportSync(revision, activeTarget);
  const bomKey = useInkBomKey(enabled);
  if (!enabled) return null;

  const motionRange =
    buildReady && !openingModelPath ? motionSpan(scopedEngineState, projectRoot) : null;
  const checks = scopedEngineState?.checks ?? [];
  const checksState = scopedEngineState?.checksState;
  const modelBuilding =
    Boolean(openingModelPath) ||
    scopedEngineState?.build?.state === "building" ||
    scopedEngineState?.refining === true;
  const checksMeta = scopedEngineState?.checksMeta ?? null;
  const declaredRequirements = scopedEngineState?.declaredRequirements;
  // An answer for any other scene (an edit, failed rebuild or switch since) reads as never run.
  const requirements =
    buildReady && storedRequirements.modelKey === modelCheckKey(engineState, openingModelPath)
      ? storedRequirements
      : IDLE_REQUIREMENTS;
  const mass = scopedEngineState && !openingModelPath ? displayMass : null;
  const overlays = scopedEngineState?.overlays ?? NO_OVERLAYS;
  const modelName = hasRenderableScene(scopedEngineState)
    ? engineModelName(scopedEngineState)
    : null;
  return {
    contentKey: `ink:${modelName ?? ""}:${checks.length}:${checksState ?? ""}:${modelBuilding}:${mass?.grams ?? ""}:${mass?.unweighed ?? ""}:${bomKey}:${overlays.length}:${studies.length}:${declaredRequirements?.length ?? 0}:${checksMeta?.stopped ?? ""}:${checksMeta?.notChecked.length ?? 0}:${checksMeta?.coverageLine ?? ""}:${requirements.status}:${manualJointPoseActive}:${previewingValues}:${motionRange}`,
    props: {
      modelName,
      // The primary model the stage is auto-opening reads as chosen, never "Choose a model".
      activeModelPath: scopedEngineState?.fileAbs || scopedEngineState?.file || openingModelPath,
      catalog: scopeCatalogToProject(scopedEngineState?.catalog ?? [], projectRoot),
      onOpenModel: actions.openModel,
      checks,
      ...(checksState ? { checksState } : {}),
      modelBuilding,
      checksMeta,
      ...(declaredRequirements ? { declaredRequirements } : {}),
      requirements,
      onRunRequirements: actions.runRequirements,
      onFocusRequirement: actions.focusRequirement,
      showMotionControls: stageOpen && modelName !== null && !openingModelPath,
      motionRange,
      manualJointPoseActive,
      previewingValues,
      mass,
      ...(INK_UI_FEATURES.procurement
        ? { onOpenParts: () => useRightPanelStore.getState().open(threadRef, "parts") }
        : {}),
      onFocusCheck: actions.focusCheck,
      onAskBot: (report) =>
        askInChat(gt`Fix the issues in the model checks, then rebuild and check again.`, report),
      overlays,
      studies,
      activeOverlayIds: activeOverlayIds(overlays, overlaySelection),
      busyOverlayKey,
      flowPresentationByOverlay,
      onSelectOverlay: actions.selectOverlay,
      onSetFlowPresentation: setFlowPresentation,
      onFocusWitness: actions.focusWitness,
    },
  };
}
