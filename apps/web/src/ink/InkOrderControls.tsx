import { part, plural, useGT } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, EllipsisIcon } from "lucide-react";
import { type MouseEvent, type ReactElement } from "react";

import { useInkAccount } from "../cloud/inkAccount";
import { hasInkAccountConfig } from "../cloud/publicConfig";
import { useInkSignIn } from "../components/account/useInkSignIn";
import { Button, InlineButton } from "../components/ui/button";
import { cn } from "../lib/utils";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Spinner } from "../components/ui/spinner";
import { toastManager } from "../components/ui/toast";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { useNowMinute } from "../hooks/useNowMinute";
import { useFormattingLocale } from "../i18n/I18nProvider";
import { readLocalApi } from "../localApi";
import { downloadText, openExternalUrl, openVendorLink, useCopied } from "./inkBuyHelpers";
import { canGetQuote, vendorActions, type VendorAction } from "./inkProcurement.actions";
import { buildOrderView, type OrderGroup, type OrderLine } from "./inkProcurement.logic";
import { formatMoney, summarizeBom } from "./inkProcurement.money";
import { estimatesOnly, formatQuoteDay } from "./inkProcurement.quote";
import {
  bomReportOf,
  livePricesStale,
  planStateOf,
  useInkProcurementStore,
  type LiveConsent,
  type LiveState,
} from "./useInkProcurement";
import { matchesPartPath } from "./viewer/viewerStore";

/**
 * Order controls for the Parts tab's By vendor and Spreadsheet layouts: the order itself, each
 * vendor's checkout button and overflow, and the whole-order menu and status.
 */

export function linePrice(line: OrderLine): string | null {
  return line.cost === null ? null : formatMoney(line.cost, line.currency);
}

/** The order line a part on screen belongs to: its exact path, else its group's, else its name. */
export function lineAtPath(lines: readonly OrderLine[], path: string): OrderLine | undefined {
  return (
    lines.find((line) => line.usedIn.includes(path)) ??
    lines.find((line) => line.usedIn.some((query) => matchesPartPath(query, path))) ??
    lines.find((line) => !line.usedIn.length && matchesPartPath(line.name, path))
  );
}

/** What names `line` as the part open in Parts. */
export function partKeyOf(line: OrderLine): string {
  return line.benchName !== null ? line.key : line.partId;
}

export interface ActionContext {
  readonly live: LiveState;
  /** The parts in view are an earlier revision's: they can be read, but not copied or bought. */
  readonly outdated: boolean;
  readonly copied: string | null;
  readonly copy: (key: string, text: string, after?: () => void) => void;
  /** Asks one vendor live, once the buyer agrees to what that sends. */
  readonly runLive: (options: { vendor: string; refresh?: boolean }) => void;
}

/** This shop gives a budget estimate: it gets no part files and builds no cart. */
const estimatesFrom = (group: OrderGroup) =>
  group.handoffs.length > 0 && group.handoffs.every(estimatesOnly);

/** Asks suppliers live, saying first exactly what leaves this machine and who gets it. */
function useAskLive(view: {
  readonly sendsPartFiles: boolean;
  readonly estimateVendor: string | null;
  readonly checksStores: boolean;
  readonly groups: readonly OrderGroup[];
}) {
  const gt = useGT();
  const runLive = useInkProcurementStore((state) => state.runLive);
  const carts = gt`It only makes draft carts: nothing is ordered or paid.`;
  const lookup = gt`No part files are sent, and nothing is ordered or paid.`;
  const confirm = async (title: string, sends: string, safe: string) =>
    (await readLocalApi()?.dialogs.confirm(`${title}\n${sends} ${safe}`, {
      initialFocus: "confirm",
    })) === true;
  const estimateSends = (vendor: string) =>
    gt`Ink Build sends the dimensions, materials, finishes and quantities planned for ${{ vendor }} to that shop through Ink Cloud.`;
  const wholeTitle = gt`Check live prices for the whole order?`;
  const storesGet = gt`Ink Build sends this order’s part numbers and quantities to its suppliers through Ink Cloud.`;
  const wholeOrder = (options: { readonly refresh?: boolean } = {}) => {
    const { estimateVendor } = view;
    const custom = view.groups.some((group) => group.customFab);
    if (estimateVendor && !view.sendsPartFiles)
      return runLive({
        ...options,
        estimateVendor,
        consent: {
          key: "prices+estimates",
          ask: () =>
            confirm(
              view.checksStores
                ? wholeTitle
                : gt`Get an estimate from ${{ vendor: estimateVendor }}?`,
              [estimateSends(estimateVendor), ...(view.checksStores ? [storesGet] : [])].join(" "),
              lookup,
            ),
        },
      });
    return runLive(
      view.sendsPartFiles
        ? {
            ...options,
            confirmUpload: () =>
              confirm(
                gt`Get live quotes for the whole order?`,
                gt`Ink Build sends fabrication files, materials and quantities to outside shops through Ink Cloud, and part numbers and quantities to stores.` +
                  (estimateVendor ? ` ${estimateSends(estimateVendor)}` : ""),
                carts,
              ),
          }
        : {
            ...options,
            consent: {
              key: "prices",
              ask: () =>
                confirm(
                  custom ? gt`Check live store prices?` : wholeTitle,
                  custom ? `${storesGet} ${gt`Custom parts aren’t checked.`}` : storesGet,
                  lookup,
                ),
            },
          },
    );
  };
  const oneVendor = ({ vendor, ...options }: { vendor: string; refresh?: boolean }) => {
    const group = view.groups.find((group) => group.vendor === vendor && group.customFab);
    const estimate = group !== undefined && estimatesFrom(group);
    const files = group !== undefined && !estimate;
    const consent: LiveConsent = {
      key: `${files ? "files" : estimate ? "estimates" : "prices"}:${vendor}`,
      ask: () =>
        estimate
          ? confirm(gt`Get an estimate from ${{ vendor }}?`, estimateSends(vendor), lookup)
          : files
            ? confirm(
                gt`Get a live quote from ${{ vendor }}?`,
                gt`Ink Build sends the part files, materials and quantities planned for ${{ vendor }} to that shop through Ink Cloud.`,
                carts,
              )
            : confirm(
                gt`Check live prices at ${{ vendor }}?`,
                gt`Ink Build sends the part numbers and quantities planned for ${{ vendor }} to that supplier through Ink Cloud.`,
                lookup,
              ),
    };
    return runLive({ ...options, vendor, consent });
  };
  return { wholeOrder, oneVendor };
}

/** Why no supplier was asked, and the way forward when signing in is what is missing. */
function LiveRefused({
  live,
  onRetry,
}: {
  readonly live: Extract<LiveState, { status: "failed" }>;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const { isSignedIn } = useInkAccount();
  const { signIn, startingSignIn } = useInkSignIn();
  const { refusal } = live;
  const account = refusal === "signed-out" || refusal === "unauthorized";
  const signedOut = refusal === "signed-out" && !isSignedIn;
  const reason =
    refusal === "signed-out"
      ? signedOut
        ? gt`Sign in to your Ink Account for live prices and quotes.`
        : gt`You’re signed in. Try the live check again.`
      : refusal === "offline"
        ? gt`Ink is offline. Live prices and quotes are unavailable.`
        : refusal === "not-configured"
          ? gt`Live prices and quotes are turned off on this host.`
          : live.error;
  return (
    <>
      <span className="min-w-0 wrap-anywhere text-muted-foreground">{reason}</span>
      {account && !isSignedIn && !hasInkAccountConfig() ? (
        <span className="text-muted-foreground">
          {gt`Ink Account sign-in is not configured in this build.`}
        </span>
      ) : null}
      {account && hasInkAccountConfig() && (signedOut || refusal === "unauthorized") ? (
        <InlineButton disabled={startingSignIn} data-ink-live-signin="" onClick={signIn}>
          {gt`Sign in`}
        </InlineButton>
      ) : null}
      {refusal === "not-sent" || (account && isSignedIn) ? (
        <InlineButton tone="muted" onClick={onRetry}>
          {gt`Retry`}
        </InlineButton>
      ) : null}
    </>
  );
}

/** The order for the open model, kept on screen while a refresh runs, plus how far it got. */
export function useInkOrder() {
  const revision = useInkProcurementStore((state) => state.revision);
  const bom = useInkProcurementStore((state) => state.bom);
  const plan = useInkProcurementStore((state) => state.plan);
  const live = useInkProcurementStore((state) => state.live);
  const retryLoad = useInkProcurementStore((state) => state.retryLoad);

  const { copied, copy } = useCopied();

  const nowMinute = useNowMinute();
  const outdated = useInkProcurementStore((state) => state.partsOutdated);
  const planState = planStateOf(plan);
  const packet = planState?.packet ?? null;
  // The order can land before its own parts do. Never fill it in from an earlier revision's.
  const report = outdated && packet ? null : bomReportOf(bom);
  const view = buildOrderView(report, packet, revision, undefined, {
    live: planState?.mode === "quotes",
    // Follows the clock so a quote left on screen past its valid-until time stops reading as live.
    now: Date.parse(`${nowMinute}Z`),
  });
  const askLive = useAskLive(view);
  const bench = report ? summarizeBom(report).onBench : null;
  const everyLine = [
    ...view.groups.flatMap((group) => group.lines),
    ...(view.unsourced?.lines ?? []),
  ];

  // The order can supply the parts even when the list timed out.
  const empty = !report && !packet;
  const loading =
    empty && (bom.status === "loading" || plan.status === "idle" || plan.status === "loading");
  const failed = empty && !loading && (bom.status === "error" || plan.status === "error");

  const actions: ActionContext = {
    live,
    outdated,
    copied,
    copy,
    runLive: (options) => void askLive.oneVendor(options),
  };

  return {
    view,
    bomState: bom,
    planState: plan,
    sourceFile: report?.source_file,
    canAskLive: view.sendsPartFiles || view.estimateVendor !== null || view.checksStores,
    askLive: (options?: { readonly refresh?: boolean }) => void askLive.wholeOrder(options),

    bench,
    everyLine,
    canAct: packet !== null,
    // From the very order and parts on screen, so whatever can be saved or copied says it, even
    // while the parts reload or fail to.
    wiresNotCut: packet?.summary.wires_not_cut ?? report?.wires_not_cut,
    loading,
    failed,
    retryLoad: () => void retryLoad(),
    actions,
  };
}

/**
 * Where a live check stands for one vendor's section: `running` while it is being asked (or the
 * whole order is), `failed` with the reason when its own ask failed, and `stale` after a failed
 * whole-order check left every vendor's prices behind.
 */
export function vendorLive(
  group: OrderGroup,
  live: LiveState,
):
  | { readonly status: "running" }
  | { readonly status: "failed"; readonly error: string }
  | { readonly status: "stale" }
  | null {
  if (live.status === "idle") return null;
  if (live.vendor === null)
    return live.status === "running" ? live : livePricesStale(live) ? { status: "stale" } : null;
  if (live.vendor !== group.vendor) return null;
  // Nobody was asked, so the vendor's cart and files are as good as before.
  if (live.status === "failed" && live.refusal) return null;
  return live.status === "running" ? live : { status: "failed", error: live.error };
}

/**
 * A vendor's one button and overflow, and whether its section needs a button row at all. Only a
 * check that is asking this vendor right now takes them away: after a failed one, the cart and
 * files the vendor already gave still work.
 */
export function vendorCheckout(group: OrderGroup, live: LiveState) {
  const asking = vendorLive(group, live)?.status === "running";
  if (asking) return { primary: null, menu: [], shown: false };
  const { primary, menu } = vendorActions(group);
  const shown = group.vendor !== null && (primary !== null || menu.length > 0);
  return { primary, menu, shown };
}

/** Clipboard permission can take long enough for a refresh or model switch. */
function afterCopy(url: string) {
  const { plan, live } = useInkProcurementStore.getState();
  return () => {
    const current = useInkProcurementStore.getState();
    if (current.plan === plan && current.live === live) openExternalUrl(url);
  };
}

/** The single button a vendor gets, an action in its section or its name in the checkout bar. */
export function VendorButton({
  group,
  action,
  ctx,
  showVendor = false,
}: {
  readonly group: OrderGroup;
  readonly action: VendorAction;
  readonly ctx: ActionContext;
  readonly showVendor?: boolean;
}) {
  const gt = useGT();
  const vendor = group.vendor ?? "";
  const key = `${group.key}:${action.id}`;
  const done = ctx.copied === key;
  const exportPacket = useInkProcurementStore((state) => state.exportPacket);
  const face = showVendor ? <span className="min-w-0 truncate">{vendor}</span> : action.label;
  const size = showVendor ? ("lg" as const) : ("sm" as const);
  const hint = action.privateLink
    ? gt`Open the ${{ vendor }} draft cart. The link is private: anyone who has it can edit the cart.`
    : gt`${{ action: action.label }} at ${{ vendor }}`;
  let button: ReactElement;
  if (action.id === "download-files") {
    button = (
      <Button
        variant="outline"
        size={size}
        disabled={ctx.outdated}
        onClick={() => void exportPacket("vendor-files")}
      >
        {face}
      </Button>
    );
  } else if (action.url) {
    const url = action.url;
    const copyText = action.copyText;
    button = (
      <Button
        // A draft cart waiting at the vendor is the next step, so it reads as one.
        variant={action.privateLink && !showVendor ? "default" : "outline"}
        size={size}
        disabled={ctx.outdated}
        {...(!copyText && !ctx.outdated
          ? { render: <a href={url} target="_blank" rel="noopener noreferrer" /> }
          : {})}
        onClick={(event: MouseEvent) => {
          if (copyText) {
            event.preventDefault();
            ctx.copy(key, copyText, afterCopy(url));
            return;
          }
          openVendorLink(url)(event);
        }}
      >
        {face}
        {done ? <CheckIcon className="text-success" /> : <ArrowUpRightIcon />}
      </Button>
    );
  } else if (action.copyText) {
    const copyText = action.copyText;
    button = (
      <Button
        variant="outline"
        size={size}
        disabled={ctx.outdated}
        onClick={() => ctx.copy(key, copyText)}
      >
        {done && !showVendor ? gt`Copied` : face}
        {done ? <CheckIcon className="text-success" /> : null}
      </Button>
    );
  } else {
    return null;
  }
  const showTooltip = showVendor || action.privateLink;
  if (!showTooltip) return button;
  return <SharedTooltipTrigger render={button} label={hint} side="top" />;
}

export function VendorMenu({
  group,
  actions,
  ctx,
}: {
  readonly group: OrderGroup;
  readonly actions: readonly VendorAction[];
  readonly ctx: ActionContext;
}) {
  const gt = useGT();
  const vendor = group.vendor ?? "";
  if (actions.length === 0) return null;
  // The menu closes on pick, so a copy says so in a toast rather than on its row.
  const copyFromMenu = (text: string) => {
    const failed = () =>
      toastManager.add({ type: "error", title: gt`Couldn’t copy for ${{ vendor }}` });
    void writeTextToClipboard(text).then(
      (copied) =>
        copied ? toastManager.add({ type: "info", title: gt`Copied for ${{ vendor }}` }) : failed(),
      failed,
    );
  };
  const run = (action: VendorAction) => {
    if (action.download) {
      downloadText(action.download.filename, action.download.text, "text/csv");
    } else {
      if (action.copyText?.trim()) {
        if (action.url) ctx.copy(group.key, action.copyText, afterCopy(action.url));
        else copyFromMenu(action.copyText);
        return;
      }
      if (action.url) openExternalUrl(action.url);
    }
  };
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button variant="ghost-muted" size="icon-sm" aria-label={gt`More for ${{ vendor }}`} />
        }
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end" width="content">
        {actions.map((action) => (
          <MenuItem
            key={`${action.id}:${action.url ?? ""}`}
            disabled={ctx.outdated}
            onClick={() => run(action)}
          >
            <MenuItemLabel>{action.label}</MenuItemLabel>
            {action.url ? <ArrowUpRightIcon className="ms-auto" /> : null}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

/**
 * A vendor that quotes live gets one Get quote, across from its name. It asks that vendor alone;
 * every other section stays as it is and keeps working while it runs.
 */
export function VendorGetQuote({
  group,
  ctx,
}: {
  readonly group: OrderGroup;
  readonly ctx: ActionContext;
}) {
  const gt = useGT();
  const state = vendorLive(group, ctx.live);
  const vendor = group.vendor;
  const estimate = estimatesFrom(group);
  if (vendor === null) return null;
  if (ctx.live.status === "running" && ctx.live.vendor === vendor) {
    return (
      <span
        role="status"
        data-ink-vendor-quoting
        className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
      >
        <Spinner size="sm" />
        {gt`Getting quote…`}
      </span>
    );
  }
  // A failed whole-order check leaves this vendor's own Get quote as a way back to a live price.
  if ((state && state.status !== "stale") || !canGetQuote(group)) return null;
  // One live ask runs at a time; the server would turn a second one away.
  const busy = ctx.live.status === "running";
  return (
    <SharedTooltipTrigger
      label={
        estimate
          ? gt`Gets a budget estimate. No part files are sent.`
          : group.customFab
            ? gt`Gets live pricing and builds a private draft cart. Nothing is ordered.`
            : gt`Checks live prices and stock. Nothing is ordered.`
      }
      side="top"
      render={
        <Button
          size="sm"
          data-ink-get-quote
          disabled={busy}
          onClick={() => ctx.runLive({ vendor })}
        />
      }
    >
      {estimate ? gt`Get estimate` : gt`Get quote`}
    </SharedTooltipTrigger>
  );
}

/** A vendor's own failed quote, word for word, with a way to ask again. */
export function VendorQuoteFailure({
  group,
  ctx,
}: {
  readonly group: OrderGroup;
  readonly ctx: ActionContext;
}) {
  const gt = useGT();
  const { live } = ctx;
  const state = vendorLive(group, live);
  const vendor = group.vendor;
  if (vendor !== null && live.status === "failed" && live.refusal && live.vendor === vendor)
    return (
      <div
        role="alert"
        data-ink-live-refused={live.refusal}
        className="mx-2 mt-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs"
      >
        <LiveRefused live={live} onRetry={() => ctx.runLive({ vendor })} />
      </div>
    );
  if (state?.status !== "failed" || vendor === null) return null;
  return (
    <div
      role="alert"
      data-ink-vendor-quote-failed
      className="mx-2 mt-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-lg bg-destructive/8 px-2.5 py-2 text-xs"
    >
      <OrderNotice
        label={gt`Quote failed`}
        reason={state.error}
        className="text-destructive-foreground"
      />
      <InlineButton
        tone="muted"
        disabled={ctx.live.status === "running"}
        onClick={() => ctx.runLive({ vendor, refresh: true })}
      >
        {gt`Retry`}
      </InlineButton>
    </div>
  );
}

/** Keep brief vendor messages inline. Long reports and internal codes remain accessible on touch. */
export function OrderNotice({
  label,
  reason,
  className,
}: {
  readonly label: string;
  readonly reason: string | null;
  readonly className?: string;
}) {
  if (
    reason &&
    (reason.length > 90 || /[\n|]|\bE[A-Z]{3,}\b|\w_\w|\bink (buy|bom)\b/.test(reason))
  ) {
    return (
      <details className={cn("min-w-0 max-h-36 overflow-auto wrap-anywhere", className)}>
        <summary className="cursor-pointer">{label}</summary>
        <div className="mt-1 whitespace-pre-wrap">{reason}</div>
      </details>
    );
  }
  return (
    <span className={cn(className, "whitespace-normal wrap-anywhere")}>{reason || label}</span>
  );
}

/**
 * Where a vendor's price stands once it has been asked: how fresh the quote is, what each lead
 * time costs, and which of them the order's total uses.
 */
export function VendorQuote({
  group,
  ctx,
}: {
  readonly group: OrderGroup;
  readonly ctx: ActionContext;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const quote = group.quote;
  if (!quote || group.vendor === null) return null;
  const vendor = group.vendor;
  const until =
    quote.validUntil === null
      ? null
      : new Intl.DateTimeFormat(locale, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        }).format(quote.validUntil);
  const parts = quote.cartPartCount;
  const refresh = (
    <InlineButton
      tone="muted"
      disabled={ctx.live.status === "running"}
      onClick={() => ctx.runLive({ vendor, refresh: true })}
    >
      {gt`Refresh quote`}
    </InlineButton>
  );
  let status: ReactElement;
  switch (quote.state) {
    case "live":
      status = (
        <>
          <span className="font-medium text-success-foreground">{gt`Live quote`}</span>
          {until ? (
            <span className="text-muted-foreground">{gt`Valid until ${{ date: until }}`}</span>
          ) : null}
        </>
      );
      break;
    case "expired":
      status = (
        <>
          <span className="font-medium text-warning-foreground">
            {until ? gt`Quote expired ${{ date: until }}` : gt`Quote expired`}
          </span>
          {refresh}
        </>
      );
      break;
    case "pending":
      status = <span className="text-muted-foreground">{gt`Pricing pending`}</span>;
      break;
    case "blocked":
      return null;
    case "at-vendor":
      status = (
        <span className="text-muted-foreground">
          {gt`Upload files to ${{ vendor }} for a quote`}
        </span>
      );
      break;
  }
  return (
    <div data-ink-vendor-quote={quote.state} className="mx-2 mt-1.5 flex flex-col gap-1.5 text-xs">
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">{status}</p>
      {quote.leadTimes.length > 0 ? (
        <ul aria-label={gt`Lead time options`} className="flex flex-col tabular-nums">
          {quote.leadTimes.map((option) => {
            const ships = option.shipDate ? formatQuoteDay(option.shipDate, locale) : null;
            const days = option.businessDays;
            return (
              <li
                key={option.label}
                data-in-total={option.inTotal || undefined}
                className={cn(
                  "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 border-b border-border/60 py-1.5 last:border-0",
                  option.inTotal ? "text-foreground" : "text-muted-foreground",
                )}
              >
                <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-medium wrap-anywhere">
                  {option.label}
                  {option.inTotal ? (
                    <span className="shrink-0 rounded-full border border-border px-1.5 text-2xs font-medium text-foreground/80">
                      {gt`In total`}
                    </span>
                  ) : null}
                </span>
                <span className="col-span-full text-foreground/75 wrap-anywhere">
                  {days !== null
                    ? gt`${plural(
                        { count: days },
                        {
                          one: part`${{ count: days }} business day`,
                          other: part`${{ count: days }} business days`,
                        },
                      )}`
                    : null}
                  {ships ? (
                    <span>
                      {days !== null ? " · " : null}
                      {gt`ships ${{ date: ships }}`}
                    </span>
                  ) : null}
                </span>
                <span
                  className={cn(
                    "col-start-2 row-start-1 text-end",
                    option.inTotal && "font-medium",
                  )}
                >
                  {formatMoney(option.total, option.currency)}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {(quote.state === "live" || quote.state === "expired") &&
      (parts > 1 || quote.leadTimes.length > 1) ? (
        <p className="text-muted-foreground">
          {[
            parts > 1 ? gt`Total for ${{ parts }} parts` : null,
            quote.leadTimes.length > 1 ? gt`Choose lead time in cart` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
    </div>
  );
}

/** Whole-order actions that are not a vendor's: live prices and the saved packet. */
export function OrderMenu({
  canAct,
  canAskLive,
  onLive,
}: {
  readonly canAct: boolean;
  /** Some supplier in this order answers live. */
  readonly canAskLive: boolean;
  readonly onLive: (options?: { readonly refresh?: boolean }) => void;
}) {
  const gt = useGT();
  const plan = useInkProcurementStore((state) => state.plan);
  const live = useInkProcurementStore((state) => state.live);
  const exported = useInkProcurementStore((state) => state.exported);
  const exportPacket = useInkProcurementStore((state) => state.exportPacket);
  // One vendor's quote leaves the rest at catalog prices, so the whole order is still unchecked.
  const checked =
    plan.status === "ready" && (plan.value.mode === "prices" || plan.value.mode === "quotes");
  // A failed whole-order check leaves prices stale; the store refuses to save them until a
  // refresh, so offer that refresh (in the status line) instead of a Save that cannot work.
  const stale = livePricesStale(live);
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button variant="ghost-muted" size="icon-sm" aria-label={gt`More for this order`} />
        }
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end" side="top" width="content">
        <MenuItem
          disabled={!canAct || !canAskLive || live.status === "running"}
          onClick={() => onLive({ refresh: checked })}
        >
          <MenuItemLabel>{checked ? gt`Refresh live prices` : gt`Check live prices`}</MenuItemLabel>
        </MenuItem>
        <MenuItem
          disabled={!canAct || stale || exported.status === "saving"}
          onClick={() => void exportPacket()}
        >
          <MenuItemLabel>{gt`Save order packet`}</MenuItemLabel>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/**
 * Says something only while a whole-order job runs, fails or has just finished. Starting either
 * job clears the other's outcome in the store, so the latest one is what shows here.
 */
export function OrderStatus({
  onLive,
}: {
  readonly onLive: (options?: { readonly refresh?: boolean }) => void;
}) {
  const gt = useGT();
  const live = useInkProcurementStore((state) => state.live);
  const exported = useInkProcurementStore((state) => state.exported);
  const exportPacket = useInkProcurementStore((state) => state.exportPacket);
  const problems = useInkProcurementStore((state) => planStateOf(state.plan)?.problems === true);

  const { copied, copy } = useCopied();
  // One vendor's quote spins and fails in its own section; only the whole order's shows here.
  if (live.status === "running" && live.vendor === null) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Spinner size="sm" />
        <span className="truncate">{gt`Checking the whole order…`}</span>
      </span>
    );
  }
  if (exported.status === "saving") {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Spinner size="sm" />
        <span className="truncate">{gt`Saving…`}</span>
      </span>
    );
  }
  if (exported.status === "error") {
    return (
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <OrderNotice
          label={gt`Save failed`}
          reason={exported.error}
          className="text-destructive-foreground"
        />
        <InlineButton tone="muted" onClick={() => void exportPacket(exported.purpose)}>
          {gt`Retry`}
        </InlineButton>
      </div>
    );
  }
  if (exported.status === "saved") {
    return (
      <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        {exported.omissions?.length ? (
          <details className="max-h-36 overflow-auto text-warning-foreground">
            <summary>{gt`Saved with missing files (${{ count: exported.omissions.length }})`}</summary>
            {exported.omissions.map((note) => (
              <p key={note} className="whitespace-pre-wrap wrap-anywhere">
                {note}
              </p>
            ))}
          </details>
        ) : (
          <span>{gt`Saved`}</span>
        )}
        <InlineButton tone="muted" onClick={() => copy("export", exported.dir)}>
          {copied === "export" ? gt`Copied` : gt`Copy path`}
        </InlineButton>
      </span>
    );
  }
  if (live.status === "failed" && live.vendor === null && live.refusal) {
    return (
      <div
        role="alert"
        data-ink-live-refused={live.refusal}
        className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs"
      >
        <LiveRefused live={live} onRetry={() => onLive()} />
      </div>
    );
  }
  if (live.status === "failed" && live.vendor === null) {
    return (
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <OrderNotice
          label={gt`Refresh failed · Prices stale`}
          reason={gt`Prices are stale. ${{ reason: live.error }}`}
          className="text-destructive-foreground"
        />
        <InlineButton tone="muted" onClick={() => onLive({ refresh: true })}>
          {gt`Retry`}
        </InlineButton>
      </div>
    );
  }
  if (problems) {
    return (
      <div role="status" className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs">
        <span className="text-warning-foreground">{gt`Some shops reported problems.`}</span>
        <InlineButton tone="muted" onClick={() => onLive({ refresh: true })}>
          {gt`Retry`}
        </InlineButton>
      </div>
    );
  }
  return null;
}
