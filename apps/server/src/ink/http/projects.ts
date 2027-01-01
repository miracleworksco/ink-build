/** Projects Home routes: starter examples, managed project discovery/creation, reveal, and model thumbnails. */
import { AuthFilesystemReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { INK_THUMBNAIL_STALE_HEADER } from "../../httpCors.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { validateInkModelPath } from "../modelThumbnail.ts";
import { viewerEngineMissing } from "../engine/spawn.ts";
import {
  bridgeFailure,
  formatInkError,
  isDir,
  isRecord,
  rememberBounded,
  type BridgeAnswer,
} from "../inkUtil.ts";
import {
  discoverManagedProjects,
  listStarterExamples,
  parseEngineExamples,
  parseProjectRoots,
  parseRevealPath,
  resolveExampleDirs,
  summarizeProject,
} from "../projectsHome.ts";
import {
  bundledInkRoots,
  bundledStarterExamples,
  copyExampleToProject,
  createProjectFolder,
  defaultProjectsParent,
} from "../projectsHomeCreate.ts";
import {
  NO_STORE,
  etagMatches,
  homeHandler,
  queryParams,
  requireSignedAssetParam,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";

/** The card is still rendering: the client retries shortly instead of holding a connection. */
const stillRendering = () =>
  HttpServerResponse.empty({ status: 202, headers: { ...NO_STORE, "retry-after": "1" } });

export function makeProjectRoutes(deps: InkHttpDeps) {
  const { auth, engine, config, homeDir, externalLauncher, thumbnails, processRunner } = deps;
  const withGit = Effect.provideService(ProcessRunner.ProcessRunner, processRunner);

  /** Bundled examples: the engine's list (newer engines) plus the example folders found here. */
  const starterExamples = Effect.fn("ink.http.starterExamples")(function* () {
    const status = engine.status();
    const fromEngine = status.available ? yield* engine.proxyJson("GET", "/examples") : null;
    return listStarterExamples({
      engineExamples:
        fromEngine?.status === 200
          ? parseEngineExamples(new TextDecoder().decode(fromEngine.body))
          : [],
      exampleDirs: resolveExampleDirs({
        env: process.env,
        near: [status.project, config.cwd],
        inkCli: status.inkCli,
        homeDir,
        packaged: bundledInkRoots(process.env).length > 0,
      }),
    });
  });

  /** Each example's model as Home last listed it: bundled ones as copies outside the installed app. */
  const listedModels = new Map<string, string>();

  const reveal = Effect.fn("ink.http.reveal")(function* (body: unknown) {
    const parsed = parseRevealPath(body);
    if (!parsed) return bridgeFailure(400, "Expected an absolute folder path.");
    if (!isDir(parsed.path)) return bridgeFailure(404, "That project folder does not exist.");
    if (Option.isNone(externalLauncher)) {
      return {
        status: 200,
        body: {
          revealed: false,
          path: parsed.path,
          reason: "File manager launcher is unavailable in this server environment.",
        },
      };
    }
    return yield* externalLauncher.value
      .launchEditor({ editor: "file-manager", cwd: parsed.path, reveal: true })
      .pipe(
        Effect.as<BridgeAnswer>({
          status: 200,
          body: { revealed: true, path: parsed.path },
        }),
        Effect.catch((error) =>
          Effect.succeed<BridgeAnswer>({
            status: 200,
            body: {
              revealed: false,
              path: parsed.path,
              reason: formatInkError(error),
            },
          }),
        ),
      );
  });

  // Home spans multiple projects. Keep the root from discovery, never infer it from
  // a thumbnail URL that could itself name a linked intermediate directory.
  const modelRoots = new Map<string, string>();
  const rememberModelRoot = (root: string, path: string | null) => {
    if (path) rememberBounded(modelRoots, path, root, 1024);
  };

  const modelThumbnail = Effect.fn("ink.http.modelThumbnail")(function* (request: Request) {
    // Unsigned, it renders any model path it is given: a disk read like `/home/projects`.
    const path = yield* requireSignedAssetParam(deps, request, {
      param: "path",
      scope: "model-thumbnail",
      projectId: null,
      sessionScope: AuthFilesystemReadScope,
    });
    if (typeof path !== "string") return path;
    // Never wait on a render here: a held request would block the browser's few connections to
    // this host, so cards already cached on disk would queue behind cold renders.
    const status = engine.status();
    const model =
      validateInkModelPath(path, modelRoots.get(path) ?? status.project ?? engine.projectRoot) ??
      validateInkModelPath(path);
    if (!model) return HttpServerResponse.empty({ status: 404, headers: NO_STORE });
    const answer = thumbnails.lookup(model, status.inkCli);
    if (answer.state === "rendering") {
      return stillRendering();
    }
    if (answer.state === "unavailable")
      return HttpServerResponse.empty({ status: 404, headers: NO_STORE });
    if (answer.state === "stale") {
      if (answer.rendering && etagMatches(request, answer.etag)) {
        return stillRendering();
      }
      // The model's last render while the edit renders: shown at once, never cached as this version.
      return HttpServerResponse.uint8Array(answer.png, {
        status: 200,
        contentType: "image/png",
        headers: {
          ...NO_STORE,
          etag: answer.etag,
          // A failed render still leaves the previous PNG stale. Never persist it as this edit.
          [INK_THUMBNAIL_STALE_HEADER]: answer.rendering ? "1" : "paused",
        },
      });
    }
    const headers = {
      etag: answer.etag,
      // `v` is the project's newest file time, so an edit asks for a new URL instead of revalidating.
      "cache-control": queryParams(request).has("v")
        ? "private, max-age=86400, immutable"
        : "private, no-cache",
    };
    if (etagMatches(request, answer.etag)) {
      return HttpServerResponse.empty({ status: 304, headers });
    }
    return HttpServerResponse.uint8Array(answer.png, {
      status: 200,
      contentType: "image/png",
      headers,
    });
  });

  return HttpRouter.addAll([
    HttpRouter.route(
      "GET",
      "/api/ink/examples",
      homeHandler(auth, null, () =>
        starterExamples().pipe(
          Effect.flatMap((sources) => {
            const skipped: string[] = [];
            let examples;
            try {
              examples = bundledStarterExamples(sources, config.stateDir, process.env, undefined, {
                skipped: (example, error) =>
                  skipped.push(`${example.id}: ${formatInkError(error)}`),
              });
            } catch (error) {
              return Effect.succeed(bridgeFailure(500, formatInkError(error)));
            }
            for (const example of examples) {
              rememberBounded(listedModels, example.id, example.modelPath, 1024);
              rememberModelRoot(example.dirPath, example.modelPath);
            }
            // A source build without Ink has no starters and no viewer; Home says how to get both.
            const viewerMissing = viewerEngineMissing(engine.status());
            const answer = { status: 200, body: { examples, viewerMissing } };
            return skipped.length === 0
              ? Effect.succeed(answer)
              : Effect.as(
                  Effect.logWarning("Left out bundled examples that could not be copied", {
                    skipped,
                  }),
                  answer,
                );
          }),
        ),
      ),
    ),
    HttpRouter.route(
      "GET",
      "/api/ink/home/defaults",
      homeHandler(auth, null, () =>
        Effect.sync(() => {
          const managedDir = defaultProjectsParent(homeDir, process.env);
          return { status: 200, body: { defaultParentDir: managedDir, managedDir, homeDir } };
        }),
      ),
    ),
    HttpRouter.route(
      "GET",
      "/api/ink/home/discovered",
      homeHandler(auth, null, () =>
        Effect.sync(() => {
          const managedDir = defaultProjectsParent(homeDir, process.env);
          const projects = discoverManagedProjects(managedDir);
          for (const project of projects) rememberModelRoot(project.root, project.primaryModelPath);
          return { status: 200, body: { managedDir, projects } };
        }),
      ),
    ),
    HttpRouter.route(
      "POST",
      "/api/ink/home/projects",
      // Reads whatever folders it is handed, so it needs the same permission as browsing the disk.
      homeHandler(auth, AuthFilesystemReadScope, (body) =>
        Effect.sync(() => {
          const roots = parseProjectRoots(body);
          if (!roots) return bridgeFailure(400, "Expected { roots: string[] }");
          const projects = roots.map(summarizeProject);
          for (const project of projects) rememberModelRoot(project.root, project.primaryModelPath);
          return { status: 200, body: { projects } };
        }),
      ),
    ),
    HttpRouter.route(
      "POST",
      "/api/ink/home/create-project",
      homeHandler(auth, AuthOrchestrationOperateScope, (body) =>
        createProjectFolder(body, homeDir, { env: process.env }).pipe(withGit),
      ),
    ),
    HttpRouter.route(
      "POST",
      "/api/ink/home/copy-example",
      homeHandler(auth, AuthOrchestrationOperateScope, (body) =>
        Effect.gen(function* () {
          const examples = yield* starterExamples();
          const answer = yield* copyExampleToProject(body, examples, homeDir, {
            env: process.env,
          }).pipe(withGit);
          if (answer.status === 200 && isRecord(answer.body)) {
            const targetModel =
              typeof answer.body.primaryModelPath === "string"
                ? answer.body.primaryModelPath
                : null;
            const exampleId =
              isRecord(body) && typeof body.exampleId === "string" ? body.exampleId.trim() : null;
            const sourceExample = exampleId
              ? examples.find((candidate) => candidate.id === exampleId)
              : undefined;
            if (targetModel && sourceExample) {
              // Home rendered the listed copy of a bundled example, so its card is the one to reuse.
              const listed = listedModels.get(sourceExample.id) ?? sourceExample.modelPath;
              thumbnails.seedLatest(targetModel, listed);
            }
            if (typeof answer.body.path === "string") {
              rememberModelRoot(answer.body.path, targetModel);
            }
          }
          return answer;
        }),
      ),
    ),
    HttpRouter.route(
      "POST",
      "/api/ink/home/reveal",
      homeHandler(auth, AuthOrchestrationOperateScope, reveal),
    ),
    HttpRouter.route("GET", "/api/ink/model-thumbnail", modelThumbnail),
  ]);
}
