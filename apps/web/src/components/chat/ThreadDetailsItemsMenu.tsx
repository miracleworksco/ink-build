import { T, useMessages } from "gt-react";
import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import { MenuCheckboxItem, MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator } from "../ui/menu";
import {
  isDefaultThreadDetailsOrder,
  isDefaultThreadDetailsVisibility,
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  RESET_THREAD_DETAILS_ITEMS,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
  type ThreadDetailsItemId,
} from "./threadDetailsItems";

const CODE_WORKFLOW_ITEMS = new Set<ThreadDetailsItemId>([
  "workspace",
  "branch",
  "gitActions",
  "repositories",
  "changes",
  "servers",
]);
const EDITOR_AND_SCRIPT_ITEMS = new Set<ThreadDetailsItemId>(["openIn", "scripts"]);

/** Which surfaces the app offers; items for the ones it leaves out (Git, editors, scripts) go. */
export interface ThreadDetailsItemsScope {
  readonly showCodeWorkflow?: boolean;
  readonly showEditorAndScripts?: boolean;
  /** Defaults to `showCodeWorkflow`: without worktrees, only a choice of machines needs it. */
  readonly showEnvironment?: boolean;
}

export function offeredThreadDetailsItems({
  showCodeWorkflow = true,
  showEditorAndScripts = true,
  showEnvironment = showCodeWorkflow,
}: ThreadDetailsItemsScope = {}) {
  return THREAD_DETAILS_ITEMS.filter(
    (item) =>
      (showCodeWorkflow || !CODE_WORKFLOW_ITEMS.has(item.id)) &&
      (showEditorAndScripts || !EDITOR_AND_SCRIPT_ITEMS.has(item.id)) &&
      (showEnvironment || item.id !== "environment"),
  );
}

/** Menu body that shows and hides thread details items. The card's context menu and Settings share it. */
export function ThreadDetailsItemsMenuItems(scope: ThreadDetailsItemsScope) {
  const visibility = useClientSettings(resolveThreadDetailsVisibility);
  const order = useClientSettings(resolveThreadDetailsOrder);
  const m = useMessages();
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>
          <T>Show in thread details</T>
        </MenuGroupLabel>
        {offeredThreadDetailsItems(scope).map((item) => (
          <MenuCheckboxItem
            key={item.id}
            checked={visibility[item.id]}
            onCheckedChange={(checked) =>
              updateClientSettings({
                threadDetailsItems: setThreadDetailsItem(getClientSettings(), item, checked),
              })
            }
          >
            {m(item.label)}
          </MenuCheckboxItem>
        ))}
      </MenuGroup>
      <MenuSeparator />
      <MenuItem
        disabled={
          isDefaultThreadDetailsVisibility(visibility) && isDefaultThreadDetailsOrder(order)
        }
        onClick={() => updateClientSettings(RESET_THREAD_DETAILS_ITEMS)}
      >
        <T>Reset to default</T>
      </MenuItem>
    </>
  );
}
