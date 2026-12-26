// oxlint-disable effecttsgo/node-builtin-import -- Use a synthetic local file and stall only this test's codec worker.
import * as NodeFS from "node:fs";
import * as NodeWorkerThreads from "node:worker_threads";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { vi } from "vite-plus/test";

import { chatImagePreview } from "./chatImagePreview.ts";
import { createTempDirTracker } from "./testHelpers.ts";

it.live("a stuck or crashed worker only skips the failed picture", () =>
  Effect.gen(function* () {
    const dirs = createTempDirTracker("chat-preview-");
    const root = dirs.makeTempDir();
    const input = Buffer.alloc(33_000);
    input.writeUInt32BE(0x89504e47);
    input.write("IHDR", 12);
    input.writeUInt32BE(640, 16);
    input.writeUInt32BE(480, 20);
    for (const file of ["first", "next", "last"])
      NodeFS.writeFileSync(root + "/" + file + ".png", input);
    const run = (file: string) => chatImagePreview(root + "/" + file + ".png", "tile2");
    const started = Promise.withResolvers<void>();
    using calls = vi
      .spyOn(NodeWorkerThreads.Worker.prototype, "postMessage")
      .mockImplementationOnce(() => started.resolve());
    try {
      const first = yield* Effect.forkChild(run("first"));
      yield* Effect.promise(() => started.promise);
      expect(yield* run("next")).toBeNull();
      expect(first.pollUnsafe()).toBeUndefined();
      expect(yield* Fiber.join(first)).toBeNull();
      expect(yield* run("first")).toBeNull();
      expect(calls).toHaveBeenCalledTimes(1);

      calls.mockImplementationOnce(function (this: NodeWorkerThreads.Worker) {
        this.emit("error", new Error("Worker ran out of memory"));
      });
      expect(yield* run("next")).toBeNull();
      // A per-picture crash must not permanently disable the codec for other files.
      yield* run("last");
      expect(calls).toHaveBeenCalledTimes(3);
    } finally {
      dirs.cleanup();
    }
  }),
);
