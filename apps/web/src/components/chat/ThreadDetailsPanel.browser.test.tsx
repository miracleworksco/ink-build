import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthSourceControlWriteScope, type AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { VcsRef } from "@t3tools/contracts/git";
import { ThreadIssueLink } from "@t3tools/contracts/issue";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const decodeIssueLink = Schema.decodeUnknownSync(ThreadIssueLink);
const SCRATCH_ROOT = "/home/user/.t3/scratch";

const state = vi.hoisted(() => ({
  workspaceRoot: "",
  folder: "",
  pullRequests: [] as unknown[],
  issues: [] as unknown[],
  configLoaded: true,
  configAtom: null as unknown,
  hasServerThread: true,
  statusAtom: null as unknown,
  refsAtom: null as unknown,
  commitHook: Promise.withResolvers<{ createdBranch?: string }>(),
}));

// The read of t3.json is a cache: a re-read is the only way to see what is on disk now.
const t3File = vi.hoisted(() => ({
  disk: "",
  cached: "",
  listeners: new Set<() => void>(),
}));

vi.mock(import("~/components/files/projectFilesQueryState"), async (importOriginal) => {
  const actual = await importOriginal();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    useProjectFileQuery: ((_environmentId: unknown, _cwd: string, relativePath: string | null) => {
      const contents = useSyncExternalStore(
        (listener) => {
          t3File.listeners.add(listener);
          return () => t3File.listeners.delete(listener);
        },
        () => t3File.cached,
      );
      const refresh = () => {
        t3File.cached = t3File.disk;
        for (const listener of t3File.listeners) listener();
      };
      const data =
        relativePath === "t3.json" && contents !== ""
          ? { relativePath, contents, byteLength: contents.length, truncated: false }
          : null;
      return {
        data,
        error: null,
        isPending: false,
        readError: null,
        isNotFile: false,
        isFile: data !== null,
        refresh,
      };
    }) as never,
  };
});

vi.mock(import("~/state/entities"), async (importOriginal) => {
  const threadShell = (ref: unknown) =>
    ref === null || !state.hasServerThread
      ? null
      : {
          id: "thread",
          environmentId: "environment",
          projectId: "project",
          worktreePath: state.folder,
          branch: null,
          runtime: null,
          pullRequests: state.pullRequests,
          issues: state.issues,
        };
  return {
    ...(await importOriginal()),
    useProject: ((ref: unknown) =>
      ref === null
        ? null
        : {
            id: "project",
            environmentId: "environment",
            title: state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain",
            workspaceRoot: state.workspaceRoot,
            scripts: [],
          }) as never,
    useProjects: (() => []) as never,
    useQuietThreadShell: threadShell as never,
    readThreadShell: threadShell as never,
    useThreadIssueLinks: (() => state.issues) as never,
    useServerConfigs: (() =>
      new Map(
        state.configLoaded
          ? [
              [
                EnvironmentId.make("environment"),
                {
                  scratchWorkspaceRoot: SCRATCH_ROOT,
                  environment: { capabilities: { pullRequests: true } },
                },
              ],
            ]
          : [],
      )) as never,
    useServerConfigEnvironmentIds: () =>
      new Set(state.configLoaded ? [EnvironmentId.make("environment")] : []),
  };
});
vi.mock(import("~/state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => state.configAtom) as never,
    },
  };
});
vi.mock(import("~/state/session"), async (importOriginal) => {
  const actual = await importOriginal();
  const session = Atom.make(
    AsyncResult.success({
      authenticated: true,
      scopes: [AuthSourceControlWriteScope],
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["bearer-access-token"],
        sessionCookieName: "t3_session",
      },
    } as const satisfies AuthSessionState),
  );
  return {
    ...actual,
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: (() => session) as never,
    },
    useEnvironmentScope: (_environmentId, scope) => scope === AuthSourceControlWriteScope,
    readEnvironmentScope: (_environmentId, scope) => scope === AuthSourceControlWriteScope,
  };
});
// Neither folder is a repository by default, which is what the server reports for both.
vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  const notARepo = Atom.make(
    AsyncResult.success({
      isRepo: false,
      hasPrimaryRemote: false,
      isDefaultRef: false,
      refName: null,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: false,
      aheadCount: 0,
      behindCount: 0,
      aheadOfDefaultCount: 0,
      pr: null,
    }),
  );
  return {
    ...actual,
    vcsEnvironment: {
      ...actual.vcsEnvironment,
      status: (() => state.statusAtom ?? notARepo) as never,
      listRefs: (() => state.refsAtom) as never,
      refreshLocalStatusForPicker: {
        ...actual.vcsEnvironment.refreshLocalStatusForPicker,
        run: () => Effect.void,
      } as never,
      switchRef: {
        ...actual.vcsEnvironment.switchRef,
        run: (_registry: unknown, target: { input: { refName: string } }) =>
          Effect.succeed({ refName: target.input.refName }),
      } as never,
    },
    // Every commit waits for the hook, which rejects it.
    vcsActionManager: {
      ...actual.vcsActionManager,
      runStackedAction: () => ({
        label: "commit",
        run: (_registry, input) =>
          Effect.promise(() => state.commitHook.promise).pipe(
            Effect.tap((created) =>
              Effect.sync(() =>
                input.onProgress?.({
                  actionId: input.actionId,
                  cwd: state.folder,
                  action: input.action,
                  kind: "action_failed",
                  phase: "commit",
                  message: "Rejected by hook",
                  ...created,
                }),
              ),
            ),
            Effect.andThen(Effect.fail("Rejected by hook")),
          ),
      }),
    },
  };
});

// Lineage / Subagents and Automations read live server state; their own tests cover that. Here
// they stand in as the same sections, so the card's composition and density are what is tested.
vi.mock(import("./ThreadRelationshipsControl"), async (importOriginal) => {
  const { ThreadDetailsSection } = await import("./ThreadDetailsSection");
  return {
    ...(await importOriginal()),
    ThreadRelationshipsPanel: (() => (
      <ThreadDetailsSection
        headingId="stub-subagents-heading"
        title="Subagents"
        data-thread-relationships-panel
      >
        <div className="px-2.5 text-xs">Fillet worker</div>
      </ThreadDetailsSection>
    )) as never,
  };
});
vi.mock(import("./ThreadAutomationsPanel"), async (importOriginal) => {
  const { ThreadDetailsSection } = await import("./ThreadDetailsSection");
  return {
    ...(await importOriginal()),
    ThreadAutomationsPanel: (() => (
      <ThreadDetailsSection
        headingId="stub-automations-heading"
        title="Automations"
        data-thread-automations-panel
      >
        <div className="px-2.5 text-xs">Nightly checks</div>
      </ThreadDetailsSection>
    )) as never,
  };
});

import "../../index.css";

import { render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useRightPanelStore } from "../../rightPanelStore";
import { GitActionsControl } from "../GitActionsControl";
import { PopoverCreateHandle } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsPanel } from "./ThreadDetailsPanel";
import { updateClientSettings } from "../../hooks/useSettings";
import { useInkViewerStore } from "../../ink/InkViewerOverlay";
import type { BomReport } from "../../ink/inkProcurement.types";
import { useInkExportStore } from "../../ink/useInkExport";
import { useInkProcurementStore } from "../../ink/useInkProcurement";
import type { TaskListPlan } from "../../session-logic";
import { RESET_THREAD_DETAILS_ITEMS } from "./threadDetailsItems";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const container = { width: 1200, height: 800 };

function setup(input: {
  workspaceRoot: string;
  folder: string;
  pullRequests?: ThreadPullRequestLink[];
  issues?: ThreadIssueLink[];
  configLoaded?: boolean;
  hasServerThread?: boolean;
  repo?: { currentBranch: string; refs: readonly VcsRef[] };
  workingTree?: { insertions: number; deletions: number; files?: readonly string[] };
  draftId?: DraftId;
}) {
  state.configLoaded = input.configLoaded ?? true;
  if (state.configAtom === null) {
    state.configAtom = Atom.make<unknown>(undefined);
  }
  appAtomRegistry.set(
    state.configAtom as Atom.Writable<unknown>,
    state.configLoaded
      ? {
          scratchWorkspaceRoot: SCRATCH_ROOT,
          environment: { capabilities: { pullRequests: true } },
          settings: {},
        }
      : undefined,
  );
  state.workspaceRoot = input.workspaceRoot;
  state.folder = input.folder;
  state.pullRequests = input.pullRequests ?? [];
  state.issues = input.issues ?? [];
  state.hasServerThread = input.hasServerThread ?? true;
  state.statusAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          isRepo: true,
          hasPrimaryRemote: true,
          isDefaultRef: false,
          refName: input.repo.currentBranch,
          hasWorkingTreeChanges: input.workingTree !== undefined,
          workingTree: {
            rootPath: input.workspaceRoot,
            files: (input.workingTree?.files ?? []).map((path) => ({
              path,
              insertions: 1,
              deletions: 0,
            })),
            insertions: input.workingTree?.insertions ?? 0,
            deletions: input.workingTree?.deletions ?? 0,
          },
          hasUpstream: false,
          aheadCount: 0,
          behindCount: 0,
          aheadOfDefaultCount: 0,
          pr: null,
        }),
      )
    : null;
  state.refsAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          refs: input.repo.refs,
          isRepo: true,
          hasPrimaryRemote: true,
          nextCursor: null,
          totalCount: input.repo.refs.length,
        }),
      )
    : null;
  state.commitHook = Promise.withResolvers();
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => {
      if (input.draftId) useComposerDraftStore.getState().clearDraftThread(input.draftId);
      anchor.remove();
    },
  };
}

const machines = (["This Mac", "Server"] as const).map((label, index) => ({
  environmentId: EnvironmentId.make(index === 0 ? "environment" : "other"),
  projectId: ProjectId.make("project"),
  label,
  isPrimary: index === 0,
  machine: "server" as const,
}));

function Panel({
  fixture,
  draftId,
  draftEnvMode,
  worktreePath,
  isGitRepo = false,
  offersWorkspaceModes = false,
  forceNewWorktree = false,
  onMachines = false,
  withScripts = false,
  ink = false,
  height = 400,
  taskList = null,
}: {
  fixture: ReturnType<typeof setup>;
  draftId?: DraftId;
  /** Renders an unsent draft in this mode instead of a started thread. */
  draftEnvMode?: "local" | "worktree";
  worktreePath?: string | null;
  isGitRepo?: boolean;
  offersWorkspaceModes?: boolean;
  forceNewWorktree?: boolean;
  onMachines?: boolean;
  withScripts?: boolean;
  /** Ink Build: its model sections in, Git, editor and script sections out. */
  ink?: boolean;
  height?: number;
  taskList?: TaskListPlan | null;
}) {
  const placement = { x: 908, y: 0, right: 12, width: 280, height } as const;
  const noop = () => {};
  const scriptResult = async () => ({ ok: true }) as never;
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ChatCanvasContext
        value={{
          container,
          lane: { padding: 48, minChatWidth: 640 },
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          measureDetailsCard: noop,
          detailsCardTopInset: 0,
          preferredDetailsCard: placement,
          detailsCardPlacement: placement,
        }}
      >
        <ThreadDetailsPanel
          anchor={fixture.anchor}
          handle={fixture.handle}
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          projectId={ProjectId.make("project")}
          {...(draftId ? { draftId } : {})}
          composerDraftTarget={draftId ?? threadRef}
          worktreePath={
            worktreePath !== undefined
              ? worktreePath
              : draftEnvMode === undefined
                ? state.folder
                : null
          }
          isServerThread={draftEnvMode === undefined}
          activeProjectName={state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain"}
          activeProjectScripts={withScripts ? [] : undefined}
          preferredScriptId={null}
          keybindings={[]}
          availableEditors={[]}
          showOpenInPicker={false}
          openInShortcutEnabled={false}
          gitCwd={state.folder}
          workspaceMutationId={null}
          isGitRepo={isGitRepo}
          offersWorkspaceModes={offersWorkspaceModes}
          forceNewWorktree={forceNewWorktree}
          envLocked={draftEnvMode === undefined}
          availableEnvironments={onMachines ? machines : []}
          {...(onMachines ? { onEnvironmentChange: noop } : {})}
          onEnvModeChange={noop}
          envMode={draftEnvMode ?? "local"}
          startFromOrigin={false}
          onStartFromOriginChange={noop}
          onComposerFocusRequest={noop}
          onRunProjectScript={noop}
          onAddProjectScript={scriptResult}
          onUpdateProjectScript={scriptResult}
          onDeleteProjectScript={scriptResult}
          usage={{} as never}
          taskList={taskList}
          {...(ink
            ? { showInkModelDetails: true, showCodeWorkflow: false, showEditorAndScripts: false }
            : {})}
        />
      </ChatCanvasContext>
    </RegistryContext.Provider>
  );
}

it("updates the draft base branch instead of checking out a previous worktree when forceNewWorktree is set", async () => {
  const worktreePath = "/work/repo/.t3/worktrees/prev";
  const draftId = DraftId.make("multi-model-draft");
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: worktreePath,
    hasServerThread: false,
    repo: {
      currentBranch: "t3/previous",
      refs: [
        { name: "t3/previous", current: true, isDefault: false, worktreePath },
        { name: "feature", current: false, isDefault: false, worktreePath: null },
        { name: "main", current: false, isDefault: true, worktreePath: "/work/repo" },
      ],
    },
    draftId,
  });
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(
    scopeProjectRef(threadRef.environmentId, ProjectId.make("project")),
    draftId,
  );
  store.setDraftThreadContext(draftId, {
    branch: "t3/previous",
    worktreePath,
    envMode: "worktree",
  });

  await using _screen = await render(
    <Panel
      fixture={fixture}
      draftId={draftId}
      draftEnvMode="worktree"
      worktreePath={worktreePath}
      isGitRepo
      offersWorkspaceModes
      forceNewWorktree
    />,
  );

  const branchTrigger = page.getByRole("combobox", { name: /^Branch:/ });
  await expect.element(branchTrigger).toHaveAccessibleName("Branch: From t3/previous");
  await branchTrigger.click();
  await page.getByRole("option", { name: "feature", exact: true }).click();

  await expect.element(branchTrigger).toHaveAccessibleName("Branch: From feature");
  expect(useComposerDraftStore.getState().getDraftSession(draftId)).toMatchObject({
    branch: "feature",
    worktreePath: null,
    envMode: "worktree",
  });
});

const INK_PROJECT = "/work/gimbal";
const INK_REVISION = 3;
const INK_BOM: BomReport = {
  schema_version: "1.0.0",
  assembly_name: "Gimbal",
  source_file: "gimbal.ink",
  load_ms: 1,
  extract_ms: 1,
  total_placed_instances: 1,
  total_line_items: 1,
  buy_by_vendor: [
    {
      vendor: "McMaster-Carr",
      matched_vendor: true,
      line_count: 1,
      total_quantity: 2,
      priced_subtotal_usd: 9,
      order_subtotal_usd: 9,
      priced_lines: 1,
      unpriced_lines: 0,
      items: [
        {
          id: "bearing",
          name: "Ball bearing 608",
          category: "mechanical",
          vendor: "McMaster-Carr",
          has_vendor: true,
          quantity: 2,
          source: "catalog_scope",
          sku: "5972K91",
          price: { currency: "USD", basis: "each", unit_price: 4.5 },
          order_cost: 9,
        },
      ],
    },
  ],
  print_3d: [],
  cnc_laser: [],
  pcb_fab: [],
  unclassified: [],
  summary: {} as BomReport["summary"],
};
const TASKS = {
  kind: "todo_list",
  status: "active",
  steps: [
    { id: "wall", text: "Thicken the yoke wall", status: "completed" },
    { id: "checks", text: "Re-run clearance checks", status: "running" },
  ],
} as unknown as TaskListPlan;

/** An open Ink model in this project, with its BOM and export options already at its revision. */
async function seedInk(): Promise<AsyncDisposable> {
  useInkViewerStore.setState({
    engineState: {
      project: INK_PROJECT,
      fileAbs: `${INK_PROJECT}/gimbal.ink`,
      file: "gimbal.ink",
      modelName: "Gimbal",
      bundleRevision: INK_REVISION,
      catalog: [],
      // Omitting this field adds the legacy engine’s on-demand requirements row.
      declaredRequirements: [],
      checks: [
        { name: "Clearance", status: "pass", detail: "" },
        { name: "Interference", status: "fail", detail: "screw hits the bearing" },
      ],
      overlays: [],
    },
  });
  // Same revision as the engine, so the syncs see nothing to refetch.
  useInkProcurementStore.setState({
    revision: INK_REVISION,
    bom: { status: "ready", value: INK_BOM },
    plan: {
      status: "unavailable",
      unavailable: { available: false, reason: "plugin-missing", plugin: "buy", hint: "" },
    },
    live: { status: "idle" },
    exported: { status: "idle" },
  });
  useInkExportStore.setState({ revision: INK_REVISION });
  await updateClientSettings({ threadDetailsItems: { tasks: true } });
  return {
    [Symbol.asyncDispose]: async () => {
      await updateClientSettings(RESET_THREAD_DETAILS_ITEMS);
      useInkViewerStore.setState({ engineState: null });
    },
  };
}

it("composes Ink's model sections with T3's subagents, automations and tasks, without Git or editors", async () => {
  using fixture = setup({
    workspaceRoot: INK_PROJECT,
    folder: INK_PROJECT,
    repo: {
      currentBranch: "main",
      refs: [{ name: "main", current: true, isDefault: true, worktreePath: INK_PROJECT }],
    },
  });
  await using _ink = await seedInk();
  const panel = (height: number) => (
    <Panel
      fixture={fixture}
      height={height}
      ink
      isGitRepo
      offersWorkspaceModes
      withScripts
      taskList={TASKS}
    />
  );
  await using screen = await render(panel(640));

  // Ink's sections lead the card.
  await expect.element(screen.getByRole("heading", { name: "Model" })).toBeVisible();
  await expect.element(screen.getByText("Gimbal")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Export…" })).toBeVisible();
  expect(screen.getByRole("button", { name: "1 to order · $9.00" }).query()).toBeNull();
  await expect.element(screen.getByRole("heading", { name: "Checks" })).toBeVisible();
  await expect.element(screen.getByText("1 check failed")).toBeVisible();

  // T3's own sections follow at full density, so none of them is squeezed out.
  await expect.element(screen.getByRole("heading", { name: "Subagents" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Automations" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Tasks" })).toBeVisible();
  const card = screen.container.ownerDocument.querySelector("[data-thread-details-panel]");
  expect(card?.getAttribute("data-density")).toBe("full");
  const blocks = [
    ...screen.container.ownerDocument.querySelectorAll<HTMLElement>(
      "[data-thread-details-block-id]",
    ),
  ].map((block) => block.dataset.threadDetailsBlockId);
  expect(blocks).toEqual(["automations", "relationships", "tasks"]);
  // T3's own divider separates Ink's sections from the first native one, with none above Ink.
  const units = [
    ...screen.container.ownerDocument.querySelectorAll<HTMLElement>("[data-thread-details-unit]"),
  ];
  expect(getComputedStyle(units[0]!).borderTopWidth).toBe("0px");
  expect(getComputedStyle(units[1]!).borderTopWidth).toBe("1px");

  // A software repository with scripts still shows no Git, branch, editor or script controls.
  expect(page.getByRole("combobox", { name: /^Branch:/ }).elements()).toHaveLength(0);
  // Ink's sections count as content, so the empty-card fallback stays hidden.
  await expect.element(screen.getByText("Choose what to show")).not.toBeVisible();

  // Below the full card's measured height, keep the checks and current task in compact mode.
  const frame = screen.container.ownerDocument.querySelector<HTMLElement>(
    "[data-thread-details-card]",
  )!;
  const lists = frame.querySelectorAll<HTMLElement>(
    "[data-thread-relationships-panel], [data-thread-automations-panel], [data-thread-details-task-list], [data-ink-overlays-panel]",
  );
  const fullHeight =
    frame.offsetHeight - Array.from(lists).reduce((sum, list) => sum + list.offsetHeight, 0);
  await screen.rerender(panel(fullHeight - 1));
  expect(card?.getAttribute("data-density")).toBe("compact");
  await expect.element(screen.getByText("1 check failed")).toBeVisible();
  await screen.getByText("Verification and simulation", { exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Run Verify" })).toBeVisible();
  await expect.element(screen.getByText("Re-run clearance checks")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Subagents" }).query()).toBeNull();
  expect(screen.getByRole("heading", { name: "Automations" }).query()).toBeNull();

  await screen.rerender(panel(640));
  await expect.element(screen.getByRole("heading", { name: "Subagents" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Automations" })).toBeVisible();

  // Its menu offers only what Ink Build can show.
  await screen.getByRole("heading", { name: "Model" }).click({ button: "right" });
  await expect.element(page.getByRole("menuitemcheckbox", { name: "Lineage" })).toBeVisible();
  const offered = page
    .getByRole("menuitemcheckbox")
    .elements()
    .map((item) => item.textContent);
  expect(offered).toEqual([
    "Automations",
    "Lineage",
    "Side chats",
    "Agent tasks",
    "Usage limits",
    "Context window",
    "Machine load",
  ]);
});

it("names the Changes row's line counts in words for screen readers", async () => {
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: "/work/repo",
    repo: {
      currentBranch: "feature",
      refs: [{ name: "feature", current: true, isDefault: false, worktreePath: "/work/repo" }],
    },
    workingTree: { insertions: 84, deletions: 2 },
  });

  await using _screen = await render(<Panel fixture={fixture} isGitRepo />);

  const changes = page.getByRole("button", { name: /^Changes/ });
  await expect.element(changes).toHaveAccessibleName(/84 additions, 2 deletions/);
});

it("keeps the message and left-out files of a commit that fails after you left the folder", async () => {
  const folder = "/work/failed-commit";
  const open = (currentBranch: string) =>
    setup({
      workspaceRoot: folder,
      folder,
      repo: { currentBranch, refs: [] },
      workingTree: { insertions: 2, deletions: 0, files: ["now.txt", "later.txt"] },
    });
  const openCommitDialog = async () => {
    await page.getByRole("button", { name: "Git action options" }).click();
    await page.getByRole("menuitem", { name: "Commit", exact: true }).click();
  };
  const gitActions = (
    <RegistryContext.Provider value={appAtomRegistry}>
      <GitActionsControl
        target={{ key: folder, cwd: folder, name: "repo" }}
        threadRef={threadRef}
      />
    </RegistryContext.Provider>
  );
  const message = page.getByPlaceholder("Leave empty to auto-generate");

  using _before = open("feature");
  await using screen = await render(gitActions);
  await openCommitDialog();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("checkbox", { name: "Include later.txt" }).click();
  await message.fill("Explain the change");
  await page.getByRole("button", { name: "Commit on new branch", exact: true }).click();
  await expect.element(message).not.toBeInTheDocument();

  using toast = vi.spyOn(toastManager, "add");
  const { commitHook } = state;
  await screen.unmount();
  commitHook.resolve({ createdBranch: "new" });
  await vi.waitFor(() => expect(toast).toHaveBeenCalled());

  using _after = open("new");
  await using _returned = await render(gitActions);
  await openCommitDialog();
  await expect.element(message).toHaveValue("Explain the change");
  await expect.element(page.getByText("Excluded", { exact: true })).toBeInTheDocument();

  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(message).not.toBeInTheDocument();
  await openCommitDialog();
  await expect.element(message).toHaveValue("");
});

it("lists a linked issue when the project root is not a repository", async () => {
  using fixture = setup({
    workspaceRoot: "/work/plain",
    folder: "/work/plain",
    issues: [
      decodeIssueLink({
        tracker: "jira",
        host: "example.atlassian.net",
        scope: "PROJ",
        key: "PROJ-7",
        projectId: "project",
        url: "https://example.atlassian.net/browse/PROJ-7",
        source: "agent",
        linkedAt: "2026-12-10T00:00:00.000Z",
        displayKey: "PROJ-7",
        title: "Linked from a plain folder",
      }),
    ],
  });

  await using _screen = await render(<Panel fixture={fixture} />);

  await expect
    .element(page.getByRole("link", { name: "Issue PROJ-7: Linked from a plain folder" }))
    .toBeInTheDocument();
});

it("gives screen readers the context row's details in its name, on an element with a role", async () => {
  await using _screen = await render(
    <ThreadDetailsContext
      usage={{
        usedTokens: 91_325,
        maxTokens: 1_000_000,
        usedPercentage: 9.1325,
        remainingTokens: 908_675,
        remainingPercentage: 90.8675,
        inputTokens: 91_273,
        cachedInputTokens: 90_810,
        outputTokens: 52,
        autoCompactThreshold: 967_000,
        updatedAt: "2026-12-24T00:00:00.000Z",
      }}
    />,
  );

  const row = page.getByLabelText(/^Context: 9% used/);
  // NVDA browse mode ignores the name of an element without a role.
  await expect.element(row).toHaveAttribute("role");
  await expect.element(row).toHaveAccessibleName(/cached.*output.*compact/i);
});
