import { scopeProjectRef, scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";

import { useComposerDraftStore } from "../composerDraftStore";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useProjects, useQuietThreadShell } from "../state/entities";
import { useBotRosterStore } from "./botRosterStore";

export function projectKeyOf(project: Pick<EnvironmentProject, "environmentId" | "id">): string {
  return scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
}

/** Resolves the single project currently in focus across the sidebar and 3D viewer. */
export function useActiveInkProject() {
  const allProjects = useProjects();
  const projects = allProjects.filter((project) => project.archivedAt == null);
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();

  // Settings and Usage open over a thread; keep that thread's project in focus.
  const { shownTarget } = useShownThreadRouteTarget();
  const routeThreadRef = shownTarget?.kind === "server" ? shownTarget.threadRef : null;
  const routeThread = useQuietThreadShell(routeThreadRef);
  const routeDraft = useComposerDraftStore((store) =>
    shownTarget?.kind === "draft" ? store.getDraftSession(shownTarget.draftId) : null,
  );
  const storedProjectKey = useBotRosterStore((store) => store.activeProjectKey);
  const routeProjectKey = routeThread
    ? projectKeyOf({ environmentId: routeThread.environmentId, id: routeThread.projectId })
    : routeDraft
      ? projectKeyOf({ environmentId: routeDraft.environmentId, id: routeDraft.projectId })
      : null;
  const defaultProjectKey = defaultProjectRef ? scopedProjectKey(defaultProjectRef) : null;
  const activeProject =
    [routeProjectKey, storedProjectKey, defaultProjectKey]
      .map((key) => (key ? projects.find((project) => projectKeyOf(project) === key) : undefined))
      .find((project) => project !== undefined) ??
    projects[0] ??
    null;

  return {
    projects,
    activeProject,
    activeProjectKey: activeProject ? projectKeyOf(activeProject) : null,
    routeThreadRef,
    routeThread,
    /** The unsent new bot on screen, if any; its thread id is the one it will have once sent. */
    routeDraft,
    handleNewThread,
  };
}
