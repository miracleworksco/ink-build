export const INK_UI_FEATURES = {
  /** Git branches, worktrees, checkout mode, commit/push, PRs, issues, diffs. */
  codeWorkflow: false,
  /** Open in VS Code / IDE picker and project dev scripts. */
  editorAndScripts: false,
  /** Embedded web browser preview and iOS/Android device simulators. */
  appPreviews: false,
  /** Global Cmd+K Command Palette launcher (Add Project / New Thread modals still work). */
  commandPalette: false,
  /** Bottom shell terminal drawer — kept available for now. */
  terminalDrawer: true,
  /** The drawer's top bar toggle; Ink Build keeps the bar calm and leaves the drawer on its shortcut. */
  terminalDrawerButton: false,
  /** Project-scoped bot roster in place of T3's thread list sidebar. */
  botSidebar: true,
  /** Projects Home gallery on `/` in place of starting a blank draft thread. */
  projectsHome: true,
  /** Live WebGPU 3D viewer mounted behind frosted translucent chat, with smooth focus-pull switch. */
  stageBackdrop: true,
  /** Parts panel with vendor and parts list views (`ink bom` / `ink buy`). */
  procurement: true,
  /** The right panel's raw project File Browser (a software-dev surface, hidden in Ink Build). */
  fileBrowser: false,
  /** Ink Build branding (nib mark + "Ink Build") across app chrome, banners, and onboarding. */
  inkBranding: true,
} as const;

/** User-facing app name, keeping upstream "T3 Code" intact behind `INK_UI_FEATURES.inkBranding`. */
export const INK_APP_NAME = INK_UI_FEATURES.inkBranding ? "Ink Build" : "Ink Build";

/** Rewrites user-facing "T3 Code" copy to "Ink Build" when `inkBranding` is enabled. */
export function brandAppText(text: string): string {
  return INK_UI_FEATURES.inkBranding
    ? text.replaceAll("a T3 Code", "an Ink Build").replaceAll("T3 Code", "Ink Build")
    : text;
}

/** Whether a right-panel launcher, keyed by its shortcut letter, is offered in Ink Build. */
export function isInkSurfaceShortcutEnabled(shortcut: string): boolean {
  if (shortcut === "O") return INK_UI_FEATURES.procurement;
  if (shortcut === "B" || shortcut === "M") return INK_UI_FEATURES.appPreviews;
  if (shortcut === "T") return INK_UI_FEATURES.terminalDrawer;
  if (shortcut === "F") return INK_UI_FEATURES.fileBrowser;
  if (shortcut === "D" || shortcut === "P" || shortcut === "L") return INK_UI_FEATURES.codeWorkflow;
  return true;
}

const CODE_WORKFLOW_SETTINGS_PATHS = new Set<string>([
  "/settings/diffs",
  "/settings/source-control",
  "/settings/worktrees",
]);

const APP_PREVIEW_SETTINGS_PATHS = new Set<string>(["/settings/browser", "/settings/devices"]);

export function isInkSettingsPathVisible(path: string): boolean {
  if (!INK_UI_FEATURES.codeWorkflow && CODE_WORKFLOW_SETTINGS_PATHS.has(path)) {
    return false;
  }
  if (!INK_UI_FEATURES.appPreviews && APP_PREVIEW_SETTINGS_PATHS.has(path)) {
    return false;
  }
  return true;
}
