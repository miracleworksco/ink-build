// oxlint-disable effecttsgo/node-builtin-import -- Only an absolute host path can name a managed workspace's grant.
import * as NodePath from "node:path";
import { z } from "zod";
import type { InkCloudRequestOptions } from "./http/shared.ts";
import {
  callInkCloud,
  hasManagedProjectSync,
  resolveInkCloudAuth,
  resolveInkCloudConfig,
} from "./inkCloud.ts";
import { isRecord, readSourceBytes } from "./inkUtil.ts";
import {
  projectLimits as limits,
  MAX_PROJECT_FILES,
  refusedPath,
  releaseFilesProblem,
} from "./publishedFiles.ts";

// oxlint-disable-next-line effecttsgo/extends-native-error -- Caught inside the sync HTTP handler before entering Effect's failure channel.
export class SyncError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status = 400, code = "invalid") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const id = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine((s) => s.length < 19 || s <= "9223372036854775807");
const n = z.int32().nonnegative();
const positive = n.positive();
const installation = z.object({ installationId: z.uuid() });
const identity = installation.extend({ accountId: id });
const grant = identity.extend({
  projectId: id,
  token: z.string().regex(/^ink_project_[\w-]{43}$/),
});
const version = z.string().min(1);
const project = z
  .object({
    id,
    name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
    save: n,
    updated: z.string().min(1),
    version: version.nullable(),
    release: n,
    linked: z.boolean(),
  })
  .refine((p) => (p.save === 0) === (p.version === null));
const outputModels = z.boolean().optional();
const listing = identity.extend({ projects: z.array(project).max(1000), limits, outputModels });
const head = z.object({ project, limits, outputModels });
const files = z
  .custom<Record<string, string>>(
    (value) =>
      isRecord(value) &&
      Object.values(value).every(
        (s) => typeof s === "string" && s.isWellFormed() && !s.includes("\0"),
      ),
  )
  .refine((f) => !Object.keys(f).length || !releaseFilesProblem(f));
const snapshot = z.object({
  project,
  outputModels,
  save: n,
  version,
  files,
  excluded: z.array(z.string()).max(MAX_PROJECT_FILES),
});
const history = z.object({
  rows: z
    .array(z.object({ n: positive, message: z.string(), at: z.string().min(1), version }))
    .max(50),
  total: n,
});
const saved = z.object({ projectId: id, save: positive, version });
const operation = { ...identity.shape, opId: z.uuid(), expectedSave: n };
const create = z.strictObject({
  ...operation,
  expectedSave: z.literal(0),
  name: z.string(),
  files,
});
const save = z.strictObject({
  ...operation,
  files: files.optional(),
  delete: z
    .array(z.string().refine((p) => !refusedPath(p)))
    .max(MAX_PROJECT_FILES)
    .optional(),
  link: z.literal(true).optional(),
  auto: z.literal(true).optional(),
  restore: positive.optional(),
  release: positive.optional(),
});

export type Identity = z.infer<typeof identity>;
export type Project = z.infer<typeof project>;
export type CloudList = z.infer<typeof listing> & { managed: boolean };
export type Snapshot = z.infer<typeof snapshot>;

export interface SyncCloud {
  managed: boolean;
  baseUrl: string;
  list(expected?: Identity): Promise<CloudList>;
  head(projectId: string, expected: Identity): Promise<z.infer<typeof head>>;
  snapshot(
    projectId: string,
    save: number,
    expected: Identity,
    release?: number,
  ): Promise<Snapshot>;
  history(projectId: string, offset: number, expected: Identity): Promise<z.infer<typeof history>>;
  write(
    projectId: string | null,
    body: Record<string, unknown> & Identity,
  ): Promise<z.infer<typeof saved>>;
}

function configuration(options: InkCloudRequestOptions) {
  const env = options.env ?? process.env;
  const file = env.INK_PROJECT_SYNC_GRANT_FILE;
  const operator = env.INK_PROJECT_SYNC_API_URL;
  // A partially configured managed workspace must never fall back to personal credentials
  // or send its grant to the general cloud service.
  const managed = hasManagedProjectSync(env);
  const endpoint = managed
    ? file && NodePath.isAbsolute(file) && operator
    : options.resolveCloud
      ? options.resolveCloud()?.baseUrl
      : env.INK_CLOUD_API_URL;
  const cloud = endpoint ? resolveInkCloudConfig({ INK_CLOUD_API_URL: endpoint }) : null;
  return { managed, file, baseUrl: cloud?.baseUrl ?? "" };
}

export function syncConfig(options: InkCloudRequestOptions = {}) {
  const { managed, baseUrl } = configuration(options);
  return { managed, configured: Boolean(baseUrl) };
}

function readGrant(file: string) {
  try {
    return grant.parse(JSON.parse(readSourceBytes(file, 16 * 1024)?.toString("utf8") ?? ""));
  } catch {
    throw new SyncError("This workspace needs a valid Ink Cloud grant.", 403, "grant");
  }
}

// Looking up the working copy never needs the grant's bearer token. Re-read the
// grant for each operation, including after a renewal or workspace move.
export function managedProject(options: InkCloudRequestOptions = {}) {
  const { managed, baseUrl, file } = configuration(options);
  if (!managed || !baseUrl || !file) return null;
  const { installationId, accountId, projectId } = readGrant(file);
  return { installationId, accountId, projectId };
}

const changed = () =>
  new SyncError("Switch back to the linked Ink Cloud installation and account.", 403, "identity");
const unexpected = () =>
  new SyncError("Ink Cloud returned an unexpected response.", 502, "invalid-response");

function checked<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw unexpected();
  return result.data;
}

// Cloud messages, error codes and network exceptions may contain credentials or design text.
function failure(status: number, code: unknown, managed: boolean) {
  switch (status) {
    case 401:
      return new SyncError(
        managed
          ? "This workspace needs a fresh Ink Cloud grant."
          : "Sign in to your Ink account again.",
        status,
        "unauthorized",
      );
    case 403:
      return code === "identity"
        ? changed()
        : new SyncError("You don’t have access to this project.", status, "forbidden");
    case 404:
      return new SyncError("This private project or save is unavailable.", status, "not-found");
    case 409:
      return new SyncError("The project changed. Review the latest save.", status, "conflict");
    case 413:
      return new SyncError(
        "This save exceeds the project or storage limit.",
        status,
        code === "quota" ? "quota" : "too-large",
      );
    case 429:
      return new SyncError("Ink Cloud is busy. Try again shortly.", status, "rate-limited");
    case 499:
      return new SyncError("Sync was cancelled.", status, "aborted");
    default:
      return status >= 400 && status < 500
        ? new SyncError("Ink Cloud refused this change. Check the project name and files.", status)
        : new SyncError(
            "Couldn’t reach Ink Cloud. Check your connection and try again.",
            502,
            "unreachable",
          );
  }
}

export function syncCloud(
  request: { readonly headers: Readonly<Record<string, string | undefined>> },
  signal: AbortSignal,
  options: InkCloudRequestOptions = {},
): SyncCloud {
  const { managed, file, baseUrl } = configuration(options);
  const personalToken = managed ? null : resolveInkCloudAuth(request, {}).token;

  async function call(path: string, token: string | null, body?: string) {
    if (signal.aborted) throw failure(499, null, managed);
    const result = await callInkCloud({
      url: `${baseUrl}/private/${path}`,
      method: body ? "POST" : "GET",
      ...(token && !body ? { prefer: "include-output-models" } : {}),
      ...(body ? { body } : {}),
      auth: { token, source: token ? "token" : "none" },
      fetchImpl: options.fetch ?? globalThis.fetch,
      signal,
      timeoutMs: body || path.includes("/saves/") || path.includes("/releases/") ? 120_000 : 30_000,
      messages: {
        cancelled: "Sync was cancelled.",
        timedOut: "Sync timed out.",
        expired: "Sign in again.",
      },
    });
    if (!result.ok) {
      if (result.code === "invalid-response") throw unexpected();
      throw failure(result.status, result.code, managed);
    }
    const { response, reply } = result;
    if (response.redirected || (response.status >= 300 && response.status < 400))
      throw unexpected();
    if (!response.ok) {
      if (!token && response.status === 404)
        throw new SyncError(
          "Project sync isn’t enabled on this installation.",
          503,
          "not-configured",
        );
      // Only a definitive refusal of the POST lets the journal retire a pending operation.
      // A proxy error or a failed account check says nothing about a previous lost reply.
      if ([400, 409, 413, 422].includes(response.status)) {
        const code = reply?.code;
        if (!body || (code !== "conflict" && code !== "invalid" && code !== "quota"))
          throw unexpected();
      }
      throw failure(response.status, reply?.code, managed);
    }
    if (!reply || response.status !== 200 || "error" in reply) throw unexpected();
    return reply;
  }

  // One credential for the entire operation, including the authenticated check before a write.
  // Read the next grant on the next operation so an operator can rotate it without restarting.
  async function session(projectId?: string | null, expected?: Identity) {
    if (!baseUrl)
      throw new SyncError("Ink Cloud sync isn’t configured on this host.", 503, "not-configured");
    if (projectId != null && !id.safeParse(projectId).success)
      throw new SyncError("Invalid project ID.");
    const scope = file === undefined ? null : readGrant(file);
    if (scope && projectId !== undefined && projectId !== scope.projectId)
      throw new SyncError("This workspace can only sync its assigned project.", 403, "forbidden");
    if (
      expected &&
      (!identity.safeParse(expected).success ||
        (scope &&
          (scope.accountId !== expected.accountId ||
            scope.installationId !== expected.installationId)))
    )
      throw changed();
    const token = scope ? scope.token : personalToken;
    if (!token)
      throw new SyncError("Sign in to your Ink account to sync projects.", 401, "signed-out");
    const { installationId } = checked(installation, await call("installation", null));
    const pinned = expected ?? scope;
    if (pinned && installationId !== pinned.installationId) throw changed();
    const target = projectId ?? scope?.projectId;
    const path = target ? `projects/${target}` : "projects";
    async function send(suffix = "", body?: string) {
      const reply = await call(path + suffix, token, body);
      const owner = checked(identity, reply);
      if (
        owner.installationId !== installationId ||
        (pinned && owner.accountId !== pinned.accountId)
      )
        throw changed();
      if (target && !body && checked(project, reply.project).id !== target) throw unexpected();
      return reply;
    }
    return { send, target };
  }

  return {
    managed,
    baseUrl,
    async list(expected) {
      const { send, target } = await session(undefined, expected);
      const reply = await send();
      const data = target ? { ...reply, projects: [reply.project] } : reply;
      return { ...checked(listing, data), managed };
    },
    async head(projectId, expected) {
      const { send } = await session(projectId, expected);
      return checked(head, await send());
    },
    async snapshot(projectId, number, expected, release) {
      if (!positive.safeParse(release ?? number).success)
        throw new SyncError("Invalid save or release.");
      const { send } = await session(projectId, expected);
      const value = checked(
        snapshot,
        await send(release === undefined ? `/saves/${number}` : `/releases/${release}`),
      );
      if (
        release === undefined
          ? value.save !== number ||
            number > value.project.save ||
            (number === value.project.save && value.version !== value.project.version)
          : value.save !== 0 || release > value.project.release
      )
        throw unexpected();
      return value;
    },
    async history(projectId, offset, expected) {
      if (!n.safeParse(offset).success) throw new SyncError("Invalid history offset.");
      const { send } = await session(projectId, expected);
      return checked(history, await send(`/history?offset=${offset}`));
    },
    async write(projectId, body) {
      const result = (projectId === null ? create : save).safeParse(body);
      if (!result.success) throw new SyncError("Invalid project save.");
      const data = JSON.stringify(result.data);
      const { send } = await session(projectId, result.data);
      // A stale save may be a replay of a committed operation. The cloud resolves it under lock.
      const before = await send();
      if (projectId === null) checked(listing, before);
      else checked(head, before);
      const value = checked(saved, await send(projectId === null ? "" : "/saves", data));
      if (
        (projectId !== null && value.projectId !== projectId) ||
        value.save < result.data.expectedSave
      )
        throw unexpected();
      return value;
    },
  };
}
