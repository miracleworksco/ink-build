// oxlint-disable effecttsgo/node-builtin-import -- Builds throwaway project folders and verifies temp dir cleanup for share tests.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";

import type { InkProxyResult } from "../engine/types.ts";
import { INK_CLOUD_TOKEN_HEADER, resolveInkCloudConfig } from "../inkCloud.ts";
import type { RunCli } from "../inkUtil.ts";
import { cliRun, createTempDirTracker, ownerSession } from "../testHelpers.ts";
import { makeShareHandlers, type InkShareHttpOptions } from "./shareRoutes.ts";
import type { EngineHandle, InkHttpDeps, Request } from "./shared.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-share-route-");
afterEach(cleanup);

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const TINY_INKB = Buffer.concat([
  Buffer.from("INKB", "ascii"),
  Buffer.from([3, 0, 0, 0, 9, 8, 7, 6]),
]);

function makeRequest(
  options: {
    readonly method?: string;
    readonly url?: string;
    readonly body?: unknown;
    readonly headers?: Record<string, string>;
  } = {},
): Request {
  const init: RequestInit = {
    method: options.method ?? "POST",
    headers: {
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...options.headers,
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  };
  return HttpServerRequest.fromWeb(
    new globalThis.Request(options.url ?? "http://127.0.0.1/api/ink/share", init),
  );
}

function makeFakeHandle(
  state: Record<string, unknown>,
  inkCli: string | null = "/opt/ink/bin/ink",
): EngineHandle {
  const stateResult: InkProxyResult = {
    status: 200,
    contentType: "application/json",
    body: new TextEncoder().encode(JSON.stringify(state)),
    engineInstance: 1,
  };
  return {
    projectRoot: typeof state.project === "string" ? state.project : "",
    status: () =>
      ({
        inkCli,
        binaryPath: inkCli,
        project: typeof state.project === "string" ? state.project : null,
        engineInstance: 1,
      }) as ReturnType<EngineHandle["status"]>,
    proxyRequest: () => Effect.succeed(stateResult),
  } as unknown as EngineHandle;
}

function makeFakeDeps(authenticated = true): InkHttpDeps {
  return {
    auth: {
      getSessionState: () =>
        Effect.succeed(authenticated ? ownerSession : { authenticated: false as const }),
    },
    platform: "linux",
  } as unknown as InkHttpDeps;
}

async function readJsonResponse(response: HttpServerResponse.HttpServerResponse): Promise<{
  readonly status: number;
  readonly body: Record<string, unknown> | null;
}> {
  const bodyObj = response.body as { readonly _tag?: string; readonly body?: Uint8Array };
  if (bodyObj._tag === "Uint8Array" && bodyObj.body) {
    return {
      status: response.status,
      body: JSON.parse(new TextDecoder().decode(bodyObj.body)) as Record<string, unknown>,
    };
  }
  return { status: response.status, body: null };
}

function runCreate(
  deps: InkHttpDeps,
  handle: EngineHandle,
  request: Request,
  options: InkShareHttpOptions = {},
) {
  const handlers = makeShareHandlers(deps, options);
  return handlers.createShare(handle, request).pipe(
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.flatMap((response) => Effect.promise(() => readJsonResponse(response))),
  );
}

function runDelete(
  deps: InkHttpDeps,
  request: Request,
  id: string,
  options: InkShareHttpOptions = {},
) {
  const handlers = makeShareHandlers(deps, options);
  return handlers
    .deleteShare(request, id)
    .pipe(Effect.flatMap((response) => Effect.promise(() => readJsonResponse(response))));
}

describe("POST /api/ink/share and DELETE /api/ink/share/:id", () => {
  it.effect("rejects unauthenticated local sessions with 401", () =>
    Effect.gen(function* () {
      const res = yield* runCreate(makeFakeDeps(false), makeFakeHandle({}), makeRequest(), {
        resolveCloud: () => resolveInkCloudConfig({ INK_CLOUD_API_URL: "https://inkbuild.com" }),
      });
      expect(res.status).toBe(401);
    }),
  );

  it.effect("returns actionable signed-out 401 when no Ink Cloud token is present", () =>
    Effect.gen(function* () {
      const res = yield* runCreate(makeFakeDeps(true), makeFakeHandle({}), makeRequest(), {
        resolveCloud: () => resolveInkCloudConfig({ INK_CLOUD_API_URL: "https://inkbuild.com" }),
        env: {},
      });
      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        code: "signed-out",
        error: "Sign in to your Ink Account to create a shareable 3D link.",
      });
    }),
  );

  it.effect(
    "resolves default Ink Cloud URL on remote/dev hosts when a bearer token is forwarded, while still honoring INK_CLOUD_API_URL=off",
    () =>
      Effect.gen(function* () {
        const project = makeTempDir();
        const model = NodePath.join(project, "remote.ink");
        NodeFS.writeFileSync(model, "(body remote (shape (box 1 1 1)))\n");

        const runCli: RunCli = async (_cli, args) => {
          if (args[0] === "share") {
            NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, TINY_INKB);
            return cliRun("{}");
          }
          return cliRun("", 1);
        };
        const seenUrls: string[] = [];
        const fetchMock = vi.fn<typeof globalThis.fetch>(async (url) => {
          seenUrls.push(String(url));
          return Response.json(
            { id: "Remote12345", url: "https://inkbuild.com/s/Remote12345", title: "remote" },
            { status: 201 },
          );
        });

        const okRes = yield* runCreate(
          makeFakeDeps(true),
          makeFakeHandle({ project, fileAbs: model }),
          makeRequest({ headers: { [INK_CLOUD_TOKEN_HEADER]: "workos_tok_remote" } }),
          { runCli, fetch: fetchMock, env: {} },
        );
        expect(okRes.status).toBe(201);
        expect(seenUrls).toEqual(["https://inkbuild.com/api/v1/shares"]);

        const disabledRes = yield* runCreate(
          makeFakeDeps(true),
          makeFakeHandle({ project, fileAbs: model }),
          makeRequest({ headers: { [INK_CLOUD_TOKEN_HEADER]: "workos_tok_remote" } }),
          { runCli, fetch: fetchMock, env: { INK_CLOUD_API_URL: "off" } },
        );
        expect(disabledRes.status).toBe(503);
        expect(disabledRes.body?.code).toBe("not-configured");
      }),
  );

  it.effect("refuses active models located outside the current project directory", () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      const outside = makeTempDir();
      const escapedFile = NodePath.join(outside, "secret.ink");
      NodeFS.writeFileSync(escapedFile, "(body x (shape (box 1 1 1)))\n");
      const res = yield* runCreate(
        makeFakeDeps(true),
        makeFakeHandle({ project, fileAbs: escapedFile }),
        makeRequest({ headers: { [INK_CLOUD_TOKEN_HEADER]: "workos_tok_abc" } }),
        {
          resolveCloud: () => resolveInkCloudConfig({ INK_CLOUD_API_URL: "https://inkbuild.com" }),
          env: {},
        },
      );
      expect(res.status).toBe(403);
      expect(res.body?.code).toBe("outside-project");
    }),
  );

  it.effect(
    "runs ink share + ink render in a cleaned temp dir, forwards x-ink-cloud-token + abort signals, and returns live share URL",
    () =>
      Effect.gen(function* () {
        const project = makeTempDir();
        const model = NodePath.join(project, "gantry.ink");
        NodeFS.writeFileSync(model, "(body gantry (shape (box 10 10 10)))\n");

        let observedTempDir: string | null = null;
        const cliCalls: Array<{
          readonly cli: string;
          readonly args: readonly string[];
          readonly cwd: string;
          readonly hasSignal: boolean;
        }> = [];
        const runCli: RunCli = async (cli, args, opts) => {
          cliCalls.push({ cli, args, cwd: opts.cwd, hasSignal: opts.signal !== undefined });
          const outIdx = args.indexOf("--out");
          const outPath = outIdx >= 0 ? args[outIdx + 1]! : "";
          observedTempDir = NodePath.dirname(outPath);
          if (args[0] === "share") {
            NodeFS.writeFileSync(outPath, TINY_INKB);
            const metaIdx = args.indexOf("--meta");
            if (metaIdx >= 0) {
              NodeFS.writeFileSync(
                args[metaIdx + 1]!,
                JSON.stringify({ format: "inkb", version: 29, name: "gantry" }),
              );
            }
            return cliRun("{}");
          }
          if (args[0] === "render") {
            NodeFS.writeFileSync(outPath, TINY_PNG);
            return cliRun("{}");
          }
          return cliRun("", 1, "unexpected command");
        };

        const fetchMock = vi.fn<typeof globalThis.fetch>(async (url, init) => {
          expect(String(url)).toBe("https://inkbuild.com/api/v1/shares");
          expect(init?.method).toBe("POST");
          const headers = init?.headers as Record<string, string>;
          expect(headers.authorization).toBe("Bearer workos_tok_secret_123");
          const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
          expect(payload.title).toBe("CoreXY Gantry");
          expect(payload.file).toBe("gantry.ink");
          expect(payload.inkbBase64).toBe(TINY_INKB.toString("base64"));
          expect(payload.previewPngBase64).toBe(TINY_PNG.toString("base64"));
          expect(payload.meta).toEqual({ format: "inkb", version: 29, name: "gantry" });
          return new Response(
            JSON.stringify({
              id: "AbCdEf12345",
              url: "https://inkbuild.com/s/AbCdEf12345",
              viewerUrl: "https://inkbuild.com/s/AbCdEf12345/",
              previewUrl: "https://inkbuild.com/s/AbCdEf12345/preview.png",
              title: "CoreXY Gantry",
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          );
        });

        const res = yield* runCreate(
          makeFakeDeps(true),
          makeFakeHandle({ project, fileAbs: model }),
          makeRequest({
            body: { title: "CoreXY Gantry" },
            headers: { [INK_CLOUD_TOKEN_HEADER]: "workos_tok_secret_123" },
          }),
          {
            runCli,
            fetch: fetchMock,
            resolveCloud: () =>
              resolveInkCloudConfig({ INK_CLOUD_API_URL: "https://inkbuild.com" }),
            env: {},
          },
        );

        expect(res.status).toBe(201);
        expect(res.body).toEqual({
          id: "AbCdEf12345",
          url: "https://inkbuild.com/s/AbCdEf12345",
          viewerUrl: "https://inkbuild.com/s/AbCdEf12345/",
          previewUrl: "https://inkbuild.com/s/AbCdEf12345/preview.png",
          title: "CoreXY Gantry",
        });
        expect(cliCalls.map((c) => c.args[0]).sort()).toEqual(["render", "share"]);
        expect(cliCalls.every((c) => c.hasSignal)).toBe(true);
        expect(observedTempDir).not.toBeNull();
        expect(NodeFS.existsSync(observedTempDir!)).toBe(false);
      }),
  );

  it.effect(
    "gracefully drops optional preview.png when inkb + preview exceeds the 20 MB server limit and truncates emoji titles safely",
    () =>
      Effect.gen(function* () {
        const project = makeTempDir();
        const model = NodePath.join(project, "heavy.ink");
        NodeFS.writeFileSync(model, "(body heavy (shape (box 10 10 10)))\n");

        const bigInkb = Buffer.alloc(15 * 1024 * 1024, 0x33);
        bigInkb.write("INKB", 0, "ascii");
        const bigPng = Buffer.alloc(6 * 1024 * 1024, 0x55);
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bigPng, 0);

        const runCli: RunCli = async (_cli, args) => {
          const outPath = args[args.indexOf("--out") + 1]!;
          if (args[0] === "share") {
            NodeFS.writeFileSync(outPath, bigInkb);
            return cliRun("{}");
          }
          NodeFS.writeFileSync(outPath, bigPng);
          return cliRun("{}");
        };

        let sentPayload: Record<string, unknown> | null = null;
        const fetchMock = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
          sentPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return Response.json(
            {
              id: "Heavy123456",
              url: "https://inkbuild.com/s/Heavy123456",
              previewUrl: null,
              title: sentPayload.title,
            },
            { status: 201 },
          );
        });

        const longEmojiTitle = "🚀".repeat(130);
        const res = yield* runCreate(
          makeFakeDeps(true),
          makeFakeHandle({ project, fileAbs: model }),
          makeRequest({
            body: { title: longEmojiTitle },
            headers: { [INK_CLOUD_TOKEN_HEADER]: "workos_tok_heavy" },
          }),
          { runCli, fetch: fetchMock, env: {} },
        );

        expect(res.status).toBe(201);
        expect(sentPayload).not.toBeNull();
        expect(sentPayload!.previewPngBase64).toBeUndefined();
        expect(Array.from(String(sentPayload!.title)).length).toBe(120);
        expect(String(sentPayload!.title).isWellFormed()).toBe(true);
      }),
  );

  it.effect("redacts the bearer token on network failure and cleans up the temp dir", () =>
    Effect.gen(function* () {
      const project = makeTempDir();
      const model = NodePath.join(project, "arm.ink");
      NodeFS.writeFileSync(model, "(body arm (shape (box 10 10 10)))\n");
      const secretToken = "workos_tok_never_leak_999";
      let observedTempDir: string | null = null;

      const runCli: RunCli = async (_cli, args) => {
        const outPath = args[args.indexOf("--out") + 1]!;
        observedTempDir = NodePath.dirname(outPath);
        if (args[0] === "share") {
          NodeFS.writeFileSync(outPath, TINY_INKB);
          return cliRun("{}");
        }
        return cliRun("", 1, "render skipped");
      };

      const fetchMock = vi.fn<typeof globalThis.fetch>(async () => {
        throw new Error(`ECONNREFUSED with ${secretToken}`);
      });

      const res = yield* runCreate(
        makeFakeDeps(true),
        makeFakeHandle({ project, fileAbs: model }),
        makeRequest({ headers: { [INK_CLOUD_TOKEN_HEADER]: secretToken } }),
        {
          runCli,
          fetch: fetchMock,
          resolveCloud: () => resolveInkCloudConfig({ INK_CLOUD_API_URL: "https://inkbuild.com" }),
          env: {},
        },
      );

      expect(res.status).toBe(502);
      expect(res.body?.code).toBe("unreachable");
      expect(String(res.body?.error)).not.toContain(secretToken);
      expect(String(res.body?.error)).toContain("[REDACTED]");
      expect(NodeFS.existsSync(observedTempDir!)).toBe(false);
    }),
  );

  it.effect(
    "maps Ink Cloud 401 to unauthorized, ink share failure to 422, and DELETE /api/ink/share/:id forwards unshare",
    () =>
      Effect.gen(function* () {
        const project = makeTempDir();
        const model = NodePath.join(project, "bracket.ink");
        NodeFS.writeFileSync(model, "(body bracket (shape (box 10 10 10)))\n");

        const message = "unclosed '(' opened at 1:1";
        const error = { message, at: { file: model, line: 1, col: 1 } };
        const unit = "unknown unit 'kg/cm4' in '4kg/cm4': did you mean 'kg/m3'?";
        const speed = `2mm/s (${model}:1) is a speed`;
        for (const [failure, reason] of [
          [cliRun("", 1, "syntax error on line 1"), "syntax error on line 1"],
          [cliRun(JSON.stringify({ ok: false, error }), 1), message],
          [cliRun(JSON.stringify({ ok: false, error: { message: unit } }), 1), unit],
          [
            cliRun(JSON.stringify({ ok: false, error: { message: speed } }), 1),
            "2mm/s (bracket.ink:1) is a speed",
          ],
        ] as const) {
          const failedRes = yield* runCreate(
            makeFakeDeps(true),
            makeFakeHandle({ project, fileAbs: model }),
            makeRequest({ headers: { [INK_CLOUD_TOKEN_HEADER]: "workos_tok_abc" } }),
            {
              runCli: async (_cli, args) => (args[0] === "share" ? failure : cliRun("", 1)),
              fetch: vi.fn<typeof globalThis.fetch>(),
              env: {},
            },
          );
          expect(failedRes.status).toBe(422);
          expect(failedRes.body?.code).toBe("share-export-failed");
          expect(failedRes.body?.error).toBe(`Could not build 3D share bundle: ${reason}`);
        }

        const okShareCli: RunCli = async (_cli, args) => {
          if (args[0] === "share") {
            NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, TINY_INKB);
            return cliRun("{}");
          }
          return cliRun("", 1);
        };

        const unauthRes = yield* runCreate(
          makeFakeDeps(true),
          makeFakeHandle({ project, fileAbs: model }),
          makeRequest({ headers: { [INK_CLOUD_TOKEN_HEADER]: "workos_tok_expired" } }),
          {
            runCli: okShareCli,
            fetch: vi.fn<typeof globalThis.fetch>(async () => new Response("{}", { status: 401 })),
            resolveCloud: () =>
              resolveInkCloudConfig({ INK_CLOUD_API_URL: "https://inkbuild.com" }),
            env: {},
          },
        );
        expect(unauthRes.status).toBe(401);
        expect(unauthRes.body?.code).toBe("unauthorized");

        const timeoutRes = yield* runCreate(
          makeFakeDeps(true),
          makeFakeHandle({ project, fileAbs: model }),
          makeRequest({ headers: { [INK_CLOUD_TOKEN_HEADER]: "workos_tok_slow" } }),
          {
            runCli: okShareCli,
            fetch: vi.fn<typeof globalThis.fetch>(async () =>
              Response.json({ error: "timed out reading share upload body" }, { status: 408 }),
            ),
            resolveCloud: () =>
              resolveInkCloudConfig({ INK_CLOUD_API_URL: "https://inkbuild.com" }),
            env: {},
          },
        );
        expect(timeoutRes.status).toBe(504);
        expect(timeoutRes.body?.code).toBe("upload-timeout");
        expect(String(timeoutRes.body?.error)).toContain("timed out");

        // DELETE /api/ink/share/:id forwards DELETE to Ink Cloud and validates share ids.
        const badIdRes = yield* runDelete(
          makeFakeDeps(true),
          makeRequest({
            method: "DELETE",
            headers: { [INK_CLOUD_TOKEN_HEADER]: "workos_tok_del" },
          }),
          "../bad",
          { env: {} },
        );
        expect(badIdRes.status).toBe(400);

        const deleteFetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
          expect(String(url)).toBe("https://inkbuild.com/api/v1/shares/AbCdEf12345");
          expect(init?.method).toBe("DELETE");
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer workos_tok_del");
          return Response.json({ id: "AbCdEf12345", deleted: true }, { status: 200 });
        });
        const delRes = yield* runDelete(
          makeFakeDeps(true),
          makeRequest({
            method: "DELETE",
            headers: { [INK_CLOUD_TOKEN_HEADER]: "workos_tok_del" },
          }),
          "AbCdEf12345",
          { fetch: deleteFetch, env: {} },
        );
        expect(delRes.status).toBe(200);
        expect(delRes.body).toEqual({ id: "AbCdEf12345", deleted: true });
      }),
  );
});
