// oxlint-disable effecttsgo/node-builtin-import -- Starts the relaunch outside Chromium's process launcher.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

// Electron holds the AppImage runtime's keepalive pipe and some files without O_CLOEXEC; a
// relaunched AppImage inherits them, so old runtimes and FUSE mounts never exit. bash (AppRun
// already needs it; dash cannot close multi-digit fds) closes them before exec'ing the AppImage.
// -p skips BASH_ENV and exported functions in the helper only; the AppImage still receives both.
export const CLOSE_INHERITED_FDS_THEN_EXEC =
  'for fd in /proc/self/fd/*; do fd=${fd##*/}; case $fd in *[!0-9]*|[012]) ;; *) eval "exec $fd>&-" ;; esac; done; exec -- "$@"';

// Electron's relauncher drops the mount. Wait for the single-instance lock
// to be released, then start the original image with a fresh set of descriptors.
export const WAIT_FOR_EXIT_THEN_EXEC =
  'while read -r _ _ _ ppid _ </proc/$$/stat && [ "$ppid" = "$1" ]; do sleep 0.05; done; shift; ' +
  CLOSE_INHERITED_FDS_THEN_EXEC;

const FUSE_SUPER_MAGIC = 0x65735546;
export const Linux = Context.Reference<{
  readonly spawn: typeof NodeChildProcess.spawn;
  readonly realpath: (path: string) => string;
  readonly isFuse: (path: string) => boolean;
}>("@t3tools/desktop/app/DesktopAppImageRelaunch/Linux", {
  defaultValue: () => ({
    spawn: NodeChildProcess.spawn,
    realpath: NodeFS.realpathSync,
    isFuse: (path) => NodeFS.statfsSync(path).type === FUSE_SUPER_MAGIC,
  }),
});

/** Returns the executable for Electron to relaunch, or null when the helper took over. */
export const relaunchAppImage = Effect.fn("DesktopAppImageRelaunch.relaunchAppImage")(function* (
  image: string,
  options: { readonly execPath: string; readonly args: ReadonlyArray<string> },
) {
  const { spawn, isFuse, realpath } = yield* Linux;
  const env = yield* HostProcess.Environment;
  // A deb can inherit APPIMAGE. Extracted sessions have no FUSE mount.
  const { execPath } = options;
  const appDir = env.APPDIR;
  if (!NodePath.isAbsolute(image) || !appDir || !NodePath.isAbsolute(appDir)) return execPath;
  return yield* Effect.sync(() => {
    try {
      if (!isFuse(execPath)) return execPath;
      // Electron resolves /proc/self/exe. APPDIR retains TMPDIR's symlinks and extra slashes.
      const directory = NodePath.dirname(execPath);
      if (appDir !== directory && realpath(appDir) !== directory) return execPath;
    } catch {
      return execPath;
    }
    try {
      const child = spawn(
        "bash",
        [
          "-p",
          "-c",
          WAIT_FOR_EXIT_THEN_EXEC,
          "ink-relaunch",
          String(process.pid),
          image,
          ...options.args,
        ],
        { detached: true, stdio: "ignore" },
      );
      // A missing bash is reported asynchronously; pid tells us now.
      child.once("error", () => {});
      child.unref();
      return child.pid === undefined ? image : null;
    } catch {
      // The old mount can disappear as soon as we exit.
      return image;
    }
  });
});
