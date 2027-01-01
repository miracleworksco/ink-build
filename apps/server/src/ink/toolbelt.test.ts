// oxlint-disable effecttsgo/node-builtin-import -- Uses temp files to test ink toolbelt env resolution.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { syncInkBuilderAltitudeEnv } from "./benchStore.ts";
import { createTempDirTracker, writeExecutableScript as writeExecutable } from "./testHelpers.ts";
import {
  applyInkToolbeltToProcessEnv,
  buildInkMcpServerEnv,
  makeInkToolbeltRefresh,
  resolveInkToolbeltEnv,
} from "./toolbelt.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-toolbelt-");
afterEach(cleanup);

describe("resolveInkToolbeltEnv", () => {
  const writePluginManifest = (
    manifestPath: string,
    name: string,
    executable: string,
    withExecutable = true,
    commands?: string[],
  ) => {
    if (withExecutable) writeExecutable(NodePath.join(NodePath.dirname(manifestPath), executable));
    NodeFS.mkdirSync(NodePath.dirname(manifestPath), { recursive: true });
    NodeFS.writeFileSync(
      manifestPath,
      JSON.stringify({
        name,
        executable,
        commands: commands?.map((name) => ({ name })),
        ...(name === "electronics" ? { supplier_protocol: "ink-account-v1" } : {}),
      }),
      "utf8",
    );
  };

  /** A unified `bin/ink` + stale standalone mechanical plugins + genuine external plugins. */
  const makeUnifiedFixture = (manifest: Record<string, unknown> | null) => {
    const root = makeTempDir("ink-toolbelt-unified-");
    const home = NodePath.join(root, "home");
    const binDir = NodePath.join(root, "bin");
    const inkCli = NodePath.join(binDir, "ink");
    writeExecutable(inkCli);
    if (manifest) {
      NodeFS.writeFileSync(NodePath.join(binDir, "manifest.json"), JSON.stringify(manifest));
    }
    // Stale standalone built-ins next to the binary, in ~/.ink/plugins, and in a checkout.
    writePluginManifest(
      NodePath.join(binDir, "plugins", "ink-verify.ink-plugin.json"),
      "verify",
      "ink-verify",
    );
    const userPlugins = NodePath.join(home, ".ink", "plugins");
    writePluginManifest(NodePath.join(userPlugins, "ink-bom.ink-plugin.json"), "bom", "ink-bom");
    writePluginManifest(
      NodePath.join(userPlugins, "ink-drawings.ink-plugin.json"),
      "drawings",
      "ink-drawings",
    );
    writePluginManifest(
      NodePath.join(userPlugins, "custom.ink-plugin.json"),
      "my-sensor-lib",
      "my-sensor-lib",
    );
    const mwInk = NodePath.join(root, "miracleworks", "ink");
    NodeFS.mkdirSync(NodePath.join(mwInk, "catalog"), { recursive: true });
    writePluginManifest(
      NodePath.join(mwInk, "plugins", "step", "ink-step.ink-plugin.json"),
      "step",
      "ink-step",
    );
    writePluginManifest(
      NodePath.join(mwInk, "plugins", "buy", "ink-buy.ink-plugin.json"),
      "buy",
      "ink-buy",
    );
    const hwManifest = NodePath.join(mwInk, "plugins", "hw", "ink-hw.ink-plugin.json");
    writePluginManifest(hwManifest, "hw-contract", "hw-contract");
    const electronicsManifest = NodePath.join(
      mwInk,
      "electronics",
      "bin",
      "ink-electronics.ink-plugin.json",
    );
    writePluginManifest(electronicsManifest, "electronics", "ink-electronics", true, ["pcb"]);
    const customManifest = NodePath.join(userPlugins, "custom.ink-plugin.json");
    return { root, home, inkCli, mwInk, hwManifest, electronicsManifest, customManifest };
  };

  it("passes same-name plugins with independent commands to both shells and MCP in order", () => {
    const fx = makeUnifiedFixture({ unified: true });
    const first = NodePath.join(fx.root, "first.ink-plugin.json");
    const second = NodePath.join(fx.root, "second.ink-plugin.json");
    writePluginManifest(first, "tools", "one", true, ["one"]);
    writePluginManifest(second, "tools", "two", true, ["two"]);
    const env = { INK_PLUGINS: [first, second, fx.root].join(":") };
    const refresh = makeInkToolbeltRefresh(env);
    const input = {
      inkCli: fx.inkCli,
      inkEngineBin: fx.inkCli,
      projectDir: fx.mwInk,
      cwd: fx.root,
      homeDir: fx.home,
      platform: "linux",
    } as const;
    const resolved = refresh(input);
    const paths = [first, second, fx.customManifest, fx.hwManifest, fx.electronicsManifest];
    expect(resolved.pluginManifests).toEqual(paths);
    expect(env.INK_PLUGINS).toBe(paths.join(":"));
    expect(buildInkMcpServerEnv(resolved).find((v) => v.name === "INK_PLUGINS")?.value).toBe(
      env.INK_PLUGINS,
    );

    const third = NodePath.join(fx.root, "third.ink-plugin.json");
    writePluginManifest(third, "tools", "three", true, ["three"]);
    expect(refresh(input).pluginManifests.slice(0, 3)).toEqual([first, second, third]);
  });

  it("keeps a legacy electronics install from hiding the checkout's account-only plugin", () => {
    const fx = makeUnifiedFixture({ unified: true });
    const old = NodePath.join(fx.home, ".ink", "plugins", "ink-electronics.ink-plugin.json");
    writeExecutable(NodePath.join(NodePath.dirname(old), "ink-electronics"));
    NodeFS.writeFileSync(
      old,
      JSON.stringify({
        name: "electronics",
        version: "0.3.10",
        executable: "ink-electronics",
        commands: [{ name: "pcb" }],
      }),
    );
    const resolved = resolveInkToolbeltEnv({
      inkCli: fx.inkCli,
      inkEngineBin: fx.inkCli,
      projectDir: fx.mwInk,
      cwd: fx.root,
      homeDir: fx.home,
      platform: "linux",
      env: { PATH: "/usr/bin:/bin" },
    });
    expect(resolved.pluginManifests).not.toContain(old);
    expect(resolved.pluginManifests).toContain(fx.electronicsManifest);
    expect(
      buildInkMcpServerEnv(resolved).find((entry) => entry.name === "INK_PLUGINS")?.value,
    ).toBe(resolved.inkPlugins);
  });

  it("skips stale built-in mechanical manifests for a unified ink but keeps external plugins", () => {
    const fx = makeUnifiedFixture({ unified: true });
    const sibling = NodePath.join(
      NodePath.dirname(fx.inkCli),
      "plugins",
      "ink-print.ink-plugin.json",
    );
    writePluginManifest(sibling, "print", "addon", true, ["print", "custom"]);
    const resolved = resolveInkToolbeltEnv({
      inkCli: null,
      inkEngineBin: fx.inkCli,
      projectDir: fx.mwInk,
      cwd: fx.root,
      homeDir: fx.home,
      platform: "linux",
      env: { PATH: "/usr/bin:/bin", INK_BIN: fx.inkCli },
    });

    expect(resolved.runtimeMode).toBe("unified");
    expect(resolved.inkBin).toBe(fx.inkCli);
    expect(resolved.pluginManifests).toEqual([
      sibling,
      fx.customManifest,
      fx.hwManifest,
      fx.electronicsManifest,
    ]);
  });

  it("resolves executables beside auto-discovered manifests and keeps only plugins with new commands", () => {
    const fx = makeUnifiedFixture({ unified: true, builtins: ["catalog-query"] });
    const plugins = NodePath.join(fx.mwInk, "plugins", "bom");
    const missing = NodePath.join(plugins, "unbuilt.ink-plugin.json");
    writePluginManifest(missing, "unbuilt", "ink-extra", false, ["extra"]);
    writeExecutable(NodePath.join(NodePath.dirname(fx.inkCli), "ink-extra"));
    const bundled = NodePath.join(plugins, "legacy.ink-plugin.json");
    writePluginManifest(bundled, "legacy", "ink-bench", true, [
      "bench",
      "draw",
      "check",
      "flow",
      "topology",
      "solve",
      "effort",
      "share",
      "catalog-query",
      "inspect",
      "magnetics",
      "slicer",
      "print",
    ]);
    const mixed = NodePath.join(plugins, "ink-bom.ink-plugin.json");
    writePluginManifest(mixed, "bom", "ink-bom", true, ["bom", "custom"]);
    const { pluginManifests } = resolveInkToolbeltEnv({
      inkCli: fx.inkCli,
      inkEngineBin: fx.inkCli,
      projectDir: fx.mwInk,
      cwd: fx.root,
      homeDir: fx.home,
      platform: "linux",
      env: { PATH: "" },
    });
    expect(pluginManifests).not.toContain(missing);
    expect(pluginManifests).not.toContain(bundled);
    expect(pluginManifests).toContain(mixed);
  });

  it("treats INK_ENGINE_BIN=ink (or runtimeMode unified) as unified without a manifest", () => {
    const fx = makeUnifiedFixture(null);
    const viaEngineBin = resolveInkToolbeltEnv({
      inkCli: null,
      inkEngineBin: fx.inkCli,
      projectDir: fx.mwInk,
      cwd: fx.root,
      homeDir: fx.home,
      platform: "linux",
      env: { PATH: "/usr/bin:/bin" },
    });
    expect(viaEngineBin.runtimeMode).toBe("unified");
    expect(viaEngineBin.inkBin).toBe(fx.inkCli);
    expect(viaEngineBin.pluginManifests).toEqual([
      fx.customManifest,
      fx.hwManifest,
      fx.electronicsManifest,
    ]);

    // Explicit INK_PLUGINS entries are the user's choice and are always preserved.
    const explicitVerify = NodePath.join(fx.root, "bin", "plugins", "ink-verify.ink-plugin.json");
    const viaMode = resolveInkToolbeltEnv({
      inkCli: fx.inkCli,
      inkEngineBin: null,
      projectDir: fx.mwInk,
      cwd: fx.root,
      homeDir: fx.home,
      platform: "linux",
      runtimeMode: "unified",
      env: { PATH: "/usr/bin:/bin", INK_PLUGINS: explicitVerify },
    });
    expect(viaMode.runtimeMode).toBe("unified");
    expect(viaMode.pluginManifests).toEqual([
      explicitVerify,
      fx.customManifest,
      fx.hwManifest,
      fx.electronicsManifest,
    ]);
  });

  it("keeps legacy separate-mode discovery of standalone mechanical plugins unchanged", () => {
    const fx = makeUnifiedFixture({ unified: false });
    const engine = NodePath.join(fx.root, "bin", "ink-engine");
    writeExecutable(engine);
    const resolved = resolveInkToolbeltEnv({
      inkCli: fx.inkCli,
      inkEngineBin: engine,
      projectDir: fx.mwInk,
      cwd: fx.root,
      homeDir: fx.home,
      platform: "linux",
      env: { PATH: "/usr/bin:/bin" },
    });
    expect(resolved.runtimeMode).toBe("separate");
    expect(resolved.pluginManifests.map((m) => NodePath.basename(m))).toEqual([
      "ink-verify.ink-plugin.json",
      "custom.ink-plugin.json",
      "ink-bom.ink-plugin.json",
      "ink-drawings.ink-plugin.json",
      "ink-buy.ink-plugin.json",
      "ink-step.ink-plugin.json",
      "ink-hw.ink-plugin.json",
      "ink-electronics.ink-plugin.json",
    ]);
  });

  it("prefers an explicit guide, then the bundle and binary checkout over a stale home skill", () => {
    const root = makeTempDir();
    const homeDir = NodePath.join(root, "home");
    const inkCli = NodePath.join(root, "active", "ink", "target", "release", "ink");
    writeExecutable(inkCli);
    const writeSkill = (...segments: string[]) => {
      const file = NodePath.join(...segments, "SKILL.md");
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
      NodeFS.writeFileSync(file, "guide");
      return file;
    };
    const repoSkill = ["plugins", "agent", "skills", "ink"];
    const stale = writeSkill(homeDir, ".ink");
    const active = writeSkill(root, "active", "ink", ...repoSkill);
    const cwd = NodePath.join(root, "other", "ink");
    writeSkill(cwd, ...repoSkill);
    const input = {
      inkCli,
      inkEngineBin: null,
      projectDir: cwd,
      cwd,
      homeDir,
      platform: "linux",
    } as const;
    const env: NodeJS.ProcessEnv = {};
    const refresh = makeInkToolbeltRefresh(env);
    expect(refresh(input).skillPath).toBe(active);
    const bundled = writeSkill(NodePath.dirname(inkCli), "..", "skills", "ink");
    expect(refresh(input).skillPath).toBe(bundled);
    expect(env.INK_SKILL_PATH).toBe(bundled);
    env.INK_SKILL_PATH = stale;
    expect(refresh(input).skillPath).toBe(stale);
    expect(refresh(input).skillPath).toBe(stale);
  });

  it("prepends ink CLI dir to PATH, discovers catalog, installed plugins, and SKILL.md", () => {
    const root = makeTempDir("ink-toolbelt-");
    const home = NodePath.join(root, "home");
    const binDir = NodePath.join(root, "bin");
    const inkCli = NodePath.join(binDir, "ink");
    const inkEngine = NodePath.join(binDir, "ink-engine");
    writeExecutable(inkCli);
    writeExecutable(inkEngine);

    const mwInk = NodePath.join(root, "miracleworks", "ink");
    const catalogDir = NodePath.join(mwInk, "catalog");
    const projectDir = NodePath.join(catalogDir, "assemblies", "gimbal");
    NodeFS.mkdirSync(projectDir, { recursive: true });

    const skillFile = NodePath.join(mwInk, "plugins", "agent", "skills", "ink", "SKILL.md");
    NodeFS.mkdirSync(NodePath.dirname(skillFile), { recursive: true });
    NodeFS.writeFileSync(skillFile, "# Ink Skill\n", "utf8");

    // Installed plugin under ~/.ink/plugins with working executable
    const userPlugins = NodePath.join(home, ".ink", "plugins");
    const bomExec = NodePath.join(userPlugins, "bom", "bin", "ink-bom");
    writeExecutable(bomExec);
    const bomManifest = NodePath.join(userPlugins, "ink-bom.ink-plugin.json");
    NodeFS.writeFileSync(
      bomManifest,
      JSON.stringify({ name: "bom", executable: "bom/bin/ink-bom" }),
      "utf8",
    );

    // Graduated checkout plugin with working executable (should be picked up)
    const hwDir = NodePath.join(mwInk, "plugins", "hw");
    writeExecutable(NodePath.join(hwDir, "bin", "hw-contract"));
    const hwManifest = NodePath.join(hwDir, "ink-hw.ink-plugin.json");
    NodeFS.writeFileSync(
      hwManifest,
      JSON.stringify({ name: "hw-contract", executable: "bin/hw-contract" }),
      "utf8",
    );

    // Unbuilt checkout plugin whose executable is missing (must be skipped)
    const stepDir = NodePath.join(mwInk, "plugins", "step");
    NodeFS.mkdirSync(stepDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(stepDir, "ink-step.ink-plugin.json"),
      JSON.stringify({ name: "step", executable: "step/bin/ink-step" }),
      "utf8",
    );

    // Duplicate bom manifest in checkout (installed ~/.ink/plugins version must win)
    const checkoutBomDir = NodePath.join(mwInk, "plugins", "bom");
    writeExecutable(NodePath.join(checkoutBomDir, "ink-bom"));
    NodeFS.writeFileSync(
      NodePath.join(checkoutBomDir, "ink-bom.ink-plugin.json"),
      JSON.stringify({ name: "bom", executable: "ink-bom" }),
      "utf8",
    );

    const resolved = resolveInkToolbeltEnv({
      inkCli,
      inkEngineBin: inkEngine,
      projectDir,
      cwd: root,
      homeDir: home,
      platform: NodePath.sep === "\\" ? "win32" : "linux",
      env: { PATH: "/usr/bin:/bin" },
    });

    expect(resolved.inkBin).toBe(inkCli);
    expect(resolved.path.split(NodePath.delimiter)[0]).toBe(binDir);
    expect(resolved.inkPath).toBe(catalogDir);
    expect(resolved.pluginManifests).toEqual([bomManifest, hwManifest]);
    expect(resolved.skillPath).toBe(skillFile);
    expect(resolved.runtimeMode).toBe("separate");

    const targetEnv: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    applyInkToolbeltToProcessEnv(resolved, targetEnv);
    expect(targetEnv.INK_BIN).toBe(inkCli);
    expect(targetEnv.INK_PATH).toBe(catalogDir);
    expect(targetEnv.INK_PLUGINS).toBe([bomManifest, hwManifest].join(NodePath.delimiter));
    expect(targetEnv.INK_SKILL_PATH).toBe(skillFile);
    expect(targetEnv.INK_BUILDER_ALTITUDE).toBe("adaptive");

    const mcpEnv = buildInkMcpServerEnv(resolved);
    expect(mcpEnv.map((e) => e.name)).toEqual([
      "PATH",
      "INK_BIN",
      "INK_PATH",
      "INK_PLUGINS",
      "INK_SKILL_PATH",
      "INK_BUILDER_ALTITUDE",
    ]);
  });

  it("reads builder_altitude from bench.json, honors INK_BUILDER_ALTITUDE override, and syncs live updates", () => {
    const root = makeTempDir("ink-toolbelt-altitude-");
    const home = NodePath.join(root, "home");
    const benchFile = NodePath.join(home, ".ink", "bench.json");
    NodeFS.mkdirSync(NodePath.dirname(benchFile), { recursive: true });
    NodeFS.writeFileSync(
      benchFile,
      JSON.stringify({ schema_version: "1.0.0", builder_altitude: "guided", items: [] }),
      "utf8",
    );

    const fromBench = resolveInkToolbeltEnv({
      inkCli: null,
      inkEngineBin: null,
      projectDir: root,
      cwd: root,
      homeDir: home,
      platform: NodePath.sep === "\\" ? "win32" : "linux",
      env: { PATH: "/usr/bin" },
    });
    expect(fromBench.builderAltitude).toBe("guided");

    const fromEnv = resolveInkToolbeltEnv({
      inkCli: null,
      inkEngineBin: null,
      projectDir: root,
      cwd: root,
      homeDir: home,
      platform: NodePath.sep === "\\" ? "win32" : "linux",
      env: { PATH: "/usr/bin", INK_BUILDER_ALTITUDE: "direct" },
    });
    expect(fromEnv.builderAltitude).toBe("direct");

    const targetEnv: NodeJS.ProcessEnv = {};
    syncInkBuilderAltitudeEnv("direct", targetEnv);
    expect(targetEnv.INK_BUILDER_ALTITUDE).toBe("direct");
  });

  it("preserves explicit user env overrides for INK_PATH and INK_SKILL_PATH", () => {
    const root = makeTempDir("ink-toolbelt-override-");
    const customCatalog = NodePath.join(root, "my-catalog");
    NodeFS.mkdirSync(customCatalog, { recursive: true });
    const customSkill = NodePath.join(root, "MY_SKILL.md");
    NodeFS.writeFileSync(customSkill, "# Custom\n", "utf8");

    const resolved = resolveInkToolbeltEnv({
      inkCli: null,
      inkEngineBin: null,
      projectDir: root,
      cwd: root,
      homeDir: NodePath.join(root, "empty-home"),
      platform: NodePath.sep === "\\" ? "win32" : "linux",
      env: {
        PATH: "/usr/bin",
        INK_PATH: customCatalog,
        INK_SKILL_PATH: customSkill,
      },
    });

    expect(resolved.inkPath).toBe(customCatalog);
    expect(resolved.skillPath).toBe(customSkill);
  });

  it("resolves Windows .exe binaries and bare sibling plugin executables in paths with spaces", () => {
    const root = makeTempDir("ink-toolbelt-win-");
    const home = NodePath.join(root, "Users", "Will Smith");
    const installDir = NodePath.join(root, "Program Files", "Ink Build Portable", "bin");
    const pluginsDir = NodePath.join(installDir, "plugins");
    NodeFS.mkdirSync(pluginsDir, { recursive: true });
    NodeFS.mkdirSync(home, { recursive: true });

    const inkExe = NodePath.join(installDir, "ink.exe");
    const engineExe = NodePath.join(installDir, "ink-engine.exe");
    const bomExe = NodePath.join(pluginsDir, "ink-bom.exe");
    const verifyExe = NodePath.join(pluginsDir, "verify", "bin", "ink-verify.exe");
    writeExecutable(inkExe, "MZ");
    writeExecutable(engineExe, "MZ");
    writeExecutable(bomExe, "MZ");
    writeExecutable(verifyExe, "MZ");

    const bomManifest = NodePath.join(pluginsDir, "ink-bom.ink-plugin.json");
    NodeFS.writeFileSync(
      bomManifest,
      JSON.stringify({ name: "bom", executable: "ink-bom" }),
      "utf8",
    );
    const verifyManifest = NodePath.join(pluginsDir, "ink-verify.ink-plugin.json");
    NodeFS.writeFileSync(
      verifyManifest,
      JSON.stringify({ name: "verify", executable: "verify\\bin\\ink-verify" }),
      "utf8",
    );

    const resolved = resolveInkToolbeltEnv({
      inkCli: null,
      inkEngineBin: `"${NodePath.join(installDir, "ink-engine")}"`,
      projectDir: root,
      cwd: root,
      homeDir: home,
      platform: "win32",
      env: {
        Path: `"${installDir}"`,
        INK_BIN: `"${NodePath.join(installDir, "ink")}"`,
      },
    });

    expect(resolved.inkBin).toBe(inkExe);
    expect(resolved.pluginManifests).toEqual([bomManifest, verifyManifest]);
  });

  it("sets RAYON_NUM_THREADS on MCP server env for low-core hosts unless user configured it", () => {
    const baseToolbelt = {
      path: "/bin",
      inkBin: "/bin/ink",
      inkPath: null,
      inkPlugins: null,
      skillPath: null,
      builderAltitude: "adaptive" as const,
      pluginManifests: [],
    };
    expect(
      buildInkMcpServerEnv(baseToolbelt, { baseEnv: {}, logicalCores: 4 }).find(
        (e) => e.name === "RAYON_NUM_THREADS",
      ),
    ).toEqual({ name: "RAYON_NUM_THREADS", value: "3", sensitive: false });
    expect(
      buildInkMcpServerEnv(baseToolbelt, {
        baseEnv: { RAYON_NUM_THREADS: "2" },
        logicalCores: 4,
      }).find((e) => e.name === "RAYON_NUM_THREADS"),
    ).toBeUndefined();
    expect(
      buildInkMcpServerEnv(baseToolbelt, { baseEnv: {}, logicalCores: 16 }).find(
        (e) => e.name === "RAYON_NUM_THREADS",
      ),
    ).toBeUndefined();
  });
});
