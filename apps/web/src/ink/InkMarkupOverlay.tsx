import { part as gtPart, plural, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  FocusIcon,
  PaperclipIcon,
  PenLineIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Toggle } from "../components/ui/toggle";
import { observeResize } from "../lib/observeResize";
import { cn, isMacPlatform } from "../lib/utils";
import {
  extendMarkupStroke,
  renderMarkupStrokes,
  shortPartName,
  toMarkupCoord,
  type MarkupPoint,
  type MarkupStroke,
  type MarkupTool,
} from "./inkMarkup.logic";
import { attachInkMarkup, clearMarksWithUndoToast } from "./inkMarkupCapture";
import { useInkMarkupStore } from "./inkMarkupStore";
import { SectionCutIcon } from "./InkSectionCutBar";
import { useInkSectionCutStore } from "./inkSectionCut";
import { useInkTopbarSlot } from "./viewer/inkTopbarSlot";
import { readViewportCameraPose } from "./viewer/types";
import { INK_INSET_FOCUS_RING } from "./inkFocus";

export { useInkMarkupStore };

interface DraftStroke {
  readonly pointerId: number;
  readonly tool: MarkupTool;
  readonly points: MarkupPoint[];
}

function paintMarkupCanvas(
  canvas: HTMLCanvasElement | null,
  strokes: readonly MarkupStroke[],
  draft: DraftStroke | null,
): void {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  const dpr = canvas.clientHeight > 0 ? canvas.height / canvas.clientHeight : 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const all = draft ? [...strokes, { tool: draft.tool, points: draft.points }] : strokes;
  renderMarkupStrokes(ctx, all, canvas.clientWidth, canvas.clientHeight);
}

function eventPoint(canvas: HTMLCanvasElement, clientX: number, clientY: number) {
  const rect = canvas.getBoundingClientRect();
  return toMarkupCoord(clientX - rect.left, clientY - rect.top, rect.width, rect.height);
}

/**
 * Transparent markup surface over the WebGPU canvas, in the stage's z-0 layer so the composer, mic
 * and toolbars stay clickable above it. Interactive while drawing; otherwise a read-only view of
 * kept strokes that lets the pointer through, so orbiting (which clears them) still works.
 */
export function InkMarkupCanvas({ interactive }: { readonly interactive: boolean }) {
  const strokes = useInkMarkupStore((state) => state.strokes);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draftRef = useRef<DraftStroke | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sizes the 2D canvas backing store to its box at device pixel ratio
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
      paintMarkupCanvas(canvas, useInkMarkupStore.getState().strokes, draftRef.current);
    };
    resize();
    return observeResize(canvas, resize);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- repaints the imperative 2D canvas when strokes change; leaving drawing mode mid-stroke drops the draft
  useEffect(() => {
    if (!interactive) draftRef.current = null;
    paintMarkupCanvas(canvasRef.current, strokes, draftRef.current);
  }, [interactive, strokes]);

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const canvas = event.currentTarget;
    const pt = eventPoint(canvas, event.clientX, event.clientY);
    if (!pt) return;
    // Suppresses the compat mousedown, so a focused composer keeps focus while you draw.
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    draftRef.current = {
      pointerId: event.pointerId,
      tool: useInkMarkupStore.getState().tool,
      points: [pt],
    };
    paintMarkupCanvas(canvas, useInkMarkupStore.getState().strokes, draftRef.current);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const draft = draftRef.current;
    if (!draft || draft.pointerId !== event.pointerId) return;
    const canvas = event.currentTarget;
    const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
    let changed = false;
    for (const sample of samples.length > 0 ? samples : [event.nativeEvent]) {
      const pt = eventPoint(canvas, sample.clientX, sample.clientY);
      if (pt && extendMarkupStroke(draft.tool, draft.points, pt)) changed = true;
    }
    if (changed) paintMarkupCanvas(canvas, useInkMarkupStore.getState().strokes, draft);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const draft = draftRef.current;
    if (!draft || draft.pointerId !== event.pointerId) return;
    draftRef.current = null;
    const store = useInkMarkupStore.getState();
    const pose = readViewportCameraPose(store.stageSource()?.viewport);
    store.addStroke({ tool: draft.tool, points: draft.points }, pose);
  };

  const onPointerCancel = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (draftRef.current?.pointerId !== event.pointerId) return;
    draftRef.current = null;
    paintMarkupCanvas(event.currentTarget, useInkMarkupStore.getState().strokes, null);
  };

  return (
    <canvas
      ref={canvasRef}
      aria-hidden={interactive ? undefined : "true"}
      data-ink-markup-canvas={interactive ? "" : undefined}
      className={cn(
        "absolute inset-0 h-full w-full",
        interactive ? "cursor-crosshair touch-none" : "pointer-events-none",
      )}
      onPointerDown={interactive ? onPointerDown : undefined}
      onPointerMove={interactive ? onPointerMove : undefined}
      onPointerUp={interactive ? onPointerUp : undefined}
      onPointerCancel={interactive ? onPointerCancel : undefined}
    />
  );
}

export interface InkMarkupControlsProps {
  /** The live model is on screen: stage open, not covered, scene visible. */
  readonly visible: boolean;
  readonly selectedPart: string | null;
  readonly onAskAboutPart: (part: string) => void;
  readonly onClearSelection: () => void;
  readonly onFrameSelection: () => void;
}

/**
 * The viewer's tools: Annotate (the redline toolbar while drawing) and Section cut. They sit in
 * the top bar beside the panel toggles, styled like them, when the bar offers its slot, and
 * otherwise float as a glass group in the top lane. The marks and selected-part pills always stay
 * in the lane, under any stage banner.
 */
export function InkMarkupControls({
  visible,
  selectedPart,
  onAskAboutPart,
  onClearSelection,
  onFrameSelection,
}: InkMarkupControlsProps) {
  const gt = useGT();
  const active = useInkMarkupStore((state) => state.active);
  const tool = useInkMarkupStore((state) => state.tool);
  const count = useInkMarkupStore((state) => state.strokes.length);
  const canUndo = useInkMarkupStore((state) => state.history.length > 0);
  const compositing = useInkMarkupStore((state) => state.compositing);
  const sectionCut = useInkSectionCutStore((state) => state.active);
  const slot = useInkTopbarSlot();
  const rootRef = useRef<HTMLDivElement>(null);
  const annotateRef = useRef<HTMLButtonElement>(null);
  /** Set as the toolbar or the idle controls leave with focus inside, so focus follows the swap. */
  const focusHandoffRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus across the Annotate/toolbar swap so it never drops to the page body
  useLayoutEffect(() => {
    const handoff = focusHandoffRef.current;
    focusHandoffRef.current = false;
    if (!handoff || !visible) return;
    const target = active
      ? rootRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
      : annotateRef.current;
    target?.focus();
  }, [active, visible]);

  if (!visible) return null;

  const store = useInkMarkupStore.getState;
  const undoShortcut =
    typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "⌘Z" : "Ctrl+Z";
  const countLabel = gt`${plural(
    { count },
    { one: gtPart`${{ count }} mark`, other: gtPart`${{ count }} marks` },
  )}`;
  const attach = () => void attachInkMarkup(selectedPart);
  const tools = [
    ["draw", gt({ context: "markup tool, freehand pen" })`Draw`, PenLineIcon],
    ["arrow", gt({ context: "markup tool, draws an arrow" })`Arrow`, ArrowUpRightIcon],
  ] as const;
  // Arrow keys move through the tools the way a radio group does; Tab leaves the group.
  const onToolKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (delta === 0) return;
    event.preventDefault();
    const index = tools.findIndex(([value]) => value === tool);
    const next = tools[(index + delta + tools.length) % tools.length]?.[0] ?? tool;
    store().setTool(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-ink-markup-tool="${next}"]`)?.focus();
  };

  // In the top bar the tools sit bare on the bar's glass, like the panel toggles beside them; on
  // their own they float as one glass group.
  const groupClass = "pointer-events-auto flex items-center gap-1";
  const primary = active ? (
    <FocusHandoffGroup
      key="toolbar"
      handoffRef={focusHandoffRef}
      data-ink-markup-toolbar=""
      className={groupClass}
    >
      <span
        role="status"
        aria-label={gt`Redline markup on`}
        className="flex items-center gap-1.5 px-2 text-xs text-muted-foreground tabular-nums"
      >
        <span aria-hidden="true" className="size-2 rounded-full bg-destructive" />
        {count > 0 ? (
          <span className="group-data-[compact=true]/ink-topbar:sr-only">{countLabel}</span>
        ) : null}
      </span>
      <div
        role="radiogroup"
        aria-label={gt`Markup tool`}
        className="flex items-center gap-0.5 rounded-lg bg-input/40 p-0.5"
        onKeyDown={onToolKeyDown}
      >
        {tools.map(([value, label, Icon]) => (
          <SharedTooltipTrigger
            key={value}
            render={
              <button
                type="button"
                role="radio"
                aria-checked={tool === value}
                aria-label={label}
                tabIndex={tool === value ? 0 : -1}
                data-ink-markup-tool={value}
                onClick={() => store().setTool(value)}
                className={cn(
                  INK_INSET_FOCUS_RING,
                  "inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors focus-visible:ring-offset-1 focus-visible:ring-offset-background sm:size-6 [&_svg]:size-3.5",
                  tool === value
                    ? "bg-background text-foreground shadow-xs/10 dark:bg-input/72"
                    : "text-muted-foreground hover:bg-background/55 hover:text-foreground dark:hover:bg-input/32",
                )}
              />
            }
            label={label}
            side="bottom"
          >
            <Icon />
          </SharedTooltipTrigger>
        ))}
      </div>
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Undo`}
            disabled={!canUndo}
            onClick={() => store().undo()}
          />
        }
        label={gt`Undo (${{ shortcut: undoShortcut }})`}
        side="bottom"
      >
        <Undo2Icon />
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost-destructive"
            size="icon-sm"
            aria-label={gt`Clear marks`}
            disabled={count === 0}
            onClick={() => store().clearStrokes()}
          />
        }
        label={gt`Clear marks`}
        side="bottom"
      >
        <Trash2Icon />
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <Button
            variant={count > 0 ? "default" : "ghost"}
            size="sm"
            data-ink-markup-attach=""
            disabled={count === 0 || compositing}
            onClick={attach}
          />
        }
        label={gt`Attach the marked-up view to your message`}
        side="bottom"
      >
        <PaperclipIcon />
        {/* A narrow top bar keeps the icon; the label stays the button's name. */}
        <span className="group-data-[compact=true]/ink-topbar:sr-only">
          {gt({ context: "verb, attaches markup to a chat message" })`Attach`}
        </span>
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Exit drawing`}
            data-ink-markup-done=""
            onClick={() => store().setActive(false)}
          />
        }
        label={gt`Exit drawing (Esc)`}
        side="bottom"
      >
        <XIcon />
      </SharedTooltipTrigger>
    </FocusHandoffGroup>
  ) : (
    <FocusHandoffGroup key="idle" handoffRef={focusHandoffRef} className={groupClass}>
      <SharedTooltipTrigger
        render={
          <Toggle
            ref={annotateRef}
            variant="ghost"
            size="sm"
            className="shrink-0"
            pressed={false}
            aria-label={gt({ context: "button, starts drawing in the viewer" })`Annotate`}
            data-ink-markup-toggle="idle"
            onPressedChange={() => store().setActive(true)}
          />
        }
        label={gt`Annotate 3D viewer (${{ shortcut: "A" }})`}
        side="bottom"
      >
        <PenLineIcon className="size-4" />
      </SharedTooltipTrigger>
    </FocusHandoffGroup>
  );
  const extras =
    !active && (count > 0 || selectedPart) ? (
      <FocusHandoffGroup
        key="extras"
        handoffRef={focusHandoffRef}
        className="pointer-events-auto flex min-w-0 flex-wrap items-center justify-center gap-1.5"
      >
        {count > 0 ? (
          <div className="surface-glass flex items-center gap-0.5 rounded-full border border-border/60 py-0.5 pr-0.5 pl-2.5 shadow-sm">
            <span className="mr-1 text-xs text-muted-foreground tabular-nums">{countLabel}</span>
            <Button
              variant="ghost"
              size="xs-pill"
              disabled={compositing}
              onClick={attach}
              data-ink-markup-attach=""
            >
              <PaperclipIcon />
              {gt({ context: "verb, attaches markup to a chat message" })`Attach`}
            </Button>
            <Button variant="ghost" size="xs-pill" onClick={() => store().setActive(true)}>
              {gt({ context: "verb, resumes drawing markup" })`Edit`}
            </Button>
            <Button
              variant="ghost-destructive"
              size="xs-pill"
              onClick={() => {
                // The pill leaves with the marks, so focus moves to Annotate first.
                annotateRef.current?.focus();
                clearMarksWithUndoToast();
              }}
            >
              {gt({ context: "verb, removes markup strokes" })`Clear`}
            </Button>
          </div>
        ) : null}
        {selectedPart ? (
          <div
            data-ink-selected-part-pill=""
            className="surface-glass flex min-w-0 items-center gap-0.5 rounded-full border border-border/60 p-0.5 shadow-sm"
          >
            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="xs-pill"
                  aria-label={gt`Mention ${{ part: selectedPart }} in chat`}
                  onClick={() => onAskAboutPart(selectedPart)}
                />
              }
              label={selectedPart}
              side="bottom"
            >
              <span className="max-w-48 truncate">{shortPartName(selectedPart)}</span>
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs-pill"
                  aria-label={gt`Frame ${{ part: shortPartName(selectedPart) }}`}
                  data-ink-frame-selection=""
                  onClick={onFrameSelection}
                />
              }
              label={gt`Frame in view (${{ shortcut: "F" }})`}
              side="bottom"
            >
              <FocusIcon />
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs-pill"
                  aria-label={gt`Clear selection`}
                  onClick={onClearSelection}
                />
              }
              label={gt`Clear selection`}
              side="bottom"
            >
              <XIcon />
            </SharedTooltipTrigger>
          </div>
        ) : null}
      </FocusHandoffGroup>
    ) : null;
  const sectionToggle = (
    <SharedTooltipTrigger
      render={
        <Toggle
          variant="ghost"
          size="sm"
          className="shrink-0"
          pressed={sectionCut}
          aria-label={gt`Section cut`}
          data-ink-section-cut-toggle=""
          onPressedChange={() => useInkSectionCutStore.getState().toggle()}
        />
      }
      label={
        sectionCut
          ? gt`Close section cut (${{ shortcut: "X" }})`
          : gt`Section cut (${{ shortcut: "X" }})`
      }
      side="bottom"
    >
      <SectionCutIcon className="size-4" />
    </SharedTooltipTrigger>
  );
  const primaryBox = (
    <div
      ref={rootRef}
      data-ink-markup-primary=""
      className={cn(
        "pointer-events-auto flex items-center gap-1 [-webkit-app-region:no-drag]",
        !slot && "surface-glass rounded-xl border border-border/60 p-0.5 shadow-sm",
      )}
    >
      {primary}
      {sectionToggle}
      {/* A hairline between the viewer's tools and the panel toggles that follow in the bar. */}
      {slot ? (
        <span
          aria-hidden="true"
          data-ink-topbar-divider=""
          className="mx-1 h-4 w-px shrink-0 bg-border"
        />
      ) : null}
    </div>
  );

  return (
    <>
      {slot ? createPortal(primaryBox, slot) : null}
      {slot && !extras ? null : (
        <div
          data-ink-markup-controls=""
          className="pointer-events-none flex max-w-full min-w-0 flex-wrap items-center justify-center gap-1.5 [-webkit-app-region:no-drag]"
        >
          {slot ? null : primaryBox}
          {extras}
        </div>
      )}
    </>
  );
}

/** A group that notes, as it unmounts, whether focus was inside it, so focus can follow a swap. */
function FocusHandoffGroup({
  handoffRef,
  ...props
}: ComponentProps<"div"> & { readonly handoffRef: RefObject<boolean> }) {
  const groupRef = useRef<HTMLDivElement>(null);
  // Layout cleanup runs before the group leaves the DOM, while focus is still inside it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads DOM focus as the group unmounts so focus can follow the swap
  useLayoutEffect(() => {
    const group = groupRef.current;
    return () => {
      if (group?.contains(document.activeElement)) handoffRef.current = true;
    };
  }, [handoffRef]);
  return <div ref={groupRef} {...props} />;
}
