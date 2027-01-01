// oxlint-disable effecttsgo/node-builtin-import -- Shared temp-directory and script fixtures for server Ink tests.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { AuthStandardClientScopes, mcpClientScopes } from "@t3tools/contracts/auth";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";

import * as ProcessRunner from "../processRunner.ts";
import type { CliRun } from "./inkUtil.ts";
import type { BridgePrinter, PrintBridge, Report } from "./printBridge.ts";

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

/** The export operations in a unified runtime, with unrelated fields omitted. */
export function exportManifest() {
  const op = (id: string, flags: string, output_formats?: object) => ({
    id,
    available: true,
    writes: true,
    cli_path: id.split("."),
    flags: flags.split(" "),
    output_formats,
  });
  return {
    ok: true,
    schema_version: 1,
    manifest_digest: "test",
    binary_version: "0.3.10",
    commands: ["mesh", "step", "drawing", "print"],
    operations: [
      op("mesh", "out target"),
      op("drawing", "out target json dpi projection", {
        out_file_extensions: ["pdf", "svg", "dxf", "png"],
      }),
      op("step.export", "target threads freeform"),
      op("print.slice", "machine target json verify gcode gcode-3mf", {
        gcode: ["mini", "mk4s"],
        "gcode-3mf": ["x2d"],
      }),
    ],
  };
}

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

/** A self-signed certificate and key naming `name`, as a printer makes its own. Needs openssl. */
export function selfSigned(name: string): { readonly key: string; readonly cert: string } {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ink-test-cert-"));
  try {
    const args = "req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1";
    NodeChildProcess.execFileSync(
      "openssl",
      [...args.split(" "), "-subj", `/CN=${name}`, "-keyout", "key.pem", "-out", "cert.pem"],
      { cwd: dir, stdio: "ignore" },
    );
    return {
      key: NodeFS.readFileSync(NodePath.join(dir, "key.pem"), "utf8"),
      cert: NodeFS.readFileSync(NodePath.join(dir, "cert.pem"), "utf8"),
    };
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

export const FAKE_PEM = "-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n";

/**
 * A print bridge that answers from `report` and records what it was asked to do. Tests of the real
 * protocol and its safety rules run the native bridge instead (printersBridge.test.ts).
 */
export function fakeBridge(
  report: (printer: BridgePrinter) => Report,
  overrides: Partial<PrintBridge> = {},
) {
  const calls: Array<{ readonly op: string } & Record<string, unknown>> = [];
  const bridge: PrintBridge = {
    generation: () => 1,
    unavailable: () => undefined,
    discover: async () => [],
    certificate: async (host, serial) => {
      calls.push({ op: "certificate", host, serial });
      return FAKE_PEM;
    },
    vetGcode: async () => ({ maxZ: 1, leveling: "Z_TILT_ADJUST" }),
    status: async (printer) => ({ report: report(printer), runToken: "run-1", generation: 1 }),
    uploadAndStart: async (printer, print) => {
      calls.push({ op: "upload_and_start", printer, ...print });
    },
    control: async (printer, action, runToken) => {
      calls.push({ op: "control", printer, action, runToken });
    },
    close: () => {},
    ...overrides,
  };
  /** Everything that would change what a printer does. */
  const acted = () => calls.filter((call) => call.op !== "certificate");
  return Object.assign(bridge, { calls, acted });
}
