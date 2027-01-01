import {
  formatInkError,
  getInkCloudHeadersForHost,
  inkAnswerError,
  inkJsonRequest,
  type InkApiTarget,
} from "../inkApi";

// Past the server's own waits: 20 s for Git and 30 s to read, or 120 s to send.
const PREVIEW_TIMEOUT_MS = 60_000;
const PUBLISH_TIMEOUT_MS = 150_000;

export type InkVisibility = "public" | "private";

/** Whose account publishes, and what it may. The wire shapes are ink/platform/SPEC.md, section 5. */
export interface InkPublisher {
  readonly username: string | null;
  readonly canPublish: boolean;
  readonly privateProjects: { readonly used: number; readonly limit: number };
}

export interface InkPublishedProject {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly title: string;
  readonly license: string;
  readonly visibility: InkVisibility | null;
  readonly revision: number;
  readonly url: string;
  readonly latest: number;
  readonly mine: boolean;
}

/** What publishing the open project now would send, and where. */
export interface InkPublishPreview {
  readonly me: InkPublisher;
  readonly host: string;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly files: ReadonlyArray<{ readonly path: string; readonly bytes: number }>;
  readonly leftOut: ReadonlyArray<{ readonly path: string; readonly reason: string }>;
  readonly digest: string;
  readonly imports: ReadonlyArray<{ readonly path: string; readonly spec: string }>;
  readonly models: readonly string[];
  readonly file: string;
  /** Where this folder was last published or opened from. */
  readonly origin: {
    readonly owner: string;
    readonly project: string;
    readonly release: number;
    readonly revision: number;
  } | null;
  /** That project as it is now; null when there is none, or it can't be seen any more. */
  readonly project: InkPublishedProject | null;
}

export interface InkPublishRequest extends Record<string, unknown> {
  readonly digest: string;
  readonly owner: string;
  readonly name: string;
  readonly file: string;
  readonly message: string;
  readonly revision: number | null;
  readonly id?: string;
  readonly fork?: boolean;
  readonly title?: string;
  readonly description?: string;
  readonly license?: string;
  readonly visibility?: InkVisibility;
  readonly accept?: string;
}

export interface InkPublishResult {
  readonly project: InkPublishedProject;
  readonly release: { readonly n: number };
  /** False when these files already were the latest release. */
  readonly created: boolean;
  readonly remembered: boolean;
}

export interface InkPublishRefusal {
  readonly code: string;
  readonly error: string;
  readonly findings?: ReadonlyArray<{
    readonly path: string;
    readonly line: number;
    readonly kind: string;
  }>;
  readonly accept?: string;
  readonly project?: InkPublishedProject;
}

export type InkPublishAnswer<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: InkPublishRefusal };

async function request<T>(
  target: InkApiTarget | null,
  url: string,
  body: Record<string, unknown> | undefined,
  timeoutMs: number,
): Promise<InkPublishAnswer<T>> {
  try {
    const headers = await getInkCloudHeadersForHost(target);
    const answer = await inkJsonRequest(url, body, target, { headers, timeoutMs });
    if (answer.ok && answer.body) return { ok: true, value: answer.body as unknown as T };
    const code = typeof answer.body?.code === "string" ? answer.body.code : "";
    return { ok: false, refusal: { ...answer.body, code, error: inkAnswerError(answer) } };
  } catch (error) {
    return { ok: false, refusal: { code: "network", error: formatInkError(error) } };
  }
}

export const previewInkPublish = (target: InkApiTarget | null) =>
  request<InkPublishPreview>(target, "/api/ink/publish", undefined, PREVIEW_TIMEOUT_MS);

/** Puts the open project's folder under Git, as a new project's is. */
export const setUpInkProjectGit = (target: InkApiTarget | null) =>
  request<{ readonly ready: true }>(target, "/api/ink/publish/git", {}, PREVIEW_TIMEOUT_MS);

export const publishInkProject = (target: InkApiTarget | null, body: InkPublishRequest) =>
  request<InkPublishResult>(target, "/api/ink/publish", body, PUBLISH_TIMEOUT_MS);

export const chooseInkUsername = (target: InkApiTarget | null, username: string) =>
  request<InkPublisher>(target, "/api/ink/cloud/username", { username }, PREVIEW_TIMEOUT_MS);
