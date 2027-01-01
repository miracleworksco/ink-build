import { vi } from "vite-plus/test";

import type { BomReport, BuyItem, OrderPacket } from "./inkProcurement.types";
import type { ShopSummary } from "./inkProcurement.decode";
import type { InkOrderLayout } from "./useInkProcurement";

/** Fills `gt` / `part` tagged templates in unit tests where GT's browser provider is absent. */
function fillGtTemplate(strings: TemplateStringsArray, ...values: readonly unknown[]): string {
  return strings.reduce((text, chunk, index) => {
    const value = values[index - 1];
    return text + String(typeof value === "object" ? Object.values(value ?? {})[0] : value) + chunk;
  });
}

export async function createGtReactMock(
  importOriginal: <T = unknown>() => Promise<T>,
): Promise<Record<string, unknown>> {
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    useGT: () => fillGtTemplate,
    part: fillGtTemplate,
    plural: ({ count }: { count: number }, forms: { one: string; other: string }) =>
      count === 1 ? forms.one : forms.other,
  };
}

export function makeBuyItem(overrides: Partial<BuyItem> & Pick<BuyItem, "id" | "name">): BuyItem {
  return {
    category: "fastener",
    vendor: "McMaster-Carr",
    has_vendor: true,
    quantity: 1,
    source: "catalog_scope",
    ...overrides,
  };
}

export function makeBomReport(overrides: Partial<BomReport> = {}): BomReport {
  return {
    schema_version: "1.0.0",
    assembly_name: "Gimbal",
    source_file: "gimbal.ink",
    load_ms: 1,
    extract_ms: 1,
    total_placed_instances: 3,
    total_line_items: 3,
    buy_by_vendor: [],
    print_3d: [],
    cnc_laser: [],
    pcb_fab: [],
    unclassified: [],
    summary: {} as BomReport["summary"],
    ...overrides,
  };
}

/** Seeds the procurement store for browser tests and keeps fetch offline. */
export function seedProcurementStore(options: {
  readonly setState: (state: Record<string, unknown>) => void;
  readonly report: BomReport;
  readonly packet?: OrderPacket | null;
  /** Whether the packet is a live check of the whole order. Defaults to what the packet says. */
  readonly live?: boolean;
  readonly layout?: InkOrderLayout;
  readonly shop?: ShopSummary | null;
  readonly stubGlobal: (name: string, value: unknown) => Disposable;
}): Disposable {
  const live = options.live ?? options.packet?.live_network_used === true;
  options.setState({
    revision: null,
    bom: { status: "ready", value: options.report },
    partsOutdated: false,
    plan: options.packet
      ? {
          status: "ready",
          value: {
            packet: options.packet,
            mode: live ? "quotes" : "catalog",
          },
        }
      : {
          status: "unavailable",
          unavailable: { available: false, reason: "plugin-missing", plugin: "buy", hint: "" },
        },
    live: { status: "idle" },
    exported: { status: "idle" },
    layout: options.layout ?? "vendor",
    shop: options.shop ?? null,
    partKey: null,
    search: null,
    liveAgreed: false,
    sendsAgreed: [],
  });
  const shop = options.shop;
  return options.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve(
        url === "/api/ink/shop-profile" && shop
          ? Response.json({
              source: shop.capabilities ? "active" : "none",
              profile: { name: shop.name, capabilities: shop.capabilities ?? [] },
            })
          : new Response("{}", { status: 404 }),
      ),
    ),
  );
}
