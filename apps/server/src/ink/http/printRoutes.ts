// oxlint-disable effecttsgo/node-builtin-import -- The print service speaks HTTP on a private Unix socket.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeTimers from "node:timers";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { modelSlug, openStoredFile, type StoredServeFile } from "../exportFiles.ts";
import {
  defaultInkCatalogDirs,
  exportSourcesMatch,
  formatInkError,
  inkSourceIdentity,
  isRecord,
  parseJsonEnvelope,
  runInkCli,
  type RunCli,
} from "../inkUtil.ts";
import { isEngineBuildHealthy, modelCliEnv } from "../requirements.ts";
import { projectInput, resolvePrint } from "../slicerBridge.ts";
import { serveStoredFile } from "./overlaysAndExport.ts";
import {
  jsonError,
  liveProcurementContext,
  NO_STORE,
  queryParams,
  unauthorized,
  type EngineHandle,
  type InkHttpDeps,
  type Request,
} from "./shared.ts";

const machines = new Set([
  "bambu",
  "x1c",
  "x2d",
  "a1",
  "voron",
  "voron24",
  "prusa",
  "coreone",
  "mk4s",
  "mini",
]);
const commands = new Set(["upload", "start", "pause", "resume", "cancel"]);
const validPrinter = (id: unknown): id is string =>
  typeof id === "string" && /^[\w-]{1,48}$/.test(id);
const json = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });
const problem = (error: string, status = 400) => jsonError(status, error);
const offline = () =>
  problem("Local print service unavailable. Start it on the project host, then scan again.", 503);
const changed = () => problem("The open model changed. Check the model and slice again.", 409);

function attempt<T>(run: (signal: AbortSignal) => Promise<T>) {
  return Effect.tryPromise({ try: run, catch: formatInkError });
}

function connect(socketPath: string, action: string, signal: AbortSignal, args?: object) {
  return new Promise<NodeHttp.IncomingMessage>((resolve, reject) => {
    const data = args && JSON.stringify(args);
    const req = NodeHttp.request(
      {
        socketPath,
        path: "/v1/" + action,
        method: data ? "POST" : "GET",
        signal,
        headers: data
          ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) }
          : {},
      },
      resolve,
    );
    req.on("error", reject);
    // A printer's Wi-Fi can take many minutes to receive a large file; the service itself gives up
    // on one that stalls.
    const patience = action === "upload" ? 1_800_000 : action === "slice" ? 330_000 : 30_000;
    req.setTimeout(patience, () => req.destroy(Error("Print service timeout")));
    req.end(data);
  });
}

async function daemon(socket: string, action: string, args: object, signal: AbortSignal) {
  const response = await connect(socket, action, signal, args);
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk);
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return { status: response.statusCode ?? 502, body };
}

interface Slice {
  file: StoredServeFile;
  projectId: string | null;
  sessionId: string;
  source: string;
  fingerprint: string | undefined;
  imports: string | undefined;
  machine: string;
  material: string;
  intent: string;
  wholeModel: boolean;
  timer: NodeJS.Timeout;
}

export function makePrintRoutes(
  deps: Pick<InkHttpDeps, "auth" | "engine" | "homeDir">,
  run: RunCli = runInkCli,
) {
  const socket = NodePath.join(deps.homeDir, ".ink", "print", "api.sock");
  // Only verified files in server-created private directories can be downloaded.
  const slices = new Map<string, Slice>();
  const shutdown = new AbortController();
  const forget = (id: string) => {
    const slice = slices.get(id);
    if (!slice) return;
    slices.delete(id);
    NodeTimers.clearTimeout(slice.timer);
    void NodeFS.promises
      .rm(NodePath.dirname(slice.file.absPath), { recursive: true, force: true })
      .catch(() => undefined);
  };

  const remember = (id: string, slice: Omit<Slice, "timer">) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- Unref the eviction timer and cancel it on HTTP layer teardown.
    const timer = NodeTimers.setTimeout(() => forget(id), 30 * 60 * 1000);
    timer.unref();
    // Bound retained print files independently of their expiry time.
    const oldest = slices.keys().next().value;
    if (slices.size >= 8 && oldest) forget(oldest);
    slices.set(id, { ...slice, timer });
  };

  const handle = Effect.fn("ink.http.print")(function* (
    engine: EngineHandle,
    projectId: string | null,
    request: Request,
    action: string,
    workspaceRoot?: string,
  ) {
    const session = yield* deps.auth
      .getSessionState(request)
      .pipe(Effect.orElseSucceed(() => null));
    if (
      !session?.authenticated ||
      !session.sessionId ||
      !(session.permissions ?? session.scopes ?? []).includes("orchestration:operate")
    )
      return unauthorized();
    const sessionId = session.sessionId;
    const ownedSlice = (id: unknown) => {
      const slice = typeof id === "string" ? slices.get(id) : undefined;
      return slice?.projectId === projectId && slice.sessionId === sessionId ? slice : null;
    };
    const query = queryParams(request);
    if (request.method === "GET" && action === "events") {
      const printer = query.get("printer");
      if (!validPrinter(printer)) return problem("Choose a registered printer.");
      const response = yield* attempt((signal) =>
        connect(socket, "events/" + printer, signal),
      ).pipe(Effect.orElseSucceed(() => null));
      if (!response) return offline();
      if (response.statusCode !== 200) {
        response.destroy();
        return problem("Printer unavailable. Scan again.", 409);
      }
      const body = Stream.fromReadableStream({
        evaluate: () => NodeStream.Readable.toWeb(response) as ReadableStream<Uint8Array>,
        onError: (error) => error,
      });
      return HttpServerResponse.stream(body, {
        contentType: "text/event-stream",
        headers: NO_STORE,
      });
    }
    if (request.method === "GET" && action === "download") {
      return yield* serveStoredFile({ openStoredFile }, ownedSlice(query.get("id"))?.file ?? null);
    }
    if (request.method !== "POST") return HttpServerResponse.empty({ status: 405 });
    if (request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")
      return problem("Expected JSON.", 415);
    const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
    if (!isRecord(body)) return problem("Expected a JSON object.");
    const { printer, job, machine, material, intent } = body;
    const call = (method: string, args: object) =>
      attempt((signal) => daemon(socket, method, args, signal)).pipe(
        Effect.map(({ body, status }) => {
          // Older services reject the fingerprint. Never retry without it.
          if (method === "slice" && isRecord(body) && body.error === "unknown request parameter")
            return problem("Update and restart the local print service before queueing.", 409);
          return json(body, status);
        }),
        Effect.orElseSucceed(offline),
      );
    if (action === "printers" || action === "discover") return yield* call(action, {});
    if (commands.has(action) || ["queue", "status", "submit"].includes(action)) {
      if (!validPrinter(printer)) return problem("Choose a registered printer.");
      if (commands.has(action)) {
        if (typeof job !== "string" || !/^[0-9a-f]{16}$/.test(job) || body.confirm !== true)
          return problem("Confirm this action for a specific job and printer.", 409);
        return yield* call(action, { printer, job, confirm: true });
      }
      if (action !== "submit") return yield* call(action, { printer });
    }
    // A distinct route also makes an older host refuse a part request rather than
    // silently slicing the entire assembly. The printer queue only accepts whole files.
    const partAction = action === "fit-part" || action === "slice-part";
    if (!partAction && !["fit", "slice", "submit"].includes(action))
      return HttpServerResponse.empty({ status: 404 });
    // Existing clients also send a part on fit and slice. Never drop a malformed selector.
    const part = typeof body.part === "string" ? body.part : "";
    if (
      (partAction || body.part !== undefined) &&
      (!part.trim() || part.length > 512 || /\p{Cc}/u.test(part))
    )
      return problem("Choose a part to slice.");

    const ctx = yield* liveProcurementContext(engine);
    if (
      !ctx?.project ||
      !ctx.fileAbs ||
      !isEngineBuildHealthy(ctx) ||
      ctx.bundleRevision === null ||
      body.revision !== ctx.bundleRevision ||
      body.model !== ctx.fileAbs ||
      (ctx.instanceId ?? null) !== body.instanceId
    )
      return changed();
    if (ctx.showsFile === false)
      return problem("Reset or apply the previewed values before printing.", 409);
    const root = workspaceRoot ?? ctx.project;
    const file = ctx.fileAbs;
    const input = yield* Effect.try({
      try: () => projectInput(root, file),
      catch: formatInkError,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!input) return problem("Open an Ink model inside this project.", 409);
    if (!input.endsWith(".ink")) return problem("Choose an Ink model.");
    const env = ctx.inkCli ? modelCliEnv(input, ctx.inkCli, process.env) : process.env;
    const identity = () =>
      JSON.stringify([
        input,
        ctx.target,
        part,
        ctx.instanceId,
        ctx.bundleRevision,
        ctx.sourceFingerprint,
        inkSourceIdentity(input, { env, includeAssets: true }),
      ]);
    const source = identity();
    // The viewer can change selection while the CLI or printer service is busy,
    // without changing a single byte on disk.
    const stillCurrent = liveProcurementContext(engine).pipe(
      Effect.map(
        (latest) =>
          latest !== null &&
          isEngineBuildHealthy(latest) &&
          latest.engineInstance === ctx.engineInstance &&
          latest.instanceId === ctx.instanceId &&
          latest.project === ctx.project &&
          latest.fileAbs === file &&
          latest.target === ctx.target &&
          latest.bundleRevision === ctx.bundleRevision &&
          latest.sourceFingerprint === ctx.sourceFingerprint &&
          identity() === source,
      ),
    );
    if (action === "submit") {
      const slice = ownedSlice(body.id);
      if (!slice || slice.source !== source) return changed();
      // The service re-slices the entire file. Never silently change the target or preset.
      if (!slice.wholeModel || slice.intent !== "everyday")
        return problem("Queue a whole model with the Everyday profile.", 409);
      if (!slice.fingerprint)
        return problem("Update Ink and slice again to verify the queued model.", 409);
      const registry = yield* attempt((signal) => daemon(socket, "printers", {}, signal)).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (!registry) return offline();
      if (
        !Array.isArray(registry.body) ||
        !registry.body.some(
          (p) => p.id === printer && p.machine === slice.machine && p.material === slice.material,
        )
      )
        return problem("Printer profile changed. Scan and slice again.", 409);
      if (!(yield* stillCurrent)) return changed();
      return yield* call("slice", {
        printer,
        file: input,
        sources: slice.fingerprint,
        imports: slice.imports,
      });
    }
    const print = yield* attempt(() => resolvePrint(ctx.inkCli));
    const cli = print.file;
    if (!cli)
      return problem(
        print.problem ?? "Install Ink with print support to check or slice this model.",
        503,
      );
    if (typeof machine !== "string" || !machines.has(machine))
      return problem("Choose a machine profile.");
    const operation = action === "fit-part" ? "fit" : action === "slice-part" ? "slice" : action;
    const args = [...(operation === "fit" ? print.fit : print.slice), input, "--machine", machine];
    const target = part || ctx.target;
    if (target) args.push("--target=" + target);
    const execute = (signal: AbortSignal) =>
      run(cli, args, {
        cwd: root,
        env,
        timeoutMs: 300000,
        signal: AbortSignal.any([signal, shutdown.signal]),
      });
    if (operation === "fit") {
      const result = yield* attempt(execute).pipe(Effect.orElseSucceed(() => null));
      if (!(yield* stillCurrent)) return changed();
      const data = parseJsonEnvelope(result?.stdout ?? "");
      if (data && !exportSourcesMatch(ctx.sourceFingerprint, data)) return changed();
      // A valid oversize report exits 1.
      return typeof data?.bed_fit === "boolean"
        ? json({ bed_fit: data.bed_fit, part_mm: data.part_mm, bed_mm: data.bed_mm })
        : problem(
            "Could not check this model. Check the model build and Ink print installation.",
            422,
          );
    }
    if (
      typeof material !== "string" ||
      !["pla", "petg", "abs"].includes(material) ||
      typeof intent !== "string" ||
      !["everyday", "draft", "fine", "strong"].includes(intent)
    )
      return problem("Choose a material and layer profile.");
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    return yield* attempt(async (signal) => {
      const dir = await NodeFS.promises.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ink-print-"));
      const id = NodeCrypto.randomUUID();
      try {
        const plate = machine === "x2d";
        const filename =
          modelSlug(input, part || ctx.modelName) + (plate ? ".gcode.3mf" : ".gcode");
        const absPath = NodePath.join(dir, filename);
        args.push(
          "--material",
          material,
          "--intent",
          intent,
          "--verify",
          "--no-arcs",
          "--json",
          plate ? "--gcode-3mf" : "--gcode",
          absPath,
        );
        const result = await execute(signal);
        if (shutdown.signal.aborted || signal.aborted) return offline();
        const data = parseJsonEnvelope(result.stdout);
        if (
          result.code !== 0 ||
          data?.passed !== true ||
          !data.verification ||
          !isRecord(data.summary) ||
          (plate &&
            !(
              isRecord(data.bambu_3mf_verification) && data.bambu_3mf_verification.passed === true
            )) ||
          !(await NodeFS.promises.stat(absPath)).size
        )
          return problem(
            result.timedOut
              ? "Slicing timed out."
              : "Slice or verification failed. Check the model and machine profile.",
            422,
          );
        if (!exportSourcesMatch(ctx.sourceFingerprint, data) || !(await runPromise(stillCurrent)))
          return changed();
        if (shutdown.signal.aborted || signal.aborted) return offline();
        // Import roots determine file names in the fingerprint. The service can have a
        // different working directory or catalog, so keep the approved slice's paths.
        const configured = env.INK_PATH?.split(NodePath.delimiter).filter(Boolean);
        const imports = configured?.length
          ? configured.map((dir) => NodePath.resolve(root, dir))
          : defaultInkCatalogDirs(env, cli);
        remember(id, {
          projectId,
          sessionId,
          source,
          fingerprint:
            ctx.sourceFingerprint || (typeof data.sources === "string" ? data.sources : undefined),
          imports: imports.join(NodePath.delimiter) || undefined,
          machine,
          material,
          intent,
          wholeModel: !target,
          file: { absPath, filename, contentType: "application/octet-stream", openInline: false },
        });
        return json({
          id,
          filename,
          summary: data.summary,
          risks: data.risk_counts,
          warnings: data.warnings,
          wholeModel: !target,
        });
      } finally {
        if (!slices.has(id)) await NodeFS.promises.rm(dir, { recursive: true, force: true });
      }
    }).pipe(Effect.orElseSucceed(() => problem("Could not create the print file.", 502)));
  });

  const layer = HttpRouter.add("*", "/api/ink/print/*", (request) =>
    handle(deps.engine, null, request, request.url.split("?")[0]!.slice("/api/ink/print/".length)),
  );
  return {
    layer,
    handle,
    dispose: () => {
      shutdown.abort();
      for (const id of slices.keys()) forget(id);
    },
  };
}
