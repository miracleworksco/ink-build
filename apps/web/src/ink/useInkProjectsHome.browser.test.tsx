import { RegistryProvider } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createContext, use } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import {
  readProjects,
  waitForProject,
  useDelegatedUnderParent,
  useVisibleThreadShells,
} from "../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironment,
  useEnvironmentHttpBaseUrl,
} from "../state/environments";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { resolveBotRoster } from "./botRoster.logic";
import { inkJsonRequest, isInkStaticOrigin, type InkJsonAnswer } from "./inkApi";
import {
  createProjectFolder,
  resetInkHomeStoreForTests,
  useInkDiscoveredProjects,
  useInkHomeDefaults,
  useInkProjectOpener,
  useInkProjectSummaries,
  useInkStarterExamples,
} from "./useInkProjectsHome";
import { makeTestStage } from "./viewer/stageTestHelpers";
import { useInkViewerStore } from "./viewer/viewerStore";

vi.mock(import("./inkApi"), async (original) => {
  const api = await original();
  return { ...api, inkJsonRequest: vi.fn(), isInkStaticOrigin: vi.fn(api.isInkStaticOrigin) };
});
vi.mock(import("../state/primaryEnvironment"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return { ...(await original()), localEnvironmentIdAtom: Atom.make<EnvironmentId | null>(null) };
});
vi.mock("../state/environments", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-atom-command", { spy: true });
vi.mock("../state/entities", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("./botRoster.logic", { spy: true });

interface HeldRequest {
  readonly url: string;
  readonly body: unknown;
  readonly environmentId: EnvironmentId | null;
  readonly signal: AbortSignal | undefined;
  readonly answer: (body: Record<string, unknown>) => void;
}

/** Holds every Home request until the test answers it as the host it was sent to. */
function holdRequests() {
  const held: HeldRequest[] = [];
  const seen: Array<{ readonly environmentId: EnvironmentId | null; readonly body: unknown }> = [];
  vi.mocked(inkJsonRequest).mockImplementation(
    (url, body, target, options) =>
      new Promise<InkJsonAnswer>((resolve, reject) => {
        const environmentId = target?.environmentId ?? null;
        seen.push({ environmentId, body });
        const signal = options?.signal;
        const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        held.push({
          url,
          body,
          environmentId,
          signal,
          answer: (responseBody) => {
            signal?.removeEventListener("abort", onAbort);
            resolve({ ok: true, status: 200, body: responseBody });
          },
        });
      }),
  );
  const take = (environmentId: EnvironmentId | null) => {
    const taken = held.filter((request) => request.environmentId === environmentId);
    for (const request of taken) held.splice(held.indexOf(request), 1);
    return taken;
  };
  const drain = (body: Record<string, unknown> = {}) => {
    while (held.length > 0) {
      const request = held.shift();
      request?.answer(body);
    }
  };
  return {
    seen,
    /** The distinct requests still in flight to `environmentId`. */
    active: (environmentId: EnvironmentId | null) => [
      ...new Set(
        held
          .filter((request) => request.environmentId === environmentId && !request.signal?.aborted)
          .map((request) => request.url),
      ),
    ],
    take,
    drain,
    /** Answers everything sent to `environmentId` with that host's own folders. */
    answer: (environmentId: EnvironmentId | null) => {
      const host = environmentId ?? "local";
      for (const request of take(environmentId)) {
        if (request.url === "/api/ink/home/defaults") {
          request.answer({ defaultParentDir: `/${host}/projects`, homeDir: `/${host}` });
        } else if (request.url === "/api/ink/examples") {
          request.answer({
            examples: [{ id: `${host}-gimbal`, name: "Gimbal", modelPath: "m.ink", dirPath: "/e" }],
          });
        } else if (request.url === "/api/ink/home/discovered") {
          request.answer({ projects: [{ root: `/${host}/robot`, title: "Robot", exists: true }] });
        } else {
          request.answer({ projects: [{ root: `/${host}/summary`, exists: true }] });
        }
      }
    },
  };
}

const HOST_A = EnvironmentId.make("host-a");
const HOST_B = EnvironmentId.make("host-b");
const HOME_REQUESTS = [
  "/api/ink/examples",
  "/api/ink/home/defaults",
  "/api/ink/home/discovered",
  "/api/ink/home/projects",
];

function resetHomeTestState() {
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([HOST_A, HOST_B]);
  window.localStorage.clear();
  resetInkHomeStoreForTests();
  vi.mocked(inkJsonRequest).mockReset();
}

it("waits for a remote connection and retries all unfinished Home reads on reconnect", async () => {
  resetHomeTestState();
  const requests = holdRequests();
  function Probe() {
    useInkProjectSummaries([{ environmentId: HOST_A, root: "/arm" }]);
    useInkDiscoveredProjects(HOST_A);
    useInkHomeDefaults(HOST_A);
    useInkStarterExamples(HOST_A);
    return null;
  }
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([]);
  await using screen = await render(<Probe />);
  expect(requests.seen).toEqual([]);
  for (const connected of [true, false, true]) {
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue(connected ? [HOST_A] : []);
    await screen.rerender(<Probe />);
    expect(requests.active(HOST_A).toSorted()).toEqual(connected ? HOME_REQUESTS : []);
  }
  expect(requests.active(null)).toEqual([]);
  requests.answer(HOST_A);
});

it("refreshes a cached empty card when the desktop connection becomes usable", async () => {
  resetHomeTestState();
  const root = "/work/slider";
  window.localStorage.setItem(
    "ink-build:home-snapshot:v2",
    JSON.stringify({
      environments: { __local__: { summaries: [{ root, exists: true, modelCount: 0 }] } },
    }),
  );
  resetInkHomeStoreForTests();
  vi.mocked(isInkStaticOrigin).mockReturnValue(true);
  const DesktopUrl = createContext<string | null>(null);
  vi.mocked(useEnvironmentHttpBaseUrl).mockImplementation(() => use(DesktopUrl));
  const requests = holdRequests();
  function Probe() {
    const summariesOn = useInkProjectSummaries([{ environmentId: null, root }]);
    useInkDiscoveredProjects();
    useInkHomeDefaults();
    useInkStarterExamples();
    return <output>{summariesOn(null)[root]?.modelCount}</output>;
  }
  const home = (url: string | null) => (
    <RegistryProvider initialValues={[[localEnvironmentIdAtom, HOST_A]]}>
      <DesktopUrl value={url}>
        <Probe />
      </DesktopUrl>
    </RegistryProvider>
  );
  try {
    await using screen = await render(home(null));
    await expect.element(screen.getByRole("status")).toHaveTextContent("0");
    expect(requests.seen).toEqual([]);
    await screen.rerender(home("http://localhost:1234"));
    expect(requests.active(HOST_A).toSorted()).toEqual(HOME_REQUESTS);
    for (const request of requests.take(HOST_A)) {
      request.answer(request.body ? { projects: [{ root, exists: true, modelCount: 1 }] } : {});
    }
    await expect.element(screen.getByRole("status")).toHaveTextContent("1");
    expect(requests.seen).toHaveLength(HOME_REQUESTS.length);
  } finally {
    requests.drain();
    vi.mocked(isInkStaticOrigin).mockReset();
    vi.mocked(useEnvironmentHttpBaseUrl).mockReset();
    vi.mocked(inkJsonRequest).mockReset();
  }
});

it("keeps each environment's Home lists apart and drops a switched-away host's requests", async () => {
  resetHomeTestState();
  const requests = holdRequests();
  window.localStorage.removeItem("ink-build:home-snapshot:v2");
  window.localStorage.setItem(
    "ink-build:home-snapshot:v1",
    JSON.stringify({ discovered: [{ root: "/local/old", title: "Old", exists: true }] }),
  );
  resetInkHomeStoreForTests();

  function Probe({ environmentId = null }: { readonly environmentId?: EnvironmentId | null }) {
    const defaults = useInkHomeDefaults(environmentId);
    const { examples } = useInkStarterExamples(environmentId);
    const discovered = useInkDiscoveredProjects(environmentId);
    const summariesOn = useInkProjectSummaries([{ environmentId, root: "/any" }]);
    return (
      <output>
        {JSON.stringify({
          home: defaults?.homeDir ?? null,
          examples: examples?.map((example) => example.id) ?? null,
          discovered: discovered.map((project) => project.root),
          summaries: Object.keys(summariesOn(environmentId)).toSorted(),
        })}
      </output>
    );
  }
  const shows = (state: object) =>
    expect.element(screen.getByRole("status")).toHaveTextContent(JSON.stringify(state));

  // The unkeyed v1 snapshot only ever held this computer's lists.
  await using screen = await render(<Probe />);
  await shows({ home: null, examples: null, discovered: ["/local/old"], summaries: [] });
  requests.answer(null);

  await screen.rerender(<Probe environmentId={HOST_A} />);
  expect(requests.active(HOST_A).toSorted()).toEqual(HOME_REQUESTS);
  await shows({ home: null, examples: null, discovered: [], summaries: [] });

  // Switching hosts before A answers cancels A's requests; A's late answers never reach B.
  await screen.rerender(<Probe environmentId={HOST_B} />);
  expect(requests.active(HOST_A)).toEqual([]);
  expect(requests.active(HOST_B).toSorted()).toEqual(HOME_REQUESTS);
  requests.answer(HOST_A);
  requests.answer(HOST_B);
  await shows({
    home: "/host-b",
    examples: ["host-b-gimbal"],
    discovered: ["/host-b/robot"],
    summaries: ["/host-b/robot", "/host-b/summary"],
  });

  // Back on this computer: its own lists at once, never host B's, and its defaults are not re-asked.
  await screen.rerender(<Probe />);
  await shows({
    home: "/local",
    examples: ["local-gimbal"],
    discovered: ["/local/robot"],
    summaries: ["/local/robot", "/local/summary"],
  });
  expect(requests.active(null)).not.toContain("/api/ink/home/defaults");
  requests.answer(null);

  // Persisted per environment; host A's dropped answers never landed.
  const saved = JSON.parse(window.localStorage.getItem("ink-build:home-snapshot:v2") ?? "{}");
  expect(Object.keys(saved.environments).toSorted()).toEqual(["__local__", "host-b"]);
  expect(saved.environments["host-b"].discovered[0].root).toBe("/host-b/robot");
  expect(window.localStorage.getItem("ink-build:home-snapshot:v1")).toBeNull();
});

it("keeps the newest gallery across reload and incomplete responses, but accepts an empty scan", async () => {
  resetHomeTestState();
  const requests = holdRequests();
  const creating = createProjectFolder({ name: "Robot", requestHost: null });
  requests.take(null)[0]!.answer({ path: "/local/robot", name: "Robot" });
  await creating;
  const earlier = requests.take(null)[0]!;
  function Gallery() {
    const projects = useInkDiscoveredProjects();
    const { examples } = useInkStarterExamples();
    return (
      <output>
        {projects[0]?.title ?? "empty"} / {examples?.[0]?.name ?? "empty"}
      </output>
    );
  }
  await using screen = await render(<Gallery />);
  requests.answer(null);
  await expect.element(screen.getByRole("status")).toHaveTextContent("Robot / Gimbal");
  earlier.answer({ projects: [] });
  await screen.rerender(<div />);
  resetInkHomeStoreForTests();
  await screen.rerender(<Gallery />);
  requests.drain({});
  await screen.rerender(<Gallery />);
  expect(screen.getByRole("status").element().textContent).toBe("Robot / Gimbal");
  window.dispatchEvent(new Event("focus"));
  requests.drain({ projects: [] });
  await expect.element(screen.getByRole("status")).toHaveTextContent("empty / Gimbal");
});

it("hears that a host has no viewer engine, without keeping that past this launch", async () => {
  resetHomeTestState();
  const requests = holdRequests();
  function Starters() {
    const { examples, viewerMissing } = useInkStarterExamples();
    return <output>{`${examples?.length ?? "none"} / ${viewerMissing}`}</output>;
  }
  try {
    await using screen = await render(<Starters />);
    for (const request of requests.take(null))
      request.answer({ examples: [], viewerMissing: true });
    await expect.element(screen.getByRole("status")).toHaveTextContent("0 / true");
    const saved = JSON.parse(window.localStorage.getItem("ink-build:home-snapshot:v2") ?? "{}");
    expect(saved.environments.__local__).not.toHaveProperty("viewerMissing");
    // An installed Ink answers without the flag, which clears it.
    window.dispatchEvent(new Event("focus"));
    await screen.rerender(<div />);
    await screen.rerender(<Starters />);
    for (const request of requests.take(null)) request.answer({ examples: [] });
    await expect.element(screen.getByRole("status")).toHaveTextContent("0 / false");
  } finally {
    requests.drain();
    vi.mocked(inkJsonRequest).mockReset();
  }
});

it("asks each host about only its own folders, even when two hosts share a path", async () => {
  resetHomeTestState();
  const requests = holdRequests();

  function Probe({ reverse = false, archived = false }) {
    const folders = [
      { environmentId: null, root: "/work/arm" },
      { environmentId: null, root: "/work/base", archived },
      { environmentId: HOST_A, root: "/work/arm" },
    ];
    const summariesOn = useInkProjectSummaries(reverse ? folders.reverse() : folders);
    return <output>{Object.keys(summariesOn(HOST_A)).join()}</output>;
  }

  try {
    await using screen = await render(<Probe />);
    expect(requests.seen).toContainEqual({
      environmentId: null,
      body: { roots: ["/work/arm", "/work/base"] },
    });
    expect(requests.seen).toContainEqual({ environmentId: HOST_A, body: { roots: ["/work/arm"] } });
    const count = requests.seen.length;
    await screen.rerender(<Probe reverse />);
    expect(requests.seen).toHaveLength(count);
    requests.answer(HOST_A);
    await expect.element(screen.getByRole("status")).toHaveTextContent("/host-a/summary");
    await screen.rerender(<Probe archived />);
    const beforeUndo = requests.seen.length;
    await screen.rerender(<Probe />);
    expect(requests.seen.slice(beforeUndo)).toContainEqual({
      environmentId: null,
      body: { roots: ["/work/arm", "/work/base"] },
    });
  } finally {
    requests.drain();
    vi.mocked(inkJsonRequest).mockReset();
  }
});

function homeProject(environmentId: EnvironmentId, name: string): EnvironmentProject {
  return {
    id: ProjectId.make(`${name}-id`),
    environmentId,
    title: name,
    workspaceRoot: `/work/${name}`,
    defaultModelSelection: null,
    scripts: [],
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

it("registers and opens a remote folder even when this computer already has the same path", async () => {
  resetHomeTestState();
  const requests = holdRequests();
  const remote = homeProject(HOST_B, "arm");
  const create = vi.fn().mockResolvedValue({ _tag: "Success" });
  const start = vi.fn().mockResolvedValue("draft");
  vi.mocked(useEnvironment).mockImplementation(
    (id) =>
      ({
        environmentId: id,
        connection: { phase: "connected" },
      }) as ReturnType<typeof useEnvironment>,
  );
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(readProjects).mockReturnValue([homeProject(HOST_A, "arm")]);
  vi.mocked(useAtomCommand).mockReturnValue(create);
  vi.mocked(useNewThreadHandler).mockReturnValue(start);
  vi.mocked(useVisibleThreadShells).mockReturnValue([]);
  vi.mocked(useDelegatedUnderParent).mockReturnValue(new Set());
  vi.mocked(waitForProject).mockImplementation(async (ref) => ({ ...remote, id: ref.projectId }));
  function Probe() {
    const { openFolder } = useInkProjectOpener(HOST_B);
    return (
      <button
        type="button"
        onClick={() => void openFolder({ path: remote.workspaceRoot, title: "Arm" })}
      >
        Open
      </button>
    );
  }
  try {
    await using screen = await render(
      <RegistryProvider initialValues={[[localEnvironmentIdAtom, HOST_A]]}>
        <Probe />
      </RegistryProvider>,
    );
    await screen.getByRole("button", { name: "Open" }).click();
    await vi.waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId: HOST_B,
          input: expect.objectContaining({ workspaceRoot: remote.workspaceRoot }),
        }),
      ),
    );
    const ref = scopeProjectRef(HOST_B, create.mock.calls[0]![0].input.projectId);
    expect(waitForProject).toHaveBeenCalledWith(ref);
    expect(start).toHaveBeenCalledWith(ref);
    expect(requests.seen).toEqual([
      { environmentId: HOST_B, body: { project: remote.workspaceRoot } },
    ]);
  } finally {
    requests.drain();
    vi.mocked(useEnvironment).mockReset();
    vi.mocked(useAtomCommand).mockReset();
    vi.mocked(readProjects).mockReset();
    vi.mocked(waitForProject).mockReset();
    vi.mocked(useEnvironmentScope).mockReset();
  }
});

it("lands on a project's bot without waiting for its engine, and drops a replaced open's follow-up", async () => {
  resetHomeTestState();
  const requests = holdRequests();
  const armThread = ThreadId.make("arm-bot");
  const gimbalThread = ThreadId.make("gimbal-bot");
  const arm = homeProject(HOST_A, "arm");
  const gimbal = homeProject(HOST_B, "gimbal");
  vi.mocked(useVisibleThreadShells).mockReturnValue([]);
  vi.mocked(useDelegatedUnderParent).mockReturnValue(new Set());
  vi.mocked(resolveBotRoster).mockImplementation(
    ({ projectId }) =>
      ({
        primary:
          projectId === arm.id
            ? { environmentId: HOST_A, id: armThread }
            : { environmentId: HOST_B, id: gimbalThread, hasPendingApprovals: true },
        owners: [],
        hidden: [],
      }) as never,
  );
  function Probe() {
    const { openProject } = useInkProjectOpener();
    return (
      <div>
        <button type="button" onClick={() => void openProject(arm, "/work/arm/arm.ink")}>
          Open arm
        </button>
        <button type="button" onClick={() => void openProject(gimbal, "/work/gimbal/gimbal.ink")}>
          Open gimbal
        </button>
        <button type="button" onClick={() => void openProject(arm)}>
          Open before summary
        </button>
      </div>
    );
  }
  const viewer = useInkViewerStore.getState();
  viewer.setOpen(false);
  try {
    await using screen = await render(<Probe />);
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);

    // Each open navigates immediately while its host has not yet answered `/api/ink/project`.
    await screen.getByRole("button", { name: "Open arm" }).click();
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenLastCalledWith({
        to: "/$environmentId/$threadId",
        params: { environmentId: HOST_A, threadId: armThread },
      }),
    );
    expect(useInkViewerStore.getState().open).toBe(true);
    expect(requests.seen).toContainEqual({
      environmentId: HOST_A,
      body: { project: "/work/arm", model: "/work/arm/arm.ink" },
    });

    const previous = [innerWidth, innerHeight] as const;
    await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(...previous) };
    await page.viewport(390, 844);
    await screen.getByRole("button", { name: "Open gimbal" }).click();
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenLastCalledWith({
        to: "/$environmentId/$threadId",
        params: { environmentId: HOST_B, threadId: gimbalThread },
      }),
    );

    // On a phone the pending approval needs the full screen.
    expect(useInkViewerStore.getState().open).toBe(false);
    // An engine that predates `model` on `/project` gets a follow-up `/open`, but only for the
    // latest open: the replaced arm open is aborted and never sends a follow-up.
    for (const request of requests.take(HOST_A)) request.answer({ fileAbs: null });
    for (const request of requests.take(HOST_B)) request.answer({ fileAbs: null });
    await vi.waitFor(() =>
      expect(requests.seen).toContainEqual({
        environmentId: HOST_B,
        body: { file: "/work/gimbal/gimbal.ink" },
      }),
    );
    expect(requests.seen.filter((request) => request.environmentId === HOST_A)).toHaveLength(1);
    for (const request of requests.take(HOST_B)) request.answer({});
    expect(useInkViewerStore.getState().open).toBe(false);

    vi.mocked(inkJsonRequest).mockResolvedValueOnce({ ok: false, status: 503, body: null });
    await screen.getByRole("button", { name: "Open arm" }).click();
    expect(requests.active(HOST_A)).toEqual([]);

    // A project card can be clicked before its primary model is known.
    await screen.getByRole("button", { name: "Open before summary" }).click();
    expect(useInkViewerStore.getState().open).toBe(true);

    // A desktop can keep the sketch visible beside the pending request.
    await page.viewport(1280, 800);
    await screen.getByRole("button", { name: "Open gimbal" }).click();
    expect(useInkViewerStore.getState().open).toBe(true);
  } finally {
    viewer.setOpen(viewer.open);
    requests.drain();
    vi.mocked(inkJsonRequest).mockReset();
    vi.mocked(useVisibleThreadShells).mockReset();
    vi.mocked(useDelegatedUnderParent).mockReset();
    vi.mocked(resolveBotRoster).mockReset();
  }
});

it("reopens the unsent first message even after a previous launch left a blank draft", async () => {
  resetHomeTestState();
  const requests = holdRequests();
  const arm = homeProject(HOST_A, "arm");
  vi.mocked(useVisibleThreadShells).mockReturnValue([]);
  vi.mocked(useDelegatedUnderParent).mockReturnValue(new Set());
  vi.mocked(resolveBotRoster).mockReturnValue({ primary: null, owners: [], hidden: [] } as never);
  const start = vi.fn().mockResolvedValue({ draftId: "another" });
  vi.mocked(useNewThreadHandler).mockReturnValue(start);
  function Probe() {
    const { openProject } = useInkProjectOpener();
    return (
      <button type="button" onClick={() => void openProject(arm)}>
        Open arm
      </button>
    );
  }
  const viewer = useInkViewerStore.getState();
  const drafts = useComposerDraftStore.getState();
  try {
    const local = scopeProjectRef(HOST_A, arm.id);
    const draftId = DraftId.make("unsent");
    drafts.setProjectDraftThreadId(local, draftId);
    drafts.setPrompt(draftId, "Is the axis lead long enough?");
    drafts.setProjectDraftThreadId(local, DraftId.make("blank"));
    const other = DraftId.make("other-host");
    drafts.setProjectDraftThreadId(scopeProjectRef(HOST_B, arm.id), other);
    drafts.setPrompt(other, "Fit a longer lead on the other machine.");
    await using screen = await render(<Probe />);
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
    await screen.getByRole("button", { name: "Open arm" }).click();
    expect(start).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith({ to: "/draft/$draftId", params: { draftId } });
    expect(drafts.getComposerDraft(draftId)?.prompt).toBe("Is the axis lead long enough?");

    // A send in progress no longer belongs in an unsent composer.
    drafts.markDraftThreadPromoting(draftId);
    await screen.getByRole("button", { name: "Open arm" }).click();
    expect(start).toHaveBeenCalledExactlyOnceWith(local);
    expect(navigate).toHaveBeenCalledTimes(1);
  } finally {
    useComposerDraftStore.setState(drafts);
    viewer.setOpen(viewer.open);
    requests.drain();
    vi.mocked(inkJsonRequest).mockReset();
    vi.mocked(useNewThreadHandler).mockReset();
    vi.mocked(useVisibleThreadShells).mockReset();
    vi.mocked(useDelegatedUnderParent).mockReset();
    vi.mocked(resolveBotRoster).mockReset();
  }
});

it("asks a project's engine for its model before it starts a bot there", async () => {
  resetHomeTestState();
  const requests = holdRequests();
  const arm = homeProject(HOST_A, "arm");
  vi.mocked(useVisibleThreadShells).mockReturnValue([]);
  vi.mocked(useDelegatedUnderParent).mockReturnValue(new Set());
  vi.mocked(resolveBotRoster).mockReturnValue({ primary: null, owners: [], hidden: [] } as never);
  const bot = Promise.withResolvers<null>();
  vi.mocked(useNewThreadHandler).mockReturnValue((() => bot.promise) as never);
  let failed: unknown = null;
  function Probe() {
    const { openProject } = useInkProjectOpener();
    const open = () => openProject(arm, "/work/arm/arm.ink").catch((error) => (failed = error));
    return (
      <button type="button" onClick={() => void open()}>
        Open arm
      </button>
    );
  }
  const viewer = useInkViewerStore.getState();
  try {
    await using screen = await render(<Probe />);
    await screen.getByRole("button", { name: "Open arm" }).click();
    await vi.waitFor(() =>
      expect(requests.seen).toEqual([
        { environmentId: HOST_A, body: { project: "/work/arm", model: "/work/arm/arm.ink" } },
      ]),
    );
    expect(failed).toBeNull();
    bot.resolve(null);
    await vi.waitFor(() => expect(failed).toBeInstanceOf(Error));
  } finally {
    viewer.setOpen(viewer.open);
    requests.drain();
    vi.mocked(inkJsonRequest).mockReset();
    vi.mocked(useNewThreadHandler).mockReset();
    vi.mocked(useVisibleThreadShells).mockReset();
    vi.mocked(useDelegatedUnderParent).mockReset();
    vi.mocked(resolveBotRoster).mockReset();
  }
});

it("serializes same-host Home switches and waits for an in-flight Home fallback before a viewport model pick", async () => {
  resetHomeTestState();
  const requests = holdRequests();
  const armThread = ThreadId.make("arm-same-host-bot");
  const gimbalThread = ThreadId.make("gimbal-same-host-bot");
  const arm = homeProject(HOST_A, "arm");
  const gimbal = homeProject(HOST_A, "gimbal");
  vi.mocked(useVisibleThreadShells).mockReturnValue([]);
  vi.mocked(useDelegatedUnderParent).mockReturnValue(new Set());
  vi.mocked(resolveBotRoster).mockImplementation(
    ({ projectId }) =>
      ({
        primary:
          projectId === arm.id
            ? { environmentId: HOST_A, id: armThread }
            : { environmentId: HOST_A, id: gimbalThread },
        owners: [],
        hidden: [],
      }) as never,
  );
  function Probe() {
    const { openProject } = useInkProjectOpener();
    return (
      <div>
        <button type="button" onClick={() => void openProject(arm, "/work/arm/arm.ink")}>
          Open arm
        </button>
        <button type="button" onClick={() => void openProject(gimbal, "/work/gimbal/gimbal.ink")}>
          Open gimbal
        </button>
      </div>
    );
  }
  try {
    await using screen = await render(<Probe />);
    vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);

    // 1. Same-host A -> B must wait for A's `/project` to finish on the server before sending B's.
    await screen.getByRole("button", { name: "Open arm" }).click();
    await screen.getByRole("button", { name: "Open gimbal" }).click();
    expect(requests.seen).toEqual([
      { environmentId: HOST_A, body: { project: "/work/arm", model: "/work/arm/arm.ink" } },
    ]);

    const armRequests = requests.take(HOST_A);
    expect(armRequests).toHaveLength(1);
    expect(armRequests[0]?.signal?.aborted ?? false).toBe(false);
    for (const request of armRequests) request.answer({ fileAbs: null });
    await vi.waitFor(() =>
      expect(requests.seen).toEqual([
        { environmentId: HOST_A, body: { project: "/work/arm", model: "/work/arm/arm.ink" } },
        {
          environmentId: HOST_A,
          body: { project: "/work/gimbal", model: "/work/gimbal/gimbal.ink" },
        },
      ]),
    );

    // 2. Legacy `/project` triggers Home's fallback `/open`; a viewport pick made while that
    // fallback is in flight must wait for it so the user's pick always runs last on the engine.
    for (const request of requests.take(HOST_A)) request.answer({ fileAbs: null });
    await vi.waitFor(() =>
      expect(requests.seen.at(-1)).toEqual({
        environmentId: HOST_A,
        body: { file: "/work/gimbal/gimbal.ink" },
      }),
    );

    const { actions } = makeTestStage(null, null, { environmentId: HOST_A, projectId: gimbal.id });
    actions.openModel("/work/gimbal/bracket.ink");
    // While Home's fallback `/open` is still held, the picker has not raced ahead of it.
    await Promise.resolve();
    expect(requests.seen.at(-1)).toEqual({
      environmentId: HOST_A,
      body: { file: "/work/gimbal/gimbal.ink" },
    });

    // Once Home's fallback settles on the server, the picker sends the user's chosen model last.
    for (const request of requests.take(HOST_A)) request.answer({});
    await vi.waitFor(() =>
      expect(requests.seen.at(-1)).toEqual({
        environmentId: HOST_A,
        body: { file: "/work/gimbal/bracket.ink" },
      }),
    );
    for (const request of requests.take(HOST_A)) request.answer({});
  } finally {
    requests.drain();
    useInkViewerStore.getState().clearScene();
    vi.mocked(inkJsonRequest).mockReset();
    vi.mocked(useVisibleThreadShells).mockReset();
    vi.mocked(useDelegatedUnderParent).mockReset();
    vi.mocked(resolveBotRoster).mockReset();
  }
});

it("retries a failed first starter scan without caching an empty gallery", async () => {
  resetHomeTestState();
  const requests = holdRequests();
  function Gallery() {
    const { examples, failed, retry } = useInkStarterExamples();
    return (
      <button type="button" onClick={retry}>
        {failed ? "Retry" : examples === null ? "Loading" : (examples[0]?.name ?? "Empty")}
      </button>
    );
  }
  await using screen = await render(<Gallery />);
  requests.drain({});
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(screen.getByText("Loading")).toBeVisible();
  requests.answer(null);
  await expect.element(screen.getByText("Gimbal")).toBeVisible();
});
