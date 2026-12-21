import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../index.css";

import { applyThemePalette } from "../themePalette";
import { refreshTheme } from "../hooks/useTheme";
import { textContrast } from "../../test/contrast";
import { render, stubGlobal } from "../../test/render";
import { openInkSignIn, useInkAccount } from "../cloud/inkAccount";
import { hasInkAccountConfig } from "../cloud/publicConfig";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { SidebarProvider } from "../components/ui/sidebar";
import { useDesktopUpdateState } from "../state/desktopUpdate";
import { signedInAccount, availableUpdate } from "../../test/inkAccount";
import { ToastProvider, toastManager } from "../components/ui/toast";
import {
  readProjects,
  subscribeProjects,
  useProjects,
  useServerConfigs,
  useVisibleThreadShells,
} from "../state/entities";
import { useEnvironmentsWithScope } from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { inkFetch, inkJsonRequest } from "./inkApi";
import { useInkViewerStore } from "./viewer/viewerStore";
import { NewProjectDialog } from "./InkHomeProjectDialogs";
import { completeOnboarding } from "../onboarding/firstRun";
import { InkProjectsHome as Gallery, playDemoOnceLoaded } from "./InkProjectsHome";
import { InkWelcome } from "./InkWelcome";
import type { InkDiscoveredProject, InkProjectSummary } from "./inkProjectsHome.logic";
import {
  useInkDiscoveredProjects,
  useInkHomeDefaults,
  useInkHomeLocalEnvironmentId,
  useInkHomeRequestHost,
  useInkProjectOpener,
  useInkProjectSummaries,
  useInkStarterExamples,
} from "./useInkProjectsHome";

vi.mock("../cloud/inkAccount", { spy: true });
vi.mock("../cloud/publicConfig", { spy: true });
vi.mock("../state/desktopUpdate", { spy: true });
vi.mock("../state/entities", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("./inkApi", { spy: true });
vi.mock("../onboarding/firstRun", { spy: true });
// The server-backed lists are stubbed; creating a folder still goes through `fetch`.
vi.mock(import("./useInkProjectsHome"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useInkProjectSummaries: vi.fn(),
    useInkDiscoveredProjects: vi.fn(),
    useInkHomeDefaults: vi.fn(),
    useInkHomeLocalEnvironmentId: vi.fn(),
    useInkHomeRequestHost: vi.fn(actual.useInkHomeRequestHost),
    useInkStarterExamples: vi.fn(),
    useInkProjectOpener: vi.fn(),
  };
});

function InkProjectsHome() {
  return (
    <SharedTooltipProvider>
      <SidebarProvider>
        <Gallery />
      </SidebarProvider>
    </SharedTooltipProvider>
  );
}

const LOCAL = EnvironmentId.make("local");
const TITLES = [
  "Pan-tilt gimbal",
  "FRC 2026 Robot",
  "Robot arm",
  "Desk organizer",
  "Keyboard case",
  "Drone frame",
  "Camera slider",
  "Plant waterer",
];

function project(title: string, index: number): EnvironmentProject {
  return {
    id: ProjectId.make(`project-${index}`),
    environmentId: LOCAL,
    title,
    workspaceRoot: `/home/me/.ink-build/projects/${title.toLowerCase().replaceAll(" ", "-")}`,
    defaultModelSelection: null,
    scripts: [],
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** The app's project list as a tiny live store, so archiving really takes a card off Home. */
function setUpHome(
  titles: readonly string[],
  access: { readonly operate?: boolean; readonly organize?: boolean } = {},
) {
  vi.mocked(hasInkAccountConfig).mockReturnValue(false);
  vi.mocked(useDesktopUpdateState).mockReturnValue(null);
  vi.mocked(useInkHomeRequestHost).mockReset();
  vi.mocked(inkJsonRequest).mockReset();
  let projects = titles.map(project);
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const setProjects = (next: EnvironmentProject[]) => {
    projects = next;
    for (const listener of listeners) listener();
  };
  let archives = 0;
  const setArchived = (projectId: string, archived: boolean) =>
    setProjects(
      projects.map((candidate) =>
        candidate.id === projectId
          ? {
              ...candidate,
              archivedAt: archived ? `2026-02-01T00:00:0${(archives += 1)}.000Z` : null,
            }
          : candidate,
      ),
    );
  const update = vi.fn(async ({ input }: { input: { projectId: string; archived: boolean } }) => {
    setArchived(input.projectId, input.archived);
    return { _tag: "Success", value: undefined };
  });
  const opener = { openProject: vi.fn(), openFolder: vi.fn(), canOpenFolder: true };
  opener.openProject.mockResolvedValue(undefined);
  opener.openFolder.mockResolvedValue(undefined);
  vi.mocked(useProjects).mockImplementation(() => useSyncExternalStore(subscribe, () => projects));
  vi.mocked(readProjects).mockImplementation(() => projects);
  vi.mocked(subscribeProjects).mockImplementation((listener) =>
    subscribe(() => listener(projects)),
  );
  vi.mocked(useVisibleThreadShells).mockReturnValue([]);
  vi.mocked(useOrchestrationCommand).mockReturnValue(update as never);
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        LOCAL,
        {
          environment: { capabilities: { projectOrganization: access.organize ?? true } },
        } as unknown as EnvironmentServerConfig,
      ],
    ]),
  );
  vi.mocked(useEnvironmentsWithScope).mockReturnValue(
    new Set(access.operate === false ? [] : [LOCAL]),
  );
  vi.mocked(useInkProjectSummaries).mockReturnValue(() => ({}));
  vi.mocked(useInkHomeLocalEnvironmentId).mockReturnValue(LOCAL);
  vi.mocked(useInkDiscoveredProjects).mockReturnValue([]);
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples: [],
    viewerMissing: false,
    failed: false,
    retry: vi.fn(),
  });
  vi.mocked(useInkHomeDefaults).mockReturnValue({
    defaultParentDir: "/home/me/.ink-build/projects",
    homeDir: "/home/me",
  });
  vi.mocked(useInkProjectOpener).mockReturnValue(opener);
  return {
    projects: () => projects,
    setProjects,
    setArchived,
    update,
    opener,
  };
}

function cardLabels(container: HTMLElement): string[] {
  return [...container.querySelectorAll("[data-ink-home-card]")].map(
    (card) => card.getAttribute("aria-label") ?? "",
  );
}

function cards(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("[data-ink-home-card]")];
}

/** Answers Ink's own API with `answer`; anything else the app fetches goes to the network as usual. */
function stubInkFetch(answer: () => Promise<Response>): Disposable {
  const network = globalThis.fetch.bind(globalThis);
  return stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith("/api/ink/") ? answer() : network(input, init),
    ),
  );
}

function pressSlashOutsideAnyField() {
  (document.activeElement as HTMLElement | null)?.blur();
  return userEvent.keyboard("/");
}

it("keeps global controls below the last card and opens the signed-in account", async () => {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1280, 720);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
  };
  setUpHome(TITLES);
  vi.mocked(hasInkAccountConfig).mockReturnValue(true);
  vi.mocked(useInkAccount).mockReturnValue(signedInAccount);
  vi.mocked(useDesktopUpdateState).mockReturnValue(availableUpdate);
  await using screen = await render(<InkProjectsHome />);
  const nav = screen.getByRole("navigation", { name: "App" });
  expect(screen.container.querySelector("[data-ink-home-topbar] button")).toBeNull();
  for (const name of ["Settings", "Usage", "Ink account", "Update 1.2.3 ready to download"]) {
    expect(screen.getByRole("button", { name }).all()).toHaveLength(1);
    const button = nav.getByRole("button", { name }).element();
    expect(button.getBoundingClientRect().right).toBeLessThan(window.innerWidth / 4);
    expect(button.closest("li")?.parentElement?.tagName).toBe("UL");
  }
  const bounds = nav.element().getBoundingClientRect();
  expect(bounds.bottom).toBe(window.innerHeight);
  const last = cards(screen.container).at(-1)!;
  expect(last.getBoundingClientRect().bottom).toBeGreaterThan(bounds.top);
  last.scrollIntoView({ block: "end" });
  expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(bounds.top);
  expect(nav.element().getBoundingClientRect().top).toBe(bounds.top);
  const account = nav.getByRole("button", { name: "Ink account" });
  await account.hover();
  await expect.element(page.getByText("Signed in as Alex Lee")).toBeVisible();
  await account.click();
  await expect.element(page.getByRole("dialog", { name: "Ink account" })).toBeVisible();
  await expect.element(page.getByText("alex@example.com")).toBeVisible();
});

it("starts sign-in once and shows manual updates even with Usage hidden", async () => {
  setUpHome([]);
  vi.mocked(hasInkAccountConfig).mockReturnValue(true);
  vi.mocked(useInkAccount).mockReturnValue({
    isLoaded: true,
    isSignedIn: false,
    identity: null,
    userId: null,
  });
  vi.mocked(useDesktopUpdateState).mockReturnValue({
    ...availableUpdate,
    enabled: false,
    status: "manual",
  });
  const request = Promise.withResolvers<void>();
  vi.mocked(openInkSignIn).mockReturnValue(request.promise);
  localStorage.setItem("t3code.hiddenNavigationEntries", JSON.stringify(["usage"]));
  using _restore = {
    [Symbol.dispose]: () => localStorage.removeItem("t3code.hiddenNavigationEntries"),
  };
  await using screen = await render(<InkProjectsHome />);
  expect(screen.getByRole("button", { name: "Usage" }).query()).toBeNull();
  const signIn = screen.getByRole("button", { name: "Sign in to Ink Account" });
  await signIn.click();
  await expect.element(signIn).toBeDisabled();
  expect(openInkSignIn).toHaveBeenCalledOnce();
  request.resolve();
  await expect.element(signIn).toBeEnabled();
  await screen.getByRole("button", { name: "Manual update required" }).click();
  await expect.element(page.getByText("Update 1.2.3 available")).toBeVisible();
});

it("puts the first starter in view on a small screen straight from Welcome", async () => {
  const { innerWidth, innerHeight } = window;
  await page.viewport(375, 667);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
  };
  setUpHome([]);
  const example = {
    id: "gimbal",
    name: "Gimbal",
    description: null,
    dirPath: "/examples/gimbal",
    modelPath: "/examples/gimbal/gimbal.ink",
  };
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples: [example],
    viewerMissing: false,
    failed: false,
    retry: vi.fn(),
  });
  vi.mocked(inkFetch).mockResolvedValue(new Response(null, { status: 404 }));
  await using screen = await render(<InkProjectsHome />);

  const home = screen.getByRole("link", { name: "Ink Build home" });
  await expect.element(home).toBeVisible();
  expect(home.element().querySelector("[data-signing-nib]")).toBeNull();
  const nav = screen.getByRole("navigation", { name: "App" }).element();
  expect(nav.getBoundingClientRect().left).toBe(0);
  expect(nav.getBoundingClientRect().bottom).toBe(window.innerHeight);
  expect(screen.getByRole("heading", { name: "Starter examples" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: /More examples/ }).query()).toBeNull();
  const starter = screen.getByRole("button", { name: "Open Gimbal" });
  await expect.element(starter).toBeVisible();
  expect(starter.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
  expect(screen.getByRole("button", { name: "New project" }).all()).toHaveLength(1);
});

it("opens every example as the user's own copy, never the bundled folder", async () => {
  const { opener } = setUpHome([]);
  vi.mocked(useInkHomeRequestHost).mockReturnValue(LOCAL);
  // Not a featured starter: before, this opened in place inside the installed app.
  const example = {
    id: "bench-fan-station",
    name: "Bench fan station",
    description: null,
    dirPath: "/app/resources/ink/electronics/examples/bench-fan-station",
    modelPath: "/app/resources/ink/electronics/examples/bench-fan-station/bench-fan-station.ink",
  };
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples: [example],
    viewerMissing: false,
    failed: false,
    retry: vi.fn(),
  });
  vi.mocked(inkFetch).mockResolvedValue(new Response(null, { status: 404 }));
  const path = "/home/me/.ink-build/projects/bench-fan-station";
  const model = path + "/bench-fan-station.ink";
  vi.mocked(inkJsonRequest)
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: { path, name: "Bench fan station", primaryModelPath: model },
    })
    .mockResolvedValue({ ok: true, status: 200, body: { projects: [] } });
  await using screen = await render(<InkProjectsHome />);
  await userEvent.click(screen.getByRole("button", { name: "Open Bench fan station" }));
  await vi.waitFor(() =>
    expect(opener.openFolder).toHaveBeenCalledWith({ path, model, title: "Bench fan station" }),
  );
  expect(opener.openFolder).toHaveBeenCalledOnce();
  expect(
    vi
      .mocked(inkJsonRequest)
      .mock.calls.filter(([url]) => url.endsWith("/copy-example"))
      .map(([, body, target]) => [body, target?.environmentId]),
  ).toEqual([[{ exampleId: "bench-fan-station", name: "Bench fan station" }, LOCAL]]);
});

it("leads the starters with the moving robot and the gimbal, and plays the robot once it loads", async () => {
  const { opener } = setUpHome([]);
  vi.mocked(useInkHomeRequestHost).mockReturnValue(LOCAL);
  const entry = (id: string) => (id === "frc-limestone" ? "demo.ink" : `${id}.ink`);
  const examples = [
    "oshcut-chopper",
    "oshcut-tray",
    "oshcut-enclosure",
    "oshcut-inspection-arm",
    "frc-limestone",
    "pan-tilt-gimbal",
  ].map((id) => ({
    id,
    name: id,
    description: null,
    dirPath: "/catalog/assemblies/" + id,
    modelPath: `/catalog/assemblies/${id}/${entry(id)}`,
  }));
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples,
    viewerMissing: false,
    failed: false,
    retry: vi.fn(),
  });
  vi.mocked(inkFetch).mockResolvedValue(new Response(null, { status: 404 }));
  const path = "/home/me/.ink-build/projects/limestone-frc-robot";
  const model = path + "/demo.ink";
  vi.mocked(inkJsonRequest)
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: { path, name: "Limestone FRC robot", primaryModelPath: model },
    })
    .mockResolvedValue({ ok: true, status: 200, body: { projects: [] } });
  await using screen = await render(<InkProjectsHome />);
  expect(cardLabels(screen.container)).toEqual([
    "Open Limestone FRC robot",
    "Open Pan-tilt gimbal",
    "Open Tilting inspection arm",
    "Open Optical chopper",
    "Open Instrument tray",
    "Open Raspberry Pi 5 enclosure",
  ]);
  await vi.waitFor(() => {
    for (const card of cards(screen.container))
      expect(card.querySelector("img")?.naturalWidth).toBeGreaterThan(0);
  });

  await userEvent.click(screen.getByRole("button", { name: "Open Limestone FRC robot" }));
  await vi.waitFor(() =>
    expect(opener.openFolder).toHaveBeenCalledWith({ path, model, title: "Limestone FRC robot" }),
  );
  // The engine names the new model, then the viewer gives its motion a span: play from the start.
  const store = useInkViewerStore.getState();
  await using _reset = {
    [Symbol.asyncDispose]: async () => {
      useInkViewerStore.getState().setMotionScene(null, null, undefined);
      useInkViewerStore.setState({ engineState: null });
    },
  };
  useInkViewerStore.setState({ engineState: { ...store.engineState, fileAbs: model } as never });
  expect(useInkViewerStore.getState().motion.playing).toBe(false);
  useInkViewerStore
    .getState()
    .setMotionScene(["session", "inst", model, ""].join("\0"), [0, 12], 0);
  expect(useInkViewerStore.getState().motion).toMatchObject({ playing: true, time: 0 });
});

it("leads with Kestrel's harness, opens its own entry file and plays it", async () => {
  const { opener } = setUpHome([]);
  vi.mocked(useInkHomeRequestHost).mockReturnValue(LOCAL);
  const example = (id: string, entry: string) => ({
    id,
    name: id,
    description: null,
    dirPath: "/catalog/assemblies/" + id,
    modelPath: `/catalog/assemblies/${id}/${entry}`,
  });
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples: [
      example("frc-limestone", "demo.ink"),
      example("pan-tilt-gimbal", "pan-tilt-gimbal.ink"),
      example("avionics-harness", "harness.ink"),
    ],
    viewerMissing: false,
    failed: false,
    retry: vi.fn(),
  });
  vi.mocked(inkFetch).mockResolvedValue(new Response(null, { status: 404 }));
  const path = "/home/me/.ink-build/projects/kestrel-camera-harness";
  const model = path + "/harness.ink";
  vi.mocked(inkJsonRequest)
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: { path, name: "Kestrel camera harness", primaryModelPath: model },
    })
    .mockResolvedValue({ ok: true, status: 200, body: { projects: [] } });
  await using screen = await render(<InkProjectsHome />);
  // Limestone and the gimbal stay; Kestrel's six live sliders lead.
  expect(cardLabels(screen.container)).toEqual([
    "Open Kestrel camera harness",
    "Open Limestone FRC robot",
    "Open Pan-tilt gimbal",
  ]);
  await vi.waitFor(() => {
    for (const card of cards(screen.container))
      expect(card.querySelector("img")?.naturalWidth).toBeGreaterThan(0);
  });
  expect(cards(screen.container)[0]!.querySelector("img")?.getAttribute("src")).toBe(
    "/starters/avionics-harness.webp",
  );

  await userEvent.click(screen.getByRole("button", { name: "Open Kestrel camera harness" }));
  await vi.waitFor(() =>
    expect(opener.openFolder).toHaveBeenCalledWith({
      path,
      model,
      title: "Kestrel camera harness",
    }),
  );
  expect(
    vi
      .mocked(inkJsonRequest)
      .mock.calls.filter(([url]) => url.endsWith("/copy-example"))
      .map(([, body]) => body),
  ).toEqual([{ exampleId: "avionics-harness", name: "Kestrel camera harness" }]);
  const store = useInkViewerStore.getState();
  await using _reset = {
    [Symbol.asyncDispose]: async () => {
      useInkViewerStore.getState().setMotionScene(null, null, undefined);
      useInkViewerStore.setState({ engineState: null });
    },
  };
  useInkViewerStore.setState({ engineState: { ...store.engineState, fileAbs: model } as never });
  useInkViewerStore.getState().setMotionScene(["session", "inst", model, ""].join("\0"), [0, 1], 0);
  expect(useInkViewerStore.getState().motion).toMatchObject({ playing: true, time: 0 });
});

it("features Kestrel only from its harness, never its native-routing companion", async () => {
  setUpHome([]);
  vi.mocked(useInkHomeRequestHost).mockReturnValue(LOCAL);
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples: [
      {
        id: "avionics-harness",
        name: "Kestrel",
        description: null,
        dirPath: "/catalog/assemblies/avionics-harness",
        modelPath: "/catalog/assemblies/avionics-harness/bought-harness.ink",
      },
      {
        id: "pan-tilt-gimbal",
        name: "pan-tilt-gimbal",
        description: null,
        dirPath: "/catalog/assemblies/pan-tilt-gimbal",
        modelPath: "/catalog/assemblies/pan-tilt-gimbal/pan-tilt-gimbal.ink",
      },
    ],
    viewerMissing: false,
    failed: false,
    retry: vi.fn(),
  });
  vi.mocked(inkFetch).mockResolvedValue(new Response(null, { status: 404 }));
  await using screen = await render(<InkProjectsHome />);
  expect(cardLabels(screen.container)).toEqual(["Open Pan-tilt gimbal"]);
});

it("leaves a starter's motion paused for someone who asked for reduced motion", async () => {
  const matchMedia = window.matchMedia.bind(window);
  using _reduced = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) =>
      query === "(prefers-reduced-motion: reduce)"
        ? ({ ...matchMedia(query), matches: true, media: query } as MediaQueryList)
        : matchMedia(query),
    );
  const model = "/home/me/.ink-build/projects/limestone-frc-robot/demo.ink";
  await using _reset = {
    [Symbol.asyncDispose]: async () => {
      useInkViewerStore.getState().setMotionScene(null, null, undefined);
      useInkViewerStore.setState({ engineState: null });
    },
  };
  playDemoOnceLoaded(model);
  useInkViewerStore.setState({
    engineState: { ...useInkViewerStore.getState().engineState, fileAbs: model } as never,
  });
  useInkViewerStore
    .getState()
    .setMotionScene(["session", "inst", model, ""].join("\0"), [0, 12], 0);
  expect(useInkViewerStore.getState().motion.playing).toBe(false);
});

it("copies a featured assembly once and opens the copy even after a failed first open", async () => {
  const { opener, setProjects } = setUpHome([]);
  vi.mocked(useInkHomeRequestHost).mockReturnValue(LOCAL);
  const examples = ["oshcut-tray", "other", "oshcut-chopper", "oshcut-enclosure"].map((id) => ({
    id,
    name: id,
    dirPath: "/catalog/assemblies/" + id,
    modelPath: `/catalog/assemblies/${id}/${id}.ink`,
    description: null,
  }));
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples,
    viewerMissing: false,
    failed: false,
    retry: vi.fn(),
  });
  vi.mocked(inkFetch).mockResolvedValue(new Response(null, { status: 404 }));
  const path = "/projects/optical-chopper-2";
  const model = path + "/oshcut-chopper.ink";
  vi.mocked(inkJsonRequest)
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: { path, name: "Optical chopper", primaryModelPath: model },
    })
    .mockResolvedValueOnce({ ok: true, status: 200, body: { projects: [] } });
  opener.canOpenFolder = false;
  opener.openFolder.mockRejectedValueOnce(new Error("Disconnected"));
  await using screen = await render(<InkProjectsHome />);
  expect(cardLabels(screen.container)).toEqual([
    "Open Optical chopper",
    "Open Instrument tray",
    "Open Raspberry Pi 5 enclosure",
  ]);
  const first = screen.getByRole("button", { name: "Open Optical chopper" });
  await expect.element(first).toBeDisabled();
  opener.canOpenFolder = true;
  setProjects([]);
  await expect.element(first).toBeEnabled();
  await userEvent.click(first);
  await vi.waitFor(() => expect(opener.openFolder).toHaveBeenCalledOnce());
  setProjects([project("Desk organizer", 0)]);
  await userEvent.click(first);
  await vi.waitFor(() => expect(opener.openFolder).toHaveBeenCalledTimes(2));
  expect(opener.openFolder).toHaveBeenLastCalledWith({ path, model, title: "Optical chopper" });
  expect(
    vi
      .mocked(inkJsonRequest)
      .mock.calls.filter(([url]) => url.endsWith("/copy-example"))
      .map(([, body, target]) => [body, target?.environmentId]),
  ).toEqual([[{ exampleId: "oshcut-chopper", name: "Optical chopper" }, LOCAL]]);
  await userEvent.click(screen.getByRole("button", { name: "All projects" }));
  await expect.element(screen.getByRole("button", { name: "Open Desk organizer" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Starter projects" }));
  expect(cards(screen.container)).toHaveLength(3);
});

it("distinguishes the editable copy and loads every bundled preview without a render server", async () => {
  setUpHome(["Optical chopper"]);
  const examples = [
    "oshcut-chopper",
    "oshcut-tray",
    "oshcut-enclosure",
    "oshcut-drive",
    "oshcut-camera",
    "oshcut-inspection-arm",
  ].map((id) => ({
    id,
    name: id,
    dirPath: "/catalog/" + id,
    modelPath: `/catalog/${id}/${id}.ink`,
    description: null,
  }));
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples,
    viewerMissing: false,
    failed: false,
    retry: vi.fn(),
  });
  vi.mocked(inkFetch).mockResolvedValue(new Response(null, { status: 404 }));
  await using screen = await render(<InkProjectsHome />);
  const gallery = cards(screen.container);
  expect(gallery).toHaveLength(7);
  await expect
    .element(screen.getByRole("button", { name: "Open Optical chopper", exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Make a copy · Optical chopper", exact: true }))
    .toBeVisible();
  await vi.waitFor(() => {
    for (const card of gallery.slice(1))
      expect(card.querySelector("img")?.naturalWidth).toBeGreaterThan(0);
  });
});

describe("finding a project on Home", () => {
  it("walks from projects to unopened examples and searches both in one grid", async () => {
    const { opener } = setUpHome(TITLES);
    vi.mocked(useInkHomeRequestHost).mockReturnValue(LOCAL);
    vi.mocked(inkJsonRequest).mockResolvedValue({
      ok: true,
      status: 200,
      body: {
        path: "/projects/camera-mount",
        name: "Camera mount",
        primaryModelPath: "/projects/camera-mount/bracket.ink",
      },
    });
    const example = {
      id: "oshcut-camera",
      name: "Camera mount",
      description: "Folded aluminum.",
      dirPath: "/examples/oshcut-camera",
      modelPath: "/examples/oshcut-camera/bracket.ink",
    };
    vi.mocked(useInkStarterExamples).mockReturnValue({
      examples: [
        example,
        {
          ...example,
          id: "open",
          name: "Existing",
          dirPath: project(TITLES[0]!, 0).workspaceRoot + "/",
        },
      ],
      viewerMissing: false,
      failed: false,
      retry: vi.fn(),
    });
    vi.mocked(inkFetch).mockResolvedValue(new Response(null, { status: 404 }));
    await using screen = await render(<InkProjectsHome />);

    const gallery = cards(screen.container);
    expect(gallery).toHaveLength(TITLES.length + 1);
    expect(gallery.at(-1)?.closest("ul")).toBe(gallery[0]?.closest("ul"));
    gallery[TITLES.length - 1]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    const starter = screen.getByRole("button", { name: "Open Camera mount" });
    await expect.element(starter).toHaveFocus();
    const find = screen.getByRole("searchbox", { name: "Find a project" });
    await userEvent.fill(find, "camera");
    expect(cardLabels(screen.container)).toEqual(["Open Camera slider", "Open Camera mount"]);
    await userEvent.fill(find, "oshcut bracket");
    expect(cardLabels(screen.container)).toEqual(["Open Camera mount"]);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(opener.openFolder).toHaveBeenCalledWith({
        path: "/projects/camera-mount",
        model: "/projects/camera-mount/bracket.ink",
        title: example.name,
      }),
    );
  });

  it("wraps an unbroken search beside Clear search", async () => {
    const { innerWidth, innerHeight } = window;
    await using _restore = {
      [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight),
    };
    await page.viewport(640, 800);
    setUpHome(TITLES);
    await using screen = await render(<InkProjectsHome />);
    const query = "roboticarm".repeat(8);
    await screen.getByRole("searchbox", { name: "Find a project" }).fill(query);
    const miss = screen.getByText(`No projects match “${query}”.`).element();
    expect(miss.scrollWidth).toBeLessThanOrEqual(miss.clientWidth);
  });

  it("finds, opens and walks a big gallery from the keyboard", async () => {
    const { projects, opener } = setUpHome(TITLES);
    await using screen = await render(<InkProjectsHome />);
    const find = screen.getByRole("searchbox", { name: "Find a project" });
    await expect.element(find).toBeInTheDocument();

    // "/" jumps to Find from anywhere on Home without typing a slash.
    await pressSlashOutsideAnyField();
    await expect.element(find).toHaveFocus();
    await expect.element(find).toHaveValue("");

    await userEvent.keyboard("robot");
    await vi.waitFor(() =>
      expect(cardLabels(screen.container)).toEqual(["Open Robot arm", "Open FRC 2026 Robot"]),
    );
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(opener.openProject).toHaveBeenCalledTimes(1));
    expect(opener.openProject.mock.calls[0]?.[0]).toBe(projects()[2]);

    // A miss says so and offers the way back.
    await userEvent.fill(find, "submarine");
    await expect.element(screen.getByText("No projects match “submarine”.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await expect.element(find).toHaveFocus();
    await vi.waitFor(() => expect(cards(screen.container)).toHaveLength(TITLES.length));

    // Arrow keys move between cards as they sit on screen, and up from the top returns to Find.
    await userEvent.keyboard("{ArrowDown}");
    const all = cards(screen.container);
    expect(document.activeElement).toBe(all[0]);
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(all[1]);
    const top = all[0]!.getBoundingClientRect().top;
    const columns = all.filter((card) => card.getBoundingClientRect().top === top).length;
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(all[Math.min(1 + columns, all.length - 1)]);
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(all.at(-1));
    await userEvent.keyboard("{Home}{ArrowUp}");
    await expect.element(find).toHaveFocus();
  });

  it("leaves Enter to an input method that is still composing", async () => {
    const { opener } = setUpHome(TITLES);
    await using screen = await render(<InkProjectsHome />);
    const find = screen.getByRole("searchbox", { name: "Find a project" });
    await userEvent.fill(find, "robot");
    find
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      );
    find
      .element()
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true }));
    expect(opener.openProject).not.toHaveBeenCalled();
    await expect.element(find).toHaveValue("robot");
  });

  it("keeps an active filter on screen but leaves / alone below the bar or under a menu", async () => {
    const { setProjects, projects } = setUpHome(TITLES);
    await using screen = await render(<InkProjectsHome />);
    const find = screen.getByRole("searchbox", { name: "Find a project" });

    // A menu owns the keyboard even when focus sits outside it.
    await userEvent.click(screen.getByRole("button", { name: "Project actions for Robot arm" }));
    await expect.element(screen.getByRole("menu")).toBeInTheDocument();
    await pressSlashOutsideAnyField();
    await expect.element(find).not.toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(document.querySelector("[role=menu]")).toBeNull());

    await userEvent.fill(find, "robot");
    setProjects(projects().slice(0, 3));
    await expect.element(find).toHaveValue("robot");
    await pressSlashOutsideAnyField();
    await expect.element(find).not.toHaveFocus();
  });
});

describe("projects on two hosts", () => {
  it("shows, opens and renders each host's own model when both hold the same folder path", async () => {
    const workshop = EnvironmentId.make("workshop");
    const { opener, setProjects } = setUpHome([]);
    const desk = { ...project("Desk arm", 0), workspaceRoot: "/work/arm" };
    const shop = { ...project("Shop arm", 1), environmentId: workshop, workspaceRoot: "/work/arm" };
    const shopRover = {
      ...project("Shop rover", 2),
      environmentId: workshop,
      workspaceRoot: "/work/rover",
    };
    setProjects([desk, shop, shopRover]);
    const summary = (root: string, model: string): InkProjectSummary => ({
      root,
      exists: true,
      primaryModelPath: model,
      primaryModelName: model.split("/").at(-1) ?? null,
      modelCount: 1,
      lastModifiedMs: 5,
    });
    vi.mocked(useInkProjectSummaries).mockReturnValue((environmentId) =>
      environmentId === workshop
        ? {
            "/work/arm": summary("/work/arm", "/work/arm/shop.ink"),
            "/work/rover": summary("/work/rover", "/work/rover/shop.ink"),
          }
        : { "/work/arm": summary("/work/arm", "/work/arm/desk.ink") },
    );
    // The rover on the workshop machine must not hide the local rover.
    const rover: InkDiscoveredProject = {
      ...summary("/work/rover", "/work/rover/desk.ink"),
      title: "Rover",
      canonicalRoot: "/work/rover",
      managed: true,
      hasGit: false,
    };
    vi.mocked(useInkDiscoveredProjects).mockReturnValue([rover]);
    vi.mocked(inkFetch).mockImplementation(async () => new Response(null, { status: 404 }));

    await using screen = await render(<InkProjectsHome />);
    await vi.waitFor(() =>
      expect(cardLabels(screen.container).toSorted()).toEqual([
        "Open Desk arm",
        "Open Rover",
        "Open Shop arm",
        "Open Shop rover",
      ]),
    );

    // Each card gets its preview from the machine that owns the project.
    const thumbnailHosts = () =>
      vi
        .mocked(inkFetch)
        .mock.calls.filter(([, path]) => path.startsWith("/api/ink/model-thumbnail"))
        .map(([target, path]) => [
          target?.environmentId ?? null,
          decodeURIComponent(path).split("&v=")[0],
        ]);
    await vi.waitFor(() =>
      expect(thumbnailHosts().toSorted()).toEqual([
        [null, expect.stringContaining("/work/arm/desk.ink")],
        [null, expect.stringContaining("/work/rover/desk.ink")],
        [workshop, expect.stringContaining("/work/arm/shop.ink")],
        [workshop, expect.stringContaining("/work/rover/shop.ink")],
      ]),
    );

    await userEvent.click(screen.getByRole("button", { name: "Open Shop arm" }));
    await vi.waitFor(() =>
      expect(opener.openProject).toHaveBeenCalledWith(shop, "/work/arm/shop.ink"),
    );
    await expect
      .element(screen.getByRole("button", { name: "Open Shop arm" }))
      .not.toHaveAttribute("aria-busy");
    await userEvent.click(screen.getByRole("button", { name: "Open Desk arm" }));
    await vi.waitFor(() =>
      expect(opener.openProject).toHaveBeenCalledWith(desk, "/work/arm/desk.ink"),
    );
  });
});

describe("removing a project from Home", () => {
  it("takes the card away, keeps the project, and the toast's Undo brings it back", async () => {
    const { projects, update } = setUpHome(TITLES.slice(0, 3));
    await using screen = await render(
      <ToastProvider>
        <InkProjectsHome />
      </ToastProvider>,
    );
    // A short gallery needs no Find field.
    expect(screen.container.querySelector("[role=search]")).toBeNull();
    await expect.element(screen.getByRole("button", { name: "Open Robot arm" })).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Project actions for Robot arm" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove from Home" }));
    await expect
      .element(screen.getByRole("button", { name: "Open Robot arm" }))
      .not.toBeInTheDocument();
    expect(update).toHaveBeenCalledWith({
      environmentId: LOCAL,
      input: { projectId: projects()[2]!.id, archived: true },
    });
    await expect.element(page.getByText("Removed Robot arm from Home")).toBeVisible();
    await expect.element(page.getByText("Its folder and bots are kept.")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Undo" }));
    await expect.element(screen.getByRole("button", { name: "Open Robot arm" })).toBeVisible();
    expect(projects()[2]!.archivedAt).toBeNull();
    await expect.element(page.getByText("Removed Robot arm from Home")).not.toBeInTheDocument();
  });

  it("never lets an old toast undo a later removal", async () => {
    const { projects, setArchived, update } = setUpHome(TITLES.slice(0, 3));
    const addToast = vi.spyOn(toastManager, "add");
    using _restore = { [Symbol.dispose]: () => addToast.mockRestore() };
    await using screen = await render(<InkProjectsHome />);
    const remove = async () => {
      await userEvent.click(screen.getByRole("button", { name: "Project actions for Robot arm" }));
      await userEvent.click(screen.getByRole("menuitem", { name: "Remove from Home" }));
      await vi.waitFor(() => expect(addToast).toHaveBeenCalled());
      return addToast.mock.calls.at(-1)![0];
    };

    const first = await remove();
    // Reopening the folder unarchives it; removing it again stamps a new archive.
    setArchived(projects()[2]!.id, false);
    addToast.mockClear();
    const second = await remove();
    const laterStamp = projects()[2]!.archivedAt;
    expect(laterStamp).not.toBeNull();

    first.actionProps?.onClick?.({} as never);
    expect(update).toHaveBeenCalledTimes(2);
    expect(projects()[2]!.archivedAt).toBe(laterStamp);

    second.actionProps?.onClick?.({} as never);
    second.actionProps?.onClick?.({} as never);
    await vi.waitFor(() => expect(projects()[2]!.archivedAt).toBeNull());
    expect(update).toHaveBeenCalledTimes(3);
  });

  it("copies a folder path where the async clipboard is missing, as over plain http", async () => {
    setUpHome(TITLES.slice(0, 3));
    using addToast = vi.spyOn(toastManager, "add");
    using execCommand = vi.spyOn(document, "execCommand").mockReturnValue(true);
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    try {
      await using screen = await render(<InkProjectsHome />);
      await userEvent.click(screen.getByRole("button", { name: "Project actions for Robot arm" }));
      await userEvent.click(screen.getByRole("menuitem", { name: "Copy folder path" }));
      await vi.waitFor(() =>
        expect(addToast).toHaveBeenCalledWith(
          expect.objectContaining({ type: "info", title: "Copied folder path" }),
        ),
      );
      expect(execCommand).toHaveBeenCalledWith("copy");
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it.each([
    { label: "a read-only connection", access: { operate: false } },
    { label: "a host without project organization", access: { organize: false } },
  ])("offers nothing to remove on $label", async ({ access }) => {
    setUpHome(TITLES.slice(0, 3), access);
    await using screen = await render(<InkProjectsHome />);
    await userEvent.click(screen.getByRole("button", { name: "Project actions for Robot arm" }));
    await expect.element(screen.getByRole("menuitem", { name: "Copy folder path" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Remove from Home" }).query()).toBeNull();
  });
});

describe("packaged desktop Home actions", () => {
  it("explains invalid names and previews the folder used when a custom path is cleared", async () => {
    setUpHome([]);
    await using screen = await render(<InkProjectsHome />);
    await screen.getByRole("button", { name: "New project" }).first().click();
    const name = page.getByRole("textbox", { name: "Name" });
    await expect.element(name).toHaveFocus();
    await name.fill("!!!");
    await expect.element(name).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Include at least one letter (A–Z) or number.");
    expect(textContrast(page.getByRole("alert").element())).toBeGreaterThanOrEqual(4.5);
    await name.fill("Rover arm");
    const path = page.getByText("~/.ink-build/projects/rover-arm");
    await expect.element(path).toBeVisible();
    await userEvent.keyboard("{Tab}{Enter}{Tab}");
    const parent = page.getByRole("textbox", { name: "Parent folder" });
    await expect.element(parent).toHaveFocus();
    await parent.fill("/work");
    await expect.element(page.getByText("/work/rover-arm")).toBeVisible();
    await parent.clear();
    await expect.element(path).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("waits for the desktop backend before submitting a project", async () => {
    setUpHome([]);
    vi.mocked(useInkHomeRequestHost).mockReturnValue(undefined);
    await using screen = await render(<InkProjectsHome />);
    await userEvent.click(screen.getByRole("button", { name: "New project" }).first());
    await userEvent.fill(screen.getByRole("textbox", { name: "Name" }), "Jig");
    await expect.element(screen.getByRole("button", { name: "Create project" })).toBeDisabled();
    await userEvent.keyboard("{Enter}");
    expect(inkJsonRequest).not.toHaveBeenCalled();
  });

  it.each(["blank", "example"])(
    "creates the %s project and refreshes this computer's list",
    async (kind) => {
      const { opener, setProjects } = setUpHome([]);
      setProjects([{ ...project("Remote arm", 0), environmentId: EnvironmentId.make("shop") }]);
      vi.mocked(useInkHomeRequestHost).mockImplementation((host) => host ?? LOCAL);
      const copy = kind === "example";
      const path = "/desk/jig";
      const model = path + "/jig.ink";
      vi.mocked(useInkStarterExamples).mockReturnValue({
        examples: [
          {
            id: "jig",
            name: "Jig",
            description: null,
            dirPath: "/examples",
            modelPath: "/examples/jig.ink",
          },
        ],
        viewerMissing: false,
        failed: false,
        retry: vi.fn(),
      });
      vi.mocked(inkFetch).mockResolvedValue(new Response(null, { status: 404 }));
      vi.mocked(inkJsonRequest)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          body: { path, name: "Jig", primaryModelPath: model },
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          body: { projects: [{ root: path, title: "Jig", exists: true }] },
        });

      await using screen = await render(<InkProjectsHome />);
      if (copy) {
        await userEvent.click(screen.getByRole("button", { name: "Project actions for Jig" }));
        await userEvent.click(screen.getByRole("menuitem", { name: "Make a copy" }));
      } else {
        await userEvent.click(screen.getByRole("button", { name: "New project" }));
      }
      if (!copy) await userEvent.fill(screen.getByRole("textbox", { name: "Name" }), "Jig");
      await userEvent.click(
        screen.getByRole("button", { name: copy ? "Copy and open" : "Create project" }),
      );
      await vi.waitFor(() =>
        expect(opener.openFolder).toHaveBeenCalledWith({
          path,
          title: "Jig",
          model: copy ? model : null,
        }),
      );
      expect(
        vi
          .mocked(inkJsonRequest)
          .mock.calls.map(([url, body, target]) => [url, body, target?.environmentId]),
      ).toEqual([
        [
          copy ? "/api/ink/home/copy-example" : "/api/ink/home/create-project",
          copy ? { name: "Jig", exampleId: "jig" } : { name: "Jig" },
          LOCAL,
        ],
        ["/api/ink/home/discovered", undefined, LOCAL],
      ]);
      const snapshot = JSON.parse(localStorage.getItem("ink-build:home-snapshot:v2") ?? "{}");
      expect(snapshot.environments.__local__.discovered[0].root).toBe(path);
    },
  );

  it("reveals each project's folder on the host that owns it", async () => {
    const shop = EnvironmentId.make("shop");
    const { setProjects } = setUpHome([]);
    const desk = project("Desk arm", 0);
    setProjects([
      desk,
      { ...desk, id: ProjectId.make("other"), title: "Shop arm", environmentId: shop },
    ]);
    vi.mocked(useInkHomeRequestHost).mockImplementation((host) => host ?? LOCAL);
    vi.mocked(inkJsonRequest).mockResolvedValue({
      ok: true,
      status: 200,
      body: { revealed: true },
    });
    await using screen = await render(<InkProjectsHome />);
    for (const title of ["Desk arm", "Shop arm"]) {
      await userEvent.click(screen.getByRole("button", { name: "Project actions for " + title }));
      await userEvent.click(screen.getByRole("menuitem", { name: /Reveal in/ }));
    }
    expect(
      vi.mocked(inkJsonRequest).mock.calls.map(([, , target]) => target?.environmentId),
    ).toEqual([LOCAL, shop]);
  });
});

describe("a New project name that is already taken", () => {
  async function openNewProject(screen: Awaited<ReturnType<typeof render>>, name: string) {
    await userEvent.click(screen.getByRole("button", { name: "New project" }).first());
    await userEvent.fill(screen.getByRole("textbox", { name: "Name" }), name);
  }

  it("opens the server's exact folder, closing only once it is open", async () => {
    const { opener } = setUpHome([]);
    using _fetch = stubInkFetch(async () =>
      Response.json(
        {
          error: "A folder named robot-arm already exists there.",
          existingPath: "/srv/real/robot-arm",
          existingName: "robot-arm",
        },
        { status: 409 },
      ),
    );
    opener.openFolder.mockRejectedValueOnce(new Error("Ink Build isn’t connected yet."));
    await using screen = await render(<InkProjectsHome />);

    await openNewProject(screen, "Robot arm");
    await userEvent.click(screen.getByRole("button", { name: "Create project" }));
    await expect
      .element(screen.getByText("A folder named robot-arm is already there."))
      .toBeInTheDocument();

    // A failed open keeps the dialog up to try again; a double click opens once.
    await userEvent.click(screen.getByRole("button", { name: "Open it" }));
    await expect.element(screen.getByText("Ink Build isn’t connected yet.")).toBeInTheDocument();
    await expect.element(screen.getByRole("dialog")).toBeInTheDocument();

    await userEvent.dblClick(screen.getByRole("button", { name: "Open it" }));
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    expect(opener.openFolder).toHaveBeenCalledTimes(2);
    expect(opener.openFolder).toHaveBeenLastCalledWith({
      path: "/srv/real/robot-arm",
      title: "Robot arm",
      model: null,
    });
  });

  it("offers nothing to open for a file in the way, or for a name already edited", async () => {
    setUpHome([]);
    let answer: (response: Response) => void = () => undefined;
    using _fetch = stubInkFetch(() => new Promise<Response>((resolve) => (answer = resolve)));
    await using screen = await render(<InkProjectsHome />);

    await openNewProject(screen, "A file");
    await userEvent.click(screen.getByRole("button", { name: "Create project" }));
    answer(Response.json({ error: "A file named a-file already exists there." }, { status: 409 }));
    await expect
      .element(screen.getByText("A file named a-file already exists there."))
      .toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open it" }).query()).toBeNull();

    // The answer about the old name arrives after the user has moved on: it is dropped.
    await userEvent.fill(screen.getByRole("textbox", { name: "Name" }), "Robot arm");
    await userEvent.click(screen.getByRole("button", { name: "Create project" }));
    await userEvent.fill(screen.getByRole("textbox", { name: "Name" }), "Rover");
    answer(
      Response.json(
        { error: "taken", existingPath: "/srv/real/robot-arm", existingName: "robot-arm" },
        { status: 409 },
      ),
    );
    await expect.element(screen.getByRole("button", { name: "Create project" })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Open it" }).query()).toBeNull();
    expect(screen.getByText("A folder named robot-arm is already there.").query()).toBeNull();
  });
});

it("wraps the full source name above the editable project copy", async () => {
  setUpHome([]);
  const example = {
    id: "jig",
    name: "MountingPlateAssembly".repeat(4),
    description: null,
    dirPath: "/jig",
    modelPath: "/jig/jig.ink",
  };
  await using _screen = await render(
    <NewProjectDialog source={{ kind: "example", example }} onClose={vi.fn()} onOpen={vi.fn()} />,
  );
  const source = page.getByText(example.name, { exact: true }).element();
  expect(source.scrollWidth).toBeLessThanOrEqual(source.clientWidth);
});

it("organizes project folders from the card menu and by dragging on narrow Home", async () => {
  const { innerWidth, innerHeight } = window;
  await page.viewport(375, 740);
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
  const { opener } = setUpHome(["Robot arm", "Desk organizer"]);
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples: [
      { id: "jig", name: "Jig", description: null, dirPath: "/jig", modelPath: "/jig/jig.ink" },
    ],
    viewerMissing: false,
    failed: false,
    retry: vi.fn(),
  });
  let snapshot = { folders: [], assignments: {} };
  vi.mocked(inkFetch).mockImplementation(async (_target, url, init) => {
    if (url !== "/api/ink/project-folders") return new Response(null, { status: 404 });
    if (init?.method === "PUT") {
      const { folders, assignments } = JSON.parse(String(init.body));
      snapshot = { folders, assignments };
    }
    return Response.json(snapshot);
  });
  await using screen = await render(<InkProjectsHome />);
  const button = (name: string | RegExp) => screen.getByRole("button", { name, exact: true });
  const item = (name: string) => screen.getByRole("menuitem", { name, exact: true });
  const input = screen.getByRole("textbox", { name: "Folder name" });
  await expect.element(button("Open Jig")).toBeVisible();
  // With no folders yet there is no folder bar at all, only the gallery.
  expect(button("New folder").query()).toBeNull();
  expect(button(/^All/).query()).toBeNull();
  await userEvent.click(button("Project actions for Robot arm"));
  await userEvent.click(item("Move to folder"));
  await userEvent.click(item("New folder…"));
  await userEvent.fill(input, "OSH Cut");
  await userEvent.click(button("Create folder"));
  await userEvent.click(button("New folder"));
  await userEvent.fill(input, "Spare");
  await userEvent.click(button("Create folder"));
  const spare = button("Spare (0)");
  await expect.element(spare).toBeVisible();
  const count = spare.element().lastElementChild!;
  expect(getComputedStyle(count).opacity).toBe("1");
  expect(textContrast(count)).toBeGreaterThanOrEqual(4.5);
  (button("Folder actions for OSH Cut").element() as HTMLElement).focus();
  for (const control of [spare, button("Folder actions for Spare")]) {
    await userEvent.tab();
    await expect.element(control).toHaveFocus();
    expect(getComputedStyle(control.element()).boxShadow).toContain("inset");
  }
  await userEvent.click(spare);
  await expect.element(screen.getByText(/Drag a project here/)).toBeVisible();
  await userEvent.click(button("Folder actions for Spare"));
  await userEvent.click(item("Delete folder"));
  const dialog = page.getByRole("dialog").element();
  using _theme = { [Symbol.dispose]: () => refreshTheme() };
  for (const mode of ["light", "dark"] as const) {
    document.documentElement.classList.toggle("dark", mode === "dark");
    applyThemePalette("ink:orange", mode);
    expect(textContrast(button("Delete folder").element()), mode).toBeGreaterThanOrEqual(4.5);
    expect(textContrast(dialog.querySelector("p")!), mode).toBeGreaterThanOrEqual(4.5);
    expect(textContrast(dialog.querySelector("svg")!), mode).toBeGreaterThanOrEqual(4.5);
  }
  await userEvent.click(button("Delete folder"));
  await userEvent.click(button("OSH Cut (1)"));
  expect(cardLabels(screen.container)).toEqual(["Open Robot arm"]);
  expect(button("Open Jig").query()).toBeNull();
  await userEvent.click(button("Folder actions for OSH Cut"));
  await userEvent.click(item("Rename folder"));
  await expect.element(page.getByRole("dialog").getByText("OSH Cut")).toBeVisible();
  await userEvent.fill(input, "Aerospace TDPs");
  await userEvent.click(button("Save"));
  await expect.element(button("Aerospace TDPs (1)")).toBeVisible();
  await userEvent.click(button("All (3)"));
  const drag = new DataTransfer();
  const send = (element: Element, type: string) =>
    element.dispatchEvent(
      new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: drag }),
    );
  send(button("Open Jig").element(), "dragstart");
  const target = button("Aerospace TDPs (1)").element();
  send(target, "dragover");
  send(target, "drop");
  await expect.element(button("Aerospace TDPs (2)")).toBeVisible();
  await userEvent.click(button("Aerospace TDPs (2)"));
  expect(cardLabels(screen.container)).toEqual(["Open Robot arm", "Open Jig"]);
  await vi.waitFor(() => expect(snapshot.assignments).toHaveProperty("/jig"));
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  await userEvent.click(button("Folder actions for Aerospace TDPs"));
  await userEvent.click(item("Delete folder"));
  await userEvent.click(button("Delete folder"));
  await expect.element(button("Open Desk organizer")).toBeVisible();
  expect(snapshot).toEqual({ folders: [], assignments: {} });
  expect(cards(screen.container)).toHaveLength(3);
  expect(opener.openProject).not.toHaveBeenCalled();
});

it("offers a retry instead of saying there are no projects when starters fail", async () => {
  setUpHome([]);
  const retry = vi.fn();
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples: null,
    viewerMissing: false,
    failed: true,
    retry,
  });
  await using screen = await render(<InkProjectsHome />);
  expect(screen.getByText("No projects yet").query()).toBeNull();
  await screen.getByRole("button", { name: "Try again" }).click();
  expect(retry).toHaveBeenCalledOnce();
});

it("says where starter projects come from when this computer has no Ink", async () => {
  setUpHome([]);
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples: [],
    viewerMissing: true,
    failed: false,
    retry: vi.fn(),
  });
  await using screen = await render(<InkProjectsHome />);
  await expect.element(screen.getByText("Starter projects need Ink.")).toBeVisible();
  await expect.element(screen.getByText(/Install Ink 0\.3\.2/)).toBeVisible();
  expect(screen.getByText("No projects yet").query()).toBeNull();
  const get = screen.getByRole("link", { name: "Get Ink Build" });
  expect(get.element().getAttribute("href")).toBe("https://inkbuild.com/download");
  expect(get.element().getAttribute("target")).toBe("_blank");
});

it("keeps your projects and still says how to get starters without Ink", async () => {
  setUpHome(["Desk organizer"]);
  vi.mocked(useInkStarterExamples).mockReturnValue({
    examples: [],
    viewerMissing: true,
    failed: false,
    retry: vi.fn(),
  });
  await using screen = await render(<InkProjectsHome />);
  await expect.element(screen.getByRole("link", { name: "Get Ink Build" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open Desk organizer" })).toBeVisible();
});

it("says nothing about Ink once starters arrive, even from an older server", async () => {
  setUpHome([]);
  await using screen = await render(<InkProjectsHome />);
  await expect.element(screen.getByText("No projects yet")).toBeVisible();
  expect(screen.getByRole("button", { name: "New project" }).all()).toHaveLength(1);
  expect(screen.getByRole("link", { name: "Get Ink Build" }).query()).toBeNull();
});

describe("Look around first", () => {
  function Welcome() {
    return (
      <SidebarProvider>
        <InkWelcome busy={false} onSignIn={vi.fn()} onSkip={vi.fn()} />
      </SidebarProvider>
    );
  }

  function setUpStarters(ids: readonly string[]) {
    const home = setUpHome([]);
    vi.mocked(useInkHomeRequestHost).mockReturnValue(LOCAL);
    vi.mocked(completeOnboarding).mockResolvedValue(undefined);
    vi.mocked(useInkStarterExamples).mockReturnValue({
      examples: ids.map((id) => ({
        id,
        name: id,
        description: null,
        dirPath: "/app/resources/ink/catalog/assemblies/" + id,
        modelPath: `/app/resources/ink/catalog/assemblies/${id}/demo.ink`,
      })),
      viewerMissing: false,
      failed: false,
      retry: vi.fn(),
    });
    return home;
  }

  it("skips setup straight into the user's own copy of the moving robot", async () => {
    const { opener } = setUpStarters(["pan-tilt-gimbal", "frc-limestone"]);
    const path = "/home/me/.ink-build/projects/limestone-frc-robot";
    const model = path + "/demo.ink";
    vi.mocked(inkJsonRequest)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: { path, name: "Limestone FRC robot", primaryModelPath: model },
      })
      .mockResolvedValue({ ok: true, status: 200, body: { projects: [] } });
    await using screen = await render(<Welcome />);
    const look = screen.getByRole("button", { name: "Look around first" });
    await expect.element(look).toBeVisible();
    await userEvent.click(look);
    await vi.waitFor(() => expect(completeOnboarding).toHaveBeenCalledOnce());
    expect(opener.openFolder).toHaveBeenCalledExactlyOnceWith({
      path,
      model,
      title: "Limestone FRC robot",
    });
    expect(
      vi
        .mocked(inkJsonRequest)
        .mock.calls.filter(([url]) => url.endsWith("/copy-example"))
        .map(([, body, target]) => [body, target?.environmentId]),
    ).toEqual([[{ exampleId: "frc-limestone", name: "Limestone FRC robot" }, LOCAL]]);
  });

  it("keeps setup on screen, and the copy, when the open fails", async () => {
    const { opener } = setUpStarters(["frc-limestone"]);
    const path = "/home/me/.ink-build/projects/limestone-frc-robot";
    vi.mocked(inkJsonRequest)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: { path, name: "Limestone FRC robot", primaryModelPath: path + "/demo.ink" },
      })
      .mockResolvedValue({ ok: true, status: 200, body: { projects: [] } });
    opener.openFolder.mockRejectedValueOnce(new Error("Disconnected"));
    using addToast = vi.spyOn(toastManager, "add");
    await using screen = await render(<Welcome />);
    await userEvent.click(screen.getByRole("button", { name: "Look around first" }));
    await vi.waitFor(() =>
      expect(addToast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", title: "Couldn’t open the starter" }),
      ),
    );
    expect(completeOnboarding).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Look around first" }));
    await vi.waitFor(() => expect(completeOnboarding).toHaveBeenCalledOnce());
    expect(opener.openFolder).toHaveBeenCalledTimes(2);
    expect(
      vi.mocked(inkJsonRequest).mock.calls.filter(([url]) => url.endsWith("/copy-example")),
    ).toHaveLength(1);
  });

  it("offers nothing to open when this computer has no starter to show", async () => {
    setUpStarters(["oshcut-tray"]);
    await using screen = await render(<Welcome />);
    await expect.element(screen.getByRole("button", { name: "Create account" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Look around first" }).query()).toBeNull();
  });
});
