import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { T } from "gt-react";
import { useId, useState } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { InlineButton } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { useAtomCommand } from "../state/use-atom-command";
import { cn } from "../lib/utils";
import { useEnvironmentScope } from "../state/session";
import { serverEnvironment } from "../state/server";

export function useOnboardingFeedback(
  environmentId: EnvironmentId,
  config: Pick<ServerConfig, "environment" | "managedPolicy" | "settings"> | null,
) {
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const persist = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [choice, setChoice] = useState<boolean>();
  if (
    config?.environment.capabilities?.inkFeedback !== true ||
    !canWrite ||
    isManagedSettingPath(config.managedPolicy, "inkFeedback")
  )
    return null;

  const saved = config.settings.inkFeedback;
  const configured = saved.configured || saved.mode !== "off";
  const checked = choice ?? (!configured || saved.mode === "auto");
  return {
    checked,
    onCheckedChange: setChoice,
    save: async () => {
      // Keep existing settings, including "on-request", unless the user changes the switch.
      if (choice === undefined && configured) return;
      const result = await persist({
        environmentId,
        input: { patch: { inkFeedback: { mode: checked ? "auto" : "off" } } },
      });
      if (result._tag === "Failure") throw new Error("Could not save feedback preference");
    },
  };
}

export function AgentFeedbackOptInView({
  disabled,
  checked,
  onCheckedChange,
  className,
}: {
  readonly disabled?: boolean;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly className?: string | undefined;
}) {
  const id = useId();
  return (
    <div data-agent-feedback-opt-in="" className={cn("flex items-start gap-2.5", className)}>
      <Switch
        id={id}
        className="mt-0.5"
        disabled={disabled}
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-describedby={`${id}-description`}
      />
      <span className="min-w-0 text-start">
        <label htmlFor={id} className="block text-sm text-foreground">
          <T>Let my agents report bugs and feedback to the Ink Build team</T>
        </label>
        <span
          id={`${id}-description`}
          data-feedback-note=""
          className="block text-xs text-muted-foreground"
        >
          <T>Gives your agents access to a feedback tool. Anonymous, no files or chat history.</T>{" "}
          <Tooltip>
            <TooltipTrigger render={<InlineButton />}>
              <T>Learn more</T>
            </TooltipTrigger>
            <TooltipPopup role="tooltip">
              <T>
                When enabled, agents can send anonymous bug reports and feedback to the Ink Build
                team. Only the bug category and area are sent automatically; any written details
                wait for your approval first. No account needed, and no files or chat history are
                ever sent.
              </T>
            </TooltipPopup>
          </Tooltip>
        </span>
      </span>
    </div>
  );
}
