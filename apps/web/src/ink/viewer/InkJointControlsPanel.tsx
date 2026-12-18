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
              className="min-w-0 flex-1"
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
          <SlidersHorizontalIcon className="size-4 text-muted-foreground" />
          <span className="truncate">{gt`Controls`}</span>
          <span
            data-ink-motion-preview={active ? "" : undefined}
            className={cn(
              "ms-auto truncate text-2xs font-normal",
              active ? "text-primary" : "text-muted-foreground",
            )}
          >
            {active
              ? gt`Preview pose`
              : gt`${plural({ count }, { one: gtPart`${{ count }} joint`, other: gtPart`${{ count }} joints` })}`}
          </span>
          <ChevronDownIcon
            className={cn("size-3.5 text-muted-foreground", !open && "-rotate-90")}
          />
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
  const groups = groupJointsBySubsystem(bounded);
  const showGroups = groups.length > 1;
  const hasTurns = joints.some((joint) => joint.kind === "turn");

  return (
    <section id={id} data-ink-joint-list="" aria-label={gt`Joint controls`}>
      <ScrollArea
        scrollFade
        focusRing={false}
        chainVerticalScroll
        className="h-auto max-h-[min(42dvh,22rem)]"
      >
        <div className="flex min-w-0 flex-col gap-4 px-2.5 py-2">
          {hasTurns && !rotationLive ? (
            <p
              data-ink-controls-rotation-note=""
              className="-mb-1.5 text-2xs leading-relaxed text-muted-foreground"
            >
              {gt`Rotation preview unavailable`}
            </p>
          ) : null}
          {bounded.length > 0 ? (
            <div role="group" aria-label={gt`Joints`} className="flex flex-col gap-4">
              {groups.map((group) => (
                <div key={group.subsystem ?? ""} className="flex flex-col gap-2.5">
                  {showGroups ? (
                    <SectionHeading>{group.subsystem ?? gt`Other`}</SectionHeading>
                  ) : null}
                  {group.joints.map((joint) => (
                    <BoundedJointRow key={joint.id} joint={joint} rotationLive={rotationLive} />
                  ))}
                </div>
              ))}
            </div>
          ) : null}
          {drives.length > 0 ? (
            <div role="group" aria-label={gt`Drives`} className="flex flex-col gap-2.5">
              {bounded.length > 0 || showGroups ? (
                <SectionHeading>{gt`Drives`}</SectionHeading>
              ) : null}
              {drives.map((joint) => (
                <DriveRow key={joint.id} joint={joint} rotationLive={rotationLive} />
              ))}
            </div>
          ) : null}
        </div>
      </ScrollArea>
    </section>
  );
}

function SectionHeading({ children }: { readonly children: string }) {
  return <h3 className="-mb-1 text-2xs font-medium text-muted-foreground">{children}</h3>;
}
