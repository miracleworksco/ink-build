import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { inkApiTarget, inkFetch } from "./inkApi";
import {
  decodeImage,
  persist,
  thumbnailKey,
  useThumbnailStore,
  type ThumbnailEntry,
} from "./inkHomeThumbnailStore";
import { modelThumbnailUrl } from "./inkProjectsHome.logic";

/** Set by the server on a model's previous render while its edited source re-renders. */
const STALE_HEADER = "x-ink-thumbnail-stale";
/** Quick first retries so a render that finishes soon after the server starts it shows at once. */
const POLL_MS = [250, 500, 750, 1_000] as const;
const RETRY_FAILED_MS = 60_000;
const REVOKE_OLD_URL_DELAY_MS = 10_000;

export type ModelThumbnail =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly url: string }
  | { readonly state: "failed" };

export type ThumbnailFetchPriority = "high" | "low";

function clearFailure(
  failures: Readonly<Record<string, { readonly at: number; readonly version: number | null }>>,
  key: string,
) {
  if (!(key in failures)) return failures;
  const next = { ...failures };
  delete next[key];
  return next;
}

/**
 * A model's thumbnail: the stored picture at once, refreshed when `version` (the project's
 * newest file time) moves. Polls through the server's 202s and stale answers rather than holding
 * a connection open, and decodes a new picture before swapping it in so a card never blanks.
 */
export function useModelThumbnail(
  modelPath: string | null,
  version: number | null = null,
  environmentId?: EnvironmentId | null,
  priority?: ThumbnailFetchPriority,
  /** Optional transport host (e.g. packaged desktop's local backend) while keeping `environmentId`'s cache key. */
  requestEnvironmentId?: EnvironmentId | null | false,
): ModelThumbnail {
  const key = modelPath ? thumbnailKey(environmentId, modelPath) : null;
  const fetchHost = requestEnvironmentId === undefined ? environmentId : requestEnvironmentId;
  const entry = useThumbnailStore((store) => (key ? store.entries[key] : undefined));
  const failure = useThumbnailStore((store) => (key ? store.failures[key] : undefined));
  const needsRefresh = !entry || !entry.current || entry.version !== version;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the environment server until the model's current thumbnail is ready
  useEffect(() => {
    if (!key || !modelPath || !needsRefresh || fetchHost === false) return;
    const failed = useThumbnailStore.getState().failures[key];
    const controller = new AbortController();
    let timer: number | null = null;
    let polls = 0;
    const url = `${modelThumbnailUrl(modelPath)}${version === null ? "" : `&v=${version}`}`;

    const show = async (blob: Blob, etag: string | null, current: boolean) => {
      const nextUrl = URL.createObjectURL(blob);
      await decodeImage(nextUrl);
      if (controller.signal.aborted) {
        URL.revokeObjectURL(nextUrl);
        return;
      }
      const next: ThumbnailEntry = { url: nextUrl, blob, version, etag, current };
      const previousUrl = useThumbnailStore.getState().entries[key]?.url;
      useThumbnailStore.setState((state) => ({
        entries: { ...state.entries, [key]: next },
        failures: clearFailure(state.failures, key),
      }));
      if (previousUrl && previousUrl !== nextUrl) {
        window.setTimeout(() => URL.revokeObjectURL(previousUrl), REVOKE_OLD_URL_DELAY_MS);
      }
      if (current) persist(key, next);
    };
    // One recovery attempt for a transient failure, including cards remounted during cooldown.
    let retried = false;
    const retryLater = (delay = RETRY_FAILED_MS) => {
      if (retried) return;
      retried = true;
      timer = window.setTimeout(() => void attempt(), delay);
    };
    const fail = () => {
      useThumbnailStore.setState((state) => ({
        failures: { ...state.failures, [key]: { at: Date.now(), version } },
      }));
    };
    const attempt = async () => {
      const known = useThumbnailStore.getState().entries[key];
      try {
        const response = await inkFetch(inkApiTarget(fetchHost), url, {
          signal: controller.signal,
          // Only send the ETag of a picture we can show, even if HTTP cached this URL.
          cache: "no-store",
          ...(priority ? { priority } : {}),
          // A `git pull` changes the version but not the render (304); a matching stale ETag returns 202.
          ...(known?.etag ? { headers: { "If-None-Match": known.etag } } : {}),
        });
        if (controller.signal.aborted) return;
        if (response.status === 304 && known) {
          const confirmed = { ...known, version, current: true };
          useThumbnailStore.setState((state) => ({
            entries: { ...state.entries, [key]: confirmed },
            failures: clearFailure(state.failures, key),
          }));
          persist(key, confirmed);
          return;
        }
        // 202 is `ok` too: only a 200 carries a picture.
        const state = response.headers.get(STALE_HEADER);
        const stale = response.status === 200 && (state === "1" || state === "paused");
        const responseEtag = response.headers.get("etag");
        if (response.status === 200 && !stale) {
          await show(await response.blob(), responseEtag, true);
          return;
        }
        // Polls keep a mounted card's job alive, including its time in the queue.
        // The server owns the render deadline. Unmount cancels the next poll.
        if (response.status === 202 || stale) {
          // Display the server's previous render immediately and retain its ETag so follow-up polls get 202s.
          if (stale && (!known || (responseEtag !== null && known.etag !== responseEtag))) {
            await show(await response.blob(), responseEtag, false);
            if (controller.signal.aborted) return;
          }
          if (state === "paused") return retryLater();
          const delay = POLL_MS[Math.min(polls, POLL_MS.length - 1)];
          polls += 1;
          timer = window.setTimeout(() => void attempt(), delay);
          return;
        }
        if (!known) fail();
        if (response.status === 404 || response.status >= 500) retryLater();
      } catch {
        if (controller.signal.aborted) return;
        if (!known) fail();
        retryLater();
      }
    };
    const remaining = failed?.version === version ? RETRY_FAILED_MS - (Date.now() - failed.at) : 0;
    if (remaining > 0) retryLater(remaining);
    else void attempt();
    return () => {
      controller.abort();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [key, modelPath, version, fetchHost, priority, needsRefresh]);
  if (entry) return { state: "ready", url: entry.url };
  return failure !== undefined && failure.version === version
    ? { state: "failed" }
    : { state: "loading" };
}
