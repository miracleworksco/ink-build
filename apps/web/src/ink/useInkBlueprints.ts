import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useRef } from "react";
import { useRightPanelStore } from "../rightPanelStore";
import { useInkReferenceState } from "./useInkReferenceFiles";

export function useInkBlueprints(thread: ScopedThreadRef | null, root: string | null) {
  const reference = useInkReferenceState(thread?.environmentId, null, thread ? root : null);
  const revision = useRef(0);
  const available = reference.files.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- snapshot panel choices before the asynchronous listing arrives
  useEffect(() => {
    if (thread && root)
      revision.current = useRightPanelStore.getState().getUserActionRevision(thread);
  }, [thread, root]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconcile persisted tabs once the project listing resolves
  useEffect(() => {
    if (!thread || (reference.status !== "ready" && reference.status !== "error")) return;
    useRightPanelStore.getState().reconcileBlueprints(thread, available, revision.current);
  }, [thread, reference.status, available]);
  return reference;
}
