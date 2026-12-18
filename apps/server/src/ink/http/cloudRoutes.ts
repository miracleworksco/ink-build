import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import {
  fetchInkCloudStatus,
  resolveInkCloudAuth,
  resolveInkCloudConfig,
  type InkCloudConfig,
} from "../inkCloud.ts";
import { type RunCli } from "../inkUtil.ts";
import {
  probeLocalInkCapabilities,
  type LocalInkBinaryCapabilities,
} from "../localCapabilities.ts";
import {
  NO_STORE,
  requireAuthenticatedSession,
  unauthorized,
  type EngineHandle,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";

/** Overrides for testing the authenticated account status route. */
export interface InkCloudHttpOptions {
  readonly probeRunCli?: RunCli;
  readonly localCapabilities?: LocalInkBinaryCapabilities | null;
  readonly fetch?: typeof globalThis.fetch;
  readonly resolveCloud?: () => InkCloudConfig | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export function makeCloudRoutes(deps: InkHttpDeps, options: InkCloudHttpOptions = {}) {
  const { auth, config, platform } = deps;
  const resolveCloud = options.resolveCloud ?? (() => resolveInkCloudConfig(options.env));

  const status = Effect.fn("ink.http.cloudStatus")(function* (
    handle: EngineHandle,
    request: Request,
  ) {
    if (!(yield* requireAuthenticatedSession(auth, request))) return unauthorized();
    const cloudAuth = resolveInkCloudAuth(request, options.env);
    const cloud = resolveCloud();
    const toolbelt = handle.getToolbelt();
    const [probe, localCaps] = yield* Effect.promise(() =>
      Promise.all([
        fetchInkCloudStatus({
          config: cloud,
          auth: cloudAuth,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        }),
        options.localCapabilities !== undefined
          ? Promise.resolve(options.localCapabilities)
          : probeLocalInkCapabilities({
              toolbelt,
              projectRoot: handle.projectRoot || config.cwd,
              platform,
              ...(options.env ? { env: options.env } : {}),
              ...(options.probeRunCli ? { runCli: options.probeRunCli } : {}),
            }),
      ]),
    );
    return HttpServerResponse.jsonUnsafe(
      {
        ...probe,
        local: localCaps
          ? {
              available: localCaps.probed,
              probed: localCaps.probed,
              commands: localCaps.commands,
              manifestDigest: localCaps.manifestDigest,
              binaryVersion: localCaps.binaryVersion,
            }
          : {
              available: false,
              probed: false,
              commands: [] as readonly string[],
            },
      },
      { headers: NO_STORE },
    );
  });

  return HttpRouter.addAll([
    HttpRouter.route("GET", "/api/ink/cloud/status", (r) => status(deps.engine, r)),
  ]);
}
