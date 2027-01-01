// oxlint-disable effecttsgo/node-builtin-import -- Publishes from and opens into throwaway folders under real Git.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as ProcessRunner from "../../processRunner.ts";
import { INK_CLOUD_TOKEN_HEADER } from "../inkCloud.ts";
import { readProjectOrigin } from "../publishedFiles.ts";
import {
  createTempDirTracker,
  gitOutput,
  inkTestProcessRunnerLayer,
  ownerSession,
  readOnlySession,
  writeTestFile as write,
} from "../testHelpers.ts";
import { makePublishHandlers } from "./publishRoutes.ts";
import type { EngineHandle, InkHttpDeps } from "./shared.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-publish-");
afterEach(cleanup);

type Json = Record<string, unknown>;
interface Stored {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  title: string;
  license: string;
  visibility: string | null;
  revision: number;
  from: unknown;
  readonly releases: Array<{ file: string; message: string; files: Record<string, string> }>;
}

/** The part of SPEC 5's API these routes use, in memory. A token is its account's name. */
function fakeCloud(limits?: unknown) {
  const projects = new Map<string, Stored>();
  const usernames = new Map([
    ["charlie", "charlie"],
    ["will", "will"],
  ]);
  const seen: Array<{ method: string; path: string; body: Json | null }> = [];
  /** A refusal to answer the next publish with. */
  const next: { refusal: { status: number; body: Json } | null } = { refusal: null };

  const answer = (status: number, body: Json) => Response.json(body, { status });
  const projectJson = (project: Stored, me: string | undefined) => ({
    id: project.id,
    owner: project.owner,
    name: project.name,
    title: project.title,
    description: "",
    license: project.license,
    visibility: project.visibility,
    revision: project.revision,
    url: `https://inkbuild.com/${project.owner}/${project.name}`,
    latest: project.releases.length,
    forkedFrom: null,
    forks: 0,
    mine: project.owner === me,
    updatedAt: "2026-12-22T00:00:00.000Z",
  });
  const releaseJson = (project: Stored, n: number) => ({
    n,
    file: project.releases[n - 1]!.file,
    message: project.releases[n - 1]!.message,
    client: "Ink Build",
    createdAt: "2026-12-22T00:00:00.000Z",
    build: "pending",
    buildError: null,
    url: `https://inkbuild.com/${project.owner}/${project.name}/releases/${n}`,
  });

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://inkbuild.com");
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const method = init?.method ?? "GET";
    const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "");
    const body = init?.body ? (JSON.parse(String(init.body)) as Json) : null;
    seen.push({ method, path, body });
    if (token === "expired") return answer(401, { error: "bad token" });
    const me = token ? usernames.get(token) : undefined;
    const meJson = () => ({
      limits,
      username: (token && usernames.get(token)) ?? null,
      canPublish: true,
      privateProjects: { used: 0, limit: 0 },
    });
    if (path === "/me") return token ? answer(200, meJson()) : answer(401, {});
    if (path === "/me/username") {
      const username = String(body?.username);
      if ([...usernames.values()].includes(username))
        return answer(409, { code: "username-taken", error: "taken" });
      usernames.set(token!, username);
      return answer(200, meJson());
    }
    const match = /^\/projects\/([^/]+)\/([^/]+)\/releases(?:\/(\d+|latest))?$/.exec(path);
    if (!match) return answer(404, { error: "not found" });
    const [, owner = "", name = "", wanted] = match;
    const project = projects.get(`${owner}/${name}`);
    const readable = project && (project.visibility === "public" || project.owner === me);
    if (method === "GET") {
      const n = wanted === "latest" ? project?.releases.length : Number(wanted);
      if (!readable || !n || !project.releases[n - 1]) return answer(404, { error: "not found" });
      return answer(200, {
        project: projectJson(project, me),
        release: releaseJson(project, n),
        files: project.releases[n - 1]!.files,
      });
    }
    if (next.refusal) {
      const { status, body: refusal } = next.refusal;
      next.refusal = null;
      return answer(status, refusal);
    }
    if (owner !== me) return answer(404, { code: "not-found", error: "not found" });
    const last = project?.releases.at(-1);
    // Before the revision: a publish whose answer was lost is sent again with the one it had.
    if (
      project?.visibility &&
      last?.file === body?.file &&
      JSON.stringify(last?.files) === JSON.stringify(body?.files)
    )
      return answer(200, {
        project: projectJson(project, me),
        release: releaseJson(project, project.releases.length),
      });
    if ((project?.revision ?? null) !== body?.revision || (body?.id && body.id !== project?.id))
      return answer(409, {
        code: "stale",
        error: "stale",
        ...(project ? { project: projectJson(project, me) } : {}),
      });
    if (!project && !(body?.visibility && body.title && body.license))
      return answer(400, { code: "invalid", error: "a first publish needs a title" });
    const stored: Stored = project ?? {
      id: String(projects.size + 1),
      owner,
      name,
      title: "",
      license: "",
      visibility: null,
      revision: 0,
      from: body?.from ?? null,
      releases: [],
    };
    const release = {
      file: String(body?.file),
      message: String(body?.message),
      files: body?.files as Record<string, string>,
    };
    stored.title = String(body?.title ?? stored.title);
    stored.license = String(body?.license ?? stored.license);
    stored.visibility = String(body?.visibility ?? stored.visibility);
    stored.revision += 1;
    stored.releases.push(release);
    projects.set(`${owner}/${name}`, stored);
    return answer(201, {
      project: projectJson(stored, me),
      release: releaseJson(stored, stored.releases.length),
    });
  };
  return { fetch, projects, seen, next };
}

const readBody = (response: HttpServerResponse.HttpServerResponse) => {
  const raw = response.body as { readonly body?: Uint8Array };
  return {
    status: response.status,
    body: raw.body ? (JSON.parse(new TextDecoder().decode(raw.body)) as Json) : {},
  };
};

/** Ink Build on one computer, signed in as `token`, with `root` open. */
const inkBuild = Effect.fn("inkBuild")(function* (
  cloud: Pick<ReturnType<typeof fakeCloud>, "fetch">,
  { token = "charlie", session = ownerSession as object, cloudUrl = "https://inkbuild.com" } = {},
) {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const home = NodeFS.realpathSync.native(makeTempDir());
  const deps = {
    auth: { getSessionState: () => Effect.succeed(session) },
    processRunner,
    homeDir: home,
  } as unknown as InkHttpDeps;
  const handlers = makePublishHandlers(deps, {
    fetch: cloud.fetch,
    env: { INK_CLOUD_API_URL: cloudUrl },
  });
  const request = (body?: Json) =>
    HttpServerRequest.fromWeb(
      new Request("http://127.0.0.1/api/ink/publish", {
        method: body ? "POST" : "GET",
        headers: token ? { [INK_CLOUD_TOKEN_HEADER]: token } : {},
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  const engine = (root: string) =>
    ({
      projectRoot: root,
      status: () => ({ project: root, inkCli: null, binaryPath: null, engineVersion: "0.3.8" }),
      proxyRequest: () =>
        Effect.succeed({
          status: 200,
          contentType: "application/json",
          body: new TextEncoder().encode(JSON.stringify({ project: root })),
        }),
    }) as unknown as EngineHandle;
  const run = <E>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, never>) =>
    effect.pipe(Effect.map(readBody));
  const platform = Effect.provideService(HostProcess.Platform, "linux" as NodeJS.Platform);
  return {
    home,
    projects: NodePath.join(home, ".ink-build", "projects"),
    preview: (root: string) => run(handlers.preview(engine(root), request()).pipe(platform)),
    setUpGit: (root: string) => run(handlers.setUpGit(engine(root), request({})).pipe(platform)),
    publish: (root: string, body: Json) =>
      run(handlers.publish(engine(root), request(body)).pipe(platform)),
    username: (username: string) => run(handlers.username(request({ username }))),
    open: (body: Json) => run(handlers.open(request(body)).pipe(platform)),
  };
});

function makeProject() {
  const root = NodeFS.realpathSync.native(makeTempDir());
  gitOutput(root, ["init", "-q"]);
  write(root, "README.md", "# Desk gantry\n\nMoves a camera over a desk.\n");
  write(root, "gantry.ink", "(assembly gantry)");
  return root;
}

const first = (digest: unknown): Json => ({
  digest,
  owner: "charlie",
  name: "gantry",
  file: "gantry.ink",
  message: "First release",
  revision: null,
  title: "Desk gantry",
  description: "",
  license: "CERN-OHL-P-2.0",
  visibility: "public",
});

const live = (name: string, test: () => Effect.Effect<void, never, ProcessRunner.ProcessRunner>) =>
  it.live(name, () => test().pipe(Effect.provide(inkTestProcessRunnerLayer)));

describe("publishing", () => {
  live("measures publication as the cloud's UTF-8 JSON files object", () =>
    Effect.gen(function* () {
      const root = makeProject();
      const path = "部品.txt";
      const text = '⚙️\n"\\';
      write(root, path, text);
      const files = Object.fromEntries(
        ["README.md", "gantry.ink", path].map((p) => [
          p,
          NodeFS.readFileSync(NodePath.join(root, p), "utf8"),
        ]),
      );
      const bytes = Buffer.byteLength(JSON.stringify(files));
      const limits = { bytes, files: 3 };
      const cloud = fakeCloud(limits);
      const app = yield* inkBuild(cloud);
      const shown = yield* app.preview(root);
      expect(shown.status).toBe(200);
      expect((yield* app.publish(root, first(shown.body.digest))).status).toBe(200);
      expect(cloud.seen.at(-1)?.body?.files).toEqual(files);
      limits.bytes--;
      expect((yield* app.preview(root)).status).toBe(413);
      limits.bytes++;
      limits.files--;
      expect((yield* app.preview(root)).status).toBe(413);
      limits.bytes = 13 << 20;
      expect((yield* app.preview(root)).status).toBe(502);
    }),
  );

  live("sends the files shown, remembers the project, then adds a release to it", () =>
    Effect.gen(function* () {
      const cloud = fakeCloud();
      const app = yield* inkBuild(cloud);
      const root = makeProject();
      write(root, ".env", "TOKEN=1");

      const shown = yield* app.preview(root);
      expect(shown).toMatchObject({
        status: 200,
        body: {
          me: { username: "charlie" },
          title: "Desk gantry",
          description: "Moves a camera over a desk.",
          files: [
            { path: "README.md", bytes: 43 },
            { path: "gantry.ink", bytes: 17 },
          ],
          leftOut: [{ path: ".env", reason: "hidden" }],
          imports: [],
          models: ["gantry.ink"],
          file: "gantry.ink",
          origin: null,
          project: null,
        },
      });
      const published = yield* app.publish(root, first(shown.body.digest));
      expect(published).toMatchObject({
        status: 200,
        body: {
          created: true,
          remembered: true,
          release: { n: 1 },
          project: { url: "https://inkbuild.com/charlie/gantry" },
        },
      });
      expect(cloud.seen.at(-1)?.body).toMatchObject({
        client: "Ink Build 0.3.8",
        files: { "gantry.ink": "(assembly gantry)" },
      });
      expect(Object.keys(cloud.seen.at(-1)!.body!.files as Json)).toEqual([
        "README.md",
        "gantry.ink",
      ]);
      expect(readProjectOrigin(root)).toEqual({
        server: "https://inkbuild.com",
        id: "1",
        owner: "charlie",
        project: "gantry",
        release: 1,
        revision: 1,
      });
      expect(gitOutput(root, ["status", "--porcelain", "-uall"])).not.toContain("origin.json");

      write(root, "gantry.ink", "(assembly gantry2)");
      const again = yield* app.preview(root);
      expect(again.body).toMatchObject({
        origin: { release: 1, revision: 1 },
        project: { mine: true },
      });
      const next: Json = {
        digest: again.body.digest,
        owner: "charlie",
        name: "gantry",
        file: "gantry.ink",
        message: "Stiffer",
        revision: 1,
        id: "1",
      };
      expect((yield* app.publish(root, next)).body).toMatchObject({ release: { n: 2 } });
      expect(readProjectOrigin(root)).toMatchObject({ release: 2, revision: 2 });
      // The same files again make nothing.
      const { digest } = (yield* app.preview(root)).body;
      const same = yield* app.publish(root, { ...next, digest, revision: 2 });
      expect(same.body).toMatchObject({ created: false, release: { n: 2 } });
    }),
  );

  live("puts a folder under Git when asked, and can then publish it", () =>
    Effect.gen(function* () {
      const app = yield* inkBuild(fakeCloud());
      const root = NodeFS.realpathSync.native(makeTempDir());
      write(root, "gantry.ink", "(assembly gantry)");
      expect(yield* app.preview(root)).toMatchObject({ status: 409, body: { code: "no-git" } });
      expect(NodeFS.readdirSync(root)).toEqual(["gantry.ink"]);
      expect((yield* app.setUpGit(root)).status).toBe(200);
      expect(gitOutput(root, ["log", "--format=%s"])).toBe("Initial Ink project");
      expect((yield* app.preview(root)).body.files).toEqual([{ path: "gantry.ink", bytes: 17 }]);
    }),
  );

  live(
    "shows only what goes: titles from published files, any published .ink as the main one",
    () =>
      Effect.gen(function* () {
        const app = yield* inkBuild(fakeCloud());
        const root = makeProject();
        write(root, ".gitignore", "README.md\nall.ink\n");
        NodeFS.rmSync(NodePath.join(root, "gantry.ink"));
        write(root, "src/motors/gantry.ink", "(assembly gantry)");
        write(root, "top.ink", "(assembly top)");
        // Ignored, and hides `top.ink` from Home's own list.
        write(root, "all.ink", '(import "top.ink")\n(assembly all)');
        const { body } = yield* app.preview(root);
        expect(body).toMatchObject({
          description: "",
          models: ["src/motors/gantry.ink", "top.ink"],
        });
        expect(body.title).not.toBe("Desk gantry");
      }),
  );

  live("refuses an account answer it can't rely on", () =>
    Effect.gen(function* () {
      const app = yield* inkBuild({ fetch: async () => Response.json({ username: "charlie" }) });
      expect(yield* app.preview(makeProject())).toMatchObject({
        status: 502,
        body: { code: "invalid-response" },
      });
      expect((yield* app.username("charlie")).body.code).toBe("invalid-response");
    }),
  );

  live("sends nothing when the files changed after they were shown", () =>
    Effect.gen(function* () {
      const cloud = fakeCloud();
      const app = yield* inkBuild(cloud);
      const root = makeProject();
      const { body } = yield* app.preview(root);
      write(root, "key.txt", "new");
      const calls = cloud.seen.length;
      const refused = yield* app.publish(root, first(body.digest));
      expect(refused).toMatchObject({ status: 409, body: { code: "review-changed" } });
      expect(cloud.seen.length).toBe(calls);
    }),
  );

  live("passes each refusal on with what the page needs to explain it", () =>
    Effect.gen(function* () {
      const cloud = fakeCloud();
      const app = yield* inkBuild(cloud);
      const root = makeProject();
      const { body } = yield* app.preview(root);
      const request = first(body.digest);
      const refusals: Array<[number, Json]> = [
        [
          422,
          {
            code: "secrets",
            error: "likely secrets",
            findings: [{ path: "notes.md", line: 3, kind: "AWS access key" }],
            accept: "abc",
          },
        ],
        [403, { code: "private-limit", error: "limit" }],
        [429, { code: "daily-limit", error: "limit" }],
        [403, { code: "not-a-publisher", error: "not invited" }],
        [403, { code: "username-required", error: "username" }],
        [413, { code: "quota", error: "full" }],
        [400, { code: "invalid", error: "bad path" }],
      ];
      for (const [status, refusal] of refusals) {
        cloud.next.refusal = { status, body: refusal };
        expect(yield* app.publish(root, request)).toEqual({ status, body: refusal });
      }
      expect(readProjectOrigin(root)).toBeNull();
      cloud.next.refusal = { status: 500, body: {} };
      expect((yield* app.publish(root, request)).body.code).toBe("cloud-error");

      expect((yield* app.publish(root, { ...request, accept: "abc" })).status).toBe(200);
      expect(cloud.seen.at(-1)?.body?.accept).toBe("abc");
      // Another machine that never saw that release can't overwrite it, but is told what is there.
      write(root, "gantry.ink", "(assembly another)");
      const elsewhere = first((yield* app.preview(root)).body.digest);
      expect(yield* app.publish(root, elsewhere)).toMatchObject({
        status: 409,
        body: { code: "stale", project: { id: "1", revision: 1, latest: 1 } },
      });
    }),
  );

  live("asks for a sign-in, a session that may publish, and an Ink Cloud that takes projects", () =>
    Effect.gen(function* () {
      const cloud = fakeCloud();
      const root = makeProject();
      const codeOf = Effect.fn(function* (options: Parameters<typeof inkBuild>[1]) {
        const app = yield* inkBuild(cloud, options);
        const answers = [yield* app.preview(root), yield* app.publish(root, first("x"))];
        return answers.map(({ status, body }) => [status, body.code ?? null]);
      });
      expect(yield* codeOf({ token: "" })).toEqual([
        [401, "signed-out"],
        [401, "signed-out"],
      ]);
      expect(yield* codeOf({ session: readOnlySession })).toEqual([
        [403, null],
        [403, null],
      ]);
      expect(yield* codeOf({ session: { authenticated: false } })).toEqual([
        [401, null],
        [401, null],
      ]);
      expect((yield* codeOf({ cloudUrl: "off" }))[0]).toEqual([503, "not-configured"]);
      expect((yield* codeOf({ token: "expired" }))[0]).toEqual([401, "unauthorized"]);
      const closed = yield* inkBuild({ fetch: async () => Response.json({}, { status: 404 }) });
      expect((yield* closed.preview(root)).body.code).toBe("not-available");
    }),
  );

  live("sets a username once it is free", () =>
    Effect.gen(function* () {
      const app = yield* inkBuild(fakeCloud(), { token: "new-account" });
      expect(yield* app.username("charlie")).toMatchObject({
        status: 409,
        body: { code: "username-taken" },
      });
      expect((yield* app.username("robin")).body).toMatchObject({ username: "robin" });
    }),
  );
});

describe("opening a published project", () => {
  const published = (files: Record<string, string>, file = "gantry.ink") => {
    const cloud = fakeCloud();
    cloud.projects.set("charlie/gantry", {
      id: "7",
      owner: "charlie",
      name: "gantry",
      title: "Desk gantry",
      license: "MIT",
      visibility: "public",
      revision: 4,
      from: null,
      releases: [{ file, message: "First", files }],
    });
    return cloud;
  };
  const address: Json = { owner: "charlie", project: "gantry", release: 1 };

  live("makes a new folder under Git each time, then publishes from it as a fork", () =>
    Effect.gen(function* () {
      const cloud = published({
        "gantry.ink": "(assembly gantry)",
        "exports/plate.txt": "kept, though the .gitignore written here names its folder",
      });
      const app = yield* inkBuild(cloud, { token: "will" });
      const opened = yield* app.open(address);
      const root = NodePath.join(app.projects, "gantry");
      expect(opened).toEqual({
        status: 200,
        body: {
          path: root,
          name: "Desk gantry",
          primaryModelPath: NodePath.join(root, "gantry.ink"),
          underGit: true,
        },
      });
      expect(gitOutput(root, ["log", "--format=%s"])).toBe("Open charlie/gantry release 1");
      expect(gitOutput(root, ["ls-files"])).toBe(".gitignore\nexports/plate.txt\ngantry.ink");
      // The release's files, and the two Ink Build adds.
      const found = NodeFS.readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory())
        .map((entry) => NodePath.relative(root, NodePath.join(entry.parentPath, entry.name)))
        .filter((path) => !path.startsWith(`.git${NodePath.sep}`));
      expect(found.toSorted()).toEqual([
        ".gitignore",
        ".ink/origin.json",
        "exports/plate.txt",
        "gantry.ink",
      ]);
      expect(gitOutput(root, ["status", "--porcelain", "-uall"])).toBe("");
      expect(readProjectOrigin(root)).toEqual({
        server: "https://inkbuild.com",
        id: "7",
        owner: "charlie",
        project: "gantry",
        release: 1,
        revision: 4,
      });

      write(root, "gantry.ink", "(assembly mine)");
      const second = yield* app.open({ ...address, release: null, origin: "https://inkbuild.com" });
      expect(second.body.path).toBe(`${root}-2`);
      expect(NodeFS.readFileSync(NodePath.join(root, "gantry.ink"), "utf8")).toBe(
        "(assembly mine)",
      );

      // The credit is part of what was looked at: another origin, or none, is looked at again.
      const looked = (yield* app.preview(root)).body.digest;
      const origin = NodePath.join(root, ".ink", "origin.json");
      const saved = NodeFS.readFileSync(origin, "utf8");
      const fork = { ...first(looked), owner: "will", fork: true };
      write(root, ".ink/origin.json", saved.replace('"release": 1', '"release": 2'));
      expect((yield* app.publish(root, fork)).body.code).toBe("review-changed");
      NodeFS.rmSync(origin);
      expect((yield* app.publish(root, fork)).body.code).toBe("review-changed");
      write(root, ".ink/origin.json", saved);
      expect(cloud.projects.has("will/gantry")).toBe(false);

      const { body } = yield* app.preview(root);
      expect(body).toMatchObject({ origin: { id: "7" }, project: { mine: false } });
      const forked = yield* app.publish(root, { ...first(body.digest), owner: "will", fork: true });
      expect(forked.status).toBe(200);
      expect(cloud.projects.get("will/gantry")?.from).toEqual({ id: "7", release: 1 });
      expect(readProjectOrigin(root)).toMatchObject({ owner: "will", release: 1 });
    }),
  );

  live("opens a public project signed out, and only from its own Ink Cloud", () =>
    Effect.gen(function* () {
      const cloud = published({ "gantry.ink": "(assembly gantry)" });
      const app = yield* inkBuild(cloud, { token: "" });
      const elsewhere = yield* app.open({ ...address, origin: "https://evil.test" });
      expect(elsewhere).toMatchObject({ status: 400, body: { code: "other-server" } });
      for (const hostile of [
        { ...address, owner: "charlie/../.." },
        { ...address, project: "..%2f" },
        { ...address, release: "1/../2" },
        { ...address, release: 0 },
      ])
        expect((yield* app.open(hostile)).status).toBe(400);
      expect(cloud.seen).toEqual([]);
      expect((yield* app.open({ ...address, release: 9 })).body.code).toBe("not-found");
      expect((yield* app.open(address)).status).toBe(200);
    }),
  );

  live("keeps a project Git can't take, says so, and can set Git up when publishing", () =>
    Effect.gen(function* () {
      const app = yield* inkBuild(published({ "gantry.ink": "(assembly gantry)" }));
      const real = yield* ProcessRunner.ProcessRunner;
      // Git starts a repository here, then fails to commit.
      const failing = yield* inkBuild(published({ "gantry.ink": "(assembly gantry)" })).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, {
          run: (input) =>
            real.run(input.args[0] === "add" ? { ...input, args: ["no-such-command"] } : input),
        }),
      );
      const opened = yield* failing.open(address);
      expect(opened).toMatchObject({ status: 200, body: { underGit: false } });
      const root = String(opened.body.path);
      expect(NodeFS.readdirSync(root).toSorted()).toEqual([".gitignore", ".ink", "gantry.ink"]);
      expect((yield* app.preview(root)).body.code).toBe("no-git");
      expect((yield* app.setUpGit(root)).status).toBe(200);
      expect(gitOutput(root, ["ls-files"])).toBe(".gitignore\ngantry.ink");
      expect((yield* app.preview(root)).body).toMatchObject({ origin: { id: "7", release: 1 } });
    }),
  );

  live("makes nothing from an answer that isn't what was asked for", () =>
    Effect.gen(function* () {
      const cloud = published({ "gantry.ink": "x" });
      const app = yield* inkBuild({
        fetch: async (input, init) => {
          const reply = (await (await cloud.fetch(input, init)).json()) as Record<string, Json>;
          return Response.json({ ...reply, ...swapped(reply) });
        },
      });
      let swapped = (_: Record<string, Json>): Json => ({});
      for (const swap of [
        ({ project }: Record<string, Json>) => ({ project: { ...project, owner: "riley" } }),
        ({ project }: Record<string, Json>) => ({ project: { ...project, name: "lathe" } }),
        ({ release }: Record<string, Json>) => ({ release: { ...release, n: 2 } }),
        ({ release }: Record<string, Json>) => ({ release: { ...release, file: "README.md" } }),
        () => ({ files: { "README.md": "# Gantry" } }),
      ]) {
        swapped = swap;
        for (const release of [1, null])
          expect((yield* app.open({ ...address, release })).body.code).toBe("invalid-response");
      }
      expect(NodeFS.readdirSync(app.home)).toEqual([]);
    }),
  );

  live("writes nothing for a release with a path it can't take, and cleans up a failed write", () =>
    Effect.gen(function* () {
      for (const path of [
        "../../escaped.ink",
        ".git/hooks/post-checkout",
        ".claude/settings.json",
        "lib/Agents.md",
        "opencode.json",
        ".gitignore",
        "CON.ink",
        "/x",
      ]) {
        const cloud = published({ "gantry.ink": "x", [path]: "x" });
        const app = yield* inkBuild(cloud);
        const refused = yield* app.open(address);
        expect(refused.status).toBe(422);
        expect(refused.body.error).toContain(path);
        expect(NodeFS.existsSync(app.projects)).toBe(false);
        expect(NodeFS.readdirSync(app.home)).toEqual([]);
      }
      // Stopped partway, after its files are written: they go, and nothing else does.
      const app = yield* inkBuild(published({ "gantry.ink": "x" })).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, {
          run: () => Effect.die(new Error("Git fell over")),
        }),
      );
      write(app.projects, "gantry/mine.ink", "mine");
      expect((yield* app.open(address)).status).toBe(500);
      expect(NodeFS.readdirSync(app.projects)).toEqual(["gantry"]);
      expect(NodeFS.readdirSync(NodePath.join(app.projects, "gantry"))).toEqual(["mine.ink"]);
    }),
  );

  live("starts a new project when the one it came from is gone, or its name was used again", () =>
    Effect.gen(function* () {
      const cloud = published({ "gantry.ink": "(assembly gantry)" });
      const app = yield* inkBuild(cloud, { token: "will" });
      const root = String((yield* app.open(address)).body.path);
      const old = cloud.projects.get("charlie/gantry")!;
      cloud.projects.set("charlie/gantry", { ...old, id: "8" });
      expect((yield* app.preview(root)).body).toMatchObject({ origin: { id: "7" }, project: null });
      cloud.projects.delete("charlie/gantry");
      expect((yield* app.preview(root)).body).toMatchObject({ origin: { id: "7" }, project: null });
    }),
  );
});
