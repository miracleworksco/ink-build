import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { cursorInstallation, CURSOR_SDK_VERSION } from "./installation.ts";

it.effect("a packaged server needs its own complete, pinned Cursor installation", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const check = () =>
      cursorInstallation("file:///resources/app.asar/apps/server/dist/bin.mjs", home);
    assert.isUndefined(check());
    const scope = path.join(home, ".ink-build", "cursor", "node_modules", "@cursor");
    const sdk = path.join(scope, "sdk");
    const platform = yield* HostProcess.Platform;
    const helper = `sdk-${platform}-${yield* HostProcess.Architecture}`;
    const bin = path.join(scope, helper, "bin");
    yield* fs.makeDirectory(sdk, { recursive: true });
    yield* fs.makeDirectory(bin, { recursive: true });
    yield* fs.writeFileString(
      path.join(sdk, "package.json"),
      JSON.stringify({
        name: "@cursor/sdk",
        version: CURSOR_SDK_VERSION,
        exports: { ".": "./index.js", "./sqlite": "./store.js" },
      }),
    );
    for (const name of ["index.js", "store.js"]) {
      yield* fs.writeFileString(
        path.join(sdk, name),
        'throw new Error("probe must not run code");',
      );
    }
    const setHelper = (version: string) =>
      fs.writeFileString(
        path.join(scope, helper, "package.json"),
        JSON.stringify({ name: "@cursor/" + helper, version }),
      );
    yield* setHelper(CURSOR_SDK_VERSION);
    assert.isUndefined(check());
    for (const name of ["rg", "cursorsandbox"]) {
      const tool = path.join(bin, name + (platform === "win32" ? ".exe" : ""));
      yield* fs.writeFileString(tool, "");
      yield* fs.chmod(tool, 0o755);
    }
    assert.equal(
      check()?.resolve("@cursor/sdk/sqlite"),
      path.join(yield* fs.realPath(sdk), "store.js"),
    );
    yield* setHelper("0.0.1");
    assert.isUndefined(check());
  }).pipe(Effect.provide(NodeServices.layer)),
);
