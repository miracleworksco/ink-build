import { useGT } from "gt-react";
import { PauseIcon, PlayIcon, RotateCcwIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { INK_INSET_FOCUS_RING } from "../inkFocus";
import {
  defaultValueProgress,
  driveReadoutMinCh,
  driveSpeedTicks,
  formatJointSpeed,
  formatJointValue,
  isJointModified,
  jointDetents,
  jointProgress,
  jointReadoutMinCh,
  jointSliderStep,
  jointSpeedOf,
  jointSpeedStep,
  jointValueOf,
  rangeFill,
  snapJointDragValue,
} from "./inkJoints.logic";
import type { InkJointDescriptor } from "./types";
import { selectJointLed, useInkViewerStore } from "./viewerStore";

export const sliderClassName = `ink-motion-range min-w-0 w-full rounded-sm ${INK_INSET_FOCUS_RING}`;

/**
 * Joint sliders share the motion scrubber's hairline track, filled from the start to the value,
 * or outward from zero for a drive that runs both ways.
 */
export function rangeStyle(
  value: number,
  min: number,
  max: number,
  fromZero: boolean,
): CSSProperties {
  const { start, end } = fromZero
    ? rangeFill(value, min, max)
    : { start: 0, end: jointProgress(value, min, max) };
  return {
    "--ink-range-start": `${(start * 100).toFixed(3)}%`,
    "--ink-range-end": `${(end * 100).toFixed(3)}%`,
  } as CSSProperties;
}

/** The thumb's 10px keeps its centre 5px inside each end of the track. */
export function tickStyle(progress: number): CSSProperties {
  return { left: `calc(5px + (100% - 10px) * ${progress.toFixed(4)})` };
}

/**
 * What a slider's owner hears as a pointer grabs it, lets go, or loses the drag. `grab` answers
 * with the gesture it began (or null when another holds it), which `release` and `cancel` end.
 */
export interface SliderDragHandlers {
  readonly grab: () => number | null;
  readonly release: (gesture: number) => void;
  readonly cancel: (gesture: number) => void;
}

/**
 * Pointer drags snap to detents; Shift+arrow takes ten native steps (`stepUp`/`stepDown`) so the
 * store matches the browser's grid. A drag belongs to the pointer that began it, and a slider
 * leaving the screen mid-drag cancels it and stops listening.
 */
export function useSliderInput(onCommit: (value: number) => void, handlers?: SliderDragHandlers) {
  const draggingRef = useRef(false);
  /** Ends the drag in progress: cancelled, or let go. */
  const endRef = useRef<((cancelled: boolean) => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a drag outliving its slider (a scene switch, the drawer closing) must not keep window listeners
  useEffect(() => () => endRef.current?.(true), []);
  const onPointerDown = (event: Pick<PointerEvent, "pointerId">) => {
    // A second pointer while one drags: the first keeps the drag.
    if (endRef.current) return;
    const pointerId = event.pointerId;
    draggingRef.current = true;
    const gesture = handlers ? handlers.grab() : null;
    const finish = (up: PointerEvent) => {
      if (up.pointerId === pointerId) end(up.type === "pointercancel");
    };
    const end = (cancelled: boolean) => {
      if (endRef.current !== end) return;
      endRef.current = null;
      draggingRef.current = false;
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
      if (gesture === null) return;
      if (cancelled) handlers?.cancel(gesture);
      else handlers?.release(gesture);
    };
    endRef.current = end;
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", finish, true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    draggingRef.current = false;
    if (!event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
    const direction =
      event.key === "ArrowRight" || event.key === "ArrowUp"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowDown"
          ? -1
          : 0;
    if (direction === 0) return;
    event.preventDefault();
    const input = event.currentTarget;
    if (direction > 0) input.stepUp(10);
    else input.stepDown(10);
    if (Number.isFinite(input.valueAsNumber)) onCommit(input.valueAsNumber);
  };
  return { draggingRef, onPointerDown, onKeyDown };
}

/**
 * A slider the routine moves is taken by any click or arrow key, one that leaves its value as it
 * was too: no change event tells of that.
 */
function takenFromRoutine(led: boolean) {
  if (!led) return {};
  const { restMotion } = useInkViewerStore.getState();
  return {
    onClick: restMotion,
    onKeyUp: (event: KeyboardEvent) => {
      if (/^(Arrow|Home|End|Page)/.test(event.key)) restMotion();
    },
  };
}

export function BoundedJointRow({ joint }: { readonly joint: InkJointDescriptor }) {
  const gt = useGT();
  const value = useInkViewerStore((state) => jointValueOf(joint, state.jointValues));
  const led = useInkViewerStore((state) => selectJointLed(state, joint));
  const setJointValue = useInkViewerStore((state) => state.setJointValue);
  const resetJoint = useInkViewerStore((state) => state.resetJoint);
  const sliderRef = useRef<HTMLInputElement>(null);
  const [lo, hi] = joint.limits ?? [joint.defaultValue, joint.defaultValue];
  const min = Math.min(lo, hi);
  const max = Math.max(lo, hi);
  const step = jointSliderStep(joint);
  const drag = useSliderInput((next) => setJointValue(joint.id, next));
  const detents = jointDetents(joint.defaultValue, min, max);
  const readoutMinCh = jointReadoutMinCh(joint);
  const modified = isJointModified(joint, value, false);
  const readout = led ? gt`Routine` : formatJointValue(joint, value);
  const home = defaultValueProgress(joint);
  const reset = () => resetJoint(joint.id);
  const label = joint.label;

  return (
    <div data-ink-joint={joint.id} data-modified={modified ? "true" : "false"}>
      <div className="flex flex-wrap items-center gap-x-1.5">
        <span className="min-w-0 grow text-xs wrap-break-word text-foreground">{label}</span>
        <div className="ms-auto flex items-center gap-1.5">
          <span
            data-ink-joint-readout=""
            className="shrink-0 text-right text-2xs text-foreground/75 tabular-nums select-none"
            style={{ minWidth: `${readoutMinCh}ch` }}
            onDoubleClick={reset}
          >
            {readout}
          </span>
          <JointResetButton
            visible={modified}
            label={gt`Reset ${{ label }}`}
            onReset={() => {
              // The button hides once the joint is home, so focus moves to its slider first.
              sliderRef.current?.focus();
              reset();
            }}
          />
        </div>
      </div>
      <div className="relative flex h-6 items-center">
        {home === null ? null : (
          <span
            aria-hidden="true"
            className="ink-joint-home-tick bg-foreground/75!"
            style={tickStyle(home)}
          />
        )}
        <input
          ref={sliderRef}
          type="range"
          data-ink-joint-slider=""
          data-ink-led={led ? "" : undefined}
          aria-label={label}
          aria-valuetext={led ? gt`Moved by the routine` : readout}
          className={sliderClassName}
          min={min}
          max={max}
          step={step}
          value={value}
          style={rangeStyle(value, min, max, false)}
          onPointerDown={drag.onPointerDown}
          onKeyDown={drag.onKeyDown}
          {...takenFromRoutine(led)}
          onChange={(event) => {
            const next = event.currentTarget.valueAsNumber;
            setJointValue(
              joint.id,
              drag.draggingRef.current ? snapJointDragValue(next, min, max, detents) : next,
            );
          }}
          onDoubleClick={reset}
        />
      </div>
    </div>
  );
}

export function DriveRow({
  joint,
  rotationLive,
}: {
  readonly joint: InkJointDescriptor;
  readonly rotationLive: boolean;
}) {
  const gt = useGT();
  const spinning = useInkViewerStore((state) => Boolean(state.jointSpins[joint.id]));
  const led = useInkViewerStore((state) => selectJointLed(state, joint));
  const speed = useInkViewerStore((state) => jointSpeedOf(joint, state.jointSpeeds));
  // A running drive's position changes every frame; the row reads only whether it left home.
  const modified = useInkViewerStore((state) =>
    isJointModified(
      joint,
      jointValueOf(joint, state.jointValues),
      Boolean(state.jointSpins[joint.id]),
      jointSpeedOf(joint, state.jointSpeeds),
    ),
  );
  const toggleJointSpin = useInkViewerStore((state) => state.toggleJointSpin);
  const setJointSpeed = useInkViewerStore((state) => state.setJointSpeed);
  const resetJoint = useInkViewerStore((state) => state.resetJoint);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  const [lo, hi] = joint.speedLimits ?? [speed, speed];
  const min = Math.min(lo, hi);
  const max = Math.max(lo, hi);
  const step = jointSpeedStep(joint);
  const drag = useSliderInput((next) => setJointSpeed(joint.id, next));
  const detents = jointDetents(joint.defaultSpeed, min, max);
  const ticks = driveSpeedTicks(joint);
  const readoutMinCh = driveReadoutMinCh(joint);
  const readout = led ? gt`Routine` : formatJointSpeed(joint, speed);
  const label = joint.label;
  /** Whether this drive's motion shows in 3D yet; a turn waits on the viewport's rotation support. */
  const live = joint.kind === "slide" || rotationLive;
  const toggleLabel = spinning ? gt`Stop ${{ label }}` : gt`Run ${{ label }}`;

  return (
    <div
      data-ink-joint={joint.id}
      className="relative"
      data-ink-drive={spinning ? "spinning" : "stopped"}
      data-modified={modified ? "true" : "false"}
    >
      <div className="flex flex-wrap items-center gap-x-1.5">
        <div className="flex min-w-0 grow items-center gap-1.5">
          <SharedTooltipTrigger
            render={
              <Button
                ref={toggleRef}
                type="button"
                size="icon-xs"
                variant="ghost"
                className="-ml-1"
                data-pressed={spinning ? "" : undefined}
                aria-label={toggleLabel}
                data-ink-drive-toggle=""
                onClick={() => toggleJointSpin(joint.id)}
              />
            }
            label={toggleLabel}
            side="left"
          >
            {spinning ? (
              <PauseIcon className="size-3 fill-current text-primary" />
            ) : (
              <PlayIcon className="size-3 translate-x-px fill-current text-foreground" />
            )}
          </SharedTooltipTrigger>
          <span className="min-w-0 grow text-xs wrap-break-word text-foreground">{label}</span>
        </div>
        <div className="ms-auto flex items-center gap-1.5">
          {spinning && live ? (
            <RotateCwIcon
              aria-hidden="true"
              data-ink-drive-spinner=""
              className={cn(
                "ink-drive-spinner size-3 shrink-0 text-primary",
                max > min && "absolute bottom-1.5 left-0.5",
              )}
              style={{
                animationDirection: speed < 0 ? "reverse" : "normal",
                animationPlayState: Math.abs(speed) < 1e-4 ? "paused" : "running",
              }}
            />
          ) : null}
          <span
            data-ink-joint-readout=""
            className={cn(
              "shrink-0 text-right text-2xs tabular-nums select-none",
              spinning ? "text-foreground" : "text-foreground/75",
            )}
            style={{ minWidth: `${readoutMinCh}ch` }}
          >
            {readout}
          </span>
          <JointResetButton
            visible={modified}
            label={gt`Reset ${{ label }}`}
            onReset={() => {
              // The button hides once the drive is home, so focus moves to its speed or toggle first.
              (sliderRef.current ?? toggleRef.current)?.focus();
              resetJoint(joint.id);
            }}
          />
        </div>
      </div>
      {max > min ? (
        <div className="flex h-6 items-center pl-6">
          <div className="relative flex min-w-0 flex-1 items-center">
            {ticks.map((tick) => (
              <span
                key={tick}
                aria-hidden="true"
                className="ink-joint-home-tick bg-foreground/75!"
                style={tickStyle(tick)}
              />
            ))}
            <input
              ref={sliderRef}
              type="range"
              data-ink-drive-speed=""
              data-ink-range={min < 0 && max > 0 ? "bipolar" : undefined}
              data-ink-led={led ? "" : undefined}
              aria-label={gt`${{ label }} speed`}
              aria-valuetext={led ? gt`Moved by the routine` : readout}
              className={sliderClassName}
              min={min}
              max={max}
              step={step}
              value={speed}
              style={rangeStyle(speed, min, max, true)}
              onPointerDown={drag.onPointerDown}
              onKeyDown={drag.onKeyDown}
              {...takenFromRoutine(led)}
              onChange={(event) => {
                const next = event.currentTarget.valueAsNumber;
                setJointSpeed(
                  joint.id,
                  drag.draggingRef.current ? snapJointDragValue(next, min, max, detents) : next,
                );
              }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Keeps its slot while hidden so readouts never shift as joints leave and return home. */
export function JointResetButton({
  visible,
  label,
  onReset,
}: {
  readonly visible: boolean;
  readonly label: string;
  readonly onReset: () => void;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          className={cn("-mr-1", !visible && "invisible")}
          aria-label={label}
          aria-hidden={!visible}
          tabIndex={visible ? 0 : -1}
          data-ink-joint-reset=""
          onClick={onReset}
        />
      }
      label={gt`Reset (or double-click)`}
      side="top"
      disabled={!visible}
    >
      <RotateCcwIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}
