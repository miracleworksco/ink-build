import { msg } from "gt-react";

import { m, type MessageResolver } from "../i18n/messages";

export interface InkStarterPrompt {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
}

const RAW_STARTER_PROMPTS = [
  {
    id: "robot-mechanism",
    label: msg("Robot mechanism"),
    prompt: msg(
      "Design a compact 2-DOF robotic gripper with a NEMA 17 mount, 608 bearings, and M3 fasteners.",
    ),
  },
  {
    id: "custom-enclosure",
    label: msg("Custom enclosure"),
    prompt: msg(
      "Design a ventilated snap-fit electronics enclosure for a Raspberry Pi 5 with M3 heat-set inserts.",
    ),
  },
  {
    id: "desktop-organizer",
    label: msg("Desktop organizer"),
    prompt: msg(
      "Design a modular desktop organizer tray with slots for calipers, hex keys, and a phone stand.",
    ),
  },
  {
    id: "mechanical-keyboard",
    label: msg("Mechanical keyboard"),
    prompt: msg(
      "Design a 65% CNC aluminum mechanical keyboard case with gasket mounts and a 6° typing angle.",
    ),
  },
] as const;

export function getInkStarterPrompts(resolve: MessageResolver = m): readonly InkStarterPrompt[] {
  return RAW_STARTER_PROMPTS.map((entry) => ({
    id: entry.id,
    label: resolve(entry.label),
    prompt: resolve(entry.prompt),
  }));
}

/**
 * Shows build starter chips only once the engine has settled on the project and it is genuinely
 * blank; while a project is still loading or switching nothing is known, so they stay hidden.
 */
export function shouldShowInkStarterPrompts(input: {
  readonly enabled: boolean;
  readonly hasResolvedProject: boolean;
  readonly isScratchDraft: boolean;
  readonly settledEmptyProject: boolean;
}): boolean {
  return (
    input.enabled && input.hasResolvedProject && !input.isScratchDraft && input.settledEmptyProject
  );
}
