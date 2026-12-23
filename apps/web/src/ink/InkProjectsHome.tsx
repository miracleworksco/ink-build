import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { Link } from "@tanstack/react-router";
import { FolderOpenIcon, LayoutGridIcon, LinkIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { revealInFileExplorerLabel } from "../components/preview/fileExplorerLabel";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import { Button } from "../components/ui/button";
import { SidebarChromeFooter } from "../components/sidebar/SidebarChrome";
import { InkSearch } from "./InkSearch";
import { InkBuildWordmark } from "./InkLogo";
import { SidebarInset } from "../components/ui/sidebar";
import { toastManager } from "../components/ui/toast";
import { isElectron } from "../env";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { isEditableFocused } from "../lib/editableFocus";
import { cn } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useProjects, useServerConfigs, useVisibleThreadShells } from "../state/entities";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentsWithScope } from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import {
  abbreviateHome,
  findHomeProjects,
  gridFocusTarget,
  isSamePath,
  joinPath,
  HOME_FIND_MIN_PROJECTS,
  mergeHomeProjects,
  projectActivityMs,
  unopenedExamples,
  type GridKey,
  type InkStarterExample,
} from "./inkProjectsHome.logic";
import {
  GetInkForStarters,
  LoadingSheen,
  NoProjectsMatch,
  NoProjectsYet,
  ProjectCard,
  ThumbnailFrame,
} from "./InkHomeCards";
import { NewProjectDialog, type NewProjectSource } from "./InkHomeProjectDialogs";
import { askToOpenInkProject } from "./share/inkOpenProject";
import { ProjectFolderBar, projectFolderProps, useProjectFolders } from "./InkProjectFolders";
import { projectKeyOf } from "./useActiveInkProject";
import {
  copyExampleToProject,
  type InkFolderRequest,
  readArchiveStamp,
  revealProjectFolder,
  useInkDiscoveredProjects,
  useInkHomeDefaults,
  useInkHomeLocalEnvironmentId,
  useInkHomeRequestHost,
  useInkProjectOpener,
  useInkProjectSummaries,
  useInkStarterExamples,
  waitForArchiveStamp,
} from "./useInkProjectsHome";
import { INK_INSET_FOCUS_RING } from "./inkFocus";
import { useInkViewerStore } from "./viewer/viewerStore";

const GRID_CLASS = "grid grid-cols-1 gap-x-5 gap-y-6 sm:grid-cols-2 lg:grid-cols-3";
const GRID_KEYS: ReadonlySet<string> = new Set<GridKey>([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
]);

/** Each card's opener (`data-ink-home-card`), in reading order. */
function cardOpeners(grid: HTMLElement | null): HTMLElement[] {
  return grid ? [...grid.querySelectorAll<HTMLElement>("[data-ink-home-card]")] : [];
}

/**
 * Arrow keys move between a grid's cards the way they sit on screen, so a big gallery takes a
 * few keystrokes instead of two Tab stops per card. Up from the first row calls `onBefore`.
 */
function moveFocusInGrid(event: ReactKeyboardEvent<HTMLElement>, onBefore?: () => void) {
  if (!GRID_KEYS.has(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
  const cards = cardOpeners(event.currentTarget);
  const index = cards.indexOf(event.target as HTMLElement);
  if (index === -1) return;
  const firstTop = cards[0]!.getBoundingClientRect().top;
  const columns = cards.filter(
    (card) => Math.abs(card.getBoundingClientRect().top - firstTop) < 1,
  ).length;
  const target = gridFocusTarget(event.key as GridKey, index, cards.length, columns);
  if (target === null || (target === "before" && !onBefore)) return;
  event.preventDefault();
  if (target === "before") onBefore?.();
  else cards[target]?.focus();
}

/** How long a freshly copied starter may take to show its first frame before autoplay gives up. */
const DEMO_AUTOPLAY_WAIT_MS = 120_000;

/**
 * Plays a freshly copied model's demo motion once it is on screen, so a first look moves on its
 * own instead of waiting for someone to find Space. A model without motion, or a move to another
 * one first, leaves the viewer as it was.
 */
export function playDemoOnceLoaded(modelPath: string | null | undefined) {
  // Someone who asked for less motion starts it themselves, from the play button.
  if (!modelPath || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let unsubscribe = () => {};
  let seen = false;
  const timer = window.setTimeout(() => unsubscribe(), DEMO_AUTOPLAY_WAIT_MS);
  const stop = () => {
    window.clearTimeout(timer);
    unsubscribe();
  };
  const check = (state: ReturnType<typeof useInkViewerStore.getState>) => {
    const file = state.engineState?.fileAbs || state.engineState?.file;
    // Until the switch lands the engine may still name the last model; after it, another is a move away.
    if (!file || !isSamePath(file, modelPath)) return seen ? stop() : undefined;
    seen = true;
    // The motion playhead names the scene it belongs to; wait for this model's, with its span.
    const own = state.motion.sceneKey?.split("\0").some((part) => isSamePath(part, modelPath));
    if (!own || !state.motion.span) return;
    stop();
    if (!state.motion.playing) state.setMotionPlaying(true, "start");
  };
  unsubscribe = useInkViewerStore.subscribe(check);
  check(useInkViewerStore.getState());
}

/** Keep the desktop drag region clear of macOS traffic lights. */
function InkHomeTopBar() {
  const gt = useGT();
  return (
    <header
      data-ink-home-topbar=""
      className={cn(
        "flex h-(--workspace-topbar-height) shrink-0 items-center pr-(--workspace-controls-right) pl-(--workspace-controls-left)",
        isElectron && "drag-region",
      )}
    >
      <Link
        aria-label={gt`Ink Build home`}
        className={cn(
          INK_INSET_FOCUS_RING,
          "flex h-9 min-w-0 items-center rounded-md px-1 text-foreground [-webkit-app-region:no-drag]",
        )}
        to="/"
      >
        <InkBuildWordmark className="h-6 w-auto" nib={false} />
      </Link>
    </header>
  );
}

/**
 * Ink Build's landing page on `/`: the user's hardware projects as a gallery of model thumbnails,
 * followed by unopened examples in the same grid. Opening a card makes that project active everywhere.
 */
export function InkProjectsHome() {
  const gt = useGT();
  const messages = useMessages();
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);
  const allProjects = useProjects();
  const threads = useVisibleThreadShells();
  const activeProjects = sortScopedProjectsForSidebar(
    allProjects.filter((project) => project.archivedAt == null),
    threads,
    "updated_at",
  );
  const archivedProjects = allProjects.filter((project) => project.archivedAt != null);
  const localEnvironmentId = useInkHomeLocalEnvironmentId();
  const localRequestHost = useInkHomeRequestHost(null);
  /** The host Home asks about a project: null for this computer's own server. */
  const hostOf = (project: EnvironmentProject) =>
    project.environmentId === localEnvironmentId ? null : project.environmentId;
  // Active projects come first in display order so the server summarizes and prewarms visible cards first.
  const summariesOn = useInkProjectSummaries(
    [...activeProjects, ...archivedProjects].map((project) => ({
      environmentId: hostOf(project),
      root: project.workspaceRoot,
    })),
  );
  const localSummaries = summariesOn(null);
  const discovered = useInkDiscoveredProjects();
  const defaults = useInkHomeDefaults();
  const {
    examples: starters,
    viewerMissing,
    failed: startersFailed,
    retry: retryStarters,
  } = useInkStarterExamples();
  const { openProject, openFolder, canOpenFolder } = useInkProjectOpener();
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const serverConfigs = useServerConfigs();
  const operableEnvironmentIds = useEnvironmentsWithScope(
    activeProjects,
    AuthOrchestrationOperateScope,
  );
  /** Read-only connections can't archive, and older hosts drop archive (`projectOrganization`). */
  const canRemoveFromHome = (project: EnvironmentProject) =>
    operableEnvironmentIds.has(project.environmentId) &&
    serverConfigs.get(project.environmentId)?.environment.capabilities.projectOrganization === true;
  const [openingKey, setOpeningKey] = useState<string | null>(null);
  const [newProject, setNewProject] = useState<NewProjectSource | null>(null);
  const [showStarters, setShowStarters] = useState<boolean | null>(null);
  // A completed copy survives a failed navigation. Retry opening it without creating a second folder.
  const pendingCopies = useRef(new Map<string, InkFolderRequest>());
  const [query, setQuery] = useState("");
  const findRef = useRef<HTMLInputElement>(null);
  const projectsGridRef = useRef<HTMLUListElement>(null);
  // Ages on the cards are coarse (minutes and up); the time Home opened is close enough.
  const [nowMs] = useState(() => Date.now());
  const revealLabel = revealInFileExplorerLabel(navigator.platform, messages);

  const run = (key: string, work: () => Promise<void>) => {
    if (openingKey !== null) return;
    setOpeningKey(key);
    void work()
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: gt`Couldn’t open that project`,
          description: error instanceof Error ? error.message : undefined,
        });
      })
      .finally(() => setOpeningKey(null));
  };

  const copyFolderPath = async (root: string, host: EnvironmentId | null) => {
    // Home's `~` is this computer's; another host's paths stay whole.
    const label = host === null ? abbreviateHome(root, defaults?.homeDir) : root;
    // The shared writer falls back to the copy command where the async API is missing, as on a
    // remote client reached over plain http.
    const copied = await writeTextToClipboard(root).catch(() => false);
    toastManager.add(
      copied
        ? { type: "info", title: gt`Copied folder path`, description: label }
        : { type: "error", title: gt`Couldn’t copy folder path`, description: label },
    );
  };

  const revealFolder = (root: string, host: EnvironmentId | null) => {
    const requestHost = host ?? localRequestHost;
    if (requestHost === undefined) {
      void copyFolderPath(root, host);
      return;
    }
    void revealProjectFolder(root, requestHost)
      .then((result) => {
        if (!result.revealed) {
          void copyFolderPath(result.path, host);
        }
      })
      .catch(() => {
        void copyFolderPath(root, host);
      });
  };

  /** Archiving keeps the folder and its bots; Undo, or opening the folder again, brings it back. */
  const setHomeListing = async (project: EnvironmentProject, archived: boolean) => {
    const result = await updateProject({
      environmentId: project.environmentId,
      input: { projectId: project.id, archived },
    });
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: archived
          ? gt`Couldn’t remove ${{ project: project.title }} from Home`
          : gt`Couldn’t bring back ${{ project: project.title }}`,
        description: gt`Check that Ink Build is connected, then try again.`,
      });
    }
    return false;
  };

  const removeFromHome = async (project: EnvironmentProject) => {
    if (!(await setHomeListing(project, true))) return;
    const stamp = await waitForArchiveStamp(project);
    let undone = false;
    const toastId = toastManager.add({
      type: "info",
      title: gt`Removed ${{ project: project.title }} from Home`,
      description: gt`Its folder and bots are kept.`,
      // Undo reverses only this archive: not one that a later reopen and removal replaced.
      ...(stamp === null
        ? {}
        : {
            actionProps: {
              children: gt({ context: "verb, reverses the last action" })`Undo`,
              onClick: () => {
                toastManager.close(toastId);
                if (undone || readArchiveStamp(project) !== stamp) return;
                undone = true;
                void setHomeListing(project, false);
              },
            },
          }),
    });
  };

  const threadTimes = (project: EnvironmentProject) =>
    threads
      .filter(
        (thread) =>
          thread.environmentId === project.environmentId && thread.projectId === project.id,
      )
      .map((thread) => thread.updatedAt);

  const projects = mergeHomeProjects({
    registered: activeProjects.map((project) => {
      const host = hostOf(project);
      const summary = summariesOn(host)[project.workspaceRoot] ?? null;
      return {
        key: projectKeyOf(project),
        project,
        root: project.workspaceRoot,
        title: project.title,
        summary,
        activityMs: projectActivityMs(summary, threadTimes(project)),
        local: host === null,
      };
    }),
    // Discovered folders are this computer's, so only its own archived projects hide them.
    discovered,
    archivedRoots: archivedProjects
      .filter((project) => hostOf(project) === null)
      .map((project) => project.workspaceRoot),
    summariesByRoot: localSummaries,
  });
  const folders = useProjectFolders(localRequestHost);
  const isEntryFile = (entry: InkStarterExample) =>
    isSamePath(entry.modelPath, joinPath(entry.dirPath, entry.id + ".ink"));
  // Match the shipped entry files, never a loose example with a similar title.
  // The ones that move or hold the most parts lead: they show the most in the first minute.
  const featured = [
    {
      id: "avionics-harness",
      entry: "harness.ink",
      name: gt`Kestrel camera harness`,
      description: gt`Six sliders flex three stock-length cables`,
    },
    {
      id: "frc-limestone",
      entry: "demo.ink",
      name: gt`Limestone FRC robot`,
      description: gt`Deploys its intake, shoots and climbs`,
    },
    {
      id: "pan-tilt-gimbal",
      name: gt`Pan-tilt gimbal`,
      description: gt`A depth camera on two direct-drive axes`,
    },
    {
      id: "oshcut-inspection-arm",
      name: gt`Tilting inspection arm`,
      description: gt`Sweeps a depth camera over the workbench`,
    },
    {
      id: "oshcut-chopper",
      name: gt`Optical chopper`,
      description: gt`12 apertures on a 132 mm timing wheel`,
    },
    {
      id: "oshcut-tray",
      name: gt`Instrument tray`,
      description: gt`Livox Mid-360 on four standoffs`,
    },
    {
      id: "oshcut-enclosure",
      name: gt`Raspberry Pi 5 enclosure`,
      description: gt`Two folded shells in 1.6 mm aluminum`,
    },
  ].flatMap(({ entry, ...design }) => {
    const source = starters?.find(
      (example) =>
        example.id === design.id &&
        (entry
          ? isSamePath(example.modelPath, joinPath(example.dirPath, entry))
          : isEntryFile(example)),
    );
    return source ? [{ ...source, ...design }] : [];
  });
  const starterView = featured.length > 0 && (showStarters ?? projects.length === 0);
  const examples = starterView ? featured : unopenedExamples(starters ?? [], projects);
  const gallery = [
    ...(starterView ? [] : projects),
    ...examples.map((source) => {
      const starter = featured.find((item) => item.id === source.id);
      const example = starter ?? source;
      return {
        kind: "example" as const,
        key: `example:${example.id}`,
        root: example.dirPath,
        title: example.name,
        summary: null,
        activityMs: null,
        example,
        starterId: starter?.id,
        preview:
          starter ||
          (isEntryFile(source) &&
            ["oshcut-camera", "oshcut-drive", "oshcut-inspection-arm"].includes(source.id))
            ? `/starters/${source.id}.webp`
            : undefined,
      };
    }),
  ];
  const getInk = viewerMissing && starters?.length === 0;
  const bigGallery = gallery.length >= HOME_FIND_MIN_PROJECTS;
  // An active filter stays on screen until cleared, even if the gallery shrinks below the bar.
  const showFind = !starterView && (bigGallery || query.length > 0);
  const filtered =
    !starterView && folders.active
      ? gallery.filter((item) => folders.folderFor(item.root)?.id === folders.active)
      : gallery;
  const shownProjects = showFind ? findHomeProjects(filtered, query) : filtered;

  // Cached cards can paint before the connection needed to register a copy is ready.
  const canCopyStarter = localRequestHost !== undefined && canOpenFolder;
  const openItem = (item: (typeof gallery)[number]) =>
    run(item.key, async () => {
      if (item.kind === "registered")
        return openProject(item.project, item.summary?.primaryModelPath);
      if (item.kind === "discovered")
        return openFolder({
          path: item.root,
          title: item.title,
          model: item.summary.primaryModelPath,
        });
      // Every example opens as the user's own copy: one inside the installed app would be
      // lost to the next update, and on macOS an edit there breaks the app's signature.
      if (localRequestHost === undefined)
        throw new Error(gt`Ink Build isn’t connected to this computer yet.`);
      setShowStarters(starterView);
      const copy =
        pendingCopies.current.get(item.root) ??
        (await copyExampleToProject({
          exampleId: item.example.id,
          name: item.title,
          requestHost: localRequestHost,
        }));
      pendingCopies.current.set(item.root, copy);
      await openFolder(copy);
      pendingCopies.current.delete(item.root);
      playDemoOnceLoaded(copy.model);
    });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens on the window for the "/" shortcut that jumps to Find
  useEffect(() => {
    if (!bigGallery) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented || event.isComposing || event.keyCode === 229)
        return;
      if (event.metaKey || event.ctrlKey || event.altKey || isEditableFocused(event.target)) return;
      // Any open dialog or menu owns the keyboard, wherever focus happens to sit.
      if (document.querySelector("[role=dialog],[role=alertdialog],[role=menu]")) return;
      event.preventDefault();
      findRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [bigGallery]);

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <InkHomeTopBar />
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl px-5 pt-4 pb-20 sm:px-10 sm:pt-6">
            <header className="flex flex-wrap items-center justify-between gap-x-2 gap-y-3">
              <h1 className="mr-auto text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
                {starterView ? <T>Starter projects</T> : <T>Projects</T>}
              </h1>
              {featured.length > 0 && (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => setShowStarters(!starterView)}
                >
                  <LayoutGridIcon />
                  {starterView ? <T>All projects</T> : <T>Starter projects</T>}
                </Button>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {showFind ? (
                  <InkSearch
                    label={gt`Find a project`}
                    className="w-full sm:w-56"
                    inputRef={findRef}
                    query={query}
                    onQueryChange={setQuery}
                    onOpenFirst={() => {
                      const first = shownProjects[0];
                      if (first) openItem(first);
                    }}
                    onFocusFirst={() => cardOpeners(projectsGridRef.current)[0]?.focus()}
                  />
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openCommandPalette({ open: "add-project" })}
                >
                  <FolderOpenIcon />
                  <T>Open folder…</T>
                </Button>
                <Button size="sm" variant="outline" onClick={() => askToOpenInkProject("paste")}>
                  <LinkIcon />
                  <T>Open link…</T>
                </Button>
                <Button size="sm" onClick={() => setNewProject({ kind: "blank" })}>
                  <PlusIcon />
                  <T>New project</T>
                </Button>
              </div>
            </header>

            <section aria-label={gt`Your projects`} className="mt-5">
              {starterView ? (
                <p className="mb-4 text-xs text-muted-foreground sm:text-sm">
                  <T>Choose a design to open your own editable copy.</T>
                </p>
              ) : (
                <ProjectFolderBar controls={folders} projects={gallery} />
              )}
              {startersFailed && (
                <div
                  role="status"
                  className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
                >
                  {gt`Couldn’t load starter projects.`}
                  <Button size="sm" variant="ghost" onClick={retryStarters}>{gt`Try again`}</Button>
                </div>
              )}
              {getInk && gallery.length > 0 ? (
                <div className="mb-5">
                  <GetInkForStarters />
                </div>
              ) : null}
              {gallery.length === 0 && startersFailed ? null : gallery.length === 0 &&
                starters === null ? (
                <div aria-hidden className={GRID_CLASS}>
                  {[0, 1, 2].map((index) => (
                    <ThumbnailFrame key={index}>
                      <LoadingSheen />
                    </ThumbnailFrame>
                  ))}
                </div>
              ) : folders.active && filtered.length === 0 ? (
                <p className="py-12 text-center text-sm text-muted-foreground">
                  <T>Drag a project here</T>
                </p>
              ) : gallery.length === 0 ? (
                getInk ? (
                  <GetInkForStarters />
                ) : (
                  <NoProjectsYet />
                )
              ) : shownProjects.length === 0 ? (
                <NoProjectsMatch
                  query={query}
                  onClear={() => {
                    setQuery("");
                    findRef.current?.focus();
                  }}
                />
              ) : (
                <ul
                  ref={projectsGridRef}
                  className={cn(GRID_CLASS, starterView && "sm:grid-cols-1 md:grid-cols-3")}
                  onKeyDown={(event) =>
                    moveFocusInGrid(event, showFind ? () => findRef.current?.focus() : undefined)
                  }
                >
                  {shownProjects.map((item, index) => {
                    const host = item.kind === "registered" ? hostOf(item.project) : null;
                    return (
                      <li key={item.key} className="min-w-0">
                        <ProjectCard
                          folderProps={projectFolderProps(folders, item.root)}
                          title={item.title}
                          environmentId={host}
                          preview={item.kind === "example" ? item.preview : undefined}
                          starterView={starterView}
                          markStarter={
                            !starterView && item.kind === "example" && Boolean(item.starterId)
                          }
                          example={item.kind === "example" ? item.example : null}
                          onCopyExample={(example) => setNewProject({ kind: "example", example })}
                          summary={item.summary}
                          activityMs={item.activityMs}
                          nowMs={nowMs}
                          opening={openingKey === item.key}
                          priority={index < 6 ? "high" : undefined}
                          revealLabel={revealLabel}
                          onOpen={
                            item.kind === "example" && !canCopyStarter
                              ? undefined
                              : () => openItem(item)
                          }
                          onReveal={() => revealFolder(item.root, host)}
                          onCopyPath={() => void copyFolderPath(item.root, host)}
                          onRemove={
                            item.kind === "registered" && canRemoveFromHome(item.project)
                              ? () => void removeFromHome(item.project)
                              : undefined
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        </div>
        <nav
          aria-label={gt`App`}
          className="shrink-0 border-t border-border/50 bg-sidebar text-sidebar-foreground"
        >
          <div className="w-(--sidebar-width) max-w-full">
            <SidebarChromeFooter isElectron={isElectron} />
          </div>
        </nav>
      </div>
      <NewProjectDialog
        source={newProject}
        onClose={() => setNewProject(null)}
        onOpen={openFolder}
      />
    </SidebarInset>
  );
}
