import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useLocale } from "gt-react";
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  CopyIcon,
  CopyPlusIcon,
  DownloadIcon,
  EllipsisIcon,
  FolderOpenIcon,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { DESKTOP_DOWNLOAD_URL } from "../branding";
import { Button } from "../components/ui/button";
import {
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import { Spinner } from "../components/ui/spinner";
import { observeIntersection } from "../lib/observeIntersection";
import { cn } from "../lib/utils";
import type { projectFolderProps } from "./InkProjectFolders";
import { useModelThumbnail, type ThumbnailFetchPriority } from "./inkHomeThumbnails";
import {
  relativeAge,
  type InkProjectSummary,
  type InkStarterExample,
} from "./inkProjectsHome.logic";
import { useInkHomeRequestHost } from "./useInkProjectsHome";

/** The card's keyboard stop; `ThumbnailFrame`'s top overlay paints its ring above loaded thumbnails. */
const CARD_OPENER_CLASS =
  "group/frame block w-full cursor-pointer rounded-xl text-left outline-none disabled:cursor-default aria-busy:cursor-wait";

/** Find came up empty: say so, with one way back to the whole gallery. */
export function NoProjectsMatch({
  query,
  onClear,
}: {
  readonly query: string;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-border/80 px-6 py-8 sm:flex-row sm:items-center sm:justify-between">
      <p role="status" className="min-w-0 wrap-anywhere text-sm text-muted-foreground">
        {gt`No projects match “${{ query: query.trim() }}”.`}
      </p>
      <Button size="sm" variant="outline" onClick={onClear}>
        <T>Clear search</T>
      </Button>
    </div>
  );
}

export function NoProjectsYet() {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-border px-6 pt-6 pb-10">
      <span aria-hidden className="relative h-28 w-full max-w-sm">
        <EmptyWorkspaceMark />
      </span>
      <p className="text-sm text-muted-foreground">
        <T>No projects yet</T>
      </p>
    </div>
  );
}

/**
 * Home without Ink: the server has no viewer engine and so no starter projects. Say where they
 * come from instead of showing an empty gallery that "Explore starter projects" promised to fill.
 */
export function GetInkForStarters() {
  return (
    <div className="flex flex-col items-start gap-4 rounded-xl border border-dashed border-border/80 px-6 py-8 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-4">
        <span className="hidden h-12 w-19 shrink-0 text-muted-foreground/50 sm:block">
          <WireframeCube />
        </span>
        <p className="max-w-md text-sm text-muted-foreground">
          <T>
            <span className="font-medium text-foreground">Starter projects need Ink.</span> Install
            Ink 0.3.2 or later for the open-source 3D viewer, or get Ink Build with Ink included.
          </T>
        </p>
      </div>
      <Button
        size="sm"
        variant="outline"
        render={<a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener" />}
      >
        <DownloadIcon />
        <T>Get Ink Build</T>
      </Button>
    </div>
  );
}

/** The 16:10 thumbnail frame every card shares. */
export function ThumbnailFrame({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      className={cn(
        "relative isolate aspect-16/10 w-full overflow-hidden rounded-xl bg-muted/40 transition-[box-shadow,translate] duration-150 dark:bg-card",
        "motion-safe:group-hover/card:-translate-y-px group-hover/card:shadow-sm",
        className,
      )}
    >
      {children}
      {/* Painted above the thumbnail layer so loaded images never cover border or focus rings. */}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 z-10 rounded-xl ring-1 ring-border/60 ring-inset transition-shadow duration-150 dark:ring-border",
          "group-hover/card:ring-border",
          "group-focus-visible/frame:ring-2 group-focus-visible/frame:ring-ring group-focus-visible/frame:ring-inset dark:group-focus-visible/frame:ring-ring",
          "forced-colors:group-focus-visible/frame:outline-solid forced-colors:group-focus-visible/frame:outline-2 forced-colors:group-focus-visible/frame:-outline-offset-2 forced-colors:group-focus-visible/frame:outline-ring",
        )}
      />
    </div>
  );
}

export function LoadingSheen() {
  return (
    <span
      aria-hidden
      className="absolute inset-0 bg-muted-foreground/8 motion-safe:animate-skeleton"
    />
  );
}

/**
 * A model's cached thumbnail, with a calm sheen while it renders and a mark if it can't.
 * A picture already cached when the card mounts snaps in; one that arrives later fades in once.
 * Later swaps (an edited model's fresh render) are pre-decoded, so the card never blanks.
 */
function ModelPreview({
  modelPath,
  version,
  environmentId,
  priority,
}: {
  readonly modelPath: string | null;
  readonly version?: number | null;
  /** The host that renders it; null or absent for this computer's own server. */
  readonly environmentId?: EnvironmentId | null;
  readonly priority?: ThumbnailFetchPriority | undefined;
}) {
  // Keep cached pictures mounted, but only poll for cards in the viewport.
  const [inView, setInView] = useState(typeof IntersectionObserver === "undefined");
  const observe = (node: HTMLSpanElement | null) => {
    if (node) return observeIntersection(node, (entry) => setInView(entry.isIntersecting));
  };
  const requestHost = useInkHomeRequestHost(environmentId);
  const thumbnail = useModelThumbnail(
    modelPath,
    version ?? null,
    environmentId,
    priority,
    !inView || requestHost === undefined ? false : requestHost,
  );
  const [cachedAtMount] = useState(() => thumbnail.state === "ready");
  const [loaded, setLoaded] = useState(false);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const url = thumbnail.state === "ready" ? thumbnail.url : null;
  const empty = !modelPath || thumbnail.state === "failed" || (url !== null && url === brokenUrl);
  const shown = !empty && (cachedAtMount || loaded);
  return (
    <span ref={observe} className={cn("absolute inset-0", shown && "ink-home-thumbnail")}>
      {empty ? <EmptyWorkspaceMark /> : shown ? null : <LoadingSheen />}
      {!empty && url ? (
        <img
          src={url}
          alt=""
          decoding="async"
          draggable={false}
          className={cn(
            "absolute inset-0 size-full object-contain",
            !cachedAtMount && "transition-opacity duration-200",
            shown ? "opacity-100" : "opacity-0",
          )}
          onLoad={() => setLoaded(true)}
          onError={() => setBrokenUrl(url)}
        />
      ) : null}
    </span>
  );
}

/** An isometric wireframe cube on a faint drafting grid: a workspace waiting for its first model. */
function EmptyWorkspaceMark() {
  return (
    <span className="absolute inset-0 flex items-center justify-center text-muted-foreground/45">
      <span
        aria-hidden
        className="absolute inset-0 opacity-60 [background-image:radial-gradient(currentColor_0.6px,transparent_0.6px)] [background-size:14px_14px] [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_72%)]"
      />
      <span className="relative h-[38%] w-[38%]">
        <WireframeCube />
      </span>
    </span>
  );
}

function WireframeCube() {
  return (
    <svg
      viewBox="0 0 76 48"
      className="size-full"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.1}
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M38 4 58 14v20L38 44 18 34V14Z" />
      <path d="M18 14 38 24l20-10M38 24v20" />
      <path d="M38 4v20M18 34l20-10 20 10" strokeDasharray="1.5 2.5" opacity={0.55} />
    </svg>
  );
}

function useProjectMeta(
  summary: InkProjectSummary | null,
  activityMs: number | null,
  nowMs: number,
): string {
  const gt = useGT();
  const locale = useLocale();
  if (summary && !summary.exists) return gt`Folder not found`;
  const count = summary?.modelCount ?? null;
  const models =
    count === null
      ? null
      : count === 0
        ? !summary?.stepCount
          ? gt`No models yet`
          : summary.stepCount === 1
            ? gt`1 STEP file`
            : gt`${{ count: summary.stepCount }} STEP files`
        : count === 1
          ? gt`1 model`
          : gt`${{ count }} models`;
  let updated: string | null = null;
  if (activityMs !== null) {
    const age = relativeAge(activityMs, nowMs);
    updated =
      age.kind === "just-now"
        ? gt`Updated just now`
        : gt`Updated ${{ when: new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-age.value, age.unit) }}`;
  }
  return [models, updated].filter((part) => part !== null).join(" · ");
}

export function ProjectCard({
  folderProps,
  preview,
  starterView,
  markStarter,
  example,
  onCopyExample,
  title,
  environmentId,
  machine,
  summary,
  activityMs,
  nowMs,
  opening,
  priority,
  revealLabel,
  onOpen,
  onReveal,
  onCopyPath,
  onRemove,
}: {
  readonly preview: string | undefined;
  readonly starterView: boolean;
  readonly markStarter: boolean;
  readonly example: InkStarterExample | null;
  readonly onCopyExample: ((example: InkStarterExample) => void) | undefined;
  readonly folderProps: ReturnType<typeof projectFolderProps> | undefined;
  readonly title: string;
  readonly environmentId: EnvironmentId | null;
  readonly machine: string | undefined;
  readonly summary: InkProjectSummary | null;
  readonly activityMs: number | null;
  readonly nowMs: number;
  readonly opening: boolean;
  readonly priority?: ThumbnailFetchPriority | undefined;
  readonly revealLabel: string;
  readonly onOpen: (() => void) | undefined;
  readonly onReveal: (() => void) | undefined;
  readonly onCopyPath: () => void;
  /** Registered projects only; a folder Home found on its own has nothing to unlist. */
  readonly onRemove?: (() => void) | undefined;
}) {
  const gt = useGT();
  const projectMeta = useProjectMeta(summary, activityMs, nowMs);
  const meta = [machine, example ? example.description : projectMeta].filter(Boolean).join(" · ");
  const primaryModel = example?.modelPath ?? summary?.primaryModelPath ?? null;
  const missing = summary !== null && !summary.exists;
  const metaId = useId();
  const copyId = useId();
  const titleId = useId();
  return (
    <div
      draggable={folderProps?.draggable}
      onDragStart={folderProps?.onDragStart}
      className={cn(
        "group/card flex flex-col gap-2.5",
        starterView && "max-md:grid max-md:grid-cols-[2fr_3fr] max-md:items-center max-md:gap-4",
      )}
    >
      <button
        type="button"
        aria-label={markStarter ? undefined : gt`Open ${{ project: title }}`}
        aria-labelledby={markStarter ? `${copyId} ${titleId}` : undefined}
        aria-describedby={meta ? metaId : undefined}
        aria-busy={opening || undefined}
        data-ink-home-card=""
        className={CARD_OPENER_CLASS}
        disabled={!onOpen}
        onClick={onOpen}
      >
        <ThumbnailFrame>
          {/* First launch has no thumbnail cache. These are transparent Ink renders of the bundled assemblies. */}
          {preview ? (
            <span className="ink-home-thumbnail absolute inset-0">
              <img
                src={preview}
                alt=""
                draggable={false}
                className="absolute inset-[10%] size-4/5 object-contain drop-shadow-md transition-transform duration-200 motion-safe:group-hover/card:scale-105"
              />
              <ArrowUpRightIcon
                aria-hidden
                className="absolute top-3 right-3 size-4 text-muted-foreground transition-colors group-hover/card:text-primary"
              />
            </span>
          ) : summary === null && !example ? (
            <LoadingSheen />
          ) : (
            <ModelPreview
              modelPath={primaryModel}
              version={summary?.lastModifiedMs ?? null}
              environmentId={environmentId}
              priority={priority}
            />
          )}
          {opening ? <OpeningVeil /> : null}
        </ThumbnailFrame>
      </button>
      <div className="flex min-w-0 items-center justify-between gap-2">
        {/* The render above is the card's one keyboard stop for opening; this is its mouse target. */}
        <button
          type="button"
          tabIndex={-1}
          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-left outline-none disabled:cursor-default"
          disabled={!onOpen}
          onClick={onOpen}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span
              id={titleId}
              className={cn(
                "text-sm font-medium tracking-tight text-foreground",
                starterView ? "wrap-anywhere" : "truncate",
              )}
            >
              {title}
            </span>
            {markStarter ? (
              <span
                id={copyId}
                className="shrink-0 rounded bg-muted px-1.5 text-2xs text-muted-foreground"
              >
                <T>Make a copy</T>
                <span className="sr-only"> ·</span>
              </span>
            ) : null}
            {folderProps?.folderTag}
          </span>
          <span
            id={metaId}
            className={cn(
              "text-xs text-muted-foreground tabular-nums",
              starterView ? "text-balance" : example ? "line-clamp-2" : "truncate",
            )}
          >
            {meta || "\u00a0"}
          </span>
        </button>
        <span className="flex shrink-0 opacity-0 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  aria-label={gt`Project actions for ${{ project: title }}`}
                  size="icon-sm"
                  variant="ghost-muted"
                />
              }
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end" side="top" sideOffset={6} elevation="subtle">
              {folderProps?.folderMenu}
              {example && onCopyExample ? (
                <MenuItem onClick={() => onCopyExample(example)}>
                  <CopyPlusIcon />
                  <MenuItemLabel>
                    <T>Make a copy</T>
                  </MenuItemLabel>
                </MenuItem>
              ) : null}
              {onReveal && (
                <MenuItem disabled={missing} onClick={onReveal}>
                  <FolderOpenIcon />
                  <MenuItemLabel>{revealLabel}</MenuItemLabel>
                </MenuItem>
              )}
              <MenuItem onClick={onCopyPath}>
                <CopyIcon />
                <MenuItemLabel>
                  <T>Copy folder path</T>
                </MenuItemLabel>
              </MenuItem>
              {onRemove ? (
                <>
                  <MenuSeparator />
                  <MenuItem onClick={onRemove}>
                    <ArchiveIcon />
                    <MenuItemLabel>
                      <T>Remove from Home</T>
                    </MenuItemLabel>
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        </span>
      </div>
    </div>
  );
}

function OpeningVeil() {
  return (
    <span className="absolute inset-0 flex items-center justify-center bg-background/40">
      <Spinner size="sm" tone="muted" />
    </span>
  );
}
