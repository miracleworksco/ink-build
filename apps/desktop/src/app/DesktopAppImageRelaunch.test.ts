// oxlint-disable effecttsgo/node-builtin-import -- Runs the relaunch helper as real processes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { WAIT_FOR_EXIT_THEN_EXEC } from "./DesktopAppImageRelaunch.ts";

// The relaunched app reports, through a FIFO, whether main was still running, whether it holds
// main's fd 900 (the AppImage keepalive stand-in, held without O_CLOEXEC) and its arguments.
const report = (dir: string) => {
  NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "report")]);
  const target = NodePath.join(dir, "app");
  NodeFS.writeFileSync(
    target,
    [
      "#!/bin/sh",
      `main=$(cat '${dir}/main.pid')`,
      // A zombie has already exited; only R/S/D/T mean main was still running.
      `state=$(sed 's/.*) \\(.\\).*/\\1/' "/proc/$main/stat" 2>/dev/null)`,
      `{ echo "main=$state"; [ -e /proc/self/fd/900 ] && echo keepalive; printf '[%s]' "$@"; } > '${dir}/report'`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return target;
};

// Never resolving fails the test on its timeout: the app did not run.
const awaitReport = (dir: string) =>
  Effect.promise(
    () =>
      new Promise<string>((resolve) => {
        let text = "";
        NodeFS.createReadStream(NodePath.join(dir, "report"), { encoding: "utf8" })
          .on("data", (chunk) => (text += chunk))
          .on("end", () => resolve(text));
      }),
  );

const run = (command: string, args: ReadonlyArray<string>, env: Record<string, string>) =>
  Effect.promise(
    () =>
      new Promise<void>((resolve) => {
        NodeChildProcess.spawn(command, args, {
          stdio: "ignore",
          env: { ...process.env, ...env },
        }).once("exit", () => resolve());
      }),
  );

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("AppImage relaunch helper", () => {
  it.live("starts the app after main exits, with its arguments and no inherited files", () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ink-relaunch-"));
      const target = report(dir);
      // Main exits 300 ms after starting the helper, as Electron does while shutting down.
      yield* run(
        "bash",
        [
          "-c",
          'exec 900</dev/null; echo $$ > "$DIR/main.pid"; bash -p -c "$HELPER" ink-relaunch $$ "$TARGET" "a b" "" \'$HOME\' & sleep 0.3',
        ],
        { DIR: dir, HELPER: WAIT_FOR_EXIT_THEN_EXEC, TARGET: target },
      );
      const result = yield* awaitReport(dir);
      assert.match(result, /^main=Z?\n/);
      assert.notInclude(result, "keepalive\n");
      assert.include(result, "[a b][][$HOME]");
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }),
  );

  it.live("starts the app at once if main exited before the helper started", () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ink-relaunch-"));
      const target = report(dir);
      NodeFS.writeFileSync(NodePath.join(dir, "main.pid"), String(process.pid));
      // setsid -f leaves the helper reparented before bash starts, so its $PPID is not main.
      yield* run(
        "setsid",
        [
          "-f",
          "bash",
          "-p",
          "-c",
          WAIT_FOR_EXIT_THEN_EXEC,
          "ink-relaunch",
          String(process.pid),
          target,
        ],
        {},
      );
      assert.match(yield* awaitReport(dir), /^main=/);
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }),
  );
});
