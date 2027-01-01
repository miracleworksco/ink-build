import { RegistryContext } from "@effect/atom-react";
import type { AgentSessionProjectCandidate } from "@t3tools/contracts/agentSessions";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  type AuthEnvironmentScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentCloudLinkStateResult } from "@t3tools/contracts/environmentHttp";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";

type SessionResult = AsyncResult.AsyncResult<AuthSessionState, Error>;
type Project = { id: ProjectId; environmentId: EnvironmentId; workspaceRoot: string };
type CreateProjectInput = {
  environmentId: EnvironmentId;
  input: { projectId: ProjectId; workspaceRoot: string };
};
const state = vi.hoisted(() => ({
  sessions: new Map<string, unknown>(),
  projects: null as unknown,
  providers: null as unknown,
  config: null as unknown,
  candidates: null as unknown,
  createProject: vi.fn(),
  importThreads: vi.fn(),
  refreshProviders: vi.fn(),
  mutateProviderInstance: vi.fn(),
  updateSettings: vi.fn(),
  completeOnboarding: vi.fn(),
  onDone: vi.fn(),
  scan: vi.fn(),
  refreshScan: vi.fn(),
  waitForProject: vi.fn(),
  cloud: false,
  hydration: "ready" as "ready" | "pending",
  startInkSignIn: vi.fn(),
  auth: { isLoaded: true, isSignedIn: false, userId: null as string | null },
  linkState: null as unknown,
  linkError: null as string | null,
  refreshLinkState: vi.fn(),
  scanError: null as string | null,
  scanPending: false,
  runningTerminalIds: null as unknown,
  openTerminal: vi.fn(),
  writeTerminal: vi.fn(),
  closeTerminal: vi.fn(),
}));

vi.mock(import("@t3tools/client-runtime/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((runtime: never) => ({
      ...actual.createEnvironmentSessionAtoms(runtime),
      sessionStateAtom: (id: EnvironmentId) => state.sessions.get(id),
    })) as never,
  };
});
vi.mock(import("../../env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettingsHydrationStatus: () => state.hydration,
}));
vi.mock(import("../../cloud/publicConfig"), async (original) => ({
  ...(await original()),
  hasInkAccountConfig: () => true,
  hasCloudPublicConfig: () => state.cloud,
}));
vi.mock(import("../../cloud/inkAccount"), async (original) => ({
  ...(await original()),
  useInkAccount: (() => state.auth) as never,
  startInkSignIn: state.startInkSignIn,
  openInkSignIn: async () => {},
}));
vi.mock(import("../../cloud/cloudLinkState"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useCloudLinkState: (() => ({
      data: useAtomValue(state.linkState as Atom.Atom<EnvironmentCloudLinkStateResult | null>),
      error: state.linkError,
      isPending: false,
      refresh: state.refreshLinkState,
    })) as never,
  };
});
vi.mock(import("../../onboarding/firstRun"), async (original) => ({
  ...(await original()),
  completeOnboarding: state.completeOnboarding,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentIdentities: (() => [{ environmentId: "primary", label: "primary" }]) as never,
  usePrimaryEnvironmentId: (() => "primary") as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentProvidersIgnoringCheckedAtAtom: (() => state.providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => state.config) as never,
      refreshProviders: "refreshProviders" as never,
      mutateProviderInstance: "mutateProviderInstance" as never,
      updateSettings: "updateSettings" as never,
    },
  };
});
vi.mock(import("../../state/entities"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjects: (() => useAtomValue(state.projects as Atom.Atom<Project[]>)) as never,
    readProjects: (() => appAtomRegistry.get(state.projects as Atom.Atom<Project[]>)) as never,
    waitForProject: ((ref: unknown) => state.waitForProject(ref)) as never,
  };
});
vi.mock(import("../../state/projects"), async (original) => ({
  ...(await original()),
  projectEnvironment: { create: "createProject" } as never,
}));
vi.mock(import("../../state/agentSessions"), async (original) => ({
  ...(await original()),
  agentSessionImport: "importThreads" as never,
}));
vi.mock(import("../../onboarding/useProjectScans"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjectScans: (ids: readonly EnvironmentId[]) => {
      const candidates = useAtomValue(
        state.candidates as Atom.Atom<AgentSessionProjectCandidate[]>,
      );
      return ids.map((environmentId) => {
        state.scan({ environmentId });
        return {
          environmentId,
          data: (state.scanPending ? null : { candidates, truncated: false }) as never,
          isPending: state.scanPending,
          error: state.scanError,
          refresh: state.refreshScan,
        };
      });
    },
  };
});
vi.mock(import("../../state/terminal"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    terminalEnvironment: {
      ...actual.terminalEnvironment,
      open: "openTerminal",
      write: "writeTerminal",
      close: "closeTerminal",
    } as never,
  };
});
vi.mock(import("../../state/terminalSessions"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useThreadRunningTerminalIds: (() =>
      useAtomValue(state.runningTerminalIds as Atom.Atom<ReadonlyArray<string>>)) as never,
  };
});
vi.mock(import("../ThreadTerminalDrawer"), async (original) => ({
  ...(await original()),
  TerminalViewport: () => <div />,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((
    command:
      | "createProject"
      | "importThreads"
      | "refreshProviders"
      | "mutateProviderInstance"
      | "updateSettings"
      | "openTerminal"
      | "writeTerminal"
      | "closeTerminal",
  ) => state[command]) as never,
}));

import { welcomeImportSelectionKey } from "../../onboarding/welcomeState";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { DesktopSignInStep } from "./DesktopSignInStep";
import { WelcomePage } from "./WelcomePage";

const primaryId = EnvironmentId.make("primary");
const readyClaude: ServerProvider = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

function session(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    scopes: [AuthOrchestrationReadScope, ...scopes],
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
  };
}

function sessionAtom(environmentId: EnvironmentId) {
  return state.sessions.get(environmentId) as Atom.Writable<SessionResult>;
}

function projectsAtom() {
  return state.projects as Atom.Writable<ReadonlyArray<Project>>;
}

function candidatesAtom() {
  return state.candidates as Atom.Writable<ReadonlyArray<AgentSessionProjectCandidate>>;
}

function setGrant(environmentId: EnvironmentId, allowed: boolean) {
  appAtomRegistry.set(
    sessionAtom(environmentId),
    AsyncResult.success(session(allowed ? [AuthOrchestrationOperateScope] : [])),
  );
}

// Default selection only picks recently active projects, so pin "now".
const NOW = Date.parse("2026-01-01T00:00:00.000Z");

function candidate(
  path: string,
  overrides: Partial<AgentSessionProjectCandidate> = {},
): AgentSessionProjectCandidate {
  return {
    path,
    title: path.split("/").at(-1)!,
    sources: ["codex"],
    threadCount: 10,
    lastActiveAt: new Date(NOW - 60_000).toISOString(),
    alreadyImported: false,
    ...overrides,
  };
}

function recordProject({ environmentId, input }: CreateProjectInput) {
  appAtomRegistry.set(projectsAtom(), [
    ...appAtomRegistry.get(projectsAtom()),
    { id: input.projectId, environmentId, workspaceRoot: input.workspaceRoot },
  ]);
  return AsyncResult.success(undefined);
}

// Resolves once the project reaches the mocked projects atom; the real helper's timeout is
// replaced per test with a rejection.
function waitForRecordedProject(ref: { environmentId: EnvironmentId; projectId: string }) {
  const find = () =>
    appAtomRegistry
      .get(projectsAtom())
      .find(
        (project) => project.id === ref.projectId && project.environmentId === ref.environmentId,
      );
  return new Promise<Project>((resolve) => {
    const current = find();
    if (current) return resolve(current);
    const unsubscribe = appAtomRegistry.subscribe(projectsAtom(), () => {
      const project = find();
      if (!project) return;
      unsubscribe();
      resolve(project);
    });
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function pageText() {
  return document.body.textContent ?? "";
}

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => !element.closest("[inert]") && element.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

async function click(label: string) {
  const target = button(label);
  expect(target.disabled).toBe(false);
  await act(async () => target.click());
}

// Ink Build keeps coding project import behind this quiet link.
async function showFindProjects() {
  const link = [...document.querySelectorAll("button")].find((element) =>
    element.textContent?.trim().startsWith("Import projects from"),
  );
  if (link) await act(async () => link.click());
}

// Agent history is read only after "Find my projects", so most cases press it right away.
async function mountWelcome({ findProjects = true, firstRun = false } = {}) {
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(
    await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <WelcomePage firstRun={firstRun} environmentId={primaryId} onDone={state.onDone} />
      </RegistryContext.Provider>,
    ),
  );
  if (findProjects) await showFindProjects();
  if (findProjects && pageText().includes("Find my projects")) await click("Find my projects");
  const owned = stack.move();
  return Object.assign(screen, { [Symbol.asyncDispose]: () => owned.disposeAsync() });
}

// The mocked modules read `state`, so every test starts by replacing all of it.
// Returns the clock spy so each test can `using` it; the spy would otherwise outlive the test.
function setup() {
  const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
  state.sessions.clear();
  for (const id of [primaryId]) {
    state.sessions.set(
      id,
      Atom.make<SessionResult>(AsyncResult.success(session([AuthOrchestrationOperateScope]))).pipe(
        Atom.keepAlive,
      ),
    );
  }
  state.projects = Atom.make<ReadonlyArray<Project>>([]).pipe(Atom.keepAlive);
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([readyClaude]).pipe(Atom.keepAlive);
  state.config = Atom.make(null).pipe(Atom.keepAlive);
  state.candidates = Atom.make<ReadonlyArray<AgentSessionProjectCandidate>>([
    candidate("/projects/first"),
    candidate("/projects/second"),
  ]).pipe(Atom.keepAlive);
  state.createProject
    .mockReset()
    .mockImplementation(async (input: CreateProjectInput) => recordProject(input));
  state.importThreads
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ importedCount: 1, skippedCount: 0 }));
  state.refreshProviders.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.completeOnboarding.mockReset().mockResolvedValue(undefined);
  state.onDone.mockReset();
  state.scan.mockReset();
  state.refreshScan.mockReset();
  state.waitForProject.mockReset().mockImplementation(waitForRecordedProject);
  state.hydration = "ready";
  state.cloud = false;
  state.startInkSignIn.mockReset();
  state.auth = { isLoaded: true, isSignedIn: false, userId: null };
  state.linkState = Atom.make<EnvironmentCloudLinkStateResult | null>(null).pipe(Atom.keepAlive);
  state.linkError = null;
  state.refreshLinkState.mockReset();
  state.scanError = null;
  state.scanPending = false;
  state.runningTerminalIds = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);
  for (const command of [state.openTerminal, state.writeTerminal, state.closeTerminal]) {
    command.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  }
  localStorage.removeItem(welcomeImportSelectionKey(primaryId));
  return now;
}

it("offers registration, sign-in and a reversible local path through all three pages", async () => {
  using _now = setup();
  const key = "t3code:desktop-welcome-sign-in-skipped:v1";
  localStorage.removeItem(key);
  using _cleanup = { [Symbol.dispose]: () => localStorage.removeItem(key) };
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, []);
  const view = () => (
    <RegistryContext.Provider value={appAtomRegistry}>
      <DesktopSignInStep enabled>
        {(props) => <WelcomePage {...props} environmentId={primaryId} onDone={state.onDone} />}
      </DesktopSignInStep>
    </RegistryContext.Provider>
  );
  state.hydration = "pending";
  await using screen = await render(view());
  expect(screen.container.querySelector("[data-ink-crew]")).toBeNull();
  state.hydration = "ready";
  await screen.rerender(view());
  expect(state.refreshProviders).not.toHaveBeenCalled();
  expect(state.scan).not.toHaveBeenCalled();
  const crew = () =>
    screen.container.querySelector("[data-ink-crew]")?.getAttribute("data-ink-crew");
  expect(crew()).toBe("scene");
  await click("Create account");
  await click("Sign in to Ink Account");
  expect(state.startInkSignIn.mock.calls).toEqual([
    [undefined, { screenHint: "sign-up" }],
    [undefined, { screenHint: "sign-in" }],
  ]);
  await click("Skip to agent setup");
  expect(crew()).toBe("agents");
  expect(state.refreshProviders).toHaveBeenCalledWith({ environmentId: primaryId, input: {} });
  await click("Back");
  expect(crew()).toBe("scene");
  await click("Skip to agent setup");
  await click("Continue");
  expect(crew()).toBe("permissions");
  await click("Back");
  expect(crew()).toBe("agents");
  await click("Continue");
  expect(state.completeOnboarding).not.toHaveBeenCalled();
  await click("Explore starter projects");
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("restores saved choices only after an explicit scan outside onboarding", async () => {
  using _now = setup();
  localStorage.setItem(
    welcomeImportSelectionKey(primaryId),
    JSON.stringify({
      knownKeys: [],
      keys: [],
      optedOut: false,
    }),
  );
  await using _screen = await mountWelcome({ findProjects: false });
  expect(pageText()).not.toContain("Bring in your projects");
  await showFindProjects();
  expect(pageText()).toContain("Bring in your projects");
  expect(state.scan).not.toHaveBeenCalled();
  await click("Find my projects");
  expect(state.scan).toHaveBeenCalledWith({ environmentId: primaryId });
  expect(state.mutateProviderInstance).not.toHaveBeenCalled();
  await click("Import 2 projects and start");
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("asks for usage access without scanning agent history during first-run setup", async () => {
  using _now = setup();
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    environment: { platform: { os: "darwin" } },
    settings: { providerInstances: { antigravity: { driver: "antigravity", enabled: true } } },
  });
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthProvidersManageScope])),
  );
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
    readyClaude,
    {
      ...readyClaude,
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      installed: false,
      status: "error",
    },
    {
      ...readyClaude,
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
    },
  ]);
  localStorage.setItem(
    welcomeImportSelectionKey(primaryId),
    JSON.stringify({
      knownKeys: [],
      keys: [],
      optedOut: false,
    }),
  );
  await using screen = await mountWelcome({ findProjects: false, firstRun: true });
  expect(pageText()).not.toContain("Bring in your projects");
  expect(pageText()).not.toContain("Import projects from");
  expect(state.scan).not.toHaveBeenCalled();
  expect(state.mutateProviderInstance).not.toHaveBeenCalled();
  await click("Continue");
  const choices = screen.container.querySelectorAll<HTMLElement>('[role="switch"]');
  expect(choices).toHaveLength(2);
  expect(pageText()).toContain("Show Antigravity usage");
  expect(pageText()).not.toContain("Show Codex usage");
  expect(pageText()).toContain("See how much you’ve used and any available limits.");
  expect(choices[0]!.getAttribute("aria-checked")).toBe("false");
  await act(async () => choices[0]!.click());
  await click("Start");
  expect(state.scan).not.toHaveBeenCalled();
  expect(state.mutateProviderInstance).toHaveBeenCalledOnce();
  expect(state.mutateProviderInstance).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: {
      patch: {},
      providerInstanceMutation: {
        operation: "upsert",
        instanceId: readyClaude.instanceId,
        instance: { driver: readyClaude.driver, usageAccess: "allowed" },
      },
    },
  });
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("completes accepted imports when permission is revoked after the final server write", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/first")]);
  const imported = deferred<{ importedCount: number; skippedCount: number }>();
  state.importThreads.mockImplementationOnce(async () =>
    AsyncResult.success(await imported.promise),
  );
  await using _screen = await mountWelcome();
  await click("Import 1 project and start");
  await act(async () => {
    setGrant(primaryId, false);
    imported.resolve({ importedCount: 1, skippedCount: 0 });
    await imported.promise;
  });
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.importThreads).toHaveBeenCalledOnce();
  expect(state.completeOnboarding).toHaveBeenCalledOnce();
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("offers one click into the starter projects when no agent is installed", async () => {
  using _now = setup();
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, []);
  await using _screen = await mountWelcome();
  // Ink Build's Projects Home needs no agent, so the primary action stays enabled.
  expect(button("Explore starter projects").disabled).toBe(false);
  expect(pageText()).toContain("No agent needed to explore the starter projects");
  expect(pageText()).not.toContain("Start without an agent");
  // With no agent turned on there is no history to look through.
  expect(pageText()).not.toContain("Find my projects");
  expect(state.scan).not.toHaveBeenCalled();

  await click("Explore starter projects");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.completeOnboarding).toHaveBeenCalledOnce();
  expect(state.createProject).not.toHaveBeenCalled();
});

it("checks an agent again once its install command finishes in the setup terminal", async () => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthTerminalOperateScope])),
  );
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" } },
    keybindings: [],
    settings: { providerInstances: {}, projectSettingsOverrides: {} },
  });
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
    { ...readyClaude, installed: false, status: "error", auth: { status: "unknown" } },
  ]);
  await using _screen = await mountWelcome();
  // An older server cannot install Claude Code itself, so its install step opens the terminal.
  await vi.waitFor(() => button("Set up"));
  await click("Set up");
  await click("Open terminal");
  await vi.waitFor(() => expect(state.writeTerminal).toHaveBeenCalledOnce());
  const { terminalId } = state.openTerminal.mock.calls[0]![0].input;
  const runningTerminalIds = state.runningTerminalIds as Atom.Writable<ReadonlyArray<string>>;
  const recheck = { environmentId: primaryId, input: { instanceId: readyClaude.instanceId } };

  await act(async () => appAtomRegistry.set(runningTerminalIds, [terminalId]));
  expect(state.refreshProviders).not.toHaveBeenCalledWith(recheck);
  // The shell stays open at its prompt after the install, so only the command exits.
  await act(async () => appAtomRegistry.set(runningTerminalIds, []));
  expect(state.refreshProviders).toHaveBeenCalledWith(recheck);
  expect(state.closeTerminal).not.toHaveBeenCalled();
});

const capable = {
  environment: { platform: { os: "darwin" }, capabilities: { inkFeedback: true } },
  settings: { providerInstances: {}, inkFeedback: { mode: "off" } },
};

function feedbackSetup() {
  const now = setup();
  state.updateSettings.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, capable);
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthSettingsWriteScope])),
  );
  return now;
}

it.each([
  ["Start", true],
  ["Start", false],
  ["Explore starter projects", true],
] as const)("saves feedback only on %s (enabled %s)", async (action, enabled) => {
  using _now = feedbackSetup();
  if (action !== "Start")
    appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, []);
  await using screen = await mountWelcome({ findProjects: false, firstRun: true });
  const choice = () =>
    screen.container.querySelector<HTMLElement>('[data-agent-feedback-opt-in] [role="switch"]');
  expect(choice()).toBeNull();
  await click("Continue");
  expect(choice()?.getAttribute("aria-checked")).toBe("true");
  expect(pageText()).toContain("Let my agents report bugs and feedback to the Ink Build team");
  expect(pageText()).toContain(
    "Gives your agents access to a feedback tool. Anonymous, no files or chat history.",
  );
  expect(pageText()).toContain(
    "Ink Build sends no product usage telemetry. See the privacy policy.",
  );
  expect(pageText()).not.toContain("telemetry endpoint");
  expect(screen.container.querySelector("[data-agent-feedback-opt-in]")?.textContent).not.toContain(
    "Miracle Works",
  );
  if (!enabled) await act(async () => choice()!.click());
  await click("Back");
  await vi.waitFor(() => expect(choice()).toBeNull());
  await click("Continue");
  expect(choice()?.getAttribute("aria-checked")).toBe(String(enabled));
  expect(state.updateSettings).not.toHaveBeenCalled();
  await click(action);
  expect(state.updateSettings).toHaveBeenCalledExactlyOnceWith({
    environmentId: primaryId,
    input: { patch: { inkFeedback: { mode: enabled ? "auto" : "off" } } },
  });
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("keeps feedback off if setup fails and allows retrying a failed save", async () => {
  using _now = feedbackSetup();
  await using _screen = await mountWelcome({ findProjects: false, firstRun: true });
  await click("Continue");
  state.completeOnboarding.mockRejectedValueOnce(new Error("offline"));
  await click("Start");
  expect(state.updateSettings).not.toHaveBeenCalled();
  state.updateSettings.mockResolvedValueOnce({ _tag: "Failure" });
  await click("Start");
  expect(state.onDone).not.toHaveBeenCalled();
  await click("Start");
  expect(state.onDone).toHaveBeenCalledOnce();
});

it.each(["locked", "unsupported", "read-only", "off", "on-request", "auto"])(
  "respects %s feedback on Start",
  async (mode) => {
    using _now = feedbackSetup();
    await using screen = await mountWelcome({ findProjects: false, firstRun: true });
    await click("Continue");
    await act(async () => {
      if (mode === "read-only") setGrant(primaryId, false);
      else
        appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
          ...capable,
          ...(mode === "locked"
            ? { managedPolicy: { lockedSettings: ["inkFeedback.mode"] } }
            : mode === "unsupported"
              ? { environment: { platform: { os: "darwin" } } }
              : { settings: { ...capable.settings, inkFeedback: { mode, configured: true } } }),
        });
    });
    const choice = screen.container.querySelector('[data-agent-feedback-opt-in] [role="switch"]');
    if (["locked", "unsupported", "read-only"].includes(mode)) expect(choice).toBeNull();
    else expect(choice?.getAttribute("aria-checked")).toBe(String(mode === "auto"));
    await click("Start");
    expect(state.updateSettings).not.toHaveBeenCalled();
    expect(state.onDone).toHaveBeenCalledOnce();
  },
);

it("passes vertical scrolling over the import list on to the Welcome page", async () => {
  using _now = setup();
  await using _screen = await mountWelcome();
  const review = [...document.querySelectorAll("button")].find((element) =>
    element.textContent?.trim().startsWith("Review all"),
  );
  if (!review) throw new Error("Missing button: Review all");
  await act(async () => review.click());

  const list = document.querySelector("fieldset [data-slot=scroll-area-viewport]");
  if (!(list instanceof HTMLElement)) throw new Error("Missing import list");
  expect(getComputedStyle(list).overscrollBehaviorY).toBe("auto");
});
