/**
 * What `ink buy plan` prints for one enclosure, each handoff shape written once and filled in per
 * part. Copied from the real planner and OSH Cut adapter (miracleworks 7ad7f6b842) run against
 * scripted vendor replies. When their output changes, print the packets again and match it here.
 */
/* oxlint-disable t3code/no-em-dash-copy -- Mirrors the OSH Cut adapter's handoff instructions byte for byte. */
import type { MachinedPart } from "../inkProcurement.types";

const SAFETY = { human_approval_required: true, order_placed: false, payment_submitted: false };

const ALUMINUM = {
  requested: "aluminum-5052-h32-sheet",
  thickness_mm: 2.032,
  sendCutSend: {
    sku: "AL5052-080",
    shelf: "Metals -> Aluminum",
    stock: "5052 H32 Aluminum",
    tolerance: '0.012"',
  },
};
const ACRYLIC = {
  requested: "clear acrylic",
  thickness_mm: 3.175,
  sendCutSend: {
    sku: "ACR-125",
    shelf: "Plastics -> Acrylic",
    stock: "Clear Acrylic",
    tolerance: '0.015"',
  },
};

interface Part {
  readonly name: string;
  readonly material: typeof ALUMINUM;
  /** Flat width and height in millimetres. */
  readonly size: readonly [number, number];
}

const WINDOW: Part = { name: "window", material: ACRYLIC, size: [150, 100] };
/** The four metal panels OSH Cut quotes together as one cart. */
const PANELS: readonly Part[] = [
  { name: "front", material: ALUMINUM, size: [200, 120] },
  { name: "back", material: ALUMINUM, size: [200, 120] },
  { name: "lid", material: ALUMINUM, size: [200, 150] },
  { name: "base", material: ALUMINUM, size: [200, 150] },
];
const PARTS = [...PANELS, WINDOW];

/** The same parts as `ink bom` lists them, for the report the packets are read against. */
export const enclosureCutParts: readonly MachinedPart[] = PARTS.map(({ name, material, size }) => ({
  id: `custom:${name}`,
  name,
  process: "laser_cut",
  quantity: 1,
  material: material.requested,
  material_inferred: false,
  envelope_mm: [...size, material.thickness_mm],
  raw_stock_mm: [...size, material.thickness_mm],
  stock_form: "flat sheet",
  classification_reason: "",
}));

const inches = (mm: number) => `${(mm / 25.4).toFixed(3)}"`;
const gauge = (part: Part) => inches(part.material.thickness_mm);
const thickness = (part: Part) => `${part.material.thickness_mm.toFixed(2)} mm`;
const flatInches = ({ size: [width, height] }: Part) => `${inches(width)} x ${inches(height)}`;

const MCMASTER = {
  adapter: "order_pad_mcmaster",
  vendor: "McMaster-Carr",
  rung: 2,
  safety: SAFETY,
  handoff: {
    kind: "copy_order_pad",
    format: "mcmaster_order_pad_tsv",
    upload_url: "https://www.mcmaster.com/order/",
    filename: "order-pad-mcmaster-carr.csv",
    paste_text: "91290A115\t16\n90592A085\t16",
    csv_content:
      "Part Number,Quantity,Description\n91290A115,16,M3 x 10 socket head screw\n90592A085,16,M3 hex nut\n",
    instructions:
      "Open https://www.mcmaster.com/order/, paste the copied part list into Order Pad (or upload the CSV), verify pack pricing, and check out.",
  },
  items: [
    { sku: "91290A115", name: "M3 x 10 socket head screw", unit_price: 0.12, order_cost: 1.92 },
    { sku: "90592A085", name: "M3 hex nut", unit_price: 0.04, order_cost: 0.64 },
  ].map((screw) => ({
    ...screw,
    id: screw.sku,
    quantity: 16,
    order_quantity: 16,
    currency: "USD",
    price_freshness: "observed_catalog",
    url: `https://www.mcmaster.com/${screw.sku}/`,
  })),
  preflight: {
    status: "pass",
    measured_facts: [
      { name: "order_pad_ready_lines", source: "ink-bom", unit: "lines", value: "2/2" },
      { name: "order_pad_format", source: "order_pad_mcmaster", value: "mcmaster_order_pad_tsv" },
    ],
  },
  pricing: {
    freshness: "observed_catalog",
    currency: "USD",
    observed_at: "2026-11-20",
    subtotal: 2.56,
    order_total: 2.56,
    priced_items: 2,
    unpriced_items: 0,
    note: "Prices are observed catalog snapshots from `ink bom`, not live vendor quotes.",
  },
};

const SCS = "https://app.sendcutsend.com";
const SCS_CATALOG = "https://cdn.sendcutsend.com/specs/sendcutsend-catalog.json";
const SCS_SPECS = "https://cdn.sendcutsend.com/specs/sendcutsend-specs.json";
const SCS_OFFLINE =
  "Offline mode: live SendCutSend CDN catalog/specs feeds were not fetched. Pass `--live` to validate stock, thickness, size limits, bending, and hole spacing against SendCutSend's live rules.";

/**
 * One part to upload at SendCutSend, which never prices through an API. Offline the planner only
 * measures the part; a live check also matches it to SendCutSend's stock and cites its rules.
 */
function sendCutSend(part: Part, live: boolean, warnings: readonly string[] = []) {
  const { name, material } = part;
  const [width, height] = part.size;
  const { sku, shelf, tolerance } = material.sendCutSend;
  const stock = `${material.sendCutSend.stock} @ ${gauge(part)}`;
  return {
    adapter: "sendcutsend_preflight",
    vendor: "SendCutSend",
    rung: 2,
    safety: SAFETY,
    handoff: {
      kind: "upload_bundle",
      upload_url: SCS,
      ...(live && { material_sku: sku }),
      files: [
        {
          path: `${name}.dxf`,
          format: "DXF (.dxf) or STEP (.step)",
          purpose:
            "Export via `ink step export` (3D/bent) or `ink drawing` (2D flat DXF, $INSUNITS=4 mm)",
          exists: false,
        },
      ],
      configurator_steps: [
        `Open ${SCS} and upload the DXF (.dxf) or STEP (.step) file.`,
        "In the 'Confirm drawing units' dialog, select MM (or INCH matching your export) and click CONFIRM.",
        live
          ? `Select Material: ${shelf} -> ${stock} (SKU: ${sku}).`
          : `Select Material matching '${material.requested}' in SendCutSend's configurator.`,
        "Add Services / Finishing: none requested (or choose deburring/anodizing/powder coat in Step 3-4).",
        "Set quantity to 1, review price and lead time, add to cart, and check out.",
      ],
      instructions: live
        ? `Upload the bundle at ${SCS}, confirm drawing units (MM), select the verified material SKU, review instant pricing, and approve checkout.`
        : `Run with \`--live\` to verify material SKU & live SendCutSend DFM rules, then upload the exported DXF/STEP at ${SCS}.`,
    },
    items: [
      {
        id: name,
        name,
        instance_paths: [`enclosure/${name}`],
        quantity: 1,
        order_quantity: 1,
        price_freshness: "quote_required",
        url: SCS,
        ...(live && { sku, in_stock: true }),
        notes: [
          live
            ? `Matched ${sku} (${stock}); upload at ${SCS} for instant pricing.`
            : `Material: ${material.requested} | Process: sheet/laser`,
        ],
      },
    ],
    preflight: {
      status: warnings.length > 0 ? "warn" : "pass",
      ...(warnings.length > 0 && { warnings }),
      ...(live && {
        cited_rules: [
          {
            rule: "material_in_stock",
            limit: "out_of_stock == false",
            passed: true,
            source_url: SCS_CATALOG,
            detail: `${sku} is currently in stock.`,
          },
          {
            rule: "sheet_thickness_match",
            limit: `${gauge(part)} +/- ${tolerance} (${thickness(part)})`,
            passed: true,
            source_url: SCS_SPECS,
            detail: `Part thickness ${gauge(part)} (${thickness(part)}) vs ${sku} nominal ${gauge(part)} (${thickness(part)}), delta 0.000".`,
          },
          {
            rule: "min_part_size",
            limit: '0.500" x 0.500"',
            passed: true,
            source_url: SCS_SPECS,
            detail: `Part flat envelope is ${flatInches(part)} (${width.toFixed(1)} x ${height.toFixed(1)} mm).`,
          },
          {
            rule: "max_part_size",
            limit: '44.00" x 30.00"',
            passed: true,
            source_url: SCS_SPECS,
            detail: `Part flat envelope is ${flatInches(part)}.`,
          },
        ],
      }),
      measured_facts: [
        { name: "part_name", source: "ink-geometry", value: name },
        { name: "requested_material", source: "ink-geometry", value: material.requested },
        {
          name: "flat_envelope",
          source: "ink-geometry",
          unit: "mm",
          value: `${width.toFixed(2)} x ${height.toFixed(2)} mm (${flatInches(part)})`,
        },
        {
          name: "thickness",
          source: "ink-geometry",
          unit: "mm",
          value: `${thickness(part)} (${gauge(part)})`,
        },
        ...(live
          ? [
              {
                name: "sendcutsend_catalog_materials",
                source: SCS_CATALOG,
                unit: "materials",
                value: "2",
              },
              { name: "matched_sendcutsend_sku", source: SCS_CATALOG, value: `${sku} (${stock})` },
            ]
          : [{ name: "scs_feed_status", source: "ink-buy", value: "offline_not_checked" }]),
      ],
    },
    pricing: {
      freshness: "quote_required",
      priced_items: 0,
      unpriced_items: 1,
      note: live
        ? "SendCutSend provides instant pricing in the web configurator upon upload (no public quoting API; never estimated)."
        : `SendCutSend shows instant pricing after uploading DXF/STEP at ${SCS} (no public quoting API).`,
    },
  };
}

const OSH = "https://app.oshcut.com";
const OSH_MCP = `${OSH}/api/mcp`;
const OSH_DOCS = `${OSH}/api/docs`;
const OSH_CART = `${OSH}/cart/O-7f3a9c21`;
const OSH_SHEET = "Aluminum 5052 H32";
const OSH_REFUSED =
  "1 of 4 part(s) failed the read-only DFM / bend check. Fix every error and re-run.";

const OSH_QUOTE = {
  freshness: "live_quote",
  currency: "USD",
  expires_at: "2026-12-17T17:30:00.000Z",
  subtotal: 92.14,
  order_total: 92.14,
  priced_items: 4,
  unpriced_items: 0,
  lead_times: [
    {
      label: "Expedited",
      business_days: 3,
      ship_date: "2026-12-17",
      total: 131.4,
      currency: "USD",
    },
    { label: "Standard", business_days: 6, ship_date: "2026-12-22", total: 92.14, currency: "USD" },
    { label: "Standby", business_days: 12, ship_date: "2026-12-30", total: 42.61, currency: "USD" },
  ],
  note: "Live OSH Cut combined cart quote for 4 parts (4 pcs total) sharing material & setup: headline 'Standard' $92.14 USD; cheapest 'Standby' $42.61 USD; 3 lead-time option(s); priced per order, not per part; shipping & tax at checkout.",
};

/**
 * The four panels as one OSH Cut order. OSH Cut checks every drawing first: when all can be cut it
 * makes a draft cart, priced as a whole once it finishes quoting; when one cannot (`refused`) it
 * makes no cart and the adapter hands the files back to upload by hand.
 */
function oshCut(reply: {
  readonly priced?: boolean;
  readonly refused?: string;
  readonly errors?: readonly string[];
  readonly warnings: readonly string[];
}) {
  const { priced = false, refused, errors = [], warnings } = reply;
  const cart = refused === undefined;
  const detected = ({ size: [width, height] }: Part) =>
    `${width.toFixed(2)} mm x ${height.toFixed(2)} mm`;
  return {
    adapter: "oshcut_mcp",
    vendor: "OSH Cut",
    rung: 4,
    safety: SAFETY,
    handoff: cart
      ? {
          kind: "open_cart_url",
          url: OSH_CART,
          order_guid: "O-7f3a9c21",
          is_private_link: true,
          instructions:
            "Open this private OSH Cut draft cart link (anyone with the link can edit the cart — do not publish publicly), verify material/taps/lead time, and complete human checkout.",
        }
      : {
          kind: "upload_bundle",
          upload_url: OSH,
          files: PANELS.map(({ name }) => ({
            path: `/tmp/ink-buy-export/${name}.dxf`,
            format: "DXF",
            purpose: "CAD file ready for OSH Cut live quote",
            exists: true,
          })),
          configurator_steps: PANELS.map(
            (part) =>
              `Upload ${part.name}.dxf (${part.name}, qty 1) and select ${OSH_SHEET} (${gauge(part)}).`,
          ),
          instructions: `No OSH Cut draft cart was created: ${OSH_REFUSED}`,
        },
    items: PANELS.map((part, index) => ({
      id: part.name,
      name: part.name,
      instance_paths: [`enclosure/${part.name}`],
      quantity: 1,
      order_quantity: 1,
      sku: `AL-5052 (${gauge(part)})`,
      in_stock: true,
      price_freshness: priced ? "live_quote" : "quote_required",
      ...(priced && { currency: "USD" }),
      ...(cart ? { url: OSH_CART, variant_id: `P-${4100 + index}` } : { url: OSH }),
      notes: [
        `Material: ${OSH_SHEET} (sheet_id=305)`,
        `Detected size: ${detected(part)}`,
        ...(cart ? ["Included in combined OSH Cut cart quote (shared material & setup)"] : []),
      ],
    })),
    preflight: {
      status: cart ? "warn" : "fail",
      ...(errors.length > 0 && { errors }),
      warnings,
      cited_rules: PANELS.flatMap((part) => [
        {
          rule: "oshcut_manufacturability",
          limit: "manufacturable == true",
          passed: part.name !== refused,
          source_url: OSH_DOCS,
          detail: `[${part.name}] OSH Cut live DFM check for ${OSH_SHEET} (sheet_id=305).`,
        },
        {
          rule: "oshcut_bend_count",
          limit: "detected bends == 0 (design)",
          passed: true,
          source_url: OSH_DOCS,
          detail: `[${part.name}] Design has 0 bend(s); OSH Cut detected 0 in ${part.name}.dxf.`,
        },
        {
          rule: "oshcut_sheet_thickness",
          limit: `${gauge(part)} +/- 0.050"`,
          passed: true,
          source_url: OSH_DOCS,
          detail: `[${part.name}] Requested ${gauge(part)} (${thickness(part)}) vs OSH Cut sheet ${gauge(part)} (${thickness(part)}), delta 0.000".`,
        },
      ]),
      measured_facts: [
        { name: "oshcut_cart_parts", source: "ink-buy", value: "4 parts, 4 pcs in one draft cart" },
        ...PANELS.flatMap((part) => [
          {
            name: "oshcut_material",
            source: OSH_MCP,
            value: `[${part.name}] ${OSH_SHEET} @ ${gauge(part)} (sheet_id=305)`,
          },
          { name: "cad_file", source: "local-cad", value: `[${part.name}] ${part.name}.dxf` },
          {
            name: "detected_bend_count",
            source: OSH_MCP,
            unit: "bends",
            value: `[${part.name}] 0`,
          },
          {
            name: "detected_part_size",
            source: OSH_MCP,
            value: `[${part.name}] ${detected(part)}`,
          },
        ]),
        ...(cart
          ? []
          : [
              {
                name: "oshcut_draft_cart",
                source: "ink-buy",
                value: "refused: 1 of 4 part(s) failed the OSH Cut DFM / bend check",
              },
            ]),
      ],
    },
    pricing: priced
      ? OSH_QUOTE
      : {
          freshness: "quote_required",
          priced_items: 0,
          unpriced_items: PANELS.length,
          note: cart
            ? "OSH Cut draft cart created; open cart_url to review live lead-time pricing for the combined cart."
            : `No OSH Cut draft cart was created: ${OSH_REFUSED}`,
        },
  };
}

type Fabrication = ReturnType<typeof sendCutSend> | ReturnType<typeof oshCut>;

/** One packet: the McMaster order pad, the custom parts' handoffs and the planner's tally of both. */
function packet(live: boolean, custom_fabrication: readonly Fabrication[]) {
  const all = [MCMASTER, ...custom_fabrication];
  const count = (matches: (handoff: Fabrication) => boolean) =>
    custom_fabrication.filter(matches).length;
  const rungs = (rung: number) => all.filter((handoff) => handoff.rung === rung).length;
  const quote = custom_fabrication.find((handoff) => handoff.pricing.freshness === "live_quote");
  return {
    schema_version: "1.0.0",
    assembly_name: "enclosure",
    source_file: "/proj/enclosure.ink",
    live_network_used: live,
    safety: SAFETY,
    handoffs: [MCMASTER],
    custom_fabrication,
    summary: {
      order_complete: true,
      vendor_handoffs: 1,
      custom_fab_handoffs: custom_fabrication.length,
      quote_required_handoffs: count((handoff) => handoff.pricing.freshness === "quote_required"),
      preflight_failures: count((handoff) => handoff.preflight.status === "fail"),
      preflight_warnings: count((handoff) => handoff.preflight.status === "warn"),
      rung_counts: rungs(4) > 0 ? { "2": rungs(2), "4": rungs(4) } : { "2": rungs(2) },
      total_items_to_buy: 7,
      total_qty_to_buy: 37,
      unclassified_parts: 0,
      unclassified_units: 0,
      observed_catalog_usd: 2.56,
      live_priced_usd: quote && "order_total" in quote.pricing ? quote.pricing.order_total : 0,
      budgetary_estimate_usd: 0,
    },
  };
}

const NARROW = "Narrow features: Your drawing contains 1 narrow or sharp area.";
const CART_WARNINGS = [
  `[lid] ${NARROW}`,
  "[front] Cart DFM warning: Narrow features: Your drawing contains 2 narrow or sharp areas.",
];
const windowUpload = sendCutSend(WINDOW, true);

export const oshCutPackets = {
  /** The plan before any quote: every cut part waits at SendCutSend, unchecked. */
  catalog: packet(
    false,
    PARTS.map((part) => sendCutSend(part, false, [SCS_OFFLINE])),
  ),
  /** The panels in one priced OSH Cut draft cart. The window stays at SendCutSend. */
  liveQuote: packet(true, [oshCut({ priced: true, warnings: CART_WARNINGS }), windowUpload]),
  /** A draft cart OSH Cut has made but not finished pricing. */
  livePending: packet(true, [
    oshCut({
      warnings: [
        ...CART_WARNINGS,
        "OSH Cut quote_cart reported complete=false (quote still processing); open cart_url for final live pricing.",
      ],
    }),
    windowUpload,
  ]),
  /** No cart: OSH Cut cannot cut the base's holes. */
  liveDfmFail: packet(true, [
    oshCut({
      refused: "base",
      errors: [
        "[base] Small holes: Your drawing has 4 holes that are too small to cut in this material. The minimum hole size for the selected material is 0.483 mm.",
      ],
      warnings: [`[lid] ${NARROW}`, `[base] ${NARROW}`],
    }),
    windowUpload,
  ]),
  /** OSH Cut unreachable: each panel falls back to SendCutSend and says why. */
  liveDown: packet(true, [
    ...PANELS.map((part) =>
      sendCutSend(part, true, [
        `'${part.name}': OSH Cut batch quote failed (MCP ${OSH_MCP} (list_materials) returned HTTP 503: upstream down); quoted separately with SendCutSend instead.`,
      ]),
    ),
    windowUpload,
  ]),
};
