import { PartBuild } from "./printers/PartBuild";
import { part as gtPart, plural, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  FileTextIcon,
} from "lucide-react";
import { useLayoutEffect, useState } from "react";

import { getActiveLocale } from "../i18n/messages";
import { cn } from "../lib/utils";
import { Button, InlineButton } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { openVendorLink, useCopied } from "./inkBuyHelpers";
import { InkClampedText } from "./InkClampedText";
import { PartTrustDetails } from "./InkPartTrust";
import { ProblemList } from "./InkProblemList";
import type { OrderProblem } from "./inkProcurement.checks";
import { useInkViewerStore, matchesPartPath } from "./viewer/viewerStore";
import { partDisplayName, resolvePartUrls, type PartFacts } from "./inkProcurement.facts";
import { InkVendorLogo } from "./InkVendorLogo";
import { INK_INSET_FOCUS_RING } from "./inkFocus";

/** One part, as any Ink Build view or agent can hand it over: `PartFacts` plus where it is bought. */
export interface InkPartDetailPart extends PartFacts {
  readonly name: string;
  readonly partId?: string;
  readonly vendor?: string | null;
  readonly quantity?: number;
  readonly packQty?: number | null;
  /** Already formatted, such as "$28.60". */
  readonly price?: string | null;
  readonly priceTerms?: string | null;
  /** What the vendor's checks said about this part. */
  readonly problems?: readonly OrderProblem[];
}

/** Keep the current placement across a reorder, and wrap to the first after the last. */
export function stepInstances(
  places: readonly string[],
  shownPlace: string | null,
): { readonly shown: number | null; readonly next: string | null } {
  const index = shownPlace === null ? -1 : places.indexOf(shownPlace);
  return {
    shown: index === -1 ? null : index,
    next: places[index === -1 ? 0 : (index + 1) % places.length] ?? null,
  };
}

export function InkPartDetail({
  part,
  onFocusPart,
  compact = false,
  className,
}: {
  readonly part: InkPartDetailPart;
  /** Shows the part in the 3D viewer, given one of its instance paths. Without it only the count shows. */
  readonly onFocusPart?: (instancePath: string) => void;
  readonly compact?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const { copied, copy } = useCopied();
  const { purchaseUrl: product, specUrl } = resolvePartUrls({
    purchaseUrl: part.purchaseUrl,
    explicitUrl: part.url,
    specUrl: part.specUrl,
  });
  const isMake = part.category === "make" || part.source !== "buy";
  const purchaseUrl = isMake ? null : product;
  const buyActionHint = gt`Open vendor product page`;
  const specActionHint = gt`Open manufacturer specifications`;
  const inModel = part.usedIn.length;
  const displayName = partDisplayName(part);
  const inspectPart = useInkViewerStore((state) => state.inspectPart);
  const selected = useInkViewerStore((state) => state.selectedPart?.part ?? null);
  const placeOf = (path: string | null) =>
    path === null ? undefined : part.usedIn.find((query) => matchesPartPath(query, path));
  const [place, setPlace] = useState(() => placeOf(selected) ?? part.usedIn[0] ?? null);
  // Picking another of this part's places in 3D moves the detail there too.
  const [followed, setFollowed] = useState(selected);
  if (selected !== followed) {
    setFollowed(selected);
    const picked = placeOf(selected);
    if (picked !== undefined && picked !== place) setPlace(picked);
  }
  const current = place && part.usedIn.includes(place) ? place : part.usedIn[0];
  const { shown, next } = stepInstances(part.usedIn, current ?? null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the mounted detail owns temporary viewport overrides, including across live scene replacements
  useLayoutEffect(() => {
    if (!onFocusPart) return;
    if (inspectPart) return inspectPart(current ?? part.name, displayName, onFocusPart);
    if (current) onFocusPart(current);
  }, [current, part.name, displayName, onFocusPart, inspectPart]);

  const nextInstance =
    onFocusPart && inModel > 1 && shown !== null && next ? (
      <InlineButton tone="muted" onClick={() => setPlace(next)}>
        <span className="sr-only">{gt`Show next in 3D`}</span>
        <span className="ms-1 tabular-nums">
          {gt`${{ index: shown + 1 }} of ${{ count: inModel }}`}
        </span>
        <ChevronRightIcon aria-hidden className="size-3" />
      </InlineButton>
    ) : null;
  const vendorKey = part.vendor?.trim().toLowerCase() ?? "";
  const prepLabel = gt`Shop prep`;
  const makerLabel = gt`Maker`;
  const review = part.details.find((entry) => entry.advisory);
  const reviewNote = review ? (
    <p className="mt-3 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
      {review.value}
    </p>
  ) : null;
  const filteredDetails = part.details.filter(
    (entry) =>
      entry !== review &&
      !(vendorKey && entry.label === makerLabel && entry.value.trim().toLowerCase() === vendorKey),
  );
  const facts = [
    ...(typeof part.quantity === "number"
      ? [{ label: gt`Quantity`, value: part.quantity.toLocaleString(getActiveLocale()) }]
      : []),
    ...(part.price ? [{ label: gt`Price`, value: part.price }] : []),
    ...(part.priceTerms ? [{ label: gt`Price terms`, value: part.priceTerms }] : []),
    ...(part.shopPrep && !filteredDetails.some((entry) => entry.label === prepLabel)
      ? [{ label: prepLabel, value: part.shopPrep }]
      : []),
    ...filteredDetails,
  ];
  const notesLabel = gt`Notes`;
  const inModelLabel = gt`${plural(
    { count: inModel },
    {
      one: gtPart`${{ count: inModel }} in model`,
      other: gtPart`${{ count: inModel }} in model`,
    },
  )}`;

  const heading = (
    <div className="min-w-0">
      <div className="mb-1 text-xs text-muted-foreground">{isMake ? gt`Make` : gt`Buy`}</div>
      <h2
        className={cn(
          "leading-snug font-semibold text-balance wrap-anywhere",
          compact ? "text-base" : "text-xl",
        )}
      >
        {purchaseUrl ? (
          <SharedTooltipTrigger
            label={buyActionHint}
            side="top"
            render={
              <a
                href={purchaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-description={buyActionHint}
                onClick={openVendorLink(purchaseUrl)}
                className={cn(
                  INK_INSET_FOCUS_RING,
                  "group inline-flex max-w-full items-baseline gap-1 rounded-sm underline-offset-4 hover:underline",
                )}
              />
            }
          >
            <span>{displayName}</span>
            <ArrowUpRightIcon
              aria-hidden
              className="size-3.5 shrink-0 self-center text-muted-foreground transition-colors group-hover:text-foreground"
            />
          </SharedTooltipTrigger>
        ) : (
          displayName
        )}
      </h2>
      {part.partNumber ? (
        <button
          type="button"
          className={cn(
            INK_INSET_FOCUS_RING,
            "group inline-flex max-w-full cursor-copy text-start items-center gap-1.5 rounded-sm text-muted-foreground tabular-nums hover:text-foreground",
            compact ? "mt-0.5 text-xs" : "mt-1 text-sm",
          )}
          aria-label={gt`Copy part number ${{ partNumber: part.partNumber }}`}
          onClick={() => copy("part-number", part.partNumber ?? "")}
        >
          <span className="wrap-anywhere decoration-dotted underline-offset-4 group-hover:underline">
            {part.partNumber}
          </span>
          {copied === "part-number" ? (
            <>
              <CheckIcon aria-hidden className="size-3.5 text-success" />
              <span role="status" className="text-xs">{gt`Copied`}</span>
            </>
          ) : (
            <CopyIcon aria-hidden className="size-3 shrink-0" />
          )}
        </button>
      ) : part.spec && !part.machinedPart ? (
        <p
          className={cn(
            "wrap-anywhere text-muted-foreground",
            compact ? "mt-0.5 text-xs" : "mt-1 text-sm",
          )}
        >
          {part.spec}
        </p>
      ) : null}
    </div>
  );

  const showCompactInModel = inModel > 0 && (inModel > 1 || typeof part.quantity !== "number");
  const factRows = facts.map((entry) => (
    <div
      key={entry.label}
      className={cn(
        "grid border-b border-border",
        compact
          ? "grid-cols-[5.25rem_minmax(0,1fr)] gap-x-3 py-1.5 last:border-b-0"
          : "grid-cols-[7.5rem_minmax(0,1fr)] gap-x-4 py-2",
      )}
    >
      <dt className="wrap-anywhere text-foreground/75">{entry.label}</dt>
      <dd className="tabular-nums wrap-anywhere">
        {entry.label === notesLabel ? (
          <InkClampedText full={entry.value}>{entry.value}</InkClampedText>
        ) : (
          entry.value
        )}
      </dd>
    </div>
  ));

  const specLink = specUrl
    ? {
        render: (
          <a
            href={specUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-description={specActionHint}
          />
        ),
        onClick: openVendorLink(specUrl),
      }
    : null;

  return (
    <div className={cn(compact ? "flex min-w-0 flex-col" : "mx-auto w-full max-w-xl", className)}>
      {heading}
      {part.vendor || specLink ? (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between",
            compact ? "mt-2 min-h-7 min-w-0 gap-2" : "mt-5 min-h-8 gap-x-4 gap-y-2",
          )}
        >
          {part.vendor ? (
            <InkVendorLogo vendor={part.vendor} size={compact ? "row" : "header"} />
          ) : (
            <span />
          )}
          <div className={cn("flex flex-wrap items-center", compact ? "gap-3 text-xs" : "gap-2")}>
            {specLink ? (
              <SharedTooltipTrigger
                label={specActionHint}
                side="top"
                render={
                  compact ? (
                    <InlineButton tone="muted" {...specLink} />
                  ) : (
                    <Button variant="ghost" size="sm" {...specLink} />
                  )
                }
              >
                {compact ? <FileTextIcon aria-hidden className="size-3" /> : <FileTextIcon />}
                {gt`Specs / Datasheet`}
              </SharedTooltipTrigger>
            ) : null}
          </div>
        </div>
      ) : null}
      <ProblemList problems={part.problems ?? []} showParts={false} className="mt-3" />
      <PartBuild part={part} />
      {part.trust && <PartTrustDetails trust={part.trust} />}
      {compact ? (
        <>
          {facts.length > 0 ? (
            <dl className="mt-3 border-t border-border text-xs">{factRows}</dl>
          ) : null}
          {showCompactInModel ? (
            <p className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-1.5 text-xs tabular-nums">
              <span className="text-foreground/75">{inModelLabel}</span>
              {nextInstance}
            </p>
          ) : null}
        </>
      ) : facts.length > 0 || inModel > 0 ? (
        <div className="mt-5 border-t border-border text-sm">
          {facts.length > 0 ? <dl>{factRows}</dl> : null}
          {inModel > 0 ? (
            <p className="flex items-center justify-between gap-4 border-b border-border py-2">
              <span className="text-muted-foreground tabular-nums">{inModelLabel}</span>
              {nextInstance}
            </p>
          ) : null}
        </div>
      ) : null}
      {reviewNote}
    </div>
  );
}
