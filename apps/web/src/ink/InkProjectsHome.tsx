import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { Link } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronDownIcon,
  FolderOpenIcon,
  LayoutGridIcon,
  LinkIcon,
  PlusIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { expectsPrimaryEnvironment } from "../state/shell";
import { revealInFileExplorerLabel } from "../components/preview/fileExplorerLabel";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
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
import { InkOpenCloudDialog } from "./InkOpenCloudDialog";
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
  useInkHomeMachines,
  useInkHomeRequestHost,
  useInkHomeSelection,
  useInkProjectOpener,
  useInkProjectSummaries,
  useInkStarterExamples,
  waitForArchiveStamp,
} from "./useInkProjectsHome";
import { prepareInkViewport } from "./viewer/viewportBoot";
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
  const localEnvironmentId = useInkHomeLocalEnvironmentId();
  const machines = useInkHomeMachines();
  const { selectedHost, selectHost } = useInkHomeSelection();
  // Never silently choose a different machine on a disconnect. Only a remote-only
  // client with a single known destination has an unambiguous first choice.
  const remoteOnly = !localEnvironmentId && !expectsPrimaryEnvironment();
  const host =
    selectedHost ?? (remoteOnly && machines.length === 1 ? machines[0]!.environmentId : null);
  // Paths, partially completed copies, folder edits and open dialogs belong to one machine.
  return (
    <InkHomeGallery
      key={host ?? ""}
      host={host}
      selectHost={selectHost}
      machines={machines}
      localEnvironmentId={localEnvironmentId}
      remoteOnly={remoteOnly}
    />
  );
}

function InkHomeGallery({
  host,
  selectHost,
  localEnvironmentId,
  machines,
  remoteOnly,
}: {
  readonly host: EnvironmentId | null;
  readonly selectHost: (id: EnvironmentId | null) => void;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly machines: ReturnType<typeof useInkHomeMachines>;
  readonly remoteOnly: boolean;
}) {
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
  const machineId = host ?? localEnvironmentId;
  const destination = machines.find((machine) => machine.environmentId === machineId);
  const showMachines =
    host !== null || machines.some((machine) => machine.environmentId !== localEnvironmentId);
  const destinationLabel =
    destination?.label ??
    (host !== null ? gt`Disconnected` : remoteOnly ? gt`Choose a machine` : gt`This computer`);
  const requestHost = useInkHomeRequestHost(host);
  const localRequestHost = useInkHomeRequestHost(null);
  /** The host Home asks about a project: null for this computer's own server. */
  const hostOf = (project: EnvironmentProject) =>
    project.environmentId === localEnvironmentId ? null : project.environmentId;
  const archivedHere = archivedProjects.filter((project) => hostOf(project) === host);
  // Only aliases on the machine being scanned can hide discovered folders there.
  const summariesOn = useInkProjectSummaries(
    [...activeProjects, ...archivedHere].map((project) => ({
      environmentId: hostOf(project),
      root: project.workspaceRoot,
      archived: project.archivedAt != null,
    })),
  );
  const discovered = useInkDiscoveredProjects(host);
  const defaults = useInkHomeDefaults(host);
  const {
    examples: starters,
    viewerMissing,
    failed: startersFailed,
    retry: retryStarters,
  } = useInkStarterExamples(host);
  const { openProject, openFolder, canOpenFolder } = useInkProjectOpener(host);
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const serverConfigs = useServerConfigs();
  const operableEnvironmentIds = useEnvironmentsWithScope(machines, AuthOrchestrationOperateScope);
  const folderEditors = useEnvironmentsWithScope(machines, AuthSettingsWriteScope);
  const canEditFolders = !!destination?.connected && folderEditors.has(destination.environmentId);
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

  const copyFolderPath = async (root: string, owner: EnvironmentId | null) => {
    const label = owner === host ? abbreviateHome(root, defaults?.homeDir) : root;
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
      const owner = hostOf(project);
      const summary = summariesOn(owner)[project.workspaceRoot] ?? null;
      return {
        key: projectKeyOf(project),
        project,
        root: project.workspaceRoot,
        title: project.title,
        summary,
        activityMs: projectActivityMs(summary, threadTimes(project)),
        onScannedHost: owner === host,
      };
    }),
    discovered,
    archivedRoots: archivedHere.map((project) => project.workspaceRoot),
    summariesByRoot: summariesOn(host),
  });
  const folders = useProjectFolders(canEditFolders ? requestHost : undefined);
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
  const examples = starterView
    ? featured
    : unopenedExamples(
        starters ?? [],
        projects.filter((item) => item.kind !== "registered" || item.onScannedHost),
      );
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
  const here = gallery.filter((item) => item.kind !== "registered" || item.onScannedHost);
  const filtered =
    !starterView && canEditFolders && folders.active
      ? here.filter((item) => folders.folderFor(item.root)?.id === folders.active)
      : gallery;
  const shownProjects = showFind ? findHomeProjects(filtered, query) : filtered;

  // Cached cards can paint before the connection needed to register a copy is ready.
  const canCreate = requestHost !== undefined && canOpenFolder;
  const openItem = (item: (typeof gallery)[number]) =>
    run(item.key, async () => {
      if (item.kind === "registered")
        return openProject(item.project, item.summary?.primaryModelPath);
      if (!canCreate) throw new Error(gt`Check the connection and project access on this machine.`);
      if (item.kind === "discovered")
        return openFolder({
          path: item.root,
          title: item.title,
          model: item.summary.primaryModelPath,
        });
      // Every example opens as the user's own copy: one inside the installed app would be
      // lost to the next update, and on macOS an edit there breaks the app's signature.
      setShowStarters(starterView);
      const copy =
        pendingCopies.current.get(item.root) ??
        (await copyExampleToProject({
          exampleId: item.example.id,
          name: item.title,
          environmentId: host,
          requestHost,
        }));
      pendingCopies.current.set(item.root, copy);
      await openFolder(copy);
      pendingCopies.current.delete(item.root);
    });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- readies the viewer's GPU device, which outlives this page
  useEffect(prepareInkViewport, []);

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
                {host === null && !remoteOnly && (
                  <Button size="sm" variant="outline" onClick={() => askToOpenInkProject("paste")}>
                    <LinkIcon />
                    <T>Open link…</T>
                  </Button>
                )}
                {canCreate && (
                  <InkOpenCloudDialog
                    key={requestHost}
                    environmentId={host}
                    requestHost={requestHost}
                    machine={showMachines ? destinationLabel : undefined}
                    disabled={openingKey !== null}
                    onOpen={openFolder}
                  />
                )}
                {showMachines && (
                  <Menu>
                    <MenuTrigger
                      disabled={openingKey !== null || folders.saving}
                      aria-label={gt`New projects on ${{ machine: destinationLabel }}`}
                      render={<Button size="sm" variant="outline" />}
                    >
                      <span className="max-w-44 truncate">{destinationLabel}</span>
                      <ChevronDownIcon />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      {machines.map(({ environmentId, label, connected }) => (
                        <MenuItem
                          key={environmentId}
                          disabled={!connected || !operableEnvironmentIds.has(environmentId)}
                          onClick={() =>
                            selectHost(environmentId === localEnvironmentId ? null : environmentId)
                          }
                        >
                          {label}
                          {environmentId === machineId && <CheckIcon className="ml-auto" />}
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                )}
                <Button
                  size="sm"
                  disabled={!canOpenFolder}
                  onClick={() => setNewProject({ kind: "blank" })}
                >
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
                canEditFolders && (
                  <ProjectFolderBar
                    controls={folders}
                    projects={here}
                    totalCount={gallery.length}
                  />
                )
              )}
              {(host !== null || remoteOnly) && !canOpenFolder && (
                <p role="status" className="mb-4 text-sm text-muted-foreground">
                  {machineId
                    ? gt`Check the connection and project access on this machine.`
                    : machines.length
                      ? gt`Choose where to create your projects.`
                      : gt`Connect a machine in Settings to open projects.`}
                </p>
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
              {gallery.length === 0 &&
              (startersFailed ||
                (requestHost === undefined &&
                  (host !== null || remoteOnly))) ? null : gallery.length === 0 &&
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
                    const owner = item.kind === "registered" ? hostOf(item.project) : host;
                    const ownerId = owner ?? localEnvironmentId;
                    const config = ownerId ? serverConfigs.get(ownerId) : undefined;
                    const machine = machines.find((entry) => entry.environmentId === ownerId);
                    return (
                      <li key={item.key} className="min-w-0">
                        <ProjectCard
                          folderProps={
                            owner === host && canEditFolders
                              ? projectFolderProps(folders, item.root)
                              : undefined
                          }
                          title={item.title}
                          environmentId={owner}
                          machine={showMachines ? machine?.label : undefined}
                          preview={item.kind === "example" ? item.preview : undefined}
                          starterView={starterView}
                          markStarter={
                            !starterView && item.kind === "example" && Boolean(item.starterId)
                          }
                          example={item.kind === "example" ? item.example : null}
                          onCopyExample={
                            canCreate
                              ? (example) => setNewProject({ kind: "example", example })
                              : undefined
                          }
                          summary={item.summary}
                          activityMs={item.activityMs}
                          nowMs={nowMs}
                          opening={openingKey === item.key}
                          priority={index < 6 ? "high" : undefined}
                          revealLabel={revealLabel}
                          onOpen={
                            item.kind !== "registered" && !canCreate
                              ? undefined
                              : () => openItem(item)
                          }
                          onReveal={
                            machine?.connected &&
                            operableEnvironmentIds.has(machine.environmentId) &&
                            config?.availableEditors?.includes("file-manager")
                              ? () => revealFolder(item.root, owner)
                              : undefined
                          }
                          onCopyPath={() => void copyFolderPath(item.root, owner)}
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
        environmentId={host}
        machine={showMachines ? destinationLabel : undefined}
        canOpen={canOpenFolder}
        onClose={() => setNewProject(null)}
        onOpen={openFolder}
      />
    </SidebarInset>
  );
}
