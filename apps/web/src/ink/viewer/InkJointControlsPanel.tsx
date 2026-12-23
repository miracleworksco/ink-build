import { part as gtPart, plural, useGT } from "gt-react";
import { ChevronDownIcon, RotateCcwIcon, SlidersHorizontalIcon } from "lucide-react";
import { useId, useRef } from "react";

import { ThreadDetailsControl } from "../../components/chat/ThreadDetailsControl";
import { cn } from "../../lib/utils";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { groupJointsBySubsystem } from "./inkJoints.logic";
import { BoundedJointRow, DriveRow } from "./InkJointRows";
import { ParamRows } from "./InkParamRows";
import {
  selectJointsResettable,
  selectManualJointsActive,
  selectParamPosedJoints,
  selectParamsPreviewing,
  useInkViewerStore,
} from "./viewerStore";

export function InkJointControlsPanel() {
  const gt = useGT();
  const count = useInkViewerStore((state) => state.joints.length);
  const dimensions = useInkViewerStore((state) => state.params.length);
  const open = useInkViewerStore((state) => state.controlsOpen);
  const posing = useInkViewerStore(selectManualJointsActive);
  const previewing = useInkViewerStore(selectParamsPreviewing);
  const active = posing || previewing;
  const resettable = useInkViewerStore(selectJointsResettable);
  const setControlsOpen = useInkViewerStore((state) => state.setControlsOpen);
  const resetAllJoints = useInkViewerStore((state) => state.resetAllJoints);
  const resetAllParams = useInkViewerStore((state) => state.resetAllParams);
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  if (!count && !dimensions) return null;
  const jointCount = count
    ? gt`${plural({ count }, { one: gtPart`${{ count }} joint`, other: gtPart`${{ count }} joints` })}`
    : null;
  const dimensionCount = dimensions
    ? gt`${plural({ count: dimensions }, { one: gtPart`${{ count: dimensions }} dimension`, other: gtPart`${{ count: dimensions }} dimensions` })}`
    : null;
  const counts = [jointCount, dimensionCount].filter(Boolean).join(" · ");
  const poseLabel = gt`Preview pose`;
  const valuesLabel = gt`Preview values`;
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
              : count
                ? gt`Move the model's joints by hand`
                : gt`Try the model's dimensions at other values`
          }
          side="left"
        >
          {/* A line more or less here would move the slider in hand, so every state keeps room for all. */}
          <span className="flex w-full min-w-0 items-center gap-1">
            <SlidersHorizontalIcon className="size-4 text-muted-foreground @max-[15rem]/controls:hidden" />
            <span className="min-w-0 wrap-anywhere text-start">{gt`Controls`}</span>
            <span className="ms-auto grid min-w-0 items-center text-end text-2xs wrap-anywhere tabular-nums *:[grid-area:1/1]">
              <span
                data-ink-motion-preview={active ? "" : undefined}
                className={cn(
                  "min-w-0",
                  active ? "font-medium text-foreground" : "font-normal text-foreground/85",
                )}
              >
                {posing ? poseLabel : previewing ? valuesLabel : counts}
              </span>
              {[poseLabel, valuesLabel, counts].map((text) => (
                <span
                  key={text}
                  aria-hidden="true"
                  data-room-for={text}
                  className={cn(
                    "invisible min-w-0 before:content-[attr(data-room-for)]",
                    text === counts ? "font-normal" : "font-medium",
                  )}
                />
              ))}
            </span>
            <ChevronDownIcon
              className={cn("size-3.5 text-muted-foreground", !open && "-rotate-90")}
            />
          </span>
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          render={
            <ThreadDetailsControl
              part="icon"
              variant="ghost"
              className={cn(!resettable && "invisible")}
              aria-label={gt`Reset all`}
              aria-hidden={!resettable}
              tabIndex={resettable ? 0 : -1}
              data-ink-controls-reset-all=""
              onClick={() => {
                toggleRef.current?.focus();
                resetAllJoints();
                resetAllParams();
              }}
            />
          }
          label={gt`Reset all`}
          side="left"
          disabled={!resettable}
        >
          <RotateCcwIcon className="size-3.5" />
        </SharedTooltipTrigger>
      </div>
      {open ? <ControlsDrawer id={panelId} /> : null}
    </div>
  );
}

function ControlsDrawer({ id }: { readonly id: string }) {
  const gt = useGT();
  const joints = useInkViewerStore((state) => state.joints);
  const params = useInkViewerStore((state) => state.params);
  // A previewed or held dimension sets these joints' pose in the engine's picture itself.
  const posedKey = useInkViewerStore((state) => [...selectParamPosedJoints(state)].join("\0"));
  /** The other previewed values while one is dragged, else null. */
  const others = useInkViewerStore(({ paramDrag, paramValues }) =>
    paramDrag ? Object.keys(paramValues).filter((name) => name !== paramDrag.name).length : null,
  );
  const changed = useInkViewerStore((state) => Object.keys(state.paramValues).length);
  const noteFor = (count: number) =>
    gt`${plural({ count }, { one: gtPart`Previewing ${{ count }} changed value, not yet checked`, other: gtPart`Previewing ${{ count }} changed values, not yet checked` })}`;
  // The dragged value counts or not as it leaves home and returns. The note keeps room for both, so
  // the card around the drawer never shrinks under the slider.
  const noteRoom = others === null ? [] : others === 0 ? [1] : [others, others + 1];
  const writeFailed = useInkViewerStore((state) => state.paramsWriteFailed);
  const rotationLive = useInkViewerStore((state) => state.jointRotationLive);
  const posed = new Set(posedKey ? posedKey.split("\0") : []);
  const bounded = joints.filter((joint) => joint.controlKind === "bounded");
  const drives = joints.filter((joint) => joint.controlKind === "continuous");
  const groups = groupJointsBySubsystem([...bounded, ...drives]);
  const showGroups = groups.length > 1 || (params.length > 0 && groups.length > 0);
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
          {params.length > 0 ? (
            <div
              role="group"
              aria-label={gt`Dimensions`}
              data-ink-param-list=""
              className="flex min-w-0 flex-col gap-2"
            >
              {groups.length > 0 ? (
                <h3 className="flex items-center gap-2 text-xs font-semibold wrap-anywhere after:h-px after:flex-1 after:bg-border">
                  {gt`Dimensions`}
                </h3>
              ) : null}
              <ParamRows params={params} />
            </div>
          ) : null}
          {groups.map(({ subsystem, joints: members }) => {
            const title =
              groups.length > 1
                ? (subsystem ?? gt`Other`)
                : bounded.length
                  ? gt`Joints`
                  : gt`Drives`;
            return (
              <div
                key={subsystem ?? ""}
                role="group"
                aria-label={title}
                inert={members.every((joint) => posed.has(joint.id))}
                className="flex min-w-0 flex-col gap-2 inert:invisible"
              >
                {showGroups ? (
                  <h3 className="flex items-center gap-2 text-xs font-semibold wrap-anywhere after:h-px after:flex-1 after:bg-border">
                    {title}
                  </h3>
                ) : null}
                {/* A joint a dimension poses is hidden in place: the list never shrinks under a drag. */}
                {members.map((joint) => (
                  <div key={joint.id} inert={posed.has(joint.id)} className="inert:invisible">
                    {joint.controlKind === "bounded" ? (
                      <BoundedJointRow joint={joint} />
                    ) : (
                      <DriveRow joint={joint} rotationLive={rotationLive} />
                    )}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </ScrollArea>
      {/* Outside the rows' scroll, so a note coming or going never moves the slider in hand. */}
      {changed > 0 || others !== null ? (
        <p
          data-ink-params-preview={changed > 0 ? "" : undefined}
          aria-hidden={changed === 0}
          className={cn(
            "mx-2.5 mb-2 grid grid-cols-1 rounded-md bg-foreground/5 px-2 py-1.5 text-xs text-foreground/80 *:[grid-area:1/1]",
            changed === 0 && "invisible",
          )}
        >
          <span>{noteFor(Math.max(1, changed))}</span>
          {noteRoom.map((count) => (
            <span
              key={count}
              aria-hidden="true"
              data-room-for={noteFor(count)}
              className="invisible before:content-[attr(data-room-for)]"
            />
          ))}
        </p>
      ) : null}
      {writeFailed ? (
        <p
          role="status"
          data-ink-params-write-failed=""
          className="mx-2.5 mb-2 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-foreground"
        >
          {gt`Could not reach the model engine. The sliders show the values it has.`}
        </p>
      ) : null}
    </section>
  );
}
