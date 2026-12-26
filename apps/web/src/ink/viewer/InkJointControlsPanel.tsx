import { useGT } from "gt-react";
import { ChevronDownIcon, RotateCcwIcon } from "lucide-react";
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
  selectMotionPreview,
  selectParamPosedJoints,
  useInkViewerStore,
} from "./viewerStore";

export function InkJointControlsPanel() {
  const gt = useGT();
  const count = useInkViewerStore((state) => state.joints.length);
  const dimensions = useInkViewerStore((state) => state.params.length);
  const open = useInkViewerStore((state) => state.controlsOpen);
  const active = useInkViewerStore(selectMotionPreview);
  const resettable = useInkViewerStore(selectJointsResettable);
  const setControlsOpen = useInkViewerStore((state) => state.setControlsOpen);
  const resetAllJoints = useInkViewerStore((state) => state.resetAllJoints);
  const resetAllParams = useInkViewerStore((state) => state.resetAllParams);
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  if (!count && !dimensions) return null;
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
              className="min-w-0 flex-1"
              data-ink-controls-toggle={active ? "active" : "idle"}
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              aria-label={active ? gt`Controls · unchecked preview` : gt`Controls`}
              onClick={() => setControlsOpen(!open)}
            />
          }
          label={
            active
              ? gt`Changes are a preview. Checks apply to the saved model.`
              : count
                ? gt`Move the model's joints by hand`
                : gt`Try the model's dimensions at other values`
          }
          side="left"
        >
          {/* Keep the header height fixed while the user drags a slider. */}
          <span className="flex w-full min-w-0 items-center gap-2">
            <span className={cn("truncate", active && "@max-[12rem]/controls:hidden")}>
              {gt`Controls`}
            </span>
            {active && (
              <span
                data-ink-motion-preview=""
                className="ms-auto truncate text-xs text-muted-foreground"
              >
                {gt`Preview`}
              </span>
            )}
            <ChevronDownIcon
              className={cn(
                "size-3.5 text-muted-foreground",
                !active && "ms-auto",
                !open && "-rotate-90",
              )}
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
                className="flex min-w-0 flex-col gap-2"
              >
                {showGroups ? (
                  <h3 className="flex items-center gap-2 text-xs font-semibold wrap-anywhere after:h-px after:flex-1 after:bg-border">
                    {title}
                  </h3>
                ) : null}
                {/* A dimension can take over a joint. Keep its place while the slider moves. */}
                {members.map((joint) => (
                  <div key={joint.id} inert={posed.has(joint.id)} className="inert:opacity-45">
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
