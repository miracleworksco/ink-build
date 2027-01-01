import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";

import { resolveBundledInkEnv, resolveBundledInkLayout } from "./DesktopInkBundle.ts";

function makeVirtualFileSystem(entries: {
  readonly files: ReadonlyArray<string>;
  readonly dirs: ReadonlyArray<string>;
  readonly contents?: Readonly<Record<string, string>>;
}) {
  const fileSet = new Set([...entries.files, ...Object.keys(entries.contents ?? {})]);
  const dirSet = new Set(entries.dirs);
  const notFound = (method: string, candidate: string) =>
    PlatformError.systemError({
      _tag: "NotFound",
      module: "FileSystem",
      method,
      pathOrDescriptor: candidate,
    });
  const fakeStat = (type: "File" | "Directory"): FileSystem.File.Info =>
    ({ type }) as FileSystem.File.Info;

  return FileSystem.layerNoop({
    readFileString: (candidate) => {
      const content = entries.contents?.[candidate];
      return content === undefined
        ? Effect.fail(notFound("readFileString", candidate))
        : Effect.succeed(content);
    },
    stat: (candidate) => {
      if (fileSet.has(candidate)) return Effect.succeed(fakeStat("File"));
      if (dirSet.has(candidate)) return Effect.succeed(fakeStat("Directory"));
      return Effect.fail(
        PlatformError.systemError({
          _tag: "NotFound",
          module: "FileSystem",
          method: "stat",
          pathOrDescriptor: candidate,
        }),
      );
    },
  });
}

describe("DesktopInkBundle", () => {
  it.effect("ignores a packaged legacy runtime and its plugin and catalog paths", () => {
    const resourcesPath = "/old/resources";
    const layout = resolveBundledInkLayout(resourcesPath, "linux");
    return resolveBundledInkEnv({
      isPackaged: true,
      isDevelopment: false,
      resourcesPath,
      platform: "linux",
      baseEnv: {},
    }).pipe(
      Effect.map((env) => assert.deepEqual(env, {})),
      Effect.provide(
        makeVirtualFileSystem({
          files: [layout.inkBin, `${layout.binDir}/ink-engine`],
          dirs: [layout.catalogDir],
          contents: { [`${layout.binDir}/manifest.json`]: '{"unified":false}' },
        }),
      ),
    );
  });

  it.effect("respects explicit user INK_ENGINE_BIN and INK_BIN overrides in packaged mode", () => {
    const resourcesPath = "/Applications/Ink Build.app/Contents/Resources";
    const layout = resolveBundledInkLayout(resourcesPath, "darwin");
    return resolveBundledInkEnv({
      isPackaged: true,
      isDevelopment: false,
      resourcesPath,
      platform: "darwin",
      baseEnv: {
        PATH: "/usr/bin",
        INK_ENGINE_BIN: "/custom/ink-engine",
        INK_BIN: "/custom/ink",
        INK_SKILL_PATH: "/custom/SKILL.md",
      },
    }).pipe(
      Effect.map((env) => {
        assert.equal(env.INK_ENGINE_BIN, undefined);
        assert.equal(env.INK_BIN, undefined);
        assert.equal(env.INK_SKILL_PATH, undefined);
        assert.equal(env.INK_PLUGINS, undefined);
        assert.equal(env.INK_PATH, `${resourcesPath}/ink/catalog`);
        assert.equal(env.PATH, `${resourcesPath}/ink/bin:/usr/bin`);
      }),
      Effect.provide(
        makeVirtualFileSystem({
          files: [layout.inkBin, layout.skillPath],
          contents: { [`${layout.binDir}/manifest.json`]: '{"unified":true}' },
          dirs: [layout.catalogDir],
        }),
      ),
    );
  });

  it.effect("leaves dev-mode resolution untouched even when resources/ink exists", () => {
    const resourcesPath = "/repo/apps/desktop/resources";
    const layout = resolveBundledInkLayout(resourcesPath, "darwin");
    return Effect.gen(function* () {
      const devResult = yield* resolveBundledInkEnv({
        isPackaged: true,
        isDevelopment: true,
        resourcesPath,
        platform: "darwin",
        baseEnv: { PATH: "/usr/bin" },
      });
      assert.deepEqual(devResult, {});

      const unpackagedResult = yield* resolveBundledInkEnv({
        isPackaged: false,
        isDevelopment: false,
        resourcesPath,
        platform: "darwin",
        baseEnv: { PATH: "/usr/bin" },
      });
      assert.deepEqual(unpackagedResult, {});
    }).pipe(
      Effect.provide(
        makeVirtualFileSystem({
          files: [layout.inkBin],
          contents: { [`${layout.binDir}/manifest.json`]: '{"unified":true}' },
          dirs: [layout.catalogDir],
        }),
      ),
    );
  });

  it.effect("returns empty env when packaged app has no bundled resources/ink directory", () =>
    resolveBundledInkEnv({
      isPackaged: true,
      isDevelopment: false,
      resourcesPath: "/missing/resources",
      platform: "linux",
      baseEnv: { PATH: "/usr/bin" },
    }).pipe(
      Effect.map((env) => {
        assert.deepEqual(env, {});
      }),
      Effect.provide(makeVirtualFileSystem({ files: [], dirs: [] })),
    ),
  );

  describe("unified single-binary bundle", () => {
    const UNIFIED_MANIFEST = JSON.stringify({ version: "0.6.0", binaries: { unified: true } });

    it.effect("macOS: sets only INK_BIN and skips stale split binaries", () => {
      const resourcesPath = "/Applications/Ink Build.app/Contents/Resources";
      const layout = resolveBundledInkLayout(resourcesPath, "darwin");
      return resolveBundledInkEnv({
        isPackaged: true,
        isDevelopment: false,
        resourcesPath,
        platform: "darwin",
        baseEnv: { PATH: "/usr/bin:/bin" },
      }).pipe(
        Effect.map((env) => {
          assert.equal(env.INK_BIN, `${resourcesPath}/ink/bin/ink`);
          assert.equal("INK_ENGINE_BIN" in env, false);
          assert.equal("INK_BOM_BIN" in env, false);
          assert.equal("INK_PLUGINS" in env, false);
          assert.equal(env.INK_PATH, `${resourcesPath}/ink/catalog`);
          assert.equal(env.INK_SKILL_PATH, `${resourcesPath}/ink/skills/ink/SKILL.md`);
          assert.equal(env.PATH, `${resourcesPath}/ink/bin:/usr/bin:/bin`);
        }),
        Effect.provide(
          makeVirtualFileSystem({
            // Leftover split binaries from an older install must be ignored.
            files: [
              layout.inkBin,
              `${layout.binDir}/ink-engine`,
              `${layout.binDir}/ink-bom`,
              layout.skillPath,
            ],
            dirs: [layout.catalogDir],
            contents: { [`${layout.binDir}/manifest.json`]: UNIFIED_MANIFEST },
          }),
        ),
      );
    });

    it.effect("Linux: leaves explicit plugins untouched", () => {
      const resourcesPath = "/tmp/.mount_InkBuild/resources";
      const layout = resolveBundledInkLayout(resourcesPath, "linux");
      return resolveBundledInkEnv({
        isPackaged: true,
        isDevelopment: false,
        resourcesPath,
        platform: "linux",
        baseEnv: {
          PATH: "/usr/bin",
          INK_PLUGINS: "/home/alice/.ink/plugins",
          INK_PATH: "/user/parts",
        },
      }).pipe(
        Effect.map((env) => {
          assert.equal(env.INK_BIN, `${resourcesPath}/ink/bin/ink`);
          assert.equal("INK_ENGINE_BIN" in env, false);
          assert.equal("INK_PLUGINS" in env, false);
          assert.equal(env.PATH, `${resourcesPath}/ink/bin:/usr/bin`);
          assert.equal(env.INK_PATH, `${layout.catalogDir}:/user/parts`);
        }),
        Effect.provide(
          makeVirtualFileSystem({
            files: [layout.inkBin],
            dirs: [layout.catalogDir],
            contents: { [`${layout.binDir}/manifest.json`]: JSON.stringify({ unified: true }) },
          }),
        ),
      );
    });

    it.effect("Windows: resolves ink.exe and respects an explicit user INK_BIN", () => {
      const resourcesPath = "C:\\Program Files\\Ink Build\\resources";
      const layout = resolveBundledInkLayout(resourcesPath, "win32");
      const run = (baseEnv: Record<string, string>) =>
        resolveBundledInkEnv({
          isPackaged: true,
          isDevelopment: false,
          resourcesPath,
          platform: "win32",
          baseEnv,
        });
      return Effect.all([
        run({
          Path: "C:\\Windows\\System32",
          INK_PATH: `D:\\My Parts;${layout.catalogDir.toUpperCase()}`,
        }),
        run({ Path: "C:\\Windows\\System32", INK_BIN: "D:\\ink\\ink.exe" }),
      ]).pipe(
        Effect.map(([env, overridden]) => {
          assert.equal(env.INK_BIN, "C:\\Program Files\\Ink Build\\resources\\ink\\bin\\ink.exe");
          assert.equal(env.INK_PATH, `${layout.catalogDir};D:\\My Parts`);
          assert.equal(env.INK_SKILL_PATH, layout.skillPath);
          assert.equal("INK_ENGINE_BIN" in env, false);
          assert.equal("INK_BOM_BIN" in env, false);
          assert.equal("INK_PLUGINS" in env, false);
          assert.equal(
            env.PATH,
            "C:\\Program Files\\Ink Build\\resources\\ink\\bin;C:\\Windows\\System32",
          );
          assert.equal("Path" in env, true);
          assert.equal(env.Path, undefined);
          assert.equal("INK_BIN" in overridden, false);
          assert.equal("INK_ENGINE_BIN" in overridden, false);
        }),
        Effect.provide(
          makeVirtualFileSystem({
            files: [layout.inkBin, layout.skillPath],
            dirs: [layout.catalogDir],
            contents: {
              [`${layout.binDir}\\manifest.json`]: UNIFIED_MANIFEST,
            },
          }),
        ),
      );
    });
  });
});
