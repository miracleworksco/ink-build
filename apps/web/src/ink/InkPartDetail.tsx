import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  ScanSearchIcon,
} from "lucide-react";
import { useLayoutEffect, useState } from "react";

import { cn } from "../lib/utils";
import { Button, InlineButton } from "../components/ui/button";
import { openVendorLink, useCopied } from "./inkBuyHelpers";
import { PartTrustDetails } from "./InkPartTrust";
import { ProblemList } from "./InkProblemList";
import type { OrderProblem } from "./inkProcurement.checks";
import { useInkViewerStore, matchesPartPath } from "./viewer/viewerStore";
import { resolvePartUrls, type PartFacts } from "./inkProcurement.facts";
import { InkPartThumbnail } from "./InkPartThumbnail";
import { PartBuild } from "./printers/PartBuild";
import { partLabel, printHeading } from "./inkPartLabels";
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
  readonly missingSku?: boolean;
  readonly notInCart?: boolean;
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

interface InkPartDetailProps {
  /** An earlier revision's part: its links lead nowhere, so they cannot be dragged or opened. */
  readonly outdated?: boolean;
  readonly part: InkPartDetailPart;
  /** Shows the part in the 3D viewer, given one of its instance paths. Without it only the count shows. */
  readonly onFocusPart?: (instancePath: string) => void;
}

function SourcingWarnings({ part }: { part: InkPartDetailPart }) {
  const gt = useGT();
  if (!part.missingSku && !part.notInCart) return null;
  return (
    <p className="mt-2 text-xs text-warning-foreground">
      {[part.missingSku && gt`Missing SKU`, part.notInCart && gt`Not in cart`]
        .filter(Boolean)
        .join(" · ")}
    </p>
  );
}

/** Highlight every placement without moving the camera until the user requests a closer view. */
function PartInspection({ part, onFocusPart }: InkPartDetailProps) {
  const gt = useGT();
  const displayName = partLabel(part);
  const inspectParts = useInkViewerStore((state) => state.inspectParts);
  const inspectPart = useInkViewerStore((state) => state.inspectPart);
  const selected = useInkViewerStore((state) => state.selectedPart?.part ?? null);
  const picked = selected && part.usedIn.find((path) => matchesPartPath(path, selected));
  const [place, setPlace] = useState<string | null>(null);
  const [followed, setFollowed] = useState(selected);
  if (selected !== followed) {
    setFollowed(selected);
    if (place && picked) setPlace(picked);
  }
  const current = place && part.usedIn.includes(place) ? place : null;
  const { shown, next } = stepInstances(part.usedIn, current);
  // A refreshed list of placements must not restart the flight to the same path.
  const target = current ?? part.usedIn;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- temporarily emphasize the order line or inspect a single placement on the live viewer
  useLayoutEffect(() => {
    if (!onFocusPart) return;
    if (typeof target !== "string") return inspectParts?.(target, displayName);
    if (inspectPart) return inspectPart(target, displayName, onFocusPart);
    onFocusPart(target);
  }, [target, displayName, onFocusPart, inspectPart, inspectParts]);

  if (!onFocusPart || !next) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <InlineButton tone="muted" onClick={() => setPlace(current ? null : picked || next)}>
        <ScanSearchIcon aria-hidden className="size-3.5" />
        {current ? gt`Back to assembly` : gt`Show in 3D`}
      </InlineButton>
      {shown !== null && part.usedIn.length > 1 && (
        <InlineButton tone="muted" onClick={() => setPlace(next)}>
          <span className="sr-only">{gt`Show next in 3D`}</span>
          <span className="tabular-nums">
            {gt`${{ index: shown + 1 }} of ${{ count: part.usedIn.length }}`}
          </span>
          <ChevronRightIcon aria-hidden className="size-3" />
        </InlineButton>
      )}
    </div>
  );
}

export function InkPartDetail(props: InkPartDetailProps) {
  const { part, outdated = false } = props;
  /** Without an address a link still reads as one and keeps the focus. */
  const to = (url: string) =>
    outdated
      ? { role: "link", "aria-disabled": true, tabIndex: 0 }
      : { href: url, target: "_blank", rel: "noopener noreferrer" };
  const gt = useGT();
  const { copied, copy } = useCopied();
  const displayName = partLabel(part);
  const make = part.category === "make" || part.source !== "buy";
  const { purchaseUrl, specUrl } = resolvePartUrls({
    purchaseUrl: part.purchaseUrl,
    explicitUrl: part.url,
    specUrl: part.specUrl,
  });
  const source = !make && purchaseUrl;
  const getFact = (label: string) => part.details.find((entry) => entry.label === label)?.value;
  const pack = getFact(gt`Order`);
  const date = getFact(gt`Catalog date`);
  const estimate = getFact(gt`Estimate`);
  const stock = !make && getFact(gt`Stock`);
  const process = part.source === "print" ? (printHeading(part, gt) ?? part.spec) : part.spec;
  const visible = new Set([gt`Order`, gt`Catalog date`]);
  if (stock) visible.add(gt`Stock`);
  if (part.shopPrep) visible.add(gt`Shop prep`);
  const details = part.details.filter(
    (entry) =>
      !entry.advisory &&
      !visible.has(entry.label) &&
      !(
        entry.label === gt`Maker` &&
        entry.value.trim().toLowerCase() === part.vendor?.trim().toLowerCase()
      ),
  );
  const inModel = part.usedIn.length;
  return (
    <div className="min-w-0 pt-1 text-sm">
      <div className="flex items-center gap-3">
        <InkPartThumbnail
          kind={part.kind}
          src={part.thumbnailUrl}
          className="size-20 rounded-xl [&_svg]:size-10"
        />
        <div className="min-w-0 space-y-1">
          {process || make ? (
            <p className="text-xs font-medium wrap-anywhere text-muted-foreground">
              {process ?? gt`Make`}
            </p>
          ) : null}
          <h2 className="text-base leading-snug font-semibold wrap-anywhere">{displayName}</h2>
          {part.partNumber ? (
            <button
              type="button"
              className={cn(
                INK_INSET_FOCUS_RING,
                "inline-flex max-w-full cursor-copy items-center gap-1.5 text-start text-xs text-muted-foreground hover:text-foreground",
              )}
              aria-label={gt`Copy part number ${{ partNumber: part.partNumber }}`}
              onClick={() => copy("part-number", part.partNumber ?? "")}
            >
              <span className="wrap-anywhere">{part.partNumber}</span>
              {copied === "part-number" ? (
                <>
                  <CheckIcon aria-hidden className="size-3 shrink-0 text-success" />
                  <span role="status" className="sr-only">{gt`Copied`}</span>
                </>
              ) : (
                <CopyIcon aria-hidden className="size-3 shrink-0" />
              )}
            </button>
          ) : null}
          {!source && part.vendor ? (
            <p className="text-xs text-muted-foreground">{part.vendor}</p>
          ) : null}
        </div>
      </div>
      <PartInspection {...props} />
      <div className="mt-5 flex flex-wrap items-baseline justify-between gap-2 tabular-nums">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          {part.quantity != null && (
            <span className="font-medium">{gt`${{ count: part.quantity }} needed`}</span>
          )}
          {inModel > 0 && inModel !== part.quantity && (
            <span className="text-muted-foreground">{gt`${{ count: inModel }} in model`}</span>
          )}
          {pack && <span className="text-muted-foreground">{gt`Buy ${{ pack }}`}</span>}
        </div>
        {part.price && <span className="text-base font-semibold">{part.price}</span>}
      </div>
      {date || estimate ? (
        <p className="mt-0.5 text-xs text-muted-foreground">
          {date ? gt`Catalog estimate · ${{ date }}` : gt`Budget estimate`}
        </p>
      ) : null}
      {part.priceTerms && <p className="mt-1 text-xs text-muted-foreground">{part.priceTerms}</p>}
      {source || specUrl ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {source && (
            <Button
              variant="outline"
              size="sm-multiline"
              className="max-w-full wrap-anywhere"
              render={<a {...to(source)} aria-description={gt`Open vendor product page`} />}
              onClick={openVendorLink(source)}
            >
              {part.vendor ? gt`View on ${{ vendor: part.vendor }}` : gt`View product`}
              <ArrowUpRightIcon aria-hidden />
            </Button>
          )}
          {specUrl && (
            <InlineButton
              render={
                <a {...to(specUrl)} aria-description={gt`Open manufacturer specifications`} />
              }
              onClick={openVendorLink(specUrl)}
            >
              {gt`Specifications`}
              <ArrowUpRightIcon aria-hidden className="size-3" />
            </InlineButton>
          )}
        </div>
      ) : null}
      {!make && part.alternateSuppliers?.length ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
          {gt`Other suppliers`}
          {part.alternateSuppliers.map(({ vendor, url }) => (
            <InlineButton key={url} render={<a {...to(url)} />} onClick={openVendorLink(url)}>
              {vendor}
              <ArrowUpRightIcon aria-hidden className="size-3" />
            </InlineButton>
          ))}
        </div>
      ) : null}
      {!make && !source && !part.vendor && (
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          {inModel
            ? gt`Modeled in this design. No supplier matched yet.`
            : gt`No supplier matched yet.`}
        </p>
      )}
      {stock && <p className="mt-2 text-xs text-warning-foreground">{stock}</p>}
      <SourcingWarnings part={part} />
      {part.shopPrep && (
        <p className="mt-2 text-xs text-warning-foreground">
          {gt`Shop prep`} · {part.shopPrep}
        </p>
      )}
      {part.details
        .filter((entry) => entry.advisory)
        .map((entry) => (
          <p key={entry.value} className="mt-2 text-xs text-warning-foreground">
            {entry.value}
          </p>
        ))}
      <ProblemList problems={part.problems ?? []} showParts={false} className="mt-3" />
      <PartBuild part={part} />
      {details.length > 0 && (
        <details className="mt-4 border-t border-border/60 text-xs">
          <summary className="cursor-pointer py-3 font-medium">{gt`Technical details`}</summary>
          <dl className="space-y-2 pb-2">
            {details.map((entry) => (
              <div
                key={JSON.stringify([entry.label, entry.value])}
                className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3 leading-relaxed wrap-anywhere"
              >
                <dt className="text-muted-foreground">{entry.label}</dt>
                <dd>{entry.value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {part.trust && <PartTrustDetails trust={part.trust} />}
    </div>
  );
}
