// oxlint-disable effecttsgo/node-builtin-import -- Exercise the actual Unix HTTP transport on a disposable socket.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { createTempDirTracker, writeExecutableScript, writeTestFile } from "../testHelpers.ts";
import type { RunCli } from "../inkUtil.ts";
import { unifiedHelp } from "../printers.testkit.ts";
import { makePrintRoutes } from "./printRoutes.ts";
import type { EngineHandle, InkHttpDeps } from "./shared.ts";

const { makeTempDir, cleanup } = createTempDirTracker("print-");
afterEach(cleanup);
const job = "0123456789abcdef";
const printer = "bench";
const selected = { machine: "prusa", material: "pla", intent: "everyday" };
const fit = { bed_fit: false, part_mm: [300, 10, 10], bed_mm: [250, 220, 270] };

function setup(authenticated = true, passed = true) {
  const homeDir = makeTempDir();
  const project = makeTempDir();
  const model = writeTestFile(project, "a ; b.ink", "(body cube (shape (box 1 1 1)))");
  const state = { project, fileAbs: model, bundleRevision: 5, instanceId: "first", target: "" };
  const params = { instanceId: "first", revision: 5, model, ...selected };
  const inkCli = NodePath.join(homeDir, "ink.exe");
  writeExecutableScript(inkCli, unifiedHelp);
  const engine = {
    status: () => ({ project, inkCli, engineInstance: 2 }),
    proxyRequest: () =>
      Effect.succeed({
        engineInstance: 2,
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(state)),
      }),
  } as unknown as EngineHandle;
  const run = vi.fn<RunCli>(async (_, args) => {
    const checking = args[1] === "fit";
    if (!checking) NodeFS.writeFileSync(args.at(-1)!, "verified bytes");
    return {
      code: checking ? 1 : 0,
      timedOut: false,
      stderr: "",
      stdout: JSON.stringify(
        checking
          ? fit
          : {
              passed,
              sources: "approved",
              verification: {},
              bambu_3mf_verification: { passed },
              summary: { layer_count: 42 },
            },
      ),
    };
  });
  const session = { authenticated, sessionId: "first", permissions: ["orchestration:operate"] };
  const routes = makePrintRoutes(
    {
      homeDir,
      engine: engine as InkHttpDeps["engine"],
      auth: {
        getSessionState: () => Effect.succeed(session),
      } as unknown as InkHttpDeps["auth"],
    },
    run,
  );
  const request = (
    action: string,
    body?: object,
    projectId = "p",
    contentType = "application/json",
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const req = HttpServerRequest.fromWeb(
          new Request(
            "http://localhost/api/ink/print/" + action,
            body
              ? {
                  method: "POST",
                  headers: { "content-type": contentType },
                  body: JSON.stringify(body),
                }
              : {},
          ),
        );
        const reply = yield* routes.handle(engine, projectId, req, action.split("?")[0]!, project);
        const text = yield* Effect.promise(() => HttpServerResponse.toWeb(reply).text());
        return { status: reply.status, text, json: () => JSON.parse(text) };
      }),
    );
  const calls: { url?: string | undefined; args: unknown }[] = [];
  const server = NodeHttp.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      calls.push({ url: req.url, args: raw && JSON.parse(raw) });
      if (req.url === "/v1/printers") res.end(JSON.stringify([{ id: printer, ...selected }]));
      else if (req.url === "/v1/events/bench")
        res.end('data: {"state":"printing","nozzle_c":207}\n\n');
      else if (req.url === "/v1/status") {
        res.statusCode = 409;
        res.end('{"error":"printer offline"}');
      } else res.end("{}");
    });
  });
  const listen = () =>
    Effect.promise(
      () =>
        new Promise<void>((resolve, reject) => {
          const dir = NodePath.join(homeDir, ".ink", "print");
          NodeFS.mkdirSync(dir, { recursive: true });
          server.once("error", reject).listen(NodePath.join(dir, "api.sock"), resolve);
        }),
    );
  return {
    run,
    request,
    layer: routes.layer,
    session,
    state,
    params,
    calls,
    server,
    listen,
    [Symbol.dispose]() {
      if (server.listening) server.close();
      routes.dispose();
    },
  };
}

it("registers the host route and refuses read-only sessions", async () => {
  using t = setup();
  const { handler, dispose } = HttpRouter.toWebHandler(t.layer, { disableLogger: true });
  const fitRequest = () =>
    handler(
      new Request("http://localhost/api/ink/print/fit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(t.params),
      }),
    );
  try {
    expect(await (await fitRequest()).json()).toEqual(fit);
    t.session.permissions = [];
    expect((await fitRequest()).status).toBe(401);
    expect(t.run).toHaveBeenCalledTimes(1);
  } finally {
    await dispose();
  }
});

it.effect("requires a session before all reads, streams, downloads and writes", () =>
  Effect.gen(function* () {
    using t = setup(false);
    for (const action of [
      "fit",
      "slice",
      "submit",
      "printers",
      "discover",
      "queue",
      "status",
      "start",
    ])
      expect((yield* t.request(action, t.params)).status).toBe(401);
    expect((yield* t.request("events?printer=bench")).status).toBe(401);
    expect((yield* t.request("download?id=abc")).status).toBe(401);
    expect(t.run).not.toHaveBeenCalled();
  }),
);

it.effect(
  "reports oversize parts, passes a single filename argument and rejects switches and escaping links",
  () =>
    Effect.gen(function* () {
      using t = setup();
      t.state.target = "base";
      expect((yield* t.request("fit", t.params)).json()).toEqual(fit);
      expect(t.run.mock.calls[0]?.[1]).toEqual([
        "print",
        "fit",
        t.params.model,
        "--machine",
        "prusa",
        "--target=base",
      ]);
      expect((yield* t.request("slice", { ...t.params, machine: "--help" })).status).toBe(400);
      expect((yield* t.request("fit", { ...t.params, revision: 4 })).status).toBe(409);
      expect((yield* t.request("fit", { ...t.params, instanceId: "other" })).status).toBe(409);
      NodeFS.unlinkSync(t.params.model);
      NodeFS.symlinkSync(writeTestFile(makeTempDir(), "private.ink"), t.params.model);
      expect((yield* t.request("slice", t.params)).status).toBe(409);
      expect(t.run).toHaveBeenCalledTimes(1);
    }),
);

it.effect("keeps a part target through fit and slice and never queues its whole assembly", () =>
  Effect.gen(function* () {
    using t = setup();
    const part = { ...t.params, part: "cradle" };
    expect((yield* t.request("slice-part", t.params)).status).toBe(400);
    expect((yield* t.request("slice", { ...t.params, part: " " })).status).toBe(400);
    expect(t.run).not.toHaveBeenCalled();
    expect((yield* t.request("fit-part", part)).json()).toEqual(fit);
    const slice = (yield* t.request("slice-part", part)).json();
    expect(t.run).toHaveBeenCalledTimes(2);
    for (const [, args] of t.run.mock.calls) expect(args).toContain("--target=cradle");
    expect(slice).toMatchObject({ filename: "cradle.gcode", wholeModel: false });
    expect((yield* t.request("submit", { ...part, printer, id: slice.id })).status).toBe(409);
    const legacy = (yield* t.request("slice", part)).json();
    expect(t.run.mock.lastCall![1]).toContain("--target=cradle");
    expect(legacy.wholeModel).toBe(false);
    t.state.target = "base";
    const selected = (yield* t.request("slice", t.params)).json();
    expect(selected.wholeModel).toBe(false);
    expect((yield* t.request("submit", { ...t.params, printer, id: selected.id })).status).toBe(
      409,
    );
    expect(t.calls).toEqual([]);
  }),
);

it.effect("releases verified G-code and X2D packages only to their project", () =>
  Effect.gen(function* () {
    using t = setup();
    using failed = setup(true, false);
    for (const machine of ["prusa", "mini", "x2d"]) {
      const slice = (yield* t.request("slice", { ...t.params, machine })).json();
      expect(t.run.mock.lastCall![1]).toEqual(expect.arrayContaining(["--machine", machine]));
      expect(slice.summary.layer_count).toBe(42);
      expect(slice.filename.endsWith(machine === "x2d" ? ".gcode.3mf" : ".gcode")).toBe(true);
      expect((yield* t.request("download?id=" + slice.id)).text).toBe("verified bytes");
      expect((yield* t.request("download?id=" + slice.id, undefined, "other")).status).toBe(404);
      t.session.sessionId = "second";
      expect((yield* t.request("download?id=" + slice.id)).status).toBe(404);
      t.session.sessionId = "first";
      expect((yield* failed.request("slice", { ...failed.params, machine })).status).toBe(422);
    }
  }),
);

it.effect.each(["fit-part", "slice-part"])(
  "discards %s when only the slicer saw an undone edit",
  (action) =>
    Effect.gen(function* () {
      using t = setup();
      Object.assign(t.state, { sourceFingerprint: "shown" });
      const run = t.run.getMockImplementation()!;
      t.run.mockImplementationOnce(async (...args) => {
        const result = await run(...args);
        return {
          ...result,
          stdout: JSON.stringify({ ...JSON.parse(result.stdout), sources: "edited" }),
        };
      });
      const response = yield* t.request(action, { ...t.params, part: "plate" });
      expect(response.status).toBe(409);
      expect(response.json().id).toBeUndefined();
      if (action === "slice-part")
        expect(NodeFS.existsSync(t.run.mock.lastCall![1].at(-1)!)).toBe(false);
    }),
);

it.effect.each(["fit", "slice"])(
  "discards %s results if the target changed during the CLI run",
  (action) =>
    Effect.gen(function* () {
      using t = setup();
      const run = t.run.getMockImplementation()!;
      t.run.mockImplementationOnce(async (...args) => {
        const result = await run(...args);
        t.state.target = "lid";
        return result;
      });
      expect((yield* t.request(action, t.params)).status).toBe(409);
    }),
);

it.effect("does not queue an old model after the selection changes during printer lookup", () =>
  Effect.gen(function* () {
    using t = setup();
    yield* t.listen();
    const slice = (yield* t.request("slice", t.params)).json();
    t.server.once("request", () => {
      t.state.fileAbs = writeTestFile(t.state.project, "other.ink");
    });
    const reply = yield* t.request("submit", { ...t.params, printer, id: slice.id });
    expect(reply.status).toBe(409);
    expect(t.calls.map((call) => call.url)).toEqual(["/v1/printers"]);
  }),
);

it.effect("discards a slice that finishes after the print routes shut down", () =>
  Effect.gen(function* () {
    using t = setup();
    const run = t.run.getMockImplementation()!;
    t.run.mockImplementationOnce(async (...args) => {
      const result = await run(...args);
      t[Symbol.dispose]();
      return result;
    });
    const reply = yield* t.request("slice", t.params);
    const dir = NodePath.dirname(t.run.mock.calls[0]![1].at(-1)!);
    expect(NodeFS.existsSync(dir)).toBe(false);
    expect(t.run.mock.calls[0]![2].signal?.aborted).toBe(true);
    expect(reply.status).toBe(503);
  }),
);

it.effect("submits only the matching verified whole model and never uploads or starts it", () =>
  Effect.gen(function* () {
    using t = setup();
    yield* t.listen();
    NodeFS.mkdirSync(NodePath.join(t.state.project, "parts"));
    const slice = (yield* t.request("slice", t.params)).json();
    const imports = t.run.mock.calls[0]![2].env?.INK_PATH;
    expect(imports?.split(NodePath.delimiter)[0]).toBe(NodeFS.realpathSync(t.state.project));
    const send = {
      ...t.params,
      printer,
      id: slice.id,
      file: "/other.ink",
      sources: "other",
      imports: "/other",
      confirm: true,
    };
    expect((yield* t.request("submit", send)).status).toBe(200);
    expect(t.calls).toEqual([
      { url: "/v1/printers", args: {} },
      { url: "/v1/slice", args: { printer, file: t.params.model, sources: "approved", imports } },
    ]);
    const fine = (yield* t.request("slice", { ...t.params, intent: "fine" })).json();
    expect((yield* t.request("submit", { ...send, id: fine.id })).status).toBe(409);
    NodeFS.writeFileSync(t.params.model, "changed");
    expect((yield* t.request("submit", send)).status).toBe(409);
    expect(t.calls).toHaveLength(2);
  }),
);

it.effect(
  "uses the socket for discovery, telemetry and queue, preserves errors and fails closed on controls",
  () =>
    Effect.gen(function* () {
      using t = setup();
      expect((yield* t.request("printers", {})).status).toBe(503);
      yield* t.listen();
      for (const action of ["discover", "printers", "queue"])
        expect((yield* t.request(action, { printer })).status).toBe(200);
      const status = yield* t.request("status", { printer });
      expect(status.status).toBe(409);
      expect(status.json().error).toBe("printer offline");
      expect((yield* t.request("events?printer=bench")).text).toContain('"nozzle_c":207');
      expect((yield* t.request("events?printer=../other")).status).toBe(400);
      for (const action of ["upload", "start", "pause", "resume", "cancel"]) {
        const body = { printer, job, confirm: true };
        const before = t.calls.length;
        expect((yield* t.request(action, { ...body, confirm: "true" })).status).toBe(409);
        expect((yield* t.request(action, { ...body, job: "other" })).status).toBe(409);
        expect((yield* t.request(action, body, "p", "text/plain")).status).toBe(415);
        expect(t.calls).toHaveLength(before);
        expect((yield* t.request(action, body)).status).toBe(200);
        expect(t.calls.at(-1)).toEqual({ url: "/v1/" + action, args: body });
      }
    }),
);
