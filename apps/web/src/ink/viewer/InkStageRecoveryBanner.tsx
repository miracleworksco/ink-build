import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { DESKTOP_DOWNLOAD_URL } from "../../branding";
import { isElectron } from "../../env";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { INK_INSET_FOCUS_RING } from "../inkFocus";
import { inkFetch } from "../inkApi";
import { fetchCombinedDiagnostics, formatDiagnosticsBundle } from "../inkDiagnostics";
import type { StageError, ViewportRecoveryNotice } from "./types";
import { useInkViewerStore } from "./viewerStore";

/** Failures a fresh attempt can fix: reload the scene, or re-boot the 3D viewer. */
const RETRYABLE_STAGE_ERRORS: ReadonlySet<StageError["kind"]> = new Set(["bundle", "webgpu"]);

/**
 * Engine or WebGPU trouble above the stage: a recovery notice (engine start, Retry, Copy
 * diagnostics) wins over a stage error. Shown in both chat and the viewer so failures never look
 * silently black. Every state is a short title and one next step; raw text stays secondary.
 */
export function InkStageRecoveryBanner({
  covered,
  recoveryNotice,
  stageError,
  hasVisibleScene = false,
  onDismissNotice,
  onDismissError,
  onRetryViewport,
  onRetryError,
  desktop = isElectron,
}: {
  readonly covered: boolean;
  readonly recoveryNotice: ViewportRecoveryNotice | null;
  readonly hasVisibleScene?: boolean;
  readonly stageError: StageError | null;
  readonly onDismissNotice: () => void;
  readonly onDismissError: () => void;
  readonly onRetryViewport: () => void;
  readonly onRetryError: () => void;
  /** The desktop app ships its engine: a missing one is reinstalled, not fetched. */
  readonly desktop?: boolean;
}) {
  if (covered) return null;
  if (recoveryNotice?.kind === "engine_starting") {
    return <WaitCard title={recoveryNotice.title} detail={recoveryNotice.detail} />;
  }
  if (recoveryNotice) {
    return (
      <RecoveryNoticeCard
        desktop={desktop}
        notice={recoveryNotice}
        onDismiss={onDismissNotice}
        onRetryViewport={onRetryViewport}
      />
    );
  }
  if (!stageError) return null;
  if (stageError.kind === "build") {
    return (
      <BuildStatus
        key={JSON.stringify([stageError.modelPath, stageError.title, stageError.detail])}
        error={stageError}
        hasVisibleScene={hasVisibleScene}
        onDismiss={onDismissError}
        onRetry={onRetryError}
      />
    );
  }
  return <StageErrorCard error={stageError} onDismiss={onDismissError} onRetry={onRetryError} />;
}

/** Edits often pass through invalid syntax. Only show the diagnostic on request. */
function BuildStatus({
  hasVisibleScene,
  ...props
}: React.ComponentProps<typeof StageErrorCard> & { readonly hasVisibleScene: boolean }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  // Closing the details must not leave an earlier drawing looking current.
  if (expanded) {
    return (
      <StageErrorCard
        {...props}
        onDismiss={() => {
          setExpanded(false);
          props.onDismiss();
        }}
      />
    );
  }
  return (
    <button
      type="button"
      className={`surface-glass pointer-events-auto max-w-full cursor-pointer rounded-md px-2 py-1 text-xs wrap-anywhere text-foreground/80 hover:text-foreground ${INK_INSET_FOCUS_RING}`}
      onClick={() => setExpanded(true)}
    >
      {!hasVisibleScene
        ? gt`Model unavailable`
        : props.error.drawing === "saved"
          ? gt`Saved drawing · view only`
          : props.error.drawing === "built"
            ? gt`Showing last good version`
            : props.error.title}
    </button>
  );
}

/** What is shown stays usable, but may be old: a word above it, till the engine is heard again. */
export function InkContactLostCard({ hasVisibleScene }: { readonly hasVisibleScene: boolean }) {
  const gt = useGT();
  return (
    <WaitCard
      title={gt`Lost contact with the engine, trying again`}
      detail={hasVisibleScene ? gt`This picture may be out of date.` : null}
    />
  );
}

/** The engine is starting, or being called again: a quiet state with nothing to press. */
function WaitCard({ title, detail }: { readonly title: string; readonly detail: string | null }) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-ink-engine-starting="true"
      className="dropdown-glass pointer-events-auto flex w-full max-w-md items-start gap-2.5 rounded-xl px-4 py-2.5 text-sm text-foreground shadow-lg"
    >
      <Spinner size="md" tone="muted" aria-hidden className="mt-0.5 shrink-0" />
      <div className="min-w-0 space-y-0.5 wrap-anywhere">
        <p className="font-medium leading-snug">{title}</p>
        {detail ? <p className="text-xs leading-relaxed text-muted-foreground">{detail}</p> : null}
      </div>
    </div>
  );
}

/**
 * The prompt Ask bot to fix hands the chat, so the compiler error never needs copying. It is sent
 * to an agent, so it stays English like every agent prompt.
 */
function buildFixPrompt(error: Pick<StageError, "detail" | "modelName">): string {
  const subject = error.modelName ? `${error.modelName} fails` : "The model fails";
  const detail = error.detail?.trim();
  if (!detail) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- prompts sent to an agent stay English
    return `${subject} to build. Find out why and fix it so it builds again.`;
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- prompts sent to an agent stay English
  return `${subject} to build. Fix the error below so it builds again.\n\n${detail}`;
}

/** Keep directories out of the two-line preview. Copy and Ask use the original diagnostic. */
function buildErrorPreview(detail: string): string {
  return detail.replace(
    /^([ \t]*(?:error:[ \t]+)?)(?:[a-z]:)?[\\/][^:\r\n]*[\\/]([^\\/:\r\n]+\.ink:\d+)(?=:|$)/gim,
    "$1$2",
  );
}

// Expanding a build replaces its trigger. Keep keyboard focus inside the new card.
function focusDismiss(button: HTMLButtonElement | null) {
  button?.focus({ preventScroll: true });
}

function StageErrorCard({
  error,
  onDismiss,
  onRetry,
}: {
  readonly error: StageError;
  readonly onDismiss: () => void;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const askInChat = useInkViewerStore((state) => state.askInChat);
  const { copyToClipboard, isCopied, copyFailed } = useCopyToClipboard();
  const detail = error.detail?.trim() || null;
  const retryable = RETRYABLE_STAGE_ERRORS.has(error.kind);
  const hasActions = error.kind === "build" || retryable || detail !== null;

  return (
    <div
      role="alert"
      data-ink-stage-error={error.kind}
      className="dropdown-glass pointer-events-auto flex w-full max-w-md flex-col gap-2 rounded-xl px-3 sm:px-4 py-2.5 text-sm text-foreground shadow-lg"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 space-y-0.5 py-0.5 wrap-anywhere">
          <p className="font-medium leading-snug text-balance">
            {error.drawing === "saved" ? gt`Saved drawing · view only` : error.title}
          </p>
          {error.drawing === "saved" ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {gt`Ink couldn’t rebuild this model. Checks and ordering are paused.`}
            </p>
          ) : detail ? (
            <p
              data-ink-stage-error-detail="true"
              className="line-clamp-2 text-xs leading-relaxed whitespace-pre-line text-muted-foreground"
            >
              {error.kind === "build" ? buildErrorPreview(detail) : detail}
            </p>
          ) : null}
        </div>
        <Button
          ref={error.kind === "build" ? focusDismiss : undefined}
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss error`}
          onClick={onDismiss}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
      {hasActions ? (
        <div className="flex flex-wrap items-center gap-2 *:max-w-full *:wrap-anywhere">
          {error.kind === "build" ? (
            <Button
              type="button"
              size="xs-multiline"
              variant="secondary"
              onClick={() => askInChat(buildFixPrompt(error))}
            >
              <MessageSquareIcon className="size-3" />
              <span>{gt`Ask bot to fix`}</span>
            </Button>
          ) : null}
          {retryable ? (
            <Button type="button" size="xs-multiline" variant="secondary" onClick={onRetry}>
              <RefreshCwIcon className="size-3" />
              <span>{gt`Retry`}</span>
            </Button>
          ) : null}
          {detail ? (
            <Button
              type="button"
              size="xs-multiline"
              variant="ghost"
              onClick={() => copyToClipboard(detail, undefined)}
            >
              {isCopied ? (
                <CheckIcon className="size-3 text-success" />
              ) : (
                <CopyIcon className="size-3" />
              )}
              <span>{isCopied ? gt`Copied` : copyFailed ? gt`Copy failed` : gt`Copy details`}</span>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function RecoveryNoticeCard({
  desktop,
  notice,
  onDismiss,
  onRetryViewport,
}: {
  readonly desktop: boolean;
  readonly notice: ViewportRecoveryNotice;
  readonly onDismiss: () => void;
  readonly onRetryViewport: () => void;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied, copyFailed } = useCopyToClipboard();
  const [busy, setBusy] = useState(false);
  const retry = () => {
    setBusy(true);
    const target = useInkViewerStore.getState().activeTarget;
    // An engine that failed (or stalled) restarts first; a WebGPU failure only re-boots the viewport.
    const run =
      notice.kind === "engine_error"
        ? inkFetch(target, "/api/ink/restart", { method: "POST" })
            .then(async (response) => {
              if (!response.ok) return;
              const body = (await response.json().catch(() => null)) as {
                readonly available?: boolean;
              } | null;
              if (body && body.available === false) return;
              onRetryViewport();
            })
            .catch(() => undefined)
        : Promise.resolve().then(onRetryViewport);
    void run.finally(() => setBusy(false));
  };

  const copyDiagnostics = async () => {
    const bundle = await fetchCombinedDiagnostics(8_000, useInkViewerStore.getState().activeTarget);
    copyToClipboard(formatDiagnosticsBundle(bundle));
  };

  return (
    <div
      role="status"
      className="dropdown-glass pointer-events-auto flex w-full max-w-lg flex-col gap-2 rounded-xl border border-warning/30 px-4 py-3 text-sm text-foreground shadow-lg"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
        <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
          <p className="font-medium leading-snug text-foreground">{notice.title}</p>
          <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
            {notice.detail}
          </p>
          {notice.hint ? (
            <p className="text-xs leading-relaxed text-foreground/80">{notice.hint}</p>
          ) : null}
        </div>
        <Button size="icon-xs" variant="ghost" aria-label={gt`Dismiss status`} onClick={onDismiss}>
          <XIcon className="size-3.5" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 *:max-w-full *:wrap-anywhere">
        {notice.kind === "engine_missing" ? (
          // Nothing here can start an engine this computer does not have.
          <Button
            size="xs-multiline"
            variant="secondary"
            render={<a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener" />}
          >
            <DownloadIcon className="size-3" />
            <span>{desktop ? gt`Reinstall Ink Build` : gt`Get Ink Build`}</span>
          </Button>
        ) : (
          <Button
            type="button"
            size="xs-multiline"
            variant="secondary"
            disabled={busy}
            onClick={retry}
          >
            {busy ? <Spinner size="xs" /> : <RefreshCwIcon className="size-3" />}
            <span>{busy ? gt`Retrying…` : gt`Retry`}</span>
          </Button>
        )}
        <Button type="button" size="xs-multiline" variant="outline" onClick={copyDiagnostics}>
          {isCopied ? (
            <CheckIcon className="size-3 text-success" />
          ) : (
            <CopyIcon className="size-3" />
          )}
          <span>
            {isCopied
              ? gt`Copied diagnostics`
              : copyFailed
                ? gt`Copy failed`
                : gt`Copy diagnostics`}
          </span>
        </Button>
      </div>
    </div>
  );
}
