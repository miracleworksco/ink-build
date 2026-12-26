import { useMediaQuery } from "../hooks/useMediaQuery";

// Start in chat until the window is wide enough for the persistent sidebar.
const dockQuery = "(min-width: 768px)";

export function startsWithDock() {
  return typeof window !== "undefined" && window.matchMedia?.(dockQuery).matches === true;
}

export function useWorkspaceDock() {
  return useMediaQuery(dockQuery);
}
