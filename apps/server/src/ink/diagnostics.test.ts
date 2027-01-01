// oxlint-disable effecttsgo/node-builtin-import -- Uses temp scripts to test diagnostics redaction and `ink doctor --json` execution.
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import type { InkEngineStatus } from "./InkEngineService.ts";
import {
  collectInkDiagnostics,
  redactSecrets,
  redactString,
  runInkDoctorJson,
} from "./diagnostics.ts";
import { createTempDirTracker, writeExecutableScript as writeScript } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-diag-");
afterEach(cleanup);

describe("ink diagnostics", () => {
  it("redacts bearer tokens, API keys, passwords, and secret fields recursively", () => {
    const raw = {
      ok: true,
      apiToken: "super-secret-api-token-12345",
      mcpToken: "mcp-secret-999",
      headers: {
        Authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload",
        "x-api-key": "my-key",
      },
      stderrTail: [
        "failed connecting with Bearer abcdef1234567890",
        "key=sk-proj-1234567890abcdef123456",
        "gh=ghp_1234567890abcdef1234567890abcdef",
        "proxy=https://alice:hunter2@proxy.internal:8080",
      ],
      safePath: "C:\\Program Files\\Ink Build\\ink.exe",
    };

    const redacted = redactSecrets(raw);
    const serialized = JSON.stringify(redacted);
    expect(redacted.apiToken).toBe("[REDACTED]");
    expect(redacted.mcpToken).toBe("[REDACTED]");
    expect(redacted.headers.Authorization).toBe("[REDACTED]");
    expect(redacted.headers["x-api-key"]).toBe("[REDACTED]");
    expect(serialized).not.toContain("super-secret");
    expect(serialized).not.toContain("mcp-secret");
    expect(serialized).not.toContain("abcdef1234567890");
    expect(serialized).not.toContain("sk-proj-1234567890");
    expect(serialized).not.toContain("ghp_1234567890");
    expect(serialized).not.toContain("hunter2");
    expect(redacted.safePath).toBe("C:\\Program Files\\Ink Build\\ink.exe");
    expect(redactString("apiToken=abc123456")).toBe("apiToken=[REDACTED]");
  });

  it("runs `ink doctor --json`, parses reports, and bounds stalled binaries", async () => {
    const dir = makeTempDir("ink-doctor-run-");
    const goodBin = NodePath.join(dir, "fake-ink");
    writeScript(
      goodBin,
      `#!/bin/sh
if [ "$1" = "doctor" ] && [ "$2" = "--json" ]; then
  echo '{"ok":true,"status":"pass","version":"ink 0.5.0","checks":[{"id":"ink_binary","name":"ink binary","status":"pass","summary":"ok Bearer secret12345678"}]}'
  exit 0
fi
exit 1
`,
    );

    const good = await runInkDoctorJson(goodBin, { timeoutMs: 2_000, cwd: dir });
    expect(good.available).toBe(true);
    expect(good.timedOut).toBe(false);
    expect(good.report?.ok).toBe(true);
    expect(good.report?.checks[0]?.summary).toBe("ok Bearer [REDACTED]");

    const hangBin = NodePath.join(dir, "hang-ink");
    writeScript(hangBin, "#!/bin/sh\nsleep 5\n");
    const hung = await runInkDoctorJson(hangBin, { timeoutMs: 200, cwd: dir });
    expect(hung.available).toBe(false);
    expect(hung.timedOut).toBe(true);
    expect(hung.error).toContain("timed out");
  });

  it("collects engine, toolbelt, and doctor diagnostics while redacting secrets", async () => {
    const input = {
      cwd: "/tmp/project",
      platform: "win32",
      arch: "x64",
      snapshot: {
        status: {
          available: true,
          bootState: "ready",
          mcpUrl: "http://127.0.0.1:41234/mcp",
          inkCli: "C:\\Program Files\\Ink Build\\ink.exe",
          project: "C:\\Users\\Will\\My Project",
          reason: null,
          binaryPath: "C:\\Program Files\\Ink Build\\ink-engine.exe",
          engineVersion: "0.1.0",
          startupMs: 42,
          startupAttempts: 1,
          startedAt: "2026-12-09T00:00:00.000Z",
          lastError: null,
          lastErrorHint: null,
          stderrTail: ["[ink-engine] ready apiToken=leakme12345"],
        },
      },
      toolbelt: {
        path: "C:\\Program Files\\Ink Build",
        inkBin: "C:\\Program Files\\Ink Build\\ink.exe",
        inkPath: "C:\\Program Files\\Ink Build\\catalog",
        inkPlugins: "C:\\Program Files\\Ink Build\\plugins\\ink-verify.ink-plugin.json",
        skillPath: "C:\\Program Files\\Ink Build\\SKILL.md",
        builderAltitude: "adaptive",
        pluginManifests: ["C:\\Program Files\\Ink Build\\plugins\\ink-verify.ink-plugin.json"],
      },
      probeEngineEndpoint: async (subpath) =>
        subpath === "/health"
          ? { ok: true, version: "0.1.0", apiToken: "must-redact" }
          : { ok: true, catalog: { catalogPartCount: 42 } },
      runDoctor: async () => ({
        available: true,
        timedOut: false,
        durationMs: 14,
        exitCode: 0,
        error: null,
        report: {
          ok: true,
          status: "pass",
          version: "ink 0.5.0",
          checks: [{ id: "ink_binary", name: "ink binary", status: "pass", summary: "ok" }],
        },
      }),
    } satisfies Parameters<typeof collectInkDiagnostics>[0];
    const report = await collectInkDiagnostics(input);

    expect(report.overallStatus).toBe("healthy");
    expect(report.engine.version).toBe("0.1.0");
    // A healthy engine gets no blocked-binary advice, and no one is told to unblock or exclude it.
    expect(report.hints.some((h) => /Protection history/.test(h))).toBe(false);
    expect(report.hints.some((h) => /Unblock-File|SmartScreen|exclu/i.test(h))).toBe(false);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("leakme12345");
    expect(serialized).not.toContain("must-redact");

    const idle = await collectInkDiagnostics({
      ...input,
      snapshot: {
        status: {
          ...input.snapshot.status,
          available: false,
          bootState: "idle",
          startupAttempts: 0,
          startupMs: null,
          startedAt: null,
          mcpUrl: null,
        },
      },
    });
    expect(idle.overallStatus).toBe("healthy");
    expect(idle.engine).toMatchObject({ bootState: "idle", health: null, diagnostics: null });
    expect(idle.hints.some((h) => /Protection history/.test(h))).toBe(false);
  });

  it("sends a blocked Windows engine to Protection history and reinstall, never to exclusions", async () => {
    const collect = (lastErrorHint: string | null) =>
      collectInkDiagnostics({
        cwd: "C:\\Users\\Will\\My Project",
        platform: "win32",
        arch: "x64",
        snapshot: {
          status: {
            available: false,
            bootState: "failed",
            mcpUrl: null,
            inkCli: "C:\\Ink Build\\resources\\ink\\bin\\ink.exe",
            project: "C:\\Users\\Will\\My Project",
            reason: "spawn EPERM",
            binaryPath: "C:\\Ink Build\\resources\\ink\\bin\\ink.exe",
            engineVersion: null,
            startupMs: null,
            startupAttempts: 1,
            startedAt: null,
            lastError: "spawn EPERM",
            lastErrorHint,
            stderrTail: [],
          },
        },
        toolbelt: {
          path: "C:\\Ink Build\\resources\\ink\\bin",
          inkBin: "C:\\Ink Build\\resources\\ink\\bin\\ink.exe",
          inkPath: null,
          inkPlugins: null,
          skillPath: null,
          builderAltitude: "adaptive",
          pluginManifests: [],
        },
        runDoctor: async () => ({
          available: false,
          timedOut: false,
          durationMs: 1,
          exitCode: null,
          error: "spawn EPERM",
          report: null,
        }),
      });

    const bare = await collect(null);
    expect(bare.overallStatus).toBe("error");
    expect(bare.hints).toContainEqual(
      expect.stringMatching(/Protection history.*reinstall Ink Build/),
    );
    // The engine's own hint already names the binary and fix; the generic one is not repeated.
    const named = await collect("Windows Security may have blocked or removed ink.exe.");
    expect(named.hints.filter((h) => /Protection history/.test(h))).toEqual([]);
    for (const report of [bare, named])
      expect(report.hints.some((h) => /Unblock-File|SmartScreen|exclu/i.test(h))).toBe(false);
  });

  describe("capabilities", () => {
    const baseStatus: InkEngineStatus = {
      available: true,
      bootState: "ready",
      mcpUrl: "http://127.0.0.1:41234/mcp",
      inkCli: "/opt/ink/bin/ink",
      project: "/tmp/project",
      reason: null,
      binaryPath: "/opt/ink/bin/ink",
      engineVersion: "0.2.0",
      startupMs: 30,
      startupAttempts: 1,
      startedAt: "2026-12-09T00:00:00.000Z",
      lastError: null,
      lastErrorHint: null,
      stderrTail: ["[ink] engine ready mcpToken=leakme12345"],
    };
    const collect = (options: {
      readonly status?: Partial<InkEngineStatus>;
      readonly pluginManifests?: readonly string[];
      readonly inkBin?: string | null;
    }) =>
      collectInkDiagnostics({
        cwd: "/tmp/project",
        platform: "linux",
        arch: "x64",
        generatedAt: "2026-12-09T00:00:00.000Z",
        snapshot: { status: { ...baseStatus, ...options.status } },
        toolbelt: {
          path: "/opt/ink/bin",
          inkBin: options.inkBin === undefined ? baseStatus.inkCli : options.inkBin,
          inkPath: null,
          inkPlugins: null,
          skillPath: null,
          builderAltitude: "adaptive",
          pluginManifests: options.pluginManifests ?? [],
        },
        runDoctor: async () => ({
          available: false,
          timedOut: false,
          durationMs: 0,
          exitCode: null,
          report: null,
          error: null,
        }),
      });

    it("uses the installed commands and plugin health even when the engine is unified", async () => {
      const cli = NodePath.join(makeTempDir(), "ink");
      writeScript(
        cli,
        `#!/bin/sh
case "$1" in
  capabilities) echo '{"ok":true,"schema_version":1,"manifest_digest":"abc","binary_version":"1","commands":["plugins","verify","parts","bom","pcb","one","two","custom"]}' ;;
  plugins) echo '{
    "ok":true,"disabled":false,"builtin":[{"commands":["verify"]}],
    "plugins":[
      {"name":"electronics","commands":["pcb"],"health":"missing"},
      {"name":"bom","commands":["bom"],"health":"ok"},
      {"name":"print","commands":["custom"],"health":"ok"},
      {"name":"tools","manifest":"/a/tools.json","commands":["one"],"health":"ok"},
      {"name":"tools","manifest":"/b/tools.json","commands":["two"],"health":"ok"}
    ]
  }' ;;
esac
`,
      );
      const report = await collect({
        status: { inkCli: cli, runtimeMode: "unified" },
        pluginManifests: ["/plugins/ink-electronics.ink-plugin.json"],
      });
      expect(report.capabilities.builtinMechanical).toEqual([
        { id: "verify", available: true, source: "built-in" },
        { id: "bom", available: true, source: "local-plugin" },
        { id: "buy", available: false, source: "unavailable" },
        { id: "draw", available: false, source: "unavailable" },
        { id: "step", available: false, source: "unavailable" },
        { id: "parts", available: true, source: "built-in" },
        { id: "print", available: false, source: "unavailable" },
      ]);
      expect(report.capabilities.externalPlugins).toMatchObject([
        { id: "electronics", status: "not-installed", localManifestPath: null },
        { name: "print", status: "local", localManifestPath: null },
        { name: "tools", status: "local", localManifestPath: "/a/tools.json" },
        { name: "tools", status: "local", localManifestPath: "/b/tools.json" },
      ]);
    });

    const fullCli = () => {
      const cli = NodePath.join(makeTempDir(), "ink");
      writeScript(
        cli,
        `#!/bin/sh
echo '{"ok":true,"schema_version":1,"manifest_digest":"abc","binary_version":"1","commands":["verify","bom","buy","drawing","step","parts","print","slicer"]}'
`,
      );
      return cli;
    };

    it("reports every mechanical capability advertised by a full unified binary", async () => {
      const report = await collect({ status: { runtimeMode: "unified", inkCli: fullCli() } });
      expect(report.engine.runtimeMode).toBe("unified");
      expect(report.capabilities.runtimeMode).toBe("unified");
      expect(report.capabilities.builtinMechanical).toEqual(
        ["verify", "bom", "buy", "draw", "step", "parts", "print"].map((id) => ({
          id,
          available: true,
          source: "built-in",
        })),
      );
      expect(report.capabilities.externalPlugins).toEqual([
        {
          id: "electronics",
          name: "Electronics / PCB",
          status: "not-installed",
          localManifestPath: null,
          installHint: "ink plugins install electronics",
        },
      ]);
      // A missing optional plugin never degrades health.
      expect(report.overallStatus).toBe("healthy");
      expect(JSON.stringify(report)).not.toContain("leakme12345");
    });

    it("infers unified mode from an `ink` engine binary and marks built-ins unavailable without a CLI", async () => {
      const report = await collect({ status: { inkCli: null }, inkBin: fullCli() });
      expect(report.capabilities.runtimeMode).toBe("unified");
      // toolbelt.inkBin still provides the CLI.
      expect(report.capabilities.builtinMechanical.every((c) => c.available)).toBe(true);

      const unprobed = await collect({
        status: { inkCli: NodePath.join(makeTempDir(), "missing") },
      });
      expect(unprobed.capabilities.builtinMechanical.every((c) => !c.available)).toBe(true);

      const noCli = await collect({ status: { inkCli: null }, inkBin: null });
      expect(noCli.capabilities.builtinMechanical.every((c) => c.source === "unavailable")).toBe(
        true,
      );
    });

    it("maps legacy separate-mode plugin manifests onto mechanical capabilities", async () => {
      const report = await collect({
        status: { binaryPath: "/opt/ink/bin/ink-engine" },
        pluginManifests: [
          "/home/me/.ink/plugins/ink-verify.ink-plugin.json",
          "/home/me/.ink/plugins/ink-bom.ink-plugin.json",
          "/repo/ink/plugins/slicer/ink-slicer.ink-plugin.json",
          "/repo/ink/plugins/drawings/ink-drawings.ink-plugin.json",
          "/repo/ink/electronics/bin/ink-electronics.ink-plugin.json",
          "/repo/ink/plugins/hw/ink-hw-contract.ink-plugin.json",
        ],
      });
      expect(report.engine.runtimeMode).toBe("separate");
      expect(report.capabilities.builtinMechanical).toEqual([
        { id: "verify", available: true, source: "local-plugin" },
        { id: "bom", available: true, source: "local-plugin" },
        { id: "buy", available: false, source: "unavailable" },
        { id: "draw", available: true, source: "local-plugin" },
        { id: "step", available: false, source: "unavailable" },
        { id: "parts", available: true, source: "built-in" },
        { id: "print", available: true, source: "local-plugin" },
      ]);
      expect(report.capabilities.externalPlugins).toEqual([
        {
          id: "electronics",
          name: "Electronics / PCB",
          status: "local",
          localManifestPath: "/repo/ink/electronics/bin/ink-electronics.ink-plugin.json",
          installHint: "ink plugins install electronics",
        },
        {
          id: "hw-contract",
          name: "hw-contract",
          status: "local",
          localManifestPath: "/repo/ink/plugins/hw/ink-hw-contract.ink-plugin.json",
          installHint: null,
        },
      ]);
    });
  });
});
