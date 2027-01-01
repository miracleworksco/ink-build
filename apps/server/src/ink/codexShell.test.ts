import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { makeInkCodexShellPath } from "./codexShell.ts";

const mount = "/tmp/.mount_Ink";
const bin = `${mount}/resources/ink/bin`;
const runtime = { INK_BIN: `${bin}/ink` };
const path = "/codex/helpers:/home/test/.local/bin:/login/tools:/usr/bin";
const response = { exitCode: 0, stdout: path + "\n", stderr: "" };

it.effect("prepends only the selected AppImage Ink bin to Codex's own PATH for Ink Build", () =>
  Effect.gen(function* () {
    let probes = 0;
    const resolve = yield* makeInkCodexShellPath(
      mount,
      runtime,
      Effect.sync(() => {
        probes++;
        return response;
      }),
    );
    assert.isUndefined(yield* resolve(undefined, runtime.INK_BIN, {}));
    assert.isUndefined(yield* resolve("/project", undefined, {}));
    assert.isUndefined(yield* resolve("/project", "/custom/ink", {}));
    assert.isUndefined(yield* resolve("/project", runtime.INK_BIN, undefined));
    for (const policy of [
      { set: { PATH: "/custom" } },
      { inherit: "none" },
      { exclude: ["PATH"] },
      { include_only: ["HOME"] },
      { filters: { PATH: "exclude" } },
    ]) {
      assert.isUndefined(
        yield* resolve("/project", runtime.INK_BIN, { shell_environment_policy: policy }),
      );
    }
    assert.equal(probes, 0);
    assert.equal(
      yield* resolve("/project", runtime.INK_BIN, {
        shell_environment_policy: { set: { HOME: "/test" } },
      }),
      `${bin}:${path}`,
    );
    assert.equal(yield* resolve("/project", runtime.INK_BIN, {}), `${bin}:${path}`);
    assert.equal(probes, 1);
    assert.isUndefined(yield* resolve("/other", undefined, {}));
    const other = yield* makeInkCodexShellPath("/other", runtime, Effect.succeed(response));
    assert.isUndefined(yield* other("/project", runtime.INK_BIN, {}));
  }),
);

it.effect("leaves shell settings alone if Codex cannot report its PATH", () =>
  Effect.gen(function* () {
    for (const probe of [
      Effect.fail("unsupported"),
      Effect.succeed({ ...response, exitCode: 1 }),
      Effect.succeed({ ...response, stdout: "\n" }),
      Effect.succeed({ ...response, stdout: "truncated" }),
      Effect.never,
    ]) {
      const resolve = yield* makeInkCodexShellPath(mount, runtime, probe);
      const fiber = yield* Effect.forkChild(resolve("/project", runtime.INK_BIN, {}));
      yield* TestClock.adjust("1 second");
      assert.isUndefined(yield* Fiber.join(fiber));
    }
  }),
);
