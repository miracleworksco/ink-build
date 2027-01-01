import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { deriveTimelineWorking } from "~/components/ChatView.logic";
import { environmentCatalog } from "~/connection/catalog";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import {
  type ComposerThreadTarget,
  composerFileNeedsReattach,
  hydrateImagesFromPersisted,
  DraftId,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { buildMessageContext } from "~/lib/composerContextRecords";
import {
  forgetVoiceRecording,
  readVoiceRecording,
  saveVoiceRecording,
} from "~/lib/voiceRecordingStore";
import { attachInkMarkup } from "~/ink/inkMarkupCapture";
import { useInkMarkupStore } from "~/ink/inkMarkupStore";
import { useInkViewerStore } from "~/ink/InkViewerOverlay";
import { InkStageRecoveryBanner } from "~/ink/viewer/InkStageRecoveryBanner";
import type { StageError } from "~/ink/viewer/types";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  addPreparingComposerImages,
  removePreparingComposerImages,
} from "~/components/chat/preparingComposerImages";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { closeThreadPopout, openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  publishThread,
  pushThreadEvent,
  rejectPendingCommand,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { trackPendingWorkspaceDefault } from "~/lib/draftWorkspaceDefaults";
import { act, render, stubGlobal } from "../../test/render";

async function chatViewport(width = 1400, height = 900) {
  const { innerWidth, innerHeight } = window;
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

// Start the composer fixtures with the conversation centered and the bot roster visible.
function installCenteredChat(...args: Parameters<typeof installFakeEnvironment>): Disposable {
  const env = installFakeEnvironment(...args);
  const viewer = restoreViewer();
  useInkViewerStore.getState().setOpen(false);
  return {
    [Symbol.dispose]() {
      viewer[Symbol.dispose]();
      env[Symbol.dispose]();
    },
  };
}

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  const held = Promise.withResolvers<void>();
  const calls: Input[] = [];
  const received = Promise.withResolvers<void>();
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    received.resolve();
    return Effect.promise(() => held.promise).pipe(Effect.andThen(end));
  });
  return {
    calls,
    received: received.promise,
    release: held.resolve,
    [Symbol.dispose]: () => answer[Symbol.dispose](),
  };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

// Open and close the extra windows before the tests that change the viewport and pointer state.
it("/side in a thread pop-out starts nothing and keeps the draft", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installCenteredChat([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  using _popout = { [Symbol.dispose]: () => closeThreadPopout(threadRef) };
  const popout = threadPopoutWindow(threadRef)!.document;
  const send = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  // A pop-out has no 3D viewer. Only the main window can hide its chat or take a part mention.
  const viewer = useInkViewerStore.getState();
  try {
    await act(() => {
      viewer.setOpen(true);
      viewer.askAboutPart("main-window-part");
    });
    expect(popout.querySelector("[data-ink-chat-shade]")?.getAttribute("data-ink-chat-shade")).toBe(
      "open",
    );
    expect(popout.querySelector("[data-ink-chat-toggle]")).toBeNull();
    expect(readComposerDraftPrompt(threadRef)).toBe(prompt);
  } finally {
    useInkViewerStore.setState({ open: viewer.open, pendingPartPrompt: viewer.pendingPartPrompt });
  }
  send.click();

  // The text once went to the thread as an ordinary message.
  await vi.waitFor(() =>
    expect(`${document.body.textContent}${popout.body.textContent}`).toContain(
      "Side chat not started",
    ),
  );
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  expect(readComposerDraftPrompt(threadRef)).toBe(prompt);
});

it("returns focus to the pop-out composer when one of its menus closes", async () => {
  const thread = threadWithHistory("menu-focus-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installCenteredChat([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  using _popout = { [Symbol.dispose]: () => closeThreadPopout(threadRef) };
  const popoutWindow = threadPopoutWindow(threadRef)!;
  const popout = popoutWindow.document;
  const trigger = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[aria-label="GPT-5.4"]');
    expect(button).not.toBeNull();
    return button!;
  });
  // The main window keeps focus on its own field while the user works in the pop-out.
  const mainInput = document.body.appendChild(document.createElement("input"));
  using _mainInput = { [Symbol.dispose]: () => mainInput.remove() };
  mainInput.focus();

  await act(async () => {
    trigger.focus();
    trigger.click();
  });
  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
  const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
  await act(async () => {
    popout.activeElement?.dispatchEvent(
      new PopoutKeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  await vi.waitFor(() =>
    expect(popout.activeElement?.getAttribute("contenteditable")).toBe("true"),
  );
});

it("copies selected Markdown and user context chips in a thread pop-out", async () => {
  const baseThread = threadWithHistory("copy-popout", 1);
  const messageContext = buildMessageContext({
    terminalContexts: [
      {
        id: "term-popout-1",
        threadId: baseThread.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        terminalId: "default",
        terminalLabel: "Terminal 1",
        lineStart: 1,
        lineEnd: 2,
        text: "echo popout-context-ok",
      },
    ],
    reviewComments: [],
    previewAnnotations: [],
  })!;
  const terminalRecord = messageContext.records[0]!;
  const userMessageText = `Check ${formatComposerContextReference(terminalRecord)} please`;
  const firstUserItem = baseThread.items[0]!;
  const thread = {
    ...baseThread,
    items: [
      firstUserItem.type === "user_message"
        ? { ...firstUserItem, text: userMessageText, context: messageContext }
        : firstUserItem,
      ...baseThread.items.slice(1),
    ],
  };
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installCenteredChat([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const answer = `Answer 0 for ${thread.id}.`;
  await expect.element(page.getByText(answer)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  using _popout = { [Symbol.dispose]: () => closeThreadPopout(threadRef) };
  const popout = threadPopoutWindow(threadRef)!.document;
  const paragraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find((p) => p.textContent === answer);
    expect(match).toBeDefined();
    return match!;
  });
  const range = popout.createRange();
  range.selectNodeContents(paragraph);
  const selection = popout.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));

  // The handler once read the main window's selection and left the copy to the browser.
  expect(clipboardData.getData("text/plain")).toBe(answer);

  // Context chips were dropped because the handler read the main window's empty selection.
  window.getSelection()?.removeAllRanges();
  const userParagraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find(
      (p) => p.textContent?.includes("Check") && p.textContent?.includes("please"),
    );
    expect(match).toBeDefined();
    return match!;
  });
  const userRange = popout.createRange();
  userRange.selectNodeContents(userParagraph);
  selection.removeAllRanges();
  selection.addRange(userRange);
  const userClipboardData = new DataTransfer();
  userParagraph.dispatchEvent(
    new ClipboardEvent("copy", {
      bubbles: true,
      cancelable: true,
      clipboardData: userClipboardData,
    }),
  );

  expect(userClipboardData.getData("text/plain")).toBe(userMessageText);
  // Chips are buttons, which the rich text copy drops as controls.
  const pasted = new DOMParser().parseFromString(
    userClipboardData.getData("text/html"),
    "text/html",
  );
  expect(pasted.body.textContent).toBe(`Check ${terminalRecord.label} please`);
  expect(pasted.querySelector("button, svg")).toBeNull();
  expect(
    decodeComposerContextFragment(userClipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME))
      ?.records,
  ).toEqual([terminalRecord]);
});

it.each(["approval", "question"] as const)(
  "keeps the design open while answering a pending %s",
  async (kind) => {
    await using _viewport = await chatViewport();
    const { thread, requestId } = threadAwaiting(kind, `pending-${kind}-over-design`);
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    const viewer = useInkViewerStore.getState();
    viewer.setOpen(true);
    try {
      await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
      const control =
        kind === "approval"
          ? page.getByRole("button", { name: "Approve", exact: true })
          : page.getByTestId("composer-editor");
      await expect.element(control).toBeVisible();
      expect(control.element().closest("[inert]")).toBeNull();
      expect(control.element().closest("[data-ink-dock]")).not.toBeNull();
      expect(useInkViewerStore.getState().open).toBe(true);
      await userEvent.click(control);
      if (kind === "question") {
        await expect.element(page.getByText("Which lid should tidy have?")).toBeVisible();
        await insertText("Sliding");
        await userEvent.keyboard("{Enter}");
      }
      await vi.waitFor(() =>
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({ type: "runtime-request.respond", requestId }),
        ),
      );
      expect(useInkViewerStore.getState().open).toBe(true);
    } finally {
      viewer.setOpen(viewer.open);
    }
  },
);

it("keeps typing out of hidden chat and reveals a new approval without leaving the viewer", async () => {
  await using _viewport = await chatViewport();
  const { thread, requestId } = threadAwaiting("approval", "collapsed-chat");
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([threadWithHistory(thread.id, 1)], {
    acceptCommands: true,
  });
  using _viewer = restoreViewer();
  useInkViewerStore.getState().setOpen(true);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await page.getByRole("button", { name: "Toggle main sidebar" }).click();
  await expect.poll(() => editor.element().closest("[inert]")).not.toBeNull();
  (document.activeElement as HTMLElement)?.blur();
  await userEvent.keyboard("x");
  expect(readComposerDraftPrompt(threadRef)).toBe("");
  await expect.element(editor).not.toHaveFocus();

  await act(() => publishThread(thread));
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect.element(approve).toBeVisible();
  expect(approve.element().closest("[inert]")).toBeNull();
  expect(useInkViewerStore.getState().open).toBe(true);
  await approve.click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "runtime-request.respond", requestId }),
    ),
  );
});

it("opens the first model even after the user clicked, scrolled and typed in chat", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("first-model", 1);
  using _environment = installCenteredChat([thread]);
  using _viewer = restoreViewer();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const threadKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  useInkViewerStore.setState({ open: false, sceneVisible: false, waitingForDesign: threadKey });

  const answer = page.getByText(`Answer 0 for ${thread.id}.`);
  await answer.click();
  answer.element().dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -120 }));
  const editor = page.getByTestId("composer-editor");
  await editor.click();
  await userEvent.keyboard("about an inch long");
  expect(useInkViewerStore.getState().waitingForDesign).toBe(threadKey);

  await act(() => useInkViewerStore.getState().setSceneVisible(true));
  expect(useInkViewerStore.getState().open).toBe(true);
  expect(editor.element().closest('[data-ink-dock-conversation="side"]')).not.toBeNull();
  await expect.element(editor).toBeVisible();
  await expect.element(editor).toHaveTextContent("about an inch long");
});

it("lets typing after a click on a docked message start a reply", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("docked-reply", 1);
  using _environment = installCenteredChat([thread]);
  useInkViewerStore.getState().setOpen(true);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const answer = page.getByText(`Answer 0 for ${thread.id}.`);
  await answer.click();
  expect(document.activeElement?.closest("[data-ink-dock]")).not.toBeNull();
  await userEvent.keyboard("see if it fits");
  await expect.element(page.getByTestId("composer-editor")).toHaveTextContent("see if it fits");
});

it("New bot opens chat and focuses both a fresh draft and the same empty draft", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("primary-bot", 1);
  using _environment = installCenteredChat([thread]);
  using _viewer = restoreViewer();
  useInkViewerStore.getState().setOpen(true);
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const { router } = app;
  const newBot = page.getByRole("button", { name: "New bot", exact: true });
  const editor = page.getByTestId("composer-editor");
  const placement = () =>
    editor
      .element()
      .closest("[data-ink-dock-conversation]")
      ?.getAttribute("data-ink-dock-conversation");
  await expect.poll(placement).toBe("side");
  await newBot.click();
  await expect.poll(() => router.state.location.pathname).toMatch(/^\/draft\//);
  const draftPath = router.state.location.pathname;
  await expect.poll(placement).toBe("center");
  await expect.element(editor).toHaveFocus();

  await page.getByRole("button", { name: "Show 3D viewer", exact: true }).click();
  await expect.poll(placement).toBe("side");
  await newBot.click();
  await expect.poll(placement).toBe("center");
  await expect.element(editor).toHaveFocus();
  await newBot.click();
  await expect.element(editor).toHaveFocus();

  // The mobile sheet must finish returning focus before the draft claims it.
  await page.viewport(390, 844);
  await page.getByRole("button", { name: "Toggle main sidebar" }).click();
  await newBot.click();
  await expect.element(editor).toHaveFocus();
  expect(router.state.location.pathname).toBe(draftPath);
  await insertText("Design a hinge");
  await expect.element(editor).toHaveTextContent("Design a hinge");
});

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _environment = installCenteredChat([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

function attachMarkup(contextLine: string) {
  const markup = useInkMarkupStore.getState();
  markup.attachToComposer?.({
    file: new File([PNG], "shot.png", { type: "image/png" }),
    contextLine,
  });
}

it("a first New worktree send reaches launch while Git status is pending", async () => {
  using _environment = installCenteredChat([]);
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  await using _app = await openApp(`/draft/${draftId}`);
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("Start without waiting for status");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  const projectCheck = page.getByText("Check project and base branch", { exact: true }).first();
  await expect.element(projectCheck).toBeVisible();
  const setup = page.getByRole("region", { name: "Worktree setup" });
  await expect.element(setup.getByText("Check out files")).toBeVisible();
  await expect.element(setup.getByText("Start agent")).toBeVisible();
  await userEvent.click(setup.getByRole("button", { name: "Details" }));
  await expect.element(setup.getByText("Project", { exact: true })).toBeVisible();
  launch.release();
  await expect.element(projectCheck).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Start without waiting for status");
});

it("reports a first send that stopped because the user left, and keeps the draft", async () => {
  using _environment = installCenteredChat([]);
  const workspace = Promise.withResolvers<{
    envMode: "local" | "worktree";
    startFromOrigin: boolean;
  }>();
  // A worktree launch waits for the project's layout commands.
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  const draftId = DraftId.make("draft-leave-after-send");
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const other = threadWithHistory("leave-after-send-other", 1);
  useComposerDraftStore.getState().setProjectDraftThreadId(projectRef, draftId, {
    threadId: ThreadId.make("thread-leave-after-send"),
    envMode: "local",
  });
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  const launch = vi.fn(() => Effect.never);
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
  await using app = await openApp(`/draft/${draftId}`);
  trackPendingWorkspaceDefault(
    draftId,
    projectRef,
    { envMode: "local", startFromOrigin: false },
    workspace.promise,
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("send after leaving");
  await userEvent.keyboard("{Enter}");
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${other.id}`),
  );
  workspace.resolve({ envMode: "worktree", startFromOrigin: false });
  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Open draft", exact: true }));
  await expect.element(editor).toHaveTextContent("send after leaving");
  expect(launch).not.toHaveBeenCalled();

  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();
});

it("a waiting send follows Auto balance to another machine, but not a project switch", async () => {
  const other = EnvironmentId.make("environment-render-other");
  using _environment = installCenteredChat([], {
    extraProjects: [{ id: ProjectId.make("project-docs"), title: "docs" }],
    repositoryIdentity: {
      canonicalKey: "github.com/render/render",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/render/render",
      },
    },
  });
  let busy = other;
  let reading: Promise<unknown> = Promise.resolve();
  using _resources = answerRpc(WS_METHODS.serverGetHostResources, (_input, environmentId) =>
    Effect.promise(() => reading).pipe(
      Effect.as({
        sampledAt: 0,
        cpuUtilization: environmentId === busy ? 0.9 : 0.1,
        cpuCount: 8,
        availableMemoryBytes: 8_000,
        totalMemoryBytes: 16_000,
      }),
    ),
  );
  const launchedOn: EnvironmentId[] = [];
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (_input, environmentId) => {
    launchedOn.push(environmentId);
    return Effect.never;
  });
  const draftId = DraftId.make("draft-auto-moves");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-auto-moves"),
      envMode: "local",
      workspaceExplicit: true,
    });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    await runAtomCommand(appAtomRegistry, environmentCatalog.remove, other);
  });
  await using app = await openApp(`/draft/${draftId}`);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    loadBalancingEnabled: true,
  });
  const connectionId = "bearer:other";
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId: other, label: "Other", connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId: other,
        label: "Other",
        httpBaseUrl: "http://other.test",
        wsBaseUrl: "ws://other.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  const draft = () => useComposerDraftStore.getState().getDraftSession(draftId);
  await vi.waitFor(() => expect(draft()?.loadBalancedEnvironmentId).toBe(ENVIRONMENT_ID));
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("run where there is room");
  busy = ENVIRONMENT_ID;
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launchedOn).toEqual([other]));
  expect(page.getByText("Message not sent").query()).toBeNull();

  using _files = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({
      relativePath: "t3.json",
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
    }),
  );
  const projectRef = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const store = useComposerDraftStore.getState();
  const changedNotice = page.getByText(/^Draft changed while preparing this message/);
  for (const wait of ["pick", "base"] as const) {
    const switched = DraftId.make(`draft-project-switch-${wait}`);
    const loaded = Promise.withResolvers<void>();
    store.setProjectDraftThreadId(projectRef, switched, {
      threadId: ThreadId.make(`thread-project-switch-${wait}`),
      envMode: "worktree",
      workspaceExplicit: true,
      environmentSelection: "auto",
      loadBalancedEnvironmentId: ENVIRONMENT_ID,
    });
    // A model picked by hand moves along, so the switch itself is no edit.
    store.setModelSelection(
      switched,
      { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
      { explicit: true },
    );
    const listRefs = vi.fn((_input: never, _environmentId: EnvironmentId) =>
      Effect.promise(() => loaded.promise).pipe(Effect.as({ refs: [] })),
    );
    using _refs = answerRpc(WS_METHODS.vcsListRefs, listRefs);
    if (wait === "pick") reading = loaded.promise;
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId: switched } });
    await expect.element(editor).toHaveTextContent("");
    await userEvent.click(editor);
    await insertText("start in the right place");
    await userEvent.keyboard("{Enter}");
    if (wait === "base")
      await vi.waitFor(() => expect(listRefs).toHaveBeenCalledWith(expect.anything(), other));
    await userEvent.click(page.getByRole("combobox", { name: "render" }));
    await userEvent.click(page.getByRole("option", { name: /docs\s*On / }));
    await vi.waitFor(() => expect(store.getDraftSession(switched)?.environmentId).toBe(other));
    loaded.resolve();
    // The message was meant for the first project, so nothing may start in the picked one.
    await expect.element(changedNotice).toBeVisible();
    expect(launchedOn).toEqual([other]);
  }
});

it.each(["image only", "text with an image", "markup only"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installCenteredChat([]);
    const slug = kind.replaceAll(" ", "-");
    const draftId = DraftId.make(`draft-${slug}-refused`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-${slug}-refused`),
      });
    // A refusal fails at once; an interrupted launch would wait for a reconnect and be resent.
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    );
    await using _app = await openApp(`/draft/${draftId}`);
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    // The send needs the project, which arrives with the shell snapshot.
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    // Each case starts blank, so the pasted image sits beside the text rather than inline.
    expect(editor.element().textContent).toBe("");
    await userEvent.click(editor);
    const message =
      kind === "markup only" ? '[3D Markup attached: 1 arrow over "root/lid"]' : "Describe this";
    if (kind === "markup only") attachMarkup(message);
    else pasteScreenshot(editor.element());
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    await userEvent.click(editor);
    if (kind === "text with an image") await insertText(message);
    await userEvent.keyboard("{Enter}");
    await launch.received;
    expect(launch.calls).toHaveLength(1);
    if (kind === "text with an image") await expect.element(editor).not.toHaveTextContent(message);
    await userEvent.keyboard("next draft");
    await expect.element(editor).toHaveTextContent("next draft");
    launch.release();

    await expect.element(page.getByText("Message not sent")).toBeVisible();
    await expect.element(editor).toHaveTextContent("next draft");
    if (kind === "image only") {
      // With no text there is nothing to copy.
      expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
      return;
    }

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("image/")) copied.items.add(new File([blob], "shot.png", { type }));
          else copied.setData(type, await blob.text());
        }
      }
    });
    await page.getByRole("button", { name: "Copy message", exact: true }).click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain(message));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );
    expect(editor.element().textContent).toContain(message);
    await vi.waitFor(() =>
      expect(page.getByRole("img", { name: "shot.png" }).elements()).toHaveLength(1),
    );
  },
);

it.each(["new", "existing"] as const)(
  "Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread",
  async (kind) => {
    await using _viewport = await chatViewport();
    const thread = threadWithHistory(`upload-wait-${kind}`, 1);
    const other = threadWithHistory(`upload-wait-other-${kind}`, 1);
    const sent = Promise.withResolvers<void>();
    using _environment = installCenteredChat(kind === "existing" ? [thread, other] : [other], {
      acceptCommands: true,
      holdCommand: (command) => {
        if (command.type === "message.dispatch") sent.resolve();
        return false;
      },
    });
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    await using app = await openApp(
      kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`,
    );
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    // Enter arms the send and shows the banner plus a disabled spinner button.
    await userEvent.keyboard("check image{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    const waitingButton = page.getByRole("button", { name: "Sending when ready", exact: true });
    await expect.element(waitingButton).toBeDisabled();
    await expect.element(waitingButton).toHaveAttribute("aria-busy", "true");

    // Typing disarms the queued send and keeps the edit.
    await userEvent.keyboard(" now");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");

    // Enter arms again; Esc cancels cleanly.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();

    // Enter arms again; leaving the thread still sends once the image is ready.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText(`Answer 0 for upload-wait-other-${kind}.`)).toBeVisible();

    compressed.resolve();
    await (kind === "new" ? launch.received : sent.promise);
    if (kind === "new") {
      expect(launch.calls).toHaveLength(1);
    } else {
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({
          type: "message.dispatch",
          threadId: thread.id,
          attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
        }),
      );
    }
    launch.release();
  },
);

it("a file picked after the phone composer collapses still attaches", async () => {
  const thread = threadWithHistory("thread-40993", 1);
  using _environment = installCenteredChat([thread]);
  await using _viewport = await chatViewport(390, 844);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await page.getByRole("button", { name: "Expand composer" }).click();
  await expect.element(editor).toHaveFocus();
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  expect(input).not.toBeNull();

  // Opening the native picker blurs the editor, which collapses the phone composer.
  (editor.element() as HTMLElement).blur();
  await expect.element(page.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  const files = new DataTransfer();
  files.items.add(new File([PNG], "picked.png", { type: "image/png" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));

  await expect.element(page.getByRole("button", { name: "Preview picked.png" })).toBeVisible();
  await page.getByRole("button", { name: "Expand composer" }).click();
  await expect.element(page.getByRole("img", { name: "picked.png" })).toBeVisible();
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _environment = installCenteredChat([]);
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  await using _app = await openApp(`/draft/${draftId}`);
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installCenteredChat([]);
  await using app = await openApp("/");
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await app.router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await insertText("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("rejected-send", 1);
  using _environment = installCenteredChat([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
});

it("a send leaves a queued message alone that was opened for an edit before it ended", async () => {
  await using _viewport = await chatViewport();
  const history = threadWithHistory("rejected-send-edit", 1);
  const queuedRun = {
    ...history.runs[0]!,
    id: RunId.make("queued-run"),
    ordinal: 2,
    userMessageId: MessageId.make("queued-user"),
    status: "queued" as const,
    startedAt: null,
    completedAt: null,
  };
  const thread = { ...history, runs: [...history.runs, queuedRun] };
  using _environment = installCenteredChat([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt");
  // The send waits for this image, so it clears its draft after the edit opened.
  const image = { id: "image", name: "shot.png", file: new File([PNG], "shot.png"), hidden: false };
  const draftKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  addPreparingComposerImages(draftKey, [image]);
  await userEvent.keyboard("{Enter}");
  await userEvent.click(page.getByLabelText("Edit queued message"));
  // The placeholder of a queued run whose message is not loaded.
  await expect.element(editor).toHaveTextContent("Queued message");
  removePreparingComposerImages(draftKey, new Set([image.id]));
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );

  await rejectPendingCommand("The message was refused.");
  await expect.element(page.getByText("The message was refused.")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "queued-run.edit", text: "Queued message" }),
    ),
  );
});

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  await using _viewport = await chatViewport();
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installCenteredChat([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("Escape in the empty composer shows Stop as Stopping, like a click", async () => {
  await using _viewport = await chatViewport();
  const history = threadWithHistory("stopping", 1);
  const runningRun = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [runningRun] };
  using _environment = installCenteredChat([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Escape}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: expect.stringMatching(/^(thread\.stop|run\.interrupt)$/) }),
    ),
  );
  // The accepted interrupt's events never arrive, so the run stays active, as it does while
  // the provider is still stopping.
  await expect
    .element(page.getByRole("button", { name: "Stopping" }), { timeout: 2_000 })
    .toBeDisabled();
});

it("/side names the part selected in the viewer once, after stripping the command", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("side-selection", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  const viewer = useInkViewerStore.getState();
  using _restore = { [Symbol.dispose]: () => useInkViewerStore.setState(viewer) };
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await act(() => {
    viewer.setOpen(true);
    viewer.setSelectedPart({ part: "root/gimbal/pedestal" });
  });

  await userEvent.click(page.getByTestId("composer-editor"));
  await insertText("/side make this thicker");
  await userEvent.keyboard("{Enter}");
  const sideChat = page.getByRole("button", { name: "Side chat", exact: true });
  await expect.element(sideChat).toHaveLength(1);
  const messages = dispatchedCommands().filter((c) => c.type === "message.dispatch");
  expect(messages.map((c) => c.text)).toEqual([
    '[Selected in 3D: part "root/gimbal/pedestal"]\nmake this thicker',
  ]);
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installCenteredChat([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  const image = page.getByRole("img", { name: "shot.png" });
  const sendImageToSideChat = async () => {
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(image).toBeVisible();
    await insertText("/side what is this?");
    await userEvent.keyboard("{Enter}");
    await expect.element(image).not.toBeInTheDocument();
  };
  // The tab opens once the start finished; until then `/side` refuses another side chat.
  const sideChatTabs = page.getByRole("button", { name: "Side chat", exact: true });
  const sentMessage = async (fields: Record<string, unknown>, openTabs: number) => {
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", ...fields }),
      ),
    );
    await expect.element(sideChatTabs).toHaveLength(openTabs);
  };

  await sendImageToSideChat();
  await sentMessage(
    {
      text: "what is this?",
      attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      context: {
        version: 1,
        records: [expect.objectContaining({ kind: "image", attachmentId: "upload-1" })],
      },
    },
    1,
  );

  // A reply alone is enough to send.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  await userEvent.click(editor);
  await insertText("/side ");
  await userEvent.keyboard("{Enter}");
  await sentMessage(
    {
      context: expect.objectContaining({
        records: [expect.objectContaining({ kind: "response" })],
      }),
    },
    2,
  );

  // A failed start puts the message back after the draft typed meanwhile.
  holdFork = true;
  await sendImageToSideChat();
  await insertText("next draft");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toHaveLength(
      3,
    ),
  );
  await rejectPendingCommand("Side chats are paused.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() =>
    expect((editor.element() as HTMLElement).innerText.split("\n").filter(Boolean)).toEqual([
      "next draft",
      "/side what is this?",
    ]),
  );
});

it("/fork from the command menu leaves a draft with an image alone, as sending /fork does", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("fork-attachments", 1);
  using _environment = installCenteredChat([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  editor
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await insertText("/fork");
  await userEvent.click(page.getByText("/fork", { exact: true }).last());

  await expect
    .poll(() => dispatchedCommands().filter((command) => command.type === "thread.fork"), {
      timeout: 1_000,
    })
    .toHaveLength(0);
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
});

it("accepts a suggested prompt when clicking the Tab hint", async () => {
  const thread = threadWithHistory("thread-desktop-suggestion", 1);
  using _environment = installCenteredChat([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId: thread.runs[0]!.id, text: "Run the checks" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  await using _viewport = await chatViewport(1280, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Run the checks");
});

it("shows and accepts a suggested prompt on touch-only iPad and collapsed phone composers", async () => {
  const thread = threadWithHistory("thread-touch-suggestion", 1);
  const runId = thread.runs[0]!.id;
  using _environment = installCenteredChat([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  const realMatchMedia = window.matchMedia.bind(window);
  using _touchOnly = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    if (query === "(any-pointer: fine)" || query === "(pointer: coarse)") {
      return {
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList;
    }
    return realMatchMedia(query);
  });
  await using _viewport = await chatViewport(390, 844);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // Collapsed phone composer surfaces the suggestion before expanding.
  await expect
    .element(page.getByRole("button", { name: "Expand composer" }))
    .toHaveTextContent("Check the touch composer tests");
  await page.getByRole("button", { name: "Expand composer" }).click();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));

  // At iPad width with no fine pointer, the expanded composer shows and accepts the suggestion.
  await page.viewport(820, 1180);
  await expect.element(page.getByText(/Check the touch composer tests/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
});

it("pastes oversized local files as path chips in full access and keeps the limit error otherwise", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("oversized-local-paste", 1);
  using _environment = installCenteredChat([thread], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await insertText("extract this OLD please");
  await userEvent.keyboard(
    "{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
  );

  const archive = new File(["x"], "Fight Night Round 3 (USA).7z", {
    type: "application/x-7z-compressed",
  });
  Object.defineProperty(archive, "size", { value: 51 * 1024 * 1024 });
  const dispatchFilePaste = (files: File[]) => {
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["Files", "text/plain"],
        files,
        items: files.map((file) => ({
          kind: "file",
          type: file.type,
          getAsFile: () => file,
          webkitGetAsEntry: () => ({ isDirectory: false }),
        })),
        getData: (format: string) =>
          format === "text/plain" ? files.map((file) => file.name).join("\n") : "",
      },
    });
    editor.element().dispatchEvent(event);
  };

  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }

  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: "extract this [Fight Night Round 3 (USA).7z](/tmp/Fight%20Night%20Round%203%20%28USA%29.7z) please",
      }),
    ),
  );

  // Mixed ordinary-file + oversized local paste mid-prompt keeps both chips together at the caret.
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await userEvent.click(editor);
  await insertText("check this please");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  const note = new File(["hello"], "note.txt", { type: "text/plain" });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([note, archive]);
    });
  }
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toMatch(
      /^check this \[note\.txt\]\(t3-context:\/\/v1\/file\/[^)]+\) \[Fight Night Round 3 \(USA\)\.7z\]\(\/tmp\/Fight%20Night%20Round%203%20%28USA%29\.7z\) please$/,
    ),
  );
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });

  // On a WSL local backend, Windows paths convert before insertion.
  {
    const toLocalBackendPath = vi.fn(async (_backendId: string, windowsPath: string) =>
      windowsPath.replace(/^C:\\Users\\test\\/, "/mnt/c/Users/test/").replaceAll("\\", "/"),
    );
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [{ id: "primary", runningDistro: "Ubuntu" }],
      getPathForFile: (file: File) => `C:\\Users\\test\\${file.name}`,
      toLocalBackendPath,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
    expect(toLocalBackendPath).toHaveBeenCalledWith(
      "primary",
      "C:\\Users\\test\\Fight Night Round 3 (USA).7z",
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Preview /mnt/c/Users/test/Fight Night Round 3 (USA).7z",
        }),
      )
      .toBeVisible();
  }

  // Outside full access, the same local file still hits the attachment size limit error.
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    useComposerDraftStore.getState().setRuntimeMode(threadRef, "approval-required");
  });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }
  await expect.element(page.getByText(/exceeds the .* attachment limit\./)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .not.toBeInTheDocument();
});

it("opening the right panel keeps the chat on screen", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("thread-panel", 1);
  using _environment = installCenteredChat([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  act(() => useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "diff"));

  // The chat once rendered forever here, and the app's error screen replaced both.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-active-tab='true']")).toHaveTextContent("Diff"),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("leaves a deleted thread's link when the environment has no other threads", async () => {
  await using _viewport = await chatViewport();
  const deleted = { ...threadWithHistory("thread-deleted", 1), deleted: true as const };
  using _environment = installCenteredChat([deleted]);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const leftDeletedThread = Promise.withResolvers<string>();
  await using _app = await openApp(deletedPath, ({ history }) => {
    const unsubscribe = history.subscribe(() => {
      if (history.location.pathname === deletedPath) return;
      unsubscribe();
      leftDeletedThread.resolve(history.location.pathname);
    });
  });

  expect(await leftDeletedThread.promise).toBe("/");
});

it("a delegated thread names its source by the environment's current name in both places", async () => {
  await using _viewport = await chatViewport();
  // The source was renamed after it delegated, and this client is connected to it.
  const delegated = {
    ...threadWithHistory("thread-delegated", 1),
    linkOrigin: { sessionId: "session-source", label: "Ink Build · old-name", access: "full-access" },
    delegatedFrom: {
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("parent"),
      title: "Parent",
    },
  } as const;
  using _environment = installCenteredChat([delegated]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${delegated.id}`);

  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await expect
    .element(page.getByText(/^From /), { timeout: 5_000 })
    .toHaveTextContent("From Render scenarios");
});

it.each([
  ["its file finishes uploading", true],
  ["the thread's earlier command is answered", false],
])("a sent message keeps its prompt in the saved draft until %s", async (_until, hasFile) => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory(hasFile ? "thread-56383" : "thread-behind-command", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installCenteredChat([thread], {
    acceptCommands: true,
    holdCommand: (command) => !hasFile && command.type === "thread.visit",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // The upload never finishes, as on a slow link when the page reloads.
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  if (hasFile) {
    const input = document.querySelector<HTMLInputElement>(
      'form[data-chat-composer-form] input[type="file"]',
    );
    const files = new DataTransfer();
    files.items.add(new File(["step 1 took 9s\n"], "build.log", { type: "text/plain" }));
    input!.files = files.files;
    input!.dispatchEvent(new Event("change", { bubbles: true }));
    await expect.element(page.getByText("build.log").first()).toBeVisible();
    await userEvent.click(editor);
  }
  await insertText("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  if (hasFile) await expect.element(page.getByText("Sending…").first()).toBeVisible();
  // The composer is empty again; a reload must still bring back the unsent prompt.
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(""));
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(readComposerDraftPrompt(threadRef)).toContain("Summarise the slowest steps");
});

it("recovers a saved voice recording from IndexedDB when reloaded mid-upload", async () => {
  const thread = threadWithHistory("thread-voice-reload", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const recording = new File([new Uint8Array(32_044)], "recording-1700000000000.wav", {
    type: "audio/wav",
  });
  saveVoiceRecording(recording);
  using _cleanup = { [Symbol.dispose]: () => forgetVoiceRecording(recording.name) };
  await vi.waitFor(async () =>
    expect(
      await readVoiceRecording({ name: recording.name, sizeBytes: recording.size }),
    ).not.toBeNull(),
  );

  useComposerDraftStore.getState().addFiles(threadRef, [
    {
      type: "file",
      id: "voice-reload-1",
      name: recording.name,
      mimeType: "audio/wav",
      sizeBytes: recording.size,
      file: recording,
    },
  ]);
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  const hydrated = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
  expect(hydrated && composerFileNeedsReattach(hydrated)).toBe(true);

  using _environment = installCenteredChat([thread], { acceptCommands: true });
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  await vi.waitFor(() => {
    const recovered = useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0];
    expect(recovered?.file).toBeInstanceOf(File);
    expect(recovered?.uploadedAttachmentId).toBe("upload-1");
  });
  await expect.element(page.getByText("Attach again")).not.toBeInTheDocument();
});

// Ask bot to fix from the 3D viewer, against a draft the user already started.
const TYPED = "Should the lid snap on instead of sliding?";
const TYPO_ERROR = [
  "/home/me/Ink Projects/tidy/tidy.ink:11:48: unknown name 'chanel' (did you mean 'channel'?)",
  "  11 | (cut tray (channel chanel 8 30))",
  "     |                    ^^^^^^",
].join("\n");
const LID_ERROR = "/home/me/Ink Projects/tidy/lid.ink:4:2: unknown form 'extrud'";
const fixFor = (detail: string) =>
  `tidy fails to build. Fix the error below so it builds again.\n\n${detail}`;

function buildError(detail: string): StageError {
  return { kind: "build", title: "Couldn't build tidy", detail, modelName: "tidy" };
}

/** The real stage banner, so each Ask goes through its button and the viewer store. */
async function renderBanner(detail: string) {
  const banner = (error: StageError) => (
    <InkStageRecoveryBanner
      covered={false}
      recoveryNotice={null}
      stageError={error}
      onDismissNotice={() => {}}
      onDismissError={() => {}}
      onRetryViewport={() => {}}
      onRetryError={() => {}}
    />
  );
  // Keep the standalone viewer banner above the workspace, clear of the sidebar and editor.
  const container = document.body.appendChild(document.createElement("div"));
  container.className = "fixed top-16 right-4 z-50";
  const view = await render(banner(buildError(detail)), { container, router: false });
  const expand = () => view.getByRole("button", { name: "Model unavailable" }).click();
  await expand();
  return {
    ask: () => view.getByRole("button", { name: "Ask bot to fix" }).click(),
    show: async (next: string) => {
      await view.rerender(banner(buildError(next)));
      await expand();
    },
    [Symbol.asyncDispose]: () => view[Symbol.asyncDispose](),
  };
}

function restoreViewer(): Disposable {
  const { open, sceneVisible, waitingForDesign } = useInkViewerStore.getState();
  return {
    [Symbol.dispose]: () =>
      useInkViewerStore.setState({ open, sceneVisible, waitingForDesign, pendingChatPrompt: null }),
  };
}

it("identifies a docked conversation by its title without renaming its bot", async () => {
  await using _viewport = await chatViewport();
  const thread = { ...threadWithHistory("avatar", 1), title: "Launch Check" };
  using _environment = installFakeEnvironment([thread]);
  using _viewer = restoreViewer();
  useInkViewerStore.getState().setOpen(true);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);

  const bot = page.getByRole("button", { name: "Nib", exact: true });
  await expect.element(bot).toHaveAccessibleDescription(thread.title);
  const tooltip = page.getByText("Nib · Launch Check");
  await userEvent.hover(bot);
  await expect.element(tooltip).toBeVisible();
  await userEvent.unhover(bot);
  await expect.element(tooltip).not.toBeInTheDocument();

  (bot.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Tab}{Shift>}{Tab}{/Shift}");
  await expect.element(bot).toHaveFocus();
  await expect.element(tooltip).toBeVisible();
});

it("keeps the first docked question below Codex setup and reclaims the space on dismiss", async () => {
  await using _viewport = await chatViewport(1100, 780);
  const thread = threadWithHistory("sign-in", 1);
  using _environment = installFakeEnvironment([thread], {
    providers: [
      {
        ...CODEX_PROVIDER,
        status: "error",
        auth: { status: "unauthenticated" },
        setup: { canInstall: false, canAuthenticate: true },
      },
    ],
  });
  using _viewer = restoreViewer();
  useInkViewerStore.getState().setOpen(true);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);

  const setup = page.getByRole("button", { name: "Set up Codex", exact: true });
  const question = page.getByText("sign-in: question 0", { exact: true });
  await expect.element(setup).toBeVisible();
  await expect.element(setup).toBeEnabled();
  await expect.element(question).toBeVisible();
  const banner = setup.element().closest('[role="status"]')!;
  const dock = question.element().closest("[data-ink-dock]")!;
  expect(dock.closest('[data-ink-dock-conversation="side"]')).not.toBeNull();
  expect(question.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
    banner.getBoundingClientRect().bottom,
  );

  await page.getByRole("button", { name: "Dismiss Codex setup" }).click();
  await expect.element(setup).not.toBeInTheDocument();
  expect(dock.querySelector("[data-ink-chat-shade]")!.getBoundingClientRect().top).toBe(
    dock.getBoundingClientRect().top,
  );
});

it.each([
  [true, "Set up a provider in Settings to send a message"],
  [false, "Enable a provider in Settings to send a message"],
] as const)("guides the composer when a missing CLI is enabled=%s", async (enabled, prompt) => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("missing-cli", 0);
  using _environment = installCenteredChat([thread], {
    settings: { providerInstances: { codex: { driver: "codex", enabled } } },
    providers: [
      {
        ...CODEX_PROVIDER,
        enabled,
        installed: false,
        availability: "unavailable",
        status: enabled ? "error" : "disabled",
        models: [],
      },
    ],
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect
    .element(page.getByTestId("composer-editor"))
    .toHaveAttribute("aria-placeholder", prompt);
});

const editorText = () =>
  (page.getByTestId("composer-editor").element() as HTMLElement).innerText.replace(/\n+/g, "\n");
const flat = (text: string) => text.replace(/\n+/g, "\n");

async function savedScreenshot(ref: ComposerThreadTarget) {
  const images = () =>
    useComposerDraftStore.getState().getComposerDraft(ref)?.persistedAttachments ?? [];
  if (images().length === 0) {
    await new Promise<void>((resolve) => {
      const unsubscribe = useComposerDraftStore.subscribe(() => {
        if (images().length === 0) return;
        unsubscribe();
        resolve();
      });
    });
  }
  expect(images()).toHaveLength(1);
  return images()[0]!;
}

function pasteScreenshot(editor: Element) {
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  editor.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
  );
}

function markupFrame() {
  const markup = useInkMarkupStore.getState();
  const frame = document.createElement("canvas");
  frame.getBoundingClientRect = () => new DOMRect(0, 0, frame.width, frame.height);
  const ready = Promise.withResolvers<void>();
  const viewport = {
    captureSnapshot: vi.fn(async () => {
      await ready.promise;
      return {
        pngBase64: frame.toDataURL().split(",")[1]!,
        width: frame.width,
        height: frame.height,
      };
    }),
    pick: async () => ({ path: "root/lid", point: [1, 2, 3] }),
  };
  const source = {
    [Symbol.dispose]: () => {
      ready.resolve();
      markup.setStageSource(null);
      markup.reset();
    },
  };
  useInkViewerStore.getState().setOpen(true);
  markup.setStageSource(() => ({ viewport: viewport as never, canvas: frame }));
  const draw = () =>
    markup.addStroke(
      {
        tool: "arrow",
        points: [
          [0.2, 0.2],
          [0.4, 0.4],
        ],
      },
      null,
    );
  return { ...source, ready, viewport, draw };
}

it("keeps marks when the same image is already attached and can send after removal", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("markup-duplicate", 1);
  using _environment = installCenteredChat([thread], { acceptCommands: true });
  using _viewer = restoreViewer();
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  using frame = markupFrame();
  frame.ready.resolve();
  frame.draw();
  await attachInkMarkup(null);
  const remove = page.getByRole("button", { name: "Remove 3d-markup-1-mark-lid.png" });
  await expect.element(remove).toBeVisible();
  expect(useInkMarkupStore.getState().strokes).toHaveLength(0);

  frame.draw();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText(TYPED);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(frame.viewport.captureSnapshot).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(useInkMarkupStore.getState().compositing).toBe(false));
  expect(useInkMarkupStore.getState().strokes).toHaveLength(1);
  expect(editorText()).toBe(TYPED);
  expect(dispatchedCommands().some((c) => c.type === "message.dispatch")).toBe(false);

  await remove.click();
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        attachments: [expect.objectContaining({ type: "image" })],
      }),
    ),
  );
  expect(useInkMarkupStore.getState().strokes).toHaveLength(0);
});

it("keeps edits made while a 3D image is being captured and waits for another send", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("markup-edit", 1);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installCenteredChat([thread], { acceptCommands: true });
  using _viewer = restoreViewer();
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText(TYPED);
  using frame = markupFrame();
  const { ready, viewport } = frame;
  frame.draw();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(viewport.captureSnapshot).toHaveBeenCalledOnce());
  await insertText(" Wait.");
  await vi.waitFor(() => expect(readComposerDraftPrompt(ref)).toBe(TYPED + " Wait."));
  ready.resolve();
  await expect.element(page.getByRole("img", { name: "3d-markup-1-mark-lid.png" })).toBeVisible();
  expect(dispatchedCommands().filter((command) => command.type === "message.dispatch")).toEqual([]);
  expect(readComposerDraftPrompt(ref)).toBe(TYPED + " Wait.");
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: `[3D Markup attached: 1 arrow over "root/lid" at (1, 2, 3) mm]\n${TYPED} Wait.`,
        attachments: [expect.objectContaining({ type: "image" })],
      }),
    ),
  );
});

it("keeps markup context out of a refused draft and sends it once on retry", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("markup-retry", 1);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installCenteredChat([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText(TYPED);
  const contextLine = '[3D Markup attached: 1 arrow over "root/lid"]';
  attachMarkup(contextLine);
  const image = page.getByRole("img", { name: "shot.png" });
  await expect.element(image).toBeVisible();
  const sent = () =>
    dispatchedCommands()
      .filter((command) => command.type === "message.dispatch")
      .map((command) => command.text);
  const expected = `${contextLine}\n${TYPED}`;
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sent()).toEqual([expected]));
  await rejectPendingCommand("The provider is unavailable.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() => expect(readComposerDraftPrompt(ref)).toBe(TYPED));
  const drafts = useComposerDraftStore.getState();
  const reloaded = hydrateImagesFromPersisted([await savedScreenshot(ref)]);
  drafts.removeImage(ref, reloaded[0]!.id);
  drafts.addImages(ref, reloaded);
  expect(editorText()).toBe(TYPED);
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sent()).toEqual([expected, expected]));
  await rejectPendingCommand("The provider is unavailable.");
  await page.getByRole("button", { name: "Remove shot.png" }).click();
  await expect.element(image).not.toBeInTheDocument();
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sent()).toEqual([expected, expected, TYPED]));
  await rejectPendingCommand("The provider is unavailable.");
});

it("keeps the raw check report in one removable attachment, even after the model changes", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("check-repair", 1);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installCenteredChat([thread], { acceptCommands: true });
  using _viewer = restoreViewer();
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText(TYPED);
  const prompt = "Fix the issues in the model checks, then rebuild and check again.";
  const files = () => useComposerDraftStore.getState().getComposerDraft(ref)?.files ?? [];
  for (const report of [TYPO_ERROR, LID_ERROR]) {
    useInkViewerStore.getState().askInChat(prompt, report);
    await vi.waitFor(async () => expect(await files()[0]?.file?.text()).toBe(report));
    expect(files()).toHaveLength(1);
    expect(editorText()).toContain(TYPED);
    await vi.waitFor(() => expect(editorText()).toContain(prompt));
    expect(editorText().split(prompt)).toHaveLength(2);
    expect(editorText()).not.toContain("/home/");
    if (report === TYPO_ERROR) {
      // Reloading before upload finishes leaves a reattach marker with no File.
      const stored = files()[0]!;
      const drafts = useComposerDraftStore.getState();
      drafts.removeFile(ref, stored.id);
      drafts.addFiles(ref, [{ ...stored, file: null }], { appendReference: true });
      await vi.waitFor(() => expect(files()[0]?.file).toBeNull());
    }
  }
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: expect.stringContaining(prompt),
        attachments: [expect.objectContaining({ type: "file", name: "Model checks.txt" })],
      }),
    ),
  );
});

it("keeps a typed draft and its image apart from Ask bot to fix through a new error, a thread switch, a cancelled and a failed send", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("ask-fix", 1);
  const other = threadWithHistory("ask-fix-other", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const otherRef = scopeThreadRef(ENVIRONMENT_ID, other.id);
  using _environment = installCenteredChat([thread, other], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  using _viewer = restoreViewer();
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const { router } = app;
  await using banner = await renderBanner(TYPO_ERROR);
  using _uploads = acceptAttachmentUploads();
  const compressed = Promise.withResolvers<void>();
  compression.gate = compressed.promise;
  using _compression = { [Symbol.dispose]: () => (compression.gate = null) };

  const editor = page.getByTestId("composer-editor");
  const image = page.getByRole("img", { name: "shot.png" });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  pasteScreenshot(editor.element());
  await insertText(TYPED);
  await expect.element(editor).toHaveTextContent(TYPED);

  // The request starts its own paragraph; the typed question and the image stay as they were.
  await banner.ask();
  const firstDraft = `${TYPED}\n\n${fixFor(TYPO_ERROR)}`;
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(firstDraft));
  await vi.waitFor(() => expect(editorText()).toBe(flat(firstDraft)));
  await expect.element(image).toBeVisible();

  // Asking again for the same error changes nothing.
  await banner.ask();
  expect(readComposerDraftPrompt(threadRef)).toBe(firstDraft);

  // A newer error replaces the unsent request instead of sending both errors.
  await banner.show(LID_ERROR);
  await banner.ask();
  const draft = `${TYPED}\n\n${fixFor(LID_ERROR)}`;
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(draft));

  // Another thread's draft is its own, and the request and the image wait in this one.
  await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await expect.element(page.getByText(`Answer 0 for ${other.id}.`)).toBeVisible();
  await expect.element(image).not.toBeInTheDocument();
  expect(readComposerDraftPrompt(otherRef)).toBe("");
  await userEvent.click(editor);
  await insertText("Other words");
  await banner.ask();
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(otherRef)).toBe(`Other words\n\n${fixFor(LID_ERROR)}`),
  );
  await router.navigate({ to: `/${ENVIRONMENT_ID}/${thread.id}` });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await expect.element(image).toBeVisible();
  await vi.waitFor(() => expect(editorText()).toBe(flat(draft)));
  expect(readComposerDraftPrompt(threadRef)).toBe(draft);

  // Returning to this untouched draft must not send the previous error too.
  await banner.show(TYPO_ERROR);
  await banner.ask();
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(firstDraft));
  await banner.show(LID_ERROR);
  await banner.ask();
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(draft));

  // A send the user cancels while the image prepares leaves everything in place.
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
  expect(readComposerDraftPrompt(threadRef)).toBe(draft);
  await expect.element(image).toBeVisible();
  expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);

  // Only the user's own send carries it, as two paragraphs with the whole compiler error.
  compressed.resolve();
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        threadId: thread.id,
        text: draft,
        attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      }),
    ),
  );

  // A refused send gives back the whole draft, and Ask bot to fix does not add a second copy.
  await rejectPendingCommand("The provider is unavailable.");
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(draft));
  await expect.element(image).toBeVisible();
  await banner.ask();
  expect(readComposerDraftPrompt(threadRef)).toBe(draft);
  await vi.waitFor(() => expect(editorText()).toBe(flat(draft)));
});

it("replaces a repair after returning to a chat with a saved screenshot", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("ask-saved", 1);
  const other = threadWithHistory("ask-saved-other", 1);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installCenteredChat([thread, other]);
  using _viewer = restoreViewer();
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const { router } = app;
  await using banner = await renderBanner(TYPO_ERROR);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  pasteScreenshot(editor.element());
  const draft = () => useComposerDraftStore.getState().getComposerDraft(ref);
  const image = await savedScreenshot(ref);
  await insertText(TYPED);
  await banner.ask();
  await vi.waitFor(() => expect(draft()?.prompt).toBe(`${TYPED}\n\n${fixFor(TYPO_ERROR)}`));
  await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await expect.element(page.getByText(`Answer 0 for ${other.id}.`)).toBeVisible();
  await router.navigate({ to: `/${ENVIRONMENT_ID}/${thread.id}` });
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await banner.show(LID_ERROR);
  await banner.ask();
  await vi.waitFor(() => expect(draft()?.prompt).toBe(`${TYPED}\n\n${fixFor(LID_ERROR)}`));
  expect(draft()?.persistedAttachments).toEqual([image]);
});

function threadAwaiting(kind: "question" | "approval", id = `ask-fix-${kind}`) {
  const thread = threadWithHistory(id, 1);
  const run = thread.runs[0]!;
  const nodeId = NodeId.make(`${kind}-node`);
  const requestId = RuntimeRequestId.make(`${kind}-request`);
  const at = run.requestedAt;
  const base = {
    id: TurnItemId.make(`${kind}-item`),
    threadId: thread.id,
    runId: run.id,
    nodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 2,
    status: "running",
    startedAt: at,
    completedAt: null,
    updatedAt: at,
  } as const;
  const item =
    kind === "question"
      ? {
          ...base,
          title: "Question",
          type: "user_input_request" as const,
          requestId,
          questions: [
            { id: "lid", header: "Lid", question: "Which lid should tidy have?", options: [] },
          ],
        }
      : {
          ...base,
          title: "Build model",
          type: "approval_request" as const,
          requestId,
          requestKind: "command" as const,
          prompt: "ink build stand.ink",
        };
  return {
    requestId,
    thread: {
      ...thread,
      runs: [{ ...run, status: "running" as const, completedAt: null }],
      items: [...thread.items, item],
      runtimeRequests: [
        {
          id: requestId,
          nodeId,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: kind === "question" ? ("user_input" as const) : ("command" as const),
          status: "pending" as const,
          responseCapability: {
            type: "live" as const,
            providerSessionId: ProviderSessionId.make("session"),
            supportsFeedback: true,
          },
          createdAt: at,
          resolvedAt: null,
        },
      ],
    },
  };
}

it("never writes Ask bot to fix into the answer to the bot's open question", async () => {
  await using _viewport = await chatViewport();
  const { thread, requestId } = threadAwaiting("question");
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installCenteredChat([thread], { acceptCommands: true });
  using _viewer = restoreViewer();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await using banner = await renderBanner(TYPO_ERROR);

  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText("Which lid should tidy have?")).toBeVisible();
  await userEvent.click(editor);
  await insertText("Sliding");
  await expect.element(editor).toHaveTextContent("Sliding");

  // The answer box and the displaced draft are both off limits while answering.
  const draft = readComposerDraftPrompt(threadRef);
  await banner.ask();
  await vi.waitFor(() => expect(useInkViewerStore.getState().pendingChatPrompt).toBeNull());
  expect(editorText()).toBe("Sliding");
  expect(readComposerDraftPrompt(threadRef)).toBe(draft);
  await userEvent.click(editor);

  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "runtime-request.respond", requestId }),
    ),
  );
  const sent = JSON.stringify(dispatchedCommands());
  expect(sent).toContain("Sliding");
  expect(sent).not.toContain("fails to build");
});

it("keeps Ask bot to fix out of an approval response and explains what Send will do", async () => {
  await using _viewport = await chatViewport();
  const { thread } = threadAwaiting("approval");
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installCenteredChat([thread], { acceptCommands: true });
  using _viewer = restoreViewer();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await using banner = await renderBanner(TYPO_ERROR);

  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect.element(approve).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText(TYPED);
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(TYPED));
  await banner.ask();
  await vi.waitFor(() => expect(useInkViewerStore.getState().pendingChatPrompt).toBeNull());
  expect(readComposerDraftPrompt(threadRef)).toBe(TYPED);
  await expect.element(page.getByText("Sending feedback will decline this request.")).toBeVisible();
  await expect.element(approve).toBeVisible();
  // Nothing answered, declined or sent on the user's behalf.
  expect(
    dispatchedCommands().filter(
      (command) =>
        command.type === "runtime-request.respond" || command.type === "message.dispatch",
    ),
  ).toEqual([]);

  const retry = page.getByText("Respond to the bot’s request first, then try again.");
  await expect.element(retry).toBeVisible();
  await userEvent.click(approve);
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "runtime-request.respond" }),
    ),
  );
  await act(() => publishThread(threadWithHistory(thread.id, 1)));
  await expect.element(approve).not.toBeInTheDocument();
  await expect.element(retry, { timeout: 1000 }).not.toBeInTheDocument();
  await banner.ask();
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toBe(TYPED + "\n\n" + fixFor(TYPO_ERROR)),
  );
});

it("keeps quoted diagnostics when a later repair request follows a cleared draft", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("repair-quote", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installCenteredChat([thread], { acceptCommands: true });
  using _viewer = restoreViewer();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await using banner = await renderBanner(TYPO_ERROR);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await banner.ask();
  await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(fixFor(TYPO_ERROR)));
  const quoted = `Compare the old error\n\n${fixFor(TYPO_ERROR)}`;
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(threadRef, "");
  await vi.waitFor(() => expect(editorText().trim()).toBe(""));
  drafts.setPrompt(threadRef, quoted);
  await vi.waitFor(() => expect(editorText()).toBe(flat(quoted)));
  await banner.show(LID_ERROR);
  await banner.ask();
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toBe(`${quoted}\n\n${fixFor(LID_ERROR)}`),
  );
});

it.each([
  ["short", "Desk tray"],
  [
    "long",
    "Design a desk organizer tray with a phone stand on the back edge and a pen slot along the front",
  ],
])("keeps the viewer switch clear of a %s project title", async (name, title) => {
  await using _viewport = await chatViewport();
  // Ink Build titles the bar with the project (the model) alone.
  const thread = threadWithHistory(`fit-${name}`, 1);
  using _environment = installCenteredChat([thread], {
    acceptCommands: true,
    projectTitle: title,
  });
  using _viewer = restoreViewer();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const root = document.documentElement;
  const fontSize = root.style.fontSize;
  using _restore = {
    [Symbol.dispose]: () => {
      root.style.fontSize = fontSize;
    },
  };

  const measure = async (open: boolean, previousWidth?: number) => {
    const docked = window.innerWidth >= 768;
    await act(() => useInkViewerStore.setState({ open }));
    const header = document.querySelector("[data-chat-header]")!;
    const pill = document.querySelector("[data-ink-chat-toggle]")!;
    expect(header.querySelector("[data-ink-viewer-toggle]")).toBeNull();
    const nav = header.querySelector("nav")!;
    const checkGap = (element: Element, button: Element) => {
      const controls = docked ? button.closest("[data-panel-layout-controls]")! : button;
      const toggle = controls.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      const gap =
        !docked && getComputedStyle(header).direction === "rtl"
          ? box.left - toggle.right
          : toggle.left - box.right;
      expect(gap).toBeGreaterThanOrEqual(10);
      return gap;
    };
    if (open && pill.getBoundingClientRect().top < header.getBoundingClientRect().bottom)
      checkGap(nav, pill);
    // After checking the first frame, compare the title widths at the end of the slide.
    const slider = docked
      ? document.querySelector('[data-slot="sidebar-gap"]')
      : pill.closest(".chat-composer-lane")?.parentElement;
    await Promise.allSettled(slider!.getAnimations().map((animation) => animation.finished));
    return vi.waitFor(() => {
      const button = document.querySelector(
        open ? '[data-ink-chat-toggle="minimized"]' : '[data-ink-chat-toggle="open"]',
      )!;
      expect(button).not.toBeNull();
      const heading = header.querySelector("h2")!;
      const text = heading.querySelector('[data-slot="workspace-breadcrumb-text"]') ?? heading;
      const label = heading.closest("button") ?? heading;
      expect(heading.textContent).toBe(title);
      if (docked) {
        expect(button.closest("[data-panel-layout-controls]")).not.toBeNull();
        const toggle = button.getBoundingClientRect();
        const bar = header.getBoundingClientRect();
        expect(toggle.top).toBeGreaterThanOrEqual(bar.top);
        expect(toggle.bottom).toBeLessThanOrEqual(bar.bottom);
      } else if (!open) {
        const toggle = button.getBoundingClientRect();
        const lane = button.closest(".chat-composer-lane")!;
        const padding = getComputedStyle(lane);
        const box = lane.getBoundingClientRect();
        const center =
          (box.left +
            Number.parseFloat(padding.paddingLeft) +
            box.right -
            Number.parseFloat(padding.paddingRight)) /
          2;
        expect(Math.abs((toggle.left + toggle.right) / 2 - center)).toBeLessThan(1.5);
      }
      if (docked || !open) {
        // After a resize, the breadcrumb should reclaim all but the toolbar's 0.75rem gap.
        const space = Number.parseFloat(getComputedStyle(root).fontSize) * 0.75;
        expect(checkGap(nav, button)).toBeCloseTo(space, 0);
        checkGap(label, button);
        expect(heading.getBoundingClientRect().right).toBeLessThanOrEqual(
          header.getBoundingClientRect().right,
        );
        if (name === "short") expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth + 1);
      }
      if (!docked && previousWidth !== undefined && name === "long") {
        expect(text.clientWidth).toBeGreaterThan(previousWidth);
      }
      return text.clientWidth;
    });
  };

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const column = document.querySelector<HTMLElement>("[data-chat-column]")!;
  column.dataset.panelAnimations = "true";
  column.style.setProperty("--panel-animation-duration", "200ms");
  for (const [width, size] of [
    [700, 16],
    [720, 16],
    [1024, 16],
    [1280, 16],
    [1920, 16],
    [1280, 20],
    [1280, 24],
  ] as const) {
    column.dir = width === 720 || width === 1024 ? "rtl" : "ltr";
    await page.viewport(width, 800);
    root.style.fontSize = `${size}px`;
    await expect.poll(() => column.hasAttribute("data-ink-workspace")).toBe(width >= 768);
    // Finish any sidebar inset animation caused by crossing a breakpoint before
    // checking the first frame of the view switch's own transition.
    const header = document.querySelector("[data-chat-header]")!;
    await Promise.allSettled(header.getAnimations().map((animation) => animation.finished));
    const chat = await measure(false);
    const viewer = await measure(true, chat);
    // On phones the toggle moves out of the bar. On desktop side chat takes a wider sidebar.
    if (width < 768) expect(viewer + 1).toBeGreaterThanOrEqual(chat);
    else {
      expect(viewer).toBeGreaterThan(0);
      if (name === "long" && width <= 1280) expect(viewer).toBeLessThan(chat);
    }
    expect(await measure(false), `${width}px at ${size}px`).toBe(chat);
  }
});

it.each(["off", "on-request", "auto"])("respects %s when starting Send feedback", async (mode) => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory(`report-${mode}`, 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    settings: { inkFeedback: { mode } },
  });
  using _viewer = restoreViewer();
  useInkViewerStore.getState().setOpen(mode === "auto");
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const menu = page.getByRole("button", { name: `Thread actions for ${thread.title}` });
  await menu.click();
  await expect.element(page.getByText("Project settings", { exact: true })).toBeVisible();
  const feedback = page.getByText("Send feedback…", { exact: true });
  if (mode === "off") {
    await expect.element(feedback).not.toBeInTheDocument();
    return;
  }

  await feedback.click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  expect(useInkViewerStore.getState().open).toBe(false);
  await vi.waitFor(() => expect(editorText()).toMatch(/Ink\sBuild.*ink_feedback.*approval/s));
  await insertText("The viewer stays blank.");
  await vi.waitFor(() => expect(editorText().trim()).toMatch(/The viewer stays blank\.$/));
  const draft = editorText();
  await menu.click();
  await feedback.click();
  await expect.element(page.getByText(/Finish your current message or reply/)).toBeVisible();
  expect(editorText()).toBe(draft);
  expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
});

it("restores a failed message even if Send feedback was clicked while sending", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("pending-feedback", 1);
  using _environment = installCenteredChat([thread], {
    acceptCommands: true,
    settings: { inkFeedback: { mode: "on-request" } },
    holdCommand: (command) => command.type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await editor.click();
  await insertText("Keep this draft");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(true),
  );
  await vi.waitFor(() => expect(editorText().trim()).toBe(""));
  await page.getByRole("button", { name: `Thread actions for ${thread.title}` }).click();
  await page.getByText("Send feedback…", { exact: true }).click();
  await rejectPendingCommand("The provider is unavailable.");
  await expect.element(page.getByText("The provider is unavailable.")).toBeVisible();
  await vi.waitFor(() => expect(editorText().trim()).toBe("Keep this draft"));
});

it("/fork in an embedded side chat forks from its last completed response", async () => {
  await using _viewport = await chatViewport();
  const parent = threadWithHistory("parent-fork", 1);
  const sideChat = { ...threadWithHistory("side-fork", 1), sideChatOf: parent.id };
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  const sideChatRef = scopeThreadRef(ENVIRONMENT_ID, sideChat.id);
  using _environment = installCenteredChat([parent, sideChat], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${parent.id}`);
  await expect.element(page.getByText(`Answer 0 for ${parent.id}.`)).toBeVisible();
  act(() => useRightPanelStore.getState().openThread(parentRef, sideChat.id));
  await expect.element(page.getByText(`Answer 0 for ${sideChat.id}.`)).toBeVisible();

  const sideEditor = page.getByTestId("side-thread-pane").getByTestId("composer-editor");
  await userEvent.click(sideEditor);
  await insertText("/fork");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(
      dispatchedCommands().find((command) => command.type === "thread.fork"),
      "side chat /fork dispatches thread.fork",
    ).toEqual(
      expect.objectContaining({
        sourceThreadId: sideChat.id,
        sourcePoint: { type: "run", runId: sideChat.runs[0]!.id },
      }),
    );
  });
  await expect
    .element(page.getByRole("textbox", { name: `Message ${sideChat.title} fork`, exact: true }))
    .toBeVisible();
  expect(readComposerDraftPrompt(sideChatRef)).toBe("");
});

it("a model picked for an existing thread reaches the server before any message is sent", async () => {
  const stored = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const thread = { ...threadWithHistory("thread-model-pick", 1), modelSelection: stored };
  const aliasThread = {
    ...threadWithHistory("thread-model-alias", 1),
    modelSelection: { ...stored, model: "gpt-5-codex" },
  };
  using _environment = installCenteredChat([thread, aliasThread], { acceptCommands: true });
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText("Answer 0 for thread-model-pick.")).toBeVisible();

  const modelSets = () =>
    dispatchedCommands().filter((command) => command.type === "thread.model-selection.set");

  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  await page.getByRole("option", { name: /GPT-5\.5/ }).click();
  await vi.waitFor(() =>
    expect(modelSets()).toEqual([
      expect.objectContaining({
        threadId: thread.id,
        modelSelection: { instanceId: "codex", model: "gpt-5.5" },
      }),
    ]),
  );

  // A thread stored under an alias keeps its options when its canonical model is picked.
  await userEvent.keyboard("{Escape}");
  await app.router.navigate({ href: `/${ENVIRONMENT_ID}/${aliasThread.id}` });
  await expect.element(page.getByText("Answer 0 for thread-model-alias.")).toBeVisible();
  await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
  await page.getByRole("option", { name: /GPT-5\.4/ }).click();
  await vi.waitFor(() =>
    expect(modelSets().at(-1)).toEqual(
      expect.objectContaining({ threadId: aliasThread.id, modelSelection: stored }),
    ),
  );
});

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

/** A Claude thread whose 250k-token context went cold long ago, with its native thread kept for handoff. */
function coldClaudeThread(threadId = "thread-claude") {
  const thread = threadWithHistory(threadId, 3, {
    instanceId: CLAUDE,
    model: "claude-opus-4-6",
  });
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make("provider-thread-claude"),
    driver: CLAUDE_DRIVER,
    providerInstanceId: CLAUDE,
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: { driver: CLAUDE_DRIVER, nativeId: "native-claude", strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 3,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: { usedTokens: 250_000, maxTokens: 1_000_000 },
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  return { ...thread, providerThreads: [providerThread] };
}

it("sends a Codex follow-up on a cold Claude thread without compacting first", async () => {
  await using _viewport = await chatViewport();
  const thread = coldClaudeThread();
  using _environment = installCenteredChat([thread], {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 2 for ${thread.id}.`)).toBeVisible();
  const compactAndSend = page.getByRole("button", { name: "Compact and send" });
  await expect.element(compactAndSend).toBeVisible();

  await page.getByRole("button", { name: "Claude Opus 4.6", exact: true }).click();
  // The picker lists only the active provider's models until you search.
  await userEvent.type(page.getByPlaceholder("Search models..."), "GPT-5.4");
  await page.getByRole("option", { name: "GPT-5.4", exact: false }).click();
  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
  await expect.element(compactAndSend).not.toBeInTheDocument();
  // Picking a model leaves the composer's settings menu open.
  await userEvent.keyboard("{Escape}");

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.type(editor, "keep going");
  await userEvent.keyboard("{Enter}");

  const messages = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch"
        ? [{ text: command.text, instanceId: command.modelSelection?.instanceId }]
        : [],
    );
  const sent = { text: "keep going", instanceId: CODEX_PROVIDER.instanceId };
  await vi.waitFor(() => expect(messages()).toContainEqual(sent));
  expect(messages()).toEqual([sent]);
});

async function openBootstrapThread(codex: Record<string, unknown>) {
  const thread = { ...threadWithHistory("thread-bootstrap", 0), title: "New thread" };
  await using stack = new AsyncDisposableStack();
  stack.use(
    installCenteredChat([thread], { providers: [codex, CLAUDE_PROVIDER], acceptCommands: true }),
  );
  stack.use(await openApp(`/${ENVIRONMENT_ID}/${thread.id}`));
  return stack.move();
}

// `t3` in a folder makes one empty thread there on Codex, whether or not Codex is installed.
it("the empty thread the server made on Codex uses the agent that is set up", async () => {
  await using _viewport = await chatViewport();
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: "Codex CLI (`codex`) is not installed or not on PATH.",
    setup: { canAuthenticate: true, canInstall: true },
  });

  await expect.element(page.getByRole("button", { name: /Opus 4\.6/ })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "GPT-5.4", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText(/Codex is not set up/)).not.toBeInTheDocument();

  // The first message goes to the agent the composer shows.
  const editor = page.getByTestId("composer-editor");
  // The send needs the project, which arrives with the shell snapshot.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("hello{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        modelSelection: expect.objectContaining({ instanceId: CLAUDE_PROVIDER.instanceId }),
      }),
    ),
  );
});

it("keeps Codex while it is still being checked", async () => {
  // The first status before a check reads as not installed, but is not known yet.
  await using _app = await openBootstrapThread({
    ...CODEX_PROVIDER,
    installed: false,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
  });

  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
});

it("folds large logs containing thread links in both focused and redirected pastes", async () => {
  await using _viewport = await chatViewport();
  const thread = threadWithHistory("paste-thread-link", 1);
  using _environment = installCenteredChat([thread]);
  using _uploads = acceptAttachmentUploads();
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  const log = "retrying build job\n".repeat(2_000);
  const pasteLog = (target: Element, environment: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      `see https://app.ink.build/threads/${environment}/${thread.id}\n${log}`,
    );
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  };
  pasteLog(editor.element(), ENVIRONMENT_ID);
  await expect.element(editor.getByText("pasted-text.txt")).toBeVisible();
  (editor.element() as HTMLElement).blur();
  pasteLog(document.body, "unavailable");
  await expect.element(editor.getByText("pasted-text-2.txt")).toBeVisible();
  expect(editor.element().textContent).not.toContain("retrying build job");
});

// ChatView calls this once per render, so its calls count the screen's renders.
vi.mock(import("~/components/ChatView.logic"), async (original) => {
  const logic = await original();
  return { ...logic, deriveTimelineWorking: vi.fn(logic.deriveTimelineWorking) };
});

it("a tool call's start and finish reach the timeline without rendering the chat screen", async () => {
  const history = threadWithHistory("tools", 1);
  const run = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [run] };
  using _environment = installCenteredChat([thread]);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
  const command = (id: string, ordinal: number, status: "running" | "completed") =>
    pushThreadEvent({
      id: EventId.make(`event-${id}-${status}`),
      type: "turn-item.updated",
      threadId: thread.id,
      occurredAt: thread.items[0]!.updatedAt,
      payload: {
        ...thread.items[0]!,
        id: TurnItemId.make(id),
        ordinal,
        status,
        completedAt: status === "completed" ? thread.items[0]!.updatedAt : null,
        type: "command_execution",
        input: id === "warm-up" ? "pwd" : `ls ${id}`,
        output: "",
        exitCode: status === "completed" ? 0 : null,
      } as never,
    } as never);

  const delivered = () =>
    appAtomRegistry
      .get(
        environmentThreadDetails.quietVisibleTurnItemsAtom(
          scopeThreadRef(ENVIRONMENT_ID, thread.id),
        ),
      )
      .map((row) => [row.item.id, row.item.status]);
  // The first tool row releases what the open thread still holds; the count starts after it.
  command("warm-up", 2, "running");
  command("warm-up", 2, "completed");
  await vi.waitFor(() => expect(delivered()).toContainEqual(["warm-up", "completed"]));
  const renders = vi.mocked(deriveTimelineWorking);
  renders.mockClear();

  for (const [index, id] of ["first", "second"].entries()) {
    command(id, index + 3, "running");
    command(id, index + 3, "completed");
  }
  await vi.waitFor(() => expect(delivered()).toContainEqual(["second", "completed"]));
  await expect.element(page.getByText("Ran ls")).toBeVisible();
  expect(renders, "ChatView rendered for a tool status change").not.toHaveBeenCalled();
});

// regression: #65493
it("opening the sidebar sheet with its shortcut closes the composer model picker", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-65493", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(700, 800);
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const trigger = document.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  if (!trigger) throw new Error("composer model picker trigger missing");
  await userEvent.click(trigger);
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toBeVisible();

  await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  await vi.waitFor(() =>
    expect(document.querySelector('[data-mobile="true"][data-open]')).not.toBeNull(),
  );
  await expect.element(search).not.toBeInTheDocument();
});
