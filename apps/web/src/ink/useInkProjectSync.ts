import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../hooks/useStableCallback";
import type { InkApiTarget } from "./inkApi";
import { formatInkError } from "./inkUtil";
import { syncRequest, type SyncStatus } from "./projectSyncApi";

type Action =
  | "preview"
  | "create"
  | "link"
  | "auto"
  | "save"
  | "history"
  | "restore"
  | "resolve"
  | "disconnect";
type Command = { action: Action } & Record<string, unknown>;

/** One request at a time per open folder. The server owns batching, retries and the link itself. */
export function useInkProjectSync(target: InkApiTarget, signedIn: boolean) {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [operation, setOperation] = useState<Action | "status" | null>("status");
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const canConnect = status?.managed || signedIn;
  const automatic = Boolean(status?.linked && canConnect);

  const run = useStableCallback(async (command?: Command) => {
    if (pending.current || (command?.action === "auto" && !automatic)) return null;
    const request = new AbortController();
    pending.current = request;
    const action = command?.action ?? "status";
    setOperation(action);
    if (action !== "auto") setError(null);
    return syncRequest<SyncStatus>(target, "/api/ink/sync", command, request.signal)
      .then(
        (next) => {
          if (request.signal.aborted) return null;
          // Disconnect is local and doesn't recheck whether cloud setup is available on this host.
          setStatus(
            action === "disconnect" && status?.configured === false
              ? { configured: false, ...next }
              : next,
          );
          setOffline(null);
          return next;
        },
        async (cause: unknown) => {
          if (request.signal.aborted) return null;
          // The server may already have recorded a link before the connection failed. Resume that
          // exact operation through auto instead of offering to create or link a second time.
          if (action === "create" || action === "link" || action === "preview") {
            const local = await syncRequest<SyncStatus>(
              target,
              "/api/ink/sync",
              undefined,
              request.signal,
            ).catch(() => null);
            if (request.signal.aborted) return null;
            if (local?.linked) {
              setStatus(local);
              return local;
            }
            if (!local) {
              setStatus(null);
              setOffline(formatInkError(cause));
              return null;
            }
          }
          if (!request.signal.aborted) {
            if (action === "auto" || action === "status") setOffline(formatInkError(cause));
            else setError(formatInkError(cause));
          }
          return null;
        },
      )
      .finally(() => {
        if (!request.signal.aborted) {
          pending.current = null;
          setOperation(null);
        }
      });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read only this folder's local link on mount and cancel its requests when the project changes
  useEffect(() => {
    void run();
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [run]);

  const unknown = status === null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- check an open linked folder on the server, including when this client comes back online
  useEffect(() => {
    if (!unknown && !automatic) return;
    const refresh = () => void run(automatic ? { action: "auto" } : undefined);
    if (automatic) refresh();
    const timer = window.setInterval(refresh, 6_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [automatic, unknown, run]);

  const busy = operation !== null;
  const writing =
    busy &&
    operation !== "auto" &&
    operation !== "preview" &&
    operation !== "history" &&
    operation !== "status";
  const dismiss = () => {
    if (operation === "preview" || operation === "history") {
      pending.current?.abort();
      pending.current = null;
      setOperation(null);
    }
    setError(null);
  };
  return { status, run, operation, error, offline, canConnect, busy, writing, dismiss };
}

export type ProjectSync = ReturnType<typeof useInkProjectSync>;
