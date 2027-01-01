// oxlint-disable effecttsgo/node-builtin-import -- Uses temp homes to test ~/.ink Shop Profile persistence.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { vi } from "vite-plus/test";
import {
  formatShopProfileSnapshot,
  frozenShopProfileSnapshot,
  parseShopMarkdown,
  renderShopMarkdown,
} from "@t3tools/provider-core/server/inkShopProfile";

import {
  BenchValidationError,
  applyShopProfileAction,
  buildShopProfileResponsePayload,
  makeShopProfileHttpHandler,
  readActiveShopProfile,
  readSourcingRegion,
  resolveBenchPath,
  withSourcingRegion,
} from "./benchStore.ts";
import { createTempDirTracker } from "./testHelpers.ts";

const { makeTempDir, cleanup } = createTempDirTracker("ink-shop-");
afterEach(cleanup);

const read = (path: string) => NodeFS.readFileSync(path, "utf8");

function tempHome() {
  const homeDir = makeTempDir("ink-shop-home-");
  return { homeDir, env: {}, ink: NodePath.join(homeDir, ".ink") };
}

describe("Shop Profile Markdown", () => {
  it("round-trips the 3-key frontmatter and tolerates multi-line YAML lists", () => {
    const parsed = parseShopMarkdown(
      [
        "---",
        'name: "Bob\'s #1 Shop"',
        "altitude: Direct # comment",
        "capabilities:",
        "  - Laser",
        "  - laser",
        "  - bead-blaster",
        "  - not a tag",
        "---",
        "",
        "## Machines & Capabilities",
        "- xTool P2S",
        "",
      ].join("\n"),
      "bob",
    );
    expect(parsed).toEqual({
      id: "bob",
      name: "Bob's #1 Shop",
      altitude: "direct",
      capabilities: ["laser", "bead-blaster"],
      body: "## Machines & Capabilities\n- xTool P2S",
    });
    const rendered = renderShopMarkdown(parsed);
    expect(rendered).toBe(
      '---\nname: "Bob\'s #1 Shop"\naltitude: direct\ncapabilities: [laser, bead-blaster]\n---\n\n## Machines & Capabilities\n- xTool P2S\n',
    );
    expect(parseShopMarkdown(rendered, "bob")).toEqual(parsed);
    expect(parseShopMarkdown("just notes", "x")).toMatchObject({
      name: "My Shop",
      body: "just notes",
    });
  });

  it("returns an in-memory default without writing when nothing exists", () => {
    const { homeDir, env, ink } = tempHome();
    const active = readActiveShopProfile({ homeDir, env });
    expect(active.source).toBe("none");
    expect(active.profile).toEqual({
      id: "default",
      name: "My Shop",
      altitude: "adaptive",
      capabilities: [],
      body: "",
    });
    expect(NodeFS.existsSync(ink)).toBe(false);
  });

  it("auto-migrates ~/.ink/bench.json once, keeping the JSON as a backup", () => {
    const { homeDir, env, ink } = tempHome();
    NodeFS.mkdirSync(ink, { recursive: true });
    const benchJson = JSON.stringify({
      schema_version: "1.0.0",
      builder_altitude: "guided",
      items: [
        { id: "x1c", name: "Bambu Lab X1C", category: "printer", summary: "0.4 mm nozzle" },
        { id: "p2s", name: "xTool P2S laser", category: "laser-cutter" },
        { id: "m3", name: "M3 SHCS kit", category: "fasteners" },
        { id: "kit", name: "Hex key set", category: "tool" },
      ],
    });
    NodeFS.writeFileSync(NodePath.join(ink, "bench.json"), benchJson);

    const active = readActiveShopProfile({ homeDir, env });
    expect(active.path).toBe(NodePath.join(ink, "profiles", "default.md"));
    expect(read(NodePath.join(ink, "active-profile"))).toBe("default\n");
    expect(read(NodePath.join(ink, "bench.json"))).toBe(benchJson);
    expect(read(active.path)).toBe(
      [
        "---",
        "name: My Shop",
        "altitude: guided",
        "capabilities: [3d-printer, laser, hand-tools]",
        "---",
        "",
        "## Machines & Capabilities",
        "- Bambu Lab X1C: 0.4 mm nozzle",
        "- xTool P2S laser",
        "- Hex key set",
        "",
        "## On-Hand Stock & Hardware",
        "- M3 SHCS kit",
        "",
      ].join("\n"),
    );
    // Later edits to bench.json no longer matter: the Markdown profile is the source of truth.
    NodeFS.writeFileSync(NodePath.join(ink, "bench.json"), "{}");
    expect(readActiveShopProfile({ homeDir, env }).profile.altitude).toBe("guided");
  });

  it("resolves INK_SHOP_PROFILE, then INK_BENCH, then the project override, then the active profile", () => {
    const { homeDir, ink } = tempHome();
    applyShopProfileAction({ action: "create", presetId: "home-maker" }, { homeDir, env: {} });
    applyShopProfileAction({ action: "create", presetId: "frc-team" }, { homeDir, env: {} });
    const project = makeTempDir("ink-shop-project-");
    NodeFS.mkdirSync(NodePath.join(project, ".ink"));
    NodeFS.writeFileSync(NodePath.join(project, ".ink", "shop.md"), "---\nname: Lab\n---\n");
    const explicit = NodePath.join(project, "elsewhere.md");
    NodeFS.writeFileSync(explicit, "---\nname: Elsewhere\n---\n");
    const legacy = NodePath.join(project, "bench.json");
    NodeFS.writeFileSync(legacy, JSON.stringify({ builder_altitude: "direct", items: [] }));

    const name = (env: Record<string, string>, projectRoot: string | null = project) =>
      readActiveShopProfile({ homeDir, env, projectRoot }).profile.name;
    expect(name({ INK_SHOP_PROFILE: explicit, INK_BENCH: legacy })).toBe("Elsewhere");
    expect(name({ INK_SHOP_PROFILE: "home-maker" })).toBe("Home Maker");
    expect(readActiveShopProfile({ homeDir, env: { INK_BENCH: legacy } }).profile.altitude).toBe(
      "direct",
    );
    expect(name({})).toBe("Lab");
    expect(name({}, null)).toBe("FRC Robotics Team");
    expect(read(NodePath.join(ink, "active-profile"))).toBe("frc-team\n");

    const payload = buildShopProfileResponsePayload({ homeDir, env: {}, projectRoot: project });
    expect(payload).toMatchObject({
      activeId: "frc-team",
      source: "project",
      projectOverridePath: NodePath.join(project, ".ink", "shop.md"),
      profile: { id: "project", name: "Lab" },
    });
    expect(payload.profiles.map((p) => p.id)).toEqual(["frc-team", "home-maker"]);
    expect(payload.presets.map((p) => p.id)).toEqual([
      "home-maker",
      "makerspace",
      "frc-team",
      "machine-shop",
    ]);
  });

  it.effect("accepts only one of two HTTP saves based on the same snapshot", () =>
    Effect.gen(function* () {
      const location = tempHome();
      vi.stubEnv("INK_BUILDER_ALTITUDE", "adaptive");
      const handler = makeShopProfileHttpHandler({
        authorize: () => Effect.succeed(null),
        resolveProjectRoot: () => Effect.succeed(null),
        location,
      });
      const request = Effect.fnUntraced(function* (save?: object) {
        const req = new Request(
          "http://localhost/api/ink/shop-profile",
          save && {
            method: "POST",
            body: JSON.stringify({ action: "save", ...save }),
          },
        );
        const response = yield* handler.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(req),
          ),
        );
        const body = yield* Effect.promise(() => HttpServerResponse.toWeb(response).json());
        return { status: response.status, body: body as Record<string, unknown> };
      });
      try {
        const { version } = (yield* request()).body;
        const saves = yield* Effect.forEach(
          ["Lathe", "Mill"],
          (name) => request({ name, expectedVersion: version }),
          { concurrency: 2 },
        );
        expect(saves.map((r) => r.status).toSorted()).toEqual([200, 409]);
        const winner = saves.find((r) => r.status === 200)!.body;
        const conflict = saves.find((r) => r.status === 409)!.body;
        expect(winner.version).toBeTypeOf("string");
        expect(winner.version).not.toBe(version);
        expect(conflict.current).toEqual(winner);
        expect((yield* request()).body).toEqual(winner);
        expect((yield* request({ name: "Legacy" })).status).toBe(200);
        expect((yield* request({ name: "Stale", expectedVersion: winner.version })).status).toBe(
          409,
        );
        expect(readActiveShopProfile(location).profile.name).toBe("Legacy");
      } finally {
        vi.unstubAllEnvs();
      }
    }),
  );

  it("saves, switches, remembers, and deletes profiles through the POST actions", () => {
    const { homeDir, env, ink } = tempHome();
    const location = { homeDir, env };
    applyShopProfileAction({ action: "create", name: "Home Garage" }, location);
    applyShopProfileAction({ action: "create", presetId: "makerspace" }, location);
    expect(buildShopProfileResponsePayload(location).activeId).toBe("makerspace");

    applyShopProfileAction({ action: "switch", id: "home-garage" }, location);
    applyShopProfileAction(
      {
        action: "save",
        name: "Home Garage",
        altitude: "direct",
        capabilities: ["3d-printer", "Hand-Tools", "3d-printer"],
        body: "## Machines & Capabilities\n- Bambu X1C\n\n## Make / Buy Notes\n- Print brackets",
      },
      location,
    );
    applyShopProfileAction(
      { action: "remember", note: "Prusa MK4S, 0.6 mm nozzle", section: "machines & capabilities" },
      location,
    );
    applyShopProfileAction(
      {
        action: "remember",
        note: "Prefer SendCutSend for metal",
        section: "Preferred Vendors & Shipping",
        addCapabilities: ["laser"],
        removeCapabilities: ["hand-tools"],
      },
      location,
    );
    expect(read(NodePath.join(ink, "profiles", "home-garage.md"))).toBe(
      [
        "---",
        "name: Home Garage",
        "altitude: direct",
        "capabilities: [3d-printer, laser]",
        "---",
        "",
        "## Machines & Capabilities",
        "- Bambu X1C",
        "- Prusa MK4S, 0.6 mm nozzle",
        "",
        "## Make / Buy Notes",
        "- Print brackets",
        "",
        "## Preferred Vendors & Shipping",
        "- Prefer SendCutSend for metal",
        "",
      ].join("\n"),
    );

    expect(() => applyShopProfileAction({ action: "save", altitude: "turbo" }, location)).toThrow(
      BenchValidationError,
    );
    expect(() => applyShopProfileAction({ action: "remember" }, location)).toThrow(
      "Nothing to remember",
    );
    applyShopProfileAction({ action: "delete", id: "home-garage" }, location);
    expect(read(NodePath.join(ink, "active-profile"))).toBe("makerspace\n");
    expect(() => applyShopProfileAction({ action: "delete", id: "makerspace" }, location)).toThrow(
      "Keep at least one Shop Profile",
    );
  });

  it("keeps the sourcing region as one body bullet that Settings edits apart from memory", () => {
    const { homeDir, env, ink } = tempHome();
    const location = { homeDir, env };
    const file = NodePath.join(ink, "profiles", "shop.md");
    const memory = "## Machines & Capabilities\n- Bambu X1C";
    applyShopProfileAction({ action: "create", name: "Shop", id: "shop" }, location);
    applyShopProfileAction({ action: "save", body: memory }, location);
    // An existing profile has no region: it reads as any, and nothing is written for it.
    expect(buildShopProfileResponsePayload(location).profile).toMatchObject({
      body: memory,
      sourcingRegion: "any",
    });
    expect(read(file)).not.toContain("Sourcing region");

    applyShopProfileAction({ action: "save", sourcingRegion: "eu" }, location);
    expect(read(file)).toContain(`---\n\n- Sourcing region: Europe\n\n${memory}\n`);
    expect(buildShopProfileResponsePayload(location).profile).toMatchObject({
      body: memory,
      sourcingRegion: "eu",
    });

    // Memory edits from Settings arrive without the bullet and keep the region.
    applyShopProfileAction({ action: "save", body: `${memory}\n- Prusa MK4S` }, location);
    expect(readSourcingRegion(readActiveShopProfile(location).profile.body)).toBe("eu");
    // `ink shop remember` rewrites the whole body; the bullet rides along.
    applyShopProfileAction({ action: "remember", note: "Laser", section: "Notes" }, location);
    expect(buildShopProfileResponsePayload(location).profile).toMatchObject({
      body: `${memory}\n- Prusa MK4S\n\n## Notes\n- Laser`,
      sourcingRegion: "eu",
    });

    // An agent remembering a new region updates it rather than losing the note.
    applyShopProfileAction(
      { action: "remember", note: "Sourcing region: United States", section: "Notes" },
      location,
    );
    expect(buildShopProfileResponsePayload(location).profile).toMatchObject({
      body: `${memory}\n- Prusa MK4S\n\n## Notes\n- Laser`,
      sourcingRegion: "us",
    });
    expect(read(file).match(/Sourcing region/g)).toHaveLength(1);

    applyShopProfileAction({ action: "save", sourcingRegion: "any" }, location);
    expect(read(file)).not.toContain("Sourcing region");
    expect(read(file)).toContain(`---\n\n${memory}\n- Prusa MK4S`);
    expect(() =>
      applyShopProfileAction({ action: "save", sourcingRegion: "mars" }, location),
    ).toThrow(BenchValidationError);
  });

  it("reads hand-written region bullets and replaces them in place", () => {
    const body =
      "## Preferred Vendors & Shipping\n- McMaster-Carr\n* sourcing region: USA\n- DigiKey";
    expect(readSourcingRegion(body)).toBe("us");
    expect(readSourcingRegion("- Sourcing region: China")).toBe("asia");
    expect(readSourcingRegion("- Sourcing region: Asia / China")).toBe("asia");
    // An unknown region is ordinary memory text, not a setting.
    expect(readSourcingRegion("- Sourcing region: Mars")).toBe("any");
    expect(withSourcingRegion("- Sourcing region: Mars", "any")).toBe("- Sourcing region: Mars");
    expect(withSourcingRegion(body, "asia")).toBe(
      "## Preferred Vendors & Shipping\n- McMaster-Carr\n- Sourcing region: Asia / China\n- DigiKey",
    );
    expect(withSourcingRegion(body, "any")).toBe(
      "## Preferred Vendors & Shipping\n- McMaster-Carr\n- DigiKey",
    );
    expect(withSourcingRegion("", "us")).toBe("- Sourcing region: United States");
    expect(withSourcingRegion("- Sourcing region: Europe\n\n## Notes", "any")).toBe("## Notes");
  });

  it("applies a preset's tone only to the first profile", () => {
    const { homeDir, env } = tempHome();
    const location = { homeDir, env };
    applyShopProfileAction({ action: "create", presetId: "frc-team" }, location);
    expect(readActiveShopProfile(location).profile.altitude).toBe("direct");
    applyShopProfileAction({ action: "save", altitude: "guided" }, location);
    applyShopProfileAction({ action: "create", presetId: "machine-shop" }, location);
    expect(readActiveShopProfile(location).profile).toMatchObject({
      name: "Machine Shop / Pro",
      altitude: "guided",
    });
  });

  it("formats a deterministic, byte-capped snapshot frozen per session", () => {
    const profile = parseShopMarkdown(
      "---\nname: Garage\ncapabilities: [3d-printer]\n---\n\n- Bambu X1C",
      "garage",
    );
    const snapshot = formatShopProfileSnapshot(profile);
    expect(snapshot).toBe(formatShopProfileSnapshot(profile));
    expect(snapshot.startsWith("## Active Shop Profile (frozen at session start)\n")).toBe(true);
    expect(snapshot).toContain("In-house: 3d-printer.");
    expect(snapshot.endsWith("- Bambu X1C")).toBe(true);

    const huge = {
      ...profile,
      body: Array.from({ length: 400 }, (_, i) => `- ✂️ item ${i}`).join("\n"),
    };
    const capped = formatShopProfileSnapshot(huge);
    expect(Buffer.byteLength(capped, "utf8")).toBeLessThanOrEqual(2_400);
    expect(capped.endsWith("…(truncated)")).toBe(true);

    const { homeDir, env } = tempHome();
    expect(frozenShopProfileSnapshot("shop-test-empty", { homeDir, env })).toBe("");
    applyShopProfileAction({ action: "create", presetId: "home-maker" }, { homeDir, env });
    const first = frozenShopProfileSnapshot("shop-test-session", { homeDir, env });
    expect(first).toContain("Home Maker");
    applyShopProfileAction({ action: "save", name: "Renamed" }, { homeDir, env });
    expect(frozenShopProfileSnapshot("shop-test-session", { homeDir, env })).toBe(first);
    expect(frozenShopProfileSnapshot("shop-test-empty", { homeDir, env })).toBe("");
  });

  it("lets a project override pick the bench path, and an explicit profile beat both", () => {
    const { homeDir, env } = tempHome();
    applyShopProfileAction({ action: "create", name: "Bench" }, { homeDir, env });
    const projectRoot = makeTempDir("ink-shop-project-");
    const globalPath = resolveBenchPath({ homeDir, env, projectRoot });
    expect(globalPath).toBe(NodePath.join(homeDir, ".ink", "profiles", "bench.md"));

    const projectPath = NodePath.join(projectRoot, ".ink", "shop.md");
    NodeFS.mkdirSync(NodePath.dirname(projectPath), { recursive: true });
    NodeFS.writeFileSync(projectPath, "- M3 screws\n");
    expect(resolveBenchPath({ homeDir, env, projectRoot })).toBe(projectPath);
    expect(resolveBenchPath({ homeDir, env })).toBe(globalPath);

    const explicit = { ...env, INK_SHOP_PROFILE: NodePath.join(homeDir, "chosen.md") };
    expect(resolveBenchPath({ homeDir, env: explicit, projectRoot })).toBe(
      NodePath.join(homeDir, "chosen.md"),
    );
  });
});
