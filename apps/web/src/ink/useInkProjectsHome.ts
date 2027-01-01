import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { findProjectByPath } from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRouter } from "@tanstack/react-router";
import { msg } from "gt-react";
import { useEffect, useState } from "react";
import { create } from "zustand";

import { composerDraftHasUserContent, DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { m } from "../i18n/messages";
import { newProjectId } from "../lib/utils";
import {
  readProjects,
  readThreadShell,
  subscribeProjects,
  useDelegatedUnderParent,
  useVisibleThreadShells,
  waitForProject,
} from "../state/entities";
import { useConnectedEnvironmentIds, useEnvironment, useEnvironments } from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import {
  enqueueInkHomeSwitch,
  getInkCloudHeadersForHost,
  inkApiTarget,
  inkJsonRequest,
  type InkApiTarget,
} from "./inkApi";
import { useInkRequestHost } from "./useInkRequestHost";
import { syncRequest, type CloudFolder, type CloudPreview } from "./projectSyncApi";
import { isRecord } from "./inkUtil";
import { resolveBotActivity, resolveBotRoster } from "./botRoster.logic";
import { EMPTY_PROJECT_BOT_ROSTER, useBotRosterStore } from "./botRosterStore";
import {
  isSamePath,
  parseDiscoveredProjects,
  parseProjectSummaries,
  parseStarterExamples,
  type InkDiscoveredProject,
  type InkProjectSummary,
  type InkStarterExample,
} from "./inkProjectsHome.logic";
import { projectKeyOf } from "./useActiveInkProject";
import { startsWithDock } from "./workspaceDock";
import { useInkViewerStore } from "./viewer/viewerStore";

interface InkHomeDefaults {
  readonly defaultParentDir: string;
  readonly homeDir: string | null;
}

/** One environment's last project and example lists, kept across launches so Home paints at once. */
interface InkHomeSnapshot {
  readonly summaries: Readonly<Record<string, InkProjectSummary>>;
  readonly discovered: readonly InkDiscoveredProject[];
  readonly examples: readonly InkStarterExample[] | null;
  /** The server found no viewer engine, so it has no starters to offer. Not kept across launches. */
  readonly viewerMissing: boolean;
  readonly defaults: InkHomeDefaults | null;
}

/** Home's lists per environment: each host has its own folders, examples and home directory. */
interface InkHomeStore {
  readonly environments: Readonly<Record<string, InkHomeSnapshot>>;
  /** Leave a chosen machine selected across navigation, even while it is reconnecting. */
  readonly selectedHost?: EnvironmentId | null;
}

const EMPTY_HOME: InkHomeSnapshot = {
  summaries: {},
  discovered: [],
  examples: null,
  viewerMissing: false,
  defaults: null,
};
const LOCAL_HOME_KEY = "__local__";
const homeKeyOf = (environmentId: EnvironmentId | null | undefined): string =>
  environmentId ?? LOCAL_HOME_KEY;

const HOME_SNAPSHOT_KEY = "ink-build:home-snapshot:v2";
/** v1 kept one unkeyed bucket, only ever filled by this computer's server. */
const LEGACY_HOME_SNAPSHOT_KEY = "ink-build:home-snapshot:v1";

function parseHomeSnapshot(saved: unknown): InkHomeSnapshot {
  if (!isRecord(saved)) return EMPTY_HOME;
  const summaries: Record<string, InkProjectSummary> = {};
  for (const summary of parseProjectSummaries({ projects: saved.summaries })) {
    summaries[summary.root] = summary;
  }
  return {
    summaries,
    discovered: parseDiscoveredProjects({ projects: saved.discovered }).projects,
    examples: Array.isArray(saved.examples)
      ? parseStarterExamples({ examples: saved.examples })
      : null,
    viewerMissing: false,
    defaults: null,
  };
}

function readHomeSnapshot(): InkHomeStore {
  try {
    const raw = window.localStorage.getItem(HOME_SNAPSHOT_KEY);
    if (raw) {
      const saved: unknown = JSON.parse(raw);
      const environments: Record<string, InkHomeSnapshot> = {};
      if (isRecord(saved) && isRecord(saved.environments)) {
        for (const [key, snapshot] of Object.entries(saved.environments)) {
          environments[key] = parseHomeSnapshot(snapshot);
        }
      }
      return { environments };
    }
    const legacy = window.localStorage.getItem(LEGACY_HOME_SNAPSHOT_KEY);
    return {
      environments: legacy ? { [LOCAL_HOME_KEY]: parseHomeSnapshot(JSON.parse(legacy)) } : {},
    };
  } catch {
    return { environments: {} };
  }
}

const useInkHomeStore = create<InkHomeStore>(readHomeSnapshot);

/** Reloads the in-memory Home store from localStorage so tests can isolate snapshots cleanly. */
export function resetInkHomeStoreForTests(): void {
  useInkHomeStore.setState(readHomeSnapshot(), true);
}

function updateHome(key: string, update: (snapshot: InkHomeSnapshot) => Partial<InkHomeSnapshot>) {
  const { environments } = useInkHomeStore.getState();
  const current = environments[key] ?? EMPTY_HOME;
  const change = update(current);
  useInkHomeStore.setState({ environments: { ...environments, [key]: { ...current, ...change } } });
  if (change.summaries || change.discovered || change.examples !== undefined) {
    saveHomeSnapshot();
  }
}

function useInkHome<T>(
  environmentId: EnvironmentId | null | undefined,
  select: (snapshot: InkHomeSnapshot) => T,
): T {
  const key = homeKeyOf(environmentId);
  return useInkHomeStore((store) => select(store.environments[key] ?? EMPTY_HOME));
}

function saveHomeSnapshot() {
  try {
    const environments: Record<string, unknown> = {};
    for (const [key, snapshot] of Object.entries(useInkHomeStore.getState().environments)) {
      environments[key] = {
        summaries: Object.values(snapshot.summaries),
        discovered: snapshot.discovered,
        examples: snapshot.examples,
      };
    }
    window.localStorage.setItem(HOME_SNAPSHOT_KEY, JSON.stringify({ environments }));
    window.localStorage.removeItem(LEGACY_HOME_SNAPSHOT_KEY);
  } catch {
    // Storage full or blocked: Home still refreshes from the server.
  }
}

/** What the server answered, of an error `requestJson` threw for it. */
const errorAnswer = (error: unknown) =>
  error instanceof Error && "answer" in error && isRecord(error.answer) ? error.answer : null;

/**
 * The folder a New project request collided with, when the server says a project folder (not a
 * file) already holds that name. Its exact path, so Home never has to guess where it is.
 */
export function inkHomeFolderConflict(
  error: unknown,
): { readonly path: string; readonly name: string } | null {
  const { status, body } = errorAnswer(error) ?? {};
  if (status !== 409 || !isRecord(body)) return null;
  const { existingPath, existingName } = body;
  return typeof existingPath === "string" && typeof existingName === "string"
    ? { path: existingPath, name: existingName }
    : null;
}

/** One JSON round trip that throws the server's error (or a generic one) for an HTTP error. */
async function requestJson(
  url: string,
  body?: Record<string, unknown>,
  target?: InkApiTarget | null,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<Record<string, unknown>> {
  const response = await inkJsonRequest(url, body, target, {
    ...(signal ? { signal } : {}),
    ...(headers ? { headers } : {}),
  });
  if (response.ok) return response.body ?? {};
  throw Object.assign(
    new Error(
      typeof response.body?.error === "string"
        ? response.body.error
        : m(msg`Something went wrong (${{ status: response.status }}).`),
    ),
    { answer: { status: response.status, body: response.body } },
  );
}

/** A project folder and the environment whose host holds it (null: this computer's own server). */
export interface InkHomeFolder {
  readonly environmentId: EnvironmentId | null;
  readonly root: string;
  readonly archived?: boolean;
}

/** This computer's environment: its Home lists come from the same-origin server, not a remote host. */
export function useInkHomeLocalEnvironmentId(): EnvironmentId | null {
  return useAtomValue(localEnvironmentIdAtom);
}

export function useInkHomeRequestHost(environmentId?: EnvironmentId | null) {
  const connected = useConnectedEnvironmentIds();
  const target = useInkRequestHost(environmentId);
  return environmentId && !connected.includes(environmentId) ? undefined : target;
}

export function useInkHomeSelection() {
  const selectedHost = useInkHomeStore((store) => store.selectedHost);
  return {
    selectedHost,
    selectHost: (host: EnvironmentId | null) => useInkHomeStore.setState({ selectedHost: host }),
  };
}

export function useInkHomeMachines() {
  return useEnvironments().environments.map(({ environmentId, label, connection }) => ({
    environmentId,
    label,
    connected: connection.phase === "connected",
  }));
}

/** Ask only the selected Ink Build host whether it offers sync. Listing private projects is opt-in. */
export function useInkHomeCloud(requestHost: EnvironmentId | null) {
  const [access, setAccess] = useState<"managed" | "account" | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read this host's local configuration without sending a cloud credential
  useEffect(() => {
    const controller = new AbortController();
    void syncRequest<{ configured: boolean; managed: boolean }>(
      inkApiTarget(requestHost),
      "/api/ink/cloud/sync",
      undefined,
      controller.signal,
    )
      .then(({ configured, managed }) => {
        if (configured && !controller.signal.aborted) setAccess(managed ? "managed" : "account");
      })
      .catch(() => undefined); // Older and offline hosts still open local folders.
    return () => controller.abort();
  }, [requestHost]);
  return access;
}

/**
 * Summaries for these folders, each asked of its own host whenever the set changes. Two hosts can
 * hold the same path, so read a host's summaries with the returned `summariesOn(environmentId)`.
 */
export function useInkProjectSummaries(allFolders: readonly InkHomeFolder[]) {
  const environments = useInkHomeStore((store) => store.environments);
  const localRequestHost = useInkHomeRequestHost(null);
  const connected = useConnectedEnvironmentIds();
  const folders = allFolders.filter(
    ({ environmentId }) => !environmentId || connected.includes(environmentId),
  );
  // Ignore changes in display order, but refresh a restored card even if its folder
  // stayed in the list as an archived alias. Preserve priority above the server's cap.
  const key = JSON.stringify(
    folders.length > 200
      ? folders
      : folders.toSorted(
          (a, b) =>
            homeKeyOf(a.environmentId).localeCompare(homeKeyOf(b.environmentId)) ||
            a.root.localeCompare(b.root),
        ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads project folders from each environment's server whenever the listed projects change
  useEffect(() => {
    const requested: InkHomeFolder[] = JSON.parse(key);
    const hosts = new Map<EnvironmentId | null, string[]>();
    for (const { environmentId, root } of requested) {
      const roots = hosts.get(environmentId);
      if (roots) roots.push(root);
      else hosts.set(environmentId, [root]);
    }
    const controller = new AbortController();
    for (const [environmentId, roots] of hosts) {
      const requestHost = environmentId ?? localRequestHost;
      if (requestHost === undefined) continue;
      const target = inkApiTarget(requestHost);
      void requestJson("/api/ink/home/projects", { roots }, target, controller.signal)
        .then((answer) => {
          if (controller.signal.aborted) return;
          const next: Record<string, InkProjectSummary> = {};
          for (const summary of parseProjectSummaries(answer)) next[summary.root] = summary;
          updateHome(homeKeyOf(environmentId), (home) => ({
            summaries: { ...home.summaries, ...next },
          }));
        })
        .catch(() => undefined);
    }
    return () => controller.abort();
  }, [key, localRequestHost]);
  return (environmentId: EnvironmentId | null): Readonly<Record<string, InkProjectSummary>> =>
    environments[homeKeyOf(environmentId)]?.summaries ?? EMPTY_HOME.summaries;
}

// Creating a project also starts a scan, independent of the Home screen's lifetime.
const latestDiscovery = new Map<string, symbol>();

/** Refreshes auto-discovered managed projects from `~/.ink-build/projects` (or `INK_PROJECTS_DIR`). */
async function refreshDiscoveredProjects(
  signal?: AbortSignal,
  environmentId?: EnvironmentId | null,
  requestHost?: EnvironmentId | null,
): Promise<void> {
  const key = homeKeyOf(environmentId);
  const scan = Symbol();
  latestDiscovery.set(key, scan);
  try {
    const target = inkApiTarget(requestHost ?? environmentId);
    const body = await requestJson("/api/ink/home/discovered", undefined, target, signal);
    if (signal?.aborted || latestDiscovery.get(key) !== scan || !Array.isArray(body.projects))
      return;
    const { projects } = parseDiscoveredProjects(body);
    updateHome(key, (home) => {
      const summaries: Record<string, InkProjectSummary> = { ...home.summaries };
      for (const project of projects) summaries[project.root] = project;
      return { discovered: projects, summaries };
    });
  } catch {
    // Keep the cached list when the host is unreachable.
  } finally {
    if (latestDiscovery.get(key) === scan) latestDiscovery.delete(key);
  }
}

/** Auto-discovered projects inside the managed projects folder, refreshed on mount and focus. */
export function useInkDiscoveredProjects(
  environmentId?: EnvironmentId | null,
): readonly InkDiscoveredProject[] {
  const discovered = useInkHome(environmentId, (home) => home.discovered);
  const requestHost = useInkHomeRequestHost(environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scans the local managed projects folder on Home open and window focus
  useEffect(() => {
    if (requestHost === undefined) return;
    let controller = new AbortController();
    const run = () => {
      controller.abort();
      controller = new AbortController();
      void refreshDiscoveredProjects(controller.signal, environmentId, requestHost);
    };
    run();
    const onFocus = () => run();
    const onVisibility = () => {
      if (document.visibilityState === "visible") run();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      controller.abort();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [environmentId, requestHost]);
  return discovered;
}

/** A failed first scan is not an empty catalog. Keep cached cards usable during a retry. */
export function useInkStarterExamples(environmentId?: EnvironmentId | null) {
  const examples = useInkHome(environmentId, (home) => home.examples);
  const viewerMissing = useInkHome(environmentId, (home) => home.viewerMissing);
  const requestHost = useInkHomeRequestHost(environmentId);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<{ key: string; attempt: number }>();
  const key = homeKeyOf(environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the bundled example list from the environment server each time Home opens
  useEffect(() => {
    if (requestHost === undefined) return;
    const controller = new AbortController();
    const target = inkApiTarget(requestHost);
    const apply = (body: Record<string, unknown> | null) => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(body?.examples)) {
        setFailure({ key, attempt });
        return;
      }
      setFailure(undefined);
      updateHome(key, () => ({
        examples: parseStarterExamples(body),
        viewerMissing: body?.viewerMissing === true,
      }));
    };
    void requestJson("/api/ink/examples", undefined, target, controller.signal).then(apply, () =>
      apply(null),
    );
    return () => controller.abort();
  }, [attempt, key, requestHost]);
  return {
    examples,
    viewerMissing,
    failed: failure?.key === key && failure.attempt === attempt,
    retry: () => setAttempt((value) => value + 1),
  };
}

/** Where new project folders go by default (null until the server answers). */
export function useInkHomeDefaults(environmentId?: EnvironmentId | null): InkHomeDefaults | null {
  const defaults = useInkHome(environmentId, (home) => home.defaults);
  const known = defaults !== null;
  const requestHost = useInkHomeRequestHost(environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks each environment server once per session for its default projects folder
  useEffect(() => {
    if (known || requestHost === undefined) return;
    const controller = new AbortController();
    const key = homeKeyOf(environmentId);
    const target = inkApiTarget(requestHost);
    void requestJson("/api/ink/home/defaults", undefined, target, controller.signal)
      .then(({ defaultParentDir, homeDir }) => {
        if (controller.signal.aborted || typeof defaultParentDir !== "string") return;
        updateHome(key, () => ({
          defaults: { defaultParentDir, homeDir: typeof homeDir === "string" ? homeDir : null },
        }));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [known, environmentId, requestHost]);
  return defaults;
}

/** Bumps per Home open, so an open the user has since replaced never sends or overtakes a newer one. */
let latestEngineSwitch = 0;

/**
 * Points ink-engine at the project, opening `model` there when given. Never throws.
 * Serializes writes per host without aborting in-flight server requests so a slow A switch finishes
 * before B starts, and skips follow-up opens once superseded by another open or model pick.
 */
function switchEngineProject(
  root: string,
  model: string | null,
  target?: InkApiTarget | null,
): Promise<void> {
  const generation = ++latestEngineSwitch;
  const startOpenTicket = useInkViewerStore.getState().openingModelTicket;
  return enqueueInkHomeSwitch(target, async () => {
    if (generation !== latestEngineSwitch) return;
    const open = (named: { readonly model?: string }) =>
      requestJson("/api/ink/project", { project: root, ...named }, target);
    const state = await open(model ? { model } : {}).catch((error: unknown) =>
      // A card can name a model that has gone since: the project then opens on its own first one.
      model && errorAnswer(error)?.status === 403 ? open({}).catch(() => null) : null,
    );
    if (
      !state ||
      generation !== latestEngineSwitch ||
      useInkViewerStore.getState().openingModelTicket !== startOpenTicket ||
      !model ||
      isSamePath(typeof state.fileAbs === "string" ? state.fileAbs : null, model)
    ) {
      return state;
    }
    // Engines that predate `model` on `/project` open it here instead.
    return requestJson("/api/ink/open", { file: model }, target).catch(() => state);
  });
}

export interface InkFolderRequest {
  readonly path: string;
  /** Project title for a folder T3 does not know yet. */
  readonly title: string;
  /** The model to open once the project is active. */
  readonly model?: string | null;
}

// Until the first send there is no bot in the roster. Older versions could
// leave the user's draft behind a newer, empty one when reopening from Home.
function unsentFirstMessage(project: EnvironmentProject): DraftId | null {
  const store = useComposerDraftStore.getState();
  let latest: { id: DraftId; createdAt: string } | null = null;
  for (const [id, draft] of Object.entries(store.draftThreadsByThreadKey)) {
    if (
      draft.environmentId !== project.environmentId ||
      draft.projectId !== project.id ||
      draft.group ||
      draft.promotedTo ||
      store.sendingDraftsByThreadKey[id] ||
      !composerDraftHasUserContent(store.draftsByThreadKey[id]) ||
      readThreadShell(scopeThreadRef(draft.environmentId, draft.threadId))
    ) {
      continue;
    }
    if (!latest || draft.createdAt >= latest.createdAt) {
      latest = { id: DraftId.make(id), createdAt: draft.createdAt };
    }
  }
  return latest?.id ?? null;
}

/**
 * Opening projects from Home: make the project active for the sidebar and ink-engine, then land
 * on its primary bot (or a fresh one).
 */
export function useInkProjectOpener(host: EnvironmentId | null = null) {
  const router = useRouter();
  const threads = useVisibleThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const rosters = useBotRosterStore((store) => store.rosters);
  const setActiveProject = useBotRosterStore((store) => store.setActiveProject);
  const handleNewThread = useNewThreadHandler();
  const localId = useInkHomeLocalEnvironmentId();
  const destination = useEnvironment(host ?? localId);
  const canOperate = useEnvironmentScope(host ?? localId, AuthOrchestrationOperateScope);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    label: "project unarchive",
  });

  // Home has no live stage (it unloads the last project's), so nothing stale can flash here. The
  // project's own engine is told of the model before anything is drawn: drawing the project's page
  // takes a fifth of a second, and the model waits on the engine. Where no bot can be started after
  // all, that engine is left idle, and is stopped as any other.
  const openProject = async (project: EnvironmentProject, model?: string | null) => {
    const target = { environmentId: project.environmentId, projectId: project.id };
    void switchEngineProject(project.workspaceRoot, model ?? null, target);
    setActiveProject(projectKeyOf(project));
    const primary = resolveBotRoster({
      threads,
      environmentId: project.environmentId,
      projectId: project.id,
      roster: rosters[projectKeyOf(project)] ?? EMPTY_PROJECT_BOT_ROSTER,
      delegatedUnderParent,
    }).primary;
    // The desktop dock reveals questions and approvals beside the model.
    // Keep chat in front when a request has no dock to appear in.
    const inDock =
      startsWithDock() && (primary?.hasPendingUserInput || primary?.hasPendingApprovals);
    useInkViewerStore
      .getState()
      .setOpen(!primary || inDock || resolveBotActivity(primary) !== "waiting");
    if (primary) {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(primary.environmentId, primary.id)),
      });
      return;
    }
    const draftId = unsentFirstMessage(project);
    if (draftId) {
      await router.navigate({ to: "/draft/$draftId", params: { draftId } });
      return;
    }
    const opened = await handleNewThread(scopeProjectRef(project.environmentId, project.id));
    if (opened === null) throw new Error(m(msg("Couldn’t start a bot in that project.")));
  };

  const canOpenFolder = destination?.connection.phase === "connected" && canOperate;
  /** A path only has meaning on the machine that answered the folder request. */
  const openFolder = async ({ path, title, model }: InkFolderRequest) => {
    if (!canOpenFolder) {
      throw new Error(m(msg("Check the connection and project access on this machine.")));
    }
    const environmentId = destination.environmentId;
    const existing = findProjectByPath(
      readProjects().filter((project) => project.environmentId === environmentId),
      path,
    );
    if (existing) {
      if (existing.archivedAt != null) {
        void updateProject({
          environmentId,
          input: { projectId: existing.id, archived: false },
        });
      }
      await openProject(existing, model);
      return;
    }
    const projectId = newProjectId();
    const result = await createProject({
      environmentId,
      input: {
        projectId,
        title,
        workspaceRoot: path,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      throw error instanceof Error ? error : new Error(m(msg("Couldn’t add the project.")));
    }
    await openProject(await waitForProject(scopeProjectRef(environmentId, projectId)), model);
  };

  return { openProject, openFolder, canOpenFolder };
}

/** The local desktop transport has an ID, even though its Home cache key is null. */
type HomeDestination = {
  readonly environmentId?: EnvironmentId | null;
  readonly requestHost: EnvironmentId | null;
};

/** Only a completed download or a folder already linked on this host belongs in Home. */
export async function openCloudProject(
  { environmentId, requestHost }: HomeDestination,
  body: {
    readonly installationId: string;
    readonly accountId: string;
    readonly projectId: string;
    readonly expectedSave: number;
    readonly release?: number;
    readonly confirm?: string;
  },
  signal: AbortSignal,
) {
  const result = await syncRequest<CloudPreview | CloudFolder>(
    inkApiTarget(requestHost),
    "/api/ink/home/open-cloud",
    body,
    signal,
  );
  signal.throwIfAborted();
  if ("path" in result) void refreshDiscoveredProjects(undefined, environmentId, requestHost);
  return result;
}

async function createHomeProject<T>(
  url: string,
  { environmentId = null, requestHost, ...body }: HomeDestination & Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<T> {
  const result = await requestJson(url, body, inkApiTarget(requestHost), undefined, headers);
  void refreshDiscoveredProjects(undefined, environmentId, requestHost);
  return result as unknown as T;
}

/** `POST /api/ink/home/create-project`: the new folder's path and display name. */
export function createProjectFolder(
  input: HomeDestination & {
    readonly name: string;
    readonly parentDir?: string;
  },
): Promise<{ readonly path: string; readonly name: string }> {
  return createHomeProject("/api/ink/home/create-project", input);
}

/** `POST /api/ink/home/copy-example`: the copy's folder, display name and entry model. */
export async function copyExampleToProject(
  input: HomeDestination & {
    readonly exampleId: string;
    readonly name: string;
    readonly parentDir?: string;
  },
): Promise<InkFolderRequest> {
  const { path, name, primaryModelPath } = await createHomeProject<{
    path: string;
    name: string;
    primaryModelPath: string;
  }>("/api/ink/home/copy-example", input);
  return { path, title: name, model: primaryModelPath };
}

/** `POST /api/ink/home/open-published`: downloads a published release into a new folder. */
export async function downloadPublishedProject(input: {
  readonly owner: string;
  readonly project: string;
  readonly release: number | null;
  readonly origin: string | null;
  readonly requestHost: EnvironmentId | null;
}): Promise<InkFolderRequest & { readonly underGit: boolean }> {
  const { path, name, primaryModelPath, underGit } = await createHomeProject<{
    path: string;
    name: string;
    primaryModelPath: string;
    underGit: boolean;
  }>(
    "/api/ink/home/open-published",
    input,
    await getInkCloudHeadersForHost(inkApiTarget(input.requestHost)),
  );
  return { path, title: name, model: primaryModelPath, underGit };
}

/** `POST /api/ink/home/reveal`: reveals a project folder in the OS file manager. */
export async function revealProjectFolder(
  path: string,
  environmentId: EnvironmentId | null,
): Promise<{ readonly revealed: boolean; readonly path: string; readonly reason?: string }> {
  const answer = await requestJson("/api/ink/home/reveal", { path }, inkApiTarget(environmentId));
  return {
    revealed: answer.revealed === true,
    path: typeof answer.path === "string" ? answer.path : path,
    ...(typeof answer.reason === "string" ? { reason: answer.reason } : {}),
  };
}

/**
 * The `archivedAt` stamp a project carries once its archive reaches this client, or null if it
 * has not arrived in time. Undo reverses only the archive that set this exact stamp.
 */
export function waitForArchiveStamp(
  project: Pick<EnvironmentProject, "environmentId" | "id">,
  timeoutMs = 5_000,
): Promise<string | null> {
  const read = () => readArchiveStamp(project);
  const now = read();
  if (now !== null) return Promise.resolve(now);
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | null = null;
    const finish = (stamp: string | null) => {
      window.clearTimeout(timeout);
      unsubscribe?.();
      resolve(stamp);
    };
    const timeout = window.setTimeout(() => finish(null), timeoutMs);
    unsubscribe = subscribeProjects(() => {
      const stamp = read();
      if (stamp !== null) finish(stamp);
    });
  });
}

/** The project's current `archivedAt`, as this client last heard it. */
export function readArchiveStamp(
  project: Pick<EnvironmentProject, "environmentId" | "id">,
): string | null {
  return (
    readProjects().find(
      (candidate) =>
        candidate.environmentId === project.environmentId && candidate.id === project.id,
    )?.archivedAt ?? null
  );
}
