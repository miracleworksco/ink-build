import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "./DesktopIpc.ts";

it.effect("answers only the main window's top frame while it displays the app", () =>
  Effect.gen(function* () {
    const mainFrame = { url: "t3code-dev://app/threads?id=1" };
    const invoke = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    const sync = new Map<string, DesktopIpc.DesktopIpcSyncListener>();
    const ipc = yield* DesktopIpc.DesktopIpc.pipe(
      Effect.provide(
        DesktopIpc.layer({
          removeHandler: (channel) => void invoke.delete(channel),
          handle: (channel, listener) => void invoke.set(channel, listener),
          removeAllListeners: (channel) => void sync.delete(channel),
          on: (channel, listener) => void sync.set(channel, listener),
        }).pipe(
          Layer.provide(
            Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
              isDevelopment: true,
            } as DesktopEnvironment.DesktopEnvironment["Service"]),
          ),
          Layer.provide(
            Layer.mock(ElectronWindow.ElectronWindow, {
              main: Effect.succeedSome({
                webContents: { id: 1, mainFrame },
              } as unknown as Electron.BrowserWindow),
            }),
          ),
        ),
      ),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: "token",
        payload: Schema.Void,
        result: Schema.String,
        handler: () => Effect.succeed("secret"),
      }),
    );
    yield* ipc.handleSync({ channel: "token-sync", handler: () => Effect.succeed("secret") });

    const senders = {
      app: { sender: { id: 1 }, senderFrame: mainFrame },
      appSubframe: { sender: { id: 1 }, senderFrame: {} },
      previewGuest: { sender: { id: 2 }, senderFrame: {} },
      otherDocument: { sender: { id: 1 }, senderFrame: mainFrame },
    };
    const results: Record<string, unknown> = {};
    for (const [name, sender] of Object.entries(senders)) {
      if (name === "otherDocument") mainFrame.url = "https://example.com/";
      const event = { ...sender, returnValue: "unset" as unknown };
      sync.get("token-sync")!(event);
      results[name] = [
        yield* Effect.promise(() =>
          Promise.resolve(invoke.get("token")!(sender, undefined)).catch(() => "rejected"),
        ),
        event.returnValue,
      ];
    }
    assert.deepEqual(results, {
      app: ["secret", "secret"],
      appSubframe: ["rejected", undefined],
      previewGuest: ["rejected", undefined],
      otherDocument: ["rejected", undefined],
    });
  }),
);

it.effect("answers a synchronous renderer request even when its handler fails", () =>
  Effect.gen(function* () {
    const listeners = new Map<string, DesktopIpc.DesktopIpcSyncListener>();
    const ipc = DesktopIpc.make(
      {
        removeHandler: () => {},
        handle: () => {},
        removeAllListeners: (channel) => void listeners.delete(channel),
        on: (channel, listener) => void listeners.set(channel, listener),
      },
      () => Effect.succeed(true),
    );
    yield* ipc.handleSync({
      channel: "fullscreen",
      handler: () => Effect.die(new Error("Object has been destroyed")),
    });
    const event = { sender: { id: 1 }, returnValue: "unset" as unknown };
    listeners.get("fullscreen")!(event);
    assert.strictEqual(event.returnValue, undefined);
  }),
);
