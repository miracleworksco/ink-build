// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Hosted handoff test uses a real localhost listener without an OpenAI account.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodePathLayer from "@effect/platform-node/NodePath";
import { codexAuthHandoffUrl, readCodexAuthDelivery } from "@t3tools/shared/codexAuthHandoff";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { promptLinkDeepLink } from "@t3tools/shared/promptLinks";
import { buildPairingAppLink } from "@t3tools/shared/remote";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { afterAll, beforeEach, vi } from "vite-plus/test";

const launchStateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-launch-"));
afterAll(() => {
  NodeFS.rmSync(launchStateDir, { recursive: true, force: true });
});

const { requestSingleInstanceLockMock } = vi.hoisted(() => ({
  requestSingleInstanceLockMock: vi.fn(() => true),
}));
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopLaunchLinks from "./DesktopLaunchLinks.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopPreReadyFileSystem from "./DesktopPreReadyFileSystem.ts";

const ignoreWebLinks = DesktopWebLinks.DesktopWebLinks.of({
  receive: () => Effect.void,
  setRendererReady: () => Effect.void,
});

const layerDesktopLaunchLinks = (
  isDevelopment = true,
  events: string[] = [],
  platform: NodeJS.Platform = "darwin",
  fileSystemLayer: Layer.Layer<FileSystem.FileSystem> = FileSystem.layerNoop({
    exists: () => Effect.succeed(false),
  }),
  shell: ElectronShell.ElectronShell["Service"] = {
    openExternal: () => Effect.succeed(true),
    openSystemSettings: () => Effect.succeed(false),
    copyText: () => Effect.void,
    showItemInFolder: () => Effect.void,
  },
  listeners = new Map<string, (...args: unknown[]) => void>(),
  stateDir = launchStateDir,
) => {
  const environment = DesktopEnvironment.DesktopEnvironment.of({
    stateDir,
    isDevelopment,
    isPackaged: true,
    appImagePath: Option.none(),
    appDataDirectory: "/tmp/app-data",
    platform,
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

  const electronApp = {
    setPath: (name: string, value: string) =>
      Effect.sync(() => {
        events.push(`setPath:${name}:${value}`);
      }),
    requestSingleInstanceLock: () =>
      Effect.sync(() => {
        events.push("requestSingleInstanceLock");
        return requestSingleInstanceLockMock();
      }),
    quit: Effect.sync(() => {
      events.push("quit");
    }),
    on: (name: string, listener: (...args: unknown[]) => void) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          events.push(`on:${name}`);
          listeners.set(name, listener);
        }),
        () =>
          Effect.sync(() => {
            listeners.delete(name);
          }),
      ).pipe(Effect.asVoid),
  } as unknown as ElectronApp.ElectronApp["Service"];

  return DesktopLaunchLinks.layer.pipe(
    Layer.provideMerge(DesktopState.layer),
    Layer.provide(
      Layer.mergeAll(
        NodePathLayer.layerPosix,
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, environment),
        Layer.succeed(ElectronApp.ElectronApp, electronApp),
        Layer.succeed(ElectronShell.ElectronShell, shell),
        fileSystemLayer,
      ),
    ),
  );
};

describe("DesktopLaunchLinks", () => {
  beforeEach(() => {
    requestSingleInstanceLockMock.mockReset().mockReturnValue(true);
  });

  it.each([
    {
      name: "packaged macOS",
      isDevelopment: false,
      platform: "darwin" as const,
      userData: "/tmp/app-data/ink-build",
    },
    {
      name: "packaged Windows",
      isDevelopment: false,
      platform: "win32" as const,
      userData: "/tmp/app-data/ink-build",
    },
    {
      name: "development",
      isDevelopment: true,
      platform: "win32" as const,
      userData: "/tmp/app-data/ink-build-dev",
    },
  ])(
    "claims userData and the instance lock before startup can yield to the event loop ($name)",
    ({ isDevelopment, platform, userData }) => {
      const events: string[] = [];
      // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- The assertion IS that the layer builds synchronously; it.effect would mask a regression to async.
      Effect.runSync(
        Effect.scoped(
          Layer.build(
            layerDesktopLaunchLinks(
              isDevelopment,
              events,
              platform,
              DesktopPreReadyFileSystem.layer,
            ),
          ),
        ),
      );

      assert.deepEqual(events, [
        `setPath:userData:${userData}`,
        "requestSingleInstanceLock",
        "on:second-instance",
        "on:open-url",
        "on:open-file",
      ]);
    },
  );

  it.effect.each(["before configure", "after configure"] as const)(
    "reveals the running window when a second instance launches %s",
    (entry) => {
      const quit = vi.fn();
      const listeners = new Map<string, (...args: unknown[]) => void>();
      const revealed = Promise.withResolvers<unknown>();
      const window = { id: 1 };
      const electronApp = {
        quit: Effect.sync(quit),
        on: (eventName: string, listener: (...args: unknown[]) => void) =>
          Effect.sync(() => {
            listeners.set(eventName, listener);
          }),
      } as unknown as ElectronApp.ElectronApp["Service"];
      const electronWindow = {
        currentMainOrFirst: Effect.succeedSome(window),
        reveal: (value: unknown) => Effect.sync(() => revealed.resolve(value)),
      } as unknown as ElectronWindow.ElectronWindow["Service"];

      return Effect.gen(function* () {
        const launchLinks = yield* DesktopLaunchLinks.DesktopLaunchLinks;
        if (entry === "before configure") listeners.get("second-instance")?.({}, ["t3"]);
        yield* launchLinks.configure;

        assert.equal(quit.mock.calls.length, 0);
        if (entry === "after configure") listeners.get("second-instance")!({}, ["t3"]);
        assert.strictEqual(yield* Effect.promise(() => revealed.promise), window);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          layerDesktopLaunchLinks(true, [], "darwin", undefined, undefined, listeners),
        ),
        Effect.provideService(ElectronApp.ElectronApp, electronApp),
        Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
        Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
      );
    },
  );

  it.effect("relaunches once with only this build’s links after quit closes the windows", () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const relaunch = vi.fn(() => Effect.void);
    const receive = vi.fn(() => Effect.void);
    const links = ["inkbuild://app/open?project=charlie/gantry", "t3code://new?prompt=hello"];
    return Effect.gen(function* () {
      yield* (yield* DesktopLaunchLinks.DesktopLaunchLinks).configure;
      receive.mockClear();
      yield* Ref.set((yield* DesktopState.DesktopState).quitClosedWindows, true);
      const launch = listeners.get("second-instance")!;
      launch({}, ["ink", "--t3code-dev-supervised"]);
      launch(
        {},
        ["/other", "--inspect", "/script", "https://example.com", "inkbuild-dev://app", ...links],
        "/",
        { execPath: "/other" },
      );
      launch({}, ["ink"]);
      assert.deepEqual(relaunch.mock.calls, [[{ execPath: "/installed/ink", args: links }]]);
      assert.isEmpty(receive.mock.calls);
    }).pipe(
      Effect.scoped,
      Effect.provide(layerDesktopLaunchLinks(false, [], "linux", undefined, undefined, listeners)),
      Effect.provideService(HostProcess.ExecutablePath, "/installed/ink"),
      Effect.provideService(HostProcess.Arguments, ["ink", "inkbuild://new?prompt=old"]),
      Effect.provideService(ElectronApp.ElectronApp, {
        on: () => Effect.void,
        relaunch,
      } as unknown as ElectronApp.ElectronApp["Service"]),
      Effect.provideService(ElectronWindow.ElectronWindow, {
        currentMainOrFirst: Effect.succeedNone,
      } as unknown as ElectronWindow.ElectronWindow["Service"]),
      Effect.provideService(DesktopWebLinks.DesktopWebLinks, { ...ignoreWebLinks, receive }),
    );
  });

  it.effect("delivers each queued startup link once, before later links", () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const received: string[] = [];
    const first = "t3code://new?prompt=first";
    const second = "t3code://threads/env-1/thread-1";
    const later = "t3code://new?prompt=later";
    const launchPair = "t3code://pair?pairingUrl=https%3A%2F%2Fvps.example.com%2F%23token%3Dabc";
    const project = "app/open?project=charlie/gantry&release=2";
    const delivered = Promise.withResolvers<void>();
    const electronApp = {
      on: (name: string, listener: (...args: unknown[]) => void) =>
        Effect.sync(() => {
          listeners.set(name, listener);
        }),
    } as unknown as ElectronApp.ElectronApp["Service"];

    return Effect.gen(function* () {
      const launchLinks = yield* DesktopLaunchLinks.DesktopLaunchLinks;
      listeners.get("second-instance")?.({}, ["t3", first]);
      listeners.get("second-instance")?.({}, ["t3", second]);
      const openUrl = (url: string) =>
        listeners.get("open-url")?.({ preventDefault: () => undefined }, url);
      openUrl(launchPair);
      openUrl(`inkbuild-dev://${project}`);
      openUrl(`inkbuild-dev://${project}&server=https://evil.test`);
      openUrl("inkbuild-dev://app/open?project=charlie/../gantry&release=2");
      listeners.get("open-file")?.({ preventDefault: () => undefined }, "/tmp/page.html");
      assert.deepEqual(received, []);

      yield* launchLinks.configure;
      listeners.get("second-instance")!({}, ["t3", later]);
      yield* Effect.promise(() => delivered.promise);

      assert.deepEqual(received, [
        launchPair,
        `t3code-dev://${project}`,
        NodeURL.pathToFileURL("/tmp/page.html").href,
        first,
        second,
        later,
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(layerDesktopLaunchLinks(true, [], "darwin", undefined, undefined, listeners)),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(
        ElectronWindow.ElectronWindow,
        {} as ElectronWindow.ElectronWindow["Service"],
      ),
      Effect.provideService(
        DesktopWebLinks.DesktopWebLinks,
        DesktopWebLinks.DesktopWebLinks.of({
          receive: (url) =>
            Effect.sync(() => {
              received.push(url);
              if (url === later) delivered.resolve();
            }),
          setRendererReady: () => Effect.void,
        }),
      ),
    );
  });

  it.effect.each(["darwin"] as const)(
    "quits a second launch before initializing the application runtime on %s",
    (platform) =>
      Effect.gen(function* () {
        requestSingleInstanceLockMock.mockReturnValueOnce(false);
        const events: string[] = [];
        const runtime = layerDesktopLaunchLinks(false, events, platform).pipe(
          Layer.flatMap(() =>
            Layer.effectDiscard(
              Effect.sync(() => {
                events.push("initializeApplicationRuntime");
              }),
            ),
          ),
        );
        const exit = yield* Effect.exit(Effect.scoped(Layer.build(runtime)));

        assert.isTrue(Exit.hasInterrupts(exit));
        assert.deepEqual(events, [
          "setPath:userData:/tmp/app-data/ink-build",
          "requestSingleInstanceLock",
          "quit",
        ]);
      }),
  );
});

it.effect("provider auth deep links navigate and reveal the running desktop", () => {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const revealed = Promise.withResolvers<void>();
  const loadURL = vi.fn(async (_url: string) => undefined);
  const window = { loadURL };
  const electronApp = {
    on: (name: string, listener: (...args: unknown[]) => void) =>
      Effect.sync(() => {
        listeners.set(name, listener);
      }),
  } as unknown as ElectronApp.ElectronApp["Service"];
  const electronWindow = {
    main: Effect.succeedSome(window),
    reveal: () => Effect.sync(() => revealed.resolve()),
  } as unknown as ElectronWindow.ElectronWindow["Service"];
  return Effect.gen(function* () {
    const launchLinks = yield* DesktopLaunchLinks.DesktopLaunchLinks;
    yield* launchLinks.configure;
    const event = { preventDefault: vi.fn() };
    listeners.get("open-url")!(event, "t3code://app/welcome");
    assert.equal(loadURL.mock.calls.length, 0);
    assert.equal(event.preventDefault.mock.calls.length, 0);
    listeners.get("second-instance")!({}, [
      "t3",
      "inkbuild-dev://app/settings/providers?instanceId=work&code=never-forward",
    ]);
    yield* Effect.promise(() => revealed.promise);
    assert.deepEqual(loadURL.mock.calls, [
      ["t3code-dev://app/#/settings/providers?instanceId=work"],
    ]);
    listeners.get("open-url")!(event, "t3code-dev://app/welcome#agents:machine-id");
    assert.equal(event.preventDefault.mock.calls.length, 1);
  }).pipe(
    Effect.scoped,
    Effect.provide(layerDesktopLaunchLinks(true, [], "darwin", undefined, undefined, listeners)),
    Effect.provideService(ElectronApp.ElectronApp, electronApp),
    Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
    Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
  );
});

it.effect.each([
  { entry: "open-url", platform: "darwin" },
  { entry: "second-instance", platform: "darwin" },
  { entry: "second-instance", platform: "linux" },
  { entry: "second-instance", platform: "win32" },
] as const)(
  "routes a branded inkbuild: sign-in callback from $entry on $platform",
  ({ entry, platform }) => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const revealed = Promise.withResolvers<void>();
    const loadURL = vi.fn(async (_url: string) => undefined);
    const electronApp = {
      setAsDefaultProtocolClient: () => Effect.succeed(true),
      on: (name: string, listener: (...args: unknown[]) => void) =>
        Effect.sync(() => {
          listeners.set(name, listener);
        }),
    } as unknown as ElectronApp.ElectronApp["Service"];
    const electronWindow = {
      main: Effect.succeedSome({ loadURL }),
      reveal: () => Effect.sync(() => revealed.resolve()),
    } as unknown as ElectronWindow.ElectronWindow["Service"];
    const callback = "inkbuild://app/auth/callback?code=code-1&state=state-1";
    return Effect.gen(function* () {
      const launchLinks = yield* DesktopLaunchLinks.DesktopLaunchLinks;
      yield* launchLinks.configure;
      const event = { preventDefault: vi.fn() };
      if (entry === "open-url") listeners.get("open-url")!(event, callback);
      else
        listeners.get("second-instance")!(
          {},
          platform === "win32"
            ? [
                "C:\\Program Files\\Ink Build\\Ink Build.exe",
                "--",
                callback,
                "--original-process-start-time=123",
              ]
            : ["ink-build", callback],
        );
      yield* Effect.promise(() => revealed.promise);
      assert.deepEqual(loadURL.mock.calls, [
        ["t3code://app/?code=code-1&state=state-1#/auth/callback"],
      ]);
      if (entry === "open-url") assert.equal(event.preventDefault.mock.calls.length, 1);
    }).pipe(
      Effect.scoped,
      Effect.provide(layerDesktopLaunchLinks(false, [], platform, undefined, undefined, listeners)),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
      Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
    );
  },
);

it.effect("strips smuggled query params and rejects malformed inkbuild: sign-in callbacks", () => {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const revealed = Promise.withResolvers<void>();
  const loadURL = vi.fn(async (_url: string) => undefined);
  const electronApp = {
    on: (name: string, listener: (...args: unknown[]) => void) =>
      Effect.sync(() => {
        listeners.set(name, listener);
      }),
  } as unknown as ElectronApp.ElectronApp["Service"];
  const electronWindow = {
    main: Effect.succeedSome({ loadURL }),
    reveal: () => Effect.sync(() => revealed.resolve()),
  } as unknown as ElectronWindow.ElectronWindow["Service"];
  return Effect.gen(function* () {
    const launchLinks = yield* DesktopLaunchLinks.DesktopLaunchLinks;
    yield* launchLinks.configure;
    const fire = (url: string) => {
      const event = { preventDefault: vi.fn() };
      listeners.get("open-url")!(event, url);
      return event.preventDefault.mock.calls.length;
    };
    // Missing state, missing code/error, embedded credentials, wrong host, or oversized URL are rejected.
    assert.strictEqual(fire("inkbuild://app/auth/callback?foo=bar"), 0);
    assert.strictEqual(fire("inkbuild://app/auth/callback?code=only-code"), 0);
    assert.strictEqual(fire("inkbuild://app/auth/callback?state=only-state"), 0);
    assert.strictEqual(fire("inkbuild://user@app/auth/callback?code=1&state=2"), 0);
    assert.strictEqual(fire(`inkbuild://app/auth/callback?code=1&state=${"a".repeat(20_000)}`), 0);
    assert.strictEqual(loadURL.mock.calls.length, 0);

    // Smuggled params and fragments are stripped while legitimate OAuth fields survive.
    assert.strictEqual(
      fire(
        "inkbuild://app/auth/callback?code=code-1&state=state-1&prompt=evil&returnTo=https://evil.example#frag",
      ),
      1,
    );
    yield* Effect.promise(() => revealed.promise);
    assert.deepEqual(loadURL.mock.calls, [
      ["t3code://app/?code=code-1&state=state-1#/auth/callback"],
    ]);
  }).pipe(
    Effect.scoped,
    Effect.provide(layerDesktopLaunchLinks(false, [], "darwin", undefined, undefined, listeners)),
    Effect.provideService(ElectronApp.ElectronApp, electronApp),
    Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
    Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
  );
});

it.effect.each(["win32", "darwin", "linux"] as const)(
  "accepts both link schemes but registers only inkbuild: on packaged Windows (%s)",
  (platform) => {
    const claimed: Array<string> = [];
    const received: string[] = [];
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const electronApp = {
      on: () => Effect.void,
      setAsDefaultProtocolClient: (scheme: string) =>
        Effect.sync(() => {
          claimed.push(scheme);
          return true;
        }),
    } as unknown as ElectronApp.ElectronApp["Service"];
    return Effect.gen(function* () {
      yield* (yield* DesktopLaunchLinks.DesktopLaunchLinks).configure;
      assert.deepEqual(claimed, platform === "win32" ? ["inkbuild"] : []);

      const open = (link: string) => listeners.get("second-instance")!({}, ["ink-build", link]);
      const pairingUrl = "https://vps.example.com/pair#token=ABC123";
      for (const scheme of ["inkbuild", "t3code"] as const) {
        open(buildPairingAppLink(pairingUrl, scheme));
        open(promptLinkDeepLink("/new?prompt=hinge%20pin", scheme));
        open(promptLinkDeepLink("/env-1/thread-1", scheme));
      }
      yield* Effect.yieldNow;
      const expected = [
        buildPairingAppLink(pairingUrl),
        "t3code://new?prompt=hinge%20pin",
        "t3code://threads/env-1/thread-1",
      ];
      assert.deepEqual(received, [...expected, ...expected]);
    }).pipe(
      Effect.scoped,
      Effect.provide(layerDesktopLaunchLinks(false, [], platform, undefined, undefined, listeners)),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(
        ElectronWindow.ElectronWindow,
        {} as ElectronWindow.ElectronWindow["Service"],
      ),
      Effect.provideService(DesktopWebLinks.DesktopWebLinks, {
        ...ignoreWebLinks,
        receive: (url) => Effect.sync(() => void received.push(url)),
      }),
    );
  },
);

it.effect.each(["open-url", "second-instance"] as const)(
  "routes an Ink account sign-in callback from %s to the hash-history callback page",
  (entry) => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const revealed = Promise.withResolvers<void>();
    const loadURL = vi.fn(async (_url: string) => undefined);
    const electronApp = {
      on: (name: string, listener: (...args: unknown[]) => void) =>
        Effect.sync(() => {
          listeners.set(name, listener);
        }),
    } as unknown as ElectronApp.ElectronApp["Service"];
    const electronWindow = {
      main: Effect.succeedSome({ loadURL }),
      reveal: () => Effect.sync(() => revealed.resolve()),
    } as unknown as ElectronWindow.ElectronWindow["Service"];
    const callback =
      "t3code-dev://app/auth/callback?code=code-1&state=state-1&iss=https%3A%2F%2Fauth.ink.build";
    return Effect.gen(function* () {
      const launchLinks = yield* DesktopLaunchLinks.DesktopLaunchLinks;
      yield* launchLinks.configure;
      const event = { preventDefault: vi.fn() };
      // Another build's scheme is not this app's sign-in.
      listeners.get("open-url")!(event, "t3code://app/auth/callback?code=x&state=y");
      assert.equal(event.preventDefault.mock.calls.length, 0);
      if (entry === "open-url") listeners.get("open-url")!(event, callback);
      else listeners.get("second-instance")!({}, ["t3", callback]);
      yield* Effect.promise(() => revealed.promise);
      assert.deepEqual(loadURL.mock.calls, [
        [
          "t3code-dev://app/?code=code-1&state=state-1&iss=https%3A%2F%2Fauth.ink.build#/auth/callback",
        ],
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(layerDesktopLaunchLinks(true, [], "darwin", undefined, undefined, listeners)),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
      Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
    );
  },
);

it.effect.each([
  { entry: "startup", platform: "darwin", scheme: "t3code" },
  { entry: "open-url", platform: "darwin", scheme: "t3code" },
  { entry: "startup", platform: "win32", scheme: "inkbuild" },
  { entry: "startup", platform: "win32", scheme: "t3code" },
] as const)(
  "holds $scheme: sign-in from $entry on $platform until the main window has loaded",
  ({ entry, platform, scheme }) => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const revealed = Promise.withResolvers<void>();
    const loadURL = vi.fn(async (_url: string) => undefined);
    let mainWindow: { readonly loadURL: typeof loadURL } | null = null;
    const electronApp = {
      setAsDefaultProtocolClient: () => Effect.succeed(true),
      on: (name: string, listener: (...args: unknown[]) => void) =>
        Effect.sync(() => {
          listeners.set(name, listener);
        }),
    } as unknown as ElectronApp.ElectronApp["Service"];
    const electronWindow = {
      main: Effect.sync(() => Option.fromNullishOr(mainWindow)),
      reveal: () => Effect.sync(() => revealed.resolve()),
    } as unknown as ElectronWindow.ElectronWindow["Service"];
    const callback = `${scheme}://app/auth/callback?code=code-1&state=state-1`;
    return Effect.gen(function* () {
      const launchLinks = yield* DesktopLaunchLinks.DesktopLaunchLinks;
      yield* launchLinks.configure;
      if (entry === "open-url") {
        const event = { preventDefault: vi.fn() };
        listeners.get("open-url")!(event, callback);
        assert.equal(event.preventDefault.mock.calls.length, 1);
      }
      yield* Effect.yieldNow;
      assert.equal(loadURL.mock.calls.length, 0);

      const loaded = new Map<string, () => void>();
      mainWindow = { loadURL };
      listeners.get("browser-window-created")!(
        {},
        {
          webContents: {
            once: (name: string, listener: () => void) => void loaded.set(name, listener),
          },
        },
      );
      loaded.get("did-finish-load")!();
      yield* Effect.promise(() => revealed.promise);
      assert.deepEqual(loadURL.mock.calls, [
        ["t3code://app/?code=code-1&state=state-1#/auth/callback"],
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(layerDesktopLaunchLinks(false, [], platform, undefined, undefined, listeners)),
      Effect.provideService(HostProcess.Arguments, entry === "startup" ? ["t3", callback] : ["t3"]),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
      Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
    );
  },
);

it.effect.each([
  { entry: "startup", platform: "darwin", development: true },
  { entry: "open-url", platform: "darwin", development: true },
  { entry: "early-second-instance", platform: "darwin", development: true },
  { entry: "early-second-instance", platform: "win32", development: false },
  { entry: "startup", platform: "linux", development: false },
] as const)(
  "receives hosted web sign-in through the desktop $entry handler on $platform",
  ({ entry, platform, development }) =>
    Effect.gen(function* () {
      const port = yield* Effect.promise(async () => {
        const server = NodeHttp.createServer();
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("address");
        await new Promise<void>((resolve) => server.close(() => resolve()));
        return address.port;
      });
      const authorize = new URL("https://auth.openai.com/api/accounts/authorize");
      authorize.search = new URLSearchParams({
        client_id: "dynamic_agent_client",
        response_type: "code",
        redirect_uri: `http://127.0.0.1:${port}/auth/callback`,
        state: "a".repeat(43),
        code_challenge_method: "S256",
        code_challenge: "b".repeat(43),
      }).toString();
      const request = {
        authorizationUrl: authorize.toString(),
        returnUrl: "https://app.ink.build/welcome#agents:remote-one",
        environmentId: EnvironmentId.make("remote-one"),
        instanceId: ProviderInstanceId.make("work"),
        flowId: "flow-one",
      };
      const link = codexAuthHandoffUrl(request, { development });
      assert.strictEqual(new URL(link).protocol, development ? "inkbuild-dev:" : "inkbuild:");
      const delivered = Promise.withResolvers<string>();
      const shell = ElectronShell.ElectronShell.of({
        openExternal: (value) =>
          Effect.promise(async () => {
            const url = new URL(String(value));
            const callback = new URL(url.searchParams.get("redirect_uri")!);
            callback.search = new URLSearchParams({
              state: url.searchParams.get("state")!,
              code: "test-code",
              client_id: "oaiapp_test",
            }).toString();
            const response = await fetch(callback, { redirect: "manual" });
            delivered.resolve(response.headers.get("location")!);
            return true;
          }),
        openSystemSettings: () => Effect.succeed(false),
        copyText: () => Effect.void,
        showItemInFolder: () => Effect.void,
      });
      const listeners = new Map<string, (...args: unknown[]) => void>();
      const electronApp = {
        whenReady: Effect.void,
        setAsDefaultProtocolClient: () => Effect.succeed(true),
        on: (name: string, listener: (...args: unknown[]) => void) =>
          Effect.sync(() => {
            listeners.set(name, listener);
          }),
      } as unknown as ElectronApp.ElectronApp["Service"];
      yield* Effect.gen(function* () {
        const launchLinks = yield* DesktopLaunchLinks.DesktopLaunchLinks;
        if (entry === "early-second-instance") {
          listeners.get("second-instance")?.({}, ["t3", link]);
        }
        yield* launchLinks.configure;
        if (entry === "open-url") {
          const event = { preventDefault: vi.fn() };
          listeners.get("open-url")!(event, link);
          assert.strictEqual(event.preventDefault.mock.calls.length, 1);
        }
        const delivery = readCodexAuthDelivery(yield* Effect.promise(() => delivered.promise));
        assert.strictEqual(delivery?.environmentId, request.environmentId);
        assert.strictEqual(delivery?.instanceId, request.instanceId);
        assert.strictEqual(delivery?.flowId, request.flowId);
        assert.strictEqual(delivery?.returnUrl, request.returnUrl);
      }).pipe(
        Effect.provide(
          layerDesktopLaunchLinks(development, [], platform, undefined, shell, listeners),
        ),
        Effect.provideService(HostProcess.Arguments, entry === "startup" ? ["t3", link] : ["t3"]),
        Effect.provideService(ElectronApp.ElectronApp, electronApp),
        Effect.provideService(
          ElectronWindow.ElectronWindow,
          {} as ElectronWindow.ElectronWindow["Service"],
        ),
        Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
      );
    }),
);

it.effect("hands web and app links to the renderer and leaves other links alone", () =>
  Effect.gen(function* () {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const electronApp = {
      whenReady: Effect.void,
      on: (name: string, listener: (...args: unknown[]) => void) =>
        Effect.sync(() => {
          listeners.set(name, listener);
        }),
    } as unknown as ElectronApp.ElectronApp["Service"];
    const received: Array<string> = [];
    const pairLink = "t3code://pair?pairingUrl=https%3A%2F%2Fvps.example.com%2F%23token%3Dabc";
    yield* Effect.gen(function* () {
      const launchLinks = yield* DesktopLaunchLinks.DesktopLaunchLinks;
      yield* launchLinks.configure;
      const open = (url: string) => {
        const event = { preventDefault: vi.fn() };
        listeners.get("open-url")!(event, url);
        return event.preventDefault.mock.calls.length;
      };
      assert.strictEqual(open("https://example.com/page"), 1);
      assert.strictEqual(open("http://localhost:3000/"), 1);
      assert.strictEqual(open("t3code://new?prompt=hi"), 1);
      assert.strictEqual(open("t3code://threads/env-1/thread-1"), 1);
      assert.strictEqual(open(pairLink), 1);
      assert.strictEqual(open("t3code://pair"), 0);
      assert.strictEqual(open("mailto:hello@example.com"), 0);
      assert.strictEqual(open("t3code://somewhere-else"), 0);
      yield* Effect.yieldNow;
      assert.deepStrictEqual(received, [
        "https://example.com/page",
        "http://localhost:3000/",
        "t3code://new?prompt=hi",
        "t3code://threads/env-1/thread-1",
        pairLink,
      ]);
    }).pipe(
      Effect.provide(layerDesktopLaunchLinks(true, [], "darwin", undefined, undefined, listeners)),
      Effect.provideService(HostProcess.Arguments, ["t3"]),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(
        ElectronWindow.ElectronWindow,
        {} as ElectronWindow.ElectronWindow["Service"],
      ),
      Effect.provideService(
        DesktopWebLinks.DesktopWebLinks,
        DesktopWebLinks.DesktopWebLinks.of({
          receive: (url) => Effect.sync(() => void received.push(url)),
          setRendererReady: () => Effect.void,
        }),
      ),
    );
  }),
);
