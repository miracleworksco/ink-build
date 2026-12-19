import { msg } from "gt-react";
import { useEffect, useLayoutEffect } from "react";
import { useMobileSidebarSheetMounted } from "../components/ui/sidebar";
import { toastManager } from "../components/ui/toast";
import { m } from "../i18n/messages";
import { appendInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { fileContextReference } from "../lib/composerContextRecords";
import { releaseDraftAttachment } from "../lib/attachmentUploadQueue";
import { randomUUID } from "../lib/utils";
import { composerDraftContentChanged } from "../components/chat/composerSend.logic";
import type { useComposerSend } from "../components/chat/useComposerSend";
import {
  type ComposerThreadTarget,
  type ComposerThreadDraftState,
  composerTargetKey,
  useComposerDraftStore,
} from "../composerDraftStore";
import type { ComposerHandleRef } from "../composerHandleContext";
import { getInkStarterPrompts } from "./inkStarterPrompts";
import { useStableCallback } from "../hooks/useStableCallback";
import { captureInkMarkupAttachment, inkMarkupComposerImage } from "./inkMarkupCapture";
import { type InkMarkupAttachment, useInkMarkupStore } from "./inkMarkupStore";
import { promptWithSelectedPart, withSpatialContext } from "./inkMarkup.logic";
import { useInkChatPromptBridge, useInkPartMentionBridge } from "./viewer/InkStageChrome";
import { useInkViewerStore } from "./viewer/viewerStore";

// Only an untouched draft object owns an inserted request. Edits, clears and sends
// create a different draft, even if the user quotes the very same diagnostic later.
const beforeRepair = new WeakMap<ComposerThreadDraftState, string>();
// A saved draft keeps attachment IDs across reloads, even when the File is gone.
const CHECK_REPORT_ID = "ink-checks-";

type ComposerSend = ReturnType<typeof useComposerSend>["onSend"];

/**
 * Wires the 3D viewer into the chat composer: part mentions, Ask bot prompts and markup images land
 * in the draft, and sends carry what the open stage adds. Returns the composer's stable send.
 */
export function useInkComposer(input: {
  readonly enabled: boolean;
  readonly fileLimit: number | null;
  readonly composerRef: ComposerHandleRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly isEditingQueuedRun: boolean;
  readonly requestPending: boolean;
  readonly scheduleComposerFocus: () => void;
  readonly onSend: ComposerSend;
}): ComposerSend {
  const {
    enabled,
    composerRef,
    composerDraftTarget,
    isEditingQueuedRun,
    scheduleComposerFocus,
    onSend,
  } = input;

  /** Appends to the composer, or to its saved draft while the editor is not mounted. */
  const appendToComposer = (text: string) => {
    const inserted =
      composerRef.current?.insertTextAtEnd(text, { ensureLeadingBoundary: true }) ?? false;
    if (inserted) return;
    const drafts = useComposerDraftStore.getState();
    const existing = drafts.getComposerDraft(composerDraftTarget)?.prompt ?? "";
    const sep = existing.length > 0 && !/\s$/.test(existing) ? " " : "";
    drafts.setPrompt(composerDraftTarget, `${existing}${sep}${text}`);
  };

  const sidebarMounted = useMobileSidebarSheetMounted();
  const focusRequested = useInkViewerStore(
    (state) => enabled && state.pendingBotFocus === composerDraftTarget,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only the destination draft may take focus after New bot navigation
  useLayoutEffect(() => {
    if (!focusRequested || sidebarMounted) return;
    useInkViewerStore.setState({ pendingBotFocus: null });
    scheduleComposerFocus();
  }, [focusRequested, sidebarMounted, scheduleComposerFocus]);

  const targetKey = composerTargetKey(composerDraftTarget);
  const blocker = isEditingQueuedRun ? "edit" : input.requestPending ? "request" : null;
  const noticeId = blocker && `ink-composer-${blocker}-${targetKey}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the global toast when this composer no longer owns the blocked request
  useEffect(() => {
    if (!enabled || !noticeId) return;
    return () => toastManager.close(noticeId);
  }, [enabled, noticeId]);

  const canInsert = () => {
    if (!noticeId) return true;
    toastManager.add({
      id: noticeId,
      type: "info",
      title: isEditingQueuedRun
        ? m(msg("Finish editing the queued message, then try again."))
        : m(msg("Respond to the bot’s request first, then try again.")),
    });
    return false;
  };
  const insertPartMention = useStableCallback((part: string) => {
    if (!canInsert()) return;
    appendToComposer(`\`${part}\` `);
    scheduleComposerFocus();
  });
  useInkPartMentionBridge(enabled, insertPartMention);

  // Ask bot and starter suggestions share the composer in both views.
  const insertChatPrompt = useStableCallback((text: string, checkReport?: string) => {
    if (!canInsert()) return;
    const drafts = useComposerDraftStore.getState();
    const draft = drafts.getComposerDraft(composerDraftTarget);
    const current = composerRef.current?.getSendContext().prompt ?? draft?.prompt ?? "";
    const starters = getInkStarterPrompts();
    const starter = starters.some((s) => s.prompt === text);
    if (!starter) {
      const previous = checkReport
        ? draft?.files.findLast((file) => file.id.startsWith(CHECK_REPORT_ID))
        : undefined;
      const suffix = previous && appendInlineContextReference(text, fileContextReference(previous));
      const replacing = suffix && (current === suffix || current.endsWith(`\n\n${suffix}`));
      const original = replacing
        ? current.slice(0, -suffix.length - 2)
        : draft && draft.prompt === current
          ? beforeRepair.get(draft)
          : undefined;
      const prefix = original ?? current;
      const next = prefix ? `${prefix}\n\n${text}` : text;
      if (
        checkReport ||
        (next !== current &&
          (original !== undefined || (current !== text && !current.endsWith(`\n\n${text}`))))
      ) {
        if (previous && replacing) {
          releaseDraftAttachment(previous);
          drafts.removeFile(composerDraftTarget, previous.id);
        }
        drafts.setPrompt(composerDraftTarget, next);
        const report = checkReport
          ? new File([checkReport], "Model checks.txt", { type: "text/plain" })
          : undefined;
        if (report && input.fileLimit !== null && report.size <= input.fileLimit) {
          drafts.addFiles(
            composerDraftTarget,
            [
              {
                type: "file",
                id: CHECK_REPORT_ID + randomUUID(),
                name: report.name,
                mimeType: report.type,
                sizeBytes: report.size,
                file: report,
              },
            ],
            { appendReference: true, allowDuplicates: true },
          );
        }
        const updated = drafts.getComposerDraft(composerDraftTarget);
        const prompt = updated?.prompt ?? next;
        composerRef.current?.resetCursorState({ prompt, cursor: prompt.length });
        if (!report || !updated?.files.some((file) => file.file === report)) {
          if (report) {
            toastManager.add({
              type: "info",
              title: m(msg("Couldn’t attach the report. The bot can run the model checks again.")),
            });
          }
          if (updated?.prompt === next) beforeRepair.set(updated, prefix);
        }
      }
    } else if (!current.includes(text)) {
      if (starters.some((s) => s.prompt === current)) {
        drafts.setPrompt(composerDraftTarget, text);
        composerRef.current?.resetCursorState({ prompt: text, cursor: text.length });
      } else {
        appendToComposer(text);
      }
    }
    scheduleComposerFocus();
  });
  useInkChatPromptBridge(enabled, insertChatPrompt);

  const addMarkup = (attachment: InkMarkupAttachment) => {
    const image = inkMarkupComposerImage(attachment);
    if (!useComposerDraftStore.getState().addImages(composerDraftTarget, [image]).length) {
      toastManager.add({
        type: "error",
        title: m(
          msg("The draft rejected this attachment (duplicate or attachment limit reached)."),
        ),
        description: m(msg("Your marks are still in the viewer.")),
      });
      return null;
    }
    useInkMarkupStore.getState().reset();
    return image;
  };
  const attachMarkup = useStableCallback((attachment: InkMarkupAttachment) => {
    if (addMarkup(attachment)) scheduleComposerFocus();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a capture belongs to the composer and thread active when it started
  useLayoutEffect(() => {
    if (enabled) return useInkMarkupStore.getState().claimComposer(attachMarkup);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Switching threads retires captures even when the attach callback is stable.
  }, [enabled, targetKey, attachMarkup]);

  /**
   * Sends with what the open 3D viewer adds: live markup goes along as a composited image with its
   * context line, or else the part picked in 3D names what "this" means. Typed and dictated sends
   * both come through here.
   */
  const send: ComposerSend = async (e, dispatchMode, submissionIntent) => {
    let sendContext =
      enabled && !isEditingQueuedRun ? composerRef.current?.getSendContext() : undefined;
    if (!sendContext || sendContext.answeringPendingUserInput) {
      return onSend(e, dispatchMode, submissionIntent);
    }
    const markup = useInkMarkupStore.getState();
    const viewer = useInkViewerStore.getState();
    const selectedPart = viewer.open ? (viewer.selectedPart?.part ?? null) : null;
    if (viewer.open && (markup.compositing || markup.strokes.length > 0)) {
      e?.preventDefault();
      // A send already compositing owns this draft; a failed capture keeps the marks and the draft.
      if (markup.compositing) return;
      const drafts = useComposerDraftStore.getState();
      const before = drafts.getComposerDraft(composerDraftTarget);
      const attachment = await captureInkMarkupAttachment(selectedPart);
      const latest = useInkMarkupStore.getState();
      if (
        !attachment ||
        latest.composerClaim !== markup.composerClaim ||
        latest.marksRevision !== markup.marksRevision
      )
        return;
      const edited = composerDraftContentChanged(
        before,
        drafts.getComposerDraft(composerDraftTarget),
      );
      const image = addMarkup(attachment);
      // Typing during capture leaves the picture with the edited draft for the next Send.
      if (edited || !image) return;
      sendContext = { ...sendContext, images: [...sendContext.images, image] };
    }
    if (!selectedPart && !sendContext.images.some((image) => image.inkMarkupContext)) {
      return onSend(e, dispatchMode, submissionIntent);
    }
    return onSend(e, dispatchMode, submissionIntent, undefined, {
      prompt: sendContext.prompt,
      sendContext,
      formatMessageText: (text, images) => {
        const context = images
          .map((image) => image.inkMarkupContext)
          .filter(Boolean)
          .join("\n");
        if (context) return withSpatialContext(text, context);
        return selectedPart ? (promptWithSelectedPart(text, selectedPart) ?? text) : text;
      },
    });
  };
  return useStableCallback(send);
}
