import { create } from "zustand";

import {
  formatInkError,
  inkAnswerError,
  inkJsonRequest,
  resolveInkAssetUrl,
  sameInkApiTarget,
  type InkApiTarget,
} from "./inkApi";
import { isInkBuildReady } from "./inkEvidence.logic";
import { modelNameFromFile } from "./inkProjectsHome.logic";
import { downloadUrl } from "./inkBuyHelpers";
import { useInkRevisionSync, type InkRevisionSync } from "./useInkProcurement";
import {
  decodeExportOptions,
  decodeExportResult,
  primaryExportFile,
  type InkDrawingChoice,
  type InkExportKind,
  type InkExportOptions,
  type InkExportResult,
} from "./inkExport.logic";
import type { InkEngineStateSummary } from "./viewer/types";
import { useInkViewerStore } from "./viewer/viewerStore";

export type InkExportOptionsState =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly previous: InkExportOptions | null }
  | { readonly status: "ready"; readonly value: InkExportOptions }
  | { readonly status: "error"; readonly error: string };

export type InkExportRun = { readonly choice?: InkDrawingChoice } & (
  | { readonly status: "running" }
  | {
      readonly status: "done";
      readonly result: InkExportResult;
      /** Format label captured when the run started, for fallback display if options fail to reload. */
      readonly label?: string;
    }
  | {
      readonly status: "failed";
      readonly error: string;
      /** The CLI refused this geometry, so retrying cannot help but changing the model can. */
      readonly refused?: boolean;
      /** The model this export ran against, captured at start so stale options never misname it. */
      readonly modelName?: string | null;
      /** Format label and extension captured at start, for fallback display and bot prompts. */
      readonly label?: string;
      readonly format?: string;
    }
);

interface LiveEngineModel {
  readonly instanceId: string | null;
  readonly target: string | null;
  readonly fileAbs: string | null;
  readonly file: string | null;
  readonly modelName: string | null;
  readonly bundleRevision: number | null;
  /** The engine's hash of the shown sources; null while building and on older engines. */
  readonly sourceFingerprint: string | null;
}

function readLiveEngineModel(): LiveEngineModel {
  const engineState = useInkViewerStore.getState().engineState;
  const file = engineState?.file || engineState?.fileAbs;
  return {
    instanceId: engineState?.instanceId ?? null,
    target: engineState?.target ?? null,
    fileAbs: engineState?.fileAbs ?? null,
    file: engineState?.file ?? null,
    modelName: engineState?.modelName?.trim() || (file ? modelNameFromFile(file) : null),
    bundleRevision:
      typeof engineState?.bundleRevision === "number" ? engineState.bundleRevision : null,
    sourceFingerprint: engineState?.sourceFingerprint || null,
  };
}

function sameLiveEngineModel(a: LiveEngineModel, b: LiveEngineModel): boolean {
  return (
    a.instanceId === b.instanceId &&
    a.target === b.target &&
    a.fileAbs === b.fileAbs &&
    a.file === b.file &&
    a.bundleRevision === b.bundleRevision
  );
}

/** The project, engine model identity, and monotonic scope generation an export ran against. */
export interface InkExportScope {
  readonly generation: number;
  readonly target: InkApiTarget | null;
  readonly revision: number | null;
  readonly live: LiveEngineModel;
}

/** How one export call ended, tied to the scope it started in. */
export type InkExportOutcome =
  | { readonly status: "done"; readonly result: InkExportResult; readonly scope: InkExportScope }
  | {
      readonly status: "failed";
      readonly error: string;
      readonly refused?: boolean;
      readonly scope: InkExportScope;
    }
  /** Blocked, already running, or superseded by a retry for the same file. */
  | { readonly status: "skipped" };

interface InkExportStore {
  readonly target: InkApiTarget | null;
  readonly revision: number | null;
  /** Bumped on every project, model, or revision change so A → B → A never matches an old scope. */
  readonly scopeGeneration: number;
  readonly options: InkExportOptionsState;
  /** The latest run of each format for this model revision. */
  readonly runs: Partial<Record<InkExportKind, InkExportRun>>;
  readonly setTarget: (target: InkApiTarget | null) => void;
  readonly setRevision: (revision: number | null) => void;
  readonly loadOptions: () => Promise<void>;
  /**
   * Exports one format and, once it is written, downloads its primary file unless the project or
   * model changed meanwhile.
   */
  readonly run: (kind: InkExportKind, choice?: InkDrawingChoice) => Promise<InkExportOutcome>;
}

/** A failed or unfinished rebuild can still display the last good bundle. */
export function exportBlocked(state: InkEngineStateSummary | null) {
  return state !== null && !isInkBuildReady(state);
}

let optionsSeq = 0;
// Reopening a model and retrying can join the original job on the server.
// Only the newest caller should announce its result.
const pendingExports = new Map<string, InkExportScope>();

export const useInkExportStore = create<InkExportStore>((set, get) => ({
  target: null,
  revision: null,
  scopeGeneration: 0,
  options: { status: "idle" },
  runs: {},

  setTarget: (target) => {
    if (sameInkApiTarget(get().target, target)) return;
    optionsSeq += 1;
    set((state) => ({
      target,
      revision: null,
      scopeGeneration: state.scopeGeneration + 1,
      options: { status: "idle" },
      runs: {},
    }));
  },

  setRevision: (revision) => {
    if (get().revision === revision) return;
    // A run started on the replacement can already be in flight when its timer fires.
    if (get().revision === null && revision === readLiveEngineModel().bundleRevision) {
      set({ revision });
    } else {
      set((state) => ({ revision, scopeGeneration: state.scopeGeneration + 1, runs: {} }));
    }
    void get().loadOptions();
  },

  loadOptions: async () => {
    if (useInkViewerStore.getState().openingModelPath) return;
    const seq = ++optionsSeq;
    set({ options: { status: "loading", previous: exportOptionsOf(get().options) } });
    try {
      const answer = await inkJsonRequest("/api/ink/export/options", undefined, get().target, {
        timeoutMs: 45_000,
      });
      if (seq !== optionsSeq) return;
      const value = answer.ok ? decodeExportOptions(answer.body) : null;
      set({
        options: value
          ? { status: "ready", value }
          : { status: "error", error: inkAnswerError(answer) },
      });
    } catch (error) {
      if (seq === optionsSeq) set({ options: { status: "error", error: formatInkError(error) } });
    }
  },

  run: async (kind, choice) => {
    const { openingModelPath, engineState } = useInkViewerStore.getState();
    if (openingModelPath || exportBlocked(engineState) || get().runs[kind]?.status === "running") {
      return { status: "skipped" };
    }
    const currentScope = (): InkExportScope => ({
      generation: get().scopeGeneration,
      target: get().target,
      revision: get().revision,
      live: readLiveEngineModel(),
    });
    const scope = currentScope();
    const startedOption =
      exportOptionsOf(get().options)?.options.find((option) => option.id === kind) ?? null;
    const settle = (next: InkExportRun, forScope = scope) => {
      if (!isCurrentExportScope(forScope)) return;
      set((state) => ({ runs: { ...state.runs, [kind]: choice ? { ...next, choice } : next } }));
    };
    settle({ status: "running" });
    const key = [
      scope.target?.environmentId,
      scope.target?.projectId,
      scope.live.fileAbs ?? scope.live.file,
      kind,
    ].join("\0");
    pendingExports.set(key, scope);
    try {
      const expectedRevision = scope.live.bundleRevision ?? scope.revision;
      const payload: Record<string, unknown> = { kind };
      if (choice) payload.projection = choice.projection;
      if (scope.live.fileAbs) {
        payload.expectedFileAbs = scope.live.fileAbs;
        payload.expectedTarget = scope.live.target;
        payload.expectedInstanceId = scope.live.instanceId;
        payload.expectedSourceFingerprint = scope.live.sourceFingerprint;
      }
      if (expectedRevision !== null) payload.expectedRevision = expectedRevision;
      const answer = await inkJsonRequest("/api/ink/export/run", payload, scope.target, {
        // Longer than the server gives the export itself: for STEP, an exact try and then a fitted one.
        timeoutMs: kind === "step" ? 960_000 : 300_000,
      });
      if (pendingExports.get(key) !== scope) return { status: "skipped" };
      const result = answer.ok ? decodeExportResult(answer.body, choice) : null;
      if (!result) {
        const error = inkAnswerError(answer);
        const failed: Extract<InkExportRun, { status: "failed" }> = {
          status: "failed",
          error,
          ...(answer.body?.refused === true ? { refused: true } : {}),
          ...(scope.live.modelName ? { modelName: scope.live.modelName } : {}),
          ...(startedOption ? { label: startedOption.label, format: startedOption.format } : {}),
        };
        // Undo can restore the requested model under a newer revision. Attach
        // Retry to that revision so both the open menu and the toast can use it.
        const viewer = useInkViewerStore.getState();
        const retryScope =
          (kind === "drawing" || answer.status === 409) &&
          !failed.refused &&
          !viewer.openingModelPath &&
          !exportBlocked(viewer.engineState) &&
          showsExportedSources(scope)
            ? currentScope()
            : scope;
        settle(failed, retryScope);
        return { ...failed, scope: retryScope };
      }
      settle({
        status: "done",
        result,
        ...(startedOption ? { label: startedOption.label } : {}),
      });
      const file = primaryExportFile(result);
      if (file && isCurrentExportScope(scope)) {
        const resolved = resolveInkAssetUrl(scope.target?.environmentId, file.downloadUrl);
        if (resolved) downloadUrl(resolved, file.name);
      }
      return { status: "done", result, scope };
    } catch (error) {
      const message = formatInkError(error);
      settle({ status: "failed", error: message });
      return { status: "failed", error: message, scope };
    } finally {
      if (pendingExports.get(key) === scope) pendingExports.delete(key);
    }
  },
}));

// Invalidate as soon as a pick starts, even if it fails or returns to the same revision.
// Engine-driven switches can also arrive without a pick.
useInkViewerStore.subscribe((next, previous) => {
  const before = previous.engineState;
  const after = next.engineState;
  if (
    next.openingModelPath === previous.openingModelPath &&
    before?.instanceId === after?.instanceId &&
    before?.fileAbs === after?.fileAbs &&
    before?.file === after?.file &&
    before?.target === after?.target &&
    before?.sourceFingerprint === after?.sourceFingerprint &&
    exportBlocked(before) === exportBlocked(after) &&
    before?.bundleRevision === after?.bundleRevision
  ) {
    return;
  }

  optionsSeq += 1;
  useInkExportStore.setState((state) => {
    // Only the bench formats can carry over to another open file on the same engine.
    const formats =
      !next.openingModelPath &&
      (after?.fileAbs || after?.file) &&
      before?.instanceId === after.instanceId
        ? exportOptionsOf(state.options)
        : null;
    return {
      scopeGeneration: state.scopeGeneration + 1,
      revision: null,
      runs: {},
      options: formats?.hasModel
        ? { status: "loading", previous: { ...formats, modelName: null, artifacts: [] } }
        : { status: "idle" },
    };
  });
});

/** True while the export store and live engine remain on the exact scope `scope` started in. */
export function isCurrentExportScope(scope: InkExportScope): boolean {
  const store = useInkExportStore.getState();
  return (
    store.scopeGeneration === scope.generation &&
    sameInkApiTarget(store.target, scope.target) &&
    (store.revision === scope.revision || store.revision === scope.live.bundleRevision) &&
    sameLiveEngineModel(readLiveEngineModel(), scope.live)
  );
}

/**
 * True when the engine shows the very sources `scope` exported, even under a newer revision:
 * reopening the project from Home shows the same model again. The saved file is then current.
 */
export function showsExportedSources(scope: InkExportScope): boolean {
  const live = readLiveEngineModel();
  return (
    sameInkApiTarget(useInkExportStore.getState().target, scope.target) &&
    live.target === scope.live.target &&
    scope.live.sourceFingerprint !== null &&
    live.sourceFingerprint === scope.live.sourceFingerprint &&
    live.fileAbs === scope.live.fileAbs
  );
}

/** Calls `listener` whenever the export scope or live engine model changes. */
export function subscribeExportScopeChange(listener: () => void): () => void {
  const unsubExport = useInkExportStore.subscribe(listener);
  const unsubViewer = useInkViewerStore.subscribe(listener);
  return () => {
    unsubExport();
    unsubViewer();
  };
}

/** The options last loaded, kept on screen while a refresh is in flight. */
export function exportOptionsOf(state: InkExportOptionsState): InkExportOptions | null {
  if (state.status === "ready") return state.value;
  if (state.status === "loading") return state.previous;
  return null;
}

const EXPORT_SYNC: InkRevisionSync = {
  read: () => useInkExportStore.getState(),
  refresh: () => void useInkExportStore.getState().loadOptions(),
};

/**
 * Keeps the export options in step with the open model and My Bench: reloads after the model's
 * revision settles and on window focus, so a printer added in Settings shows up right away.
 */
export function useInkExportSync(
  bundleRevision: number | null | undefined,
  target?: InkApiTarget | null,
): void {
  const needsSync = useInkExportStore((state) => state.revision !== (bundleRevision ?? null));
  useInkRevisionSync(EXPORT_SYNC, bundleRevision, target, needsSync);
}
