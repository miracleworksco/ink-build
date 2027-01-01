import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, useMessages } from "gt-react";
import { useComposerHandleContext } from "../composerHandleContext";
import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../state/server";
import { useInkViewerStore } from "./viewer/viewerStore";

export function useInkFeedback() {
  const composer = useComposerHandleContext();
  const m = useMessages();

  const available = ({ environmentId }: ScopedThreadRef) => {
    const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
    return (
      composer !== null &&
      config?.environment.capabilities.inkFeedback === true &&
      config.settings.inkFeedback.mode !== "off"
    );
  };

  const start = (thread: ScopedThreadRef, poppedOut: boolean) => {
    // The native menu can outlive both the setting and the open conversation.
    if (!available(thread)) return;
    const prompt = m(
      msg(
        "I want to send this feedback to the Ink Build team. Use ink_feedback to draft a report for my approval. Leave out private details.",
      ),
    );
    if (!composer?.current?.startDraft(thread, prompt + "\n\n")) {
      toastManager.add({
        type: "info",
        title: m(msg("Finish your current message or reply before starting feedback.")),
      });
      return;
    }
    if (!poppedOut) useInkViewerStore.getState().setOpen(false);
  };
  return { available, start };
}
