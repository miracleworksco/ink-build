import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { SidebarProvider, SidebarTrigger } from "../components/ui/sidebar";
import { InkChatDestination } from "./InkWorkspaceLayout";
import { useInkViewerStore } from "./viewer/viewerStore";

it("reveals a pending question when the first model appears only once", async () => {
  await page.viewport(1280, 800);
  const viewer = useInkViewerStore.getState();
  using _restore = { [Symbol.dispose]: () => useInkViewerStore.setState(viewer) };
  useInkViewerStore.setState({
    engineState: { project: "/arm" },
    openingModelPath: null,
    sceneVisible: false,
  });
  viewer.showBuildProgress("arm");
  await using screen = await render(
    <SidebarProvider defaultOpen={false}>
      <SidebarTrigger />
      <InkChatDestination requestId="which-motor" findOpen={false} />
    </SidebarProvider>,
  );
  const toggle = screen.getByRole("button", { name: "Toggle Sidebar" });
  const expanded = () => toggle.element().getAttribute("aria-pressed");
  await act(() => viewer.setEngineState({ project: "/arm", file: "arm.ink" }));
  expect(expanded()).toBe("false");
  await act(() => viewer.setSceneVisible(true));
  expect(expanded()).toBe("true");
  await userEvent.click(toggle);
  await act(() => viewer.toggle());
  await act(() => viewer.toggle());
  expect(expanded()).toBe("false");
});
