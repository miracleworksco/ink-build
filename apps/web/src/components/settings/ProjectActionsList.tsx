import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { ProjectScript } from "@t3tools/contracts/project";
import { T, useGT } from "gt-react";
import { SettingsIcon } from "lucide-react";
import { shortcutLabelForCommand } from "../../keybindings";
import { commandForProjectScript } from "../../projectScripts";
import { textDirection } from "../../textDirection";
import { ScriptIcon } from "../projectScriptEditor";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

export function ProjectActionsList({
  scripts,
  keybindings,
  disabled,
  onEdit,
}: {
  scripts: readonly ProjectScript[];
  keybindings: ResolvedKeybindingsConfig;
  disabled: boolean;
  onEdit: (script: ProjectScript) => void;
}) {
  const gt = useGT();
  if (scripts.length === 0)
    return (
      <p className="px-3 py-2 text-base text-muted-foreground sm:px-4 sm:text-sm">
        <T>No actions configured.</T>
      </p>
    );
  return scripts.map((script) => {
    const shortcutLabel = shortcutLabelForCommand(keybindings, commandForProjectScript(script.id));
    return (
      <SettingsRow
        key={script.id}
        className="py-2"
        title={
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="flex min-w-0 items-start gap-2">
              <ScriptIcon
                icon={script.icon}
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              />
              <span dir={textDirection(script.name)} className="min-w-0 wrap-anywhere">
                {script.name}
              </span>
            </span>
            {script.runOnWorktreeCreate ? (
              <span className="shrink-0 rounded-sm border border-border/60 px-1.5 py-px text-2xs font-normal text-muted-foreground">
                {gt({ context: "badge, action runs when a worktree is created" })`setup`}
              </span>
            ) : null}
            {script.runOnSettle ? (
              <span className="shrink-0 rounded-sm border border-border/60 px-1.5 py-px text-2xs font-normal text-muted-foreground">
                <T>on settle</T>
              </span>
            ) : null}
            {script.previewUrl ? (
              <span className="shrink-0 rounded-sm border border-border/60 px-1.5 py-px text-2xs font-normal text-muted-foreground max-sm:hidden">
                <T>preview · desktop only</T>
              </span>
            ) : null}
          </span>
        }
        description={
          <code className="block whitespace-pre-wrap wrap-anywhere font-mono">
            {script.command}
          </code>
        }
        control={
          <>
            {shortcutLabel ? (
              <span className="text-xs text-muted-foreground">{shortcutLabel}</span>
            ) : null}
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Edit ${{ name: script.name }}`}
              disabled={disabled}
              onClick={() => onEdit(script)}
            >
              <SettingsIcon className="size-3.5" />
            </Button>
          </>
        }
      />
    );
  });
}
