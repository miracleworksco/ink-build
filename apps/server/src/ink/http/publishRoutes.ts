// oxlint-disable effecttsgo/node-builtin-import -- Names a project's files relative to its folder.
/**
 * Publishing the open project to Ink Cloud and opening a published one here (ink/platform/SPEC.md,
 * section 5). Ink Cloud enforces the rules; these routes pick the files, pass its refusals on for
 * the page to explain, and keep `.ink/origin.json` true.
 */
import * as NodePath from "node:path";

import { isInkProjectName } from "@t3tools/shared/inkProjectLinks";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as ProcessRunner from "../../processRunner.ts";
import {
  callInkCloud,
  isSafeCloudUrl,
  type CloudFailure,
  type InkCloudAuth,
  type InkCloudConfig,
} from "../inkCloud.ts";
import { isDir, isRecord } from "../inkUtil.ts";
import {
  describeFromReadme,
  listProjectModels,
  prettifySlug,
  titleFromReadme,
} from "../projectsHome.ts";
import {
  createPublishedProject,
  initializeProjectGitRepo,
  projectFolderName,
} from "../projectsHomeCreate.ts";
import {
  MAX_PROJECT_BYTES,
  MAX_PROJECT_FILES,
  projectLimits,
  readProjectOrigin,
  reviewDigest,
  selectProjectFiles,
  unpublishedImports,
  writeProjectOrigin,
  type ProjectOrigin,
} from "../publishedFiles.ts";
import {
  answerResponse,
  authorizeInkCloud,
  authorizeSession,
  jsonError,
  NO_STORE,
  procurementContext,
  writeScope,
  type EngineHandle,
  type InkCloudRequestOptions,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";

const READ_TIMEOUT_MS = 30_000;
const TRANSFER_TIMEOUT_MS = 120_000;
const SIGNED_OUT = "Sign in to your Ink Account to publish.";

const serverOf = (cloud: InkCloudConfig) => new URL(cloud.baseUrl).origin;

/** `code` and what comes with it, from a reply Ink Cloud refused with. */
function cloudRefusal(call: {
  readonly response: Response;
  readonly reply: Record<string, unknown> | null;
  readonly serverError: string | null;
}) {
  const { status } = call.response;
  const byStatus: Record<number, string> = {
    404: "not-found",
    413: "too-large",
    429: "rate-limited",
    503: "busy",
  };
  const { code, findings, accept, project } = call.reply ?? {};
  return HttpServerResponse.jsonUnsafe(
    {
      error: call.serverError ?? `Ink Cloud returned HTTP ${status}.`,
      code: typeof code === "string" ? code : (byStatus[status] ?? "cloud-error"),
      ...(findings !== undefined ? { findings } : {}),
      ...(accept !== undefined ? { accept } : {}),
      ...(isRecord(project) ? { project } : {}),
    },
    { status: status >= 400 && status < 500 ? status : 502, headers: NO_STORE },
  );
}

/** Whose account it is and what it may publish (SPEC 5's Me); null for anything else. */
function readMe(value: unknown) {
  if (!isRecord(value) || !isRecord(value.privateProjects)) return null;
  const { username, canPublish, privateProjects } = value;
  const { used, limit } = privateProjects;
  return (username === null || typeof username === "string") &&
    typeof canPublish === "boolean" &&
    typeof used === "number" &&
    typeof limit === "number"
    ? { username, canPublish, privateProjects: { used, limit } }
    : null;
}

/** What this side relies on in a Project (SPEC 5); the rest passes through to the page. */
function readProject(value: unknown) {
  if (!isRecord(value)) return null;
  const { id, owner, name, title, revision, latest, url, mine } = value;
  return typeof id === "string" &&
    typeof owner === "string" &&
    typeof name === "string" &&
    isInkProjectName(owner, name) &&
    typeof title === "string" &&
    Number.isSafeInteger(revision) &&
    Number.isSafeInteger(latest) &&
    isSafeCloudUrl(url)
    ? {
        ...value,
        id,
        owner,
        name,
        title,
        url,
        mine: mine === true,
        revision: revision as number,
        latest: latest as number,
      }
    : null;
}

function readRelease(value: unknown) {
  if (!isRecord(value)) return null;
  const { n, file } = value;
  return Number.isSafeInteger(n) && typeof file === "string"
    ? { ...value, n: n as number, file }
    : null;
}

const originOf = (
  server: string,
  project: NonNullable<ReturnType<typeof readProject>>,
  release: number,
): ProjectOrigin => ({
  server,
  id: project.id,
  owner: project.owner,
  project: project.name,
  release,
  revision: project.revision,
});

const jsonText = (body: Record<string, unknown>) => JSON.stringify(body);

const optionalText = (value: unknown) => (typeof value === "string" ? value : undefined);

export type InkPublishHandlers = ReturnType<typeof makePublishHandlers>;

export function makePublishHandlers(deps: InkHttpDeps, options: InkCloudRequestOptions = {}) {
  const { auth } = deps;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const withGit = Effect.provideService(ProcessRunner.ProcessRunner, deps.processRunner);

  const call = (
    { cloud, cloudAuth }: { readonly cloud: InkCloudConfig; readonly cloudAuth: InkCloudAuth },
    path: string,
    body?: Record<string, unknown>,
    timeoutMs = READ_TIMEOUT_MS,
  ) =>
    Effect.promise((signal) =>
      callInkCloud({
        url: `${cloud.baseUrl}${path}`,
        method: body ? "POST" : "GET",
        ...(body ? { body: jsonText(body) } : {}),
        auth: cloudAuth,
        fetchImpl,
        signal,
        timeoutMs,
        messages: {
          cancelled: "The request to Ink Cloud was cancelled.",
          timedOut: "Ink Cloud took too long to answer. Check your connection and try again.",
          expired: "Your Ink Account sign-in expired. Sign in again.",
        },
      }),
    );
  const failed = (failure: CloudFailure) => jsonError(failure.status, failure.error, failure.code);
  const invalidReply = () =>
    jsonError(502, "Ink Cloud answered with something unexpected.", "invalid-response");

  /** The open project as it is now, and the digest of all a person reviews; or what to answer. */
  const openFiles = Effect.fn("ink.http.publishFiles")(function* (handle: EngineHandle) {
    const context = yield* procurementContext(handle, { fresh: true });
    const root = context.project;
    if (!root || !isDir(root))
      return { refused: jsonError(409, "Open a project before publishing.", "no-project") };
    const selected = yield* selectProjectFiles(root).pipe(withGit);
    if (selected === "no-git") {
      const error = "This folder isn’t under Git, and Ink Build publishes the files Git sees.";
      return { refused: jsonError(409, error, "no-git") };
    }
    if (selected === "git-unreadable") {
      const error = "Git couldn’t list this folder’s files. Check that Git works here.";
      return { refused: jsonError(409, error, "git-unreadable") };
    }
    if (selected === "too-large") {
      const error = `A project is at most ${MAX_PROJECT_FILES} files and ${MAX_PROJECT_BYTES >> 20} MB.`;
      return { refused: jsonError(413, error, "too-large") };
    }
    const origin = readProjectOrigin(root);
    return { root, context, selected, origin, digest: reviewDigest(selected.files, origin) };
  });

  /** `POST /publish/git`: the Git setup a new project gets, for an opened folder without it. */
  const setUpGit = Effect.fn("ink.http.publishSetUpGit")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const denied = yield* authorizeSession(auth, request, writeScope(request));
    if (denied) return denied;
    const root = (yield* procurementContext(handle, { fresh: true })).project;
    if (!root || !isDir(root))
      return jsonError(409, "Open a project before publishing.", "no-project");
    return (yield* initializeProjectGitRepo(root).pipe(withGit))
      ? HttpServerResponse.jsonUnsafe({ ready: true }, { headers: NO_STORE })
      : jsonError(500, "Couldn’t set up Git here. Check that Git is installed.", "git-failed");
  });

  /** `GET /publish`: who is publishing, what would go, and to which project. */
  const preview = Effect.fn("ink.http.publishPreview")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    const access = yield* authorizeInkCloud(auth, request, options, { signedOut: SIGNED_OUT });
    if ("denied" in access) return access.denied;
    const local = yield* openFiles(handle);
    if ("refused" in local) return local.refused;
    const { root, context, selected, origin: saved, digest } = local;
    const origin = saved?.server === serverOf(access.cloud) ? saved : null;
    const [me, latest] = yield* Effect.all(
      [
        call(access, "/me"),
        origin
          ? call(access, `/projects/${origin.owner}/${origin.project}/releases/latest`)
          : Effect.succeed(null),
      ],
      { concurrency: 2 },
    );
    if (!me.ok) return failed(me);
    // An Ink Cloud with publishing off serves none of this.
    if (me.response.status === 404)
      return jsonError(404, "This Ink Cloud doesn’t take projects yet.", "not-available");
    if (!me.response.ok) return cloudRefusal(me);
    const publisher = readMe(me.reply);
    if (!publisher) return invalidReply();
    // Older installations omit limits. The reviewed digest pins these files on POST.
    if (me.reply?.limits !== undefined) {
      const limits = projectLimits.safeParse(me.reply.limits);
      if (!limits.success) return invalidReply();
      const problem = selected.size.problem(limits.data);
      if (problem) return jsonError(413, problem, "too-large");
    }
    if (latest && !latest.ok) return failed(latest);
    if (latest && !latest.response.ok && latest.response.status !== 404)
      return cloudRefusal(latest);
    const found = latest?.response.ok ? readProject(latest.reply?.project) : null;
    // A name used again is another project.
    const project = found?.id === origin?.id ? found : null;

    const { files } = selected;
    const readme = files.get("README.md") ?? "";
    // Any .ink file that goes can be the main one; those Home lists come first.
    const inProject = (path: string) => NodePath.relative(root, path).split(NodePath.sep).join("/");
    const listed = listProjectModels(root).map((model) => inProject(model.path));
    const models = [...new Set([...listed, ...files.keys()])].filter(
      (path) => path.endsWith(".ink") && files.has(path),
    );
    if (models.length === 0)
      return jsonError(409, "There is no .ink model here to publish.", "no-model");
    const open = context.fileAbs ? inProject(context.fileAbs) : undefined;
    const last = project?.mine ? readRelease(latest?.reply?.release)?.file : undefined;
    return HttpServerResponse.jsonUnsafe(
      {
        me: publisher,
        host: new URL(access.cloud.baseUrl).host,
        name: projectFolderName(NodePath.basename(root)) ?? "project",
        title: titleFromReadme(readme) ?? prettifySlug(NodePath.basename(root)),
        description: describeFromReadme(readme) ?? "",
        files: [...files].map(([path, text]) => ({ path, bytes: Buffer.byteLength(text) })),
        leftOut: selected.leftOut,
        digest,
        imports: unpublishedImports(root, files, context.inkCli ? { inkCli: context.inkCli } : {}),
        models,
        file: [last, open].find((path) => path && models.includes(path)) ?? models[0],
        origin: saved,
        project,
      },
      { headers: NO_STORE },
    );
  });

  /** `POST /publish`: sends the files last shown, then remembers the project they went to. */
  const publish = Effect.fn("ink.http.publish")(function* (handle: EngineHandle, request: Request) {
    const access = yield* authorizeInkCloud(auth, request, options, { signedOut: SIGNED_OUT });
    if ("denied" in access) return access.denied;
    const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
    if (
      !isRecord(body) ||
      typeof body.owner !== "string" ||
      typeof body.name !== "string" ||
      typeof body.message !== "string" ||
      typeof body.file !== "string" ||
      !(body.revision === null || Number.isSafeInteger(body.revision))
    )
      return jsonError(400, "That isn’t a publish request.", "invalid");
    const { owner, name, message, file } = body;
    if (!isInkProjectName(owner, name)) {
      const error = "Use letters, digits, ‘.’, ‘_’ and ‘-’ in the address.";
      return jsonError(400, error, "invalid");
    }
    const local = yield* openFiles(handle);
    if ("refused" in local) return local.refused;
    const { root, selected, origin } = local;
    if (local.digest !== body.digest || !selected.files.has(file))
      return jsonError(409, "The project changed since you looked.", "review-changed");
    const version = handle.status().engineVersion;

    // Once sent, closing the window must not lose where the project went.
    return yield* Effect.gen(function* () {
      const sent = yield* call(
        access,
        `/projects/${owner}/${name}/releases`,
        {
          files: Object.fromEntries(selected.files),
          file,
          message,
          client: version ? `Ink Build ${version}` : "Ink Build",
          revision: body.revision,
          id: optionalText(body.id),
          visibility: optionalText(body.visibility),
          title: optionalText(body.title),
          description: optionalText(body.description),
          license: optionalText(body.license),
          accept: optionalText(body.accept),
          ...(body.fork === true && origin
            ? { from: { id: origin.id, release: origin.release } }
            : {}),
        },
        TRANSFER_TIMEOUT_MS,
      );
      if (!sent.ok) return failed(sent);
      if (!sent.response.ok) return cloudRefusal(sent);
      const project = readProject(sent.reply?.project);
      const release = readRelease(sent.reply?.release);
      if (!project || !release) return invalidReply();
      const remembered = yield* writeProjectOrigin(
        root,
        originOf(serverOf(access.cloud), project, release.n),
      ).pipe(
        withGit,
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not write .ink/origin.json", cause).pipe(Effect.as(false)),
        ),
      );
      return HttpServerResponse.jsonUnsafe(
        { project, release, created: sent.response.status === 201, remembered },
        { headers: NO_STORE },
      );
    }).pipe(Effect.uninterruptible);
  });

  /** `POST /cloud/username`: picks the account's public name, once. */
  const username = Effect.fn("ink.http.publishUsername")(function* (request: Request) {
    const access = yield* authorizeInkCloud(auth, request, options, { signedOut: SIGNED_OUT });
    if ("denied" in access) return access.denied;
    const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
    if (!isRecord(body) || typeof body.username !== "string")
      return jsonError(400, "Choose a username.", "invalid");
    const answer = yield* call(access, "/me/username", { username: body.username });
    if (!answer.ok) return failed(answer);
    if (!answer.response.ok) return cloudRefusal(answer);
    const publisher = readMe(answer.reply);
    return publisher
      ? HttpServerResponse.jsonUnsafe(publisher, { headers: NO_STORE })
      : invalidReply();
  });

  /** `POST /home/open-published`: downloads one release into a new project folder. */
  const open = Effect.fn("ink.http.openPublished")(function* (request: Request) {
    const access = yield* authorizeInkCloud(auth, request, options, { signedOut: null });
    if ("denied" in access) return access.denied;
    const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
    if (
      !isRecord(body) ||
      typeof body.owner !== "string" ||
      typeof body.project !== "string" ||
      !isInkProjectName(body.owner, body.project) ||
      !(body.release === null || (Number.isSafeInteger(body.release) && Number(body.release) > 0))
    )
      return jsonError(400, "That isn’t a project’s address.", "invalid");
    const server = serverOf(access.cloud);
    if (typeof body.origin === "string" && body.origin !== server) {
      const error = `Ink Build opens projects from ${new URL(server).host} only.`;
      return jsonError(400, error, "other-server");
    }
    const answer = yield* call(
      access,
      `/projects/${body.owner}/${body.project}/releases/${body.release === null ? "latest" : String(body.release)}`,
      undefined,
      TRANSFER_TIMEOUT_MS,
    );
    if (!answer.ok) return failed(answer);
    if (!answer.response.ok) return cloudRefusal(answer);
    const project = readProject(answer.reply?.project);
    const release = readRelease(answer.reply?.release);
    const files = answer.reply?.files;
    // Exactly what was asked for, with its main model, before anything is made.
    if (
      !project ||
      !release ||
      project.owner !== body.owner ||
      project.name !== body.project ||
      release.n !== (body.release ?? project.latest) ||
      !isRecord(files) ||
      !release.file.endsWith(".ink") ||
      !Object.hasOwn(files, release.file) ||
      !Object.values(files).every((text): text is string => typeof text === "string")
    )
      return invalidReply();
    return answerResponse(
      yield* createPublishedProject(
        {
          title: project.title,
          files: files as Record<string, string>,
          file: release.file,
          origin: originOf(server, project, release.n),
        },
        deps.homeDir,
        { env: options.env ?? process.env },
      ).pipe(withGit),
    );
  });

  return { preview, setUpGit, publish, username, open };
}

export function makePublishRoutes(deps: InkHttpDeps, handlers: InkPublishHandlers) {
  return HttpRouter.addAll([
    HttpRouter.route("GET", "/api/ink/publish", (r) => handlers.preview(deps.engine, r)),
    HttpRouter.route("POST", "/api/ink/publish", (r) => handlers.publish(deps.engine, r)),
    HttpRouter.route("POST", "/api/ink/publish/git", (r) => handlers.setUpGit(deps.engine, r)),
    HttpRouter.route("POST", "/api/ink/cloud/username", handlers.username),
    HttpRouter.route("POST", "/api/ink/home/open-published", handlers.open),
  ]);
}
