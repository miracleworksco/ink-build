import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { SidebarProvider } from "../components/ui/sidebar";
import type { ChatComposerHandle } from "../components/chat/ChatComposer";
import { ComposerHandleContext } from "../composerHandleContext";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { makeThreadFixture } from "../test-fixtures";
import { useBotFileDrop, useViewerFileDrop } from "./inkFileDrop";

const BOTS = ["a", "b"].map((id) =>
  makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(id),
    projectId: ProjectId.make("gimbal"),
    title: id,
  }),
);

function Bot({ bot }: { bot: (typeof BOTS)[number] }) {
  const { active, handlers } = useBotFileDrop(bot);
  return (
    <div data-testid={bot.id} data-active={active} {...handlers}>
      {bot.title}
    </div>
  );
}

function Viewer() {
  const { active, handlers } = useViewerFileDrop();
  return (
    <div data-testid="viewer" data-active={active} {...handlers}>
      viewer
    </div>
  );
}

async function drag(element: Element, type: string, file: File) {
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(file);
  const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
  await act(() => void element.dispatchEvent(event));
  return event;
}

it("attaches dropped files only to the bot they were dropped on or the message box on screen", async () => {
  const pending = () => useSidebarPendingFileDropStore.getState().pending;
  const file = new File(["part,qty"], "bom.csv", { type: "text/csv" });
  const composerRef = createRef<ChatComposerHandle>();
  const composer = {
    addDroppedFiles: vi.fn(),
    // The shown thread's own composer accepts; any other thread is refused with null.
    attachFilesToThread: vi.fn(({ threadId }: { threadId: string }) =>
      threadId === "a" ? Promise.resolve(true) : null,
    ),
  };
  using _restore = {
    [Symbol.dispose]: () => useSidebarPendingFileDropStore.setState({ pending: [] }),
  };
  await using screen = await render(
    <ComposerHandleContext value={composerRef}>
      <SidebarProvider>
        {BOTS.map((bot) => (
          <Bot key={bot.id} bot={bot} />
        ))}
        <Viewer />
      </SidebarProvider>
    </ComposerHandleContext>,
    { router: "/local/a" },
  );
  const [a, b, viewer] = ["a", "b", "viewer"].map((id) => screen.getByTestId(id));

  // With no message box on screen, the viewer promises nothing.
  await drag(viewer!.element(), "dragover", file);
  await expect.element(viewer!).toHaveAttribute("data-active", "false");

  composerRef.current = composer as unknown as ChatComposerHandle;
  await drag(viewer!.element(), "dragover", file);
  await expect.element(viewer!).toHaveAttribute("data-active", "true");
  await drag(viewer!.element(), "drop", file);
  await expect.element(viewer!).toHaveAttribute("data-active", "false");
  expect(composer.addDroppedFiles).toHaveBeenCalledOnce();

  await drag(a!.element(), "drop", file);
  expect(composer.attachFilesToThread).toHaveBeenCalledOnce();
  expect(pending()).toEqual([]);

  // Claimed, so the sidebar around it does not also answer with its folders-only notice.
  expect((await drag(b!.element(), "drop", file)).defaultPrevented).toBe(true);
  await expect.poll(() => screen.router?.state.location.pathname).toBe("/local/b");
  expect(pending()).toMatchObject([
    { target: { environmentId: "local", threadId: "b" }, files: [{ name: "bom.csv" }] },
  ]);
  expect(composer.addDroppedFiles).toHaveBeenCalledOnce();

  // A blocked navigation leaves nothing waiting.
  useSidebarPendingFileDropStore.setState({ pending: [] });
  screen.router!.history.block({ blockerFn: () => true, enableBeforeUnload: false });
  await drag(a!.element(), "drop", file);
  expect(screen.router?.state.location.pathname).toBe("/local/b");
  expect(pending()).toEqual([]);
});
