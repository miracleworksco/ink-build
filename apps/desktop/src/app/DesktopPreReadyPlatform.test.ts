import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterEach, beforeEach, vi } from "vite-plus/test";

const {
  isPackagedMock,
  appendSwitchMock,
  getSwitchValueMock,
  hasSwitchMock,
  registerSchemesMock,
  setDesktopNameMock,
  mkdirSyncMock,
  writeFileSyncMock,
  copyFileSyncMock,
  execFileSyncMock,
  readFileSyncMock,
  symlinkSyncMock,
  readlinkSyncMock,
} = vi.hoisted(() => ({
  isPackagedMock: vi.fn(),
  appendSwitchMock: vi.fn(),
  getSwitchValueMock: vi.fn(),
  hasSwitchMock: vi.fn(),
  registerSchemesMock: vi.fn(),
  setDesktopNameMock: vi.fn(),
  mkdirSyncMock: vi.fn(),
  writeFileSyncMock: vi.fn(),
  copyFileSyncMock: vi.fn(),
  execFileSyncMock: vi.fn(),
  readFileSyncMock: vi.fn(),
  symlinkSyncMock: vi.fn(),
  readlinkSyncMock: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    on: vi.fn(),
    setDesktopName: setDesktopNameMock,
    getVersion: () => "0.0.37",
    get isPackaged() {
      return isPackagedMock();
    },
    getAppPath: () => "/tmp/.mount_T3/resources/app.asar",
    commandLine: {
      appendSwitch: appendSwitchMock,
      getSwitchValue: getSwitchValueMock,
      hasSwitch: hasSwitchMock,
    },
  },
  protocol: {
    registerSchemesAsPrivileged: registerSchemesMock,
  },
}));

vi.mock("node:fs", () => ({
  readFileSync: readFileSyncMock,
  existsSync: () => false,
  mkdirSync: mkdirSyncMock,
  writeFileSync: writeFileSyncMock,
  copyFileSync: copyFileSyncMock,
  symlinkSync: symlinkSyncMock,
  readlinkSync: readlinkSyncMock,
}));

vi.mock("node:child_process", () => ({
  execFileSync: execFileSyncMock,
}));

import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";

describe("DesktopPreReadyPlatform", () => {
  beforeEach(() => {
    isPackagedMock.mockReturnValue(true);
    appendSwitchMock.mockReset();
    getSwitchValueMock.mockReset();
    hasSwitchMock.mockReset();
    registerSchemesMock.mockReset();
    setDesktopNameMock.mockReset();
    mkdirSyncMock.mockReset();
    writeFileSyncMock.mockReset();
    copyFileSyncMock.mockReset();
    execFileSyncMock.mockReset();
    readFileSyncMock.mockReset().mockReturnValue("{}");
    symlinkSyncMock.mockReset();
    readlinkSyncMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const unsigned = '{"macSigned":false}';
  it.effect.each([
    { platform: "darwin", release: unsigned, expected: true },
    { platform: "darwin", release: '{"macSigned":true}', expected: false },
    { platform: "darwin", release: undefined, expected: false },
    { platform: "darwin", release: "{", expected: false },
    { platform: "darwin", release: "{}", expected: false },
    { platform: "darwin", release: '{"macSigned":"false"}', expected: false },
    { platform: "darwin", release: unsigned, packaged: false, expected: false },
    { platform: "darwin", release: unsigned, alreadySet: true, expected: false },
    { platform: "linux", release: unsigned, expected: false },
    { platform: "win32", release: unsigned, expected: false },
  ] as const)("configures the mock keychain only for unsigned Mac packages (%o)", (input) =>
    Effect.gen(function* () {
      vi.stubGlobal("process", { ...process, resourcesPath: "/app/Resources" });
      const { packaged, alreadySet } = { packaged: true, alreadySet: false, ...input };
      isPackagedMock.mockReturnValue(packaged);
      hasSwitchMock.mockImplementation(
        (name: string) => name === "use-mock-keychain" && alreadySet,
      );
      readFileSyncMock.mockImplementation((path: string) => {
        if (path !== "/app/Resources/ink/release.json") return "{}";
        if (input.release === undefined) throw new Error("ENOENT");
        return input.release;
      });
      yield* DesktopPreReadyPlatform.make;
      assert.deepEqual(
        appendSwitchMock.mock.calls.filter(([name]) => name === "use-mock-keychain"),
        input.expected ? [["use-mock-keychain"]] : [],
      );
    }).pipe(
      Effect.provideService(HostProcess.Platform, input.platform),
      Effect.provide(DesktopConfig.layerTest({})),
    ),
  );

  it.effect.each([
    { previousEntry: undefined, label: "missing" },
    { previousEntry: 'Exec="/Applications/deleted-previous.AppImage" %U', label: "stale" },
  ])("prepares a $label Linux desktop entry before startup yields", ({ previousEntry }) => {
    vi.stubEnv("VITE_DEV_SERVER_URL", "");
    getSwitchValueMock.mockReturnValue("");
    let desktopName = "t3code.desktop";
    let desktopEntry = previousEntry;
    let iconInstalled = false;
    let handler: string | undefined;
    const iconSource = "/tmp/.mount_T3/resources/app.asar/apps/desktop/prod-resources/icon.png";
    const iconPath = "/xdg/icons/build.ink.InkBuild.desktop.png";
    const iconBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    readFileSyncMock.mockImplementation((path: string) => {
      if (path === iconSource) return iconBytes;
      return "{}";
    });
    setDesktopNameMock.mockImplementation((name: string) => {
      desktopName = name;
    });
    writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
      if (path === "/xdg/applications/build.ink.InkBuild.desktop") desktopEntry = String(contents);
      if (path === "/xdg/build.ink.InkBuild/open-url") handler = String(contents);
      if (path === iconPath) iconInstalled = Buffer.compare(Buffer.from(contents), iconBytes) === 0;
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const portalIdentity = Promise.resolve().then(() => ({
          desktopName,
          desktopEntry,
          iconInstalled,
          handler,
        }));
        yield* Layer.build(
          DesktopPreReadyPlatform.layer.pipe(
            Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
            Layer.provide(
              DesktopConfig.layerTest({
                XDG_DATA_HOME: "/xdg",
                APPIMAGE: "/Applications/current.AppImage",
                T3CODE_HOME: " /home/alice/.t3-desktop ",
              }),
            ),
          ),
        );
        const identity = yield* Effect.promise(() => portalIdentity);
        assert.equal(identity.desktopName, "build.ink.InkBuild.desktop");
        assert.include(identity.desktopEntry ?? "", "Exec=/xdg/build.ink.InkBuild/open-url %U");
        assert.include(identity.handler ?? "", "app='/Applications/current.AppImage'");
        assert.include(identity.handler ?? "", "T3CODE_HOME='/home/alice/.t3-desktop'");
        assert.include(identity.desktopEntry ?? "", "Name=Ink Build\n");
        assert.include(identity.desktopEntry ?? "", "MimeType=x-scheme-handler/inkbuild;");
        assert.notInclude(identity.desktopEntry ?? "", "NoDisplay=true");
        assert.deepInclude(appendSwitchMock.mock.calls, ["enable-features", "Vulkan"]);
        assert.include(
          identity.desktopEntry ?? "",
          "Icon=/xdg/icons/build.ink.InkBuild.desktop.png",
        );
        assert.equal(
          copyFileSyncMock.mock.calls.length,
          0,
          "icon must not be copied out of the app bundle",
        );
        assert.isTrue(identity.iconInstalled, "icon must be written from the bundled bytes");
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
  });

  it.effect("leaves Windows WebGPU on Chromium's native Dawn defaults", () =>
    Effect.gen(function* () {
      const options = yield* DesktopPreReadyPlatform.make;
      assert.isNull(options.linux);
      assert.deepEqual(appendSwitchMock.mock.calls, []);
    }).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provide(DesktopConfig.layerTest({})),
    ),
  );

  it.effect.each([false, true])(
    "merges existing features before ready (disable-gpu: %s)",
    (disabled) => {
      hasSwitchMock.mockImplementation(
        (name: string) => name === "enable-features" || (name === "disable-gpu" && disabled),
      );
      getSwitchValueMock.mockReturnValue("Other<Trial");
      return Effect.gen(function* () {
        yield* DesktopPreReadyPlatform.make;
        assert.deepEqual(
          appendSwitchMock.mock.calls.filter(([name]) => name === "enable-features"),
          disabled ? [] : [["enable-features", "Other<Trial,Vulkan"]],
        );
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provide(DesktopConfig.layerTest({})),
      );
    },
  );

  it.effect.each([{ relaunchedByUpdater: "true", restored: true }])(
    "restores the versioned AppImage path an update removed (updater relaunch: $relaunchedByUpdater)",
    ({ relaunchedByUpdater, restored }) => {
      vi.stubEnv("VITE_DEV_SERVER_URL", "");
      getSwitchValueMock.mockReturnValue("");
      const entryPath = "/xdg/applications/build.ink.InkBuild.desktop";
      const files = new Map([[entryPath, "Exec=/Applications/T3-Code-0.1.8-x86_64.AppImage %U\n"]]);
      readFileSyncMock.mockImplementation((path: string) => files.get(path) ?? "{}");
      writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
        files.set(path, String(contents));
      });

      return Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            DesktopPreReadyPlatform.layer.pipe(
              Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
              Layer.provide(
                DesktopConfig.layerTest({
                  XDG_DATA_HOME: "/xdg",
                  APPIMAGE: "/Applications/T3-Code-x86_64.AppImage",
                  APPIMAGE_SILENT_INSTALL: relaunchedByUpdater,
                }),
              ),
            ),
          );
          assert.deepEqual(
            symlinkSyncMock.mock.calls,
            restored
              ? [["T3-Code-x86_64.AppImage", "/Applications/T3-Code-0.1.8-x86_64.AppImage"]]
              : [],
          );
          assert.include(
            files.get("/xdg/build.ink.InkBuild/open-url"),
            "app='/Applications/T3-Code-x86_64.AppImage'",
          );
        }),
      ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
    },
  );

  it.effect("keeps the .deb entry on the link a running instance registered", () => {
    vi.stubEnv("VITE_DEV_SERVER_URL", "");
    getSwitchValueMock.mockReturnValue("");
    const execPath = process.execPath;
    process.execPath = "/opt/Ink Build/ink-build";
    readlinkSyncMock.mockReturnValue(process.execPath);

    return Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          DesktopPreReadyPlatform.layer.pipe(
            Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
            Layer.provide(DesktopConfig.layerTest({ XDG_DATA_HOME: "/xdg" })),
          ),
        );
        const entry = writeFileSyncMock.mock.calls.find(([path]) => path.endsWith(".desktop"))?.[1];
        assert.include(String(entry), "Exec=/xdg/build.ink.InkBuild/ink-build %U");
      }),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          process.execPath = execPath;
          vi.unstubAllEnvs();
        }),
      ),
    );
  });
});
