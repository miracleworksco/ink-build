import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { m } from "../i18n/messages";
import { inkApiTarget, inkFetch, inkJsonRequest, type InkApiTarget } from "./inkApi";
import { formatInkError, isRecord } from "./inkUtil";

/** Original aerospace or legacy blueprints and PDFs under a project's `reference/` or `tdp/` folder. */
export type InkReferenceFileKind = "image" | "pdf";

export interface InkReferenceFile {
  readonly name: string;
  readonly relPath: string;
  readonly kind: InkReferenceFileKind;
  readonly sizeBytes: number;
}

/** State machine for one project root's listing: we always render the same shell while loading. */
export interface InkReferenceFilesState {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly files: readonly InkReferenceFile[];
  readonly error: string | null;
}

const EMPTY_STATE: InkReferenceFilesState = { status: "idle", files: [], error: null };
const LOADING_STATE: InkReferenceFilesState = { status: "loading", files: [], error: null };

function parseReferenceFiles(raw: unknown): InkReferenceFile[] {
  if (!isRecord(raw) || !Array.isArray(raw.files)) return [];
  const out: InkReferenceFile[] = [];
  for (const entry of raw.files) {
    if (!isRecord(entry)) continue;
    const name = typeof entry.name === "string" ? entry.name : null;
    const relPath = typeof entry.relPath === "string" ? entry.relPath : null;
    const kind = entry.kind === "image" || entry.kind === "pdf" ? entry.kind : null;
    const sizeBytes = typeof entry.sizeBytes === "number" ? entry.sizeBytes : 0;
    if (!name || !relPath || !kind) continue;
    out.push({ name, relPath, kind, sizeBytes });
  }
  return out;
}

/** Never show the previous environment's files while the next listing loads. */
interface KeyedFetchState {
  readonly key: string | null;
  readonly state: InkReferenceFilesState;
}

function useInkReferenceFiles(
  projectRoot: string | null,
  target: InkApiTarget | null,
): InkReferenceFilesState {
  const environmentId = target?.environmentId ?? null;
  const projectId = target?.projectId ?? null;
  const key = JSON.stringify([projectRoot, environmentId, projectId]);
  const [fetched, setFetched] = useState<KeyedFetchState>(() => ({
    key: null,
    state: EMPTY_STATE,
  }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the server listing for the current project root over the network
  useEffect(() => {
    if (!projectRoot) return;
    const controller = new AbortController();
    const url = `/api/ink/reference?root=${encodeURIComponent(projectRoot)}`;
    inkJsonRequest(url, undefined, inkApiTarget(environmentId, projectId), {
      signal: controller.signal,
    })
      .then((answer) => {
        if (controller.signal.aborted) return;
        if (!answer.ok) {
          setFetched({
            key,
            state: {
              status: "error",
              files: [],
              error:
                (typeof answer.body?.error === "string" ? answer.body.error : null) ??
                m(msg`Not available`),
            },
          });
          return;
        }
        setFetched({
          key,
          state: { status: "ready", files: parseReferenceFiles(answer.body), error: null },
        });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setFetched({
          key,
          state: {
            status: "error",
            files: [],
            error: formatInkError(error),
          },
        });
      });
    return () => controller.abort();
  }, [projectRoot, environmentId, projectId, key]);
  // A switch, or no project at all, reads the fresh baseline until the effect's answer lands.
  if (!projectRoot) return EMPTY_STATE;
  if (fetched.key !== key) return LOADING_STATE;
  return fetched.state;
}

interface KeyedBlobState {
  readonly key: string | null;
  readonly url: string | null;
  readonly error: string | null;
}

const EMPTY_BLOB: KeyedBlobState = { key: null, url: null, error: null };

/**
 * The browser URL for one reference file, fetched through `inkFetch` into a blob URL so the
 * DPoP/Bearer headers go along for remote environments and packaged desktop custom schemes do
 * not block an `<iframe>` from reading the body.
 */
export function useInkReferenceFileUrl(
  projectRoot: string | null,
  file: InkReferenceFile | null,
  target: InkApiTarget | null,
): { readonly url: string | null; readonly loading: boolean; readonly error: string | null } {
  const [fetched, setFetched] = useState<KeyedBlobState>(EMPTY_BLOB);
  // Tracks every URL this hook ever minted so cleanup revokes them without touching render state.
  const owned = useRef<Set<string>>(new Set());
  const relPath = file?.relPath ?? null;
  const environmentId = target?.environmentId ?? null;
  const projectId = target?.projectId ?? null;
  const path =
    projectRoot && relPath
      ? `/api/ink/reference/file?root=${encodeURIComponent(projectRoot)}&path=${encodeURIComponent(relPath)}`
      : null;
  const key = JSON.stringify([path, environmentId, projectId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- streams the binary blueprint body over the network for the open blueprint
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    type FetchOutcome = { ok: true; blob: Blob } | { ok: false; status: number };
    inkFetch(inkApiTarget(environmentId, projectId), path, { signal: controller.signal })
      .then((response): Promise<FetchOutcome> =>
        response.ok
          ? response.blob().then((blob): FetchOutcome => ({ ok: true, blob }))
          : Promise.resolve<FetchOutcome>({ ok: false, status: response.status }),
      )
      .then((result) => {
        if (controller.signal.aborted) return;
        if (!result.ok) {
          setFetched({
            key,
            url: null,
            error: m(msg`Request failed (${{ status: result.status }})`),
          });
          return;
        }
        const next = URL.createObjectURL(result.blob);
        owned.current.add(next);
        setFetched({ key, url: next, error: null });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setFetched({
          key,
          url: null,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return () => controller.abort();
  }, [path, environmentId, projectId, key]);
  // Once per unmount: revoke every URL this hook minted.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases every ObjectURL this hook minted when the viewer unmounts
  useEffect(
    () => () => {
      for (const url of owned.current) URL.revokeObjectURL(url);
      owned.current.clear();
    },
    [],
  );
  if (!path) return { url: null, loading: false, error: null };
  if (fetched.key !== key) return { url: null, loading: true, error: null };
  return { url: fetched.url, loading: false, error: fetched.error };
}

/** Everything needed to open and switch blueprints for one project. */
export interface InkReferenceState {
  readonly files: readonly InkReferenceFile[];
  readonly status: InkReferenceFilesState["status"];
  readonly target: InkApiTarget | null;
  readonly projectRoot: string | null;
}

export function useInkReferenceState(
  environmentId: EnvironmentId | null | undefined,
  projectId: string | null | undefined,
  projectRoot: string | null,
): InkReferenceState {
  const target = inkApiTarget(environmentId, projectId);
  const { files, status } = useInkReferenceFiles(projectRoot, target);
  return { files, status, target, projectRoot };
}
