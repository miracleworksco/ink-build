// oxlint-disable effecttsgo/node-builtin-import -- Shared temp-directory and script fixtures for server Ink tests.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { AuthStandardClientScopes, mcpClientScopes } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";

import * as ProcessRunner from "../processRunner.ts";
import type { CliRun } from "./inkUtil.ts";

/** The real process runner on Node, for Ink code and HTTP layers that run git. */
export const inkTestProcessRunnerLayer = ProcessRunner.layer.pipe(
  Layer.provide(NodeServices.layer),
);

/** The session a paired browser or the desktop owner holds. */
export const ownerSession = { authenticated: true, permissions: AuthStandardClientScopes } as const;

/** The session a read-only agent token holds: it may look, never change, spend or publish. */
export const readOnlySession = {
  authenticated: true,
  permissions: mcpClientScopes("read-only"),
} as const;

/** What a finished `ink` CLI run answers: its output and exit code, not timed out. */
export const cliRun = (stdout = "", code: number | null = 0, stderr = ""): CliRun => ({
  code,
  stdout,
  stderr,
  timedOut: false,
});

/** Tracks temp directories created during a test suite and cleans them up in `afterEach`. */
export function createTempDirTracker(defaultPrefix = "ink-test-"): {
  readonly makeTempDir: (prefix?: string) => string;
  readonly cleanup: () => void;
} {
  const dirs: string[] = [];
  return {
    makeTempDir: (prefix = defaultPrefix) => {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
      dirs.push(dir);
      return dir;
    },
    cleanup: () => {
      while (dirs.length > 0) {
        const dir = dirs.pop();
        if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/** Writes an executable script file (creating parent directories as needed). */
export function writeExecutableScript(filePath: string, content = "#!/bin/sh\nexit 0\n"): void {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, content, "utf8");
  try {
    NodeFS.chmodSync(filePath, 0o755);
  } catch {
    // Ignore on filesystems that do not support POSIX mode bits.
  }
}

/** Writes `text` to `root/rel`, creating parent directories; returns the file path. */
export function writeTestFile(root: string, rel: string, text = ""): string {
  const file = NodePath.join(root, rel);
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, text);
  return file;
}

/** Runs git in `cwd` and returns its trimmed stdout, throwing on a nonzero exit. */
export function gitOutput(cwd: string, args: readonly string[]): string {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}
