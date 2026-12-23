import { useSyncExternalStore } from "react";
import { create } from "zustand";

import { useInkSectionCutStore } from "../inkSectionCut";
import { currentStageFrame, subscribeStageFrame } from "./stageFrame";
import { useInkViewerStore } from "./viewerStore";

/** The tools with controls over the model, in the order their bars stack. */
const TOOLS = ["measure", "cut", "explode"] as const;
export type ViewerToolId = (typeof TOOLS)[number];

/** A stage narrower than this has room for one tool's controls: a 13-inch laptop's beside Parts. */
const ONE_BAR_BELOW_PX = 560;

const isOn = (tool: ViewerToolId) =>
  tool === "measure"
    ? useInkViewerStore.getState().measuring
    : tool === "cut"
      ? useInkSectionCutStore.getState().active
      : useInkViewerStore.getState().explodeOpen;

const useFrontTool = create<{ readonly front: ViewerToolId | null }>(() => ({ front: null }));

/** Opens this tool's controls on a stage with room for only one. */
export const bringToolForward = (front: ViewerToolId) => useFrontTool.setState({ front });

// The tool just picked up is the one in hand, whichever button, key or agent turned it on.
useInkViewerStore.subscribe((now, before) => {
  // (Picking a point is measuring again, so its distance is what shows.)
  if (now.measuring && (!before.measuring || now.measurePoints !== before.measurePoints))
    bringToolForward("measure");
  if (now.explodeOpen && !before.explodeOpen) bringToolForward("explode");
});
useInkSectionCutStore.subscribe((now, before) => {
  if (now.active && !before.active) bringToolForward("cut");
});

/** The one tool with its controls open on a narrow stage, or null where every tool shows its own. */
function onlyBar(): ViewerToolId | null {
  const frame = currentStageFrame();
  if (!frame || frame.right - frame.left >= ONE_BAR_BELOW_PX) return null;
  const { front } = useFrontTool.getState();
  return front && isOn(front) ? front : (TOOLS.find(isOn) ?? null);
}

const subscribe = (changed: () => void) => {
  const stops = [
    subscribeStageFrame(changed),
    useFrontTool.subscribe(changed),
    useInkViewerStore.subscribe(changed),
    useInkSectionCutStore.subscribe(changed),
  ];
  return () => {
    for (const stop of stops) stop();
  };
};

/** `useToolCollapsed()(tool)`: whether the tool is on with only its chip showing. */
export function useToolCollapsed(): (tool: string) => tool is ViewerToolId {
  const only = useSyncExternalStore(subscribe, onlyBar, onlyBar);
  return (tool): tool is ViewerToolId =>
    only !== null && tool !== only && (TOOLS as readonly string[]).includes(tool);
}
