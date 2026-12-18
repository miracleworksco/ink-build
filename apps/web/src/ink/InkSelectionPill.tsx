import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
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
import { useRightPanelStore } from "../rightPanelStore";
import { shortPartName } from "./inkMarkup.logic";
import { distance, mm, selectedIndices } from "./inkMeasure.logic";
import { useInkOrder } from "./InkOrderControls";
import { useInkProcurementStore } from "./useInkProcurement";
import { INK_STAGE_X, currentStageFrame } from "./viewer/stageFrame";
import { matchesPartPath, useInkViewerStore } from "./viewer/viewerStore";
import type { InkStageRefs } from "./viewer/types";

function Action({
  label,
  icon: Icon,
  onClick,
  pressed,
}: {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  pressed?: boolean;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant={pressed ? "secondary" : "ghost"}
          size="icon-sm-pill"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
        />
      }
      label={label}
    >
      <Icon />
    </SharedTooltipTrigger>
  );
}

function Inspect({
  environmentId,
  threadId,
  path,
}: {
  environmentId: EnvironmentId;
  threadId: string;
  path: string;
}) {
  const gt = useGT();
  const { everyLine, view } = useInkOrder();
  const lines = [...everyLine, ...view.bench];
  const match =
    lines.find((line) => line.usedIn.includes(path)) ??
    lines.find((line) => line.usedIn.some((query) => matchesPartPath(query, path))) ??
    lines.find((line) => !line.usedIn.length && matchesPartPath(line.name, path));
  if (!match) return null;
  return (
    <Action
      label={gt`Inspect`}
      icon={ScanSearchIcon}
      onClick={() => {
        useInkProcurementStore
          .getState()
          .setPartKey(match.benchName !== null ? match.key : match.partId);
        useRightPanelStore
          .getState()
          .open({ environmentId, threadId: ThreadId.make(threadId) }, "parts");
      }}
    />
  );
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
    const place = () => {
      const bounds = currentStageFrame();
      frame = requestAnimationFrame(place);
      if (last === bounds) return;
      last = bounds;
      element.style.left = bounds ? bounds.left + "px" : "";
      element.style.right = bounds ? bounds.width - bounds.right + "px" : "";
      if (!aboveComposer) return;
      const bottom = bounds ? Math.max(12, bounds.height - bounds.bottom + 8) : 160;
      element.style.bottom = bottom + "px";
    };
    place();
    return () => {
      cancelAnimationFrame(frame);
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
  const hidden = useInkViewerStore((s) => s.hidden);
  const isolated = useInkViewerStore((s) => s.isolated);
  const actions = useInkViewerStore((s) => s.actions);
  const count = parts.length;
  const [a, b] = parts;
  const visible = !!count || !!hidden.length;
  const root = useToolLane(visible, true);
  if (!visible) return null;
  const hide = () => {
    const player = viewportRef.current?.player;
    if (!player) return;
    const indices = selectedIndices(player, parts);
    useInkViewerStore.setState({ hidden: [...new Set([...hidden, ...indices])] });
    actions.clearSelection();
  };
  return (
    <div
      ref={root}
      className={`pointer-events-none fixed z-30 flex flex-wrap items-center justify-center gap-2 px-2 ${INK_STAGE_X}`}
    >
      {a ? (
        <div
          data-ink-selection=""
          className="surface-glass pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-0.5 rounded-3xl border border-border/60 p-1 text-xs shadow-sm"
        >
          {count > 2 ? (
            <span className="px-2">{gt`${{ count }} parts selected`}</span>
          ) : (
            <Button
              variant="ghost"
              size="xs-pill"
              className="min-w-0 max-w-full"
              onClick={actions.frameSelection}
              aria-label={gt`Frame ${{ part: parts.map((item) => shortPartName(item.part)).join(", ") }}`}
              title={parts.map((item) => item.part).join(", ")}
            >
              {parts.map((item, i) => (
                <span key={item.instance ?? item.part} className="max-w-36 truncate">
                  {i ? "· " : ""}
                  {shortPartName(item.part)}
                </span>
              ))}
            </Button>
          )}
          {count === 2 && a.point && b?.point ? (
            <strong className="px-2 tabular-nums">{mm(distance(a.point, b.point).total)}</strong>
          ) : null}
          <span className="mx-1 h-4 w-px bg-border" />
          <Action
            label={gt`Isolate`}
            icon={BoxSelectIcon}
            pressed={isolated}
            onClick={() => useInkViewerStore.setState({ isolated: !isolated })}
          />
          {count !== 2 ? <Action label={gt`Hide`} icon={EyeOffIcon} onClick={hide} /> : null}
          {count === 1 && threadId ? (
            <Inspect environmentId={environmentId} threadId={threadId} path={a.part} />
          ) : null}
          <Action
            label={gt`Ask bot`}
            icon={MessageCircleIcon}
            onClick={() =>
              useInkViewerStore
                .getState()
                .askInChat(parts.map((item) => "`" + item.part + "`").join(" ") + " ")
            }
          />
          <Action label={gt`Clear selection`} icon={XIcon} onClick={actions.clearSelection} />
        </div>
      ) : null}
      {hidden.length ? (
        <Button
          size="xs-pill"
          variant="glass"
          className="pointer-events-auto"
          onClick={() => useInkViewerStore.setState({ hidden: [] })}
        >{gt`Show hidden (${{ count: hidden.length }})`}</Button>
      ) : null}
    </div>
  );
}
