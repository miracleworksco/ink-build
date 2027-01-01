import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { isAbsolutePath } from "@t3tools/shared/path";
import * as ByteSize from "effect/ByteSize";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { z } from "zod";

import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { canonicalizePath, isDir, isRecord } from "../inkUtil.ts";
import { checkProjectImports, ProjectSync } from "../projectSync.ts";
import { managedProject, syncCloud, syncConfig } from "../syncCloud.ts";
import {
  authorizeSession,
  jsonError,
  NO_STORE,
  readPostJson,
  type InkCloudRequestOptions,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";

// A client selects a cloud project, never a local folder, endpoint or credential in the body.
const text = z.string().refine((value) => value.trim().length > 0);
const identity = { installationId: text, accountId: text };
const selected = { ...identity, projectId: text };
const save = z.int32().positive();
const openRequest = z.strictObject({
  ...selected,
  expectedSave: z.int32().nonnegative(),
  release: save.optional(),
  confirm: text.optional(),
});
const syncRequest = z.union([
  z.strictObject({ action: z.enum(["preview", "auto", "save"]) }),
  z.strictObject({ action: z.literal("preview"), ...selected }),
  z.strictObject({ action: z.literal("create"), ...identity, name: text, review: text }),
  z.strictObject({ action: z.literal("link"), ...selected, expectedSave: save, review: text }),
  z.strictObject({ action: z.literal("history"), offset: z.int32().nonnegative().optional() }),
  z.strictObject({ action: z.literal("restore"), ...selected, save, expectedSave: save }),
  z.strictObject({
    action: z.literal("resolve"),
    choice: z.enum(["copy", "reapply"]),
    review: text,
  }),
  z.strictObject({ action: z.literal("disconnect"), review: text.optional() }),
]);

const readBody = (request: Request) => {
  if (
    request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json"
  )
    return Effect.succeed(null);
  return readPostJson(request).pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(16 * 1024)),
  );
};

const respond = (run: (signal: AbortSignal) => unknown) =>
  Effect.promise(async (signal) => {
    try {
      return HttpServerResponse.jsonUnsafe(await run(signal), { headers: NO_STORE });
    } catch (error) {
      const { status, code } = isRecord(error) ? error : {};
      const httpStatus =
        typeof status === "number" && Number.isInteger(status) && status >= 400 && status < 600
          ? status
          : 500;
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Ink Build couldn’t sync this project.";
      return jsonError(httpStatus, message, typeof code === "string" ? code : undefined);
    }
  });

export const makeSyncRoutes = Effect.fn("ink.http.makeSyncRoutes")(function* (
  deps: InkHttpDeps,
  options: InkCloudRequestOptions = {},
) {
  // One journal and set of per-folder queues per host, only needed once someone uses sync.
  let manager: ProjectSync | undefined;
  const sync = () =>
    (manager ??= new ProjectSync(
      deps.config.stateDir,
      deps.homeDir,
      checkProjectImports(() => deps.engine.status().inkCli ?? deps.engine.getToolbelt().inkBin),
    ));
  const store = yield* Effect.serviceOption(ProjectionStoreV2);
  const authorize = Effect.fn("ink.http.authorizeSync")(function* (request: Request) {
    const denied = yield* authorizeSession(deps.auth, request, AuthOrchestrationOperateScope);
    return denied?.status === 401 ? jsonError(401, "Sign in to Ink Build first.") : denied;
  });

  // Include archived threads, which can still be running. An agent in another worktree
  // of this project is editing a separate copy.
  const pauseReason = Effect.fn("ink.http.syncPauseReason")(function* (
    root: string,
    projectId: string | undefined,
  ) {
    if (Option.isNone(store)) return null;
    const snapshot = yield* store.value
      .getShellSnapshot({ activityCandidatesOnly: true })
      .pipe(Effect.option);
    if (Option.isNone(snapshot)) return "Couldn’t check whether an agent is editing this project.";
    for (const thread of [...snapshot.value.threads, ...snapshot.value.archivedThreads]) {
      if (!thread.activityRunStatus) continue;
      if (thread.worktreePath === null && projectId !== undefined) {
        if (thread.projectId !== projectId) continue;
      } else {
        const folder = thread.worktreePath ?? (yield* deps.resolveProjectRoot(thread.projectId));
        if (!folder || canonicalizePath(folder) !== canonicalizePath(root)) continue;
      }
      return "Sync is paused while an agent edits this folder.";
    }
    return null;
  });

  // A private workspace can finish a design after every client disconnects.
  // Drive the same quiet window, journal, review and per-folder queue as a tab.
  // A personal host has no operator grant and must never sync unattended.
  const config = syncConfig(options);
  if (config.managed && config.configured && Option.isSome(store)) {
    const tick = Effect.gen(function* () {
      const assigned = managedProject(options);
      const root = assigned && sync().linkedRoot(assigned);
      if (!root || (yield* pauseReason(root, undefined))) return;
      yield* Effect.promise((signal) =>
        sync().run(root, syncCloud({ headers: {} }, signal, options), { action: "auto" }),
      );
    });
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.sleep("6 seconds").pipe(
          Effect.andThen(tick),
          // A missing grant or a temporarily unavailable service can recover on
          // the next pass. A connected client gets details from its own poll.
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            () => Effect.void,
          ),
        ),
      ),
    );
  }

  const host = Effect.fn("ink.http.hostSync")(function* (
    request: Request,
    action: "config" | "list" | "open",
  ) {
    const denied = yield* authorize(request);
    if (denied) return denied;
    if (action === "config") return yield* respond(() => syncConfig(options));
    if (action === "list")
      return yield* respond((signal) => sync().list(syncCloud(request, signal, options)));
    const body = openRequest.safeParse(yield* readBody(request));
    if (!body.success) return jsonError(400, "Choose a cloud project and save.", "invalid");
    return yield* respond((signal) => sync().open(syncCloud(request, signal, options), body.data));
  });

  // The default engine can switch projects. If a running viewer can't say which one is
  // selected, never fall back to its startup folder for a write.
  const defaultRoot = Effect.fn("ink.http.defaultSyncRoot")(function* () {
    const status = deps.engine.status();
    if (!status.available) return status.project;
    const state = yield* deps.engine.probeEngineJson("/state");
    return typeof state?.project === "string" ? state.project : null;
  });

  const project = Effect.fn("ink.http.projectSync")(function* (
    request: Request,
    projectId?: string,
  ) {
    const denied = yield* authorize(request);
    if (denied) return denied;
    if (request.method !== "GET" && request.method !== "POST")
      return jsonError(405, "Use GET or POST for project sync.");
    const post = request.method === "POST" ? syncRequest.safeParse(yield* readBody(request)) : null;
    if (post && !post.success) return jsonError(400, "Invalid project sync request.", "invalid");

    // Scoped requests always use the registered workspace, even with a subfolder open.
    const root = yield* projectId === undefined
      ? defaultRoot()
      : deps.resolveProjectRoot(projectId);
    if (!root && projectId !== undefined) return jsonError(404, "Unknown project.", "not-found");
    if (!root || !isAbsolutePath(root) || !isDir(root))
      return jsonError(409, "Open a project before syncing.", "no-project");
    const status = async () => {
      const { managed, configured } = syncConfig(options);
      return { ...(await sync().status(root, managed)), configured };
    };
    if (!post) return yield* respond(status);
    const { action } = post.data;
    // History may also need to finish an interrupted transfer.
    if (action !== "preview" && action !== "disconnect") {
      const message = yield* pauseReason(root, projectId);
      if (message)
        return yield* respond(async () => ({ ...(await status()), state: "paused", message }));
    }
    return yield* respond((signal) =>
      sync().run(root, syncCloud(request, signal, options), post.data),
    );
  });

  const layer = HttpRouter.addAll([
    HttpRouter.route("GET", "/api/ink/cloud/sync", (r) => host(r, "config")),
    HttpRouter.route("GET", "/api/ink/cloud/projects", (r) => host(r, "list")),
    HttpRouter.route("POST", "/api/ink/home/open-cloud", (r) => host(r, "open")),
    HttpRouter.route("GET", "/api/ink/sync", (r) => project(r)),
    HttpRouter.route("POST", "/api/ink/sync", (r) => project(r)),
  ]);
  return { project, layer };
});
