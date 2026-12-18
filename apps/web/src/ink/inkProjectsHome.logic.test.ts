import { describe, expect, it } from "vite-plus/test";

import {
  abbreviateHome,
  EMPTY_LOADED_VIEWPORT_SCENE,
  engineStateBelongsToProject,
  findHomeProjects,
  gridFocusTarget,
  hasRenderableScene,
  isLoadedSceneForProject,
  isPathInside,
  isSettledEmptyProject,
  isSamePath,
  joinPath,
  mergeHomeProjects,
  modelThumbnailUrl,
  parseDiscoveredProjects,
  parseProjectSummaries,
  parseStarterExamples,
  projectActivityMs,
  projectFolderName,
  relativeAge,
  resolveInkStageSession,
  resolveProjectSceneVisibility,
  scopeCatalogToProject,
  showsAppSidebar,
  unopenedExamples,
} from "./inkProjectsHome.logic";

describe("project paths", () => {
  it("matches normalized starter paths and equivalent catalog assemblies only", () => {
    const examples = [
      "/bundle/catalog/assemblies/arm",
      "c:/examples/jig",
      "/catalog/assemblies/cam",
      "/bundle/catalog/assemblies/cam/",
      "/examples/slider",
    ].map((dirPath) => ({
      id: dirPath,
      name: dirPath,
      description: null,
      dirPath,
      modelPath: dirPath + "/model.ink",
    }));
    expect(
      unopenedExamples(examples, [
        { root: "/source/catalog/assemblies/arm/" },
        { root: "C:\\examples\\jig\\" },
        { root: "/projects/cam" },
        { root: "/links/slider", summary: { canonicalRoot: "/examples/slider/" } },
      ]),
    ).toEqual([examples[2]]);
  });

  it("knows what lies inside a project, whatever the separators", () => {
    expect(isPathInside("/p/robot", "/p/robot/demo.ink")).toBe(true);
    expect(isPathInside("/p/robot/", "/p/robot")).toBe(true);
    expect(isPathInside("/p/robot", "/p/robot-2/demo.ink")).toBe(false);
    expect(isPathInside("C:\\p\\robot", "c:/p/robot/arm/arm.ink")).toBe(true);
    expect(isSamePath("C:\\p\\a.ink", "c:/p/a.ink")).toBe(true);
    expect(isSamePath(null, "/a")).toBe(false);
  });

  it("keeps only the active project's models in the Model menu", () => {
    const catalog = [
      { name: "robot", path: "/p/robot/robot.ink" },
      {
        name: "Pan-tilt gimbal",
        path: "/mw/catalog/assemblies/pan-tilt-gimbal/pan-tilt-gimbal.ink",
      },
      { name: "intake", path: "/p/robot/intake/intake.ink" },
    ];
    expect(scopeCatalogToProject(catalog, "/p/robot").map((entry) => entry.name)).toEqual([
      "robot",
      "intake",
    ]);
    expect(scopeCatalogToProject(catalog, "/p/empty")).toEqual([]);
    expect(scopeCatalogToProject(catalog, null)).toBe(catalog);
  });

  it("previews the folder the server will create", () => {
    expect(projectFolderName("FRC 2026 Robot")).toBe("frc-2026-robot");
    expect(projectFolderName("Café / Gimbal!!")).toBe("cafe-gimbal");
    expect(projectFolderName("nul")).toBe("nul-project");
    expect(projectFolderName("  ")).toBeNull();
    expect(abbreviateHome(joinPath("/home/me/Projects", "frc-2026-robot"), "/home/me")).toBe(
      "~/Projects/frc-2026-robot",
    );
    expect(abbreviateHome("/srv/robot", "/home/me")).toBe("/srv/robot");
    expect(joinPath("C:\\Users\\me\\Projects\\", "robot")).toBe("C:\\Users\\me\\Projects\\robot");
  });
});

describe("card metadata", () => {
  it("dates a project by its newest file or thread", () => {
    expect(projectActivityMs({ lastModifiedMs: 1_000 }, ["1970-01-01T00:00:05.000Z"])).toBe(5_000);
    expect(projectActivityMs({ lastModifiedMs: 9_000 }, ["garbage"])).toBe(9_000);
    expect(projectActivityMs(null, [])).toBeNull();
  });

  it("rounds an age down to its largest whole unit", () => {
    const now = Date.UTC(2026, 11, 8);
    const ago = (seconds: number) => relativeAge(now - seconds * 1000, now);
    expect(ago(30)).toEqual({ kind: "just-now" });
    expect(ago(90)).toEqual({ kind: "ago", value: 1, unit: "minute" });
    expect(ago(2 * 3600 + 5)).toEqual({ kind: "ago", value: 2, unit: "hour" });
    expect(ago(3 * 86400)).toEqual({ kind: "ago", value: 3, unit: "day" });
    expect(ago(15 * 86400)).toEqual({ kind: "ago", value: 2, unit: "week" });
    expect(ago(65 * 86400)).toEqual({ kind: "ago", value: 2, unit: "month" });
    expect(ago(800 * 86400)).toEqual({ kind: "ago", value: 2, unit: "year" });
    expect(relativeAge(now + 5000, now)).toEqual({ kind: "just-now" });
  });

  it("encodes the model path into the thumbnail URL", () => {
    expect(modelThumbnailUrl("/p/my robot/demo.ink")).toBe(
      "/api/ink/model-thumbnail?path=%2Fp%2Fmy%20robot%2Fdemo.ink",
    );
  });
});

describe("server answers", () => {
  it("reads project summaries and drops malformed rows", () => {
    expect(
      parseProjectSummaries({
        projects: [
          {
            root: "/p/robot",
            exists: true,
            primaryModelPath: "/p/robot/robot.ink",
            primaryModelName: "robot",
            modelCount: 3,
            lastModifiedMs: 42,
          },
          { root: 5 },
        ],
      }),
    ).toEqual([
      {
        root: "/p/robot",
        exists: true,
        primaryModelPath: "/p/robot/robot.ink",
        primaryModelName: "robot",
        modelCount: 3,
        lastModifiedMs: 42,
      },
    ]);
    expect(parseProjectSummaries(null)).toEqual([]);
  });

  it("reads starter examples and drops malformed rows", () => {
    expect(
      parseStarterExamples({
        examples: [
          { id: "corexy", name: "CoreXY gantry", modelPath: "/c/demo.ink", dirPath: "/c" },
          { id: "broken", name: "Broken" },
        ],
      }),
    ).toEqual([
      {
        id: "corexy",
        name: "CoreXY gantry",
        description: null,
        modelPath: "/c/demo.ink",
        dirPath: "/c",
      },
    ]);
  });

  it("reads discovered managed projects and merges them without duplicates or archived ghosts", () => {
    const parsed = parseDiscoveredProjects({
      managedDir: "/home/me/.ink-build/projects",
      projects: [
        {
          root: "/home/me/.ink-build/projects/rover",
          canonicalRoot: "/real/projects/rover",
          exists: true,
          title: "Rover",
          managed: true,
          hasGit: true,
          primaryModelPath: "/home/me/.ink-build/projects/rover/demo.ink",
          primaryModelName: "demo",
          modelCount: 1,
          lastModifiedMs: 5_000,
        },
        {
          root: "/home/me/.ink-build/projects/new-arm",
          canonicalRoot: "/real/projects/new-arm",
          exists: true,
          title: "New Arm",
          managed: true,
          hasGit: true,
          primaryModelPath: "/home/me/.ink-build/projects/new-arm/arm.ink",
          primaryModelName: "arm",
          modelCount: 2,
          lastModifiedMs: 9_000,
        },
        {
          root: "/home/me/.ink-build/projects/archived-bot",
          canonicalRoot: "/real/projects/archived-bot",
          exists: true,
          title: "Archived Bot",
          managed: true,
          hasGit: true,
          primaryModelPath: null,
          primaryModelName: null,
          modelCount: 0,
          lastModifiedMs: 8_000,
        },
        { root: "/missing", title: "Gone", exists: false },
      ],
    });
    expect(parsed.managedDir).toBe("/home/me/.ink-build/projects");
    expect(parsed.projects).toHaveLength(3);

    const merged = mergeHomeProjects({
      registered: [
        {
          key: "env:p1",
          project: { id: "p1" },
          root: "/symlink/rover/",
          title: "My Custom Rover",
          summary: {
            root: "/symlink/rover/",
            canonicalRoot: "/real/projects/rover",
            exists: true,
            primaryModelPath: "/symlink/rover/demo.ink",
            primaryModelName: "demo",
            modelCount: 1,
            lastModifiedMs: 5_000,
          },
          activityMs: 6_000,
        },
        {
          key: "env:p2",
          project: { id: "p2" },
          root: "/external/frc-repo",
          title: "External FRC Repo",
          summary: {
            root: "/external/frc-repo",
            canonicalRoot: "/external/frc-repo",
            exists: true,
            primaryModelPath: null,
            primaryModelName: null,
            modelCount: 0,
            lastModifiedMs: 2_000,
          },
          activityMs: 2_000,
        },
      ],
      discovered: parsed.projects,
      archivedRoots: ["/home/me/.ink-build/projects/archived-bot"],
    });

    // Newly discovered "New Arm" sorts first by activity (9000), Rover is deduplicated by canonical
    // path keeping its registered title, Archived Bot is excluded, and External FRC Repo stays.
    expect(merged.map((item) => ({ kind: item.kind, title: item.title }))).toEqual([
      { kind: "discovered", title: "New Arm" },
      { kind: "registered", title: "My Custom Rover" },
      { kind: "registered", title: "External FRC Repo" },
    ]);
  });

  it("hides Ink Build's own source package but keeps a real empty project", () => {
    const empty = (root: string) => ({
      root,
      canonicalRoot: root,
      exists: true,
      primaryModelPath: null,
      primaryModelName: null,
      modelCount: 0,
      lastModifiedMs: 9_000,
    });
    const [leftover, fresh] = parseProjectSummaries({
      projects: [
        { ...empty("/home/me/Projects/ink-build/apps/server"), inkBuildSource: true },
        empty("/home/me/Projects/server"),
      ],
    });
    expect(leftover?.inkBuildSource).toBe(true);
    expect(fresh).not.toHaveProperty("inkBuildSource");
    const merged = mergeHomeProjects({
      registered: [leftover!, fresh!].map((summary, index) => ({
        key: `env:p${index}`,
        project: { id: `p${index}` },
        root: summary.root,
        title: "server",
        summary,
        activityMs: summary.lastModifiedMs,
      })),
      discovered: [],
    });
    expect(merged.map((item) => item.root)).toEqual(["/home/me/Projects/server"]);
  });
});

describe("stage session", () => {
  const limestone = { environmentId: "local", id: "limestone", workspaceRoot: "/p/limestone" };
  const inWorkspace = {
    hasShownTarget: true,
    routeProjectResolved: true,
    activeProject: limestone,
  };

  it("runs the stage only inside a resolved project workspace", () => {
    expect(resolveInkStageSession(inWorkspace)).toEqual({
      key: "local:limestone:/p/limestone",
      environmentId: "local",
      projectId: "limestone",
      projectRoot: "/p/limestone",
    });
    // Home, Welcome and utility pages show no thread; the roster store's last project stays asleep.
    expect(resolveInkStageSession({ ...inWorkspace, hasShownTarget: false })).toBeNull();
    expect(resolveInkStageSession({ ...inWorkspace, routeProjectResolved: false })).toBeNull();
    expect(resolveInkStageSession({ ...inWorkspace, activeProject: null })).toBeNull();
  });

  it("gives every project its own session, whatever the path spelling", () => {
    const arborPress = { environmentId: "local", id: "arbor", workspaceRoot: "/p/arbor-press" };
    const a = resolveInkStageSession(inWorkspace)?.key;
    expect(resolveInkStageSession({ ...inWorkspace, activeProject: arborPress })?.key).not.toBe(a);
    expect(
      resolveInkStageSession({
        ...inWorkspace,
        activeProject: { ...limestone, workspaceRoot: "/p/limestone/" },
      })?.key,
    ).toBe(a);
  });
});

describe("project switch scene isolation", () => {
  const shadeLifterState = {
    project: "/p/shade-lifter",
    file: "shade-lifter.ink",
    fileAbs: "/p/shade-lifter/shade-lifter.ink",
    bundleRevision: 3,
  };
  const shadeLifterLoaded = {
    bundleKey: "eng1:3",
    file: "/p/shade-lifter/shade-lifter.ink",
    project: "/p/shade-lifter",
  };

  it("drops Project A's scene immediately when switching to an empty Project B", () => {
    // Active on Project A: model is visible.
    expect(
      resolveProjectSceneVisibility({
        engineState: shadeLifterState,
        loadedScene: shadeLifterLoaded,
        activeProjectRoot: "/p/shade-lifter",
        covered: false,
      }),
    ).toEqual({
      scopedEngineState: shadeLifterState,
      canvasVisible: true,
      showEmptyPrompt: false,
    });

    // Switched to Project B while engine/viewport still holds Project A:
    // Project A's state and canvas are immediately hidden and never shown under Project B.
    expect(
      resolveProjectSceneVisibility({
        engineState: shadeLifterState,
        loadedScene: shadeLifterLoaded,
        activeProjectRoot: "/p/empty-project",
        covered: false,
      }),
    ).toEqual({
      scopedEngineState: null,
      canvasVisible: false,
      showEmptyPrompt: false,
    });

    // Engine acknowledges Project B is empty: canvas stays hidden and empty prompt shows.
    const emptyBState = {
      project: "/p/empty-project",
      file: null,
      fileAbs: null,
      bundleRevision: 0,
    };
    expect(
      resolveProjectSceneVisibility({
        engineState: emptyBState,
        loadedScene: EMPTY_LOADED_VIEWPORT_SCENE,
        activeProjectRoot: "/p/empty-project",
        covered: false,
      }),
    ).toEqual({
      scopedEngineState: emptyBState,
      canvasVisible: false,
      showEmptyPrompt: true,
    });
  });

  it("calls a project empty only once the engine has settled on it with no models at all", () => {
    const limestone = "/p/limestone";
    const sevenModels = Array.from({ length: 7 }, (_, i) => ({ path: `${limestone}/m${i}.ink` }));
    // Still loading or switching: nothing is known yet.
    expect(isSettledEmptyProject(null, limestone)).toBe(false);
    expect(isSettledEmptyProject(shadeLifterState, limestone)).toBe(false);
    expect(isSettledEmptyProject({ project: null, fileAbs: null }, limestone)).toBe(false);
    expect(isSettledEmptyProject({ project: limestone }, null)).toBe(false);
    // Settled, but the project has models (open, building, or merely listed).
    expect(isSettledEmptyProject({ project: limestone, catalog: sevenModels }, limestone)).toBe(
      false,
    );
    expect(
      isSettledEmptyProject(
        { project: limestone, file: "m0.ink", bundleRevision: 0, catalog: [] },
        limestone,
      ),
    ).toBe(false);
    // Settled and genuinely blank.
    expect(isSettledEmptyProject({ project: limestone, catalog: [] }, limestone)).toBe(true);
    expect(isSettledEmptyProject({ project: limestone }, `${limestone}/`)).toBe(true);
  });

  it("shows no blank-project prompt while a project with models has none open yet", () => {
    const arborState = {
      project: "/p/arbor",
      file: null,
      fileAbs: null,
      bundleRevision: 0,
      catalog: [{ name: "espresso_press", path: "/p/arbor/espresso_press.ink" }],
    };
    expect(
      resolveProjectSceneVisibility({
        engineState: arborState,
        loadedScene: shadeLifterLoaded,
        activeProjectRoot: "/p/arbor",
        covered: false,
      }),
    ).toEqual({ scopedEngineState: arborState, canvasVisible: false, showEmptyPrompt: false });
  });

  it("keeps Project A's canvas hidden while Project B's model is still building or loading", () => {
    const buildingBState = {
      project: "/p/gimbal",
      file: "gimbal.ink",
      fileAbs: "/p/gimbal/gimbal.ink",
      bundleRevision: 0,
    };
    // Model file is set on Project B, but bundleRevision is still 0 (building):
    // must NOT render stale Project A pixels and must NOT flash "No models yet".
    expect(hasRenderableScene(buildingBState)).toBe(false);
    expect(
      resolveProjectSceneVisibility({
        engineState: buildingBState,
        loadedScene: shadeLifterLoaded,
        activeProjectRoot: "/p/gimbal",
        covered: false,
      }),
    ).toEqual({
      scopedEngineState: buildingBState,
      canvasVisible: false,
      showEmptyPrompt: false,
    });

    // Project B's bundle finished building on the engine, but WebGPU hasn't loaded it yet:
    const readyBState = { ...buildingBState, bundleRevision: 1 };
    expect(
      resolveProjectSceneVisibility({
        engineState: readyBState,
        loadedScene: shadeLifterLoaded,
        activeProjectRoot: "/p/gimbal",
        covered: false,
      }),
    ).toEqual({
      scopedEngineState: readyBState,
      canvasVisible: false,
      showEmptyPrompt: false,
    });

    // Once Project B's own bundle loads into WebGPU, canvas becomes visible.
    const loadedB = {
      bundleKey: "eng1:1",
      file: "/p/gimbal/gimbal.ink",
      project: "/p/gimbal",
    };
    expect(
      resolveProjectSceneVisibility({
        engineState: readyBState,
        loadedScene: loadedB,
        activeProjectRoot: "/p/gimbal",
        covered: false,
      }),
    ).toEqual({
      scopedEngineState: readyBState,
      canvasVisible: true,
      showEmptyPrompt: false,
    });
  });

  it("rejects mismatched or unknown project ownership regardless of trailing slashes", () => {
    expect(engineStateBelongsToProject(shadeLifterState, "/p/shade-lifter/")).toBe(true);
    expect(engineStateBelongsToProject(shadeLifterState, "/p/other")).toBe(false);
    expect(engineStateBelongsToProject({ project: null, fileAbs: null }, "/p/other")).toBe(false);
    expect(isLoadedSceneForProject(shadeLifterLoaded, "/p/shade-lifter/")).toBe(true);
    expect(isLoadedSceneForProject(shadeLifterLoaded, "/p/other")).toBe(false);
  });
});

describe("showsAppSidebar", () => {
  it("hides the bot sidebar on Projects Home", () => {
    expect(showsAppSidebar("/", true)).toBe(false);
  });

  it("keeps the sidebar on `/` when Projects Home is off (the draft landing lives there)", () => {
    expect(showsAppSidebar("/", false)).toBe(true);
  });

  it("shows the project's bot sidebar on project routes", () => {
    expect(showsAppSidebar("/env-1/thread-9", true)).toBe(true);
    expect(showsAppSidebar("/settings", true)).toBe(true);
  });

  it("never shows it on Welcome", () => {
    expect(showsAppSidebar("/welcome", true)).toBe(false);
    expect(showsAppSidebar("/welcome", false)).toBe(false);
    expect(showsAppSidebar("/welcome/", true)).toBe(false);
    expect(showsAppSidebar("/welcome/", false)).toBe(false);
  });
});

describe("finding a project on Home", () => {
  const project = (title: string, root: string, primaryModelName: string | null = null) => ({
    title,
    root,
    summary: { primaryModelName },
  });
  const gallery = [
    project("Pan-tilt gimbal", "/p/gimbal", "gimbal.ink"),
    project("FRC 2026 Robot", "/p/frc-robot", "drivetrain.ink"),
    project("Robot arm", "C:\\work\\arm"),
    project("Desk organizer", "/p/organizer", "Tray 100×50"),
  ];
  const titles = (query: string) => findHomeProjects(gallery, query).map((entry) => entry.title);

  it("keeps the gallery as it is until something is typed", () => {
    expect(findHomeProjects(gallery, "  ")).toBe(gallery);
  });

  it("puts titles that start with the query first, then word starts, keeping activity order", () => {
    expect(titles("robot")).toEqual(["Robot arm", "FRC 2026 Robot"]);
    expect(titles("gim")).toEqual(["Pan-tilt gimbal"]);
  });

  it("needs every word, case- and accent-blind, across title, folder and main model", () => {
    expect(titles("ROBOT drivetrain")).toEqual(["FRC 2026 Robot"]);
    expect(titles("arm work")).toEqual([]);
    expect(titles("100x50")).toEqual(["Desk organizer"]);
    expect(titles("Désk")).toEqual(["Desk organizer"]);
    expect(titles("frc-robot")).toEqual(["FRC 2026 Robot"]);
  });

  it("finds nothing rather than everything for a miss", () => {
    expect(titles("submarine")).toEqual([]);
  });
});

describe("arrow keys across a card grid", () => {
  // Three columns, seven cards: two full rows and one card on the last.
  it("walks the reading order left and right, stopping at the ends", () => {
    expect(gridFocusTarget("ArrowRight", 2, 7, 3)).toBe(3);
    expect(gridFocusTarget("ArrowLeft", 3, 7, 3)).toBe(2);
    expect(gridFocusTarget("ArrowLeft", 0, 7, 3)).toBeNull();
    expect(gridFocusTarget("ArrowRight", 6, 7, 3)).toBeNull();
  });

  it("keeps the column up and down, landing on a short last row's card", () => {
    expect(gridFocusTarget("ArrowDown", 1, 7, 3)).toBe(4);
    expect(gridFocusTarget("ArrowDown", 5, 7, 3)).toBe(6);
    expect(gridFocusTarget("ArrowDown", 6, 7, 3)).toBeNull();
    expect(gridFocusTarget("ArrowUp", 4, 7, 3)).toBe(1);
  });

  it("hands focus back above the first row and jumps to the ends", () => {
    expect(gridFocusTarget("ArrowUp", 2, 7, 3)).toBe("before");
    expect(gridFocusTarget("Home", 5, 7, 3)).toBe(0);
    expect(gridFocusTarget("End", 0, 7, 3)).toBe(6);
    expect(gridFocusTarget("End", 6, 7, 3)).toBeNull();
  });

  it("treats a single column as a list", () => {
    expect(gridFocusTarget("ArrowDown", 0, 3, 1)).toBe(1);
    expect(gridFocusTarget("ArrowUp", 1, 3, 1)).toBe(0);
  });
});
