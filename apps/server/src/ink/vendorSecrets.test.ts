import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { SecretStorePersistError, type ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { handleVendorCredentials } from "./http/vendorCredentials.ts";
import type { InkHttpDeps } from "./http/shared.ts";
import { makeProcurementBridge, type CliRun, type RunCli } from "./procurement.ts";
import { makeVendorSecrets, parseVendorCredentialInput } from "./vendorSecrets.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const MOUSER_KEY = "mouser-0123456789-a1b2";
const DIGIKEY = {
  DIGIKEY_CLIENT_ID: "dk-client-id",
  DIGIKEY_CLIENT_SECRET: "dk-secret-9876543210-zz99",
};

/** An in-memory secret store; `failWrites` makes every write fail the way a full disk would. */
function memoryStore(
  options: { failWrites?: boolean; holdFirstWrite?: Deferred.Deferred<void> } = {},
) {
  let writes = 0;
  const files = new Map<string, Uint8Array>();
  const persistError = (name: string) =>
    new SecretStorePersistError({ resource: `secret ${name}`, cause: new Error("disk full") });
  const store: ServerSecretStore["Service"] = {
    get: (name) => Effect.succeed(Option.fromNullishOr(files.get(name))),
    set: (name, value) =>
      options.failWrites
        ? Effect.fail(persistError(name))
        : (options.holdFirstWrite && writes++ === 0
            ? Deferred.await(options.holdFirstWrite)
            : Effect.void
          ).pipe(Effect.andThen(Effect.sync(() => void files.set(name, value)))),
    create: (name, value) => Effect.sync(() => void files.set(name, value)),
    getOrCreateRandom: () => Effect.die("unused"),
    remove: (name) => Effect.sync(() => void files.delete(name)),
  };
  return { store, files };
}

function auth(session: { authenticated: boolean; permissions?: string[] }) {
  return {
    getSessionState: () => Effect.succeed(session),
  } as unknown as InkHttpDeps["auth"];
}
const OWNER = auth({ authenticated: true, permissions: ["settings:write"] });

function call(
  secrets: Parameters<typeof handleVendorCredentials>[1],
  method: string,
  path = "",
  body?: unknown,
  who = OWNER,
) {
  const request = HttpServerRequest.fromWeb(
    new Request(`http://localhost/api/ink/vendor-credentials${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  return handleVendorCredentials(who, secrets, request).pipe(
    Effect.map((response) => HttpServerResponse.toWeb(response)),
    Effect.flatMap((response) =>
      Effect.promise(async () => ({ status: response.status, text: await response.text() })),
    ),
  );
}

describe("vendor secrets", () => {
  it.effect("shows presence and a short hint, never the key, and survives a restart", () =>
    Effect.gen(function* () {
      const { store, files } = memoryStore();
      const secrets = yield* makeVendorSecrets(store, { FABWORKS_OAUTH_TOKEN: "from-shell" });
      yield* secrets.save("mouser", { MOUSER_API_KEY: MOUSER_KEY });
      yield* secrets.save("digikey", DIGIKEY);
      yield* secrets.save("craftcloud", { CRAFTCLOUD_API_KEY: "short" });

      const status = secrets.status();
      expect(status).toEqual([
        { vendor: "fabworks", configured: false, last4: null, fromEnvironment: true },
        { vendor: "digikey", configured: true, last4: "zz99", fromEnvironment: false },
        { vendor: "mouser", configured: true, last4: "a1b2", fromEnvironment: false },
        // Too short to show any of it.
        { vendor: "craftcloud", configured: true, last4: null, fromEnvironment: false },
      ]);
      expect(JSON.stringify(status)).not.toContain(MOUSER_KEY);
      expect([...files.keys()].toSorted()).toEqual([
        "ink-vendor-craftcloud",
        "ink-vendor-digikey",
        "ink-vendor-mouser",
      ]);

      const restarted = yield* makeVendorSecrets(store, {});
      expect(restarted.env()).toEqual({
        MOUSER_API_KEY: MOUSER_KEY,
        ...DIGIKEY,
        CRAFTCLOUD_API_KEY: "short",
      });
      yield* restarted.remove("mouser");
      expect(restarted.env()).not.toHaveProperty("MOUSER_API_KEY");
      expect(files.has("ink-vendor-mouser")).toBe(false);
    }),
  );

  it.effect("overlapping saves leave the last key in use and on disk", () =>
    Effect.gen(function* () {
      const held = yield* Deferred.make<void>();
      const { store, files } = memoryStore({ holdFirstWrite: held });
      const secrets = yield* makeVendorSecrets(store, {});
      const first = yield* secrets
        .save("mouser", { MOUSER_API_KEY: "first-key-0000" })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Effect.yieldNow;
      const second = yield* secrets
        .save("mouser", { MOUSER_API_KEY: "second-key-1111" })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Effect.yieldNow;
      yield* Deferred.succeed(held, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      expect(secrets.env()).toEqual({ MOUSER_API_KEY: "second-key-1111" });
      const onDisk = new TextDecoder().decode(files.get("ink-vendor-mouser"));
      expect(JSON.parse(onDisk)).toEqual({ MOUSER_API_KEY: "second-key-1111" });
    }),
  );

  it("accepts a pasted key and refuses missing halves, spaces and line breaks", () => {
    expect(
      parseVendorCredentialInput("mouser", { values: { MOUSER_API_KEY: ` ${MOUSER_KEY}\n` } }),
    ).toEqual({ values: { MOUSER_API_KEY: MOUSER_KEY } });
    expect(
      parseVendorCredentialInput("digikey", { values: { DIGIKEY_CLIENT_ID: "only-id" } }),
    ).toEqual({ error: "DIGIKEY_CLIENT_SECRET is required." });
    expect(
      parseVendorCredentialInput("mouser", { values: { MOUSER_API_KEY: "a b" } }),
    ).toHaveProperty("error");
    expect(
      parseVendorCredentialInput("mouser", { values: { MOUSER_API_KEY: "ab\ncd" } }),
    ).toHaveProperty("error");
    expect(parseVendorCredentialInput("mouser", null)).toHaveProperty("error");
  });
});

describe("/api/ink/vendor-credentials", () => {
  it.effect("saves and removes keys and answers only with masked status", () =>
    Effect.gen(function* () {
      const secrets = yield* makeVendorSecrets(memoryStore().store, {});
      const saved = yield* call(secrets, "PUT", "/mouser", {
        values: { MOUSER_API_KEY: MOUSER_KEY },
      });
      expect(saved.status).toBe(200);
      expect(saved.text).not.toContain(MOUSER_KEY);
      expect(JSON.parse(saved.text).vendors).toContainEqual({
        vendor: "mouser",
        configured: true,
        last4: "a1b2",
        fromEnvironment: false,
      });
      const listed = yield* call(secrets, "GET");
      expect(listed.status).toBe(200);
      expect(listed.text).not.toContain(MOUSER_KEY);
      expect(secrets.env()).toEqual({ MOUSER_API_KEY: MOUSER_KEY });

      const removed = yield* call(secrets, "DELETE", "/mouser");
      expect(removed.status).toBe(200);
      expect(secrets.env()).toEqual({});
    }),
  );

  it.effect("refuses unauthenticated, read-only, unknown-vendor and malformed requests", () =>
    Effect.gen(function* () {
      const secrets = yield* makeVendorSecrets(memoryStore().store, {});
      const body = { values: { MOUSER_API_KEY: MOUSER_KEY } };
      expect(
        (yield* call(secrets, "GET", "", undefined, auth({ authenticated: false }))).status,
      ).toBe(401);
      const readOnly = auth({ authenticated: true, permissions: ["orchestration:read"] });
      expect((yield* call(secrets, "GET", "", undefined, readOnly)).status).toBe(200);
      expect((yield* call(secrets, "PUT", "/mouser", body, readOnly)).status).toBe(403);
      expect((yield* call(secrets, "DELETE", "/mouser", undefined, readOnly)).status).toBe(403);
      expect((yield* call(secrets, "PUT", "/oshcut", body)).status).toBe(404);
      expect((yield* call(secrets, "PUT", "/mouser", { values: {} })).status).toBe(400);
      expect((yield* call(null, "GET")).status).toBe(503);
      expect(secrets.env()).toEqual({});
    }),
  );

  it.effect("a failed write logs which vendor, never the key", () =>
    Effect.gen(function* () {
      const entries: Array<Logger.Options<unknown>> = [];
      const secrets = yield* makeVendorSecrets(memoryStore({ failWrites: true }).store, {});
      const failed = yield* call(secrets, "PUT", "/mouser", {
        values: { MOUSER_API_KEY: MOUSER_KEY },
      }).pipe(
        Effect.provide(
          Logger.layer([Logger.make((entry) => entries.push(entry))], { mergeWithExisting: false }),
        ),
      );
      expect(failed.status).toBe(500);
      expect(failed.text).not.toContain(MOUSER_KEY);
      expect(entries).toHaveLength(1);
      const line = Logger.formatLogFmt.log(entries[0]!);
      expect(line).toContain("mouser");
      expect(line).not.toContain(MOUSER_KEY);
      expect(secrets.status().find((s) => s.vendor === "mouser")?.configured).toBe(false);
    }),
  );
});

describe("ink buy credentials", () => {
  const ctx = {
    inkCli: "/opt/ink/bin/ink",
    project: "/work/shade",
    fileAbs: "/work/shade/shade.ink",
    modelName: "Window shade",
    bundleRevision: 7,
    benchPath: "/home/me/.ink/bench.json",
  };
  const ok = (stdout: string): CliRun => ({ code: 0, stdout, stderr: "", timedOut: false });
  const packet = JSON.stringify({ command: "buy", passed: true, handoffs: [], summary: {} });

  function recordingCli() {
    const runs: Array<{ args: readonly string[]; env: NodeJS.ProcessEnv | undefined }> = [];
    const run: RunCli = async (_cli, args, options) => {
      runs.push({ args, env: options.env });
      if (args[1] === "--version") return ok("ink 0.1.0");
      return ok(args[0] === "bom" ? JSON.stringify({ buy_by_vendor: [] }) : packet);
    };
    return { run, runs };
  }

  it.effect(
    "hands saved keys to ink buy only, over the shell's, and re-prices after a change",
    () =>
      Effect.gen(function* () {
        const secrets = yield* makeVendorSecrets(memoryStore().store, {});
        yield* secrets.save("mouser", { MOUSER_API_KEY: MOUSER_KEY });
        const cli = recordingCli();
        const bridge = makeProcurementBridge(cli.run, Date.now, { vendorCredentials: secrets });
        const catalogPlan = {
          live: false,
          liveCatalog: true,
          refresh: false,
          bench: true,
          vendor: null,
          confirmed: null,
        };
        vi.stubEnv("MOUSER_API_KEY", "from-the-shell");
        yield* Effect.promise(() => bridge.bom(ctx, { bench: true, volume: true }));
        yield* Effect.promise(() => bridge.plan(ctx, catalogPlan));
        vi.unstubAllEnvs();
        const bom = cli.runs.find((r) => r.args[0] === "bom" && r.args[1] !== "--version");
        const plan = cli.runs.find((r) => r.args[0] === "buy" && r.args[1] === "plan");
        expect(bom?.env?.MOUSER_API_KEY).not.toBe(MOUSER_KEY);
        expect(plan?.env?.MOUSER_API_KEY).toBe(MOUSER_KEY);

        const plans = () => cli.runs.filter((r) => r.args[1] === "plan").length;
        yield* Effect.promise(() => bridge.plan(ctx, catalogPlan));
        expect(plans()).toBe(1);
        yield* secrets.remove("mouser");
        yield* Effect.promise(() => bridge.plan(ctx, catalogPlan));
        expect(plans()).toBe(2);
        expect(cli.runs.at(-1)?.env?.MOUSER_API_KEY).toBeUndefined();

        // A plan priced before the key change can no longer be saved as the order.
        const before = yield* Effect.promise(() => bridge.plan(ctx, catalogPlan));
        const planId = (before.body as { planId: string }).planId;
        yield* secrets.save("mouser", { MOUSER_API_KEY: MOUSER_KEY });
        const exported = yield* Effect.promise(() =>
          bridge.exportPacket(ctx, { live: false, confirmed: null, planId }),
        );
        expect(exported.status).toBe(409);
        expect(exported.body).toEqual({
          stalePlan: true,
          error: "This order is no longer current. Refresh the order before saving.",
        });
      }),
  );
});
