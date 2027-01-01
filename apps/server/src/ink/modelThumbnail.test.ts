// oxlint-disable effecttsgo/node-builtin-import -- Writes temp models, fake renders and a disk cache.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { INK_THUMBNAIL_STALE_HEADER } from "../httpCors.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { makeInkHttpLayer } from "./http.ts";
import { InkEngineService } from "./InkEngineService.ts";
import { buildInkBackgroundSubprocessEnv } from "./inkUtil.ts";
import type { RunCli } from "./procurement.ts";
import {
  decodePng,
  encodePng,
  frameModelRender,
  makeModelThumbnails,
  validateInkModelPath,
  type RgbImage,
} from "./modelThumbnail.ts";
import {
  cliRun,
  createTempDirTracker,
  inkTestProcessRunnerLayer,
  ownerSession,
  writeTestFile,
} from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-thumb-");
const disposers: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  while (disposers.length > 0) await disposers.pop()?.();
  cleanup();
});

/** A `size`² studio-grey panel with a caption top-left and a dark box where the model is. */
function fakeRender(size = 256): RgbImage {
  const pixels = new Uint8Array(size * size * 3).fill(245);
  const paint = (x0: number, y0: number, x1: number, y1: number, value: number) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) pixels.fill(value, (y * size + x) * 3, (y * size + x) * 3 + 3);
    }
  };
  paint(4, 4, 60, 11, 70);
  paint(100, 60, 140, 200, 30);
  return { width: size, height: size, pixels };
}

const pixelAt = (image: RgbImage, x: number, y: number) =>
  Array.from(image.pixels.subarray((y * image.width + x) * 3, (y * image.width + x) * 3 + 3));

describe("PNG framing", () => {
  it("round-trips RGB pixels", async () => {
    const image = fakeRender(64);
    const decoded = decodePng(await encodePng(image));
    expect(decoded?.width).toBe(64);
    expect(decoded?.height).toBe(64);
    expect(Buffer.from(decoded!.pixels).equals(Buffer.from(image.pixels))).toBe(true);
  });

  it("rejects bytes that are not a PNG it can read", () => {
    expect(decodePng(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it("drops the caption and centers the model in a 16:10 frame", () => {
    const framed = frameModelRender(fakeRender());
    expect(framed.width / framed.height).toBeCloseTo(1.6, 1);
    let caption = 0;
    let model = 0;
    let sumX = 0;
    let sumY = 0;
    for (let y = 0; y < framed.height; y++) {
      for (let x = 0; x < framed.width; x++) {
        const [r] = pixelAt(framed, x, y);
        if (r === 70) caption += 1;
        if (r === 30) {
          model += 1;
          sumX += x;
          sumY += y;
        }
      }
    }
    expect(caption).toBe(0);
    expect(model).toBe(40 * 140);
    expect(sumX / model / framed.width).toBeCloseTo(0.5, 1);
    expect(sumY / model / framed.height).toBeCloseTo(0.5, 1);
    expect(pixelAt(framed, 0, 0)).toEqual([245, 245, 245]);
    const square = frameModelRender(fakeRender(), 1);
    expect(square.width).toBe(square.height);
  });
});

describe("validateInkModelPath", () => {
  it("rejects model links outside the project, even through an intermediate directory", () => {
    const dir = makeTempDir();
    const project = NodePath.join(dir, "proj");
    const sibling = NodePath.join(dir, "proj-evil");
    NodeFS.mkdirSync(project);
    NodeFS.mkdirSync(sibling);
    NodeFS.writeFileSync(NodePath.join(sibling, "demo.ink"), "");
    NodeFS.symlinkSync(sibling, NodePath.join(project, "parts"));
    NodeFS.symlinkSync("parts/demo.ink", NodePath.join(project, "link.ink"));
    expect(validateInkModelPath(NodePath.join(project, "link.ink"))).toBeNull();
    expect(validateInkModelPath(NodePath.join(project, "parts/demo.ink"), project)).toBeNull();
  });

  it("accepts only absolute, existing .ink files named without ..", () => {
    const dir = makeTempDir();
    const model = NodePath.join(dir, "demo.ink");
    NodeFS.writeFileSync(model, "(assembly a)");
    NodeFS.writeFileSync(NodePath.join(dir, "notes.txt"), "");
    expect(validateInkModelPath(model)).toBe(model);
    expect(validateInkModelPath(NodePath.join(dir, "notes.txt"))).toBeNull();
    expect(validateInkModelPath(NodePath.join(dir, "missing.ink"))).toBeNull();
    expect(validateInkModelPath(`${dir}/../${NodePath.basename(dir)}/demo.ink`)).toBeNull();
    expect(validateInkModelPath("demo.ink")).toBeNull();
  });
});

describe("makeModelThumbnails", () => {
  const setup = () => {
    const dir = makeTempDir();
    const model = NodePath.join(dir, "demo.ink");
    NodeFS.writeFileSync(model, "(assembly a)");
    const calls: string[][] = [];
    const runCli: RunCli = async (_cli, args) => {
      calls.push([...args]);
      const out = args[args.indexOf("--out") + 1]!;
      NodeFS.writeFileSync(out, await encodePng(fakeRender(64)));
      return cliRun();
    };
    return { dir, model, calls, runCli, baseDir: makeTempDir() };
  };

  it("renders once, then answers from memory and from disk in a new process", async () => {
    const { model, calls, runCli, baseDir } = setup();
    const thumbnails = makeModelThumbnails({ baseDir, runCli });
    const [first, concurrent] = await Promise.all([
      thumbnails.render(model, "/bin/ink"),
      thumbnails.render(model, "/bin/ink"),
    ]);
    expect(first).not.toBeNull();
    expect(concurrent).toBe(first);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(
      expect.arrayContaining(["render", model, "--view", "iso", "--size", "640", "--clean"]),
    );
    expect(await thumbnails.render(model, "/bin/ink")).toBe(first);

    const restarted = makeModelThumbnails({ baseDir, runCli });
    const fromDisk = await restarted.render(model, null);
    expect(Buffer.from(fromDisk!).equals(Buffer.from(first!))).toBe(true);
    expect(calls).toHaveLength(1);
    const cached = NodeFS.readdirSync(NodePath.join(baseDir, "cache", "thumbnails"));
    expect(cached.filter((name) => name.endsWith(".png"))).toHaveLength(1);
  });

  it.each([
    { known: ["--load-pose"], rejects: "--picture-only" },
    { known: [], rejects: "--load-pose and --picture-only" },
  ])("leaves out what an older CLI rejects: $rejects", async ({ known }) => {
    const { model, calls, runCli, baseDir } = setup();
    const thumbnails = makeModelThumbnails({
      baseDir,
      runCli: async (cli, args, options) => {
        const unknown = ["--load-pose", "--picture-only"].find(
          (flag) => args.includes(flag) && !known.includes(flag),
        );
        if (unknown) {
          calls.push([...args]);
          return cliRun(
            JSON.stringify({ error: { message: `unknown option ${unknown} for 'render'` } }),
            1,
          );
        }
        return runCli(cli, args, options);
      },
    });
    expect(await thumbnails.render(model, "/bin/ink")).not.toBeNull();
    const plain = calls.at(-1)!.filter((arg) => !known.includes(arg));
    expect(calls).toHaveLength(3 - known.length);
    expect(calls[0]).toEqual([...plain, "--load-pose", "--picture-only"]);
    expect(calls.at(-1)).toEqual([...plain, ...known]);
  });

  it("re-renders once the model or a file it imports changes", async () => {
    const { dir, model, calls, runCli, baseDir } = setup();
    const part = NodePath.join(dir, "parts", "bracket.ink");
    NodeFS.mkdirSync(NodePath.dirname(part));
    NodeFS.writeFileSync(part, "(part bracket)");
    NodeFS.writeFileSync(model, '(import "parts/bracket.ink")\n(assembly a)');
    const thumbnails = makeModelThumbnails({ baseDir, runCli });
    await thumbnails.render(model, "/bin/ink");
    NodeFS.writeFileSync(model, '(import "parts/bracket.ink")\n(assembly a-changed)');
    await thumbnails.render(model, "/bin/ink");
    NodeFS.writeFileSync(part, "(part bracket-thicker)");
    await thumbnails.render(model, "/bin/ink");
    await thumbnails.render(model, "/bin/ink");
    expect(calls).toHaveLength(3);
  });

  it("draws and watches the project's own part ahead of the installed one", async () => {
    const { dir, calls, runCli, baseDir } = setup();
    const installed = makeTempDir();
    vi.stubEnv("INK_PATH", installed);
    const model = writeTestFile(dir, "models/arm.ink", '(import "parts/pin.ink")');
    const local = writeTestFile(dir, "parts/pin.ink", "(body pin)");
    const fallback = writeTestFile(installed, "parts/pin.ink", "(body pin)");
    const roots: string[] = [];
    const thumbnails = makeModelThumbnails({
      baseDir,
      runCli: (cli, args, options) => {
        roots.push(options.env?.INK_PATH ?? "");
        return runCli(cli, args, options);
      },
    });
    const image = await thumbnails.render(model, "/bin/ink");
    expect(image).not.toBeNull();
    NodeFS.writeFileSync(fallback, "(body other)");
    expect(thumbnails.lookup(model, null)).toMatchObject({ state: "ready", png: image });
    NodeFS.writeFileSync(local, "(body longer-pin)");
    expect(thumbnails.lookup(model, null).state).toBe("stale");
    expect(await thumbnails.render(model, "/bin/ink")).not.toBeNull();
    expect(calls).toHaveLength(2);
    const path = [NodeFS.realpathSync(dir), installed].join(NodePath.delimiter);
    expect(roots).toEqual([path, path]);
  });

  it("keeps a late render of an older edit from replacing the newest Home preview", async () => {
    const { model, runCli, baseDir } = setup();
    const release = Promise.withResolvers<void>();
    let first = true;
    const thumbnails = makeModelThumbnails({
      baseDir,
      runCli: async (cli, args, options) => {
        if (first) {
          first = false;
          await release.promise;
          NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, await encodePng(fakeRender(96)));
          return cliRun();
        }
        return runCli(cli, args, options);
      },
    });
    const older = thumbnails.render(model, "/bin/ink");
    NodeFS.writeFileSync(model, "(assembly newer)");
    const newest = await thumbnails.render(model, "/bin/ink");
    release.resolve();
    await older;
    NodeFS.writeFileSync(model, "(assembly another-edit)");
    expect(thumbnails.lookup(model, null)).toMatchObject({ state: "stale", png: newest });
  });

  it("stops unattended card renders once polling ends and retries without a failure delay", async () => {
    const { dir, model, runCli, baseDir } = setup();
    const other = NodePath.join(dir, "other.ink");
    NodeFS.writeFileSync(other, "(assembly other)");
    const started: string[] = [];
    const stopped = vi.fn();
    const thumbnails = makeModelThumbnails({
      baseDir,
      maxConcurrent: 1,
      runCli: async (cli, args, options) => {
        started.push(args[1]!);
        if (started.length > 1) return runCli(cli, args, options);
        await new Promise<void>((resolve) => {
          options.signal?.addEventListener("abort", () => {
            stopped();
            resolve();
          });
        });
        return cliRun("", null);
      },
    });
    vi.useFakeTimers();
    try {
      expect(thumbnails.lookup(model, "/bin/ink").state).toBe("rendering");
      expect(thumbnails.lookup(other, "/bin/ink").state).toBe("rendering");
      await vi.advanceTimersByTimeAsync(4_000);
      expect(thumbnails.lookup(model, "/bin/ink").state).toBe("rendering");
      await vi.advanceTimersByTimeAsync(4_000);
      expect(stopped).not.toHaveBeenCalled();
      // A direct request can arrive while the aborted CLI is still exiting.
      vi.advanceTimersByTime(2_000);
      expect(stopped).toHaveBeenCalledOnce();
      expect(started).toEqual([model]);
    } finally {
      vi.useRealTimers();
    }
    expect(await thumbnails.render(model, "/bin/ink")).not.toBeNull();
    expect(started).toEqual([model, model]);
    thumbnails.dispose();
  });

  it.each([false, true])(
    "skips abandoned cards with staggered polls when a slot opens (last card still polled: %s)",
    async (keepPolling) => {
      const { dir, model, baseDir } = setup();
      const hidden = NodePath.join(dir, "hidden.ink");
      const visible = NodePath.join(dir, "visible.ink");
      NodeFS.writeFileSync(hidden, "(assembly hidden)");
      NodeFS.writeFileSync(visible, "(assembly visible)");
      const started: string[] = [];
      const thumbnails = makeModelThumbnails({
        baseDir,
        maxConcurrent: 1,
        runCli: async (_cli, args, { signal }) => {
          started.push(args[1]!);
          await new Promise<void>((resolve) => signal!.addEventListener("abort", () => resolve()));
          return cliRun("", null);
        },
      });
      vi.useFakeTimers();
      try {
        thumbnails.lookup(model, "/bin/ink");
        // Home closes between polls. The queued cards were last seen later than the running one.
        await vi.advanceTimersByTimeAsync(750);
        thumbnails.lookup(hidden, "/bin/ink");
        thumbnails.lookup(visible, "/bin/ink");
        await vi.advanceTimersByTimeAsync(3_250);
        if (keepPolling) thumbnails.lookup(visible, "/bin/ink");
        await vi.advanceTimersByTimeAsync(2_000);
        expect(started).toEqual(keepPolling ? [model, visible] : [model]);
      } finally {
        thumbnails.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("drops a superseded edit immediately but keeps a render joined by a direct caller", async () => {
    const { dir, model, baseDir, runCli } = setup();
    const imported = NodePath.join(dir, "part.ink");
    NodeFS.writeFileSync(model, '(import "part.ink")\n(assembly a)');
    NodeFS.writeFileSync(imported, "(part original)");
    const signals: AbortSignal[] = [];
    const release = Promise.withResolvers<void>();
    const thumbnails = makeModelThumbnails({
      baseDir,
      runCli: async (cli, args, options) => {
        signals.push(options.signal!);
        await release.promise;
        return runCli(cli, args, options);
      },
    });
    vi.useFakeTimers();
    try {
      thumbnails.lookup(model, "/bin/ink");
      NodeFS.writeFileSync(imported, "(part modified-part)");
      thumbnails.lookup(model, "/bin/ink");
      expect(signals[0]?.aborted).toBe(true);
      const answer = thumbnails.render(model, "/bin/ink");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(signals[1]?.aborted).toBe(false);
      release.resolve();
      expect(await answer).not.toBeNull();
    } finally {
      release.resolve();
      thumbnails.dispose();
      vi.useRealTimers();
    }
  });

  it("finishes active renders but never launches a queued CLI after shutdown", async () => {
    const { dir, model, calls, runCli, baseDir } = setup();
    const other = NodePath.join(dir, "other.ink");
    NodeFS.writeFileSync(other, "(assembly other)");
    const thumbnails = makeModelThumbnails({ baseDir, runCli, maxConcurrent: 1 });
    const active = thumbnails.render(model, "/bin/ink");
    const queued = thumbnails.render(other, "/bin/ink");
    thumbnails.dispose();
    expect(await active).not.toBeNull();
    expect(await queued).toBeNull();
    expect(await thumbnails.render(other, "/bin/ink")).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("keeps the render when a pull or checkout only touches file times", async () => {
    const { dir, model, calls, runCli, baseDir } = setup();
    const part = NodePath.join(dir, "bracket.ink");
    NodeFS.writeFileSync(part, "(part bracket)");
    NodeFS.writeFileSync(model, '(import "bracket.ink")\n(assembly a)');
    const first = await makeModelThumbnails({ baseDir, runCli }).render(model, "/bin/ink");
    for (const file of [model, part]) NodeFS.utimesSync(file, 2_000_000_000, 2_000_000_000);

    const restarted = makeModelThumbnails({ baseDir, runCli });
    expect(restarted.lookup(model, "/bin/ink")).toMatchObject({ state: "ready" });
    expect(await restarted.render(model, "/bin/ink")).toEqual(first);
    expect(calls).toHaveLength(1);
  });

  it("shows the last render while an edited model re-renders, then the new one", async () => {
    const { model, runCli, baseDir } = setup();
    const before = await makeModelThumbnails({ baseDir, runCli }).render(model, "/bin/ink");
    NodeFS.writeFileSync(model, "(assembly a-changed)");
    let finish!: () => void;
    const restarted = makeModelThumbnails({
      baseDir,
      runCli: async (_cli, args) => {
        await new Promise<void>((resolve) => (finish = resolve));
        const out = args[args.indexOf("--out") + 1]!;
        NodeFS.writeFileSync(out, await encodePng(fakeRender(96)));
        return cliRun();
      },
    });

    const stale = restarted.lookup(model, "/bin/ink");
    expect(stale).toMatchObject({
      state: "stale",
      png: before,
      etag: expect.stringMatching(/^"[0-9a-f]{64}"$/),
      rendering: true,
    });
    expect(restarted.lookup(model, null)).toMatchObject({
      state: "stale",
      png: before,
      rendering: false,
    });
    const rendering = restarted.render(model, "/bin/ink");
    finish();
    const after = await rendering;
    expect(after).not.toEqual(before);
    expect(restarted.lookup(model, "/bin/ink")).toMatchObject({ state: "ready", png: after });
  });

  it("answers cached models at once while another model is still rendering", async () => {
    const { dir, model: cachedModel, runCli, baseDir } = setup();
    await makeModelThumbnails({ baseDir, runCli }).render(cachedModel, "/bin/ink");
    vi.stubEnv("INK_PATH", undefined);
    const bin = makeTempDir();
    const cli = writeTestFile(bin, "ink");
    writeTestFile(bin, "catalog/parts/pin.ink", "(body pin)");
    const coldModel = writeTestFile(dir, "cold.ink", '(import "parts/pin.ink")');
    let renderSignal: AbortSignal | undefined;
    let finishCold!: () => void;
    const thumbnails = makeModelThumbnails({
      baseDir,
      runCli: async (cli, args, options) => {
        renderSignal = options.signal;
        await new Promise<void>((resolve) => (finishCold = resolve));
        return runCli(cli, args, options);
      },
    });

    expect(thumbnails.lookup(coldModel, cli)).toEqual({ state: "rendering" });
    const cached = thumbnails.lookup(cachedModel, "/bin/ink");
    expect(cached).toMatchObject({
      state: "ready",
      etag: expect.stringMatching(/^"[0-9a-f]{64}"$/),
    });
    expect(thumbnails.lookup(coldModel, null)).toEqual({ state: "unavailable" });
    expect(renderSignal?.aborted).toBe(false);

    const coldRender = thumbnails.render(coldModel, cli);
    finishCold();
    expect(await coldRender).not.toBeNull();
    expect(thumbnails.lookup(coldModel, cli).state).toBe("ready");
  });

  it("answers null for a failed render and waits before retrying it", async () => {
    const { model, baseDir } = setup();
    let attempts = 0;
    let now = 1_000;
    let timedOut = false;
    const thumbnails = makeModelThumbnails({
      baseDir,
      now: () => now,
      runCli: async () => {
        attempts += 1;
        return { ...cliRun("", 1, "boom"), timedOut };
      },
    });
    expect(await thumbnails.render(model, "/bin/ink")).toBeNull();
    expect(await thumbnails.render(model, "/bin/ink")).toBeNull();
    expect(attempts).toBe(1);
    now += 61_000;
    timedOut = true;
    await thumbnails.render(model, "/bin/ink");
    expect(attempts).toBe(2);
    // A model too large to draw in time is not begun again each minute Home is open.
    now += 61_000;
    await thumbnails.render(model, "/bin/ink");
    expect(attempts).toBe(2);
  });

  it("never runs the CLI for a path it would not render", async () => {
    const { dir, calls, runCli, baseDir } = setup();
    const thumbnails = makeModelThumbnails({ baseDir, runCli });
    expect(await thumbnails.render(NodePath.join(dir, "missing.ink"), "/bin/ink")).toBeNull();
    expect(await thumbnails.render("/etc/passwd", "/bin/ink")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("renders at most two models at once by default, Rayon-capped, and queues the rest", async () => {
    const { dir, baseDir } = setup();
    const writeModel = (name: string) => {
      const file = NodePath.join(dir, `${name}.ink`);
      NodeFS.writeFileSync(file, `(assembly ${name})`);
      return file;
    };
    const m1 = writeModel("m1");
    const m2 = writeModel("m2");
    const m3 = writeModel("m3");

    const startedOrder: string[] = [];
    const gates = new Map<string, () => void>();
    const waiters = new Map<string, Promise<void>>();
    const startedSignals = new Map<string, () => void>();
    for (const file of [m1, m2, m3]) {
      let markStarted!: () => void;
      waiters.set(file, new Promise<void>((resolve) => (markStarted = resolve)));
      startedSignals.set(file, markStarted);
    }

    let active = 0;
    let peak = 0;
    const rayonThreads = new Set<string | undefined>();
    const thumbnails = makeModelThumbnails({
      baseDir,
      runCli: async (_cli, args, { env }) => {
        const file = args[1]!;
        rayonThreads.add(env?.RAYON_NUM_THREADS);
        startedOrder.push(NodePath.basename(file));
        active += 1;
        peak = Math.max(peak, active);
        startedSignals.get(file)?.();
        await new Promise<void>((resolve) => gates.set(file, resolve));
        NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, await encodePng(fakeRender(32)));
        active -= 1;
        return cliRun();
      },
    });

    expect(thumbnails.lookup(m1, "/bin/ink")).toEqual({ state: "rendering" });
    expect(thumbnails.lookup(m2, "/bin/ink")).toEqual({ state: "rendering" });
    expect(thumbnails.lookup(m3, "/bin/ink")).toEqual({ state: "rendering" });
    await Promise.all([waiters.get(m1), waiters.get(m2)]);
    for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    expect(startedOrder).toEqual(["m1.ink", "m2.ink"]);
    expect(peak).toBe(2);

    gates.get(m1)?.();
    await waiters.get(m3);
    gates.get(m2)?.();
    gates.get(m3)?.();
    expect(await thumbnails.render(m3, "/bin/ink")).not.toBeNull();
    expect(peak).toBe(2);
    expect([...rayonThreads]).toEqual([buildInkBackgroundSubprocessEnv().RAYON_NUM_THREADS]);
    thumbnails.dispose();
  });

  it("resolves latest pointers across symlinks and seeds copied projects from their source example", async () => {
    const { dir, baseDir, runCli } = setup();
    const realProject = NodePath.join(dir, "real-proj");
    NodeFS.mkdirSync(realProject);
    const source = NodePath.join(realProject, "demo.ink");
    NodeFS.writeFileSync(source, "(assembly source)");
    const linkedProject = NodePath.join(dir, "linked-proj");
    NodeFS.symlinkSync(realProject, linkedProject, "junction");
    const linkedModel = NodePath.join(linkedProject, "demo.ink");

    const thumbnails = makeModelThumbnails({ baseDir, runCli });
    const rendered = await thumbnails.render(source, "/bin/ink");
    expect(rendered).not.toBeNull();

    // Edit through the canonical path and look up through the symlink: stale fallback still hits.
    NodeFS.writeFileSync(source, "(assembly source-v2)");
    const restarted = makeModelThumbnails({ baseDir, runCli });
    expect(restarted.lookup(linkedModel, null)).toMatchObject({
      state: "stale",
      png: rendered,
      rendering: false,
    });

    // Seed a freshly copied project from the cached source example so first view is never blank.
    const copyModel = NodePath.join(dir, "copy.ink");
    NodeFS.writeFileSync(copyModel, "(assembly copied-differently)");
    restarted.seedLatest(copyModel, source);
    expect(restarted.lookup(copyModel, null)).toMatchObject({
      state: "stale",
      png: rendered,
      rendering: false,
    });
  });
});

describe("Ink HTTP Home thumbnails end-to-end", () => {
  const SESSION = "Bearer thumb-session";

  function bootThumbnailsServer(options: {
    readonly baseDir: string;
    readonly homeDir: string;
    readonly cwd: string;
    readonly runThumbnailCli: RunCli;
    readonly registeredProjects?: ReadonlyArray<{
      readonly workspaceRoot: string;
      readonly updatedAt: string;
      readonly archivedAt?: string | null;
    }>;
    readonly mode?: "desktop" | "web";
    readonly thumbnailMaxConcurrent?: number;
  }) {
    const engine = {
      projectRoot: options.cwd,
      status: () => ({
        available: true,
        bootState: "ready",
        mcpUrl: null,
        inkCli: "/bin/ink",
        project: options.cwd,
        reason: null,
        binaryPath: null,
        engineVersion: null,
        startupMs: 0,
        startupAttempts: 1,
        startedAt: null,
        lastError: null,
        lastErrorHint: null,
        stderrTail: [],
        runtimeMode: "unified",
      }),
      proxyJson: () =>
        Effect.succeed({
          status: 200,
          contentType: "application/json",
          body: new TextEncoder().encode('{"examples":[]}'),
        }),
    };
    const projectServiceLayer = options.registeredProjects
      ? Layer.succeed(
          ProjectService.ProjectService,
          ProjectService.ProjectService.of({
            listShells: () =>
              Effect.succeed(
                options.registeredProjects!.map((proj, index) => ({
                  id: `proj-${index}`,
                  title: `Project ${index}`,
                  workspaceRoot: proj.workspaceRoot,
                  defaultModelSelection: null,
                  scripts: [],
                  createdAt: proj.updatedAt,
                  updatedAt: proj.updatedAt,
                  archivedAt: proj.archivedAt ?? null,
                })),
              ),
          } as unknown as ProjectService.ProjectService["Service"]),
        )
      : Layer.empty;

    const appLayer = makeInkHttpLayer({
      homeDir: options.homeDir,
      runThumbnailCli: options.runThumbnailCli,
      ...(options.thumbnailMaxConcurrent !== undefined
        ? { thumbnailMaxConcurrent: options.thumbnailMaxConcurrent }
        : {}),
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          inkTestProcessRunnerLayer,
          Layer.succeed(
            EnvironmentAuth.EnvironmentAuth,
            EnvironmentAuth.EnvironmentAuth.of({
              getSessionState: (req: { readonly headers: Record<string, string | undefined> }) =>
                Effect.succeed(
                  (req.headers.authorization === SESSION
                    ? ownerSession
                    : { authenticated: false }) as never,
                ),
            } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
          ),
          Layer.succeed(
            ServerConfig.ServerConfig,
            ServerConfig.ServerConfig.of({
              cwd: options.cwd,
              mode: options.mode ?? "web",
              baseDir: options.baseDir,
            } as unknown as ServerConfig.ServerConfig["Service"]),
          ),
          Layer.succeed(InkEngineService, InkEngineService.of(engine as never)),
          projectServiceLayer,
        ),
      ),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(appLayer);
    disposers.push(dispose);

    const request = (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set("authorization", SESSION);
      return handler(new Request(`http://localhost${path}`, { ...init, headers }));
    };
    return { request, dispose };
  }

  it("does not inspect registered Desktop, Documents or Downloads projects on startup", async () => {
    const homeDir = makeTempDir();
    const roots = ["Desktop", "Documents", "Downloads"].map((name) => NodePath.join(homeDir, name));
    for (const root of roots) {
      NodeFS.mkdirSync(root);
      NodeFS.writeFileSync(NodePath.join(root, "main.ink"), "(assembly test)");
    }
    const server = bootThumbnailsServer({
      baseDir: makeTempDir(),
      homeDir,
      cwd: makeTempDir(),
      mode: "desktop",
      registeredProjects: roots.map((workspaceRoot) => ({
        workspaceRoot,
        updatedAt: "2026-12-10",
      })),
      runThumbnailCli: async () => {
        throw new Error("unexpected startup render");
      },
    });
    const web = bootThumbnailsServer({
      baseDir: makeTempDir(),
      homeDir,
      cwd: makeTempDir(),
      mode: "web",
      registeredProjects: roots.map((workspaceRoot) => ({
        workspaceRoot,
        updatedAt: "2026-12-10",
      })),
      runThumbnailCli: async () => {
        throw new Error("unexpected startup render");
      },
    });
    // Sync the spies into the named ESM imports used by the project scanner.
    const fs: typeof NodeFS = NodeModule.createRequire(import.meta.url)("node:fs");
    using _restore = { [Symbol.dispose]: NodeModule.syncBuiltinESMExports };
    using stat = vi.spyOn(fs, "statSync");
    using read = vi.spyOn(fs, "readdirSync");
    using real = vi.spyOn(fs, "realpathSync");
    NodeModule.syncBuiltinESMExports();
    const touched = () =>
      [...stat.mock.calls, ...read.mock.calls, ...real.mock.calls]
        .map(([path]) => String(path))
        .filter((path) =>
          roots.some((root) => path === root || path.startsWith(root + NodePath.sep)),
        );
    vi.useFakeTimers();
    try {
      expect((await server.request("/api/ink/home/defaults")).status).toBe(200);
      expect((await web.request("/api/ink/home/defaults")).status).toBe(200);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(touched()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
    // Exercise the same spies on a real request to inspect the selected project.
    expect(
      (
        await server.request("/api/ink/home/projects", {
          method: "POST",
          body: JSON.stringify({ roots: [roots[0]] }),
        })
      ).status,
    ).toBe(200);
    expect(touched()).toContain(roots[0]);
  });

  it("refuses an HTTP thumbnail through a linked directory before running Ink", async () => {
    const cwd = makeTempDir();
    const outside = makeTempDir();
    NodeFS.writeFileSync(NodePath.join(outside, "demo.ink"), "(assembly secret)");
    NodeFS.symlinkSync(outside, NodePath.join(cwd, "linked"));
    const runThumbnailCli = vi.fn<RunCli>();
    const server = bootThumbnailsServer({
      baseDir: makeTempDir(),
      homeDir: makeTempDir(),
      cwd,
      runThumbnailCli,
    });
    const path = NodePath.join(cwd, "linked/demo.ink");
    const response = await server.request(
      `/api/ink/model-thumbnail?path=${encodeURIComponent(path)}`,
    );
    expect(response.status).toBe(404);
    expect(runThumbnailCli).not.toHaveBeenCalled();
  });

  it("serves stale-while-revalidate immediately over HTTP, avoids redundant PNG bodies on poll, and swaps cleanly when fresh", async () => {
    const baseDir = makeTempDir();
    const homeDir = makeTempDir();
    const projectDir = makeTempDir();
    const model = NodePath.join(projectDir, "robot.ink");
    NodeFS.writeFileSync(model, "(assembly robot-v1)");

    // Seed initial cached thumbnail on disk.
    await makeModelThumbnails({
      baseDir,
      runCli: async (_cli, args) => {
        NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, await encodePng(fakeRender(48)));
        return cliRun();
      },
    }).render(model, "/bin/ink");

    // Edit the model so the cached thumbnail is now stale.
    NodeFS.writeFileSync(model, "(assembly robot-v2)");

    let releaseFreshRender!: () => void;
    let renderStarted!: () => void;
    const renderStartedPromise = new Promise<void>((resolve) => (renderStarted = resolve));

    const server = bootThumbnailsServer({
      baseDir,
      homeDir,
      cwd: projectDir,
      runThumbnailCli: async (_cli, args) => {
        if (NodeFS.readFileSync(model, "utf8") === "broken") {
          return cliRun("", 1);
        }
        renderStarted();
        await new Promise<void>((resolve) => (releaseFreshRender = resolve));
        NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, await encodePng(fakeRender(64)));
        return cliRun();
      },
    });

    const url = `/api/ink/model-thumbnail?path=${encodeURIComponent(model)}&v=2`;
    const first = await server.request(url);
    expect(first.status).toBe(200);
    expect(first.headers.get(INK_THUMBNAIL_STALE_HEADER)).toBe("1");
    expect(first.headers.get("cache-control")).toBe("no-store");
    const staleEtag = first.headers.get("etag");
    expect(staleEtag).toMatch(/^"[0-9a-f]{64}"$/);
    const staleBytes = new Uint8Array(await first.arrayBuffer());
    expect(staleBytes.byteLength).toBeGreaterThan(0);

    await renderStartedPromise;

    // Follow-up poll with the stale ETag gets a zero-byte 202 while the fresh render is running.
    const poll = await server.request(url, { headers: { "If-None-Match": staleEtag! } });
    expect(poll.status).toBe(202);
    expect((await poll.arrayBuffer()).byteLength).toBe(0);

    // Finish the fresh render and confirm the next poll receives the new immutable PNG.
    releaseFreshRender();
    let fresh!: Response;
    await vi.waitFor(async () => {
      fresh = await server.request(url, { headers: { "If-None-Match": staleEtag! } });
      expect(fresh.status).toBe(200);
    });
    expect(fresh.headers.get(INK_THUMBNAIL_STALE_HEADER)).toBeNull();
    expect(fresh.headers.get("cache-control")).toBe("private, max-age=86400, immutable");
    expect(fresh.headers.get("etag")).not.toBe(staleEtag);
    const freshBytes = new Uint8Array(await fresh.arrayBuffer());
    expect(Buffer.from(freshBytes).equals(Buffer.from(staleBytes))).toBe(false);

    const missing = await server.request(url.replace("robot.ink", "absent.ink"));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");

    NodeFS.writeFileSync(model, "broken");
    await vi.waitFor(async () => {
      const fallback = await server.request(url.replace("v=2", "v=3"));
      expect(fallback.headers.get(INK_THUMBNAIL_STALE_HEADER)).toBe("paused");
      expect(fallback.headers.get("etag")).toBe(fresh.headers.get("etag"));
    });
  });

  it("renders Home thumbnails only when requested, never on boot, listings, or example copies", async () => {
    vi.stubEnv("INK_PATH", undefined);
    vi.stubEnv("INK_EXAMPLES_DIR", undefined);
    const baseDir = makeTempDir();
    const homeDir = makeTempDir();
    const regDir = NodePath.join(makeTempDir(), "reg-project");
    const managedDir = NodePath.join(homeDir, ".ink-build", "projects", "managed-bot");
    const exampleDir = NodePath.join(
      homeDir,
      "Projects",
      "miracleworks",
      "catalog",
      "assemblies",
      "corexy",
    );
    for (const dir of [regDir, managedDir, exampleDir]) NodeFS.mkdirSync(dir, { recursive: true });
    const regModel = NodePath.join(regDir, "main.ink");
    const managedModel = NodePath.join(managedDir, "demo.ink");
    const exampleModel = NodePath.join(exampleDir, "demo.ink");
    NodeFS.writeFileSync(regModel, "(assembly reg)");
    NodeFS.writeFileSync(managedModel, "(assembly managed)");
    NodeFS.writeFileSync(exampleModel, "(assembly corexy)");

    const startedFiles: string[] = [];
    const server = bootThumbnailsServer({
      baseDir,
      homeDir,
      cwd: makeTempDir(),
      thumbnailMaxConcurrent: 2,
      registeredProjects: [{ workspaceRoot: regDir, updatedAt: "2026-12-10T20:00:00.000Z" }],
      runThumbnailCli: async (_cli, args) => {
        startedFiles.push(args[1]!);
        NodeFS.writeFileSync(args[args.indexOf("--out") + 1]!, await encodePng(fakeRender(32)));
        return cliRun();
      },
    });

    vi.useFakeTimers();
    try {
      expect((await server.request("/api/ink/home/defaults")).status).toBe(200);
      expect((await server.request("/api/ink/examples")).status).toBe(200);
      expect((await server.request("/api/ink/home/discovered")).status).toBe(200);
      expect(
        (
          await server.request("/api/ink/home/projects", {
            method: "POST",
            body: JSON.stringify({ roots: [regDir] }),
          })
        ).status,
      ).toBe(200);
      const copied = await server.request("/api/ink/home/copy-example", {
        method: "POST",
        body: JSON.stringify({ exampleId: "corexy", name: "My CoreXY" }),
      });
      expect(copied.status).toBe(200);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(startedFiles).toEqual([]);
    } finally {
      vi.useRealTimers();
    }

    // Requesting one card renders only that model and serves 200 OK once ready.
    const url = `/api/ink/model-thumbnail?path=${encodeURIComponent(regModel)}&v=1`;
    expect((await server.request(url)).status).toBe(202);
    await vi.waitFor(async () => {
      const res = await server.request(url);
      expect(res.status).toBe(200);
      expect(res.headers.get(INK_THUMBNAIL_STALE_HEADER)).toBeNull();
    });
    expect(startedFiles).toEqual([regModel]);
  });
});
