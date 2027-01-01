// oxlint-disable effecttsgo/node-builtin-import -- Uses node:events and node:stream to test the stdio SpaceMouse bridge controller.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import * as NodeChildProcess from "node:child_process";

import type { DesktopSpaceMouseEvent } from "@t3tools/contracts/ipc";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createDesktopSpaceMouseBridge,
  parseSpaceMouseBridgeLine,
  resolveSpaceMouseBridgeLaunch,
} from "./DesktopSpaceMouse.ts";

function makeFakeChild() {
  const emitter = new NodeEvents.EventEmitter();
  const stdin = new NodeStream.PassThrough();
  const stdout = new NodeStream.PassThrough();
  const written: string[] = [];
  stdin.setEncoding("utf8");
  stdin.on("data", (chunk: string) => written.push(chunk));
  const kill = vi.fn();
  const child = Object.assign(emitter, {
    stdin,
    stdout,
    kill,
  }) as unknown as NodeChildProcess.ChildProcess;
  return { child, stdin, stdout, written, kill };
}

describe("DesktopSpaceMouse", () => {
  it("parses valid bridge protocol lines and ignores noise", () => {
    expect(parseSpaceMouseBridgeLine('{"t":"ready","native":true}')).toEqual({
      t: "ready",
      native: true,
    });
    expect(parseSpaceMouseBridgeLine('{"t":"state","connected":true,"grabbed":true}')).toEqual({
      t: "state",
      connected: true,
      grabbed: true,
    });
    expect(
      parseSpaceMouseBridgeLine('{"t":"input","axes":[0.5,-0.25,0,0,0,1],"buttons":[2,27]}'),
    ).toEqual({
      t: "input",
      axes: [0.5, -0.25, 0, 0, 0, 1],
      buttons: [2, 27],
    });
    expect(parseSpaceMouseBridgeLine("not json")).toBeNull();
    expect(parseSpaceMouseBridgeLine('{"t":"input","axes":[1,2],"buttons":[]}')).toBeNull();
  });

  it("prefers the checkout runtime over an old standalone bridge", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ink-bridge-"));
    try {
      const executable = (path: string) => {
        const file = NodePath.join(root, path);
        NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
        NodeFS.writeFileSync(file, "", { mode: 0o755 });
        return file;
      };
      executable("ink/app/target/release/ink-engine");
      for (const profile of ["debug", "fast", "release"]) {
        const binary = executable(`ink/runtime/target/${profile}/ink`);
        expect(
          resolveSpaceMouseBridgeLaunch({
            platform: "linux",
            isPackaged: false,
            isDevelopment: true,
            resourcesPath: root,
            rootDir: NodePath.join(root, "ink/build"),
            env: {},
          }),
        ).toEqual({ binary, args: ["engine", "--spacemouse-bridge"] });
      }
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("returns null on Windows so Windows uses WebHID auto-authorization", () => {
    expect(
      resolveSpaceMouseBridgeLaunch({
        platform: "win32",
        isPackaged: true,
        isDevelopment: false,
        resourcesPath: "C:\\Ink Build\\resources",
        rootDir: "C:\\Ink Build",
        env: {},
      }),
    ).toBeNull();
  });

  it("forwards focus/blur to the native helper, zeroes axes on blur, and releases on stop", async () => {
    const fake = makeFakeChild();
    const events: DesktopSpaceMouseEvent[] = [];
    let resolveInput!: () => void;
    const inputSeen = new Promise<void>((resolve) => {
      resolveInput = resolve;
    });

    const controller = createDesktopSpaceMouseBridge({
      launch: { binary: "/usr/bin/ink", args: ["engine", "--spacemouse-bridge"] },
      sendEvent: (ev) => {
        events.push(ev);
        if (ev.type === "input") resolveInput();
      },
      spawnProcess: () => fake.child,
    });

    controller.setFocused(true);
    fake.stdout.write('{"t":"ready","native":true}\n');
    fake.stdout.write('{"t":"state","connected":true,"grabbed":true}\n');
    fake.stdout.write('{"t":"input","axes":[0.4,0,0,0,0,0.8],"buttons":[2]}\n');
    await inputSeen;

    expect(fake.written.join("")).toContain("focus 1\n");
    expect(events).toEqual([
      { type: "state", connected: true, grabbed: true },
      { type: "input", axes: [0.4, 0, 0, 0, 0, 0.8], buttons: [2] },
    ]);

    // Blur immediately writes focus 0 and zeroes axes in the renderer
    controller.setFocused(false);
    expect(fake.written.join("")).toContain("focus 0\n");
    expect(events.at(-1)).toEqual({
      type: "input",
      axes: [0, 0, 0, 0, 0, 0],
      buttons: [],
    });

    // Stopping cleanly ends stdin and emits disconnected state
    controller.stop();
    expect(events.at(-1)).toEqual({
      type: "state",
      connected: false,
      grabbed: false,
    });
  });

  it("keeps native ownership across blur so WebHID/Gamepad never take over a background window", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const fake = makeFakeChild();
      const events: DesktopSpaceMouseEvent[] = [];
      const controller = createDesktopSpaceMouseBridge({
        launch: { binary: "/usr/bin/ink-engine", args: ["--spacemouse-bridge"] },
        sendEvent: (ev) => events.push(ev),
        spawnProcess: () => fake.child,
      });
      // The bridge's line reader handles each chunk synchronously in an earlier `data` listener.
      const helperSays = async (line: string) => {
        const delivered = new Promise<void>((resolve) => fake.stdout.once("data", () => resolve()));
        fake.stdout.write(`${line}\n`);
        await delivered;
      };
      const states = () => events.filter((ev) => ev.type === "state");

      controller.setFocused(true);
      await helperSays('{"t":"ready","native":true}');
      await helperSays('{"t":"state","connected":true,"grabbed":true}');
      await helperSays('{"t":"input","axes":[0,0,0,0,0,0.9],"buttons":[]}');

      // Blur: neutral axes at once, then the helper closes the device and says so. The renderer
      // must still see native ownership (only the grab drops), so WebHID stays muted.
      controller.setFocused(false);
      expect(events.at(-1)).toEqual({ type: "input", axes: [0, 0, 0, 0, 0, 0], buttons: [] });
      await helperSays('{"t":"state","connected":false,"grabbed":false}');
      expect(states()).toEqual([
        { type: "state", connected: true, grabbed: true },
        { type: "state", connected: true, grabbed: false },
      ]);
      vi.advanceTimersByTime(60_000);
      expect(states().at(-1)).toEqual({ type: "state", connected: true, grabbed: false });

      // Refocus reopens the device; ownership never lapsed.
      controller.setFocused(true);
      await helperSays('{"t":"state","connected":true,"grabbed":true}');
      vi.advanceTimersByTime(60_000);
      expect(states().every((ev) => ev.connected)).toBe(true);

      // Device genuinely gone while focused: hand control back to WebHID/Gamepad.
      await helperSays('{"t":"state","connected":false,"grabbed":false}');
      expect(states().at(-1)).toEqual({ type: "state", connected: false, grabbed: false });

      // Reacquired, then the helper process exits: ownership ends with it.
      await helperSays('{"t":"state","connected":true,"grabbed":true}');
      expect(states().at(-1)).toEqual({ type: "state", connected: true, grabbed: true });
      fake.child.emit("exit", 1, null);
      expect(states().at(-1)).toEqual({ type: "state", connected: false, grabbed: false });
      controller.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases ownership after refocus when the device vanished while blurred", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const fake = makeFakeChild();
      const events: DesktopSpaceMouseEvent[] = [];
      const controller = createDesktopSpaceMouseBridge({
        launch: { binary: "/usr/bin/ink-engine", args: ["--spacemouse-bridge"] },
        sendEvent: (ev) => events.push(ev),
        spawnProcess: () => fake.child,
      });
      // The bridge's line reader handles each chunk synchronously in an earlier `data` listener.
      const helperSays = async (line: string) => {
        const delivered = new Promise<void>((resolve) => fake.stdout.once("data", () => resolve()));
        fake.stdout.write(`${line}\n`);
        await delivered;
      };

      controller.setFocused(true);
      await helperSays('{"t":"ready","native":true}');
      await helperSays('{"t":"state","connected":true,"grabbed":true}');
      controller.setFocused(false);
      await helperSays('{"t":"state","connected":false,"grabbed":false}');

      // Unplugged while blurred: on refocus the helper finds nothing and, reporting only changes,
      // stays silent. Ownership must not outlive that silence.
      controller.setFocused(true);
      vi.advanceTimersByTime(1_000);
      expect(events.at(-1)).toEqual({ type: "state", connected: true, grabbed: false });
      vi.advanceTimersByTime(1_000);
      expect(events.at(-1)).toEqual({ type: "state", connected: false, grabbed: false });
      controller.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([0.5, 0])(
    "releases held buttons and ignores late input on blur (axis %s)",
    async (axis) => {
      const fake = makeFakeChild();
      const events: DesktopSpaceMouseEvent[] = [];
      const controller = createDesktopSpaceMouseBridge({
        launch: { binary: "/usr/bin/ink-engine", args: ["--spacemouse-bridge"] },
        sendEvent: (event) => events.push(event),
        spawnProcess: () => fake.child,
      });
      try {
        controller.setFocused(true);
        const input = `{"t":"input","axes":[${axis},0,0,0,0,0],"buttons":[2]}\n`;
        const delivered = Promise.withResolvers<void>();
        fake.stdout.once("data", () => delivered.resolve());
        fake.stdout.write(input);
        await delivered.promise;
        controller.setFocused(false);
        fake.stdout.write(input);
        expect(events).toEqual([
          { type: "input", axes: [axis, 0, 0, 0, 0, 0], buttons: [2] },
          { type: "input", axes: [0, 0, 0, 0, 0, 0], buttons: [] },
        ]);
      } finally {
        controller.stop();
      }
    },
  );

  it("survives a focus write after the helper closed its stdin (EPIPE)", async () => {
    let stdinClosed!: () => void;
    const helperClosedStdin = new Promise<void>((resolve) => {
      stdinClosed = resolve;
    });
    let warned!: (message: string) => void;
    const warning = new Promise<string>((resolve) => {
      warned = resolve;
    });
    let spawned: NodeChildProcess.ChildProcess | null = null;
    const controller = createDesktopSpaceMouseBridge({
      launch: { binary: "/usr/bin/ink-engine", args: ["--spacemouse-bridge"] },
      sendEvent: () => {},
      logWarning: (message) => warned(message),
      // A real helper that is still running but no longer reads its stdin.
      spawnProcess: () => {
        spawned = NodeChildProcess.spawn("sh", ["-c", "exec 0<&-; echo closed; exec sleep 5"], {
          stdio: ["pipe", "pipe", "ignore"],
        });
        spawned.stdout?.on("data", (chunk: Buffer) => {
          if (chunk.toString().includes("closed")) stdinClosed();
        });
        return spawned;
      },
    });
    await helperClosedStdin;
    controller.setFocused(true);
    expect(await warning).toBe("native SpaceMouse bridge stdin closed");
    controller.stop();
    (spawned as NodeChildProcess.ChildProcess | null)?.kill("SIGKILL");
  });

  it.each([false, true])(
    "limits ready-then-exit crashes to three retries (after stable recovery: %s)",
    async (recover) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      try {
        const events: DesktopSpaceMouseEvent[] = [];
        const children: ReturnType<typeof makeFakeChild>[] = [];
        const controller = createDesktopSpaceMouseBridge({
          launch: { binary: "/usr/bin/ink-engine", args: ["--spacemouse-bridge"] },
          sendEvent: (event) => events.push(event),
          spawnProcess: () => {
            const fake = makeFakeChild();
            children.push(fake);
            return fake.child;
          },
        });
        controller.setFocused(true);
        const crash = async (healthyMs = 0) => {
          const fake = children.at(-1)!;
          const ready = Promise.withResolvers<void>();
          fake.stdout.once("data", () => ready.resolve());
          fake.stdout.write('{"t":"ready","native":true}\n');
          await ready.promise;
          if (healthyMs) {
            fake.stdout.write('{"t":"state","connected":true,"grabbed":true}\n');
            vi.advanceTimersByTime(healthyMs);
          }
          fake.child.emit("exit", 1, null);
        };
        if (recover) {
          await crash();
          vi.advanceTimersByTime(1_500);
        }
        const initial = children.length;
        for (let retry = 1; retry <= 3; retry += 1) {
          await crash(recover && retry === 1 ? 60_000 : 0);
          vi.advanceTimersByTime(1_500 * retry);
          expect(children).toHaveLength(initial + retry);
        }
        await crash();
        vi.advanceTimersByTime(60_000);
        expect(children).toHaveLength(initial + 3);
        if (recover) {
          expect(events.at(-1)).toEqual({ type: "state", connected: false, grabbed: false });
        }
        controller.stop();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("stops retrying when an older binary exits with code 2 (unknown flag)", async () => {
    let resolveExited!: () => void;
    const exited = new Promise<void>((resolve) => {
      resolveExited = resolve;
    });
    const spawnProcess = vi.fn(() => {
      const fake = makeFakeChild();
      queueMicrotask(() => {
        fake.child.emit("exit", 2, null);
        resolveExited();
      });
      return fake.child;
    });

    const controller = createDesktopSpaceMouseBridge({
      launch: { binary: "/old/ink-engine", args: ["--spacemouse-bridge"] },
      sendEvent: () => {},
      spawnProcess,
    });

    await exited;
    expect(spawnProcess).toHaveBeenCalledTimes(1);
    controller.stop();
  });
});
