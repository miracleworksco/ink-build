import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../index.css";

import { availableUpdate, signedInAccount } from "../../test/inkAccount";
import { planAdvanceToNextThread } from "../advanceToNextThread";
import { useInkAccount } from "../cloud/inkAccount";
import { hasInkAccountConfig } from "../cloud/publicConfig";
import { useDesktopUpdateState } from "../state/desktopUpdate";
import { useThreadUndoNotice } from "../hooks/showThreadUndoNotice";
import { act, render } from "../../test/render";
import { DraftId } from "../composerDraftStore";
import { ToastProvider } from "../components/ui/toast";
import { Sidebar, SidebarProvider } from "../components/ui/sidebar";
import {
  useAllEnvironmentShellsBootstrapped,
  useDelegatedUnderParent,
  useVisibleThreadShells,
} from "../state/entities";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { makeThreadFixture } from "../test-fixtures";
import { InkBotSidebar } from "./InkBotSidebar";
import { EMPTY_PROJECT_BOT_ROSTER, useBotRosterStore } from "./botRosterStore";
import { projectKeyOf, useActiveInkProject } from "./useActiveInkProject";
import { useInkViewerStore } from "./viewer/viewerStore";

vi.mock("../state/entities", { spy: true });
vi.mock("./useActiveInkProject", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../cloud/inkAccount", { spy: true });
vi.mock("../cloud/publicConfig", { spy: true });
vi.mock("../state/desktopUpdate", { spy: true });
vi.mock(import("../components/sidebar/SidebarFolderDrop"), () => ({
  SidebarFolderDrop: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const ENVIRONMENT = EnvironmentId.make("local");
const PROJECT: EnvironmentProject = {
  id: ProjectId.make("gimbal"),
  environmentId: ENVIRONMENT,
  title: "Pan-tilt gimbal",
  workspaceRoot: "/p/gimbal",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const namesKey = `ink:bot-names:${projectKeyOf(PROJECT)}`;
const savedNames = () => JSON.parse(localStorage.getItem(namesKey) ?? "{}");

async function rosterViewport(width = 1280, height = 800) {
  const { innerWidth, innerHeight } = window;
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

function setUpRoster(selected?: number) {
  const threads = [0, 1, 2].map((index) =>
    makeThreadFixture({
      environmentId: ENVIRONMENT,
      id: ThreadId.make(`bot-${index}`),
      projectId: PROJECT.id,
      title: `Bot ${index}`,
    }),
  );
  vi.mocked(useVisibleThreadShells).mockReturnValue(threads);
  vi.mocked(useDelegatedUnderParent).mockReturnValue(new Set());
  const active = selected === undefined ? null : threads[selected];
  const handleNewThread = vi.fn();
  vi.mocked(useActiveInkProject).mockReturnValue({
    projects: [PROJECT],
    activeProject: PROJECT,
    activeProjectKey: projectKeyOf(PROJECT),
    routeThreadRef: active ? scopeThreadRef(active.environmentId, active.id) : null,
    routeThread: active ?? null,
    routeDraft: null,
    handleNewThread,
  });
  const projectKey = projectKeyOf(PROJECT);
  useBotRosterStore.setState({
    rosters: {
      [projectKey]: {
        ...EMPTY_PROJECT_BOT_ROSTER,
        primaryThreadId: threads[1]!.id,
      },
    },
  });
  return { threads, projectKey, handleNewThread };
}

it.each([256, 208])("fits the account, undo and update controls at %i px", async (width) => {
  await using _viewport = await rosterViewport();
  setUpRoster();
  vi.mocked(hasInkAccountConfig).mockReturnValue(true);
  vi.mocked(useInkAccount).mockReturnValue(signedInAccount);
  vi.mocked(useDesktopUpdateState).mockReturnValue(availableUpdate);
  useThreadUndoNotice.setState({ notice: { action: "Archived", count: 1, undo: vi.fn() } });
  using _restore = {
    [Symbol.dispose]: () => {
      useBotRosterStore.setState({ rosters: {} });
      useThreadUndoNotice.setState({ notice: null });
      vi.mocked(hasInkAccountConfig).mockReset();
      vi.mocked(useDesktopUpdateState).mockReset();
      vi.mocked(useInkAccount).mockReset();
    },
  };
  await using screen = await render(
    <SidebarProvider className="h-dvh">
      <Sidebar collapsible="none" data-app-sidebar="" style={{ width }}>
        <InkBotSidebar />
      </Sidebar>
    </SidebarProvider>,
  );
  const settings = screen
    .getByRole("button", { name: "Settings" })
    .element()
    .getBoundingClientRect();
  expect(settings.left).toBeLessThan(16);
  expect(settings.bottom).toBeGreaterThan(window.innerHeight - 16);
  let right = settings.right;
  for (const name of ["Usage", "Ink account", /to undo/, "Update 1.2.3 ready to download"]) {
    const bounds = screen.getByRole("button", { name }).element().getBoundingClientRect();
    expect(bounds.left).toBeGreaterThanOrEqual(right);
    expect(bounds.width).toBeGreaterThanOrEqual(16);
    expect(bounds.top + bounds.height / 2).toBeCloseTo(settings.top + settings.height / 2, 0);
    expect(bounds.right).toBeLessThanOrEqual(width);
    right = bounds.right;
  }
  await screen.getByRole("button", { name: "Ink account" }).click();
  await expect.element(page.getByRole("dialog", { name: "Ink account" })).toBeVisible();
});

it("waits for the project list before offering to add the first project", async () => {
  await using _viewport = await rosterViewport();
  vi.mocked(useVisibleThreadShells).mockReturnValue([]);
  vi.mocked(useActiveInkProject).mockReturnValue({
    projects: [],
    activeProject: null,
    activeProjectKey: null,
    routeThreadRef: null,
    routeThread: null,
    routeDraft: null,
    handleNewThread: vi.fn(),
  });
  const ready = vi.mocked(useAllEnvironmentShellsBootstrapped).mockReturnValue(false);
  const sidebar = () => (
    <SidebarProvider>
      <InkBotSidebar />
    </SidebarProvider>
  );
  await using screen = await render(sidebar(), { router: "/?project=gimbal" });
  const add = screen.getByRole("button", { name: "Add project" });
  // Even with no unarchived project, an existing conversation needs a portal target.
  await expect.poll(() => document.querySelector("[data-ink-dock]")).not.toBeNull();
  expect(screen.getByText("No projects yet").query()).toBeNull();
  expect(add.query()).toBeNull();
  ready.mockReturnValue(true);
  await screen.rerender(sidebar());
  await expect.element(add).toBeVisible();
});

it("uses the Ink Build wordmark as the only Home control beside New bot", async () => {
  await using _viewport = await rosterViewport();
  const { handleNewThread } = setUpRoster();
  using _restore = {
    [Symbol.dispose]: () => useBotRosterStore.setState({ rosters: {} }),
  };
  await using screen = await render(
    <SidebarProvider>
      <InkBotSidebar />
    </SidebarProvider>,
    { router: "/?project=gimbal" },
  );
  const home = screen.getByRole("link", { name: "Ink Build home" });
  await expect.element(home).toBeVisible();
  // The lettering and signature stay; the nib character is left to the bots.
  expect(home.element().querySelector("[data-ink-signature]")).not.toBeNull();
  expect(home.element().querySelector("[data-signing-nib]")).toBeNull();
  expect(screen.getByRole("button", { name: "Projects Home" }).query()).toBeNull();
  await screen.getByRole("button", { name: "New bot", exact: true }).click();
  expect(handleNewThread).toHaveBeenCalledOnce();
  expect(screen.router?.state.location.href).toBe("/?project=gimbal");
  await home.click();
  await expect.poll(() => screen.router?.state.location.href).toBe("/");
});

it.each([false, true])(
  "restores a hidden primary unless another was chosen (changed=%s)",
  async (changed) => {
    await using _viewport = await rosterViewport();
    const { projectKey } = setUpRoster();
    using _restore = {
      [Symbol.dispose]: () => useBotRosterStore.setState({ rosters: {} }),
    };
    await using screen = await render(
      <ToastProvider>
        <SidebarProvider>
          <InkBotSidebar />
        </SidebarProvider>
      </ToastProvider>,
    );
    const bots = screen.getByRole("list", { name: "Bots" });
    const primary = bots.getByRole("listitem").first().getByRole("button").first();
    await expect.element(primary).toHaveAccessibleName("Pivot Bot 1");

    await userEvent.click(screen.getByRole("button", { name: "Actions for Pivot" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Hide bot" }));
    await expect.element(page.getByText("Pivot moved to Hidden bots")).toBeVisible();

    await expect.element(primary).toHaveAccessibleName("Nib Bot 0");
    if (changed) {
      await userEvent.click(screen.getByRole("button", { name: "Actions for Pulse" }));
      await userEvent.click(screen.getByRole("menuitem", { name: "Set as primary" }));
      await expect.element(primary).toHaveAccessibleName("Pulse Bot 2");
    }

    const undo = page.getByRole("button", { name: "Undo" });
    await expect.element(undo).toBeVisible();
    undo.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Pivot moved to Hidden bots")).not.toBeInTheDocument();
    await expect.element(primary).toHaveAccessibleName(changed ? "Pulse Bot 2" : "Pivot Bot 1");
    if (changed) {
      await expect.element(bots.getByRole("button", { name: "Pivot Bot 1" })).toBeVisible();
    }
    expect(useBotRosterStore.getState().rosters[projectKey]).toMatchObject({
      primaryThreadId: changed ? "bot-2" : "bot-1",
      hiddenThreadIds: [],
    });
  },
);

it("sends on to the next bot shown, and to a new one after the last", async () => {
  await using _viewport = await rosterViewport();
  const { projectKey } = setUpRoster(1);
  using _restore = {
    [Symbol.dispose]: () => useBotRosterStore.setState({ rosters: {}, activeProjectKey: null }),
  };
  await using screen = await render(
    <SidebarProvider>
      <InkBotSidebar />
    </SidebarProvider>,
    { router: "/local/bot-1" },
  );
  await expect.element(screen.getByRole("button", { name: "Nib Bot 0" })).toBeVisible();
  const after = (id: string) =>
    planAdvanceToNextThread(scopeThreadRef(ENVIRONMENT, ThreadId.make(id)));
  // Shown as the primary bot-1, then bot-0 and bot-2. Null opens a new bot.
  expect(after("bot-2")).toBeNull();
  const advance = after("bot-1");
  // The plan is made before the turn starts; a roster change meanwhile does not redirect it.
  await act(() => {
    useBotRosterStore.getState().hideBot(projectKey, ThreadId.make("bot-2"));
  });
  expect(after("bot-0")).toBeNull();
  expect(after("bot-2")).toBeNull();
  await act(() => advance?.());
  await expect.poll(() => screen.router?.state.location.pathname).toBe("/local/bot-0");
});

it("renames a specialist from its menu, ignoring IME Enter, and hands focus back to its row", async () => {
  await using _viewport = await rosterViewport();
  const { projectKey } = setUpRoster();
  // Upgrades keep names given to drafts before the first message.
  useBotRosterStore.setState({
    rosters: {
      [projectKey]: {
        ...useBotRosterStore.getState().rosters[projectKey]!,
        pendingNameByThreadId: { "bot-0": "Pan motor" },
      },
    },
  });
  const updateMetadata = vi.fn(async () => ({ _tag: "Success" }) as never);
  vi.mocked(useOrchestrationCommand).mockReturnValue(updateMetadata);
  using _restore = {
    [Symbol.dispose]: () => {
      localStorage.removeItem(namesKey);
      vi.mocked(useOrchestrationCommand).mockReset();
      useBotRosterStore.setState({ rosters: {} });
    },
  };
  await using screen = await render(
    <SidebarProvider>
      <InkBotSidebar />
    </SidebarProvider>,
  );
  const row = screen.getByRole("list", { name: "Bots" }).getByRole("button", {
    name: / Bot 2$/,
  });
  const startRename = async (bot: string) => {
    await userEvent.click(screen.getByRole("button", { name: `Actions for ${bot}` }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const field = screen.getByRole("textbox", { name: "Bot name" });
    await expect.element(field).toHaveFocus();
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    // The menu has fully closed and handed focus back; the field still has it.
    expect(document.activeElement).toBe(field.element());
    expect(field.element().closest("button")).toBeNull();
    return field;
  };

  await expect.element(screen.getByRole("button", { name: "Pan motor Bot 0" })).toBeVisible();
  let field = await startRename("Pulse");
  await expect.element(field).toHaveValue("Pulse");
  await userEvent.keyboard("Tilt servo");
  await expect.element(field).toHaveValue("Tilt servo");
  for (const composition of [{ isComposing: true }, { isComposing: false, keyCode: 229 }]) {
    const keydown = new KeyboardEvent("keydown", {
      key: "Enter",
      ...composition,
      bubbles: true,
      cancelable: true,
    });
    await act(() => {
      field.element().dispatchEvent(keydown);
    });
    expect(keydown.defaultPrevented).toBe(false);
  }
  await expect.element(field).toHaveFocus();
  expect(updateMetadata).not.toHaveBeenCalled();

  await userEvent.keyboard("{Enter}");
  await expect.element(field).not.toBeInTheDocument();
  await expect.element(row).toHaveFocus();
  expect(savedNames()).toEqual({ "bot-0": "Pan motor", "bot-2": "Tilt servo" });
  expect(updateMetadata).not.toHaveBeenCalled();

  await expect.element(row).toHaveAccessibleName("Tilt servo Bot 2");
  field = await startRename("Tilt servo");
  await userEvent.keyboard("Discarded");
  await userEvent.keyboard("{Escape}");
  await expect.element(field).not.toBeInTheDocument();
  await expect.element(row).toHaveFocus();
  expect(savedNames()).toEqual({ "bot-0": "Pan motor", "bot-2": "Tilt servo" });
  expect(updateMetadata).not.toHaveBeenCalled();
});

it("defaults to the workshop crew and keeps custom looks, tints and names", async () => {
  await using _viewport = await rosterViewport(320, 568);
  const { projectKey } = setUpRoster();
  const store = useBotRosterStore.getState();
  using _restore = {
    [Symbol.dispose]: () => useBotRosterStore.setState({ rosters: {} }),
  };
  store.setLook(projectKey, ThreadId.make("bot-2"), { shape: 12, color: 7 });
  await using screen = await render(
    <SidebarProvider>
      <InkBotSidebar />
    </SidebarProvider>,
  );
  const primary = screen.getByRole("button", { name: "Customize Pivot" });
  const character = (element: Element) =>
    element.querySelector("svg[data-workshop]")?.getAttribute("data-workshop");
  // Choosing a new primary must not reassign the original bot's face.
  expect(character(primary.element())).toBe("Pivot");
  const original = screen.getByRole("button", { name: "Customize Nib" });
  expect(character(original.element())).toBe("Nib");
  const customized = screen.getByRole("button", { name: "Customize Pulse" }).element();
  expect(character(customized)).toBe("Pulse");
  await userEvent.click(screen.getByRole("button", { name: "Actions for Pulse" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Customize" }));
  const option = (name: string) => page.getByRole("button", { name, exact: true });
  const saved = () => useBotRosterStore.getState().rosters[projectKey]?.lookByThreadId["bot-2"];
  await expect.element(option("Teal")).toHaveAttribute("aria-pressed", "true");
  const shapes = page.getByRole("group", { name: "Shape" }).element();
  expect(shapes.querySelectorAll("button")).toHaveLength(18);
  expect(shapes.querySelectorAll("button svg[data-workshop]")).toHaveLength(18);
  expect(shapes.querySelector("button")?.getAttribute("aria-label")).toBe("Nib");
  expect(shapes.querySelector('button[aria-pressed="true"]')?.getAttribute("aria-label")).toBe(
    character(customized),
  );
  const viewport = option("Gray").element().closest('[data-slot="popover-viewport"]')!;
  await vi.waitFor(() => expect(viewport.scrollHeight).toBeLessThanOrEqual(viewport.clientHeight));
  // Old shape IDs still load the same drawings, even though Nib is first in the picker.
  await userEvent.click(option("Pivot"));
  expect(saved()).toEqual({ shape: 13, color: 7 });
  expect(character(customized)).toBe("Pivot");
  await userEvent.click(option("Nib"));
  expect(saved()).toEqual({ shape: 19, color: 7 });
  expect(character(customized)).toBe("Nib");
  await userEvent.click(option("Tap"));
  expect(saved()).toEqual({ shape: 30, color: 7 });
  expect(character(customized)).toBe("Tap");
  await userEvent.click(option("Scribe"));
  expect(saved()).toEqual({ shape: 18, color: 7 });
  expect(character(customized)).toBe("Scribe");
  await userEvent.click(option("Ink"));
  expect(saved()).toEqual({ shape: 18, color: 0 });
  await userEvent.click(option("Pivot"));
  expect(saved()).toEqual({ shape: 13, color: 0 });
  await expect.element(page.getByText("Pivot in Ink")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("button", { name: "Pivot Bot 2" })).toBeVisible();
});

it("gives the primary bot a larger unbadged face and moves only the active bot with the pointer", async () => {
  await using _viewport = await rosterViewport(390, 844);
  setUpRoster();
  using _restore = {
    [Symbol.dispose]: () => useBotRosterStore.setState({ rosters: {} }),
  };
  await using screen = await render(
    <SidebarProvider>
      <InkBotSidebar />
    </SidebarProvider>,
  );
  const primary = screen.getByRole("button", { name: "Customize Pivot" });
  const specialist = screen.getByRole("button", { name: "Customize Nib" });
  const portrait = primary.element().querySelector("svg[data-workshop]")!;
  expect(portrait.getBoundingClientRect().width).toBeGreaterThan(64);
  // Only the customize hint sits on the portrait; it has no activity or rank badge.
  expect(primary.element().querySelectorAll("svg:not(.lucide)")).toHaveLength(1);
  const pose = (root: Element, selector: string) =>
    getComputedStyle(root.querySelector(selector)!).transform;
  const watch = async (actor: Element, other: Element) => {
    const eyes = pose(actor, "[data-gaze]");
    const arm = pose(actor, "[data-joint]");
    await vi.waitFor(() =>
      expect(
        actor
          .querySelector<SVGSVGElement>("[data-workshop]")!
          .style.getPropertyValue("--visible-animation-state"),
      ).toBe("running"),
    );
    await userEvent.hover(other);
    await vi.waitFor(() => {
      expect(pose(actor, "[data-gaze]")).not.toBe(eyes);
      expect(pose(actor, "[data-joint]")).not.toBe(arm);
    });
    expect(pose(other, "[data-gaze]")).toBe("none");
  };
  await watch(primary.element(), specialist.element());
  await act(() => {
    setUpRoster(0);
  });
  await screen.rerender(
    <SidebarProvider>
      <InkBotSidebar />
    </SidebarProvider>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Nib Bot 0" }))
    .toHaveAttribute("aria-current", "page");
  await watch(specialist.element(), primary.element());
});

it("opens the customizer from a bot's portrait and saves its name there", async () => {
  await using _viewport = await rosterViewport();
  const { projectKey } = setUpRoster();
  const updateMetadata = vi.fn(async () => ({ _tag: "Success" }) as never);
  vi.mocked(useOrchestrationCommand).mockReturnValue(updateMetadata);
  using _restore = {
    [Symbol.dispose]: () => {
      localStorage.removeItem(namesKey);
      vi.mocked(useOrchestrationCommand).mockReset();
      useBotRosterStore.setState({ rosters: {} });
    },
  };
  await using screen = await render(
    <SidebarProvider>
      <InkBotSidebar />
    </SidebarProvider>,
  );
  const portrait = screen.getByRole("button", { name: "Customize Pulse" }).element();
  await userEvent.click(portrait);
  const customizer = page.getByRole("dialog", { name: /^Customize / });
  await expect.element(customizer).toHaveAccessibleName("Customize Pulse");
  await expect.element(customizer).toBeVisible();
  // Clicking the portrait customizes; it does not also open the bot.
  expect(screen.router?.state.location.pathname).toBe("/");
  const field = customizer.getByRole("textbox", { name: "Bot name" });
  await expect.element(field).toHaveValue("");
  await expect.element(field).toHaveAttribute("placeholder", "Pulse");
  await userEvent.click(customizer.getByRole("button", { name: "Tap", exact: true }));
  await expect
    .poll(() => useBotRosterStore.getState().rosters[projectKey]?.lookByThreadId["bot-2"]?.shape)
    .toBe(30);
  await expect.element(customizer.getByText(/^Tap in /)).toBeVisible();
  expect(portrait.querySelector("svg[data-workshop]")?.getAttribute("data-workshop")).toBe("Tap");

  await userEvent.clear(field);
  await userEvent.type(field, "Tilt servo{Enter}");
  await expect.element(customizer).not.toBeInTheDocument();
  expect(savedNames()).toEqual({ "bot-2": "Tilt servo" });
  expect(updateMetadata).not.toHaveBeenCalled();

  // Escape closes without saving the edit.
  await userEvent.click(screen.getByRole("button", { name: "Customize Tilt servo" }));
  await expect.element(field).toHaveValue("Tilt servo");
  await userEvent.clear(field);
  await userEvent.type(page.getByRole("textbox", { name: "Bot name" }), "Discarded");
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(savedNames()).toEqual({ "bot-2": "Tilt servo" });
  expect(updateMetadata).not.toHaveBeenCalled();
});

it("offers a look and a name for a new bot without taking the composer's focus", async () => {
  await using _viewport = await rosterViewport();
  const { threads, projectKey, handleNewThread } = setUpRoster();
  const updateMetadata = vi.fn(async () => ({ _tag: "Success" }) as never);
  vi.mocked(useOrchestrationCommand).mockReturnValue(updateMetadata);
  using _restore = {
    [Symbol.dispose]: () => {
      localStorage.removeItem(namesKey);
      vi.mocked(useOrchestrationCommand).mockReset();
      useBotRosterStore.setState({ rosters: {} });
      useInkViewerStore.setState({ pendingBotFocus: null });
    },
  };
  const newBotId = ThreadId.make("new-bot");
  const draftId = DraftId.make("draft-new-bot");
  let active = vi.mocked(useActiveInkProject)();
  vi.mocked(useActiveInkProject).mockImplementation(() => active);
  const routeTo = (routeDraft: ReturnType<typeof useActiveInkProject>["routeDraft"]) => {
    active = { ...active, routeDraft };
  };
  handleNewThread.mockImplementation(async () => {
    routeTo({
      threadId: newBotId,
      environmentId: ENVIRONMENT,
      projectId: PROJECT.id,
      logicalProjectKey: projectKey,
      createdAt: "2026-03-01T00:00:00.000Z",
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      envMode: "local",
      startFromOrigin: false,
    });
    return { draftId, threadId: newBotId };
  });
  await using screen = await render(
    <SidebarProvider>
      <InkBotSidebar />
    </SidebarProvider>,
  );
  const newBot = screen.getByRole("button", { name: "New bot", exact: true });
  await userEvent.click(newBot);
  expect(useInkViewerStore.getState().pendingBotFocus).toBe(draftId);

  const row = screen
    .getByRole("list", { name: "Bots" })
    .getByRole("button", { name: /^New bot Pick a look/ });
  await expect.element(row).toHaveAttribute("aria-current", "page");
  const customizer = page.getByRole("dialog", { name: "Customize New bot" });
  await expect.element(customizer).toBeVisible();
  // The customizer floats beside the composer; focus stays where the user types.
  expect(customizer.element().contains(document.activeElement)).toBe(false);
  // Typing elsewhere, as in the composer, puts the customizer away; the bot's portrait reopens it.
  await userEvent.keyboard("P");
  await expect.element(customizer).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Customize New bot" }));
  await expect.element(customizer).toBeVisible();

  await userEvent.click(customizer.getByRole("button", { name: "Pivot", exact: true }));
  await userEvent.click(customizer.getByRole("button", { name: "Blue", exact: true }));
  const roster = () => useBotRosterStore.getState().rosters[projectKey]!;
  expect(roster().lookByThreadId[newBotId]).toEqual({ shape: 13, color: 8 });
  await userEvent.type(customizer.getByRole("textbox", { name: "Bot name" }), "Pan motor");
  // A draft saves as the user types, before its thread exists.
  expect(savedNames()).toEqual({ [newBotId]: "Pan motor" });
  await expect.element(screen.getByRole("button", { name: "Customize Pan motor" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(customizer).not.toBeInTheDocument();

  // The local name survives the first message and subsequent title generation.
  const started = makeThreadFixture({
    environmentId: ENVIRONMENT,
    id: newBotId,
    projectId: PROJECT.id,
    title: "Make the pan axis",
  });
  const show = async (thread: typeof started) => {
    await act(() => {
      vi.mocked(useVisibleThreadShells).mockReturnValue([...threads, thread]);
      routeTo(null);
    });
    await screen.rerender(
      <SidebarProvider>
        <InkBotSidebar />
      </SidebarProvider>,
    );
  };
  await show({
    ...started,
    titleRegeneration: { requestId: "r1", startedAt: "2026-03-01T00:00:01.000Z" },
  });
  const startedRow = screen
    .getByRole("list", { name: "Bots" })
    .getByRole("button", { name: /^Pan motor/ });
  await expect.element(startedRow).toBeVisible();
  await expect.element(startedRow).toHaveAccessibleName("Pan motor Make the pan axis");
  expect(
    screen
      .getByRole("button", { name: "Customize Pan motor" })
      .element()
      .querySelector("svg[data-workshop]")
      ?.getAttribute("data-workshop"),
  ).toBe("Pivot");
  expect(updateMetadata).not.toHaveBeenCalled();

  await show({ ...started, title: "Pan axis plan", titleRegeneration: null });
  await expect.element(startedRow).toHaveAccessibleName("Pan motor Pan axis plan");
  expect(updateMetadata).not.toHaveBeenCalled();
  await show({ ...started, title: "Pan motor", titleRegeneration: null });
  await expect.element(startedRow).toHaveAccessibleName("Pan motor");
  expect(savedNames()).toEqual({ [newBotId]: "Pan motor" });
  expect(updateMetadata).not.toHaveBeenCalled();
});

it("keeps names and approval requests readable beside the menu at 208 px", async () => {
  await using _viewport = await rosterViewport();
  const { threads } = setUpRoster(0);
  using _restore = {
    [Symbol.dispose]: () => {
      localStorage.removeItem(namesKey);
      useBotRosterStore.setState({ rosters: {} });
    },
  };
  const name = "Servo alignment";
  localStorage.setItem(namesKey, JSON.stringify({ "bot-0": name }));
  vi.mocked(useVisibleThreadShells).mockReturnValue([
    { ...threads[0]!, hasPendingApprovals: true },
    { ...threads[1]!, title: "Gimbal assembly lead" },
  ]);
  await using screen = await render(
    <SidebarProvider>
      <Sidebar collapsible="none" data-app-sidebar="" style={{ width: 208 }}>
        <InkBotSidebar />
      </Sidebar>
    </SidebarProvider>,
  );
  const menu = screen.getByRole("button", { name: "Actions for Servo alignment" });
  menu.element().focus();
  await expect.element(menu).toHaveFocus();
  for (const label of [name, "Needs your approval", "Gimbal assembly lead"]) {
    const text = screen.getByText(label).element();
    expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth);
    expect(text.scrollHeight).toBeLessThanOrEqual(text.clientHeight);
    if (label !== "Gimbal assembly lead") {
      expect(text.getBoundingClientRect().right).toBeLessThanOrEqual(
        menu.element().getBoundingClientRect().left,
      );
    }
  }
});
