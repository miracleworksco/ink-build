import { useGT } from "gt-react";
import {
  ChevronRightIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  MaximizeIcon,
  MinusIcon,
  PlusIcon,
  RotateCwIcon,
  RotateCcwIcon,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useStableCallback } from "../hooks/useStableCallback";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import {
  useInkReferenceFileUrl,
  type InkReferenceFile,
  type InkReferenceState,
} from "./useInkReferenceFiles";

function sheetTitle(name: string) {
  return (
    name
      .replace(/\.[^.]+$/, "")
      .replace(/[-_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || name
  );
}

export function InkBlueprintsSurface({ reference }: { readonly reference: InkReferenceState }) {
  const gt = useGT();
  const [selected, select] = useState(0);
  const { files } = reference;
  const total = files.length;
  const index = selected < total ? selected : 0;
  const file = files[index];
  if (!file) return null;

  return (
    <section
      aria-label={gt`Blueprint viewer`}
      tabIndex={0}
      className="flex h-full min-h-0 w-full flex-col overflow-hidden outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      onKeyDown={(event) => {
        if (
          event.target instanceof HTMLSelectElement ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey
        )
          return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        select(Math.max(0, Math.min(total - 1, index + (event.key === "ArrowLeft" ? -1 : 1))));
      }}
    >
      <header className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
        <h2 className="min-w-0 flex-1 truncate pl-1 text-xs font-medium">
          {sheetTitle(file.name)}
        </h2>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Previous blueprint`}
          disabled={index === 0}
          onClick={() => select(index - 1)}
        >
          <ChevronRightIcon className="rotate-180" />
        </Button>
        <label className="relative flex shrink-0 items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs tabular-nums focus-within:ring-inset focus-within:ring-1 focus-within:ring-ring">
          <span>{gt`Sheet ${{ current: index + 1 }} of ${{ total }}`}</span>
          <ChevronDownIcon className="size-3 text-muted-foreground" />
          <select
            aria-label={gt`Blueprint sheets`}
            value={index}
            onChange={(event) => select(Number(event.target.value))}
            className="absolute inset-0 w-full cursor-pointer opacity-0"
          >
            {files.map((entry, i) => (
              <option key={entry.relPath} value={i}>
                {i + 1} · {sheetTitle(entry.name)}
              </option>
            ))}
          </select>
        </label>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Next blueprint`}
          disabled={index === total - 1}
          onClick={() => select(index + 1)}
        >
          <ChevronRightIcon />
        </Button>
      </header>
      <div className="min-h-0 flex-1">
        {file.kind === "image" ? (
          <BlueprintImage key={file.relPath} reference={reference} file={file} />
        ) : (
          <BlueprintPdf key={file.relPath} reference={reference} file={file} />
        )}
      </div>
    </section>
  );
}

const centered = { x: 0, y: 0 };
const actualSize = { ...centered, scale: 1 };

function BlueprintImage({
  reference,
  file,
}: {
  readonly reference: InkReferenceState;
  readonly file: InkReferenceFile;
}) {
  const gt = useGT();
  const { url, loading, error } = useInkReferenceFileUrl(
    reference.projectRoot,
    file,
    reference.target,
  );
  const stageRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [rotation, rotate] = useState(0);
  const [manual, setManual] = useState<typeof actualSize | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number; origX: number; origY: number } | null>(null);

  const sideways = rotation % 180 !== 0;
  const fitScale = Math.min(
    Math.max(1, stage.width - 24) / (sideways ? natural.height : natural.width),
    Math.max(1, stage.height - 24) / (sideways ? natural.width : natural.height),
  );
  const ready = natural.width > 0 && stage.width > 0 && stage.height > 0;
  const transform = manual ?? { ...centered, scale: ready ? fitScale : 1 };
  const fit = () => setManual(null);
  const reset = () => setManual(actualSize);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe the canvas independently of the sidebar and toolbar
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    return observeResize(stage, (entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setStage({ width: rect.width, height: rect.height });
    });
  }, []);

  const zoomBy = useStableCallback((factor: number, x: number = 0, y: number = 0) => {
    setManual((previous) => {
      const current = previous ?? transform;
      const scale = Math.min(
        Math.max(8, fitScale),
        Math.max(Math.min(0.05, fitScale / 2), current.scale * factor),
      );
      const ratio = scale / current.scale;
      return { scale, x: x + (current.x - x) * ratio, y: y + (current.y - y) * ratio };
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a non-passive wheel listener prevents page scrolling while zooming
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !ready) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const delta =
        event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
      zoomBy(
        Math.exp(Math.max(-0.5, Math.min(0.5, -delta * 0.002))),
        event.clientX - rect.left - rect.width / 2,
        event.clientY - rect.top - rect.height / 2,
      );
    };
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => stage.removeEventListener("wheel", wheel);
  }, [ready, zoomBy]);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      origX: transform.x,
      origY: transform.y,
    };
    setDragging(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStartRef.current;
    if (!drag || !event.isPrimary) return;
    setManual({
      ...transform,
      x: drag.origX + (event.clientX - drag.x),
      y: drag.origY + (event.clientY - drag.y),
    });
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragStartRef.current) {
      event.currentTarget.releasePointerCapture(event.pointerId);
      dragStartRef.current = null;
      setDragging(false);
    }
  };

  return (
    <div className="flex h-full w-full flex-col">
      <div
        ref={stageRef}
        className={cn(
          "relative grid min-h-0 flex-1 touch-none place-items-center overflow-hidden bg-muted/50 select-none",
          dragging ? "cursor-grabbing" : "cursor-grab",
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={manual === null ? reset : fit}
        data-ink-blueprint-stage
      >
        {url ? (
          <img
            src={url}
            alt={file.name}
            draggable={false}
            className="absolute top-1/2 left-1/2 max-h-none max-w-none origin-center shadow-lg ring-1 ring-black/10"
            style={{
              visibility: ready ? "visible" : "hidden",
              transform: `translate(-50%, -50%) translate(${transform.x}px, ${transform.y}px) scale(${transform.scale}) rotate(${rotation}deg)`,
            }}
            onLoad={({ currentTarget: image }) =>
              setNatural({ width: image.naturalWidth, height: image.naturalHeight })
            }
          />
        ) : loading ? (
          <Spinner size="sm" tone="muted" aria-label={gt`Loading blueprint`} />
        ) : error ? (
          <p className="text-sm text-muted-foreground">{gt`Couldn't load blueprint.`}</p>
        ) : null}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center justify-center gap-1 border-t px-1 py-1.5">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Zoom out`}
          onClick={() => zoomBy(1 / 1.25)}
        >
          <MinusIcon />
        </Button>
        <span className="w-11 text-center text-xs tabular-nums text-muted-foreground">
          {Math.round(transform.scale * 100)}%
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Zoom in`}
          onClick={() => zoomBy(1.25)}
        >
          <PlusIcon />
        </Button>
        <span className="mx-1 h-4 w-px bg-border" />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Rotate 90°`}
          title={gt`Rotate 90°`}
          onClick={() => {
            rotate((angle) => (angle + 90) % 360);
            fit();
          }}
        >
          <RotateCwIcon />
        </Button>
        <Button size="sm-pill" variant="ghost" aria-pressed={manual === null} onClick={fit}>
          <MaximizeIcon />
          {gt`Fit`}
        </Button>
        <Button size="sm-pill" variant="ghost" title={gt`Reset to 100%`} onClick={reset}>
          <RotateCcwIcon />
          {gt`Reset`}
        </Button>
      </footer>
    </div>
  );
}

const PdfViewer = lazy(() => import("../components/files/PdfViewer"));

function BlueprintPdf({
  reference,
  file,
}: {
  readonly reference: InkReferenceState;
  readonly file: InkReferenceFile;
}) {
  const gt = useGT();
  const { url, loading, error } = useInkReferenceFileUrl(
    reference.projectRoot,
    file,
    reference.target,
  );
  return (
    <div className="flex h-full w-full flex-col">
      <div className="relative flex min-h-0 flex-1 bg-background">
        {url ? (
          <Suspense
            fallback={<Spinner size="sm" tone="muted" aria-label={gt`Loading blueprint`} />}
          >
            <PdfViewer src={url} title={file.name} isLocalFile />
          </Suspense>
        ) : loading ? (
          <div className="grid h-full place-items-center">
            <Spinner size="sm" tone="muted" aria-label={gt`Loading blueprint`} />
          </div>
        ) : error ? (
          <div className="grid h-full place-items-center">
            <p className="text-sm text-muted-foreground">{gt`Couldn't load blueprint.`}</p>
          </div>
        ) : null}
      </div>
      <footer className="flex items-center justify-end gap-2 border-t px-3 py-2">
        {url ? (
          <Button
            size="sm-pill"
            variant="ghost"
            render={<a href={url} target="_blank" rel="noreferrer" />}
          >
            <ExternalLinkIcon />
            {gt`Open in new tab`}
          </Button>
        ) : null}
      </footer>
    </div>
  );
}
