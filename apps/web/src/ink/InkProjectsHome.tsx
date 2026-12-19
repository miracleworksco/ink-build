import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ChartNoAxesColumnIcon,
  FolderOpenIcon,
  LayoutGridIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { revealInFileExplorerLabel } from "../components/preview/fileExplorerLabel";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import { Button } from "../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../components/ui/input-group";
import { Kbd } from "../components/ui/kbd";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { InkBuildWordmark } from "./InkLogo";
import { SidebarInset } from "../components/ui/sidebar";
import { toastManager } from "../components/ui/toast";
import { isElectron } from "../env";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { useHiddenNavigationEntries } from "../hooks/useHiddenNavigationEntries";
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

/**
 * Home's own top bar. Home has no bot sidebar (bots belong to a project), so the brand and the
 * way to Settings and Usage live here. The left edge clears macOS traffic lights.
 */
function InkHomeTopBar() {
  const gt = useGT();
  const navigate = useNavigate();
  const [hiddenEntries] = useHiddenNavigationEntries();
  return (
    <header
      data-ink-home-topbar=""
      className={cn(
        "flex h-(--workspace-topbar-height) shrink-0 items-center justify-between gap-3 pr-(--workspace-controls-right) pl-(--workspace-controls-left)",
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
      <nav
        aria-label={gt`App`}
        className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]"
      >
        {hiddenEntries.includes("usage") ? null : (
          <HomeTopBarButton
            icon={<ChartNoAxesColumnIcon />}
            label={gt`Usage`}
            onClick={() => void navigate({ to: "/usage" })}
          />
        )}
        <HomeTopBarButton
          icon={<SettingsIcon />}
          label={gt`Settings`}
          onClick={() => void navigate({ to: "/settings" })}
        />
      </nav>
    </header>
  );
}

function HomeTopBarButton({
  icon,
  label,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-sm"
          variant="ghost-muted"
          aria-label={label}
          onClick={onClick}
        />
      }
      label={label}
      side="bottom"
    >
      {icon}
    </SharedTooltipTrigger>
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
  // Match the shipped entry files, never a loose example with a similar title.
  const featured = [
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
  ].flatMap((design) => {
    const source = starters?.find(
      (entry) =>
        entry.id === design.id &&
        isSamePath(entry.modelPath, joinPath(entry.dirPath, design.id + ".ink")),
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
      if (item.kind === "example" && item.starterId) {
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
        return;
      }
      return openFolder({
        path: item.root,
        title: item.title,
        model: item.kind === "example" ? item.example.modelPath : item.summary.primaryModelPath,
      });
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
                  <ProjectFind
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
                  className="flex items-center gap-2 text-sm text-muted-foreground"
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
                  <NoProjectsYet onCreate={() => setNewProject({ kind: "blank" })} />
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
                  className={GRID_CLASS}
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
                          starterId={item.kind === "example" ? item.starterId : undefined}
                          example={item.kind === "example" ? item.example : null}
                          onCopyExample={(example) => setNewProject({ kind: "example", example })}
                          summary={item.summary}
                          activityMs={item.activityMs}
                          nowMs={nowMs}
                          opening={openingKey === item.key}
                          priority={index < 6 ? "high" : undefined}
                          revealLabel={revealLabel}
                          onOpen={
                            item.kind === "example" && item.starterId && !canCopyStarter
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
      </div>
      <NewProjectDialog
        source={newProject}
        onClose={() => setNewProject(null)}
        onOpen={openFolder}
      />
    </SidebarInset>
  );
}

function ProjectFind({
  inputRef,
  query,
  onQueryChange,
  onOpenFirst,
  onFocusFirst,
}: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly onOpenFirst: () => void;
  readonly onFocusFirst: () => void;
}) {
  const gt = useGT();
  const label = gt`Find a project`;
  return (
    <InputGroup role="search" aria-label={label} className="w-full sm:w-56">
      <InputGroupAddon>
        <SearchIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        type="search"
        size="sm"
        value={query}
        aria-label={label}
        aria-keyshortcuts="/"
        placeholder={label}
        maxLength={120}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          // Enter and Escape mid-composition belong to the input method, not to Find.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" && query) {
            event.preventDefault();
            event.stopPropagation();
            onQueryChange("");
          } else if (event.key === "Enter" && query.trim()) {
            event.preventDefault();
            onOpenFirst();
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            onFocusFirst();
          }
        }}
      />
      {query ? null : (
        <InputGroupAddon align="inline-end" className="pointer-coarse:hidden">
          <Kbd aria-hidden>/</Kbd>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}
