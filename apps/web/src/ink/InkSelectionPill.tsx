import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import {
  BoxSelectIcon,
  EyeOffIcon,
  MessageCircleIcon,
  ScanSearchIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { cn } from "../lib/utils";
import { useRightPanelStore } from "../rightPanelStore";
import { INK_UI_FEATURES } from "./features";
import { InkClampedText } from "./InkClampedText";
import { shortPartName } from "./inkMarkup.logic";
import { readablePartName } from "./inkPartLabels";
import { distance, mm } from "./inkMeasure.logic";
import { lineAtPath, partKeyOf, useInkOrder } from "./InkOrderControls";
import { useInkProcurementStore } from "./useInkProcurement";
import { currentStageFrame, stageDetailsRect, subscribeStageFrame } from "./viewer/stageFrame";
import { hideParts, toggleIsolation } from "./viewer/viewerModes";
import { useInkViewerStore } from "./viewer/viewerStore";
import type { InkStageRefs } from "./viewer/types";

function Action({
  label,
  icon: Icon,
  textFrom,
  keys,
  ...button
}: {
  label: string;
  icon: LucideIcon;
  /** Classes that show the label beside the icon once the stage has room for it. */
  textFrom?: string;
  /** The key that does the same, for the tooltip. */
  keys?: string;
  onClick: () => void;
  "aria-pressed"?: boolean;
  "data-ink-mode-exit"?: string;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant={button["aria-pressed"] ? "default" : "ghost"}
          size={textFrom ? "sm-pill" : "icon-sm-pill"}
          aria-label={label}
          aria-keyshortcuts={keys}
          {...button}
        />
      }
      label={keys ? `${label} (${keys})` : label}
    >
      <Icon />
      {textFrom ? <span className={cn("hidden text-xs", textFrom)}>{label}</span> : null}
    </SharedTooltipTrigger>
  );
}

/**
 * `useOpenInParts(…)(path)`: opens that part's detail in Parts. When the current order has not
 * loaded yet, opens Parts with the picked path so selecting a part in 3D does not run BOM in the
 * background; once the order has loaded, returns null when Parts has no matching line.
 */
export function useOpenInParts(environmentId: EnvironmentId, threadId: string | null) {
  const { everyLine, view, bomState, planState, actions } = useInkOrder();
  const settled =
    !actions.outdated && (bomState.status === "ready" || planState.status === "ready");
  const unavailable = bomState.status === "unavailable";
  return (path: string) => {
    if (!threadId || !INK_UI_FEATURES.procurement || unavailable) return null;
    const match = lineAtPath([...everyLine, ...view.bench], path);
    if (settled && !match) return null;
    const key = match && !actions.outdated ? partKeyOf(match) : path;
    return () => {
      useInkProcurementStore.getState().setPartKey(key);
      useRightPanelStore
        .getState()
        .open({ environmentId, threadId: ThreadId.make(threadId) }, "parts");
    };
  };
}

/** Compact tools can wrap inside a narrower lane than the stage's full-width banners. */
export function useToolLane(visible: boolean, aboveComposer: boolean) {
  const root = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow the measured chat lane during composer resize and panel transitions
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !visible) return;
    let frame = 0;
    let last: ReturnType<typeof currentStageFrame> | undefined;
    let lastRight: number | undefined;
    const place = () => {
      const bounds = currentStageFrame();
      // Only the upper tools also follow the floating Details card outside the measured lane.
      if (!aboveComposer) frame = requestAnimationFrame(place);
      const doc = element.ownerDocument;
      const width = bounds?.width ?? doc.documentElement.clientWidth;
      const card = aboveComposer ? null : stageDetailsRect(doc);
      const right = width - Math.min(bounds?.right ?? width, card?.left ?? width);
      if (last === bounds && lastRight === right) return;
      last = bounds;
      lastRight = right;
      element.style.left = bounds ? bounds.left + "px" : "";
      element.style.right = right + "px";
      if (!aboveComposer) return;
      const bottom = bounds ? Math.max(12, bounds.height - bounds.bottom + 8) : 160;
      element.style.bottom = bottom + "px";
    };
    place();
    const unsubscribe = aboveComposer ? subscribeStageFrame(place) : null;
    return () => {
      unsubscribe?.();
      if (frame) cancelAnimationFrame(frame);
      element.style.left = "";
      element.style.right = "";
    };
  }, [visible, aboveComposer]);
  return root;
}

export function InkSelectionPill({
  environmentId,
  threadId,
  viewportRef,
}: {
  environmentId: EnvironmentId;
  threadId: string | null;
  viewportRef: InkStageRefs["viewportRef"];
}) {
  const gt = useGT();
  const parts = useInkViewerStore((s) => s.selectedParts);
  const isolated = useInkViewerStore((s) => s.isolated);
  const actions = useInkViewerStore((s) => s.actions);
  const openInParts = useOpenInParts(environmentId, threadId);
  const label = (path: string) => readablePartName(shortPartName(path));
  const guess = useInkViewerStore((s) => {
    const refused = s.engineState?.parts?.filter((part) => part.guess);
    if (!refused?.length) return null;
    return refused.find(({ path }) => s.selectedParts.some((item) => item.part === path)) ?? null;
  });
  const count = parts.length;
  const [a, b] = parts;
  if (!a) return null;
  const inspect = count === 1 ? openInParts(a.part) : null;
  // Two names and their distance need more of the row before the words fit beside them.
  const textFrom = count === 2 ? "@min-[44rem]/hud:inline" : "@min-[28rem]/hud:inline";
  return (
    <div
      data-ink-selection=""
      data-ink-mode="selection"
      className={cn(
        "surface-glass pointer-events-auto flex flex-wrap items-center justify-center gap-0.5 rounded-3xl border border-border/60 p-1 text-xs shadow-sm",
        guess ? "max-w-[min(100%,30rem)]" : "max-w-full",
      )}
    >
      {guess?.guess ? (
        <div data-ink-guess="" className="basis-full px-3 pt-1 pb-0.5 text-center">
          <p className="font-medium text-warning-foreground">
            {count === 1
              ? gt`Only a guess: this wire does not fit`
              : gt`Only a guess: ${{ part: label(guess.path ?? guess.id) }} does not fit`}
          </p>
          <InkClampedText
            full={guess.guess}
            className="line-clamp-4 text-balance text-muted-foreground"
          >
            {guess.guess}
          </InkClampedText>
        </div>
      ) : null}
      {count > 2 ? (
        <span className="min-w-0 px-2 wrap-anywhere">{gt`${{ count }} parts selected`}</span>
      ) : (
        <Button
          variant="ghost"
          size="xs-multiline"
          className="min-w-0 max-w-full"
          onClick={actions.frameSelection}
          aria-label={gt`Frame ${{ part: parts.map((item) => label(item.part)).join(", ") }}`}
          title={parts.map((item) => item.part).join(", ")}
        >
          <span className="flex min-w-0 flex-col items-center gap-1 divide-y divide-border sm:flex-row sm:divide-x sm:divide-y-0">
            {parts.map((item) => (
              <span
                key={item.instance ?? item.part}
                className="line-clamp-2 min-w-0 max-w-48 px-1 text-balance wrap-anywhere whitespace-normal sm:max-w-40"
              >
                {label(item.part)}
              </span>
            ))}
          </span>
        </Button>
      )}
      {count === 2 && a.point && b?.point ? (
        <strong className="px-2 whitespace-nowrap tabular-nums">
          {mm(distance(a.point, b.point).total)}
        </strong>
      ) : null}
      <div className="flex max-w-full flex-wrap items-center justify-center gap-0.5">
        <Action
          label={gt`Isolate`}
          icon={BoxSelectIcon}
          textFrom={textFrom}
          aria-pressed={isolated}
          keys="I"
          onClick={toggleIsolation}
        />
        <Action
          label={gt`Hide`}
          icon={EyeOffIcon}
          textFrom={textFrom}
          keys="Shift+H"
          onClick={() => hideParts(viewportRef.current?.player, parts)}
        />
        {inspect ? <Action label={gt`Inspect`} icon={ScanSearchIcon} onClick={inspect} /> : null}
        <Action
          label={gt`Ask bot`}
          icon={MessageCircleIcon}
          onClick={() =>
            useInkViewerStore
              .getState()
              .askInChat(parts.map((item) => "`" + item.part + "`").join(" ") + " ")
          }
        />
        <Action
          label={gt`Clear selection`}
          icon={XIcon}
          onClick={actions.clearSelection}
          data-ink-mode-exit=""
        />
      </div>
    </div>
  );
}
