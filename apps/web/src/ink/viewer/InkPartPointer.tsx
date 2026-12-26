import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useDelegatedUnderParent, useQuietThreadShells } from "../../state/entities";
import { resolveBotLook, workshopBotForLook } from "../botAvatars";
import { resolveBotRoster } from "../botRoster.logic";
import { EMPTY_PROJECT_BOT_ROSTER, useBotRosterStore } from "../botRosterStore";
import { projectKeyOf } from "../useActiveInkProject";
import { WorkshopBot, WORKSHOP_BOT_SIZE as BOT_SIZE } from "../WorkshopBot";
import { LEADER, pointAtPart, type PartPointer } from "./partPointer";
import type { WebGpuPlayer } from "../vendor/ink-viewport.js";

export function useStageBot(project: EnvironmentProject | null, threadId: string | undefined) {
  const threads = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const roster =
    useBotRosterStore((store) => (project ? store.rosters[projectKeyOf(project)] : undefined)) ??
    EMPTY_PROJECT_BOT_ROSTER;
  if (!project) return null;
  const { first, primary, owners } = resolveBotRoster({
    threads,
    delegatedUnderParent,
    roster,
    environmentId: project.environmentId,
    projectId: project.id,
  });
  const bot =
    threadId && threadId !== primary?.id ? owners.find((t) => t.id === threadId) : primary;
  if (!bot) return null;
  const look = resolveBotLook(bot.id, bot === first, roster.lookByThreadId[bot.id]);
  const appearance = workshopBotForLook(look);
  return {
    character: appearance.character,
    accent: appearance.accent,
    threadId: bot.id,
  };
}

export type StageBot = ReturnType<typeof useStageBot>;
/** Local Show actions omit origin. An unlabelled engine move must never borrow the displayed bot. */
export type PointAt = (
  player: WebGpuPlayer,
  query: string | null,
  origin: string | null | undefined,
) => void;

export function InkPartPointer({
  ref,
  bot,
  active,
}: {
  ref: Ref<PointAt>;
  bot: NonNullable<StageBot>;
  active: boolean;
}) {
  const [pointer, setPointer] = useState<PartPointer | null>(null);
  const stop = useRef<(() => void) | undefined>(undefined);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  useImperativeHandle(
    ref,
    () => (player, query, origin) => {
      stop.current?.();
      stop.current =
        query && (origin === undefined || origin === bot.threadId)
          ? pointAtPart(player, query, setPointer)
          : undefined;
    },
    [bot.threadId],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the viewer listeners and any pending GPU read on stage close or session change
  useLayoutEffect(() => {
    if (!active) stop.current?.();
  }, [active]);
  // A Show click may start the gesture just before chat gives the stage back.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dispose the pending GPU read and its canvas listeners on unmount even if the stage never opened
  useLayoutEffect(() => () => stop.current?.(), []);
  if (!pointer || !active) return null;

  const { x, y, side } = pointer;
  const left = side === "left";
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute"
      style={{
        left: left ? x - LEADER - BOT_SIZE : x + LEADER,
        top: y - BOT_SIZE / 2,
        width: BOT_SIZE,
        height: BOT_SIZE,
      }}
    >
      <WorkshopBot
        leader={LEADER}
        character={bot.character}
        accent={bot.accent}
        side={side}
        reducedMotion={reducedMotion}
      />
    </div>
  );
}
