// oxlint-disable effecttsgo/node-builtin-import -- Supervises a lightweight local stdio native SpaceMouse helper process.
// oxlint-disable effecttsgo/global-timers -- Plain cleanup/backoff timers outside Effect fibers.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import type { DesktopSpaceMouseEvent } from "@t3tools/contracts";
import type * as Electron from "electron";

import { isUnifiedManifestJson, resolveBundledInkLayout } from "../backend/DesktopInkBundle.ts";
import { SPACE_MOUSE_EVENT_CHANNEL } from "../ipc/channels.ts";
import { installSpaceMouseHidPermissions } from "./DesktopHidPolicy.ts";

export interface SpaceMouseBridgeLaunch {
  readonly binary: string;
  readonly args: readonly string[];
}

export type SpaceMouseBridgeMessage =
  | { readonly t: "ready"; readonly native: boolean }
  | { readonly t: "state"; readonly connected: boolean; readonly grabbed: boolean }
  | {
      readonly t: "input";
      readonly axes: readonly [number, number, number, number, number, number];
      readonly buttons: readonly number[];
    };

function isExecutableFile(candidate: string): boolean {
  try {
    const stat = NodeFS.statSync(candidate);
    if (!stat.isFile()) return false;
    NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isUnifiedManifest(binDir: string): boolean {
  try {
    return isUnifiedManifestJson(
      NodeFS.readFileSync(NodePath.join(binDir, "manifest.json"), "utf8"),
    );
  } catch {
    return false;
  }
}

/** The unified `ink` CLI runs the bridge as `ink engine`; a standalone `ink-engine` takes the flag directly. */
const viaInk = (binary: string): SpaceMouseBridgeLaunch => ({
  binary,
  args: ["engine", "--spacemouse-bridge"],
});
const viaEngine = (binary: string): SpaceMouseBridgeLaunch => ({
  binary,
  args: ["--spacemouse-bridge"],
});

function isInkCliBasename(filePath: string): boolean {
  const base = NodePath.basename(filePath).toLowerCase();
  return base === "ink" || base === "ink.exe";
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export interface ResolveSpaceMouseBridgeInput {
  readonly platform: NodeJS.Platform;
  readonly isPackaged: boolean;
  readonly isDevelopment: boolean;
  readonly resourcesPath: string;
  readonly rootDir: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Resolves the local native binary (`ink engine --spacemouse-bridge` or `ink-engine --spacemouse-bridge`)
 * for Linux and macOS. Returns null on Windows (which uses WebHID auto-auth) or if no local binary exists.
 */
export function resolveSpaceMouseBridgeLaunch(
  input: ResolveSpaceMouseBridgeInput,
): SpaceMouseBridgeLaunch | null {
  if (input.platform !== "linux" && input.platform !== "darwin") {
    return null;
  }

  const env = input.env ?? process.env;

  const envEngine = env.INK_ENGINE_BIN ? stripQuotes(env.INK_ENGINE_BIN) : "";
  if (envEngine) {
    if (!isExecutableFile(envEngine)) return null;
    return isInkCliBasename(envEngine) ? viaInk(envEngine) : viaEngine(envEngine);
  }

  if (input.isPackaged && !input.isDevelopment) {
    const layout = resolveBundledInkLayout(input.resourcesPath, input.platform);
    const hasInk = isExecutableFile(layout.inkBin);
    const hasEngine = isExecutableFile(layout.inkEngineBin);
    if (hasInk && isUnifiedManifest(layout.binDir)) return viaInk(layout.inkBin);
    if (hasEngine) return viaEngine(layout.inkEngineBin);
    if (hasInk) return viaInk(layout.inkBin);
  }

  const envInk = env.INK_BIN ? stripQuotes(env.INK_BIN) : "";
  if (envInk && isExecutableFile(envInk)) {
    const dir = NodePath.dirname(envInk);
    if (isUnifiedManifest(dir)) return viaInk(envInk);
    const siblingEngine = NodePath.join(dir, "ink-engine");
    if (isExecutableFile(siblingEngine)) return viaEngine(siblingEngine);
    return viaInk(envInk);
  }

  // Dev checkout candidates relative to ink/build (monorepo root is two levels up from ink/build).
  const monoRoot = NodePath.resolve(input.rootDir, "../..");
  const target = NodePath.join(monoRoot, "ink/app/target");
  const devCandidates = [
    viaEngine(NodePath.join(target, "release/ink-engine")),
    viaEngine(NodePath.join(target, "debug/ink-engine")),
    viaInk(NodePath.join(target, "release/ink")),
    viaInk(NodePath.join(target, "debug/ink")),
  ];
  for (const candidate of devCandidates) {
    if (isExecutableFile(candidate.binary)) {
      return candidate;
    }
  }

  const pathEnv = env.PATH ?? "";
  let firstInk: string | null = null;
  for (const rawDir of pathEnv.split(":")) {
    const dir = stripQuotes(rawDir);
    if (!dir) continue;
    const inkPath = NodePath.join(dir, "ink");
    if (isExecutableFile(inkPath)) {
      if (isUnifiedManifest(dir)) return viaInk(inkPath);
      firstInk ??= inkPath;
    }
    const enginePath = NodePath.join(dir, "ink-engine");
    if (isExecutableFile(enginePath)) return viaEngine(enginePath);
  }
  return firstInk ? viaInk(firstInk) : null;
}

export function parseSpaceMouseBridgeLine(line: string): SpaceMouseBridgeMessage | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (record.t === "ready" && typeof record.native === "boolean") {
    return { t: "ready", native: record.native };
  }
  if (
    record.t === "state" &&
    typeof record.connected === "boolean" &&
    typeof record.grabbed === "boolean"
  ) {
    return { t: "state", connected: record.connected, grabbed: record.grabbed };
  }
  if (
    record.t === "input" &&
    Array.isArray(record.axes) &&
    record.axes.length === 6 &&
    record.axes.every((v) => typeof v === "number" && Number.isFinite(v)) &&
    Array.isArray(record.buttons) &&
    record.buttons.every((b) => typeof b === "number" && Number.isInteger(b))
  ) {
    return {
      t: "input",
      axes: record.axes as [number, number, number, number, number, number],
      buttons: record.buttons as number[],
    };
  }
  return null;
}

export interface DesktopSpaceMouseController {
  readonly setFocused: (focused: boolean) => void;
  readonly resyncState: () => void;
  readonly stop: () => void;
}

export interface CreateDesktopSpaceMouseOptions {
  readonly launch: SpaceMouseBridgeLaunch | null;
  readonly sendEvent: (event: DesktopSpaceMouseEvent) => void;
  readonly logInfo?: (message: string, details?: Record<string, unknown>) => void;
  readonly logWarning?: (message: string, details?: Record<string, unknown>) => void;
  readonly spawnProcess?: (
    binary: string,
    args: readonly string[],
  ) => NodeChildProcess.ChildProcess;
}

const ZERO_AXES: readonly [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
const MAX_RESTARTS = 3;
const RESTART_BACKOFF_MS = 1_500;
const STABLE_RUN_MS = 30_000;
const KILL_GRACE_MS = 400;
/** How long a refocused helper gets to reopen a device it owned before blur. */
const REOWN_GRACE_MS = 1_500;

/**
 * Supervises one native `--spacemouse-bridge` helper per window; OS grab/seize is held only while
 * Ink Build is focused. Renderer `connected` means native owns input: it survives blur (when the
 * helper closes the device) until the device is gone while focused or the helper exits, so a
 * backgrounded window never falls back to WebHID/Gamepad.
 */
export function createDesktopSpaceMouseBridge(
  options: CreateDesktopSpaceMouseOptions,
): DesktopSpaceMouseController {
  if (!options.launch) {
    return {
      setFocused: () => {},
      resyncState: () => {},
      stop: () => {},
    };
  }

  const launch = options.launch;
  const spawnProcess =
    options.spawnProcess ??
    ((binary, args) =>
      NodeChildProcess.spawn(binary, [...args], {
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      }));

  let child: NodeChildProcess.ChildProcess | null = null;
  let rl: NodeReadline.Interface | null = null;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let unsupported = false;
  let focused = false;
  let restarts = 0;
  let currentState: { connected: boolean; grabbed: boolean } = {
    connected: false,
    grabbed: false,
  };
  // The live helper has opened a SpaceMouse, so it owns input across blur/refocus cycles.
  let owned = false;
  let helperConnected = false;
  let reownTimer: ReturnType<typeof setTimeout> | null = null;
  let hasHeldInput = false;

  // A held cap must never keep driving the camera once input stops reaching us.
  const releaseHeldInput = () => {
    if (!hasHeldInput) return;
    hasHeldInput = false;
    options.sendEvent({ type: "input", axes: ZERO_AXES, buttons: [] });
  };

  const emitState = (connected: boolean, grabbed: boolean) => {
    if (currentState.connected === connected && currentState.grabbed === grabbed) return;
    currentState = { connected, grabbed };
    options.sendEvent({ type: "state", connected, grabbed });
  };

  const clearReownTimer = () => {
    if (reownTimer === null) return;
    clearTimeout(reownTimer);
    reownTimer = null;
  };

  const releaseOwnership = () => {
    owned = false;
    helperConnected = false;
    clearReownTimer();
  };

  const onHelperState = (connected: boolean, grabbed: boolean) => {
    helperConnected = connected;
    if (connected) {
      owned = true;
      clearReownTimer();
    } else if (focused) {
      // Focused and still nothing open: the device is gone or unreadable natively.
      releaseOwnership();
    }
    emitState(owned, grabbed);
  };

  const writeFocus = (next: boolean) => {
    const stdin = child?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) return;
    try {
      stdin.write(`focus ${next ? "1" : "0"}\n`);
    } catch {
      // Child exited mid-write; exit handler will clean up.
    }
  };

  const startChild = () => {
    if (stopped || unsupported || child !== null) return;
    let spawned: NodeChildProcess.ChildProcess;
    try {
      spawned = spawnProcess(launch.binary, launch.args);
    } catch (error) {
      options.logWarning?.("failed to spawn native SpaceMouse bridge", {
        binary: launch.binary,
        message: error instanceof Error ? error.message : String(error),
      });
      unsupported = true;
      return;
    }

    child = spawned;
    let readyAt: number | null = null;
    // A helper that dies between its exit and our "exit" event turns the next focus write into
    // EPIPE on stdin; unhandled, that is an uncaught exception in the Electron main process.
    spawned.stdin?.on("error", (error) => {
      options.logWarning?.("native SpaceMouse bridge stdin closed", {
        binary: launch.binary,
        message: error.message,
      });
    });

    if (spawned.stdout) {
      rl = NodeReadline.createInterface({ input: spawned.stdout });
      rl.on("line", (line) => {
        if (stopped || child !== spawned) return;
        const msg = parseSpaceMouseBridgeLine(line);
        if (!msg) return;
        if (msg.t === "ready") {
          readyAt ??= performance.now();
          if (!msg.native) {
            unsupported = true;
            teardownChild();
            return;
          }
          options.logInfo?.("native SpaceMouse bridge ready", { binary: launch.binary });
          writeFocus(focused);
          return;
        }
        if (msg.t === "state") {
          onHelperState(msg.connected, msg.grabbed);
          return;
        }
        // A final report may already be in the pipe when we send focus 0.
        if (!focused) return;
        hasHeldInput = msg.buttons.length > 0 || msg.axes.some((v) => v !== 0);
        options.sendEvent({ type: "input", axes: msg.axes, buttons: msg.buttons });
      });
    }

    spawned.on("error", (error) => {
      if (child !== spawned) return;
      options.logWarning?.("native SpaceMouse bridge error", {
        binary: launch.binary,
        message: error.message,
      });
      unsupported = true;
      cleanupAfterExit(spawned);
    });

    spawned.on("exit", (code) => {
      if (child !== spawned) return;
      cleanupAfterExit(spawned);
      if (stopped) return;
      // Exit code 2 means an older `ink`/`ink-engine` binary rejected `--spacemouse-bridge`; fall back to WebHID.
      if (readyAt === null && code === 2) {
        unsupported = true;
        options.logInfo?.(
          "local ink binary does not support --spacemouse-bridge; using WebHID fallback",
          { binary: launch.binary },
        );
        return;
      }
      // The helper sends ready before opening the native backend. Only sustained uptime
      // replenishes retries, even when there is no device to send state changes.
      if (readyAt !== null && performance.now() - readyAt >= STABLE_RUN_MS) restarts = 0;
      if (restarts < MAX_RESTARTS) {
        restarts += 1;
        restartTimer = setTimeout(() => {
          restartTimer = null;
          startChild();
        }, RESTART_BACKOFF_MS * restarts);
        restartTimer.unref?.();
      } else {
        unsupported = true;
      }
    });
  };

  const cleanupAfterExit = (exited: NodeChildProcess.ChildProcess) => {
    if (child !== exited) return;
    rl?.close();
    rl = null;
    child = null;
    releaseOwnership();
    releaseHeldInput();
    emitState(false, false);
  };

  const teardownChild = () => {
    const active = child;
    rl?.close();
    rl = null;
    child = null;
    if (!active) return;
    try {
      if (active.stdin && !active.stdin.destroyed && active.stdin.writable) {
        active.stdin.write("focus 0\n");
        active.stdin.end();
      }
    } catch {
      // Ignore write failures during teardown.
    }
    const killTimer = setTimeout(() => {
      try {
        active.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    }, KILL_GRACE_MS);
    killTimer.unref?.();
    active.once("exit", () => clearTimeout(killTimer));
  };

  startChild();

  return {
    setFocused(next: boolean) {
      if (stopped) return;
      if (focused === next) return;
      focused = next;
      writeFocus(next);
      if (!next) {
        clearReownTimer();
        releaseHeldInput();
      } else if (owned && !helperConnected && reownTimer === null) {
        // The helper reports only changes, so a device unplugged while blurred never says so.
        reownTimer = setTimeout(() => {
          reownTimer = null;
          if (stopped || !focused || helperConnected) return;
          releaseOwnership();
          emitState(false, currentState.grabbed);
        }, REOWN_GRACE_MS);
        reownTimer.unref?.();
      }
    },
    resyncState() {
      if (stopped) return;
      if (currentState.connected || currentState.grabbed) {
        options.sendEvent({
          type: "state",
          connected: currentState.connected,
          grabbed: currentState.grabbed,
        });
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      focused = false;
      if (restartTimer !== null) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      teardownChild();
      releaseOwnership();
      releaseHeldInput();
      emitState(false, false);
    },
  };
}

type SpaceMouseFocusWindow = Pick<
  Electron.BrowserWindow,
  "isDestroyed" | "isMinimized" | "isFocused" | "on" | "once"
>;

export interface DesktopSpaceMouseWindowBinding {
  /** A thread pop-out is drawn by the main window's page, so it keeps the device while focused. */
  readonly trackPopout: (popout: SpaceMouseFocusWindow) => void;
  /** Replays held state to a freshly loaded page and re-reads focus. */
  readonly pageLoaded: () => void;
}

/**
 * All SpaceMouse support for one main window: WebHID grants for Ink's own origin (Windows, and the
 * fallback elsewhere), plus a native bridge that owns the device only while the window or one of
 * its pop-outs has focus, and stops with the window.
 */
export function bindDesktopSpaceMouseToWindow(
  window: Electron.BrowserWindow,
  options: Omit<CreateDesktopSpaceMouseOptions, "sendEvent"> & { readonly appOrigin: string },
): DesktopSpaceMouseWindowBinding {
  installSpaceMouseHidPermissions(window.webContents.session, options.appOrigin);
  const bridge = createDesktopSpaceMouseBridge({
    ...options,
    sendEvent: (event) => {
      if (!window.isDestroyed()) window.webContents.send(SPACE_MOUSE_EVENT_CHANNEL, event);
    },
  });
  const popouts = new Set<SpaceMouseFocusWindow>();
  const isActive = (target: SpaceMouseFocusWindow) =>
    !target.isDestroyed() && !target.isMinimized() && target.isFocused();
  const syncFocus = () =>
    bridge.setFocused(!window.isDestroyed() && (isActive(window) || [...popouts].some(isActive)));

  window.on("focus", syncFocus);
  window.on("blur", syncFocus);
  window.on("minimize", () => bridge.setFocused(false));
  window.on("hide", () => bridge.setFocused(false));
  window.on("closed", () => bridge.stop());

  return {
    trackPopout(popout) {
      popouts.add(popout);
      popout.on("focus", syncFocus);
      popout.on("blur", syncFocus);
      popout.once("closed", () => {
        popouts.delete(popout);
        syncFocus();
      });
    },
    pageLoaded() {
      bridge.resyncState();
      syncFocus();
    },
  };
}
