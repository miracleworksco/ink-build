import * as NodeURL from "node:url";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import type * as Electron from "electron";

import { codexAuthDeliveryUrl, readCodexAuthHandoff } from "@t3tools/shared/codexAuthHandoff";
import { receiveCodexAuthCallback, CodexAuthCallbackError } from "./CodexAuthCallback.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import { providerAuthReturnUrl } from "@t3tools/shared/providerAuthReturnUrl";
import { parseInkOpenLink } from "@t3tools/shared/inkProjectLinks";
import { promptLinkAppPath } from "@t3tools/shared/promptLinks";
import { readPairingAppLink } from "@t3tools/shared/remote";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { AUTHKIT_CALLBACK_PATH, normalizeAuthkitDomain } from "@t3tools/shared/connectAuth";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppImageRelaunch from "./DesktopAppImageRelaunch.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopUserData from "./DesktopUserData.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";

declare const __INK_BUILD_WORKOS_AUTHKIT_DOMAIN__: string | undefined;

export class DesktopLaunchLinks extends Context.Service<
  DesktopLaunchLinks,
  {
    readonly configure: Effect.Effect<
      void,
      never,
      | ElectronApp.ElectronApp
      | ElectronWindow.ElectronWindow
      | DesktopState.DesktopState
      | DesktopWebLinks.DesktopWebLinks
      | Scope.Scope
    >;
  }
>()("@t3tools/desktop/app/DesktopLaunchLinks") {}

/** The AuthKit host, whose token and revocation responses need the renderer's real `Origin`. */
export const desktopAuthkitHostname = (() => {
  const domain =
    typeof __INK_BUILD_WORKOS_AUTHKIT_DOMAIN__ === "undefined"
      ? null
      : normalizeAuthkitDomain(__INK_BUILD_WORKOS_AUTHKIT_DOMAIN__);
  return domain === null ? undefined : new URL(domain).hostname;
})();

const AUTHKIT_CALLBACK_ALLOWED_PARAMS = new Set([
  "code",
  "state",
  "iss",
  "error",
  "error_description",
]);
const MAX_ACCOUNT_CALLBACK_URL_LENGTH = 16_384;

/**
 * The renderer uses hash history, so AuthKit's `<origin>/auth/callback?…` would mount "/". Move
 * the route into the fragment and keep only allowlisted OAuth callback params where the callback
 * page reads code and state.
 */
function desktopAccountCallbackUrl(
  value: string | undefined,
  isDevelopment: boolean,
): string | null {
  if (!value || value.length > MAX_ACCOUNT_CALLBACK_URL_LENGTH) return null;
  const url = URL.parse(value);
  const scheme = `${ElectronProtocol.getDesktopScheme(isDevelopment)}:`;
  if (
    url === null ||
    url.protocol !== scheme ||
    url.host !== "app" ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.pathname !== AUTHKIT_CALLBACK_PATH
  ) {
    return null;
  }
  const filtered = new URLSearchParams();
  for (const [key, paramValue] of url.searchParams.entries()) {
    if (AUTHKIT_CALLBACK_ALLOWED_PARAMS.has(key) && !filtered.has(key)) {
      filtered.set(key, paramValue);
    }
  }
  const hasState = (filtered.get("state") ?? "").length > 0;
  const hasOutcome =
    (filtered.get("code") ?? "").length > 0 || (filtered.get("error") ?? "").length > 0;
  if (!hasState || !hasOutcome) return null;
  const origin = ElectronProtocol.getDesktopOrigin(isDevelopment);
  return `${origin}/?${filtered.toString()}#${AUTHKIT_CALLBACK_PATH}`;
}

// Matches devSupervisedLaunchFlag in apps/desktop/scripts/dev-electron.mjs.
const DEV_SUPERVISED_LAUNCH_FLAG = "--t3code-dev-supervised";

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const shell = yield* ElectronShell.ElectronShell;

  // Must not yield: Electron reads userData once it is ready.
  const userDataPath = yield* DesktopUserData.resolveUserDataPath(environment);
  yield* electronApp.setPath("userData", userDataPath);

  // Interrupt before runtime construction because quit is asynchronous.
  if (!(yield* electronApp.requestSingleInstanceLock({}))) {
    yield* electronApp.quit;
    return yield* Effect.interrupt;
  }
  // Chromium opens these caches at the first event-loop turn, before ready.
  yield* DesktopUserData.clearStaleGpuCaches({
    userDataPath,
    electronVersion: process.versions.electron,
  });

  const pendingSecondInstances: Array<readonly string[]> = [];
  let handleSecondInstance = (argv: readonly string[]) => {
    pendingSecondInstances.push(argv);
  };
  yield* electronApp.on("second-instance", (_event: unknown, argv: readonly string[]) => {
    handleSecondInstance(argv);
  });
  // macOS hands a launch link to open-url, which can fire before configure runs.
  const pendingOpenUrls: Array<string> = [];
  let handleOpenUrl = (url: string) => {
    pendingOpenUrls.push(url);
    return true;
  };
  yield* electronApp.on("open-url", (event: { preventDefault: () => void }, url: string) => {
    if (handleOpenUrl(url)) event.preventDefault();
  });

  // macOS can also deliver files before configure, while managed policy is loading.
  const pendingOpenFiles: Array<string> = [];
  let handleOpenFile = (file: string): void => {
    pendingOpenFiles.push(file);
  };
  yield* electronApp.on("open-file", (event: { preventDefault: () => void }, file: string) => {
    if (!DesktopWebLinks.isWebPageFile(file)) return;
    event.preventDefault();
    handleOpenFile(file);
  });

  return DesktopLaunchLinks.of({
    configure: Effect.gen(function* () {
      const electronApp = yield* ElectronApp.ElectronApp;
      const electronWindow = yield* ElectronWindow.ElectronWindow;
      const { quitClosedWindows } = yield* DesktopState.DesktopState;
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      const context = yield* Effect.context<ElectronWindow.ElectronWindow>();
      const runPromise = Effect.runPromiseWith(context);

      // Repair the NSIS registration without taking over T3 Code's handler for the renderer scheme.
      if (environment.platform === "win32" && environment.isPackaged) {
        yield* electronApp.setAsDefaultProtocolClient(
          ElectronProtocol.getDesktopAliasScheme(false),
        );
      }

      const startProviderAuthHandoff = (value: string | undefined) => {
        if (!value) return false;
        const request = readCodexAuthHandoff(value, environment.isDevelopment);
        if (!request) return false;
        void runPromise(
          Effect.gen(function* () {
            yield* electronApp.whenReady;
            yield* Effect.tryPromise({
              try: (signal) =>
                receiveCodexAuthCallback(
                  request.authorizationUrl,
                  (url) => runPromise(shell.openExternal(url)),
                  (callbackUrl) => codexAuthDeliveryUrl(request, callbackUrl),
                  signal,
                ),
              catch: () =>
                new CodexAuthCallbackError({
                  detail:
                    "Could not receive hosted web ChatGPT sign-in. Retry or use the redirect URL in the web app.",
                }),
            });
          }).pipe(
            Effect.catch(() => Effect.logWarning("Could not complete ChatGPT desktop handoff.")),
          ),
        );
        return true;
      };
      // A browser can return before the main window exists. Deliver the newest sign-in
      // to the hash router once the window has loaded.
      const pendingAccountCallbacks: Array<string> = [];
      const flushAccountCallbacks = Effect.gen(function* () {
        const mainWindow = yield* electronWindow.main;
        const callback = pendingAccountCallbacks.at(-1);
        if (Option.isNone(mainWindow) || callback === undefined) return;
        pendingAccountCallbacks.length = 0;
        yield* Effect.promise(() => mainWindow.value.loadURL(callback));
        yield* electronWindow.reveal(mainWindow.value);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not finish Ink account sign-in", cause),
        ),
      );
      yield* electronApp.on(
        "browser-window-created",
        (_event: unknown, window: Electron.BrowserWindow) => {
          window.webContents.once("did-finish-load", () => {
            if (pendingAccountCallbacks.length > 0) void runPromise(flushAccountCallbacks);
          });
        },
      );
      const resumeAccountSignIn = (value: string | undefined) => {
        let callback = desktopAccountCallbackUrl(value, environment.isDevelopment);
        if (callback === null) {
          const destination = providerAuthReturnUrl(value);
          const origin = ElectronProtocol.getDesktopOrigin(environment.isDevelopment);
          if (!destination?.startsWith(`${origin}/`)) return false;
          callback = `${origin}/#${destination.slice(origin.length)}`;
        }
        pendingAccountCallbacks.push(callback);
        void runPromise(flushAccountCallbacks);
        return true;
      };
      const openAppLink = (value: string | undefined) => {
        if (
          !value ||
          (promptLinkAppPath(value) === null &&
            readPairingAppLink(value) === null &&
            parseInkOpenLink(value) === null)
        )
          return false;
        void runPromise(webLinks.receive(value));
        return true;
      };
      const canonical = (value: string) =>
        ElectronProtocol.canonicalDesktopLink(value, environment.isDevelopment);
      const args = (yield* HostProcess.Arguments).map(canonical);
      args.some(
        (value) =>
          startProviderAuthHandoff(value) || resumeAccountSignIn(value) || openAppLink(value),
      );
      const openWebLink = (url: string) => {
        if (!DesktopWebLinks.isWebLink(url)) return false;
        void runPromise(webLinks.receive(url));
        return true;
      };
      handleOpenUrl = (rawUrl) => {
        const url = canonical(rawUrl);
        return (
          startProviderAuthHandoff(url) ||
          resumeAccountSignIn(url) ||
          openWebLink(url) ||
          openAppLink(url)
        );
      };
      for (const url of pendingOpenUrls.splice(0)) handleOpenUrl(url);
      handleOpenFile = (file) => {
        void runPromise(webLinks.receive(NodeURL.pathToFileURL(file).href));
      };
      for (const file of pendingOpenFiles.splice(0)) handleOpenFile(file);
      let relaunchAfterQuit = false;
      handleSecondInstance = (argv) => {
        // dev-electron.mjs tags its launches. One that lost the single-instance lock to a
        // window still running must not pull that window forward.
        if (argv?.includes(DEV_SUPERVISED_LAUNCH_FLAG)) return;
        // Quit still holds the lock. Restart once after exit, trusting only our own executable
        // and entry point. The other process can supply links, never switches or paths.
        if (Ref.getUnsafe(quitClosedWindows)) {
          if (relaunchAfterQuit) return;
          relaunchAfterQuit = true;
          const prefix = `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}://`;
          const relaunchArgs = (argv?.slice(1) ?? []).filter(
            (arg) => canonical(arg).toLowerCase().startsWith(prefix) && URL.canParse(arg),
          );
          if (!environment.isPackaged) {
            relaunchArgs.unshift(environment.path.join(environment.dirname, "main.cjs"));
          }
          void runPromise(
            Effect.gen(function* () {
              const options = { execPath: yield* HostProcess.ExecutablePath, args: relaunchArgs };
              const execPath =
                environment.platform === "linux" && Option.isSome(environment.appImagePath)
                  ? yield* DesktopAppImageRelaunch.relaunchAppImage(
                      environment.appImagePath.value,
                      options,
                    )
                  : options.execPath;
              if (execPath !== null) yield* electronApp.relaunch({ ...options, execPath });
            }),
          );
          return;
        }
        if (
          argv
            ?.map(canonical)
            .some(
              (value) =>
                startProviderAuthHandoff(value) || resumeAccountSignIn(value) || openAppLink(value),
            )
        )
          return;
        void runPromise(
          Effect.gen(function* () {
            const mainWindow = yield* electronWindow.currentMainOrFirst;
            if (Option.isSome(mainWindow)) yield* electronWindow.reveal(mainWindow.value);
          }),
        );
      };
      for (const argv of pendingSecondInstances.splice(0)) handleSecondInstance(argv);
    }).pipe(Effect.withSpan("desktop.launch_links.configure")),
  });
});

export const layer = Layer.effect(DesktopLaunchLinks, make);
