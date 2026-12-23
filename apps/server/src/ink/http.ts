/** Ink HTTP layer; route modules live in `./http/` (`projectScope.ts` serves `/api/ink/p/:projectId/*`). */
import { ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter } from "effect/http";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ExternalLauncher from "../process/externalLauncher.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { makeExportBridge } from "./export.ts";
import { makePrintRoutes } from "./http/printRoutes.ts";
import { makePrinterRoutes } from "./printersRoutes.ts";
import { makeCloudRoutes } from "./http/cloudRoutes.ts";

import { makeEngineHandlers, makeEngineRoutes } from "./http/engineRoutes.ts";
import { makeOverlayExportHandlers, makeOverlayExportRoutes } from "./http/overlaysAndExport.ts";
import { collectStartupThumbnailModels, makeProjectRoutes } from "./http/projects.ts";
import { makeProjectScopedDispatcher } from "./http/projectScope.ts";
import { makeProjectFolderRoutes } from "./http/projectFolders.ts";
import { makePublishHandlers, makePublishRoutes } from "./http/publishRoutes.ts";
import { makeReferenceRoutes } from "./http/referenceRoutes.ts";
import { makeShareHandlers, makeShareRoutes } from "./http/shareRoutes.ts";
import { makeVendorCredentialRoutes } from "./http/vendorCredentials.ts";
import type { InkHttpDeps, InkHttpOptions } from "./http/shared.ts";
import * as InkEngineService from "./InkEngineService.ts";
import { runInkCli } from "./inkUtil.ts";
import { makeJointsLoader } from "./joints.ts";
import { makeOverlayBridge } from "./overlays.ts";
import { makeProcurementBridge } from "./procurement.ts";
import { makeRequirementsBridge } from "./requirements.ts";
import { homeDirectory } from "./projectsHome.ts";
import { makeModelThumbnails } from "./modelThumbnail.ts";
import { makeVendorSecrets } from "./vendorSecrets.ts";
import { registerShopRuntime } from "./shopContext.ts";

export function makeInkHttpLayer(options: InkHttpOptions = {}) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const engine = yield* InkEngineService.InkEngineService;
      const externalLauncher = yield* Effect.serviceOption(ExternalLauncher.ExternalLauncher);
      const platformOpt = yield* Effect.serviceOption(HostProcess.Platform);
      const archOpt = yield* Effect.serviceOption(HostProcess.Architecture);
      const signer = yield* Effect.serviceOption(AssetSigner.AssetSigner);
      const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
      const config = yield* ServerConfig.ServerConfig;
      const processRunner = yield* ProcessRunner.ProcessRunner;
      const secretStore = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
      const vendorSecrets = Option.isSome(secretStore)
        ? yield* makeVendorSecrets(secretStore.value)
        : null;

      const resolveProjectRoot = (projectId: string): Effect.Effect<string | null> => {
        if (options.resolveProjectRoot) {
          return options.resolveProjectRoot(projectId);
        }
        if (Option.isNone(projectService)) {
          return Effect.succeed(null);
        }
        return projectService.value.getById(ProjectId.make(projectId)).pipe(
          Effect.map((opt) => (Option.isSome(opt) ? opt.value.workspaceRoot : null)),
          Effect.orElseSucceed(() => null),
        );
      };

      const resolvedHomeDir = options.homeDir ?? homeDirectory();
      const thumbnails = makeModelThumbnails({
        baseDir: config.baseDir,
        runCli: options.runThumbnailCli ?? runInkCli,
        ...(options.thumbnailMaxConcurrent !== undefined
          ? { maxConcurrent: options.thumbnailMaxConcurrent }
          : {}),
        ...(options.thumbnailPrewarmMaxConcurrent !== undefined
          ? { prewarmMaxConcurrent: options.thumbnailPrewarmMaxConcurrent }
          : {}),
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => thumbnails.dispose()));

      const deps: InkHttpDeps = {
        auth,
        engine,
        signer,
        externalLauncher,
        config,
        platform: Option.getOrElse(platformOpt, (): NodeJS.Platform => "linux"),
        arch: Option.getOrElse(archOpt, (): string => "x64"),
        homeDir: resolvedHomeDir,
        procurement: makeProcurementBridge(runInkCli, Date.now, {
          baseDir: config.baseDir,
          ...(vendorSecrets ? { vendorCredentials: vendorSecrets } : {}),
        }),
        exporter: makeExportBridge(),
        overlayBridge: makeOverlayBridge(),
        requirements: makeRequirementsBridge(),
        thumbnails,
        joints: makeJointsLoader(
          options.runJointsCheck ? { runCheck: options.runJointsCheck } : {},
        ),
        processRunner,
        resolveProjectRoot,
      };

      // Desktop opens on setup. Let the Home requests warm their own cards
      // instead of walking saved project paths before the user gets there.
      if (options.startupPrewarm && config.mode !== "desktop") {
        const prewarmOnStartup = Effect.gen(function* () {
          // Yield past layer construction so HTTP listen and initial requests never wait on disk scans.
          yield* Effect.yieldNow;
          const status = engine.status();
          if (!status.inkCli) return;
          const registeredRoots = Option.isSome(projectService)
            ? yield* projectService.value.listShells().pipe(
                Effect.map((shells) =>
                  shells
                    .filter((shell) => shell.archivedAt == null)
                    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
                    .map((shell) => shell.workspaceRoot),
                ),
                Effect.orElseSucceed((): string[] => []),
              )
            : [];
          const modelPaths = collectStartupThumbnailModels({
            registeredProjectRoots: registeredRoots,
            stateDir: config.stateDir,
            homeDir: resolvedHomeDir,
            near: [status.project, config.cwd],
            inkCli: status.inkCli,
          });
          thumbnails.prewarm(modelPaths, status.inkCli);
        }).pipe(Effect.ignoreCause({ log: true }));
        yield* Effect.forkScoped(prewarmOnStartup);
      }

      const printers = makePrinterRoutes(deps);
      const print = makePrintRoutes(deps);
      const unregisterShop = registerShopRuntime({
        baseDir: config.baseDir,
        printers: printers.hub,
        vendorSecrets,
        resolveProjectRoot,
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unregisterShop();
          printers.dispose();
          print.dispose();
        }),
      );
      const engineHandlers = makeEngineHandlers(deps);
      const overlayExportHandlers = makeOverlayExportHandlers(deps);
      const shareHandlers = makeShareHandlers(deps, options.share);
      const publishHandlers = makePublishHandlers(deps, options.publish);

      return Layer.mergeAll(
        printers.layer,
        print.layer,
        HttpRouter.add(
          "*",
          "/api/ink/p/*",
          makeProjectScopedDispatcher(
            deps,
            engineHandlers,
            overlayExportHandlers,
            print.handle,
            shareHandlers,
            publishHandlers,
          ),
        ),
        makeProjectRoutes(deps),
        makeProjectFolderRoutes(deps),
        makeReferenceRoutes(deps),
        makeEngineRoutes(deps, engineHandlers),
        makeOverlayExportRoutes(deps, overlayExportHandlers),
        makeCloudRoutes(deps, options.cloud),
        makeShareRoutes(deps, shareHandlers),
        makePublishRoutes(deps, publishHandlers),
        makeVendorCredentialRoutes(deps, vendorSecrets),
      );
    }),
  );
}

export const layer = makeInkHttpLayer({ startupPrewarm: true });
