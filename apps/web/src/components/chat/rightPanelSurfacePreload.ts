import { preloadChunk } from "../../lib/chunkReloadGuard";
import { lazyPanel } from "../../lib/lazyPanel";
import type { RightPanelSurface } from "../../rightPanelStore";

export const loadPullRequestDetailPanel = () =>
  import("../pullRequest/PullRequestDetailPanel").then((module) => ({
    default: module.PullRequestDetailPanel,
  }));

export const loadInkBlueprintsSurface = () =>
  import("../../ink/InkBlueprintsSurface").then((module) => ({
    default: module.InkBlueprintsSurface,
  }));
export const loadInkPartsSurface = () =>
  import("../../ink/InkPartsSurface").then((module) => ({
    default: module.InkPartsSurface,
  }));

export function preloadPullRequestDetailPanel(): void {
  preloadChunk(loadPullRequestDetailPanel);
}

export const IssueDetailPanel = lazyPanel(async () => ({
  default: (await import("../issue/IssueDetailPanel")).IssueDetailPanel,
}));
export const preloadIssueDetailPanel = IssueDetailPanel.preload;

export const ThreadPullRequestsPanel = lazyPanel(async () => ({
  default: (await import("../pullRequest/ThreadPullRequestsPanel")).ThreadPullRequestsPanel,
}));
export const preloadThreadPullRequestsPanel = ThreadPullRequestsPanel.preload;

export function preloadInkBlueprintsSurface(): void {
  preloadChunk(loadInkBlueprintsSurface);
}
export function preloadInkPartsSurface(): void {
  preloadChunk(loadInkPartsSurface);
}

export function preloadRightPanelSurface(kind: RightPanelSurface["kind"]): void {
  switch (kind) {
    case "pull-request":
      preloadPullRequestDetailPanel();
      return;
    case "issue":
      preloadIssueDetailPanel();
      return;
    case "pull-requests":
      preloadThreadPullRequestsPanel();
      return;
    case "blueprints":
      preloadInkBlueprintsSurface();
      return;
    case "parts":
      preloadInkPartsSurface();
      return;
    default:
      return;
  }
}
