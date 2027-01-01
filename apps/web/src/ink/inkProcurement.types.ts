/**
 * Wire types for `ink bom --json` and `ink buy --json`, field for field with
 * `ink-bom/src/types.rs` and `ink-buy/src/schema.rs`. JSON is snake_case; fields the Rust side
 * skips when empty are optional here. Decode at the boundary (`inkProcurement.decode.ts`) rather
 * than trusting these shapes blindly.
 */

/** A part picture: a data URI or image URL (an Ink 3D render, a vendor product photo). Optional everywhere. */
export type ThumbnailUrl = string;

/** The pictures any part may carry. */
interface PartPictures {
  readonly thumbnail_url?: ThumbnailUrl;
  readonly image_url?: ThumbnailUrl;
}

/** What every modeled (made or unclassified) part reports about its geometry. */
interface ModeledPart extends PartPictures {
  readonly line_id?: string;
  readonly id: string;
  readonly name: string;
  readonly quantity: number;
  readonly envelope_mm: readonly [number, number, number];
  readonly solid_volume_cm3?: number;
  readonly instance_paths?: readonly string[];
}

// ── ink bom ───────────────────────────────────────────────────────────

export type BuyCategory =
  | "mechanical"
  | "electronics"
  | "fastener"
  | "motion"
  | "sensor"
  | "hardware";
export type PriceBasis = "each" | "pack" | "per_link" | "per_lb";
export type FabProcess = "cnc_mill" | "cnc_turn" | "laser_cut" | "sheet_metal";

export interface ObservedPrice {
  readonly currency: string;
  readonly basis: PriceBasis;
  readonly unit_price?: number;
  readonly pack_price?: number;
  readonly pack_qty?: number;
  readonly observed_at?: string;
  readonly note?: string;
}

export interface AlternateSupplier {
  readonly vendor: string;
  readonly sku?: string;
  readonly url?: string;
  readonly price?: ObservedPrice;
}

export interface BenchMatch {
  readonly bench_id: string;
  readonly bench_name: string;
  /** `sku` | `mpn` | `name` | `fastener_kit` | `term` */
  readonly match_kind: string;
  readonly remaining?: BuyItem;
}

export interface PartMass {
  readonly unit_mass_g?: number;
  readonly total_mass_g?: number;
  readonly mass_estimate?: {
    readonly unit_range_g?: readonly [number, number];
    readonly total_range_g: readonly [number, number];
    readonly sampled: boolean;
    readonly unsettled: boolean;
    readonly volume_accuracy_target: number;
  };
}

export interface BuyItem extends PartPictures, PartMass {
  readonly line_id?: string;
  readonly id: string;
  readonly name: string;
  readonly trust?: unknown;
  readonly category: BuyCategory;
  readonly family?: string;
  readonly manufacturer?: string;
  readonly mpn?: string;
  readonly vendor: string;
  readonly has_vendor: boolean;
  readonly sku?: string;
  readonly quantity: number;
  readonly packs_to_order?: number;
  readonly cuts_mm?: readonly number[];
  readonly purchase_hold?: string;
  readonly min_order_qty?: number;
  readonly pack_qty?: number;
  readonly price?: ObservedPrice;
  readonly extended_cost?: number;
  readonly order_cost?: number;
  readonly purchase_url?: string;
  readonly lookup_url?: string;
  readonly spec_url?: string;
  readonly datasheet_url?: string;
  readonly footprint?: string;
  readonly designators?: readonly string[];
  readonly instance_paths?: readonly string[];
  readonly alternate_suppliers?: readonly AlternateSupplier[];
  readonly source: string;
  readonly source_ref_in_definition?: boolean;
  readonly notes?: string;
  /** In-house shop prep for cut-to-length or lightly modified COTS stock (e.g. cut lengths, tapping, drilling). */
  readonly shop_prep?: string;
  readonly on_bench?: BenchMatch;
  readonly status?: string;
}

export interface VendorGroup {
  readonly vendor: string;
  readonly matched_vendor: boolean;
  readonly line_count: number;
  readonly total_quantity: number;
  readonly priced_subtotal_usd: number | null;
  readonly order_subtotal_usd: number | null;
  readonly non_usd_subtotals?: Readonly<Record<string, number>>;
  readonly priced_lines: number;
  readonly unpriced_lines: number;
  readonly items: readonly BuyItem[];
}

interface FabricatedPart extends ModeledPart {
  /** Older reports omit this. A null choice means this line has no fabrication target. */
  readonly cad?: { readonly target: string; readonly dxf_axis?: string } | null;
}

export interface PrintPart extends FabricatedPart {
  readonly material: string;
  readonly material_inferred: boolean;
  readonly est_filament_mass_g?: number;
  readonly total_filament_mass_g?: number;
  readonly est_print_time_min?: number;
  readonly total_print_time_min?: number;
  readonly estimation_assumptions: string;
  readonly classification_reason: string;
}

export interface MachinedPart extends FabricatedPart, PartMass {
  readonly material_note?: string;
  readonly process: FabProcess;
  readonly process_inferred?: boolean;
  readonly material: string;
  readonly material_inferred: boolean;
  readonly raw_stock_mm: readonly [number, number, number];
  readonly stock_form: string;
  readonly bend_count?: number;
  readonly sheet_thickness_mm?: number | null;
  readonly raw_stock_mass_g?: number;
  readonly classification_reason: string;
}

export interface PcbFabItem extends PartPictures {
  readonly line_id?: string;
  readonly name: string;
  readonly source_file: string;
  readonly quantity: number;
  readonly width_mm: number;
  readonly height_mm: number;
  readonly thickness_mm: number;
  readonly layers: number;
  readonly component_count: number;
  readonly unique_components: number;
  readonly suggested_fab: string;
  readonly fab_url: string;
}

export interface UnclassifiedPart extends ModeledPart, PartMass {
  readonly material_note?: string;
  readonly cut_length_mm?: number;
  readonly material?: string;
  readonly reason: string;
}

export interface BomSummary {
  readonly cots_line_items: number;
  readonly cots_total_qty: number;
  readonly cots_with_vendor_and_sku: number;
  readonly cots_missing_vendor_or_sku: number;
  readonly cots_with_observed_price: number;
  readonly cots_missing_price: number;
  readonly known_cots_unit_cost_usd: number;
  readonly known_cots_order_cost_usd: number;
  readonly known_cots_non_usd?: Readonly<Record<string, number>>;
  readonly vendor_count: number;
  readonly print_3d_line_items: number;
  readonly print_3d_total_qty: number;
  readonly total_print_filament_g: number;
  readonly total_print_time_min: number;
  readonly cnc_laser_line_items: number;
  readonly cnc_laser_total_qty: number;
  readonly total_machined_mass_g: number;
  readonly total_raw_stock_mass_g: number;
  readonly pcb_fab_count: number;
  readonly unclassified_line_items: number;
  readonly unclassified_total_qty: number;
  readonly missing_mass_line_items: number;
}

export interface BomBenchSummary {
  readonly profile_path: string;
  readonly profile_item_count: number;
  readonly matched_lines: number;
  readonly matched_qty: number;
  readonly need_to_order_lines: number;
  readonly need_to_order_qty: number;
  readonly saved_order_cost_usd: number | null;
  readonly need_to_order_cost_usd: number | null;
  readonly known_order_subtotal_usd?: number | null;
  readonly unpriced_lines?: number;
  readonly non_usd_lines?: number;
}

/** A wire left out of the cut list, by path: too short to reach, or not laid. */
interface WireNotCut {
  readonly wire: string;
  readonly why: string;
}

export interface BomReport {
  readonly schema_version: string;
  readonly assembly_name: string;
  readonly source_file: string;
  readonly target?: string;
  readonly load_ms: number;
  readonly extract_ms: number;
  readonly total_placed_instances: number;
  readonly total_line_items: number;
  readonly buy_by_vendor: readonly VendorGroup[];
  readonly print_3d: readonly PrintPart[];
  readonly cnc_laser: readonly MachinedPart[];
  readonly pcb_fab: readonly PcbFabItem[];
  readonly unclassified: readonly UnclassifiedPart[];
  readonly wires_not_cut?: readonly WireNotCut[];
  readonly summary: BomSummary;
  readonly bench?: BomBenchSummary;
}

// ── ink buy ───────────────────────────────────────────────────────────

export type Rung = 1 | 2 | 3 | 4;
export type PriceFreshness =
  | "live_quote"
  | "live_store_price"
  | "budgetary_estimate"
  | "observed_catalog"
  | "quote_required";
export type PreflightStatus = "pass" | "warn" | "fail" | "not_applicable";

export interface SafetyInvariant {
  readonly order_placed: boolean;
  readonly payment_submitted: boolean;
  readonly human_approval_required: boolean;
}

export interface QuantityBreak {
  readonly quantity: number;
  readonly unit_price: number;
  readonly setup_fee?: number;
  readonly subtotal: number;
  readonly currency: string;
  readonly lead_time?: string;
}

export interface LeadTimeOption {
  readonly label: string;
  readonly business_days?: number;
  readonly ship_date?: string;
  readonly total: number;
  readonly currency: string;
}

export interface PricingInfo {
  readonly freshness: PriceFreshness;
  readonly currency?: string;
  readonly subtotal?: number;
  readonly order_total?: number;
  readonly non_usd_subtotals?: Readonly<Record<string, number>>;
  readonly priced_items: number;
  readonly unpriced_items: number;
  readonly quantity_breaks?: readonly QuantityBreak[];
  readonly lead_times?: readonly LeadTimeOption[];
  readonly observed_at?: string;
  readonly expires_at?: string;
  readonly note?: string;
}

export interface MeasuredFact {
  readonly name: string;
  readonly value: string;
  readonly unit?: string;
  readonly source: string;
}

export interface CitedRule {
  readonly rule: string;
  readonly limit: string;
  readonly passed: boolean;
  readonly source_url: string;
  readonly detail?: string;
}

export interface PreflightReport {
  readonly credentials_required?: boolean;
  readonly missing_export?: boolean;
  readonly status: PreflightStatus;
  readonly measured_facts?: readonly MeasuredFact[];
  readonly cited_rules?: readonly CitedRule[];
  readonly warnings?: readonly string[];
  readonly errors?: readonly string[];
}

export interface ItemLink {
  readonly name: string;
  readonly sku?: string;
  readonly quantity: number;
  readonly url: string;
  readonly is_direct_product_url: boolean;
}

export interface BundleFile {
  readonly path: string;
  readonly format: string;
  readonly purpose: string;
  readonly exists: boolean;
}

export type HandoffAction =
  | {
      readonly kind: "open_checkout_url";
      readonly url: string;
      readonly quote_id?: string;
      readonly is_private_link: boolean;
      readonly instructions: string;
    }
  | {
      readonly kind: "open_cart_url";
      readonly url: string;
      readonly order_guid?: string;
      readonly is_private_link: boolean;
      readonly unresolved_skus?: readonly string[];
      readonly instructions: string;
    }
  | {
      readonly kind: "copy_order_pad";
      readonly format: string;
      readonly paste_text: string;
      readonly csv_content: string;
      readonly filename: string;
      readonly upload_url: string;
      readonly instructions: string;
    }
  | {
      readonly kind: "upload_bundle";
      readonly upload_url: string;
      readonly material_sku?: string;
      readonly files?: readonly BundleFile[];
      readonly configurator_steps?: readonly string[];
      readonly instructions: string;
    }
  | {
      readonly kind: "open_links";
      readonly links: readonly ItemLink[];
      readonly instructions: string;
    }
  /** A kind this build does not know yet: rendered as a plain card with no action. */
  | { readonly kind: "unknown"; readonly instructions: string };

export interface ProcurementItem extends PartPictures {
  readonly purchase_hold?: string;
  readonly line_id?: string;
  readonly sheet_ops_review?: boolean;
  readonly holds?: readonly string[];
  readonly instance_paths?: readonly string[];
  readonly id: string;
  readonly name: string;
  readonly assumed_process?: FabProcess;
  readonly sku?: string;
  readonly manufacturer?: string;
  readonly mpn?: string;
  readonly quantity: number;
  readonly order_quantity: number;
  readonly pack_qty?: number;
  readonly variant_id?: string;
  readonly in_stock?: boolean;
  readonly unit_price?: number;
  readonly order_cost?: number;
  readonly currency?: string;
  readonly price_freshness: PriceFreshness;
  readonly price_note?: string;
  readonly observed_at?: string;
  readonly url?: string;
  readonly spec_url?: string;
  readonly datasheet_url?: string;
  readonly shop_prep?: string;
  readonly notes?: readonly string[];
}

export interface SettlementMetadata {
  readonly eligible: boolean;
  readonly provider: string;
  readonly note: string;
}

export interface ProcurementHandoff {
  readonly workflow_kind?: string;
  readonly workflow?: string;
  readonly quote_expires_at?: string | null;
  readonly readiness?: string;
  readonly holds?: readonly string[];
  readonly missing_sku_count?: number;
  readonly sheet_ops_review?: boolean;
  readonly partial_coverage?: boolean;
  readonly credentials_required?: boolean;
  readonly rung: Rung;
  readonly vendor: string;
  readonly adapter: string;
  readonly preflight: PreflightReport;
  readonly pricing: PricingInfo;
  readonly handoff: HandoffAction;
  readonly items: readonly ProcurementItem[];
  readonly safety: SafetyInvariant;
  readonly settlement?: SettlementMetadata;
}

export interface BenchSubtractedItem {
  readonly name: string;
  readonly vendor: string;
  readonly sku?: string;
  readonly quantity: number;
  readonly bench_id: string;
  readonly bench_name: string;
}

export interface BenchSubtraction {
  readonly profile_path: string;
  readonly subtracted_lines: number;
  readonly subtracted_qty: number;
  readonly saved_order_cost_usd: number | null;
  readonly subtracted_items?: readonly BenchSubtractedItem[];
}

export interface OrderPacketSummary {
  readonly in_house_line_ids?: readonly string[];
  readonly stock_warnings?: readonly string[];
  readonly wires_not_cut?: readonly WireNotCut[];
  readonly missing_sku_lines?: number;
  readonly sheet_lines_to_review?: number;
  readonly purchase_holds?: number;
  readonly out_of_stock_lines?: number;
  readonly vendor_handoffs: number;
  readonly custom_fab_handoffs: number;
  readonly total_items_to_buy: number;
  readonly total_qty_to_buy: number;
  readonly rung_counts: Readonly<Record<string, number>>;
  readonly live_priced_usd: number;
  readonly observed_catalog_usd: number;
  readonly budgetary_estimate_usd?: number;
  readonly budgetary_handoffs?: number;
  readonly unpriced_lines?: number;
  readonly order_complete?: boolean;
  readonly pricing_complete?: boolean;
  readonly quote_required_handoffs: number;
  readonly preflight_failures: number;
  readonly preflight_warnings: number;
  readonly unclassified_parts: number;
}

export interface OrderPacket {
  readonly schema_version: string;
  readonly assembly_name: string;
  readonly source_file: string;
  readonly live_network_used: boolean;
  readonly bench_subtracted?: BenchSubtraction;
  readonly handoffs: readonly ProcurementHandoff[];
  readonly custom_fabrication?: readonly ProcurementHandoff[];
  readonly summary: OrderPacketSummary;
  readonly safety: SafetyInvariant;
}

// ── Ink Build server bridge (`apps/server/src/ink/procurement.ts`) ────

export interface ProcurementUnavailable {
  readonly available: false;
  readonly reason: "ink-cli-missing" | "plugin-missing" | "no-model";
  readonly plugin?: "bom" | "buy";
  readonly hint: string;
}

export interface ExportResponse {
  readonly omissions?: readonly string[];
  readonly downloads?: Readonly<Record<string, string>>;
  readonly available: true;
  readonly dir: string;
  readonly relativeDir: string;
  readonly files: Readonly<Record<string, string>>;
}
