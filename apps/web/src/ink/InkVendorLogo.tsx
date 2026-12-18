import { cn } from "../lib/utils";
import { VENDOR_LOGO_ART, type VendorLogoKey } from "./inkVendorLogoArt";

/** `row`: beside a part. `header`: a vendor section title. `button`: inside a checkout button. */
export type VendorLogoSize = "row" | "header" | "button";

/** Optical heights in px: wordmarks differ so much in shape that one height reads as five sizes. */
const HEIGHT: Record<VendorLogoKey, Record<VendorLogoSize, number>> = {
  cubemars: { row: 22, header: 27, button: 19 },
  mcmaster: { row: 12, header: 17, button: 11 },
  wcp: { row: 28, header: 34, button: 24 },
  oshcut: { row: 19, header: 23, button: 16 },
  slant3d: { row: 30, header: 37, button: 26 },
  sendcutsend: { row: 17, header: 21, button: 15 },
  andymark: { row: 17, header: 21, button: 15 },
  gobilda: { row: 26, header: 32, button: 22 },
  servocity: { row: 19, header: 24, button: 17 },
  thorlabs: { row: 12, header: 16, button: 11 },
};

const KEY_BY_NAME: Record<string, VendorLogoKey> = {
  cubemars: "cubemars",
  mcmaster: "mcmaster",
  mcmastercarr: "mcmaster",
  wcp: "wcp",
  wcproducts: "wcp",
  westcoastproducts: "wcp",
  oshcut: "oshcut",
  slant3d: "slant3d",
  sendcutsend: "sendcutsend",
  andymark: "andymark",
  gobilda: "gobilda",
  servocity: "servocity",
  thorlabs: "thorlabs",
};

const WCP_SHORT_NAME = "WCP";

/** The logo Ink has for a vendor name, however the BOM spells it. */
function vendorLogoKey(vendor: string): VendorLogoKey | null {
  return KEY_BY_NAME[vendor.toLowerCase().replace(/[^a-z0-9]/g, "")] ?? null;
}

/**
 * A vendor's own logo, tuned for light and dark, or its name when Ink has no artwork for it.
 * WestCoast Products' mark is a bare gear, so it carries the name beside it.
 */
export function InkVendorLogo({
  vendor,
  size = "row",
  className,
}: {
  readonly vendor: string;
  readonly size?: VendorLogoSize;
  readonly className?: string;
}) {
  const key = vendorLogoKey(vendor);
  if (!key) {
    return (
      <span
        className={cn(
          "min-w-0 truncate font-semibold tracking-tight",
          size === "header" ? "text-base" : "text-sm",
          className,
        )}
      >
        {vendor}
      </span>
    );
  }
  const art = VENDOR_LOGO_ART[key];
  const [x, y, width, height] = art.box;
  const px = HEIGHT[key][size];
  const mark = (
    <svg
      role="img"
      aria-label={vendor}
      viewBox={`${x} ${y} ${width} ${height}`}
      className={cn("block shrink-0 text-foreground", key === "wcp" ? undefined : className)}
      style={{ height: px, width: Math.round(((px * width) / height) * 10) / 10 }}
    >
      {art.paths.map((path) => (
        <path
          key={path.d}
          d={path.d}
          className={path.tone}
          {...("evenOdd" in path ? { fillRule: "evenodd" as const } : {})}
          {...("opacity" in path ? { opacity: path.opacity } : {})}
        />
      ))}
    </svg>
  );
  if (key !== "wcp") return mark;
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center font-semibold tracking-tight whitespace-nowrap",
        size === "header"
          ? "gap-2.5 text-base"
          : size === "button"
            ? "gap-1.5 text-sm"
            : "gap-2 text-sm",
        className,
      )}
    >
      {mark}
      <span aria-hidden className="min-w-0 truncate">
        {size === "button" ? WCP_SHORT_NAME : vendor}
      </span>
    </span>
  );
}
