import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type MouseEvent,
} from "react";

import { InkPrintPanel } from "./print/InkPrintPanel";
import { cn } from "../lib/utils";
import { isEditableFocused } from "../lib/editableFocus";
import { FILE_SURFACE_SUBHEADER_CLASS } from "../components/files/fileSurfaceChrome";
import { Button, InlineButton } from "../components/ui/button";
import { InputGroupAddon } from "../components/ui/input-group";
import { ScrollArea } from "../components/ui/scroll-area";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Skeleton } from "../components/ui/skeleton";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { InkSearch } from "./InkSearch";
import {
  lineAtPath,
  linePrice,
  OrderMenu,
  OrderNotice,
  OrderStatus,
  partKeyOf,
  useInkOrder,
} from "./InkOrderControls";
import { InkPartDetail } from "./InkPartDetail";
import {
  BenchSection,
  CategoryDivider,
  EditShopProfileLink,
  VendorGroupSection,
} from "./InkPartsRows";
import { OrderSheet } from "./InkPartsSheet";
import {
  partQueryMatcher,
  type OrderGroup,
  type OrderLine,
  type OrderView,
} from "./inkProcurement.logic";
import { formatMoney } from "./inkProcurement.money";
import type { ProcurementUnavailable } from "./inkProcurement.types";
import { useInkProcurementStore } from "./useInkProcurement";
import { useChecklistParts } from "./printers/PartBuild";
import { INK_INSET_FOCUS_RING } from "./inkFocus";
import { stepViewerBack } from "./viewer/useViewerEscape";
import { useInkViewerStore } from "./viewer/viewerStore";

/** Below this many parts the whole order fits on screen, so a search field would only be chrome. */
const SEARCH_MIN_PARTS = 8;

const PARTS_TOGGLES = "max-w-full *:h-auto *:min-h-6 *:shrink *:whitespace-normal *:wrap-anywhere";

const SEARCH_INPUT = "[data-ink-parts-search] input";

/**
 * Restores the part's row and focuses it, so going back lands where you left. A part
 * that is gone (refreshed away, or hidden by a search) hands focus to the search field, the first
 * part, or the layout switch, so the keyboard never drops to the page.
 */
function returnToRow(list: HTMLElement, key: string | null, scrollTop?: number) {
  const row = [...list.querySelectorAll<HTMLElement>("[data-part-key]")].find(
    (element) => element.dataset.partId === key || element.dataset.partKey === key,
  );
  const target = row?.matches("[data-part-open]")
    ? row
    : row?.querySelector<HTMLElement>("[data-part-open]");
  if (row && target) {
    const viewport = list.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (viewport) {
      if (scrollTop !== undefined) viewport.scrollTop = scrollTop;
      const offset = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      if (
        scrollTop === undefined ||
        offset >= viewport.clientHeight ||
        offset + row.offsetHeight <= 0
      )
        viewport.scrollTop += offset - (viewport.clientHeight - row.offsetHeight) / 2;
    }
    target.focus({ preventScroll: true });
    return;
  }
  const panel = list.closest<HTMLElement>("[data-ink-parts-panel]");
  const fallback =
    panel?.querySelector<HTMLElement>(SEARCH_INPUT) ??
    list.querySelector<HTMLElement>("[data-part-open]") ??
    panel?.querySelector<HTMLElement>("[data-surface-subheader] button");
  fallback?.focus();
}

/** Up and Down step between parts; Up from the first part goes back to the search field. */
function moveBetweenRows(list: HTMLElement, event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (!(event.target instanceof HTMLElement) || event.target.matches("input, textarea")) return;
  const row = event.target.closest("[data-part-key]");
  if (!row) return;
  const openers = [...list.querySelectorAll<HTMLElement>("[data-part-open]")];
  const current = openers.findIndex((opener) => opener === row || row.contains(opener));
  if (current === -1) return;
  const next =
    event.key === "ArrowDown"
      ? openers[current + 1]
      : (openers[current - 1] ??
        list.closest("[data-ink-parts-panel]")?.querySelector<HTMLElement>(SEARCH_INPUT));
  if (!next) return;
  event.preventDefault();
  next.focus();
}

/**
 * `/` anywhere in the list jumps to Find a part, as on Projects Home. Typing in a field, a
 * shortcut chord, or a menu or dialog opened from a part keeps the key for itself.
 */
function focusSearchOnSlash(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "/" || event.defaultPrevented) return;
  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
  if (event.metaKey || event.ctrlKey || event.altKey || isEditableFocused(event.target)) return;
  // Menus and dialogs portal out of the panel; a sheet the panel itself sits in still counts.
  const owner =
    event.target instanceof Element
      ? event.target.closest("[role=dialog],[role=alertdialog],[role=menu]")
      : null;
  if (owner && !owner.contains(event.currentTarget)) return;
  const input = event.currentTarget.querySelector<HTMLElement>(SEARCH_INPUT);
  if (!input) return;
  event.preventDefault();
  input.focus();
}

/** Narrows vendor sections to the parts a search matches, dropping the ones it empties. */
function matchingGroups(
  groups: readonly OrderGroup[],
  matches: (line: OrderLine) => boolean,
): readonly OrderGroup[] {
  return groups.flatMap((group) => {
    const lines = group.lines.filter(matches);
    if (lines.length === group.lines.length) return [group];
    if (!lines.length) return [];
    const hiddenOutOfStock = group.lines.filter((line) => line.outOfStock && !matches(line)).length;
    return [{ ...group, lines, hiddenOutOfStock }];
  });
}

function lineCount(groups: readonly OrderGroup[]): number {
  return groups.reduce((sum, group) => sum + group.lines.length, 0);
}

function blockClick(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

function OrderTotal({ view }: { readonly view: OrderView }) {
  const gt = useGT();
  if (view.total === null) return null;
  return (
    <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap tabular-nums">
      <span className="text-xs text-muted-foreground">
        {view.partialTotal ? gt`Subtotal` : gt`Total`}
      </span>
      <span className="text-sm font-semibold">{formatMoney(view.total, view.currency)}</span>
    </span>
  );
}

/** Where the prices came from, with the longer story on hover or keyboard focus. */
function PriceProvenance({ view }: { readonly view: OrderView }) {
  if (!view.priceProvenance) return null;
  if (!view.priceProvenanceDetail) {
    return (
      <span data-ink-price-provenance className="truncate text-2xs text-muted-foreground">
        {view.priceProvenance}
      </span>
    );
  }
  return (
    <SharedTooltipTrigger
      label={view.priceProvenanceDetail}
      side="top"
      render={
        <span
          data-ink-price-provenance
          tabIndex={0}
          className={cn(
            INK_INSET_FOCUS_RING,
            "cursor-help truncate rounded-sm text-2xs text-muted-foreground underline decoration-muted-foreground/40 decoration-dotted underline-offset-2",
          )}
        />
      }
    >
      {view.priceProvenance}
    </SharedTooltipTrigger>
  );
}

/** Opens Settings → Maintenance at the Ink engine, which shows what Ink is missing and how to install it. */
function InkSetupLink() {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <InlineButton
      tone="muted"
      onClick={() => void navigate({ to: "/settings/maintenance", hash: "ink-engine" })}
    >
      {gt`Open Ink engine settings`}
    </InlineButton>
  );
}

/** Ink or one of its plugins is not installed: something only setup fixes, not a retry. */
function needsSetup(unavailable: ProcurementUnavailable | null): boolean {
  return unavailable?.reason === "ink-cli-missing" || unavailable?.reason === "plugin-missing";
}

function Quiet({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 py-10 text-center text-xs text-muted-foreground">
      {children}
    </div>
  );
}

/** The header stays mounted across list, detail and model changes so the printer follows the project. */
function PartsHeader({
  children,
  search,
  queueOnly = false,
}: {
  readonly children?: ReactNode;
  readonly search?: ReactNode;
  readonly queueOnly?: boolean;
}) {
  return (
    <div
      className={cn(
        FILE_SURFACE_SUBHEADER_CLASS,
        "h-auto flex-wrap gap-2 py-1.5 in-data-[preview-panel-mode=inline]:mb-0 in-data-[preview-panel-mode=inline]:h-auto",
        children ? "justify-between" : "justify-end",
      )}
      data-surface-subheader
    >
      {children}
      <InkPrintPanel queueOnly={queueOnly} />
      {search}
    </div>
  );
}

/**
 * Ink Build's Parts surface in T3's right panel: the whole order by vendor or as one sortable
 * sheet, and any part on its own in place, so its details sit beside the part shown in 3D.
 * Opening a part from the list moves focus to Back; Escape or Back returns to that part's row.
 */
export function InkPartsSidebarPanel({
  onFocusPart,
  modelMessage,
}: {
  readonly modelMessage?: string | null;
  readonly onFocusPart: (instancePath: string) => void;
}) {
  const gt = useGT();
  const partKey = useInkProcurementStore((state) => state.partKey);
  const setPartKey = useInkProcurementStore((state) => state.setPartKey);
  const layout = useInkProcurementStore((state) => state.layout);
  const setLayout = useInkProcurementStore((state) => state.setLayout);
  const target = useInkProcurementStore((state) => state.target);
  const [categoryFilter, setCategoryFilter] = useState<"all" | "buy" | "make">("all");
  const [benchOpen, setBenchOpen] = useState(false);
  /** The search belongs to one project's model; another model, or a smaller one, starts it empty. */
  const [search, setSearch] = useState({ scope: "", text: "" });
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const listScrollRef = useRef<number | undefined>(undefined);
  /** Set when the list opens a part, so Back takes focus; a part opened any other way leaves it. */
  const focusBackRef = useRef(false);
  /** The part just closed, whose row takes focus when the list comes back. */
  const returnKeyRef = useRef<string | null>(null);
  /** The part on screen, so a refresh that removes it can still hand focus back to the list. */
  const shownKeyRef = useRef<string | null>(null);
  const {
    view,
    bomState,
    planState,
    sourceFile,
    bench,
    everyLine,
    canAct,
    wiresNotCut,
    loading,
    failed,
    retryLoad,
    askLive,
    actions,
  } = useInkOrder();
  const wholeOrderFailed = actions.live.status === "failed" && actions.live.vendor === null;
  const buyLineCount = everyLine.filter((line) => line.category === "buy").length;
  const makeLineCount = everyLine.filter((line) => line.category === "make").length;
  const hasBothCategories = buyLineCount > 0 && makeLineCount > 0;
  const effectiveFilter = hasBothCategories ? categoryFilter : "all";
  const unavailable = bomState.status === "unavailable" ? bomState.unavailable : null;
  const ready = !modelMessage && !loading && !failed && !unavailable;
  const stale = actions.outdated || (bomState.status === "loading" && bomState.previous !== null);
  const settled = ready && bomState.status !== "loading" && planState.status !== "loading";
  const searchable = everyLine.length + view.bench.length >= SEARCH_MIN_PARTS;
  useChecklistParts(
    target?.environmentId ?? null,
    target?.projectId,
    settled ? [...everyLine, ...view.bench] : null,
  );
  const scope = [target?.environmentId ?? "", target?.projectId ?? "", sourceFile ?? ""].join("\0");
  const query = search.scope === scope ? search.text : "";
  const setQuery = (text: string) => setSearch({ scope, text });
  if (search.text && (search.scope !== scope || (settled && !searchable))) {
    setSearch({ scope, text: "" });
  }
  const openPart =
    [...everyLine, ...view.bench].find((line) => line.partId === partKey || line.key === partKey) ??
    null;
  const openLine = (line: OrderLine) => {
    focusBackRef.current = true;
    listScrollRef.current = listRef.current?.closest<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )?.scrollTop;
    setPartKey(partKeyOf(line));
  };
  const closePart = () => {
    returnKeyRef.current = partKey;
    setPartKey(null);
  };
  const attachList = (list: HTMLDivElement | null) => {
    listRef.current = list;
    if (!list) return;
    const closed = returnKeyRef.current;
    const shown = shownKeyRef.current;
    const scrollTop = listScrollRef.current;
    listScrollRef.current = undefined;
    returnKeyRef.current = null;
    shownKeyRef.current = null;
    // A part that vanished under its detail took the focused Back button with it.
    const lostFocus = shown !== null && document.activeElement === document.body;
    if (closed !== null || lostFocus) returnToRow(list, closed ?? shown, scrollTop);
    else if (scrollTop !== undefined) {
      const viewport = list.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
      if (viewport) viewport.scrollTop = scrollTop;
    }
  };
  const firstOpener = () => listRef.current?.querySelector<HTMLElement>("[data-part-open]") ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears external procurement store selection once a settled refresh confirms the part was removed, so it cannot reopen if it returns later
  useEffect(() => {
    if (settled && partKey !== null && openPart === null) {
      setPartKey(null);
    }
  }, [settled, partKey, openPart, setPartKey]);

  // The open detail and the model show one part. Picking another in 3D moves the detail to it, or
  // back to the list when nothing on the order is that part. A Shift-click run leaves it be.
  const followPick = useEffectEvent((path: string) => {
    if (!openPart || lineAtPath([openPart], path)) return;
    const line = lineAtPath([...everyLine, ...view.bench], path);
    setPartKey(line ? partKeyOf(line) : null);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows picks made on the imperative viewport while a detail is showing its part there
  useEffect(
    () =>
      useInkViewerStore.subscribe((now, before) => {
        const [picked, another] = now.selectedParts;
        if (now.inspected && picked && !another && now.selectedPart !== before.selectedPart)
          followPick(picked.part);
      }),
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load missing order data when opening Parts before the background sync finishes
  useEffect(() => {
    if (!modelMessage) useInkProcurementStore.getState().warm();
  }, [modelMessage]);

  if (modelMessage) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PartsHeader queueOnly />
        <p role="status" className="m-auto px-6 py-10 text-center text-xs text-muted-foreground">
          {modelMessage}
        </p>
      </div>
    );
  }

  if (openPart && !unavailable) {
    return (
      <div
        ref={(detail: HTMLDivElement | null) => {
          if (detail) shownKeyRef.current = partKey;
        }}
        data-ink-parts-panel="part"
        className="flex min-h-0 flex-1 flex-col"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          // A portaled queue or menu handles Escape before the detail behind it.
          if (!event.currentTarget.contains(event.target as Node)) return;
          // The narrow right panel is a Sheet that closes on a document-level Escape.
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          // A maximized panel owns Escape. Never dismiss a tool hidden behind it.
          const viewer = useInkViewerStore.getState();
          if (
            !viewer.open ||
            !viewer.inspected ||
            event.currentTarget.closest('[data-preview-panel-maximized="true"]') ||
            !stepViewerBack()
          )
            closePart();
        }}
      >
        <PartsHeader queueOnly>
          <Button
            ref={(button: HTMLButtonElement | null) => {
              if (!button || !focusBackRef.current) return;
              focusBackRef.current = false;
              button.focus();
            }}
            variant="ghost-muted"
            size="xs"
            className="-ms-1.5"
            aria-keyshortcuts="Escape"
            onClick={closePart}
          >
            <ArrowLeftIcon />
            {gt`Parts`}
          </Button>
        </PartsHeader>
        <ScrollArea className="min-h-0 flex-1">
          <div
            className={cn("w-full max-w-md px-4 pt-1 pb-4", actions.outdated && "opacity-60")}
            aria-busy={actions.outdated || undefined}
            // Blocks its copy and shop links, by mouse or key, and keeps the text and the focus.
            onClickCapture={actions.outdated ? blockClick : undefined}
            onAuxClickCapture={actions.outdated ? blockClick : undefined}
          >
            <InkPartDetail
              key={`${scope}\0${openPart.partId}`}
              part={{
                ...openPart,
                price: linePrice(openPart) ?? (openPart.inCartQuote ? gt`In the cart total` : null),
              }}
              onFocusPart={onFocusPart}
              outdated={actions.outdated}
            />
          </div>
        </ScrollArea>
      </div>
    );
  }

  // The search folds the query once; each layout narrows only the lists it shows.
  const matches = searchable ? partQueryMatcher(query) : null;
  const searching = matches !== null;
  const filteredBench =
    effectiveFilter === "all"
      ? view.bench
      : view.bench.filter((line) => line.category === effectiveFilter);
  const benchLines = matches ? filteredBench.filter(matches) : filteredBench;
  const filteredLines =
    effectiveFilter === "all"
      ? everyLine
      : everyLine.filter((line) => line.category === effectiveFilter);
  const sheetLines = layout === "sheet" && matches ? filteredLines.filter(matches) : filteredLines;
  function visibleGroups(category: "buy" | "make", groups: readonly OrderGroup[]) {
    if (layout !== "vendor") return [];
    if (effectiveFilter === "all") return matches ? matchingGroups(groups, matches) : groups;
    if (effectiveFilter !== category) return [];
    // A vendor can supply both categories, so filter its lines across both lists.
    return matchingGroups(
      [...view.buyGroups, ...view.makeGroups],
      (line) => line.category === category && (!matches || matches(line)),
    );
  }
  const buyGroups = visibleGroups("buy", view.buyGroups);
  const makeGroups = visibleGroups("make", view.makeGroups);
  const buyCount = lineCount(buyGroups);
  const makeCount = lineCount(makeGroups);
  const shownCount = layout === "sheet" ? sheetLines.length : buyCount + makeCount;
  const found = searching
    ? {
        shown: shownCount + benchLines.length,
        total: filteredLines.length + filteredBench.length,
      }
    : null;
  const noMatches = found?.shown === 0;
  const renderGroup = (group: OrderGroup) => (
    <VendorGroupSection key={group.key} group={group} actions={actions} onOpenPart={openLine} />
  );
  let body: ReactNode;
  if (unavailable || failed) {
    body = (
      <Quiet>
        <span role="alert" className="wrap-anywhere">
          {unavailable?.reason === "plugin-missing"
            ? gt`Ink BOM plugin required`
            : unavailable?.reason === "ink-cli-missing"
              ? gt`Ink CLI missing`
              : unavailable?.hint || gt`Couldn't load parts`}
        </span>
        {/* Trying again cannot install Ink; the engine settings say what is missing and how. */}
        <span className="flex flex-wrap items-center justify-center gap-x-3">
          {needsSetup(unavailable) ? <InkSetupLink /> : null}
          <InlineButton tone="muted" onClick={retryLoad}>
            {gt`Try again`}
          </InlineButton>
        </span>
      </Quiet>
    );
  } else if (loading) {
    body = (
      <div role="status" aria-label={gt`Loading`} aria-busy className="space-y-2 px-4 pt-2 pb-4">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
      </div>
    );
  } else if (noMatches) {
    body = (
      <Quiet>
        <span className="max-w-full wrap-anywhere">
          {gt`No parts match “${{ query: query.trim() }}”`}
        </span>
        <Button
          size="xs-multiline"
          variant="ghost"
          onClick={() => {
            setQuery("");
            searchRef.current?.focus();
          }}
        >
          {gt`Clear search`}
        </Button>
      </Quiet>
    );
  } else if (view.empty) {
    body = <Quiet>{view.bench.length > 0 ? gt`All on hand` : gt`Nothing to order`}</Quiet>;
  } else if (layout === "sheet") {
    body =
      sheetLines.length > 0 ? (
        <OrderSheet view={view} lines={sheetLines} actions={actions} onOpenPart={openLine} />
      ) : null;
  } else {
    body = (
      <>
        {buyGroups.length > 0 ? (
          <>
            <CategoryDivider category="buy" count={buyCount} />
            {buyGroups.map(renderGroup)}
          </>
        ) : null}
        {makeGroups.length > 0 ? (
          <>
            <CategoryDivider category="make" count={makeCount} action={<EditShopProfileLink />} />
            {makeGroups.map(renderGroup)}
          </>
        ) : null}
      </>
    );
  }

  return (
    <div
      data-ink-parts-panel="list"
      className="@container/parts flex min-h-0 flex-1 flex-col"
      onKeyDown={focusSearchOnSlash}
    >
      <PartsHeader
        search={
          ready && searchable ? (
            <InkSearch
              label={gt`Find a part`}
              inputRef={searchRef}
              data-ink-parts-search
              className="basis-full"
              stopComposingEscape
              query={query}
              onQueryChange={setQuery}
              onOpenFirst={() => firstOpener()?.click()}
              onFocusFirst={() => firstOpener()?.focus()}
            >
              {found && found.shown > 0 ? (
                <InputGroupAddon align="inline-end">
                  <span
                    data-ink-parts-found
                    className="text-xs whitespace-nowrap text-muted-foreground tabular-nums"
                  >
                    {gt`${{ shown: found.shown }} of ${{ total: found.total }}`}
                  </span>
                </InputGroupAddon>
              ) : null}
            </InkSearch>
          ) : null
        }
      >
        <ToggleGroup
          aria-label={gt`Layout`}
          variant="default"
          size="segmented"
          className={PARTS_TOGGLES}
          value={[layout]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "vendor" || value === "sheet") setLayout(value);
          }}
        >
          <Toggle value="vendor">{gt`By vendor`}</Toggle>
          <Toggle value="sheet">{gt`Parts list`}</Toggle>
        </ToggleGroup>
        {ready && hasBothCategories ? (
          <ToggleGroup
            aria-label={gt`Filter parts`}
            data-ink-parts-filter={effectiveFilter}
            variant="default"
            size="segmented"
            className={PARTS_TOGGLES}
            value={[effectiveFilter]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "all" || value === "buy" || value === "make") {
                setCategoryFilter(value);
              }
            }}
          >
            <Toggle value="all">{gt`All`}</Toggle>
            <Toggle value="buy">{gt`Buy (${{ count: buyLineCount }})`}</Toggle>
            <Toggle value="make">{gt`Make (${{ count: makeLineCount }})`}</Toggle>
          </ToggleGroup>
        ) : null}
      </PartsHeader>
      {/* The list shows no wires, so a wire Ink will not cut is said here, out of the list's scroll. */}
      {ready && wiresNotCut?.length ? (
        <ul
          role="alert"
          className="flex max-h-[min(9rem,30%)] shrink-0 flex-col gap-1.5 overflow-auto px-4 py-2 text-xs wrap-anywhere text-destructive-foreground"
        >
          {wiresNotCut.map(({ wire, why }) => (
            <li key={`${wire}\0${why}`}>
              <p className="font-medium">{gt`Do not cut ${{ wire: wire.replace(/^root\//, "") }}`}</p>
              <p>{why}</p>
            </li>
          ))}
        </ul>
      ) : null}
      <ScrollArea className="min-h-0 flex-1">
        <div
          ref={attachList}
          className="flex min-h-full flex-col"
          onKeyDown={(event) => {
            if (listRef.current) moveBetweenRows(listRef.current, event);
          }}
        >
          {ready ? (
            <BenchSection
              lines={benchLines}
              searching={searching}
              open={benchOpen}
              onOpenChange={setBenchOpen}
              saved={bench?.savedUsd ?? 0}
              onOpenPart={openLine}
            />
          ) : null}
          {ready && planState.status === "unavailable" && planState.unavailable.hint ? (
            <div role="status" className="px-4 py-2 text-xs text-muted-foreground">
              <OrderNotice label={gt`Ordering unavailable`} reason={planState.unavailable.hint} />{" "}
              {needsSetup(planState.unavailable) ? (
                <>
                  <InkSetupLink />{" "}
                </>
              ) : null}
              <InlineButton tone="muted" onClick={retryLoad}>
                {gt`Try again`}
              </InlineButton>
            </div>
          ) : null}
          {ready && planState.status === "error" ? (
            <div role="alert" className="px-4 py-2 text-xs text-destructive-foreground">
              <OrderNotice label={gt`Couldn't load order`} reason={planState.error} />{" "}
              <InlineButton tone="muted" onClick={retryLoad}>{gt`Retry`}</InlineButton>
            </div>
          ) : null}
          {planState.status === "ready"
            ? [...new Set(planState.value.packet.summary?.stock_warnings)].map((warning) => (
                <div key={warning} className="px-4 py-1 text-xs text-warning-foreground">
                  <OrderNotice
                    label={
                      /\bout[ _-]of[ _-]stock\b/i.test(warning)
                        ? gt`Out of stock`
                        : gt`Stock warning`
                    }
                    reason={warning}
                  />
                </div>
              ))
            : null}
          {body}
        </div>
      </ScrollArea>
      {ready && !view.empty ? (
        <div className="flex min-h-11 min-w-0 shrink-0 items-center gap-2 border-t border-border/60 py-1.5 ps-4 pe-2">
          <div
            className={cn("flex min-w-0 flex-col", stale && "opacity-60")}
            data-ink-parts-stale={stale || undefined}
          >
            {/* A failed whole-order check leaves every price stale; one vendor's leaves the rest. */}
            {!wholeOrderFailed ? <OrderTotal view={view} /> : null}
            {!wholeOrderFailed ? <PriceProvenance view={view} /> : null}
            {searching || effectiveFilter !== "all" ? (
              <SharedTooltipTrigger
                render={
                  <span
                    tabIndex={0}
                    className={cn(
                      INK_INSET_FOCUS_RING,
                      "cursor-help text-2xs text-muted-foreground",
                    )}
                  />
                }
                label={gt`Totals and actions cover all parts`}
                side="top"
              >
                {gt`Whole order`}
              </SharedTooltipTrigger>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-1 justify-end">
            {/* Quotes are asked vendor by vendor, from each section's own Get quote. */}
            <OrderStatus onLive={askLive} />
          </div>
          <OrderMenu canAct={canAct && actions.live.status !== "running"} onLive={askLive} />
        </div>
      ) : null}
    </div>
  );
}
