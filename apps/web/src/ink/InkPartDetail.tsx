import { PartBuild } from "./printers/PartBuild";
import { part as gtPart, plural, useGT } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, ChevronRightIcon, FileTextIcon } from "lucide-react";
import { useLayoutEffect, useState } from "react";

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
  const checks = <ProblemList problems={part.problems ?? []} showParts={false} className="mt-3" />;
  const specActionHint = gt`Open manufacturer specifications`;
  const inModel = part.usedIn.length;
  const inspectPart = useInkViewerStore((state) => state.inspectPart);
  const [place, setPlace] = useState(() => {
    const selected = useInkViewerStore.getState().selectedPart?.part;
    return (
      part.usedIn.find((path) => selected && matchesPartPath(path, selected)) ??
      part.usedIn[0] ??
      null
    );
  });
  const current = place && part.usedIn.includes(place) ? place : part.usedIn[0];
  const { shown, next } = stepInstances(part.usedIn, current ?? null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the mounted detail owns temporary viewport overrides, including across live scene replacements
  useLayoutEffect(() => {
    if (!onFocusPart) return;
    if (inspectPart) return inspectPart(current ?? part.name, onFocusPart);
    if (current) onFocusPart(current);
  }, [current, part.name, onFocusPart, inspectPart]);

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
    <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{review.value}</p>
  ) : null;
  const filteredDetails = part.details.filter(
    (entry) =>
      entry !== review &&
      !(vendorKey && entry.label === makerLabel && entry.value.trim().toLowerCase() === vendorKey),
  );
  const facts = [
    ...(typeof part.quantity === "number"
      ? [{ label: gt`Quantity`, value: String(part.quantity) }]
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
                  "group inline-flex items-baseline gap-1 rounded-sm underline-offset-4 hover:underline",
                )}
              />
            }
          >
            <span>{partDisplayName(part)}</span>
            <ArrowUpRightIcon
              aria-hidden
              className="size-3.5 shrink-0 self-center text-muted-foreground transition-colors group-hover:text-foreground"
            />
          </SharedTooltipTrigger>
        ) : (
          partDisplayName(part)
        )}
      </h2>
      {part.partNumber ? (
        <button
          type="button"
          className={cn(
            INK_INSET_FOCUS_RING,
            "group inline-flex cursor-copy items-center gap-1.5 rounded-sm text-muted-foreground tabular-nums hover:text-foreground",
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
              <span className="text-xs">{gt`Copied`}</span>
            </>
          ) : null}
        </button>
      ) : part.spec && !part.machinedPart ? (
        <p className={cn("text-muted-foreground", compact ? "mt-0.5 text-xs" : "mt-1 text-sm")}>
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
      <dt className="text-muted-foreground">{entry.label}</dt>
      <dd className="tabular-nums wrap-anywhere">
        {entry.label === notesLabel ? (
          <InkClampedText full={entry.value}>{entry.value}</InkClampedText>
        ) : (
          entry.value
        )}
      </dd>
    </div>
  ));

  if (compact) {
    return (
      <div className={cn("flex min-w-0 flex-col", className)}>
        {heading}
        {part.vendor || specUrl ? (
          <div className="mt-3 flex min-h-7 min-w-0 flex-wrap items-center justify-between gap-2">
            {part.vendor ? <InkVendorLogo vendor={part.vendor} /> : <span />}
            <div className="flex flex-wrap items-center gap-3">
              {specUrl ? (
                <SharedTooltipTrigger
                  label={specActionHint}
                  side="top"
                  render={
                    <InlineButton
                      tone="muted"
                      className="text-xs"
                      render={
                        <a
                          href={specUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-description={specActionHint}
                        />
                      }
                      onClick={openVendorLink(specUrl)}
                    />
                  }
                >
                  <FileTextIcon aria-hidden className="size-3" />
                  {gt`Specs / Datasheet`}
                </SharedTooltipTrigger>
              ) : null}
            </div>
          </div>
        ) : null}
        {checks}
        <PartBuild part={part} />
        {part.trust && <PartTrustDetails trust={part.trust} />}
        {facts.length > 0 || showCompactInModel ? (
          <dl className="mt-3 border-t border-border text-xs">
            {factRows}
            {showCompactInModel ? (
              <div className="grid grid-cols-[5.25rem_minmax(0,1fr)] gap-x-3 py-1.5">
                <dt className="text-muted-foreground">{gt`In model`}</dt>
                <dd className="flex flex-wrap justify-between gap-1 tabular-nums">
                  <span>{inModelLabel}</span>
                  {nextInstance}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        {reviewNote}
      </div>
    );
  }

  const rest = (
    <>
      {part.vendor || specUrl ? (
        <div className="mt-5 flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {part.vendor ? <InkVendorLogo vendor={part.vendor} size="header" /> : <span />}
          <div className="flex flex-wrap items-center gap-2">
            {specUrl ? (
              <SharedTooltipTrigger
                label={specActionHint}
                side="top"
                render={
                  <Button
                    variant="ghost"
                    size="sm"
                    render={
                      <a
                        href={specUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-description={specActionHint}
                      />
                    }
                    onClick={openVendorLink(specUrl)}
                  />
                }
              >
                <FileTextIcon />
                {gt`Specs / Datasheet`}
              </SharedTooltipTrigger>
            ) : null}
          </div>
        </div>
      ) : null}

      {checks}
      <PartBuild part={part} />
      {part.trust && <PartTrustDetails trust={part.trust} />}
      {facts.length > 0 || inModel > 0 ? (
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
    </>
  );

  return (
    <div className={cn("mx-auto w-full max-w-xl", className)}>
      {heading}
      {rest}
    </div>
  );
}
