import { useGT } from "gt-react";
import { ArrowLeftRightIcon, PauseIcon, PlayIcon, RepeatIcon } from "lucide-react";
import { useEffect, useRef, type CSSProperties } from "react";

import { Button } from "../components/ui/button";
import { ThreadDetailsSection } from "../components/chat/ThreadDetailsSection";
import { useInkMarkupStore } from "./inkMarkupStore";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { formatMotionReadout, motionKeyStep, motionProgress, motionStep } from "./inkMotion.logic";
import { InkJointControlsPanel } from "./viewer/InkJointControlsPanel";
import { selectManualJointsActive, useInkViewerStore } from "./viewer/viewerStore";

export function InkMotionSection() {
  const gt = useGT();
  const span = useInkViewerStore((state) => state.motion.span);
  const showJoints = useInkViewerStore((state) => state.sceneVisible && state.joints.length > 0);
  const markup = useInkMarkupStore((state) => state.active);
  if (markup || (!span && !showJoints)) return null;
  return (
    <ThreadDetailsSection headingId="ink-motion-heading" title={gt`Motion`}>
      {span ? <InkMotionBar span={span} /> : null}
      {showJoints ? <InkJointControlsPanel /> : null}
    </ThreadDetailsSection>
  );
}

function InkMotionBar({ span }: { readonly span: readonly [number, number] }) {
  const gt = useGT();
  const time = useInkViewerStore((state) => state.motion.time);
  const playing = useInkViewerStore((state) => state.motion.playing);
  const mode = useInkViewerStore((state) => state.motion.mode);
  const setMotionTime = useInkViewerStore((state) => state.setMotionTime);
  const toggleMotionPlaying = useInkViewerStore((state) => state.toggleMotionPlaying);
  const toggleMotionMode = useInkViewerStore((state) => state.toggleMotionMode);
  const beginMotionScrub = useInkViewerStore((state) => state.beginMotionScrub);
  const endMotionScrub = useInkViewerStore((state) => state.endMotionScrub);
  const cancelMotionScrub = useInkViewerStore((state) => state.cancelMotionScrub);
  /** With hand controls on screen, the timeline is the model's demo routine. */
  const hasJoints = useInkViewerStore((state) => state.joints.length > 0);
  /** Playing the routine homes a hand-set pose, so the tooltip says so up front. */
  const manual = useInkViewerStore(selectManualJointsActive);

  /** Detaches the window listeners of the drag in progress, without ending its scrub. */
  const detachDragRef = useRef<(() => void) | null>(null);
  const detachDrag = () => {
    detachDragRef.current?.();
    detachDragRef.current = null;
  };

  // A drag can end outside the slider, so its end is caught on the window. A press whose release
  // never arrived carries on the same scrub rather than committing it; pointercancel aborts it.
  const beginPointerScrub = () => {
    detachDrag();
    beginMotionScrub();
    const release = () => {
      detachDrag();
      endMotionScrub();
    };
    const cancel = () => {
      detachDrag();
      cancelMotionScrub();
    };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", cancel, true);
    detachDragRef.current = () => {
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", cancel, true);
    };
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a stage closing mid-drag or mid-keypress must release the window listeners and cancel the scrub without committing it
  useEffect(
    () => () => {
      detachDragRef.current?.();
      detachDragRef.current = null;
      useInkViewerStore.getState().cancelMotionScrub();
    },
    [],
  );

  const playLabel = playing ? gt`Pause` : gt`Play`;
  const loop = mode === "loop";

  return (
    <div data-ink-motion-bar="" className="flex min-w-0 items-center gap-1.5 px-1">
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="shrink-0"
            data-ink-motion-play={playing ? "playing" : "paused"}
            aria-label={playLabel}
            aria-pressed={playing}
            onClick={toggleMotionPlaying}
          />
        }
        label={
          hasJoints
            ? playing
              ? gt`Pause demo routine (Space)`
              : manual
                ? gt`Play demo routine · resets pose (Space)`
                : gt`Play demo routine (Space)`
            : playing
              ? gt`Pause (Space)`
              : gt`Play (Space)`
        }
        side="top"
      >
        {playing ? (
          <PauseIcon className="size-3.5 fill-current text-foreground" />
        ) : (
          <PlayIcon className="size-3.5 translate-x-px fill-current text-foreground" />
        )}
      </SharedTooltipTrigger>
      <input
        type="range"
        data-ink-motion-scrubber=""
        aria-label={gt`Motion time`}
        aria-valuetext={formatMotionReadout(time, span)}
        className="ink-motion-range min-w-0 flex-1"
        min={span[0]}
        max={span[1]}
        step={motionStep(span)}
        value={time}
        style={
          {
            "--ink-motion-progress": `${(motionProgress(time, span) * 100).toFixed(3)}%`,
          } as CSSProperties
        }
        onPointerDown={beginPointerScrub}
        // Arrow and Home/End keys scrub too; each keypress commits like a released drag.
        onKeyDown={(event) => {
          if (!isScrubKey(event.key)) return;
          if (!event.repeat) beginMotionScrub();
          const step = motionKeyStep(event.key, event.shiftKey, span);
          if (step === null) return;
          event.preventDefault();
          setMotionTime(useInkViewerStore.getState().motion.time + step);
        }}
        onKeyUp={(event) => {
          if (isScrubKey(event.key)) endMotionScrub();
        }}
        onBlur={endMotionScrub}
        onChange={(event) => setMotionTime(event.currentTarget.valueAsNumber)}
      />
      <span
        data-ink-motion-readout=""
        className="shrink-0 whitespace-pre text-2xs text-muted-foreground tabular-nums"
      >
        {formatMotionReadout(time, span)}
      </span>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost-muted"
            className="shrink-0"
            data-ink-motion-mode={mode}
            aria-label={loop ? gt`Playback mode: Loop` : gt`Playback mode: Ping-pong`}
            onClick={toggleMotionMode}
          />
        }
        label={
          loop
            ? gt`Loop: restarts at the end (click for ping-pong)`
            : gt`Ping-pong: plays back and forth (click for loop)`
        }
        side="top"
      >
        {loop ? <RepeatIcon className="size-3.5" /> : <ArrowLeftRightIcon className="size-3.5" />}
      </SharedTooltipTrigger>
    </div>
  );
}

const SCRUB_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

function isScrubKey(key: string): boolean {
  return SCRUB_KEYS.has(key);
}
