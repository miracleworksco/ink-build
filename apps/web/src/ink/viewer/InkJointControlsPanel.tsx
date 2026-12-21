import { part as gtPart, plural, useGT } from "gt-react";
import { ChevronDownIcon, RotateCcwIcon, SlidersHorizontalIcon } from "lucide-react";
import { useId, useRef } from "react";

import { ThreadDetailsControl } from "../../components/chat/ThreadDetailsControl";
import { cn } from "../../lib/utils";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { groupJointsBySubsystem } from "./inkJoints.logic";
import { BoundedJointRow, DriveRow } from "./InkJointRows";
import { selectJointsResettable, selectManualJointsActive, useInkViewerStore } from "./viewerStore";

export function InkJointControlsPanel() {
  const gt = useGT();
  const count = useInkViewerStore((state) => state.joints.length);
  const open = useInkViewerStore((state) => state.controlsOpen);
  const active = useInkViewerStore(selectManualJointsActive);
  const resettable = useInkViewerStore(selectJointsResettable);
  const setControlsOpen = useInkViewerStore((state) => state.setControlsOpen);
  const resetAllJoints = useInkViewerStore((state) => state.resetAllJoints);
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  if (!count) return null;
  return (
    <div
      data-ink-controls-panel=""
      className="@container/controls"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        setControlsOpen(false);
        toggleRef.current?.focus();
      }}
    >
      <div className="flex min-w-0 items-center gap-1">
        <SharedTooltipTrigger
          render={
            <ThreadDetailsControl
              ref={toggleRef}
              variant="ghost"
              multiline
              className="min-w-0 flex-1 whitespace-normal"
              data-ink-controls-toggle={active ? "active" : "idle"}
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              aria-label={
                active
                  ? gt`Controls · preview pose, not checked against the written motion`
                  : gt`Controls`
              }
              onClick={() => setControlsOpen(!open)}
            />
          }
          label={
            active
              ? gt`Sliders preview geometry live. This pose is not checked against the written motion or its requirements.`
              : gt`Move the model's joints by hand`
          }
          side="left"
        >
          <span className="flex w-full min-w-0 items-center gap-1">
            <SlidersHorizontalIcon className="size-4 text-muted-foreground @max-[15rem]/controls:hidden" />
            <span className="min-w-0 wrap-anywhere text-start">{gt`Controls`}</span>
            <span
              data-ink-motion-preview={active ? "" : undefined}
              className={cn(
                "ms-auto min-w-0 text-end text-2xs font-normal wrap-anywhere tabular-nums",
                active ? "font-medium text-foreground" : "text-foreground/85",
              )}
            >
              {active
                ? gt`Preview pose`
                : gt`${plural({ count }, { one: gtPart`${{ count }} joint`, other: gtPart`${{ count }} joints` })}`}
            </span>
            <ChevronDownIcon
              className={cn("size-3.5 text-muted-foreground", !open && "-rotate-90")}
            />
          </span>
        </SharedTooltipTrigger>
        {resettable ? (
          <SharedTooltipTrigger
            render={
              <ThreadDetailsControl
                part="icon"
                variant="ghost"
                aria-label={gt`Reset all`}
                data-ink-controls-reset-all=""
                onClick={() => {
                  toggleRef.current?.focus();
                  resetAllJoints();
                }}
              />
            }
            label={gt`Reset all`}
            side="left"
          >
            <RotateCcwIcon className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {open ? <ControlsDrawer id={panelId} /> : null}
    </div>
  );
}

function ControlsDrawer({ id }: { readonly id: string }) {
  const gt = useGT();
  const joints = useInkViewerStore((state) => state.joints);
  const rotationLive = useInkViewerStore((state) => state.jointRotationLive);
  const bounded = joints.filter((joint) => joint.controlKind === "bounded");
  const drives = joints.filter((joint) => joint.controlKind === "continuous");
  const groups = groupJointsBySubsystem([...bounded, ...drives]);
  const showGroups = groups.length > 1;
  const hasTurns = joints.some(
    (joint) =>
      joint.kind === "turn" ||
      Boolean(joint.coupledJoints?.some((coupled) => coupled.kind === "turn")),
  );

  return (
    <section id={id} data-ink-joint-list="" aria-label={gt`Joint controls`}>
      <ScrollArea focusRing={false} chainVerticalScroll className="h-auto max-h-[min(42dvh,22rem)]">
        <div className="flex min-w-0 flex-col gap-3 px-2.5 py-2">
          {hasTurns && !rotationLive ? (
            <p
              data-ink-controls-rotation-note=""
              className="rounded-md bg-foreground/5 px-2 py-1.5 text-xs text-foreground/80"
            >
              {gt`Rotation preview unavailable`}
            </p>
          ) : null}
          {groups.map(({ subsystem, joints: members }) => {
            const title = showGroups
              ? (subsystem ?? gt`Other`)
              : bounded.length
                ? gt`Joints`
                : gt`Drives`;
            return (
              <div
                key={subsystem ?? ""}
                role="group"
                aria-label={title}
                className="flex min-w-0 flex-col gap-2"
              >
                {showGroups ? (
                  <h3 className="flex items-center gap-2 text-xs font-semibold wrap-anywhere after:h-px after:flex-1 after:bg-border">
                    {title}
                  </h3>
                ) : null}
                {members.map((joint) =>
                  joint.controlKind === "bounded" ? (
                    <BoundedJointRow key={joint.id} joint={joint} />
                  ) : (
                    <DriveRow key={joint.id} joint={joint} rotationLive={rotationLive} />
                  ),
                )}
              </div>
            );
          })}
        </div>
      </ScrollArea>
    </section>
  );
}
