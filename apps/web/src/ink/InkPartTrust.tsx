import type { PartTrust, PartTrustSourceTier } from "@t3tools/contracts/inkPartTrust";
import { useGT } from "gt-react";
import { CircleAlertIcon } from "lucide-react";

function useSourceNames(): Record<PartTrustSourceTier, string> {
  const gt = useGT();
  return {
    "vendor-cad": gt`Vendor CAD`,
    "manufacturer-table": gt`Maker’s table`,
    standard: gt`Standard`,
    drawing: gt`Drawing`,
    listing: gt`Product listing`,
    visual: gt`Visual estimate`,
    fingerprinted: gt`Saved reference`,
    linked: gt`Link only`,
    unknown: gt`Source unknown`,
  };
}

function Breakdown({ trust }: { readonly trust: PartTrust }) {
  const gt = useGT();
  const names = useSourceNames();
  const { provenance: source, coverage } = trust;
  const geometry = {
    "vendor-cad-reference": gt`Vendor CAD reference`,
    "has-dimension-citation": gt`Cited dimensions`,
    envelope: gt`Outer dimensions only`,
    unverified: gt`Unverified`,
  };
  const mass = {
    covered: gt`Covered`,
    disputed: gt`Sources disagree`,
    missing: gt`Missing`,
    unchecked: gt`Not checked`,
  };
  const status = (value: boolean | null) =>
    value === null ? gt`Not checked` : value ? gt`Yes` : gt`No`;
  const rows = [
    [gt`Geometry`, geometry[coverage.geometry]],
    [gt`Weight`, mass[coverage.mass]],
    [gt`Supplier`, status(coverage.supplier)],
    [gt`Catalog price`, coverage.price === "recorded" ? gt`Recorded` : gt`Unknown`],
    [gt`Attachment points`, status(coverage.frames)],
    [gt`Rating checks`, status(coverage.rating_rules)],
    [gt`STEP comparison`, status(coverage.step_comparison)],
  ] as const;
  return (
    <span className="flex w-full flex-col gap-1 py-1 text-start text-xs leading-snug">
      <span className="flex justify-between gap-3 font-medium">
        <span>{names[source.best_source]}</span>
        {trust.score !== null && <span className="tabular-nums">{source.points}/4</span>}
      </span>
      {source.estimates && <span>{gt`Includes estimates`}</span>}
      {source.conflicts && <span>{gt`Sources disagree`}</span>}
      <span className="mt-1 flex justify-between gap-3 border-t border-border pt-1.5 font-medium">
        <span>{gt`Model coverage`}</span>
        <span className="tabular-nums">
          {trust.score === null ? gt`Not checked` : `${coverage.points}/6`}
        </span>
      </span>
      {rows.map(([label, value]) => (
        <span key={label} className="flex justify-between gap-3">
          <span className="text-muted-foreground">{label}</span>
          <span className="text-end">{value}</span>
        </span>
      ))}
    </span>
  );
}

function PartConflict({ trust }: { readonly trust: PartTrust | null | undefined }) {
  const gt = useGT();
  if (!trust || (!trust.provenance.conflicts && trust.coverage.mass !== "disputed")) return null;
  return (
    <CircleAlertIcon
      aria-label={gt`Sources disagree`}
      className="size-3 shrink-0 text-warning-foreground"
    />
  );
}

function PartTrustBadge({ trust }: { readonly trust: PartTrust }) {
  const gt = useGT();
  const names = useSourceNames();
  const { provenance, coverage } = trust;
  const label =
    trust.score === null
      ? gt`Not checked`
      : coverage.geometry === "envelope"
        ? gt`Outer dimensions only`
        : coverage.geometry === "unverified"
          ? gt`Unverified`
          : names[provenance.best_source];
  return (
    <span className="inline-flex max-w-full items-center wrap-anywhere gap-1 rounded bg-foreground/5 px-1.5 py-px text-2xs font-medium text-foreground/75">
      {label}
      <PartConflict trust={trust} />
    </span>
  );
}

export function PartTrustDetails({ trust }: { readonly trust: PartTrust }) {
  const gt = useGT();
  const names = useSourceNames();
  const citations = Object.entries(trust.provenance.fields).filter(([field]) =>
    /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(field),
  );
  return (
    <details className="mt-3 rounded-lg bg-muted/40 px-3 py-2 text-xs">
      <summary className="cursor-pointer font-medium wrap-anywhere">
        <span className="inline-flex max-w-[calc(100%-1.25rem)] flex-wrap items-center gap-x-2 gap-y-1 align-top">
          {gt`Catalog sources and coverage`}
          <PartTrustBadge trust={trust} />
        </span>
      </summary>
      <div className="mt-2">
        <Breakdown trust={trust} />
        {citations.length > 0 && (
          <dl className="mt-2 border-t border-border pt-1">
            {citations.map(([field, citation]) => (
              <div key={field} className="mt-1 flex justify-between gap-2">
                <dt className="wrap-anywhere text-muted-foreground first-letter:uppercase">
                  {field.replaceAll(/[._-]/g, " ")}
                </dt>
                <dd className="text-end wrap-anywhere">{names[citation.tier]}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </details>
  );
}
