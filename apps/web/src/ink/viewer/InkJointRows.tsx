import { useGT } from "gt-react";
import { PauseIcon, PlayIcon, RotateCcwIcon, RotateCwIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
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
import { useInkViewerStore } from "./viewerStore";

/**
 * Joint sliders share the motion scrubber's hairline track, filled from the start to the value,
 * or outward from zero for a drive that runs both ways.
 */
function rangeStyle(value: number, min: number, max: number, fromZero: boolean): CSSProperties {
  const { start, end } = fromZero
    ? rangeFill(value, min, max)
    : { start: 0, end: jointProgress(value, min, max) };
  return {
    "--ink-range-start": `${(start * 100).toFixed(3)}%`,
    "--ink-range-end": `${(end * 100).toFixed(3)}%`,
  } as CSSProperties;
}

/** The thumb's 10px keeps its centre 5px inside each end of the track. */
function tickStyle(progress: number): CSSProperties {
  return { left: `calc(5px + (100% - 10px) * ${progress.toFixed(4)})` };
}

/**
 * Pointer drags click onto a slider's detents (home, zero); arrow-key steps stay exact, and
 * Shift+arrow takes ten native slider steps via `stepUp`/`stepDown` so the store always matches
 * the browser's exact grid (even for fractional minima or non-dividing ranges).
 */
function useSliderInput(onCommit: (value: number) => void) {
  const draggingRef = useRef(false);
  const onPointerDown = () => {
    draggingRef.current = true;
    const end = () => {
      draggingRef.current = false;
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
    };
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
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

export function BoundedJointRow({
  joint,
  rotationLive,
}: {
  readonly joint: InkJointDescriptor;
  readonly rotationLive: boolean;
}) {
  const gt = useGT();
  const value = useInkViewerStore((state) => jointValueOf(joint, state.jointValues));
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
  const readout = formatJointValue(joint, value);
  const home = defaultValueProgress(joint);
  const reset = () => resetJoint(joint.id);
  const label = joint.label;
  const dimmed = joint.kind === "turn" && !rotationLive;

  return (
    <div data-ink-joint={joint.id} data-modified={modified ? "true" : "false"}>
      <div className="flex items-center gap-1.5">
        <JointName key={label} label={label} />
        <span
          data-ink-joint-readout=""
          className={cn(
            "shrink-0 text-right text-2xs text-muted-foreground tabular-nums select-none",
            dimmed && "opacity-60",
          )}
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
      <div className="relative flex h-5 items-center">
        {home === null ? null : (
          <span aria-hidden="true" className="ink-joint-home-tick" style={tickStyle(home)} />
        )}
        <input
          ref={sliderRef}
          type="range"
          data-ink-joint-slider=""
          aria-label={label}
          aria-valuetext={readout}
          className="ink-motion-range w-full"
          min={min}
          max={max}
          step={step}
          value={value}
          style={rangeStyle(value, min, max, false)}
          onPointerDown={drag.onPointerDown}
          onKeyDown={drag.onKeyDown}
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
  const readout = formatJointSpeed(joint, speed);
  const label = joint.label;
  /** Whether this drive's motion shows in 3D yet; a turn waits on the viewport's rotation support. */
  const live = joint.kind === "slide" || rotationLive;
  const toggleLabel = spinning ? gt`Stop ${{ label }}` : gt`Run ${{ label }}`;

  return (
    <div
      data-ink-joint={joint.id}
      data-ink-drive={spinning ? "spinning" : "stopped"}
      data-modified={modified ? "true" : "false"}
    >
      <div className="flex items-center gap-1.5">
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
        <JointName key={label} label={label} />
        {spinning && live ? (
          <RotateCwIcon
            aria-hidden="true"
            data-ink-drive-spinner=""
            className="ink-drive-spinner size-3 shrink-0 text-primary"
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
            spinning ? "text-foreground" : "text-muted-foreground",
            !live && "opacity-60",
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
      {max > min ? (
        <div className="flex h-5 items-center pl-6">
          <div className="relative flex flex-1 items-center">
            {ticks.map((tick) => (
              <span
                key={tick}
                aria-hidden="true"
                className="ink-joint-home-tick"
                style={tickStyle(tick)}
              />
            ))}
            <input
              ref={sliderRef}
              type="range"
              data-ink-drive-speed=""
              data-ink-range={min < 0 && max > 0 ? "bipolar" : undefined}
              aria-label={gt`${{ label }} speed`}
              aria-valuetext={readout}
              className="ink-motion-range w-full"
              min={min}
              max={max}
              step={step}
              value={speed}
              style={rangeStyle(speed, min, max, true)}
              onPointerDown={drag.onPointerDown}
              onKeyDown={drag.onKeyDown}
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

/** A joint's name, with its full text in a tooltip only when the drawer cuts it off (keyed on it). */
function JointName({ label }: { readonly label: string }) {
  const nameRef = useRef<HTMLSpanElement>(null);
  const [cutOff, setCutOff] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only layout knows whether the name fits the row
  useLayoutEffect(() => {
    const name = nameRef.current;
    if (!name) return;
    const measure = () => setCutOff(name.scrollWidth > name.clientWidth);
    measure();
    return observeResize(name, measure);
  }, []);
  return (
    <SharedTooltipTrigger
      render={<span ref={nameRef} className="min-w-0 flex-1 truncate text-xs text-foreground" />}
      label={label}
      side="left"
      disabled={!cutOff}
    >
      {label}
    </SharedTooltipTrigger>
  );
}

/** Keeps its slot while hidden so readouts never shift as joints leave and return home. */
function JointResetButton({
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
