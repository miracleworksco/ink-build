import { msg } from "gt-react";
import { m } from "../i18n/messages";
import { getInkCloudHeaders, inkAnswerError, inkJsonRequest, type InkApiTarget } from "./inkApi";

interface Identity {
  installationId: string;
  accountId: string;
}

export interface SyncProject {
  id: string;
  name: string;
  save: number;
  updated: string;
  version: string | null;
  release: number;
  linked: boolean;
}

export interface CloudList extends Identity {
  projects: SyncProject[];
  limits: { bytes: number; files: number };
  managed: boolean;
}

export interface CloudFolder {
  path: string;
  name: string;
}

export interface CloudPreview {
  name: string;
  warning?: string;
  files: string[];
  excluded: string[];
  review: string;
}

export interface SyncStatus extends Partial<Identity> {
  configured?: boolean;
  state: "local" | "saved" | "pending" | "offline" | "review" | "paused";
  managed: boolean;
  linked: boolean;
  name?: string;
  projectId?: string;
  save?: number;
  cloudSave?: number;
  message?: string;
  files?: string[];
  excluded?: string[];
  cloudOnly?: string[];
  localChanges?: string[];
  cloudChanges?: string[];
  localRemoved?: string[];
  cloudRemoved?: string[];
  review?: string;
  projects?: SyncProject[];
  history?: Array<{ n: number; message: string; at: string; version: string }>;
  total?: number;
  copyPath?: string;
}

/** A managed workspace gets a short-lived grant from its operator. Never send it an account token. */
export async function syncRequest<T>(
  target: InkApiTarget | null,
  path: string,
  body?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const options = { timeoutMs: 60_000, ...(signal ? { signal } : {}) };
  const local =
    path === "/api/ink/cloud/sync" ||
    (path === "/api/ink/sync" && (!body || body.action === "disconnect"));
  let headers: Record<string, string> = {};
  if (!local) {
    const config = await inkJsonRequest("/api/ink/cloud/sync", undefined, target, options);
    if (!config.ok || !config.body) throw new Error(inkAnswerError(config));
    if (!config.body.configured) throw new Error(m(msg`Ink Cloud is unavailable on this host.`));
    if (config.body.managed === false) headers = await getInkCloudHeaders();
  }
  const answer = await inkJsonRequest(path, body, target, { ...options, headers });
  if (!answer.ok || !answer.body) throw new Error(inkAnswerError(answer));
  return answer.body as T;
}
