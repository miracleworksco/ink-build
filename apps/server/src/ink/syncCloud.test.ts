import { afterEach, describe, expect, it } from "vite-plus/test";
import { INK_CLOUD_TOKEN_HEADER } from "./inkCloud.ts";
import { managedProject, syncCloud, syncConfig } from "./syncCloud.ts";
import { createTempDirTracker, writeTestFile } from "./testHelpers.ts";

const env = { INK_CLOUD_API_URL: "https://cloud.example", INK_CLOUD_API_KEY: "host-key" };
const installation = { installationId: "05865448-ad77-4221-8051-154cb8586dbb" };
const owner = { ...installation, accountId: "23" };
const project = {
  id: "38",
  name: "hinge",
  save: 4,
  updated: "2026-12-01T00:00:00.000Z",
  version: "v4",
  release: 2,
  linked: true,
};
const limits = { bytes: 8 << 20, files: 1000 };
const head = { ...owner, project, limits };
const list = { ...owner, projects: [project], limits };
const files = { "arm.ink": "private design" };
const edit = { ...owner, expectedSave: 2, opId: "7967ca23-fbad-4fa6-9758-454b6195a050", files };
const create = { ...edit, expectedSave: 0, name: "joint" };
const saved = { projectId: project.id, version: "v3", save: 3 };
const { makeTempDir, cleanup } = createTempDirTracker("ink-sync-");
afterEach(cleanup);

function client(
  answers: unknown[],
  settings: Record<string, string | undefined> = env,
  token = "user-token",
) {
  const calls: Array<{
    url: string;
    auth: string | null;
    prefer: string | null;
    method: string | undefined;
    body: unknown;
    redirect: string | undefined;
  }> = [];
  const cloud = syncCloud(
    { headers: { authorization: "Bearer server-session", [INK_CLOUD_TOKEN_HEADER]: token } },
    new AbortController().signal,
    {
      env: settings,
      fetch: async (url, init) => {
        calls.push({
          url: String(url),
          auth: new Headers(init?.headers).get("authorization"),
          prefer: new Headers(init?.headers).get("prefer"),
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
          redirect: init?.redirect,
        });
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return answer instanceof Response ? answer : Response.json(answer ?? null);
      },
    },
  );
  return { cloud, calls };
}

describe("Ink Cloud private project transport", () => {
  it("never uses the host key, server session or an unsafe URL for private projects", async () => {
    expect(syncConfig({ env: { INK_CLOUD_API_KEY: "host-key" } }).configured).toBe(false);
    const unconfigured = client([], {});
    await expect(unconfigured.cloud.list()).rejects.toMatchObject({ code: "not-configured" });
    expect(unconfigured.calls).toEqual([]);
    const signedOut = client([], env, "");
    expect(signedOut.cloud.baseUrl).toBe("https://cloud.example/api/v1");
    await expect(signedOut.cloud.list()).rejects.toMatchObject({ code: "signed-out" });
    expect(signedOut.calls).toEqual([]);
    const unsafe = client([], { ...env, INK_CLOUD_API_URL: "http://cloud.example" });
    await expect(unsafe.cloud.list()).rejects.toMatchObject({ code: "not-configured" });
    expect(unsafe.calls).toEqual([]);
  });

  it("checks the installation without credentials before any authenticated read or write", async () => {
    const other = { installationId: "8e04aedf-2c31-43c5-96ea-958bf06193d1" };
    const { cloud, calls } = client([other, other, other]);
    await expect(cloud.list(owner)).rejects.toMatchObject({ code: "identity" });
    await expect(cloud.head(project.id, owner)).rejects.toMatchObject({ code: "identity" });
    await expect(cloud.write(project.id, edit)).rejects.toMatchObject({ code: "identity" });
    expect(calls).toEqual(
      Array.from({ length: 3 }, () => ({
        method: "GET",
        url: "https://cloud.example/api/v1/private/installation",
        auth: null,
        prefer: null,
        body: undefined,
        redirect: "error",
      })),
    );
  });

  it("creates at the configured service and refuses unexpected fields before any network call", async () => {
    const result = { ...saved, projectId: "42", save: 1 };
    const { cloud, calls } = client([installation, list, { ...result, ...owner }]);
    await expect(cloud.write(null, { ...create, token: "unrelated" })).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(cloud.head("../installation", owner)).rejects.toMatchObject({ code: "invalid" });
    expect(calls).toEqual([]);
    await expect(cloud.write(null, create)).resolves.toEqual(result);
    expect(calls[2]).toMatchObject({
      url: "https://cloud.example/api/v1/private/projects",
      method: "POST",
      body: create,
    });
  });

  it("checks the account before sending data for a new or existing project", async () => {
    const { cloud, calls } = client([
      installation,
      { ...list, accountId: "8" },
      installation,
      { ...head, accountId: "8" },
    ]);
    await expect(cloud.write(null, create)).rejects.toMatchObject({ code: "identity" });
    await expect(cloud.write(project.id, edit)).rejects.toMatchObject({ code: "identity" });
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET", "GET", "GET"]);
    expect(calls.every((c) => c.body === undefined)).toBe(true);
  });

  it("lets the service replay an older operation without changing its ID or starting save", async () => {
    const { cloud, calls } = client([installation, head, { ...owner, ...saved }]);
    await expect(cloud.write(project.id, edit)).resolves.toEqual(saved);
    expect(calls[1]).toMatchObject({ method: "GET", auth: "Bearer user-token" });
    expect(calls[2]).toEqual({
      method: "POST",
      url: "https://cloud.example/api/v1/private/projects/38/saves",
      auth: "Bearer user-token",
      prefer: null,
      body: edit,
      redirect: "error",
    });
  });

  it("reads only the requested project, save, release and page of history", async () => {
    const snapshot = {
      project,
      save: 2,
      version: "v2",
      files,
      excluded: ["AGENTS.md"],
      outputModels: true,
    };
    const published = { ...snapshot, save: 0 };
    const history = {
      rows: [{ n: 3, message: "undo", at: project.updated, version: "v3" }],
      total: 4,
    };
    const { cloud, calls } = client([
      installation,
      { ...list, outputModels: true, usage: { stored: 0 } },
      installation,
      { ...head, outputModels: true },
      installation,
      { ...owner, ...snapshot },
      installation,
      { ...owner, ...published },
      installation,
      { ...owner, project, ...history },
    ]);
    await expect(cloud.list()).resolves.toEqual({ ...list, outputModels: true, managed: false });
    await expect(cloud.head(project.id, owner)).resolves.toEqual({
      project,
      limits,
      outputModels: true,
    });
    await expect(cloud.snapshot(project.id, 2, owner)).resolves.toEqual(snapshot);
    await expect(cloud.snapshot(project.id, 0, owner, 1)).resolves.toEqual(published);
    await expect(cloud.history(project.id, 1, owner)).resolves.toEqual(history);
    expect(calls.filter((c) => c.auth).every((c) => c.prefer === "include-output-models")).toBe(
      true,
    );
    expect(
      calls.filter((c) => c.auth).map((c) => new URL(c.url).pathname + new URL(c.url).search),
    ).toEqual([
      "/api/v1/private/projects",
      "/api/v1/private/projects/38",
      "/api/v1/private/projects/38/saves/2",
      "/api/v1/private/projects/38/releases/1",
      "/api/v1/private/projects/38/history?offset=1",
    ]);
  });

  it("refuses mismatched or malformed replies instead of accepting them as confirmed", async () => {
    const snapshot = { ...head, save: 4, version: project.version, files, excluded: [] };
    const { cloud } = client([
      installation,
      { ...head, project: { ...project, id: "39" } },
      installation,
      { ...snapshot, save: 3 },
      installation,
      { ...snapshot, files: { "../escape.ink": "x" } },
      installation,
      { ...snapshot, files: { "arm.ink": null } },
      installation,
      head,
      { ...owner, ...saved, accountId: "8" },
      installation,
      head,
      { ...owner, ...saved, projectId: "39" },
    ]);
    const invalid = { code: "invalid-response" };
    await expect(cloud.head(project.id, owner)).rejects.toMatchObject(invalid);
    await expect(cloud.snapshot(project.id, 4, owner)).rejects.toMatchObject(invalid);
    await expect(cloud.snapshot(project.id, 4, owner)).rejects.toMatchObject(invalid);
    await expect(cloud.snapshot(project.id, 4, owner)).rejects.toMatchObject(invalid);
    await expect(cloud.write(project.id, edit)).rejects.toMatchObject({ code: "identity" });
    await expect(cloud.write(project.id, edit)).rejects.toMatchObject(invalid);
  });

  it("never relays network or cloud error text, even when the operation is uncertain", async () => {
    const echoed = "user-token private design";
    const { cloud, calls } = client([
      installation,
      head,
      new Error(echoed),
      installation,
      head,
      Response.json({ code: "conflict", error: echoed }, { status: 409 }),
      Response.redirect("https://elsewhere.example", 307),
    ]);
    await expect(cloud.write(project.id, edit)).rejects.toMatchObject({
      code: "unreachable",
      message: expect.not.stringMatching(/user-token|private design/),
    });
    await expect(cloud.write(project.id, edit)).rejects.toMatchObject({
      code: "conflict",
      message: expect.not.stringMatching(/user-token|private design/),
    });
    await expect(cloud.list()).rejects.toMatchObject({ code: "invalid-response" });
    expect(calls.every((c) => c.redirect === "error")).toBe(true);
    expect(calls).toHaveLength(7);
  });

  it("keeps an uncertain operation pending when a proxy or the account check fails", async () => {
    const { cloud } = client([
      installation,
      Response.json({ code: "conflict" }, { status: 409 }),
      installation,
      head,
      new Response("Request failed", { status: 413 }),
    ]);
    const uncertain = { status: 502, code: "invalid-response" };
    await expect(cloud.write(project.id, edit)).rejects.toMatchObject(uncertain);
    await expect(cloud.write(project.id, edit)).rejects.toMatchObject(uncertain);
  });

  it("only uses the current operator grant, scoped to its assigned installation, account and project", async () => {
    const dir = makeTempDir();
    const issue = (token: string) =>
      writeTestFile(dir, "grant", JSON.stringify({ ...owner, projectId: project.id, token }));
    const first = "ink_project_" + "a".repeat(43);
    const second = "ink_project_" + "b".repeat(43);
    const settings = {
      ...env,
      INK_PROJECT_SYNC_API_URL: "http://127.0.0.1:9030",
      INK_PROJECT_SYNC_GRANT_FILE: issue(first),
    };
    const { cloud, calls } = client([installation, head, installation, head], settings);
    expect(syncConfig({ env: settings })).toEqual({ managed: true, configured: true });
    expect(managedProject({ env })).toBeNull();
    expect(managedProject({ env: settings })).toEqual({ ...owner, projectId: project.id });
    await expect(cloud.list()).resolves.toEqual({ ...list, managed: true });
    issue(second);
    await expect(cloud.head(project.id, owner)).resolves.toEqual({ project, limits });
    await expect(cloud.write(null, create)).rejects.toMatchObject({ status: 403 });
    await expect(cloud.head("39", owner)).rejects.toMatchObject({ status: 403 });
    await expect(cloud.head(project.id, { ...owner, accountId: "8" })).rejects.toMatchObject({
      code: "identity",
    });
    issue("host-key");
    expect(() => managedProject({ env: settings })).toThrow(/valid Ink Cloud grant/);
    await expect(cloud.list()).rejects.toMatchObject({ code: "grant" });
    writeTestFile(dir, "grant", "invalid");
    await expect(cloud.list()).rejects.toMatchObject({ code: "grant" });
    expect(calls.map((c) => c.auth)).toEqual([null, "Bearer " + first, null, "Bearer " + second]);
    expect(calls[1]?.url).toBe("http://127.0.0.1:9030/api/v1/private/projects/38");
  });

  it("never falls back to personal access if either managed setting is missing or unsafe", async () => {
    const settings = {
      ...env,
      INK_PROJECT_SYNC_API_URL: "http://127.0.0.1:9030",
      INK_PROJECT_SYNC_GRANT_FILE: writeTestFile(makeTempDir(), "grant", "{}"),
    };
    for (const invalid of [
      { INK_PROJECT_SYNC_API_URL: undefined },
      { INK_PROJECT_SYNC_API_URL: "http://cloud.example" },
      { INK_PROJECT_SYNC_GRANT_FILE: undefined },
      { INK_PROJECT_SYNC_GRANT_FILE: "relative/grant" },
    ]) {
      const config = { ...settings, ...invalid };
      expect(syncConfig({ env: config })).toEqual({ managed: true, configured: false });
      const { cloud, calls } = client([], config);
      await expect(cloud.list()).rejects.toMatchObject({ code: "not-configured" });
      expect(calls).toEqual([]);
    }
  });
});
