/**
 * The shop as bots see it: printers, sourcing region, build progress and connected vendors, read
 * live and without secrets. Feeds the shop tools and one short per-turn context line.
 */
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  readShopProfileAtPath,
  resolveShopProfileSource,
} from "@t3tools/provider-core/server/inkShopProfile";

import { readSourcingRegion, type SourcingRegion } from "./benchStore.ts";
import { checklistProgress, type ChecklistProgress } from "./checklist.ts";
import type { PrinterHub, PrinterView } from "./printersRoutes.ts";
import type { VendorSecrets } from "./vendorSecrets.ts";

export interface ShopRuntime {
  /** Ink Build's state folder, where checklists live. */
  readonly baseDir: string;
  readonly printers: PrinterHub;
  readonly vendorSecrets: VendorSecrets | null;
  readonly resolveProjectRoot: (projectId: string) => Effect.Effect<string | null>;
}

let active: ShopRuntime | undefined;

/** Ink Build's HTTP layer registers its printers here so MCP tools and turns share them. */
export function registerShopRuntime(runtime: ShopRuntime): () => void {
  active = runtime;
  return () => {
    if (active === runtime) active = undefined;
  };
}

export const activeShopRuntime = (): ShopRuntime | undefined => active;

/** Vendors `ink buy` quotes live without an account (matches Settings). */
export const KEYLESS_VENDORS = [
  "OSH Cut",
  "Slant 3D",
  "AndyMark",
  "WestCoast Products",
  "McMaster-Carr",
  "goBILDA",
] as const;

const VENDOR_NAMES: Record<string, string> = {
  fabworks: "Fabworks",
  digikey: "DigiKey",
  mouser: "Mouser",
  craftcloud: "Craftcloud",
};

/** Key-gated vendors with a key saved in Settings or set in the server's environment. Names only. */
export function connectedVendors(secrets: VendorSecrets | null): string[] {
  if (!secrets) return [];
  return secrets
    .status()
    .filter((entry) => entry.configured || entry.fromEnvironment)
    .map((entry) => VENDOR_NAMES[entry.vendor] ?? entry.vendor);
}

export interface ShopProfileFacts {
  readonly name: string | null;
  readonly capabilities: readonly string[];
  readonly region: SourcingRegion;
}

/** The effective Shop Profile, read without migrating or writing anything. */
export function readShopProfileFacts(projectRoot: string | null): ShopProfileFacts {
  try {
    const source = resolveShopProfileSource({ projectRoot });
    const profile = source.kind === "none" ? null : readShopProfileAtPath(source.path, source.id);
    if (!profile) return { name: null, capabilities: [], region: "any" };
    return {
      name: profile.name,
      capabilities: profile.capabilities,
      region: readSourcingRegion(profile.body),
    };
  } catch {
    return { name: null, capabilities: [], region: "any" };
  }
}

export interface ShopFacts {
  readonly region: SourcingRegion;
  readonly printers: readonly PrinterView[];
  readonly checklist: ChecklistProgress | null;
  readonly vendors: readonly string[];
}

const REGIONS: Record<SourcingRegion, string> = { us: "US", eu: "EU", asia: "Asia", any: "" };

function volume(size: PrinterView["buildVolumeMm"]) {
  if (!size) return null;
  const { x, y, z } = size;
  return x === y && y === z ? `${x}mm` : `${x}x${y}x${z}mm`;
}

function printerPhrase(p: PrinterView): string {
  const parts: string[] = [p.model];
  if (p.status === "printing" || p.status === "paused") {
    parts.push(p.status);
    if (p.progressPercent !== undefined) parts.push(`${p.progressPercent}%`);
    if (p.status === "printing" && p.remainingMinutes !== undefined)
      parts.push(`${p.remainingMinutes}m left`);
  } else if (p.status === "finished") parts.push("done");
  else if (p.status !== "connecting") parts.push(p.status);
  const size = volume(p.buildVolumeMm);
  if (size) parts.push(size);
  return parts.join(" ");
}

/** A rough upper bound on model tokens: every word, number and symbol counts as one. */
export function roughTokens(text: string): number {
  return text.match(/[A-Za-z]+|\d+|[^\sA-Za-z\d]/g)?.length ?? 0;
}

export const SHOP_CONTEXT_MAX_TOKENS = 50;

/**
 * One line, e.g. `Shop: US | Printers: X1C idle 256mm, P1S printing 64% 18m left 256mm |
 * Checklist: 4/12 ready, 3 ordered | Vendor keys: Fabworks`. Empty when nothing is set up, so an
 * unconfigured shop costs no tokens. Printers past the token budget collapse into "+N more".
 */
export function formatShopContextLine(facts: ShopFacts): string {
  const head: string[] = [];
  if (facts.region !== "any") head.push(`Shop: ${REGIONS[facts.region]}`);
  const tail: string[] = [];
  const progress = facts.checklist;
  if (progress && ((progress.total ?? 0) > 0 || progress.ready + progress.ordered > 0)) {
    const ready =
      progress.total === null ? `${progress.ready}` : `${progress.ready}/${progress.total}`;
    tail.push(
      `Checklist: ${ready} ready${progress.ordered > 0 ? `, ${progress.ordered} ordered` : ""}`,
    );
  }
  if (facts.vendors.length > 0) tail.push(`Vendor keys: ${facts.vendors.join(", ")}`);
  const line = (shown: number) => {
    const printers = facts.printers.slice(0, shown).map(printerPhrase);
    const more = facts.printers.length - shown;
    if (more > 0) printers.push(shown === 0 ? `${more}` : `+${more} more`);
    return [
      ...head,
      ...(printers.length ? [`Printers: ${printers.join(", ")}`] : []),
      ...tail,
    ].join(" | ");
  };
  for (let shown = Math.min(facts.printers.length, 3); shown > 0; shown -= 1) {
    const text = line(shown);
    if (roughTokens(text) <= SHOP_CONTEXT_MAX_TOKENS) return text;
  }
  return line(0);
}

/**
 * Live shop facts for one project. Printers show state only where the Printers panel or a bot's
 * printer tool already holds a connection: a turn never connects to a printer itself.
 */
async function readShopFacts(
  runtime: ShopRuntime,
  projectId: string | null,
  projectRoot: string | null,
): Promise<ShopFacts> {
  let checklist: ChecklistProgress | null = null;
  if (projectId)
    try {
      checklist = checklistProgress(runtime.baseDir, projectId);
    } catch {
      checklist = null;
    }
  let printers: readonly PrinterView[] = [];
  try {
    printers = await runtime.printers.views({ connect: false });
  } catch {
    printers = [];
  }
  return {
    region: readShopProfileFacts(projectRoot).region,
    printers,
    checklist,
    vendors: connectedVendors(runtime.vendorSecrets),
  };
}

const SHOP_CONTEXT_KEY = "ink_shop";

/**
 * The per-turn shop note for a thread, or nothing. Providers resend a note only when its text
 * changes, so an unchanged shop costs no tokens after the first turn. Never fails or stalls a turn.
 */
export const inkShopAppContext = (
  projectId: string,
  projectRoot: string | null,
): Effect.Effect<ReadonlyArray<{ readonly key: string; readonly text: string }>> => {
  const runtime = active;
  if (!runtime) return Effect.succeed([]);
  return Effect.tryPromise({
    try: () => readShopFacts(runtime, projectId, projectRoot),
    catch: () => "unreadable" as const,
  }).pipe(
    Effect.map(formatShopContextLine),
    Effect.timeoutOption(Duration.millis(750)),
    Effect.map((text) =>
      Option.isSome(text) && text.value ? [{ key: SHOP_CONTEXT_KEY, text: text.value }] : [],
    ),
    Effect.orElseSucceed(() => []),
  );
};
