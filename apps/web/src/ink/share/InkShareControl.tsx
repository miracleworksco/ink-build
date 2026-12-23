import { useGT } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  GlobeIcon,
  Share2Icon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useInkAccount } from "../../cloud/inkAccount";
import { hasInkAccountConfig } from "../../cloud/publicConfig";
import { useInkSignIn } from "../../components/account/useInkSignIn";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { openExternalUrl } from "../inkBuyHelpers";
import { engineModelName } from "../viewer/stageActions";
import { useInkViewerStore } from "../viewer/viewerStore";
import { InkPublishDialog } from "./InkPublishDialog";
import { updateInkShare, type InkShareResult, type ShareAction } from "./inkShareApi";

const COPIED_RESET_MS = 1800;

interface ShareError {
  readonly code: string | null;
  readonly message: string;
}

export function InkShareControl() {
  const [open, setOpen] = useState(false);
  // A link belongs to a model, even if a new revision finishes building during the upload.
  const modelKey = useInkViewerStore((state) =>
    [
      state.activeTarget?.environmentId,
      state.activeTarget?.projectId,
      state.engineState?.fileAbs || state.engineState?.file,
      state.resolvedTarget,
    ].join("\0"),
  );
  const activeTarget = useInkViewerStore((state) => state.activeTarget);
  const [publishing, setPublishing] = useState(false);
  return (
    <>
      <ModelShareControl
        key={modelKey}
        open={open}
        onOpenChange={setOpen}
        onPublish={() => {
          setOpen(false);
          setPublishing(true);
        }}
      />
      <InkPublishDialog
        target={activeTarget}
        open={publishing}
        onClose={() => setPublishing(false)}
      />
    </>
  );
}

function ModelShareControl({
  open,
  onOpenChange,
  onPublish,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPublish: () => void;
}) {
  const gt = useGT();
  const { isLoaded, isSignedIn } = useInkAccount();
  const { signIn, startingSignIn } = useInkSignIn();
  const canSignIn = hasInkAccountConfig();

  const activeTarget = useInkViewerStore((state) => state.activeTarget);
  const engineState = useInkViewerStore((state) => state.engineState);
  const modelName = engineModelName(engineState);

  const [pending, setPending] = useState<"create" | "remove" | null>(null);
  const creating = pending === "create";
  const removing = pending === "remove";
  const [currentShare, setCurrentShare] = useState<InkShareResult | null>(null);
  const [currentError, setCurrentError] = useState<ShareError | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel pending timers and in-flight upload on unmount.
  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      abortRef.current?.abort();
    },
    [],
  );

  const needsSignIn =
    // With no sign-in in this build, the host may still hold an API key: the server says if not.
    (canSignIn && isLoaded && !isSignedIn) ||
    currentError?.code === "signed-out" ||
    currentError?.code === "unauthorized";
  const signInExpired = currentError?.code === "unauthorized";
  const isCopied = currentShare !== null && copiedUrl === currentShare.url;

  const markCopied = (url: string) => {
    setCopiedUrl(url);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setCopiedUrl(null), COPIED_RESET_MS);
  };

  const copyShareUrl = (url: string, silentOnDenied = false) => {
    void writeTextToClipboard(url)
      .then((written) => {
        if (!written) throw new Error("Clipboard unavailable");
        markCopied(url);
        toastManager.add({
          type: "success",
          title: gt`Share link copied`,
          description: url,
        });
      })
      .catch(() => {
        if (silentOnDenied) return;
        toastManager.add({
          type: "error",
          title: gt`Couldn't copy link. Allow clipboard access and retry.`,
        });
      });
  };

  async function handleShare(action: ShareAction) {
    if (pending) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setPending("remove" in action ? "remove" : "create");
    setCurrentError(null);
    const outcome = await updateInkShare(activeTarget, controller.signal, action);
    if (controller.signal.aborted) return;
    setPending(null);
    if (!outcome.ok) {
      setCurrentError({ code: outcome.code, message: outcome.error });
    } else if ("share" in outcome) {
      setCurrentShare(outcome.share);
      copyShareUrl(outcome.share.url, true);
    } else {
      setCurrentShare((prev) => (prev?.id === outcome.removedId ? null : prev));
      setCopiedUrl(null);
      toastManager.add({ type: "success", title: gt`Share link removed` });
    }
  }

  const errorAlert = currentError ? (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive-foreground"
      data-ink-share-error=""
    >
      <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 wrap-anywhere">{currentError.message}</span>
    </div>
  ) : null;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="pointer-events-auto shrink-0 [-webkit-app-region:no-drag]"
                aria-label={gt`Share`}
                data-ink-share-trigger=""
              />
            }
          />
        }
        label={gt`Publish or share`}
        side="bottom"
      >
        {pending !== null ? (
          <Spinner size="sm" tone="muted" className="shrink-0" />
        ) : (
          <Share2Icon className="size-4" />
        )}
      </SharedTooltipTrigger>

      <PopoverPopup
        side="bottom"
        align="end"
        sideOffset={8}
        alignOffset={32}
        width="md"
        dynamicHeight
        data-ink-solid-surface=""
        aria-label={gt`Publish or share`}
      >
        <div className="space-y-3" data-ink-share-popover="">
          {needsSignIn ? null : (
            <div className="space-y-3 border-b border-border/60 pb-3">
              <div className="space-y-1">
                <h3 className="text-sm font-medium text-foreground">{gt`Publish project`}</h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {gt`Give the project its own page, with the 3D model, its files and every release. Others can open it in Ink Build.`}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                className="w-full"
                disabled={pending !== null}
                data-ink-publish=""
                onClick={onPublish}
              >
                <GlobeIcon className="size-3.5" aria-hidden />
                {gt`Publish…`}
              </Button>
            </div>
          )}
          <div className="space-y-0.5">
            <h3 className="text-sm font-medium text-foreground">
              {needsSignIn ? gt`Publish or share` : gt`Unlisted 3D link`}
            </h3>
            {modelName ? (
              <p className="truncate text-xs text-muted-foreground">{modelName}</p>
            ) : null}
          </div>

          {needsSignIn ? (
            <div className="space-y-3" data-ink-share-signed-out="">
              <p className="text-xs leading-relaxed text-muted-foreground">
                {signInExpired
                  ? gt`Your Ink Account sign-in expired. Sign in again to share.`
                  : gt`Sign in to your Ink Account to publish this project or create a 3D link`}
              </p>
              {canSignIn ? (
                <Button
                  type="button"
                  size="sm"
                  className="w-full"
                  disabled={startingSignIn}
                  data-ink-share-signin=""
                  onClick={signIn}
                >
                  {gt`Sign in`}
                </Button>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {gt`Ink Account sign-in is not configured in this build.`}
                </p>
              )}
            </div>
          ) : currentShare ? (
            <div className="space-y-2.5" data-ink-share-ready="">
              <div
                role="status"
                className="flex items-center gap-1.5 text-xs font-medium text-foreground"
              >
                <CheckIcon className="size-3.5 text-success" aria-hidden />
                <span>{gt`Interactive 3D link ready`}</span>
              </div>
              <SharedTooltipTrigger
                label={currentShare.url}
                render={
                  <div
                    className="select-all wrap-anywhere rounded-md border border-border/80 bg-muted/50 px-2.5 py-1.5 font-mono text-xs text-foreground"
                    data-ink-share-url=""
                  >
                    {currentShare.url}
                  </div>
                }
              />
              {errorAlert}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="flex-1"
                  disabled={removing}
                  data-ink-share-copy=""
                  onClick={() => copyShareUrl(currentShare.url)}
                >
                  {isCopied ? (
                    <CheckIcon className="size-3.5" aria-hidden />
                  ) : (
                    <CopyIcon className="size-3.5" aria-hidden />
                  )}
                  <span>{isCopied ? gt`Copied` : gt`Copy link`}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={removing}
                  data-ink-share-open=""
                  onClick={() => openExternalUrl(currentShare.url)}
                >
                  <ExternalLinkIcon className="size-3.5" aria-hidden />
                  <span>{gt`Open in browser`}</span>
                </Button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-destructive"
                  disabled={pending !== null}
                  data-ink-share-remove=""
                  onClick={() => void handleShare({ remove: currentShare.id })}
                >
                  <Trash2Icon className="size-3" aria-hidden />
                  <span>{removing ? gt`Removing…` : gt`Remove link`}</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={pending !== null}
                  data-ink-share-refresh=""
                  onClick={() => void handleShare({ create: modelName })}
                >
                  {creating ? gt`Updating…` : gt`Create new link`}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3" data-ink-share-idle="">
              <p className="text-xs leading-relaxed text-muted-foreground">
                {gt`A quick 3D view of this one model, without its files. Anyone with the link can orbit, section cut and inspect parts.`}
              </p>
              {errorAlert}
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="w-full"
                disabled={creating}
                data-ink-share-create=""
                onClick={() => void handleShare({ create: modelName })}
              >
                {creating ? (
                  <>
                    <Spinner size="sm" />
                    <span>{gt`Creating share link…`}</span>
                  </>
                ) : (
                  <>
                    <Share2Icon className="size-3.5" aria-hidden />
                    <span>{gt`Create share link`}</span>
                  </>
                )}
              </Button>
            </div>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
