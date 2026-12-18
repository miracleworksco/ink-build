import { preloadChunk } from "../../lib/chunkReloadGuard";
import type { RightPanelSurface } from "../../rightPanelStore";

export const loadPullRequestDetailPanel = () =>
  import("../pullRequest/PullRequestDetailPanel").then((module) => ({
    default: module.PullRequestDetailPanel,
  }));

export const loadIssueDetailPanel = () =>
  import("../issue/IssueDetailPanel").then((module) => ({
    default: module.IssueDetailPanel,
  }));

export const loadThreadPullRequestsPanel = () =>
  import("../pullRequest/ThreadPullRequestsPanel").then((module) => ({
    default: module.ThreadPullRequestsPanel,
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

export function preloadIssueDetailPanel(): void {
  preloadChunk(loadIssueDetailPanel);
}

export function preloadThreadPullRequestsPanel(): void {
  preloadChunk(loadThreadPullRequestsPanel);
}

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
