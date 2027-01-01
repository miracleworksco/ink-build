import { minuteTick } from "@t3tools/client-runtime/clock";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../index.css";

import { fakeTimers, render, stubGlobal } from "../../test/render";
import { PanelLayoutControls } from "../components/chat/PanelLayoutControls";
import { ConfirmDialogHost } from "../components/ConfirmDialogHost";
import { PanelTabCloseButton } from "../components/ui/panel-tab-close-button";
import { RightPanelSheet } from "../components/RightPanelSheet";
import { enclosureCutParts, oshCutPackets } from "./fixtures/oshcutOrderPackets";
import { InkModelDetailsSections, type InkCheckSummary } from "./InkModelCard";
import { InkPartsSidebarPanel } from "./InkPartsSidebarPanel";
import { InkPartsSurface } from "./InkPartsSurface";
import { decodeBomReport, decodeOrderPacket } from "./inkProcurement.decode";
import type { BomReport } from "./inkProcurement.types";
import { makeBomReport, makeBuyItem, seedProcurementStore } from "./testHelpers";
import { useInkViewerStore } from "./viewer/viewerStore";
import {
  useInkProcurementStore,
  useInkProcurementSync,
  type InkOrderLayout,
} from "./useInkProcurement";

const SCREW_PATHS = ["root/gimbal/yoke/pivot-screw-0", "root/gimbal/yoke/pivot-screw-1"];

const REPORT: BomReport = makeBomReport({
  buy_by_vendor: [
    {
      vendor: "McMaster-Carr",
      matched_vendor: true,
      line_count: 3,
      total_quantity: 16,
      priced_subtotal_usd: 13.12,
      order_subtotal_usd: 13.12,
      priced_lines: 2,
      unpriced_lines: 0,
      items: [
        makeBuyItem({
          id: "screw",
          name: "M3 × 8 socket head screw",
          sku: "91292A112",
          quantity: 8,
          price: { currency: "USD", basis: "each", unit_price: 0.515 },
          order_cost: 4.12,
          purchase_url: "https://www.mcmaster.com/91292A112/",
          datasheet_url: "https://www.mcmaster.com/91292A112/spec.pdf",
          shop_prep: "Trim 2 mm off tip",
          unit_mass_g: 1.24,
          total_mass_g: 9.92,
          mass_estimate: {
            unit_range_g: [1.21, 1.27],
            total_range_g: [9.68, 10.16],
            sampled: true,
            unsettled: true,
            volume_accuracy_target: 0.01,
          },
          instance_paths: SCREW_PATHS,
        }),
        makeBuyItem({
          id: "bearing",
          name: "Ball bearing 608",
          sku: "5972K91",
          quantity: 2,
          price: { currency: "USD", basis: "each", unit_price: 4.5 },
          order_cost: 9,
        }),
        makeBuyItem({
          id: "nut",
          name: "M3 hex nut",
          sku: "90591A250",
          quantity: 6,
          on_bench: { bench_id: "kit", bench_name: "M3 kit", match_kind: "fastener_kit" },
        }),
      ],
    },
  ],
  print_3d: [
    {
      id: "custom:arm-mount",
      name: "Arm mount",
      quantity: 1,
      material: "PETG",
      material_inferred: false,
      envelope_mm: [60, 20, 10],
      estimation_assumptions: "",
      classification_reason: "print material",
    },
  ],
});

/** A gimbal-sized order: enough parts that the Parts list offers its search field. */
const BIG_REPORT: BomReport = {
  ...REPORT,
  buy_by_vendor: [
    {
      ...REPORT.buy_by_vendor[0]!,
      items: [
        ...REPORT.buy_by_vendor[0]!.items,
        ...[
          "Dowel pin 3 mm",
          "Shaft collar 8 mm",
          "Timing belt GT2",
          "Pulley 20T",
          "Spring washer M3",
        ].map((name, index) => makeBuyItem({ id: `extra-${index}`, name, sku: `9000A${index}` })),
      ],
    },
  ],
};

/** Seeds the order (the BOM alone, no `ink buy` plan, so no server) and keeps fetch offline. */
function seed(layout: InkOrderLayout = "vendor", report: BomReport = REPORT): Disposable {
  return seedProcurementStore({
    setState: (state) => useInkProcurementStore.setState(state),
    report,
    layout,
    stubGlobal,
  });
}

/** The panel at T3's default right-panel width, as a flex column the way the panel hosts it. */
function Surface({
  onFocusPart = () => undefined,
  width = "24rem",
}: {
  readonly onFocusPart?: (path: string) => void;
  readonly width?: string;
}) {
  return (
    <div data-preview-panel-mode="inline">
      <div
        data-right-panel-surface-content
        style={{ width, height: "36rem" }}
        className="flex flex-col"
      >
        <InkPartsSidebarPanel onFocusPart={onFocusPart} />
      </div>
    </div>
  );
}

function partRowNames(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>("[data-ink-parts-sheet] [data-part-key]")].map(
    (row) => row.dataset.partKey ?? "",
  );
}

describe("Parts surface in the right panel", () => {
  it("keeps a model search through a rebuild and resolves the picked placement to its line", async () => {
    using _offline = seed();
    const viewer = useInkViewerStore.getState();
    const inspectParts = vi.fn(() => vi.fn());
    const built = {
      build: { state: "ok" },
      sceneForFile: true,
      fileAbs: REPORT.source_file,
      bundleRevision: 1,
      parts: Array.from({ length: 8 }, (_, i) => ({
        id: String(i),
        path: `root/gimbal/yoke/pivot-screw-${i}`,
      })),
    } as const;
    const update = useInkProcurementStore.setState;
    try {
      useInkViewerStore.setState({ engineState: built, inspectParts, open: true });
      update({ revision: 1, bom: { status: "loading", previous: null } });
      await using screen = await render(<Surface />);
      const search = screen.getByRole("searchbox");
      await search.fill("root");
      expect(screen.container.querySelector("[data-model-part]")).toBeNull();
      await search.fill("pivot screw");
      await screen.rerender(<button>Printers</button>);
      expect(useInkProcurementStore.getState().partsPanels).toBe(0);
      await screen.rerender(<Surface />);
      await expect.element(search).toHaveValue("pivot screw");
      await search.click();
      viewer.setEngineState({ ...built, parts: built.parts.toReversed() });
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(screen.getByRole("button", { name: /Pivot screw 7/ })).toHaveFocus();
      await userEvent.keyboard("{ArrowUp}");
      await expect.element(search).toHaveFocus();
      await userEvent.keyboard("{End}");
      viewer.setEngineState({ ...built, build: { state: "building" } });
      await expect.poll(() => screen.container.querySelector("[data-model-part]")).toBeNull();
      await userEvent.keyboard(" 0");
      viewer.setEngineState({ ...built, bundleRevision: 2 });
      update({ revision: 2, bom: { status: "loading", previous: null } });
      await expect.element(search).toHaveValue("pivot screw 0");
      await userEvent.keyboard("{Enter}");
      expect(inspectParts).toHaveBeenCalledWith([SCREW_PATHS[0]], "Pivot screw 0");
      expect(screen.container.querySelector("[data-part-open]")).toBeNull();

      update({ bom: { status: "ready", value: REPORT } });
      const back = screen.getByRole("button", { name: "Parts" });
      await expect.element(back).toHaveFocus();
      await back.click();
      await expect.element(screen.getByText(/No parts match/)).toBeVisible();
      await expect.element(search).toHaveFocus();
    } finally {
      useInkViewerStore.setState(viewer);
    }
  });

  it("finishes one slow list across focus changes and follows the latest pick", async () => {
    const store = useInkProcurementStore.getState;
    const viewer = useInkViewerStore.getState();
    const list = Promise.withResolvers<Response>();
    const bom = vi.fn(() => list.promise);
    const plan = vi.fn(() => Response.json({}, { status: 503 }));
    using _offline = stubGlobal("fetch", async (url: string) => {
      if (url.includes("/bom")) return bom();
      if (url.includes("/buy/plan")) return plan();
      return Response.json({});
    });
    function Panel() {
      useInkProcurementSync(1);
      return <Surface />;
    }
    store().setRevision(null);
    try {
      using _timers = fakeTimers();
      await using screen = await render(<Panel />);
      store().setPartKey("bearing");
      await vi.advanceTimersByTimeAsync(250);
      viewer.setSelectedPart({ part: SCREW_PATHS[0]!, instance: 0 });
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(67_000);
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
      expect(screen.container.textContent).toMatch(/Building parts list…\d+s/);
      expect(bom).toHaveBeenCalledOnce();
      expect(plan).not.toHaveBeenCalled();
      list.resolve(Response.json({ report: REPORT }));
      await vi.advanceTimersByTimeAsync(0);
      await expect
        .element(screen.getByRole("heading", { name: "M3 × 8 socket head screw" }))
        .toBeVisible();
      await screen.getByRole("button", { name: "Parts" }).click();
      await screen.getByRole("button", { name: "Retry" }).click();
      await vi.advanceTimersByTimeAsync(0);
      expect(plan).toHaveBeenCalledTimes(2);
      expect(bom).toHaveBeenCalledOnce();
    } finally {
      viewer.setSelectedPart(null);
      store().setRevision(null);
    }
  });

  it("withholds the total until the first count and dims it while recounting", async () => {
    using _offline = seed();
    const update = useInkProcurementStore.setState;
    update({ bom: { status: "loading", previous: null } });
    await using screen = await render(<Surface />);
    const total = screen.getByText("Total", { exact: true });
    expect(total.query()).toBeNull();
    update({ bom: { status: "ready", value: REPORT } });
    await expect.element(total).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Buy (2)" })).toBeVisible();
    expect(screen.container.querySelector("[data-ink-parts-stale]")).toBeNull();
    update({ bom: { status: "loading", previous: REPORT } });
    await expect
      .poll(() => screen.container.querySelector("[data-ink-parts-stale]"))
      .not.toBeNull();
    const stale = screen.container.querySelector<HTMLElement>("[data-ink-parts-stale]")!;
    expect(stale.contains(total.element())).toBe(true);
    expect(stale.textContent).toContain("$13.12");
    expect(getComputedStyle(stale).opacity).toBe("0.6");
  });

  it("clears chat while the narrow Parts sheet is open and shows its close action", async () => {
    using _offline = seed(
      "vendor",
      makeBomReport({
        cnc_laser: [
          {
            ...enclosureCutParts[0]!,
            process: "sheet_metal",
            material: "aluminum-5052",
            material_note: "OSH Cut 5052-H32 aluminum, 0.063 in, R0.039 in",
            sheet_thickness_mm: 1.6,
          },
        ],
      }),
    );
    const prior = [innerWidth, innerHeight] as const;
    await page.viewport(700, 740);
    const close = vi.fn();
    const sheet = (open: boolean) => (
      <>
        <div data-chat-composer-overlay="true">Composer</div>
        <button type="button" data-ink-chat-toggle="minimized">
          Chat
        </button>
        <RightPanelSheet open={open} animationDurationMs={0} onClose={close}>
          <div data-preview-panel-mode="sheet">
            <div data-active-tab="true">
              <PanelTabCloseButton label="Close Parts" onClick={close}>
                Parts
              </PanelTabCloseButton>
            </div>
            <InkPartsSidebarPanel onFocusPart={() => undefined} />
          </div>
        </RightPanelSheet>
      </>
    );
    try {
      await using screen = await render(sheet(true));
      const composer = screen.container.querySelector("[data-chat-composer-overlay]")!;
      const toggle = screen.container.querySelector("[data-ink-chat-toggle]")!;
      expect(getComputedStyle(composer).visibility).toBe("hidden");
      await screen.getByRole("button", { name: "Parts list" }).click();
      expect(getComputedStyle(toggle).visibility).toBe("hidden");
      expect(
        document.querySelector("[data-ink-parts-sheet] [data-part-id]")?.textContent,
      ).toContain("5052-H32 aluminum · 1.6 mm");
      const button = screen.getByRole("button", { name: "Close Parts" });
      expect(button.element().querySelector("svg")?.getBoundingClientRect().width).toBeGreaterThan(
        0,
      );
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      await expect.element(button).toHaveFocus();
      expect(getComputedStyle(button.element()).outlineOffset).toBe("-2px");
      await button.click();
      expect(close).toHaveBeenCalledOnce();
      await screen.rerender(sheet(false));
      await vi.waitFor(() => expect(getComputedStyle(composer).visibility).toBe("visible"));
      expect(getComputedStyle(toggle).visibility).toBe("visible");
    } finally {
      await page.viewport(...prior);
    }
  });

  it("says which wires must not be cut for as long as the order naming them can be saved", async () => {
    const why =
      "too short: at t=1 it needs at least 150.0 mm and is 130.0 mm long, 20.0 mm too short";
    const held = [
      { wire: "root/loom/axis-lead", why },
      { wire: "root/loom/sensor", why: "not laid" },
    ];
    const setState = (state: object) => useInkProcurementStore.setState(state);
    const seed = (wires_not_cut: unknown, ordered = true) => {
      const packet = oshCutPackets.catalog;
      return seedProcurementStore({
        setState,
        report: decodeBomReport({ ...makeBomReport({}), wires_not_cut })!,
        packet: ordered
          ? decodeOrderPacket({ ...packet, summary: { ...packet.summary, wires_not_cut } })
          : null,
        stubGlobal,
      });
    };
    // Nothing to order, so only the parts list has loaded.
    using _parts = seed(held, false);
    await using screen = await render(<Surface />);
    const alert = screen.getByRole("alert");
    await expect
      .element(alert)
      .toHaveTextContent(`Do not cut loom/axis-lead${why}Do not cut loom/sensornot laid`);

    // The parts reload, or fail to, while the loaded order stays saveable.
    using _ordered = seed(held);
    const reload = () => {
      const { bom } = useInkProcurementStore.getState();
      setState({
        bom: { status: "loading", previous: bom.status === "ready" ? bom.value : null },
      });
    };
    for (const change of [
      reload,
      () => setState({ bom: { status: "error", error: "Ink stopped" } }),
    ]) {
      change();
      await screen.getByRole("button", { name: "More for this order" }).click();
      await expect.element(page.getByRole("menuitem", { name: "Save order packet" })).toBeEnabled();
      await expect.element(screen.getByText("Do not cut loom/axis-lead")).toBeVisible();
      await userEvent.keyboard("{Escape}");
    }

    // With no order, a vendor's list can still be copied from the parts being reloaded.
    using _copyable = seedProcurementStore({
      setState,
      report: decodeBomReport({ ...BIG_REPORT, wires_not_cut: held })!,
      stubGlobal,
    });
    reload();
    await expect.element(screen.getByRole("button", { name: /Copy list/ }).first()).toBeEnabled();
    await expect.element(screen.getByText("Do not cut loom/axis-lead")).toBeVisible();

    using _repaired = seed([]);
    await expect.poll(() => screen.container.textContent).not.toContain("Do not cut");
    using _olderEngine = seed(undefined);
    await expect.poll(() => screen.container.textContent).not.toContain("Do not cut");
  });

  it("lets nobody copy or buy an earlier revision's parts while the next ones load or fail to", async () => {
    using _offline = seed("vendor", BIG_REPORT);
    await using screen = await render(<Surface />);
    const { vendor, items } = BIG_REPORT.buy_by_vendor[0]!;
    const copy = screen.getByRole("button", { name: "Copy list" }).first();
    const inSheet = screen.getByLabelText("Vendor actions").getByRole("button", { name: vendor });
    await expect.element(copy).toBeEnabled();

    // An edit: the order goes at once, and its parts stay in view until the next ones load.
    useInkProcurementStore.getState().retireRevision({ keepParts: true });
    await expect.element(copy).toBeDisabled();
    await expect.element(screen.getByText("Showing previous parts")).toBeVisible();
    await expect.element(screen.getByText(items[0]!.name).first()).toBeVisible();

    // A part's page can be read, not copied or followed to a shop, and keeps the focus.
    await screen.getByRole("button", { name: `Details for ${items[0]!.name}` }).click();
    const number = screen.getByRole("button", { name: /^Copy part number/ });
    const written = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    (number.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(written).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(number.element());
    const shop = screen.getByRole("link", { name: /^View on/ });
    await expect.element(shop).toBeVisible();
    expect(shop.element().hasAttribute("href")).toBe(false);
    await userEvent.keyboard("{Escape}");
    await expect.element(copy).toBeDisabled();
    written.mockRestore();

    await screen.getByRole("button", { name: "Parts list" }).click();
    await expect.element(inSheet).toBeDisabled();

    // The next parts fail to load.
    useInkProcurementStore.setState({ bom: { status: "error", error: "Ink stopped" } });
    await expect.poll(() => inSheet.elements().length).toBe(0);
    expect(screen.getByText(items[0]!.name).elements()).toHaveLength(0);

    // Or they arrive.
    useInkProcurementStore.setState({
      bom: { status: "ready", value: BIG_REPORT },
      partsOutdated: false,
    });
    await expect.element(inSheet).toBeEnabled();
    await screen.getByRole("button", { name: "By vendor" }).click();
    await expect.element(copy).toBeEnabled();
  });

  it("refuses parts and orders whose wires not to cut cannot be read", () => {
    const packet = oshCutPackets.catalog;
    for (const wires_not_cut of [
      null,
      "axis-lead",
      [{ wire: "root/loom/axis-lead", why: null }],
      [{ wire: " ", why: "not laid" }],
    ]) {
      expect(decodeBomReport({ ...makeBomReport({}), wires_not_cut })).toBeNull();
      expect(
        decodeOrderPacket({ ...packet, summary: { ...packet.summary, wires_not_cut } }),
      ).toBeNull();
    }
  });

  it("keeps stock and partial cart issues visible while filtering", async () => {
    const packet = oshCutPackets.catalog;
    const warning =
      "Pulley out of stock. Confirm availability with the supplier before completing this order or selecting a substitute.";
    const vendor = packet.handoffs[0]!;
    const items = Array.from({ length: 8 }, (_, index) => ({
      ...vendor.items[0]!,
      id: String(index),
      name: index === 0 ? "Pulley" : `Bearing ${index}`,
      in_stock: index !== 0,
    }));
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: makeBomReport({}),
      packet: decodeOrderPacket({
        ...packet,
        summary: { stock_warnings: [warning, warning] },
        custom_fabrication: [],
        handoffs: [
          {
            ...vendor,
            items,
            partial_coverage: true,
            credentials_required: true,
            preflight: {
              ...vendor.preflight,
              status: "warn",
              warnings: [
                `${vendor.vendor} needs credentials: Set CLIENT_ID and CLIENT_SECRET.`,
                "Check stock before ordering.",
              ],
            },
          },
        ],
      }),
      stubGlobal,
    });
    await using screen = await render(<Surface />);
    const stockAlert = screen.container.querySelector("summary")!;
    await expect.element(stockAlert).toHaveTextContent("Out of stock");
    await expect.element(screen.getByText(warning)).not.toBeVisible();
    await userEvent.click(stockAlert);
    await expect.element(screen.getByText(warning)).toBeVisible();
    await userEvent.click(stockAlert);
    await expect
      .element(screen.getByRole("button", { name: "Details for Pulley" }).getByText("Out of stock"))
      .toBeVisible();
    await screen.getByRole("searchbox", { name: "Find a part" }).fill("Bearing");
    await expect.element(screen.getByText("1 hidden · Out of stock")).toBeVisible();
    await expect.element(screen.getByText("Whole order", { exact: true })).toBeVisible();
    await expect.element(screen.getByText(/Partial cart/)).toBeVisible();
    await expect.element(screen.getByText("Check stock before ordering.")).toBeVisible();
    for (const layout of ["Parts list", "By vendor"]) {
      await screen.getByRole("button", { name: layout }).click();
      expect(screen.container.textContent).not.toMatch(/CLIENT_ID|CLIENT_SECRET|credentials/);
    }
    await expect.element(screen.getByRole("button", { name: "Get quote" })).toBeVisible();
  });

  it("keeps catalog descriptions searchable and separates units needed from packs bought", async () => {
    const vendor = BIG_REPORT.buy_by_vendor[0]!;
    const name =
      "JST AGHGH28K203 GH pre-crimped lead, 28 AWG UL1571 black, SSHL-002T-P0.2 contact both ends, 203.2 mm inside length";
    const lead = makeBuyItem({
      id: "lead",
      name,
      quantity: 12,
      price: { currency: "USD", basis: "pack", pack_qty: 10, pack_price: 10 },
      order_cost: 20,
    });
    using _offline = seed("vendor", {
      ...BIG_REPORT,
      buy_by_vendor: [{ ...vendor, items: [lead, ...vendor.items] }],
    });
    await using screen = await render(<Surface />);
    await screen.getByRole("searchbox").fill("SSHL");
    await expect.element(screen.getByText("12 needed", { exact: false })).toBeVisible();
    for (const layout of ["By vendor", "Parts list"]) {
      await screen.getByRole("button", { name: layout }).click();
      const row = screen.container.querySelector<HTMLElement>("[data-part-open]")!;
      expect(row.textContent).toContain("Buy 2 packs of 10");
      expect(row.textContent).toContain("$20.00");
      const label = screen.getByText(name, { exact: true }).element();
      expect(label.clientHeight).toBeLessThanOrEqual(
        2 * parseFloat(getComputedStyle(label).lineHeight),
      );
    }
    await screen.getByText(name, { exact: true }).click();
    await expect.element(screen.getByRole("heading", { name })).toBeVisible();
    await expect.element(screen.getByText("Buy 2 packs of 10")).toBeVisible();
  });

  it("keeps sheet review and repeated advisories off ten healthy rows", async () => {
    const packet = oshCutPackets.liveQuote;
    const shop = packet.custom_fabrication[0]!;
    const parts = Array.from({ length: 10 }, (_, i) => ({
      ...enclosureCutParts[0]!,
      id: `panel-${i}`,
      name: `panel-${i}`,
      instance_paths: [`enclosure/panel-${i}`],
      process: "sheet_metal" as const,
      sheet_thickness_mm: 1.6,
    }));
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: makeBomReport({ cnc_laser: parts }),
      packet: decodeOrderPacket({
        ...packet,
        summary: {},
        handoffs: [],
        custom_fabrication: [
          {
            ...shop,
            sheet_ops_review: true,
            items: parts.map(({ id, name, instance_paths }) => ({
              ...shop.items[0],
              id,
              name,
              instance_paths,
              sheet_ops_review: true,
            })),
            preflight: {
              status: "warn",
              warnings: parts.map(({ name }) => `[${name}] Check finish.`),
            },
          },
        ],
      }),
      stubGlobal,
    });
    await using screen = await render(<Surface />);
    const card = screen.getByRole("region", { name: "OSH Cut" });
    expect(card.element().querySelectorAll("[data-part-open]")).toHaveLength(10);
    expect(card.element().textContent).not.toMatch(/warning|panel-0,|aluminum-5052/i);
    expect(card.getByText("Check tapping and countersinks").elements()).toHaveLength(1);
    expect(card.getByText("Check finish.").elements()).toHaveLength(1);
    const row = card.getByRole("button", { name: "Details for Panel 0" });
    await expect.element(row).toBeVisible();
    await expect
      .element(card.getByRole("heading", { name: /5052-H32 Aluminum · 1.6 mm/ }))
      .toBeVisible();
    expect(row.element().textContent).not.toContain("5052-H32 Aluminum · 1.6 mm");
    await row.click();
    const review = screen.getByText(/other secondary operations/);
    await expect.element(review).toBeVisible();
    expect(review.element().closest("dl")).toBeNull();
    expect(screen.container.querySelector("dl")?.textContent).not.toContain("Before ordering");
    expect(screen.container.querySelector("[data-ink-parts-panel=part] img")).toBeNull();
  });

  it("shows one unpriced count and keeps Motedis terms in the priced part", async () => {
    const packet = oshCutPackets.catalog;
    const vendor = packet.handoffs[0]!;
    const terms = "Bag of 10, net of VAT. Excludes shipping.";
    const item = {
      quantity: 1,
      order_quantity: 1,
      currency: "EUR",
      price_freshness: "observed_catalog",
    };
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: makeBomReport({}),
      packet: decodeOrderPacket({
        ...packet,
        summary: {},
        custom_fabrication: [],
        handoffs: [
          {
            ...vendor,
            vendor: "Motedis",
            items: [
              {
                ...item,
                id: "pulley",
                name: "Pulley",
                sku: "P",
                order_cost: 10.67,
                price_note: terms,
              },
              { ...item, id: "idler", name: "Idler", sku: "I" },
            ],
            pricing: {
              ...vendor.pricing,
              currency: "EUR",
              subtotal: 10.67,
              order_total: 10.67,
              priced_items: 1,
              unpriced_items: 1,
            },
            preflight: {
              status: "warn",
              warnings: [
                "1 of 2 line(s) have no observed catalog price; check live pricing on Motedis.",
              ],
            },
          },
        ],
      }),
      stubGlobal,
    });
    await using screen = await render(<Surface />);
    const card = screen.getByRole("region", { name: "Motedis" });
    expect(card.element().textContent).not.toMatch(/VAT|Missing prices|line\(s\)/);
    expect(card.getByText("1 unpriced").elements()).toHaveLength(1);
    expect(card.getByRole("button", { name: "Details for Idler" }).element().textContent).toBe(
      "Idler",
    );
    await card.getByRole("button", { name: "Details for Pulley" }).click();
    await expect.element(screen.getByText(terms)).toBeVisible();
  });

  it("keeps conflicts and catalog evidence in details", async () => {
    const group = REPORT.buy_by_vendor[0]!;
    const items = group.items.map((item) =>
      item.id === "nut"
        ? item
        : {
            ...item,
            price: { ...item.price!, note: "parsed from listing text" },
            trust: {
              score: item.id === "bearing" ? 5 : null,
              provenance: {
                points: 3,
                best_source: "drawing",
                estimates: false,
                conflicts: item.id === "screw",
                fields: { "dimensions.bore": { tier: "drawing", source_index: 0 } },
              },
              coverage: {
                points: 2,
                geometry: "has-dimension-citation",
                supplier: true,
                price: "unknown",
                mass: item.id === "bearing" ? "missing" : "unchecked",
                missing_mass: ["root/bearing/cage"],
                frames: false,
                rating_rules: false,
                step_comparison: false,
              },
            },
          },
    );
    using _offline = seed("vendor", { ...REPORT, buy_by_vendor: [{ ...group, items }] });
    await using screen = await render(<Surface />);
    expect(screen.getByText("parsed from listing text").elements()).toHaveLength(0);
    expect(screen.getByText("Drawing").elements()).toHaveLength(0);
    expect(screen.getByText("Not checked").elements()).toHaveLength(0);
    expect(screen.container.querySelectorAll('[aria-label="Sources disagree"]')).toHaveLength(0);
    await screen.getByRole("button", { name: "Details for Ball bearing 608" }).click();
    await expect.element(screen.getByText("parsed from listing text")).toBeVisible();
    await expect.element(screen.getByText("Drawing", { exact: true }).first()).toBeVisible();
    await screen.getByText(/Catalog sources and coverage/).click();
    await expect.element(screen.getByText("dimensions bore")).toBeVisible();
    expect(screen.container.textContent).not.toContain("root/bearing/cage");
    expect(screen.container.textContent).toContain("3/4");
    expect(screen.container.textContent).toContain("2/6");
  });

  it("explains a missing runtime and reloads the parts after it is restored", async () => {
    using _offline = seed();
    const unavailable = {
      status: "unavailable",
      unavailable: {
        available: false,
        reason: "ink-cli-missing",
        hint: "The ink command-line tool was not found next to ink-engine.",
      },
    } as const;
    useInkProcurementStore.setState({ bom: unavailable, plan: unavailable });
    using _server = stubGlobal("fetch", async (url: string) =>
      Response.json(
        url.includes("/bom")
          ? { report: REPORT }
          : { available: false, reason: "plugin-missing", plugin: "buy", hint: "Install Ink Buy" },
      ),
    );
    await using screen = await render(<Surface />);
    expect(screen.getByText("Nothing to order").query()).toBeNull();
    await expect.element(screen.getByText("Ink CLI missing")).toBeVisible();
    // Trying again cannot install Ink, so the panel also points to the settings that can.
    await expect
      .element(screen.getByRole("button", { name: "Open Ink engine settings" }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect.element(screen.getByRole("region", { name: "McMaster-Carr" })).toBeVisible();
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Install Ink Buy Open Ink engine settings Try again");
    await screen
      .getByRole("status")
      .getByRole("button", { name: "Open Ink engine settings" })
      .click();
    await expect
      .poll(() => screen.router!.state.location.href)
      .toBe("/settings/maintenance#ink-engine");
  });

  it("keeps euro catalog prices on rows and supplier fees in details before Buy loads", async () => {
    const note = "Ganter adds €15 per order below €25 net or €10 from €25 to €49.99 net.";
    const items = ["Wheel", "Handle"].map((name, i) =>
      makeBuyItem({
        id: name,
        name,
        vendor: "Ganter",
        quantity: 1,
        price: {
          basis: "each",
          unit_price: i ? 12 : 25.14,
          currency: "EUR",
          observed_at: "2026-12-11",
          note,
        },
        order_cost: i ? 12 : 25.14,
      }),
    );
    using _offline = seed(
      "vendor",
      makeBomReport({ buy_by_vendor: [{ ...REPORT.buy_by_vendor[0]!, vendor: "Ganter", items }] }),
    );
    await using screen = await render(<Surface />);
    await expect.element(screen.getByText("€25.14")).toBeVisible();
    expect(screen.getByText(note).query()).toBeNull();
    expect(screen.getByText("€37.14").all()).toHaveLength(2);
    await expect.element(screen.getByText("Subtotal", { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Details for Wheel" }).click();
    await expect.element(screen.getByText("Catalog estimate · 2026-12-11")).toBeVisible();
    await expect.element(screen.getByText(note)).toBeVisible();
    await screen.getByRole("button", { name: "Parts", exact: true }).click();
    await screen.getByRole("button", { name: "Parts list" }).click();
    expect(screen.getByText(note).query()).toBeNull();
  });

  it("shows a partial total and the actual catalog rate when another quantity is unpriced", async () => {
    const priced = makeBuyItem({
      id: "spring",
      name: "Spring",
      quantity: 1000,
      price: { basis: "each", unit_price: 0.717, currency: "USD", observed_at: "2026-11-10" },
      order_cost: 717,
    });
    const other = makeBuyItem({
      id: "other",
      name: "Return spring",
      quantity: 1001,
      notes: "no published rate for 1001 units",
    });
    using _offline = seed(
      "vendor",
      makeBomReport({
        buy_by_vendor: [
          { ...REPORT.buy_by_vendor[0]!, vendor: "Lee Spring", items: [priced, other] },
        ],
      }),
    );
    await using screen = await render(<Surface />);
    await expect.element(screen.getByText("Subtotal", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("$717.00").first()).toBeVisible();
    await screen.getByRole("button", { name: "Details for Spring", exact: true }).click();
    await screen.getByText("Technical details").click();
    await expect.element(screen.getByText("$0.717")).toBeVisible();
    await expect.element(screen.getByText("Catalog estimate · 2026-11-10")).toBeVisible();
    await screen.getByRole("button", { name: "Parts", exact: true }).click();
    await screen.getByRole("button", { name: "Details for Return spring" }).click();
    await screen.getByText("Technical details").click();
    await expect.element(screen.getByText("no published rate for 1001 units")).toBeVisible();
    expect(screen.getByText(/Catalog estimate ·/).query()).toBeNull();
  });

  it("groups Buy vs Make clearly, surfaces Shop prep and purchase/Specs links, and switches to a sortable parts list", async () => {
    using _offline = seed();
    await using screen = await render(<Surface />);
    expect(screen.container.querySelector('[data-ink-parts-category="buy"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-ink-parts-category="make"]')).not.toBeNull();
    await expect.element(screen.getByRole("region", { name: "McMaster-Carr" })).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "Needs a source" })).toBeVisible();
    expect(screen.getByRole("link", { name: "View on McMaster-Carr" }).query()).toBeNull();
    await screen.getByText("M3 × 8 socket head screw", { exact: true }).click();
    await expect
      .element(screen.getByRole("link", { name: "View on McMaster-Carr" }))
      .toHaveAttribute("href", "https://www.mcmaster.com/91292A112/");
    expect(
      screen.container.querySelectorAll('a[href="https://www.mcmaster.com/91292A112/"]'),
    ).toHaveLength(1);
    expect(screen.getByText(/^Shop prep/).elements()).toHaveLength(1);
    await expect.element(screen.getByText("Shop prep · Trim 2 mm off tip")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(screen.container.querySelector("[data-ink-shop-prep]")).not.toBeNull();
    await expect
      .element(screen.getByRole("button", { name: /Details for M3 × 8/ }).getByText("8×"))
      .toBeVisible();
    await expect.element(screen.getByText("Total")).toBeVisible();
    await expect.element(screen.getByText("Catalog estimates")).toBeVisible();
    await expect.element(screen.getByText("$13.12").first()).toBeVisible();

    // Filter tabs let buyers isolate Buy vs Make in both vendor and parts list views.
    await screen.getByRole("button", { name: "Make (1)" }).click();
    expect(screen.container.querySelector('[data-ink-parts-category="buy"]')).toBeNull();
    expect(screen.container.querySelector('[data-ink-parts-category="make"]')).not.toBeNull();
    await screen.getByRole("button", { name: "Buy (2)" }).click();
    expect(screen.container.querySelector('[data-ink-parts-category="buy"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-ink-parts-category="make"]')).toBeNull();
    await screen.getByRole("button", { name: "All" }).click();

    await screen.getByRole("button", { name: "Parts list" }).click();
    expect(useInkProcurementStore.getState().layout).toBe("sheet");
    await expect.element(screen.getByRole("button", { name: "Price" })).toBeVisible();
    expect(partRowNames(screen.container)).toEqual([
      "bom:McMaster-Carr:screw",
      "bom:McMaster-Carr:bearing",
      "print:Arm mount",
    ]);

    await screen.getByRole("button", { name: "Part", exact: true }).click();
    expect(partRowNames(screen.container)).toEqual([
      "print:Arm mount",
      "bom:McMaster-Carr:bearing",
      "bom:McMaster-Carr:screw",
    ]);
    await screen.getByRole("button", { name: "Price" }).click();
    await screen.getByRole("button", { name: "Price" }).click();
    expect(partRowNames(screen.container)).toEqual([
      "bom:McMaster-Carr:bearing",
      "bom:McMaster-Carr:screw",
      "print:Arm mount",
    ]);
    await screen.getByRole("button", { name: "Qty" }).click();
    expect(partRowNames(screen.container)).toEqual([
      "print:Arm mount",
      "bom:McMaster-Carr:bearing",
      "bom:McMaster-Carr:screw",
    ]);
  });

  it("stays silent on build-ready BOMs and surfaces a calm notice when concept stand-ins exist", async () => {
    {
      using _offline = seed("vendor", REPORT);
      await using screen = await render(
        <div style={{ width: "24rem", height: "32rem" }} className="flex flex-col">
          <InkPartsSurface />
        </div>,
      );
      expect(screen.container.querySelector("[data-ink-concept-notice]")).toBeNull();
    }

    const conceptReport = makeBomReport({
      print_3d: [
        {
          ...REPORT.print_3d[0]!,
          name: "Skeleton arm block",
          status: "concept",
        } as BomReport["print_3d"][number],
      ],
    });
    {
      using _offline = seed("vendor", conceptReport);
      await using screen = await render(
        <div style={{ width: "24rem", height: "32rem" }} className="flex flex-col">
          <InkPartsSurface />
        </div>,
      );
      expect(screen.container.querySelector("[data-ink-concept-notice]")).not.toBeNull();
      await expect.element(screen.getByText("1 concept part · Not orderable")).toBeVisible();
      const notice = screen.container.querySelector("[data-ink-concept-notice]")!;
      expect(notice.querySelector("details")?.open).toBe(false);
      await screen.getByText("1 concept part · Not orderable").click();
      await expect.element(notice.querySelector("li")).toHaveTextContent("Skeleton arm block");
    }
  });

  it("adds the vendor column only once the panel is wide enough for it", async () => {
    using _offline = seed("sheet");
    await using narrow = await render(<Surface width="24rem" />);
    await expect.element(narrow.getByRole("button", { name: "Price" })).toBeVisible();
    expect(narrow.getByRole("button", { name: "Vendor" }).elements()).toHaveLength(0);
    await narrow.unmount();

    await using wide = await render(<Surface width="40rem" />);
    await expect.element(wide.getByRole("button", { name: "Vendor" })).toBeVisible();
  });

  it("opens a part in place, shows it in 3D without leaving it, and goes back to Parts", async () => {
    const onFocusPart = vi.fn();
    using _offline = seed("sheet");
    await using screen = await render(<Surface onFocusPart={onFocusPart} />);

    await screen.getByRole("button", { name: /M3 × 8 socket head screw/ }).click();
    await expect
      .element(screen.getByRole("heading", { name: "M3 × 8 socket head screw" }))
      .toBeVisible();
    await expect.element(screen.getByText("2 in model")).toBeVisible();
    await screen.getByText("Technical details").click();
    await expect.element(screen.getByText("1.2–1.3 g · Not converged")).toBeVisible();

    expect(onFocusPart).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Show in 3D" }).click();
    await expect.element(screen.getByRole("button", { name: "Back to assembly" })).toBeVisible();
    expect(onFocusPart).toHaveBeenCalledWith(SCREW_PATHS[0]);
    await expect
      .element(screen.getByRole("heading", { name: "M3 × 8 socket head screw" }))
      .toBeVisible();

    await screen.getByRole("button", { name: "Parts" }).click();
    expect(useInkProcurementStore.getState().partKey).toBeNull();
    await expect.element(screen.getByRole("button", { name: "Parts list" })).toBeVisible();
  });

  it("filters the existing lines without rereading the BOM on every key or layout change", async () => {
    using _clock = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue("2026-12-14T18:00");
    const readGroups = vi.fn(() => BIG_REPORT.buy_by_vendor);
    using _offline = seed("vendor", {
      ...BIG_REPORT,
      get buy_by_vendor() {
        return readGroups();
      },
    });
    await using screen = await render(<Surface />);
    const search = screen.getByRole("searchbox");
    readGroups.mockClear();
    await search.fill("bear");
    await search.fill("bearing");
    await screen.getByRole("button", { name: "Parts list" }).click();
    expect(partRowNames(screen.container)).toEqual(["bom:McMaster-Carr:bearing"]);
    expect(readGroups).not.toHaveBeenCalled();
  });

  it("finds a part by name, part number or size, and says so when nothing matches", async () => {
    using _offline = seed("vendor", BIG_REPORT);
    await using screen = await render(<Surface />);
    const search = screen.getByRole("searchbox", { name: "Find a part" });
    await expect.element(search).toBeVisible();

    await search.fill("m3 x 8");
    await expect
      .element(screen.getByRole("button", { name: "Details for M3 × 8 socket head screw" }))
      .toBeVisible();
    expect(screen.getByText("Ball bearing 608").query()).toBeNull();
    expect(screen.container.querySelector('[data-ink-parts-category="make"]')).toBeNull();

    await search.fill("5972k");
    await expect.element(screen.getByText("Ball bearing 608")).toBeVisible();
    expect(screen.container.querySelectorAll("[data-part-key]")).toHaveLength(1);

    // On-hand parts are found too, without unfolding the bench first.
    await search.fill("hex nut");
    await expect.element(screen.getByText("M3 kit")).toBeVisible();

    await screen.getByRole("button", { name: "Make (1)" }).click();
    await expect.element(screen.getByText("No parts match “hex nut”")).toBeVisible();
    expect(screen.getByText("M3 kit").query()).toBeNull();
    await screen.getByRole("button", { name: "All" }).click();
    await search.fill("zzz");
    await expect.element(screen.getByText("No parts match “zzz”")).toBeVisible();
    await screen.getByRole("button", { name: "Clear search" }).click();
    await expect.element(search).toHaveValue("");
    await expect.element(screen.getByText("Ball bearing 608")).toBeVisible();

    // The parts list narrows the same way, and Escape clears the field.
    await screen.getByRole("button", { name: "Parts list" }).click();
    await search.fill("pulley");
    expect(partRowNames(screen.container)).toEqual(["bom:McMaster-Carr:extra-3"]);
    await search.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(search).toHaveValue("");
    expect(partRowNames(screen.container)).toHaveLength(8);
  });

  it("wraps long part names and returns to Find a part after clearing an empty result", async () => {
    const name = "ShoulderTransmissionBearingCarrierLeftHand";
    using _offline = seed("vendor", {
      ...BIG_REPORT,
      print_3d: [{ ...REPORT.print_3d[0]!, name }],
    });
    await using screen = await render(<Surface width="14rem" />);
    const search = screen.getByRole("searchbox");
    await search.fill("shoulder");
    for (const layout of ["By vendor", "Parts list"]) {
      await screen.getByRole("button", { name: layout }).click();
      const label = screen.getByText(name, { exact: true }).element();
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
      expect(label.scrollHeight).toBeLessThanOrEqual(label.clientHeight);
    }
    await search.fill(name + "Missing");
    const empty = screen.getByText(/No parts match/).element();
    expect(empty.scrollWidth).toBeLessThanOrEqual(empty.clientWidth);
    (screen.getByRole("button", { name: "Clear search" }).element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(search).toHaveFocus();
    await expect.element(search).toHaveValue("");
  });

  it("shows readable model names in search, details and the parts list", async () => {
    using _offline = seed("vendor", {
      ...BIG_REPORT,
      print_3d: [{ ...REPORT.print_3d[0]!, name: "rear_motor_mount" }],
    });
    await using screen = await render(<Surface />);
    await screen.getByRole("searchbox", { name: "Find a part" }).fill("rear mount");
    await screen.getByRole("button", { name: "Details for Rear motor mount" }).click();
    await expect.element(screen.getByRole("heading", { name: "Rear motor mount" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: "Parts list" }).click();
    await expect.element(screen.getByText("Rear motor mount")).toBeVisible();
  });

  it("leaves the search field out of an order small enough to see at once", async () => {
    using _offline = seed();
    await using screen = await render(<Surface />);
    await expect.element(screen.getByRole("button", { name: "By vendor" })).toBeVisible();
    expect(screen.getByRole("searchbox").query()).toBeNull();
  });

  it("opens a part from the keyboard and Escape lands back on its row", async () => {
    using _offline = seed("sheet", BIG_REPORT);
    await using screen = await render(<Surface />);
    const search = screen.getByRole("searchbox", { name: "Find a part" });
    await search.click();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement?.getAttribute("data-part-key")).toBe("bom:McMaster-Carr:bearing");

    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("heading", { name: "Ball bearing 608" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Parts" })).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("button", { name: "Parts list" })).toBeVisible();
    expect(useInkProcurementStore.getState().partKey).toBeNull();
    expect(document.activeElement?.getAttribute("data-part-key")).toBe("bom:McMaster-Carr:bearing");

    // Up from the first part goes back to the search field; Enter there opens the first match.
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    await expect.element(search).toHaveFocus();
    await search.fill("collar");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("heading", { name: "Shaft collar 8 mm" })).toBeVisible();
  });

  it("Escape in a part goes back to Parts without closing the narrow panel's sheet", async () => {
    const onClose = vi.fn();
    using _offline = seed("sheet", BIG_REPORT);
    await using screen = await render(
      <RightPanelSheet open animationDurationMs={0} onClose={onClose}>
        <InkPartsSidebarPanel onFocusPart={() => undefined} />
      </RightPanelSheet>,
    );
    await screen.getByRole("button", { name: /Ball bearing 608/ }).click();
    await expect.element(screen.getByRole("button", { name: "Parts" })).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("searchbox", { name: "Find a part" })).toBeVisible();
    expect(document.activeElement?.getAttribute("data-part-key")).toBe("bom:McMaster-Carr:bearing");
    expect(onClose).not.toHaveBeenCalled();

    // The same key on the list itself still closes the sheet, so the check above is meaningful.
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => onClose.mock.calls.length).toBe(1);
  });

  it("keeps the stocked part distinct from the remainder when opening details", async () => {
    const group = REPORT.buy_by_vendor[0]!;
    const nut = group.items[2]!;
    const net = makeBuyItem({ id: nut.id, name: nut.name, sku: "90591A250", quantity: 4 });
    using _offline = seed("vendor", {
      ...REPORT,
      buy_by_vendor: [
        { ...group, items: [{ ...nut, on_bench: { ...nut.on_bench!, remaining: net } }] },
      ],
    });
    await using screen = await render(<Surface />);
    await screen.getByRole("button", { name: "1 already on hand" }).click();
    const row = screen.container.querySelector<HTMLElement>(
      '[data-part-key="bench:bom:McMaster-Carr:nut"]',
    )!;
    row.click();
    await expect.element(screen.getByRole("heading", { name: "M3 hex nut" })).toBeVisible();
    expect(useInkProcurementStore.getState().partKey).toBe("bench:bom:McMaster-Carr:nut");
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement?.getAttribute("data-part-key")).toBe(
      "bench:bom:McMaster-Carr:nut",
    );
  });

  it("comes back to an on-hand part with its fold still open", async () => {
    using _offline = seed("vendor", BIG_REPORT);
    await using screen = await render(<Surface />);
    await screen.getByRole("button", { name: "1 already on hand" }).click();
    await screen.getByRole("button", { name: /M3 hex nut/ }).click();
    await expect.element(screen.getByRole("heading", { name: "M3 hex nut" })).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByRole("button", { name: "1 already on hand" }))
      .toHaveAttribute("aria-expanded", "true");
    expect(document.activeElement?.getAttribute("data-part-key")).toBe("bom:McMaster-Carr:nut");
  });

  it("keeps focus in Parts when a refresh removes the part on screen", async () => {
    using _offline = seed("sheet", BIG_REPORT);
    await using screen = await render(<Surface />);
    await screen.getByRole("button", { name: /Ball bearing 608/ }).click();
    await expect.element(screen.getByRole("button", { name: "Parts" })).toHaveFocus();

    const vendor = BIG_REPORT.buy_by_vendor[0]!;
    useInkProcurementStore.setState({
      bom: {
        status: "ready",
        value: {
          ...BIG_REPORT,
          buy_by_vendor: [
            { ...vendor, items: vendor.items.filter((item) => item.id !== "bearing") },
          ],
        },
      },
    });
    const search = screen.getByRole("searchbox", { name: "Find a part" });
    await expect.element(search).toHaveFocus();
  });

  it("keeps the filter across panel switches until Escape clears it", async () => {
    using _offline = seed("sheet", BIG_REPORT);
    await using screen = await render(<Surface />);
    const search = screen.getByRole("searchbox");
    await search.fill("pulley");
    await screen.rerender(<button>Printers</button>);
    expect(useInkProcurementStore.getState().partsPanels).toBe(0);
    await screen.rerender(<Surface />);
    expect(partRowNames(screen.container)).toEqual(["bom:McMaster-Carr:extra-3"]);
    await expect.element(search).toHaveValue("pulley");
    screen.container.querySelector<HTMLElement>("[data-part-open]")!.focus();
    await userEvent.keyboard("/{Escape}");
    await expect.element(search).toHaveFocus();
    await expect.element(search).toHaveValue("");
    expect(partRowNames(screen.container)).toHaveLength(8);
  });

  it("keeps typing out of chat when a failed build replaces search", async () => {
    using _offline = seed("sheet", BIG_REPORT);
    const panel = (modelMessage: string | null) => (
      <InkPartsSidebarPanel onFocusPart={() => undefined} modelMessage={modelMessage} />
    );
    await using screen = await render(panel(null));
    await screen.getByRole("searchbox").fill("pul");
    await screen.rerender(panel("Fix the model error first"));
    await expect.element(screen.getByRole("button", { name: "Print queue" })).toHaveFocus();
  });

  it("drops a search when the model shrinks below the search threshold or changes", async () => {
    using _offline = seed("sheet", BIG_REPORT);
    await using screen = await render(<Surface />);
    const search = screen.getByRole("searchbox", { name: "Find a part" });
    await search.fill("pulley");
    expect(partRowNames(screen.container)).toEqual(["bom:McMaster-Carr:extra-3"]);

    useInkProcurementStore.setState({ bom: { status: "ready", value: REPORT } });
    await expect.poll(() => screen.getByRole("searchbox").query()).toBeNull();
    useInkProcurementStore.setState({ bom: { status: "ready", value: BIG_REPORT } });
    await expect.element(search).toHaveValue("");
    expect(partRowNames(screen.container)).toHaveLength(8);

    await search.fill("pulley");
    useInkProcurementStore.setState({
      bom: { status: "ready", value: { ...BIG_REPORT, source_file: "other.ink" } },
    });
    await expect.element(search).toHaveValue("");
    expect(partRowNames(screen.container)).toHaveLength(8);
  });

  it("steps through every place the model uses a part", async () => {
    const onFocusPart = vi.fn();
    using _offline = seed("sheet");
    await using screen = await render(<Surface onFocusPart={onFocusPart} />);
    await screen.getByRole("button", { name: /M3 × 8 socket head screw/ }).click();

    expect(onFocusPart).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Show in 3D" }).click();
    await expect.element(screen.getByRole("button", { name: "Back to assembly" })).toBeVisible();
    expect(onFocusPart).toHaveBeenLastCalledWith(SCREW_PATHS[0]);
    const next = screen.getByRole("button", { name: /Show next in 3D/ });
    await expect.element(next).toBeVisible();
    expect(next.element().textContent).toContain("1 of 2");

    await next.click();
    expect(onFocusPart).toHaveBeenLastCalledWith(SCREW_PATHS[1]);
    await expect.poll(() => next.element().textContent).toContain("2 of 2");
    await next.click();
    expect(onFocusPart).toHaveBeenLastCalledWith(SCREW_PATHS[0]);
    await screen.getByRole("button", { name: "Back to assembly" }).click();
    expect(next.query()).toBeNull();
    await expect.element(screen.getByRole("button", { name: "Show in 3D" })).toBeVisible();
  });

  it.each(["vendor", "sheet"] as const)(
    "keeps the focused %s row when prices arrive",
    async (layout) => {
      const vendor = oshCutPackets.catalog.handoffs[0]!;
      const other = {
        ...vendor,
        vendor: "Another supplier",
        preflight: { status: "warn" },
        items: [{ ...vendor.items[0]!, id: "pulley", name: "Pulley" }],
      };
      const packet = decodeOrderPacket({
        ...oshCutPackets.catalog,
        handoffs: [vendor, other],
        summary: {},
        custom_fabrication: [],
      })!;
      using _offline = seed(
        layout,
        makeBomReport({
          buy_by_vendor: [vendor, other].map((group) => ({
            ...REPORT.buy_by_vendor[0]!,
            vendor: group.vendor,
            items: group.items.map(({ id, name, sku, quantity }) =>
              makeBuyItem({ id, name, sku, quantity, vendor: group.vendor }),
            ),
          })),
        }),
      );
      await using screen = await render(<Surface />);
      const first = screen.container.querySelector<HTMLButtonElement>("[data-part-id]")!;
      first.focus();
      expect(first).toHaveFocus();
      useInkProcurementStore.setState({
        plan: { status: "ready", value: { mode: "catalog", packet } },
      });
      await expect.poll(() => first.textContent).toContain("$1.92");
      expect(screen.container.querySelector("[data-part-id]")).toHaveAttribute(
        "data-part-id",
        "pulley",
      );
      expect(first).toHaveFocus();
    },
  );

  it.each(["vendor", "sheet"] as const)(
    "keeps focus in %s when a shop takes a made part",
    async (layout) => {
      const part = enclosureCutParts[0]!;
      using _offline = seed(layout, makeBomReport({ cnc_laser: [part] }));
      await using screen = await render(<Surface />);
      const row = () => screen.container.querySelector<HTMLButtonElement>("[data-part-id]")!;
      const original = row();
      const originalKey = original.dataset.partKey;
      original.focus();
      const packet = decodeOrderPacket(oshCutPackets.catalog)!;
      const shop = packet.custom_fabrication![0]!;
      useInkProcurementStore.setState({
        plan: {
          status: "ready",
          value: {
            mode: "catalog",
            packet: {
              ...packet,
              handoffs: [],
              custom_fabrication: [
                { ...shop, items: [{ ...shop.items[0]!, id: part.id, name: part.name }] },
              ],
            },
          },
        },
      });
      await expect.poll(() => row().dataset.partKey).not.toBe(originalKey);
      expect(row()).toHaveFocus();
    },
  );

  it("waits for the order to supply parts after a list timeout", async () => {
    using _offline = seed();
    const update = useInkProcurementStore.setState;
    const timeout = { status: "error", error: "Timed out" } as const;
    update({ bom: timeout, plan: { status: "idle" } });
    await using screen = await render(<Surface />);
    const loading = screen.getByRole("status", { name: "Loading" });
    const retry = screen.getByRole("button", { name: "Try again" });
    await expect.element(loading).toBeVisible();
    update({ plan: { status: "loading", previous: null } });
    await expect.element(loading).toBeVisible();
    await expect.element(loading).toHaveTextContent("Getting parts from the order…");
    expect(retry.query()).toBeNull();
    update({ plan: timeout });
    await expect.element(retry).toBeVisible();
    update({
      plan: {
        status: "ready",
        value: { mode: "catalog", packet: decodeOrderPacket(oshCutPackets.catalog)! },
      },
    });
    const nut = screen.getByRole("button", { name: "Details for M3 hex nut" });
    await expect.element(nut).toBeVisible();
    update({ bom: { status: "loading", previous: null } });
    await expect.element(nut).toBeVisible();
    expect(loading.query()).toBeNull();
    expect(retry.query()).toBeNull();
  });

  it("retries only the missing list and keeps the recovered order", async () => {
    using _offline = seed();
    const { getState, setState } = useInkProcurementStore;
    const packet = decodeOrderPacket({ summary: {}, handoffs: [] })!;
    const plan = { status: "ready", value: { mode: "catalog", packet } } as const;
    setState({ bom: { status: "error", error: "timeout" }, plan });
    const response = Promise.withResolvers<Response>();
    const fetch = vi.fn(() => response.promise);
    using _server = stubGlobal("fetch", fetch);
    await using screen = await render(<Surface />);
    expect(screen.getByText("Nothing to order").query()).toBeNull();
    await screen.getByRole("button", { name: "Retry" }).click();
    expect(getState().plan).toBe(plan);
    const belt = { id: "belt", name: "GT2 belt", quantity: 2, reason: "No catalog record" };
    const report = makeBomReport({ unclassified: [{ ...belt, envelope_mm: [80, 6, 2] }] });
    response.resolve(Response.json({ report }));
    await expect.element(screen.getByText("GT2 belt")).toBeVisible();
    expect(getState().plan).toBe(plan);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("leaves the BOM usable when a vendor plan fails", async () => {
    using _offline = seed();
    useInkProcurementStore.setState({ plan: { status: "error", error: "Vendor unavailable" } });
    await using screen = await render(<Surface />);
    await expect.element(screen.getByText(/Vendor unavailable/)).toBeVisible();
    await screen.getByRole("button", { name: "Details for Ball bearing 608" }).click();
    await expect.element(screen.getByRole("heading", { name: "Ball bearing 608" })).toBeVisible();
  });

  it("folds bench parts away until asked, and fits a narrow panel without sideways scroll", async () => {
    using _offline = seed();
    await using screen = await render(<Surface width="17.5rem" />);
    const bench = screen.getByRole("button", { name: "1 already on hand" });
    await expect.element(bench).toHaveAttribute("aria-expanded", "false");
    expect(page.getByText("M3 kit").elements()).toHaveLength(0);

    await bench.click();
    await expect.element(screen.getByText("M3 kit")).toBeVisible();
    await expect
      .element(
        screen
          .getByRole("region", { name: "Already on hand" })
          .getByRole("button", { name: "Edit Shop Profile" }),
      )
      .toBeVisible();

    await screen.getByRole("button", { name: "Parts list" }).click();
    const panel = screen.container.querySelector<HTMLElement>("[data-ink-parts-panel]");
    expect(panel).not.toBeNull();
    expect(panel!.scrollWidth).toBeLessThanOrEqual(panel!.clientWidth);
    for (const text of ["Ball bearing 608", "Buy · 5972K91", "M3 × 8 socket head screw"]) {
      const label = screen.getByText(text, { exact: true }).element();
      expect(label.scrollHeight).toBeLessThanOrEqual(label.clientHeight);
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    }
  });

  it("keeps typed search across concept BOM refresh and preserves part identity across catalog load", async () => {
    const conceptReport = makeBomReport({
      source_file: "/proj/concept.ink",
      buy_by_vendor: [
        {
          vendor: "McMaster-Carr",
          matched_vendor: true,
          line_count: 8,
          total_quantity: 16,
          priced_subtotal_usd: 40,
          order_subtotal_usd: 40,
          priced_lines: 8,
          unpriced_lines: 0,
          items: [
            makeBuyItem({
              id: "screw",
              name: "M3 × 8 socket head screw",
              sku: "91292A112",
              quantity: 2,
              instance_paths: SCREW_PATHS,
            }),
            ...Array.from({ length: 7 }, (_, i) =>
              makeBuyItem({
                id: `standin-${i}`,
                name: `Concept bracket ${i}`,
                notes: "concept stand-in",
              }),
            ),
          ],
        },
      ],
    });
    using _offline = seed("vendor", conceptReport);
    await using screen = await render(
      <div style={{ width: "20rem", height: "36rem", display: "flex" }}>
        <InkPartsSurface />
      </div>,
    );

    const search = screen.getByPlaceholder("Find a part");
    await userEvent.fill(search, "screw");
    useInkProcurementStore.setState({
      bom: { status: "loading", previous: conceptReport },
    });
    await expect.element(search).toHaveValue("screw");
    useInkProcurementStore.setState({
      bom: { status: "ready", value: conceptReport },
    });
    await expect.element(search).toHaveValue("screw");

    // Open the screw from BOM, focus it, then let a catalog handoff arrive for the same part.
    await screen.getByRole("button", { name: "Details for M3 × 8 socket head screw" }).click();
    await screen.getByRole("button", { name: "Show in 3D" }).click();
    await expect.element(screen.getByRole("button", { name: "Back to assembly" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Show next in 3D 1 of 2" }))
      .toBeVisible();

    const safety = {
      order_placed: false,
      payment_submitted: false,
      human_approval_required: true,
    };
    const emptySummary = {
      vendor_handoffs: 0,
      custom_fab_handoffs: 0,
      total_items_to_buy: 0,
      total_qty_to_buy: 0,
      rung_counts: {},
      live_priced_usd: 0,
      observed_catalog_usd: 0,
      quote_required_handoffs: 0,
      preflight_failures: 0,
      preflight_warnings: 0,
      unclassified_parts: 0,
    };
    useInkProcurementStore.setState({
      plan: {
        status: "ready",
        value: {
          mode: "catalog",
          packet: {
            schema_version: "1.0.0",
            assembly_name: "Gimbal",
            source_file: "/proj/concept.ink",
            live_network_used: false,
            summary: emptySummary,
            safety,
            handoffs: [
              {
                rung: 1,
                adapter: "mcmaster",
                vendor: "McMaster-Carr",
                safety,
                items: [
                  {
                    id: "screw",
                    name: "M3 × 8 socket head screw",
                    sku: "91292A112",
                    quantity: 2,
                    order_quantity: 2,
                    unit_price: 0.5,
                    order_cost: 1,
                    currency: "USD",
                    price_freshness: "observed_catalog",
                  },
                ],
                pricing: {
                  freshness: "observed_catalog",
                  currency: "USD",
                  priced_items: 1,
                  unpriced_items: 0,
                },
                preflight: { status: "pass" },
                handoff: { kind: "open_links", links: [], instructions: "" },
              },
            ],
            custom_fabrication: [],
          },
        },
      },
    });
    await expect
      .element(screen.getByRole("button", { name: "Show next in 3D 1 of 2" }))
      .toBeVisible();

    // Settled refresh removing the screw clears partKey so it cannot auto-reopen when re-added.
    const withoutScrew = makeBomReport({ source_file: "/proj/concept.ink" });
    useInkProcurementStore.setState({
      bom: { status: "ready", value: withoutScrew },
      plan: {
        status: "ready",
        value: {
          mode: "catalog",
          packet: {
            schema_version: "1.0.0",
            assembly_name: "Gimbal",
            source_file: "/proj/concept.ink",
            live_network_used: false,
            summary: emptySummary,
            safety,
            handoffs: [],
            custom_fabrication: [],
          },
        },
      },
    });
    await expect.poll(() => useInkProcurementStore.getState().partKey).toBeNull();
    useInkProcurementStore.setState({ bom: { status: "ready", value: conceptReport } });
    expect(useInkProcurementStore.getState().partKey).toBeNull();
  });

  it("keeps an assumed process visible without overriding the vendor for a local laser", async () => {
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: makeBomReport({
        cnc_laser: [
          { ...enclosureCutParts[0]!, process_inferred: true },
          ...enclosureCutParts.slice(1),
        ],
      }),
      packet: decodeOrderPacket(oshCutPackets.catalog),
      shop: { name: "Workshop", capabilities: ["laser"] },
      stubGlobal,
    });
    await using screen = await render(<Surface />);
    const local = screen.getByRole("region", { name: "SendCutSend" });
    await expect.element(local.getByText(/Laser-cut \(assumed\)/)).toBeVisible();
    await local.getByRole("button", { name: "Details for Front" }).click();
    await screen.getByText("Technical details").click();
    await expect.element(screen.getByText("Laser-cut (assumed)", { exact: true })).toBeVisible();
  });

  it("leaves zero placeholders out of vendor and parts list prices", async () => {
    const packet = oshCutPackets.catalog;
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: makeBomReport({ cnc_laser: enclosureCutParts }),
      packet: decodeOrderPacket({
        ...packet,
        handoffs: [],
        summary: {
          ...packet.summary,
          vendor_handoffs: 0,
          observed_catalog_usd: 0,
          unpriced_lines: 5,
        },
        custom_fabrication: packet.custom_fabrication.map((shop) => ({
          ...shop,
          pricing: { ...shop.pricing, subtotal: 0 },
          items: shop.items.map((item) => ({ ...item, order_cost: 0 })),
        })),
      }),
      stubGlobal,
    });
    await using screen = await render(<Surface />);
    expect(screen.getByText("5 quotes").query()).toBeNull();
    expect(screen.container.textContent).not.toContain("$0.00");
    await screen.getByRole("button", { name: "Parts list" }).click();
    expect(screen.getByText("Quote", { exact: true }).all()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Price" }).query()).toBeNull();
    expect(screen.container.textContent).not.toContain("$0.00");
  });

  const automated = {
    ...oshCutPackets.catalog,
    custom_fabrication: oshCutPackets.catalog.custom_fabrication.map((h, i) =>
      i < 4
        ? {
            ...h,
            vendor: "OSH Cut",
            adapter: "oshcut_mcp",
            preflight: { status: "not_applicable" },
          }
        : h,
    ),
  };
  it("keeps a pending OSH Cut cart actionable without repeating quote diagnostics", async () => {
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: makeBomReport({ cnc_laser: enclosureCutParts }),
      packet: decodeOrderPacket(oshCutPackets.livePending),
      stubGlobal,
    });
    await using screen = await render(<Surface />);
    const shop = screen.getByRole("region", { name: "OSH Cut" });
    await expect.element(shop.getByText("Pricing pending")).toBeVisible();
    expect(shop.getByRole("link", { name: "Open cart" }).elements()).toHaveLength(1);
    expect(shop.element().textContent).not.toMatch(/Get quote|quote_cart|cart_url|complete=false/);
  });

  it("offers exactly one Get quote, on the OSH Cut card, and no whole-order button", async () => {
    using _offline = seed();
    using _catalog = stubGlobal("fetch", () =>
      Promise.resolve(Response.json({ available: true, packet: automated })),
    );
    await using screen = await render(<Surface />);
    await useInkProcurementStore.getState().runLive();
    const shop = screen.getByRole("region", { name: "OSH Cut" });
    await expect.element(shop.getByText("Front", { exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "Get quote" }).elements()).toHaveLength(1);
    await expect.element(shop.getByRole("button", { name: "Get quote" })).toBeVisible();
    // The quote button sits in the header across from the vendor's name.
    expect(shop.element().querySelector("header [data-ink-get-quote]")).not.toBeNull();
    expect(shop.getByText("Quote", { exact: true }).query()).toBeNull();
    expect(shop.getByRole("link", { name: "Upload files" }).query()).toBeNull();
  });

  it("says what a live quote uploads, then shows OSH Cut's draft cart, lead times and warnings", async () => {
    using _clock = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue("2026-12-14T18:00");
    const enclosure = makeBomReport({
      source_file: "/proj/enclosure.ink",
      // The on-hand nut brings the order to the search threshold.
      buy_by_vendor: REPORT.buy_by_vendor,
      cnc_laser: enclosureCutParts,
    });
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: enclosure,
      packet: decodeOrderPacket(automated),
      live: false,
      stubGlobal,
    });
    const asked: unknown[] = [];
    let release: (() => void) | null = null;
    using _vendors = stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (url !== "/api/ink/buy/plan")
          return Promise.resolve(new Response("{}", { status: 404 }));
        asked.push(JSON.parse(String(init?.body)));
        const answer = () =>
          Response.json({
            available: true,
            live: true,
            liveVendor: "OSH Cut",
            liveScope: "vendor",
            packet: oshCutPackets.liveQuote,
          });
        // The first ask waits, so the test can look at the card while OSH Cut is being asked.
        if (asked.length > 1) return Promise.resolve(answer());
        return new Promise<Response>((resolve) => (release = () => resolve(answer())));
      }),
    );
    await using screen = await render(
      <>
        <Surface />
        <ConfirmDialogHost />
      </>,
    );
    const sendCutSend = screen.getByRole("region", { name: "SendCutSend" });
    const oshCut = screen.getByRole("region", { name: "OSH Cut" });
    await expect.element(oshCut.getByText("Front", { exact: true })).toBeVisible();
    await expect.element(sendCutSend.getByText("Window", { exact: true })).toBeVisible();
    expect(oshCut.getByRole("link").elements()).toHaveLength(0);

    // OSH Cut's own Get quote says what it does on hover, and what it sends before sending it.
    const getQuote = oshCut.getByRole("button", { name: "Get quote" });
    await userEvent.hover(getQuote.element());
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-viewport"]')?.textContent ?? null).toBe(
        "Gets live pricing and builds a private draft cart. Nothing is ordered.",
      ),
    );
    await getQuote.click();
    const consent = page.getByRole("alertdialog");
    await expect
      .element(consent.getByRole("heading", { name: "Get a live quote from OSH Cut?" }))
      .toBeVisible();
    await expect.element(consent.getByText(/part files, materials and quantities/)).toBeVisible();
    await consent.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => consent.query()).toBeNull();
    expect(asked).toEqual([]);
    await getQuote.click();
    await consent.getByRole("button", { name: "Confirm" }).click();
    await expect.poll(() => asked).toEqual([{ live: true, liveVendor: "OSH Cut", refresh: false }]);

    // Only OSH Cut spins; SendCutSend keeps its own button and the order bar stays quiet.
    await expect.element(oshCut.getByText("Getting quote…")).toBeVisible();
    expect(oshCut.getByRole("button", { name: "Get quote" }).query()).toBeNull();
    await expect.element(sendCutSend.getByRole("button", { name: "Download files" })).toBeEnabled();
    expect(screen.getByText("Checking the whole order…").query()).toBeNull();
    release!();

    // The four metal panels come back in one OSH Cut cart; the acrylic window stays where it was.
    await expect.element(oshCut.getByText("Live quote")).toBeVisible();
    expect(oshCut.element().querySelectorAll("[data-part-key]")).toHaveLength(4);
    expect(oshCut.getByRole("button", { name: "Get quote" }).query()).toBeNull();
    // The live total sits across from the supplier name, and the draft cart is one click away.
    expect(oshCut.element().querySelector("header")?.textContent).toContain("$92.14");
    await expect
      .element(oshCut.getByRole("link", { name: "Open cart" }))
      .toHaveAttribute("href", "https://app.oshcut.com/cart/O-7f3a9c21");
    const leadTimes = oshCut.getByRole("list", { name: "Lead time options" });
    leadTimes.element().setAttribute("style", "width: 260px");
    await expect.element(leadTimes.getByText(/ships Dec 22/)).toBeVisible();
    for (const option of leadTimes.element().querySelectorAll("li")) {
      expect(option.scrollWidth).toBeLessThanOrEqual(option.clientWidth);
    }
    expect(
      [...leadTimes.element().querySelectorAll("li")].map((option) => [
        option.textContent?.includes("In total") ?? false,
        option.lastElementChild?.textContent,
      ]),
    ).toEqual([
      [false, "$131.40"],
      [true, "$92.14"],
      [false, "$42.61"],
    ]);
    await expect.element(oshCut.getByText("Total for 4 parts", { exact: false })).toBeVisible();
    // The vendor card collapses its loud warning block behind a compact toggle; expand to assert.
    const warningsToggle = oshCut.getByRole("button", { name: /Show \d+ vendor warnings?/ });
    await warningsToggle.click();
    const checks = oshCut.getByRole("list", { name: "Vendor checks" });
    await expect
      .element(checks.getByText("Your drawing contains 1 narrow or sharp area.", { exact: false }))
      .toBeVisible();
    expect(oshCut.element().textContent).not.toMatch(/sheet_id|Cart DFM/);
    // The cart total is in the order total, and no panel still reads as waiting on a quote.
    await expect.element(screen.getByText("$94.70")).toBeVisible();
    expect(screen.getByText("+ 1 quote").query()).toBeNull();
    await expect.element(screen.getByText("Subtotal", { exact: true })).toBeVisible();
    await expect
      .element(
        screen
          .getByRole("region", { name: "SendCutSend" })
          .getByRole("button", { name: "Download files" }),
      )
      .toBeVisible();

    await expect.element(sendCutSend.getByText(/Use folded STEP for bent parts/)).toBeVisible();
    const search = screen.getByRole("searchbox", { name: "Find a part" });
    await search.fill("front");
    await expect.poll(() => oshCut.element().querySelectorAll("[data-part-key]").length).toBe(1);
    await expect.element(oshCut.getByText("Total for 4 parts", { exact: false })).toBeVisible();
    await search.fill("");

    // The whole order is still checked from the order menu, and that one asks first.
    await page.getByRole("button", { name: "More for this order" }).click();
    await page.getByRole("menuitem", { name: "Check live prices" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect
      .element(dialog.getByRole("heading", { name: "Get live quotes for the whole order?" }))
      .toBeVisible();
    await expect.element(dialog.getByText(/nothing is ordered or paid/)).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(asked).toHaveLength(1);
    await page.getByRole("button", { name: "More for this order" }).click();
    await page.getByRole("menuitem", { name: "Check live prices" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
    await expect.poll(() => asked.at(-1)).toEqual({ live: true, refresh: false });
  });

  it.each([
    ["CNC parts", [], true],
    ["store and CNC parts", ["McMaster-Carr"], true],
    ["store and upload-only parts", ["McMaster-Carr"], false],
    ["upload-only parts", [], false],
  ] as const)("says exactly what a check of %s sends", async (_, stores, estimates) => {
    const pricing = { freshness: "quote_required", priced_items: 0, unpriced_items: 1 } as const;
    const safety = {
      order_placed: false,
      payment_submitted: false,
      human_approval_required: true,
    } as const;
    const custom = {
      rung: 4,
      vendor: estimates ? "SSG MFG" : "SendCutSend",
      adapter: estimates ? "ssgmfg_mcp" : "sendcutsend_preflight",
      workflow: estimates ? "budget_estimate" : "manual_upload",
      preflight: { status: "not_applicable" },
      pricing,
      handoff: {
        kind: "upload_bundle",
        upload_url: "https://shop.example",
        files: [],
        configurator_steps: [],
        instructions: "",
      },
      items: [{ id: "hub", name: "Hub", quantity: 1, price_freshness: "quote_required" }],
      safety,
    };
    const packet = decodeOrderPacket({
      ...oshCutPackets.liveQuote,
      handoffs: stores.map((vendor) => ({
        ...custom,
        vendor,
        adapter: "order_pad_mcmaster",
        workflow: "bulk_order_list",
        handoff: { kind: "open_links", links: [], instructions: "" },
        items: [{ id: "screw", name: "Screw", quantity: 4, price_freshness: "quote_required" }],
      })),
      custom_fabrication: [custom],
      summary: {
        ...oshCutPackets.liveQuote.summary,
        vendor_handoffs: stores.length,
        custom_fab_handoffs: 1,
      },
    });
    expect(packet).not.toBeNull();
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: makeBomReport({}),
      packet,
      live: false,
      stubGlobal,
    });
    const asked: unknown[] = [];
    using _vendors = stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (url === "/api/ink/buy/plan") asked.push(JSON.parse(String(init?.body)));
        return Promise.resolve(Response.json({ error: "No" }, { status: 502 }));
      }),
    );
    await using screen = await render(
      <>
        <Surface />
        <ConfirmDialogHost />
      </>,
    );
    await screen.getByRole("button", { name: "More for this order" }).click();
    const check = page.getByRole("menuitem", { name: "Check live prices" });
    if (!stores.length && !estimates) {
      await expect.element(check).toBeDisabled();
      return;
    }
    await check.click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog.getByText(/No part files are sent/)).toBeVisible();
    const text = dialog.element().textContent ?? "";
    expect(text).not.toMatch(/fabrication files|draft cart/);
    expect(
      text.includes("dimensions, materials, finishes and quantities planned for SSG MFG"),
    ).toBe(estimates);
    expect(text.includes("part numbers and quantities")).toBe(stores.length > 0);
    expect(text.includes("Custom parts aren’t checked.")).toBe(!estimates);
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await expect
      .poll(() => asked)
      .toEqual([
        estimates
          ? { live: true, liveVendor: "SSG MFG", liveCatalog: true, refresh: true }
          : { liveCatalog: true, refresh: true },
      ]);
    if (!estimates) return;
    await screen.getByRole("button", { name: "Get estimate" }).click();
    await expect
      .element(dialog.getByRole("heading", { name: "Get an estimate from SSG MFG?" }))
      .toBeVisible();
    expect(dialog.element().textContent).not.toMatch(/draft cart/);
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await expect
      .poll(() => asked[1])
      .toEqual({ live: true, liveVendor: "SSG MFG", refresh: false });
  });

  it("shows a failed OSH Cut quote on its own card, with Retry", async () => {
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: makeBomReport({ source_file: "/proj/enclosure.ink", cnc_laser: enclosureCutParts }),
      packet: decodeOrderPacket(automated),
      live: false,
      stubGlobal,
    });
    const asked: Record<string, unknown>[] = [];
    using _vendors = stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (url !== "/api/ink/buy/plan")
          return Promise.resolve(new Response("{}", { status: 404 }));
        asked.push(JSON.parse(String(init?.body)));
        return Promise.resolve(
          Response.json({ error: "OSH Cut quote_cart timed out." }, { status: 502 }),
        );
      }),
    );
    await using screen = await render(
      <>
        <Surface />
        <ConfirmDialogHost />
      </>,
    );
    const oshCut = screen.getByRole("region", { name: "OSH Cut" });
    await oshCut.getByRole("button", { name: "Get quote" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click();
    await expect.element(oshCut.getByText("Quote failed")).toBeVisible();
    await expect.element(oshCut.getByText("OSH Cut quote_cart timed out.")).not.toBeVisible();
    await oshCut.getByText("Quote failed").click();
    await expect.element(oshCut.getByText("OSH Cut quote_cart timed out.")).toBeVisible();
    expect(oshCut.element().querySelector("[data-ink-vendor-quote-failed]")?.role).toBe("alert");
    // The rest of the order is untouched: its total stays and the order bar reports nothing.
    expect(screen.getByText("Refresh failed").query()).toBeNull();
    expect(screen.container.textContent).not.toContain("Prices are stale");
    await oshCut.getByRole("button", { name: "Retry" }).click();
    await expect.poll(() => asked.length).toBe(2);
    expect(asked[1]).toMatchObject({ live: true, liveVendor: "OSH Cut", refresh: true });
  });

  it("asks for a sign-in where the quote was asked, and keeps the order usable", async () => {
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: makeBomReport({ source_file: "/proj/enclosure.ink", cnc_laser: enclosureCutParts }),
      packet: decodeOrderPacket(automated),
      live: false,
      stubGlobal,
    });
    const refused = { status: "failed", error: "Refused", refusal: "signed-out" } as const;
    await using screen = await render(<Surface />);
    const oshCut = screen.getByRole("region", { name: "OSH Cut" });
    const signIn = "Sign in to your Ink Account for live prices and quotes.";
    useInkProcurementStore.setState({ live: { ...refused, vendor: "OSH Cut" } });
    await expect.element(oshCut.getByText(signIn)).toBeVisible();
    await expect.element(oshCut.getByRole("button", { name: "Get quote" })).toBeEnabled();

    useInkProcurementStore.setState({ live: { ...refused, vendor: null } });
    await expect.element(screen.getByText(signIn)).toBeVisible();
    // No supplier was asked, so these are still the prices the order was planned with.
    expect(screen.container.textContent).not.toContain("stale");
    await screen.getByRole("button", { name: "More for this order" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Save order packet" })).toBeEnabled();
    await userEvent.keyboard("{Escape}");

    for (const [refusal, text] of [
      ["offline", "Ink is offline. Live prices and quotes are unavailable."],
      ["not-configured", "Live prices and quotes are turned off on this host."],
    ] as const) {
      useInkProcurementStore.setState({ live: { ...refused, refusal, vendor: null } });
      await expect.element(screen.getByText(text)).toBeVisible();
      expect(screen.getByRole("button", { name: "Sign in" }).query()).toBeNull();
    }
  });

  it("keeps each vendor's own quote and files after a failed whole-order check", async () => {
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: makeBomReport({ source_file: "/proj/enclosure.ink", cnc_laser: enclosureCutParts }),
      packet: decodeOrderPacket(automated),
      live: false,
      stubGlobal,
    });
    useInkProcurementStore.setState({
      live: { status: "failed", vendor: null, error: "Vendors unreachable" },
    });
    await using screen = await render(<Surface />);
    await expect.element(screen.getByText("Prices are stale. Vendors unreachable")).toBeVisible();
    // The failure stays in the order bar; each card can still be priced on its own or handed off.
    await expect
      .element(
        screen.getByRole("region", { name: "OSH Cut" }).getByRole("button", { name: "Get quote" }),
      )
      .toBeEnabled();
    await expect
      .element(
        screen
          .getByRole("region", { name: "SendCutSend" })
          .getByRole("button", { name: "Download files" }),
      )
      .toBeVisible();
    // While the whole order is being asked again, no card offers its own ask or a stale cart.
    useInkProcurementStore.setState({ live: { status: "running", vendor: null } });
    await expect.element(screen.getByText("Checking the whole order…")).toBeVisible();
    expect(screen.getByRole("button", { name: "Get quote" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Download files" }).query()).toBeNull();
  });

  it("hides the previous cart throughout a refresh and after a disk mismatch", async () => {
    using _clock = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue("2026-12-14T18:00");
    using _offline = seedProcurementStore({
      setState: (state) => useInkProcurementStore.setState(state),
      report: makeBomReport({ cnc_laser: enclosureCutParts }),
      packet: decodeOrderPacket(oshCutPackets.liveQuote),
      stubGlobal,
    });
    const pending = Promise.withResolvers<Response>();
    using _server = stubGlobal("fetch", (url: string) =>
      url === "/api/ink/buy/plan" ? pending.promise : Promise.resolve(Response.json({})),
    );
    await using screen = await render(<Surface width="288px" />);
    const cart = screen.getByRole("link", { name: "Open cart" });
    await expect.element(cart).toBeVisible();
    const refresh = useInkProcurementStore
      .getState()
      .runLive({ refresh: true, confirmUpload: async () => true });
    await expect.element(screen.getByText("Checking the whole order…")).toBeVisible();
    expect(cart.query()).toBeNull();
    pending.resolve(
      Response.json({ stalePlan: true, error: "Files on disk differ" }, { status: 409 }),
    );
    await refresh;
    await expect.element(screen.getByText("Files on disk differ")).toBeVisible();
    expect(cart.query()).toBeNull();
    expect(screen.getByText("Live quote").query()).toBeNull();
  });

  it.each(Object.keys(oshCutPackets) as (keyof typeof oshCutPackets)[])(
    "fits made parts and vendor headers at narrow widths for %s",
    async (state) => {
      using _offline = seedProcurementStore({
        setState: (state) => useInkProcurementStore.setState(state),
        report: makeBomReport({ cnc_laser: enclosureCutParts }),
        packet: decodeOrderPacket(oshCutPackets[state]),
        stubGlobal,
      });
      await using screen = await render(<Surface width="288px" />);
      const row = screen.getByRole("button", { name: "Details for Front" });
      await expect.element(row).toBeVisible();
      const panel = screen.container.querySelector<HTMLElement>(
        "[data-right-panel-surface-content]",
      )!;
      for (const width of [288, 320, 360]) {
        panel.style.width = width + "px";
        for (const header of panel.querySelectorAll("section > header")) {
          expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
        }
        const vendor = row.element().closest("section")!;
        const spec = vendor.querySelector("h3") ?? row.getByText(/Laser-cut/).element();
        expect(spec.textContent).toContain("Laser-cut");
        expect(spec.scrollWidth).toBeLessThanOrEqual(spec.clientWidth);
        expect(spec.scrollHeight).toBeLessThanOrEqual(spec.clientHeight);
        expect(row.element().scrollWidth).toBeLessThanOrEqual(row.element().clientWidth);
        expect(row.element().textContent).not.toContain("Qty 1");
      }
    },
  );

  it("jumps to Find a part on / from anywhere in the list, but not while typing", async () => {
    using _offline = seed("vendor", BIG_REPORT);
    await using screen = await render(<Surface />);
    const search = screen.getByRole("searchbox", { name: "Find a part" });
    await expect.element(search).toHaveAttribute("aria-keyshortcuts", "/");

    screen.getByRole("button", { name: "Details for Ball bearing 608" }).element().focus();
    await userEvent.keyboard("/");
    await expect.element(search).toHaveFocus();
    await expect.element(search).toHaveValue("");

    // In the field itself a slash is just text.
    await userEvent.keyboard("m3/");
    await expect.element(search).toHaveValue("m3/");
  });

  it("Escape clears a search in the narrow panel's sheet, and only an empty one closes it", async () => {
    const onClose = vi.fn();
    using _offline = seed("vendor", BIG_REPORT);
    await using screen = await render(
      <RightPanelSheet open animationDurationMs={0} onClose={onClose}>
        <InkPartsSidebarPanel onFocusPart={() => undefined} />
      </RightPanelSheet>,
    );
    const search = screen.getByRole("searchbox", { name: "Find a part" });
    await search.fill("pulley");
    await expect.element(screen.getByText("Pulley 20T")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(search).toHaveValue("");
    await expect.element(search).toHaveFocus();
    await expect.element(screen.getByText("Ball bearing 608")).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    await expect.poll(() => onClose.mock.calls.length).toBe(1);
  });

  it("lets the keyboard reach how prices were worked out", async () => {
    using _offline = seed("vendor", BIG_REPORT);
    await using screen = await render(<Surface />);
    const provenance = screen.getByText("Catalog estimates");
    await expect.element(provenance).toHaveAttribute("data-ink-price-provenance");

    screen.getByRole("button", { name: "More for this order" }).element().focus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(provenance).toHaveFocus();
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-viewport"]')?.textContent ?? null).toBe(
        "Estimated from published vendor catalog pricing. Excludes shipping, taxes, and unquoted custom parts.",
      ),
    );
  });

  it("renders and narrows a 130-part assembly, and lands back on a part far down the list", async () => {
    const vendors = ["McMaster-Carr", "Digi-Key", "Misumi"];
    const items = (vendor: string, v: number) =>
      Array.from({ length: 40 }, (_, i) => {
        const n = v * 40 + i;
        return makeBuyItem({
          id: `big-${n}`,
          vendor,
          name: n % 8 === 0 ? `Shoulder bolt ${n}` : `Bracket ${n}`,
          sku: `BIG${String(n).padStart(4, "0")}`,
          price: { currency: "USD", basis: "each", unit_price: 1 },
          order_cost: 1,
        });
      });
    const large = makeBomReport({
      buy_by_vendor: vendors.map((vendor, v) => ({
        vendor,
        matched_vendor: true,
        line_count: 40,
        total_quantity: 40,
        priced_subtotal_usd: 40,
        order_subtotal_usd: 40,
        priced_lines: 40,
        unpriced_lines: 0,
        items: items(vendor, v),
      })),
      print_3d: Array.from({ length: 10 }, (_, i) => ({
        id: `custom:panel-${i}`,
        name: `Side panel ${i}`,
        quantity: 1,
        material: "PETG",
        material_inferred: false,
        envelope_mm: [60, 20, 10] as [number, number, number],
        estimation_assumptions: "",
        classification_reason: "print material",
      })),
    });
    using _offline = seed("vendor", large);
    await using screen = await render(<Surface />);
    const rows = () => screen.container.querySelectorAll<HTMLElement>("[data-part-key]");
    await expect.poll(() => rows().length).toBe(130);
    // Rows out of view skip layout and paint; the list still holds every part.
    const lastRow = rows()[129]!.closest<HTMLElement>(".ink-part-row");
    expect(lastRow && getComputedStyle(lastRow).contentVisibility).toBe("auto");

    const search = screen.getByRole("searchbox", { name: "Find a part" });
    await search.fill("shoulder bolt");
    await expect.poll(() => rows().length).toBe(15);
    await expect
      .element(screen.container.querySelector<HTMLElement>("[data-ink-parts-found]"))
      .toHaveTextContent("15 of 130");
    await search.fill("misumi shoulder");
    await expect.poll(() => rows().length).toBe(5);
    await screen.getByRole("button", { name: "Make (10)" }).click();
    await expect.element(screen.getByText("No parts match “misumi shoulder”")).toBeVisible();
    await screen.getByRole("button", { name: "Clear search" }).click();
    await expect.poll(() => rows().length).toBe(10);
    await screen.getByRole("button", { name: "All" }).click();
    await expect.poll(() => rows().length).toBe(130);

    // The parts list narrows the same way and opens a part deep in the list.
    await screen.getByRole("button", { name: "Parts list" }).click();
    await search.fill("BIG0117");
    await expect.poll(() => partRowNames(screen.container)).toEqual(["bom:Misumi:big-117"]);
    await search.fill("");
    await expect.poll(() => partRowNames(screen.container)).toHaveLength(130);
    const deep = screen.container.querySelector<HTMLElement>(
      '[data-part-key="bom:Misumi:big-117"]',
    )!;
    deep.focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("heading", { name: "Bracket 117" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => document.activeElement?.getAttribute("data-part-key"))
      .toBe("bom:Misumi:big-117");
    const viewport = screen.container.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )!;
    const row = document.activeElement!.getBoundingClientRect();
    const frame = viewport.getBoundingClientRect();
    expect(row.top).toBeGreaterThanOrEqual(frame.top);
    expect(row.bottom).toBeLessThanOrEqual(frame.bottom);
  });
});

const PASS: InkCheckSummary = { name: "Clearance", status: "pass", detail: "" };
const WARN: InkCheckSummary = {
  name: "Model warning",
  status: "warn",
  detail: "gimbal.ink:12: body 'yoke': thin wall near the pivot. Consider 1.2 mm.",
  part: "root/gimbal/yoke",
};
const FAIL: InkCheckSummary = {
  name: "Interference",
  status: "fail",
  detail: "screw intersects the bearing",
  part: "root/gimbal/yoke/pivot-screw-0",
};

function Card({
  checks,
  onFocusCheck = () => undefined,
  onAskBot = () => undefined,
}: {
  readonly checks: readonly InkCheckSummary[];
  readonly onFocusCheck?: (check: InkCheckSummary) => void;
  readonly onAskBot?: (prompt: string) => void;
}) {
  return (
    <div style={{ width: "17.5rem" }}>
      <InkModelDetailsSections
        modelName="Gimbal"
        checks={checks}
        mass={null}
        onFocusCheck={onFocusCheck}
        onAskBot={onAskBot}
      />
    </div>
  );
}

describe("model card", () => {
  it("opens Parts directly from the header and keeps the order out of model details", async () => {
    const onOpenParts = vi.fn();
    using _offline = seed();
    await using screen = await render(
      <>
        <PanelLayoutControls
          showThreadPanelControl={false}
          showTerminalControl={false}
          terminalAvailable={false}
          terminalOpen={false}
          terminalShortcutLabel={null}
          threadPanelOpen={false}
          threadPanelPresentation="inline"
          threadPanelShortcutLabel={null}
          rightPanelAvailable
          rightPanelOpen={false}
          rightPanelShortcutLabel={null}
          onToggleTerminal={vi.fn()}
          onToggleThreadPanel={vi.fn()}
          onToggleRightPanel={vi.fn()}
          onOpenParts={onOpenParts}
        />
        <Card checks={[PASS]} />
      </>,
    );
    const row = screen.getByRole("button", { name: "Open Parts" });
    await expect.element(row).toBeVisible();
    await row.click();
    expect(onOpenParts).toHaveBeenCalledOnce();
    expect(screen.container.querySelectorAll("[data-part-key]")).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "Parts" }).query()).toBeNull();
    expect(screen.container.textContent).not.toContain("Counting parts");
    expect(screen.container.textContent).not.toContain("to order");
  });

  it("says the quick checks pass on one quiet line, with no Ask bot", async () => {
    using _offline = seed();
    await using screen = await render(<Card checks={[PASS, PASS]} />);
    expect(screen.getByRole("button", { name: /to order/ }).query()).toBeNull();
    await expect.element(screen.getByText("Quick checks pass")).toBeVisible();
    await expect.element(screen.getByText("2/2")).toBeVisible();
    expect(page.getByRole("button", { name: "Ask bot" }).elements()).toHaveLength(0);
  });

  it("counts warnings and failures without listing them, and hands them to the bot", async () => {
    const onAskBot = vi.fn();
    const onFocusCheck = vi.fn();
    using _offline = seed();
    await using screen = await render(
      <Card checks={[PASS, WARN, WARN, FAIL]} onAskBot={onAskBot} onFocusCheck={onFocusCheck} />,
    );
    await expect.element(screen.getByText("1 failed · 2 warnings")).toBeVisible();
    expect(screen.container.textContent).not.toContain("thin wall");
    expect(screen.container.textContent).not.toContain("intersects");

    await screen.getByRole("button", { name: /1 failed · 2 warnings/ }).click();
    await screen.getByRole("button", { name: /Interference · Show in 3D/ }).click();
    expect(onFocusCheck).toHaveBeenCalledWith(FAIL);

    await screen.getByRole("button", { name: "Ask bot" }).click();
    const prompt = onAskBot.mock.calls[0]?.[0] as string;
    expect(prompt.split("\n").slice(1)).toEqual([
      "- Fail: Interference (root/gimbal/yoke/pivot-screw-0): screw intersects the bearing",
      `- Warn: Model warning (root/gimbal/yoke): ${WARN.detail}`,
      `- Warn: Model warning (root/gimbal/yoke): ${WARN.detail}`,
    ]);
  });

  it("words the summary and the bot prompt for warnings or failures alone", async () => {
    const onAskBot = vi.fn();
    using _offline = seed();
    await using warned = await render(<Card checks={[WARN]} onAskBot={onAskBot} />);
    await expect.element(warned.getByText("1 warning")).toBeVisible();
    await warned.getByRole("button", { name: "Ask bot" }).click();
    expect(onAskBot.mock.lastCall?.[0]).toContain(
      `- Warn: Model warning (root/gimbal/yoke): ${WARN.detail}`,
    );
    await warned.unmount();

    await using failed = await render(<Card checks={[FAIL, FAIL]} onAskBot={onAskBot} />);
    await expect.element(failed.getByText("2 checks failed")).toBeVisible();
    await failed.getByRole("button", { name: "Ask bot" }).click();
    expect(onAskBot.mock.lastCall?.[0]).toContain("- Fail: Interference");
  });
});
