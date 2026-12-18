import { useGT } from "gt-react";
import { ArrowLeftIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { isEditableFocused } from "../lib/editableFocus";
import { FILE_SURFACE_SUBHEADER_CLASS } from "../components/files/fileSurfaceChrome";
import { Button, InlineButton } from "../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../components/ui/input-group";
import { Kbd } from "../components/ui/kbd";
import { ScrollArea } from "../components/ui/scroll-area";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Skeleton } from "../components/ui/skeleton";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { linePrice, OrderMenu, OrderNotice, OrderStatus, useInkOrder } from "./InkOrderControls";
import { InkSetupLink } from "./InkBomSection";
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

/** Below this many parts the whole order fits on screen, so a search field would only be chrome. */
const SEARCH_MIN_PARTS = 8;

const SEARCH_INPUT = "[data-ink-parts-search] input";

/**
 * Centers a part's row in the list and focuses it, so going back lands where you left. A part
 * that is gone (refreshed away, or hidden by a search) hands focus to the search field, the first
 * part, or the layout switch, so the keyboard never drops to the page.
 */
function returnToRow(list: HTMLElement, key: string | null) {
  const row = [...list.querySelectorAll<HTMLElement>("[data-part-key]")].find(
    (element) => element.dataset.partId === key || element.dataset.partKey === key,
  );
  const target = row?.matches("[data-part-open]")
    ? row
    : row?.querySelector<HTMLElement>("[data-part-open]");
  if (row && target) {
    const viewport = list.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (viewport) {
      const offset = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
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

function PartSearch({
  query,
  found,
  onQueryChange,
  onOpenFirst,
  onFocusFirst,
}: {
  readonly query: string;
  /** How many parts a search shows out of how many the list holds; null while not searching. */
  readonly found: { readonly shown: number; readonly total: number } | null;
  readonly onQueryChange: (query: string) => void;
  readonly onOpenFirst: () => void;
  readonly onFocusFirst: () => void;
}) {
  const gt = useGT();
  const label = gt`Find a part`;
  return (
    <InputGroup role="search" aria-label={label} data-ink-parts-search className="basis-full">
      <InputGroupAddon>
        <SearchIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        size="sm"
        value={query}
        aria-label={label}
        aria-keyshortcuts="/"
        placeholder={label}
        maxLength={120}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          // Enter and Escape mid-composition belong to the input method, not to the search;
          // still stop Escape from bubbling to the narrow RightPanelSheet.
          if (event.nativeEvent.isComposing || event.keyCode === 229) {
            if (event.key === "Escape") event.stopPropagation();
            return;
          }
          if (event.key === "Escape" && query) {
            // The narrow right panel is a Sheet that closes on a document-level Escape.
            event.preventDefault();
            event.stopPropagation();
            onQueryChange("");
          } else if (event.key === "Enter" && query.trim()) {
            event.preventDefault();
            onOpenFirst();
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            onFocusFirst();
          }
        }}
      />
      {found && found.shown > 0 ? (
        <InputGroupAddon align="inline-end">
          <span
            data-ink-parts-found
            className="text-xs whitespace-nowrap text-muted-foreground tabular-nums"
          >
            {gt`${{ shown: found.shown }} of ${{ total: found.total }}`}
          </span>
        </InputGroupAddon>
      ) : query ? null : (
        <InputGroupAddon align="inline-end" className="pointer-coarse:hidden">
          <Kbd aria-hidden>/</Kbd>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}

/**
 * Ink Build's Parts surface in T3's right panel: the whole order by vendor or as one sortable
 * sheet, and any part on its own in place, so its details sit beside the part shown in 3D.
 * Opening a part from the list moves focus to Back; Escape or Back returns to that part's row.
 */
export function InkPartsSidebarPanel({
  onFocusPart,
}: {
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
  const listRef = useRef<HTMLDivElement | null>(null);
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
  const ready = !loading && !failed && !unavailable;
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
    setPartKey(line.benchName !== null ? line.key : line.partId);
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
    returnKeyRef.current = null;
    shownKeyRef.current = null;
    // A part that vanished under its detail took the focused Back button with it.
    const lostFocus = shown !== null && document.activeElement === document.body;
    if (closed !== null || lostFocus) returnToRow(list, closed ?? shown);
  };
  const firstOpener = () => listRef.current?.querySelector<HTMLElement>("[data-part-open]") ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears external procurement store selection once a settled refresh confirms the part was removed, so it cannot reopen if it returns later
  useEffect(() => {
    if (settled && partKey !== null && openPart === null) {
      setPartKey(null);
    }
  }, [settled, partKey, openPart, setPartKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the order once when the surface mounts, in case the model card never pre-warmed it
  useEffect(() => {
    useInkProcurementStore.getState().warm();
  }, []);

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
          // The narrow right panel is a Sheet that closes on a document-level Escape.
          event.preventDefault();
          event.stopPropagation();
          closePart();
        }}
      >
        <div className={FILE_SURFACE_SUBHEADER_CLASS} data-surface-subheader>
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
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="w-full max-w-md px-4 pt-1 pb-4">
            <InkPartDetail
              key={`${scope}\0${openPart.partId}`}
              compact
              part={{
                ...openPart,
                price: linePrice(openPart) ?? (openPart.inCartQuote ? gt`In the cart total` : null),
              }}
              onFocusPart={onFocusPart}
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
  const allVendorGroups = [...view.buyGroups, ...view.makeGroups];
  const buyGroups =
    layout !== "vendor" || effectiveFilter === "make"
      ? []
      : effectiveFilter === "buy"
        ? matchingGroups(
            allVendorGroups,
            (line) => line.category === "buy" && (!matches || matches(line)),
          )
        : matches
          ? matchingGroups(view.buyGroups, matches)
          : view.buyGroups;
  const makeGroups =
    layout !== "vendor" || effectiveFilter === "buy"
      ? []
      : effectiveFilter === "make"
        ? matchingGroups(
            allVendorGroups,
            (line) => line.category === "make" && (!matches || matches(line)),
          )
        : matches
          ? matchingGroups(view.makeGroups, matches)
          : view.makeGroups;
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
  let body: ReactNode;
  if (unavailable || failed) {
    body = (
      <Quiet>
        <span>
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
      <div aria-busy className="space-y-2 px-4 pt-2 pb-4">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
      </div>
    );
  } else if (noMatches) {
    body = (
      <Quiet>
        <span className="max-w-full truncate">
          {gt`No parts match “${{ query: query.trim() }}”`}
        </span>
        <InlineButton tone="muted" onClick={() => setQuery("")}>
          {gt`Clear search`}
        </InlineButton>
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
            {buyGroups.map((group) => (
              <VendorGroupSection
                key={group.key}
                group={group}
                actions={actions}
                onOpenPart={openLine}
              />
            ))}
          </>
        ) : null}
        {makeGroups.length > 0 ? (
          <>
            <CategoryDivider category="make" count={makeCount} action={<EditShopProfileLink />} />
            {makeGroups.map((group) => (
              <VendorGroupSection
                key={group.key}
                group={group}
                actions={actions}
                onOpenPart={openLine}
              />
            ))}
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
      <div
        className={cn(
          FILE_SURFACE_SUBHEADER_CLASS,
          "h-auto flex-wrap justify-between gap-2 py-1.5 in-data-[preview-panel-mode=inline]:mb-0 in-data-[preview-panel-mode=inline]:h-auto",
        )}
        data-surface-subheader
      >
        <ToggleGroup
          aria-label={gt`Layout`}
          variant="segmented"
          value={[layout]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "vendor" || value === "sheet") setLayout(value);
          }}
        >
          <Toggle value="vendor">{gt`By vendor`}</Toggle>
          <Toggle value="sheet">{gt`Spreadsheet`}</Toggle>
        </ToggleGroup>
        {ready && hasBothCategories ? (
          <ToggleGroup
            aria-label={gt`Filter parts`}
            data-ink-parts-filter={effectiveFilter}
            variant="segmented"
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
        {ready && searchable ? (
          <PartSearch
            query={query}
            found={found}
            onQueryChange={setQuery}
            onOpenFirst={() => firstOpener()?.click()}
            onFocusFirst={() => firstOpener()?.focus()}
          />
        ) : null}
      </div>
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
            <div role="alert" className="px-4 py-2 text-xs text-destructive">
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
          <div className="flex min-w-0 flex-col">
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
