import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef } from "react";

import { resolveShortcutCommand } from "../../keybindings";
import { isPreviewFocused } from "../../lib/previewFocus";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { inkJsonRequest } from "../inkApi";
import { useInkMarkupStore } from "../InkMarkupOverlay";
import {
  clampMotionTime,
  viewerKeyBlocked,
  motionSpan,
  stepMotion,
  type InkMotionSpan,
} from "../inkMotion.logic";
import { useInkSectionCutStore } from "../inkSectionCut";
import { hideParts, showAllParts, toggleIsolation } from "./viewerModes";
import { useViewerEscape } from "./useViewerEscape";
import { engineBundleKey, isChoiceControl, type InkStageRefs } from "./types";
import { isCapturingSnapshot } from "./stageFrame";
import { selectAnyJointSpinning, useInkViewerStore } from "./viewerStore";
import { driveViewportTime } from "./viewportTime";

const MAX_MOTION_FRAME_SECONDS = 0.1;
/** Bound the history if the state stream misses replies. */
const MAX_UNHEARD_TIMES = 8;

/** A seek supersedes any unsent stop. A POST already with the proxy still owns its turn. */
function acceptSeek(refs: InkStageRefs) {
  const stops = refs.motionStopsRef.current;
  if (!stops) return;
  stops.waiting = null;
  stops.unheard.length = 0;
}

/**
 * The engine's time moves the playhead, shown or not, except mid-drag and for the echo of a time
 * this tab sent. Echoes return in the order sent, so one retires every earlier one and a late one
 * never pulls the playhead back. Any other time is someone else's move, and the engine's word
 * after it stands. `span` is the range the time came with, which the playhead may not have yet.
 */
export function adoptEngineTime(refs: InkStageRefs, t: number, span: InkMotionSpan | null): void {
  const store = useInkViewerStore.getState();
  const stops = refs.motionStopsRef.current;
  const echo = stops?.unheard.indexOf(t) ?? -1;
  if (stops && echo >= 0) {
    stops.unheard.splice(0, echo + 1);
    // The pending write is last. An earlier stop can have the same time.
    if (stops.unheard.length === 0 && stops.sending?.time === t) stops.sending.echoed = true;
  } else if (!store.motion.scrubbing) {
    acceptSeek(refs);
    store.setMotionTime(t, span);
  }
}

// One time is with the engine at once and only the newest waits behind it, so the engine
// hears them in the order they were made, and a slow link never holds more than two.
function sendStop(
  motionStopsRef: InkStageRefs["motionStopsRef"],
  t: number,
  engineTime: number | undefined,
) {
  const stops = (motionStopsRef.current ??= { sending: null, waiting: null, unheard: [] });
  // After an outside seek, an outstanding write can still echo before our new stop.
  const pending = stops.sending;
  if (pending && !pending.echoed && stops.unheard.length === 0 && pending.time !== engineTime) {
    stops.unheard.push(pending.time);
  }
  // Recheck even a repeated stop after the pending write settles. It may have failed.
  if (pending) {
    stops.waiting = t;
    return;
  }
  stops.waiting = null;
  if (t === (stops.unheard.at(-1) ?? engineTime)) return;
  stops.sending = { time: t, echoed: false };
  stops.unheard.push(t);
  if (stops.unheard.length > MAX_UNHEARD_TIMES) stops.unheard.shift();
  const target = useInkViewerStore.getState().activeTarget;
  // A client timeout would leave the proxy writing this stop concurrently with the next.
  void inkJsonRequest("/api/ink/inspect", { t }, target)
    .then(
      ({ ok }) => ok,
      () => false,
    )
    .then((taken) => {
      if (motionStopsRef.current !== stops) return;
      stops.sending = null;
      if (!taken && stops.unheard.at(-1) === t) stops.unheard.pop();
      if (stops.waiting !== null) {
        // The routine can change behind Settings, where the play bar has no span.
        const { engineState } = useInkViewerStore.getState();
        const span = motionSpan(engineState, null);
        if (span) sendStop(motionStopsRef, clampMotionTime(stops.waiting, span), engineState?.t);
        else stops.waiting = null;
      }
    });
}

export interface PlaybackCommand {
  readonly key: string;
  readonly playing: boolean;
  readonly canStart?: (() => boolean) | undefined;
  readonly confirm?: ((t: number) => void) | undefined;
  readonly from: number | "start" | undefined;
}

/** Agent transport shares the user's playhead and local clock. A drag keeps ownership. */
export function applyPlaybackCommand(
  { key, playing, from, confirm, canStart }: PlaybackCommand,
  refs: InkStageRefs,
): boolean {
  const store = useInkViewerStore.getState();
  const { engineState, motion } = store;
  if (
    (canStart && !canStart()) ||
    !engineState ||
    engineBundleKey(engineState) !== key ||
    !store.sceneVisible ||
    !store.open ||
    useInkMarkupStore.getState().active ||
    !motion.span ||
    motion.scrubbing
  )
    return false;
  if (from !== undefined) acceptSeek(refs);
  refs.playbackReplyRef.current = playing && confirm ? { after: null, confirm } : null;
  store.setMotionPlaying(playing, from);
  if (!playing) confirm?.(useInkViewerStore.getState().motion.time);
  return true;
}

interface MotionControllerInput {
  readonly refs: InkStageRefs;
  readonly covered: boolean;
  readonly stageActive: boolean;
  readonly canvasVisible: boolean;
  readonly markupActive: boolean;
  /** Which model the playhead belongs to; a new one stops playback. */
  readonly motionSceneKey: string | null;
  readonly visibleMotionSpan: InkMotionSpan | null;
}

/**
 * The demo routine's playhead (`t`) and the stage's keyboard: points the playhead at the scene on
 * screen, steps it each frame while playing, mirrors it into the viewport, and owns Space and the
 * viewport keys. Escape is `useViewerEscape`'s.
 */
export function useInkMotionController({
  refs,
  covered,
  stageActive,
  canvasVisible,
  markupActive,
  motionSceneKey,
  visibleMotionSpan,
}: MotionControllerInput): void {
  const { viewportRef, loadedBundleKeyRef, motionFrameRef, motionStopsRef, playbackReplyRef } =
    refs;
  const motionPlaying = useInkViewerStore((state) => state.motion.playing);
  useViewerEscape(!covered);
  /** Ping-pong's travel direction; kept across pauses, reset with the scene. */
  const motionDirectionRef = useRef<1 | -1>(1);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const keyHandlerStateRef = useRef({ covered, stageActive, canvasVisible, keybindings });
  const motionStart = visibleMotionSpan?.[0] ?? null;
  const motionEnd = visibleMotionSpan?.[1] ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep latest stage flags readable by the persistent mount-once keyboard listener so it stays registered ahead of composer type-to-focus
  useEffect(() => {
    keyHandlerStateRef.current = { covered, stageActive, canvasVisible, keybindings };
  }, [canvasVisible, covered, keybindings, keyHandlerStateRef, stageActive]);

  // Mounted once at root so stage shortcuts run before ChatView's type-to-focus listener.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- global keyboard shortcuts for the 3D viewer
  useEffect(() => {
    let spaceClaimed = false;
    const onKeyDown = (event: KeyboardEvent) => {
      const {
        covered: isCovered,
        stageActive: isStageActive,
        canvasVisible: isCanvasVisible,
        keybindings: bindings,
      } = keyHandlerStateRef.current;
      if (isCovered) return;
      // Some macOS utilities intercept Command-period before the app sees it.
      const alternate =
        event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.altKey &&
        event.key === "." &&
        navigator.platform.startsWith("Mac");
      const toggleStage =
        alternate ||
        resolveShortcutCommand(event, bindings, {
          matchCommand: (command) => command === "viewer.toggle",
          readContext: () => ({
            terminalFocus: isTerminalFocused(),
            previewFocus: isPreviewFocused(),
          }),
        }) === "viewer.toggle";
      if ((!toggleStage && !isStageActive) || viewerKeyBlocked(event, toggleStage)) return;
      if (toggleStage) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) useInkViewerStore.getState().toggle();
        return;
      }
      const markup = useInkMarkupStore.getState();
      if (event.metaKey || event.ctrlKey || event.altKey) {
        if (!markup.active || !isCanvasVisible || event.altKey) return;
        const key = event.key.toLowerCase();
        const redo =
          (key === "z" && event.shiftKey) || (key === "y" && event.ctrlKey && !event.shiftKey);
        if (!redo && key !== "z") return;
        event.preventDefault();
        event.stopPropagation();
        if (redo) markup.redo();
        else markup.undo();
        return;
      }
      if (event.key === " " && !event.shiftKey) {
        const store = useInkViewerStore.getState();
        const spinning = selectAnyJointSpinning(store);
        if (
          (markup.active && isCanvasVisible) ||
          (!store.motion.span && !spinning) ||
          isChoiceControl(event.target)
        ) {
          return;
        }
        // Space plays the stage even over a focused stage button, so the button must not click.
        event.preventDefault();
        event.stopImmediatePropagation();
        spaceClaimed = true;
        if (event.repeat) return;
        // Running drives stop where they are first; playing the routine would home the whole pose.
        if (spinning) store.pauseJointSpins();
        else store.toggleMotionPlaying();
        return;
      }
      // Letter keys never act from a control that reads keys itself: an input, the scrubber, or a
      // menu, list, tab or radio group's typeahead. A plain button (the viewer's own tools, a
      // project just picked in the sidebar) keeps them, so a click never leaves the keys dead.
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(
          "input, [role='menuitem'], [role='option'], [role='tab'], [role='slider'], [role='radio'], [role='combobox'], [role='gridcell'], [role='treeitem']",
        )
      ) {
        return;
      }
      // A held key acts once.
      if (event.repeat) return;
      const viewport = viewportRef.current;
      if (!viewport) return;
      const key = event.key.toLowerCase();
      // The tools act only while their buttons are on screen, with the model drawn under them.
      const toolsShown = isCanvasVisible && useInkViewerStore.getState().sceneVisible;
      const act = (run: () => void) => {
        event.preventDefault();
        event.stopPropagation();
        run();
      };
      // Shift+X is Section cut's key in other CAD tools, and does just what X does here.
      if (event.shiftKey && key !== "x") {
        // Pairing a SpaceMouse is rare, so it takes Shift.
        if (key === "m") act(() => void viewport.connectSpaceMouse());
        else if (key === "h" || key === "a")
          act(() => {
            if (markup.active || !toolsShown) return;
            if (key === "a") showAllParts();
            else hideParts(viewport.player, useInkViewerStore.getState().selectedParts);
          });
        return;
      }
      // Marks belong to the view they were drawn on. These keys would move it or change the model
      // under them, and drop the marks for good, so they wait until drawing ends.
      if (markup.active && isCanvasVisible && "hrfpexi".includes(key)) act(() => undefined);
      // H and R go home; F frames the selected part, or the whole model, the way CAD tools do.
      else if (key === "h" || key === "r")
        act(() => useInkViewerStore.getState().actions.resetView());
      else if (key === "f") act(() => useInkViewerStore.getState().actions.frameSelection());
      else if (key === "p" && toolsShown)
        act(() => useInkViewerStore.getState().toggleProjection());
      else if (key === "s") act(() => viewport.cycleStudio());
      else if (key === "e" && toolsShown) act(() => useInkViewerStore.getState().toggleExplode());
      else if (key === "i" && toolsShown) act(toggleIsolation);
      else if (key === "x" && toolsShown) act(() => useInkSectionCutStore.getState().toggle());
    };
    // A button activates on Space's keyup, so the keyup of a claimed Space is swallowed too.
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== " " || !spaceClaimed) return;
      spaceClaimed = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [keyHandlerStateRef, viewportRef]);

  // A new model or project starts stopped at the engine's time. The same model keeps its playhead
  // while hidden and through an edit to how long it runs.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- points the shared motion playhead at the scene on screen
  useEffect(() => {
    const store = useInkViewerStore.getState();
    const span: InkMotionSpan | null =
      motionStart !== null && motionEnd !== null ? [motionStart, motionEnd] : null;
    // A geometry sweep borrows the engine's timeline for a moment. The routine's playhead keeps
    // its range and place meanwhile, so the play bar neither vanishes nor tells the engine a stop.
    if (
      span === null &&
      (store.engineState?.sweep || store.engineState?.shownSweep) &&
      store.motion.sceneKey === motionSceneKey
    )
      return;
    store.setMotionScene(motionSceneKey, span, store.engineState?.t);
    if (store.motion.sceneKey !== motionSceneKey) motionDirectionRef.current = 1;
  }, [motionSceneKey, motionStart, motionEnd]);

  // Leaving the 3D viewer (closing it, or a modal covering it) or entering drawing mode pauses
  // playback (syncing engine time) and drives, so nothing animates behind a cover. A covered or
  // unloaded scene has already lost its span, which stops and syncs its playhead the same way.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pauses stage playback and joint drives when the stage is hidden or markup mode starts
  useEffect(() => {
    if (stageActive && !covered && !markupActive) return;
    const store = useInkViewerStore.getState();
    store.setMotionPlaying(false);
    store.pauseJointSpins();
  }, [covered, markupActive, stageActive]);

  // The playhead is the single source of time: mirror it into the viewport, and tell the engine
  // where it stopped on a pause or a finished scrub (never per frame), so `viewer_snapshot` agrees.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the motion playhead into the imperative WebGPU viewport
  useEffect(() => {
    const unsubscribe = useInkViewerStore.subscribe((next, prev) => {
      const motion = next.motion;
      const before = prev.motion;
      if (motion === before) return;
      if (!motion.playing || motion.sceneKey !== before.sceneKey || motion.scrubbing)
        playbackReplyRef.current = null;
      const viewport = viewportRef.current;
      // An inspection temporarily borrows the viewport. Its cleanup restores
      // the latest playhead, including ticks that happened during capture.
      if (motion.time !== before.time && viewport)
        driveViewportTime(viewport, refs.loadedBundleKeyRef?.current ?? null);
      if (motion.sceneKey !== before.sceneKey) {
        // Times told about another scene are not this one's to send or to take for an echo.
        motionStopsRef.current = null;
      } else if (motion.sceneKey !== null && motion.timeCommitSeq !== before.timeCommitSeq) {
        sendStop(motionStopsRef, motion.time, next.engineState?.t);
      }
    });
    return () => {
      motionStopsRef.current = null;
      unsubscribe();
    };
  }, [motionStopsRef, viewportRef, playbackReplyRef, refs]);

  // Advance before the viewport plans its frame so it draws the pose the scrubber shows.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to the viewport's frame clock while playing
  useEffect(() => {
    if (!motionPlaying) return;
    viewportRef.current?.setPlaying(false);
    let last: number | null = null;
    motionFrameRef.current = (now) => {
      const store = useInkViewerStore.getState();
      const { span, playing, time, mode } = store.motion;
      if (!playing || !span) return;
      // The engine tells of the motion before the scene that has it is on screen.
      const shown = viewportRef.current?.player.getManifest?.();
      const waits =
        shown?.motion === null &&
        store.engineState !== null &&
        loadedBundleKeyRef.current !== engineBundleKey(store.engineState);
      if (store.motionWaits !== waits) store.setMotionWaits(waits);
      if (waits) {
        last = null;
        return;
      }
      // A background tab stops frames; resume where it left off instead of jumping ahead.
      const dt = last === null ? 0 : Math.min((now - last) / 1000, MAX_MOTION_FRAME_SECONDS);
      last = now;
      const next = stepMotion({ t: time, direction: motionDirectionRef.current }, dt, span, mode);
      motionDirectionRef.current = next.direction;
      store.setMotionTime(next.t);
      const viewport = viewportRef.current;
      const pending = playbackReplyRef.current;
      if (pending && viewport && !isCapturingSnapshot(viewport)) {
        // A frame in flight before Restart can finish after the new clock starts.
        // Only a draw begun after our first advancing tick can confirm this command.
        if (pending.after === null && next.t !== time) pending.after = performance.now();
        const drawn = viewport.player.presentedFrame;
        if (
          pending.after !== null &&
          drawn &&
          drawn.startedAt > pending.after &&
          drawn.time >= span[0] &&
          drawn.time <= span[1]
        ) {
          playbackReplyRef.current = null;
          pending.confirm(drawn.time);
        }
      }
    };
    return () => {
      motionFrameRef.current = null;
      useInkViewerStore.getState().setMotionWaits(false);
    };
  }, [motionPlaying, motionFrameRef, viewportRef, loadedBundleKeyRef, playbackReplyRef]);
}
