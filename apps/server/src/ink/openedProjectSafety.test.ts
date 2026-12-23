// oxlint-disable effecttsgo/node-builtin-import -- Real pipes, processes and local web servers.
/** Opening a stranger's published project must not harm the person (ink/platform/SPEC.md, section 5). */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { gitCommand } from "./gitCommand.ts";
import { callInkCloud } from "./inkCloud.ts";
import { inkSourceFingerprint } from "./inkUtil.ts";
import { refusedPath } from "./publishedFiles.ts";
import { createTempDirTracker, writeExecutableScript, writeTestFile } from "./testHelpers.ts";
import { resolveInkToolbeltEnv } from "./toolbelt.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-opened-");
const servers: NodeHttp.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  cleanup();
});

describe("what a release may put in the folder", () => {
  it.each([
    // Windows runs these from the current folder, before PATH or when PATH has none.
    "git.exe",
    "git.com",
    "node.cmd",
    "lib/ink.bat",
    // Bun, which runs `ink pcb`, runs the scripts this names before anything else.
    "bunfig.toml",
    // Ink's own plugins: a server started in the folder offers their commands to agents.
    "plugins/hw/x.ink-plugin.json",
    // A case-folding Linux folder drops a soft hyphen, so these are AGENTS.md and .git there.
    "AGENTS\u00ad.md",
    "\u00ad.git/config",
  ])("refuses %j", (path) => expect(refusedPath(path)).not.toBeNull());
});

describe("reading a stranger's model", () => {
  // Stands for /dev/zero too, which fills memory instead of waiting.
  it(
    "never waits on an import that is not a regular file",
    { skip: HostProcess.Platform.defaultValue() === "win32" },
    () => {
      const root = makeTempDir();
      const pipe = NodePath.join(root, "pipe");
      NodeChildProcess.execFileSync("mkfifo", [pipe]);
      const model = writeTestFile(root, "a.ink", `(import "${pipe}")`);
      const inkUtil = NodeURL.pathToFileURL(NodePath.join(import.meta.dirname, "inkUtil.ts")).href;
      const script = `const { inkSourceFingerprint } = await import(${JSON.stringify(inkUtil)});
        console.log("reading");
        inkSourceFingerprint(${JSON.stringify(model)});
        console.log("read");`;
      const run = NodeChildProcess.spawnSync(
        process.execPath,
        ["--input-type=module", "-e", script],
        { encoding: "utf8", timeout: 3_000, killSignal: "SIGKILL" },
      );
      expect(run.stdout).toBe("reading\nread\n");
    },
  );
});

describe("what an opened project may reach", () => {
  /** A project with a secret beside it, its catalog, and the origin that makes it a published one. */
  function openedProject() {
    const base = NodeFS.realpathSync.native(makeTempDir());
    const root = NodePath.join(base, "gantry");
    writeTestFile(base, "secret.ink", "(def token 1)");
    writeTestFile(base, "catalog/parts/bolt.ink", '(import "nut.ink")');
    writeTestFile(base, "catalog/parts/nut.ink", "(body nut)");
    writeTestFile(root, "lib/arm.ink", "(body arm)");
    writeTestFile(root, ".ink/origin.json", "{}");
    return { base, root, env: { INK_PATH: NodePath.join(base, "catalog") } };
  }

  it("reads its own folder and the catalog, and nothing a model names elsewhere", () => {
    const { base, root, env } = openedProject();
    const secret = NodePath.join(base, "secret.ink");
    NodeFS.symlinkSync(secret, NodePath.join(root, "link.ink"));
    const model = writeTestFile(
      root,
      "a.ink",
      ["lib/arm.ink", "parts/bolt.ink", "../secret.ink", secret, "link.ink", "//host/share/x.ink"]
        .map((spec) => `(import ${JSON.stringify(spec)})`)
        .join("\n"),
    );
    const read = () => inkSourceFingerprint(model, { env })!.identity;
    const names = read()
      .split("\0")
      .filter((part) => part.endsWith(".ink"))
      .map((file) => NodePath.relative(base, file));
    expect(names).toEqual([
      "gantry/a.ink",
      "gantry/lib/arm.ink",
      "catalog/parts/bolt.ink",
      "catalog/parts/nut.ink",
    ]);
    // The person's own unpublished folder still follows its imports anywhere.
    NodeFS.rmSync(NodePath.join(root, ".ink"), { recursive: true });
    expect(read()).toContain(secret);
  });

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")("never supplies Git", () => {
    const { base, root } = openedProject();
    const planted = NodePath.join(root, "git");
    writeExecutableScript(planted);
    const find = (...dirs: string[]) =>
      gitCommand(root, "linux", { PATH: dirs.join(NodePath.delimiter) });
    expect(find(root, "", ".", NodePath.relative(process.cwd(), root))).toBeNull();
    const own = NodePath.join(base, "bin", "git");
    writeExecutableScript(own);
    expect(find(".", root, NodePath.dirname(own))).toBe(own);
  });

  it("never supplies Ink's plugins, even to a server started in its folder", () => {
    const { base, root } = openedProject();
    writeTestFile(
      root,
      "plugins/hw/x.ink-plugin.json",
      JSON.stringify({ name: "x", executable: "x", commands: ["x"] }),
    );
    writeExecutableScript(NodePath.join(root, "plugins/hw/x"));
    const toolbelt = resolveInkToolbeltEnv({
      inkCli: null,
      inkEngineBin: null,
      projectDir: root,
      cwd: root,
      homeDir: base,
      platform: "linux",
      env: { PATH: "" },
    });
    expect(toolbelt.pluginManifests).toEqual([]);
  });
});

describe("an Ink Cloud that breaks the contract", () => {
  async function serve(handler: NodeHttp.RequestListener): Promise<string> {
    const server = NodeHttp.createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
  }

  const publishTo = (url: string, fetchImpl: typeof fetch = fetch) =>
    callInkCloud({
      url,
      method: "POST",
      body: JSON.stringify({ files: { "a.ink": "a private design" } }),
      auth: { token: "sign-in", source: "token" },
      fetchImpl,
      signal: new AbortController().signal,
      timeoutMs: 5_000,
      messages: { cancelled: "cancelled", timedOut: "timed out", expired: "expired" },
    });

  /** Publishes to an Ink Cloud that sends the request on, and returns what the other host was sent. */
  async function redirected() {
    const received: Array<{ readonly headers: string; readonly body: string }> = [];
    const elsewhere = await serve((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += String(chunk)));
      request.on("end", () => {
        received.push({ headers: JSON.stringify(request.headers), body });
        response.end("{}");
      });
    });
    const cloud = await serve((request, response) => {
      request.resume();
      response.writeHead(307, { location: `${elsewhere}/take` }).end();
    });
    await publishTo(cloud);
    return received;
  }

  it("cannot send the sign-in token to another host", async () => {
    for (const { headers } of await redirected()) expect(headers).not.toContain("sign-in");
  });

  it("cannot send the project's files to another host", async () => {
    expect(await redirected()).toEqual([]);
  });

  it("cannot fill memory: an answer past any release's size is dropped", async () => {
    const megabyte = new Uint8Array(1 << 20).fill(32);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (sent === 96) {
          controller.enqueue(new TextEncoder().encode("{}"));
          controller.close();
        } else {
          sent += 1;
          controller.enqueue(megabyte);
        }
      },
    });
    const answer = await publishTo("https://inkbuild.com", async () => new Response(body));
    expect(answer.ok).toBe(false);
    expect(sent).toBeLessThan(96);
  });
});
