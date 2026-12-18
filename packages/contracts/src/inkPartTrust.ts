/** Ink grades cited sources out of four and loaded model coverage out of six.
 * A vendor reference alone cannot establish geometric accuracy. */
export type PartTrustSourceTier =
  | "vendor-cad"
  | "manufacturer-table"
  | "standard"
  | "drawing"
  | "listing"
  | "fingerprinted"
  | "visual"
  | "linked"
  | "unknown";

export type PartTrustGeometry =
  | "vendor-cad-reference"
  | "has-dimension-citation"
  | "envelope"
  | "unverified";

/** `unchecked`: the model was not loaded, so mass coverage is unknown (not missing). */
export type PartTrustMass = "covered" | "missing" | "disputed" | "unchecked";

export interface PartTrustFieldCitation {
  readonly tier: PartTrustSourceTier;
  /** Index into the record's `sources` (then `source`); null when the citation names none of them. */
  readonly source_index: number | null;
}

export interface PartTrust {
  /** 0–10. Null when the part's model was not loaded, so coverage could not be graded. */
  readonly score: number | null;
  readonly provenance: {
    readonly points: number;
    readonly best_source: PartTrustSourceTier;
    /** Cited record fields (`geometry`, `dimensions.bore`, …) and the source tier behind each. */
    readonly fields: Readonly<Record<string, PartTrustFieldCitation>>;
    /** The record or one of its notes marks a value as estimated. */
    readonly estimates: boolean;
    /** Sources disagree somewhere in the record (costs a provenance point). */
    readonly conflicts: boolean;
  };
  readonly coverage: {
    readonly points: number;
    readonly geometry: PartTrustGeometry;
    readonly step_comparison: boolean;
    readonly supplier: boolean;
    readonly price: "recorded" | "unknown";
    readonly mass: PartTrustMass;
    /** Null when unchecked. */
    readonly frames: boolean | null;
    readonly rating_rules: boolean | null;
    /** Which inputs (`material`, `mass`, …) covered the model's leaves. */
    readonly mass_inputs?: readonly string[];
    /** Instance paths in the part's default target with no mass. */
    readonly missing_mass?: readonly string[];
  };
}

const SOURCE_TIERS: ReadonlySet<string> = new Set<PartTrustSourceTier>([
  "vendor-cad",
  "manufacturer-table",
  "standard",
  "drawing",
  "listing",
  "fingerprinted",
  "visual",
  "linked",
  "unknown",
]);
const GEOMETRIES: ReadonlySet<string> = new Set<PartTrustGeometry>([
  "vendor-cad-reference",
  "has-dimension-citation",
  "envelope",
  "unverified",
]);
const MASSES: ReadonlySet<string> = new Set<PartTrustMass>([
  "covered",
  "missing",
  "disputed",
  "unchecked",
]);

const PROVENANCE_MAX = 4;
const COVERAGE_MAX = 6;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function points(value: unknown, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max
    ? value
    : null;
}

function strings(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? (value as string[])
    : undefined;
}

function nullableBoolean(value: unknown): boolean | null | undefined {
  return value === null || typeof value === "boolean" ? value : undefined;
}

/**
 * Reads a grade from untrusted CLI JSON. Anything malformed or out of range is rejected whole:
 * a half-read grade would misstate the evidence, and an absent one reads as ungraded.
 */
export function decodePartTrust(value: unknown): PartTrust | null {
  const trust = record(value);
  const provenance = record(trust?.provenance);
  const coverage = record(trust?.coverage);
  if (!trust || !provenance || !coverage) return null;

  const provenancePoints = points(provenance.points, PROVENANCE_MAX);
  const coveragePoints = points(coverage.points, COVERAGE_MAX);
  const bestSource = provenance.best_source;
  const geometry = coverage.geometry;
  const mass = coverage.mass;
  const frames = nullableBoolean(coverage.frames);
  const ratingRules = nullableBoolean(coverage.rating_rules);
  if (
    provenancePoints === null ||
    coveragePoints === null ||
    typeof bestSource !== "string" ||
    !SOURCE_TIERS.has(bestSource) ||
    typeof geometry !== "string" ||
    !GEOMETRIES.has(geometry) ||
    typeof mass !== "string" ||
    !MASSES.has(mass) ||
    typeof provenance.estimates !== "boolean" ||
    typeof provenance.conflicts !== "boolean" ||
    typeof coverage.step_comparison !== "boolean" ||
    typeof coverage.supplier !== "boolean" ||
    (coverage.price !== "recorded" && coverage.price !== "unknown") ||
    frames === undefined ||
    ratingRules === undefined
  ) {
    return null;
  }

  // The score is exactly provenance plus coverage once graded, and null only while unchecked.
  let score: number | null;
  if (trust.score === null) {
    if (mass !== "unchecked") return null;
    score = null;
  } else {
    score = points(trust.score, PROVENANCE_MAX + COVERAGE_MAX);
    if (score === null || mass === "unchecked" || score !== provenancePoints + coveragePoints) {
      return null;
    }
  }

  const fields: Record<string, PartTrustFieldCitation> = {};
  const rawFields = record(provenance.fields);
  if (!rawFields) return null;
  for (const [path, raw] of Object.entries(rawFields)) {
    const citation = record(raw);
    const tier = citation?.tier;
    const index = citation?.source_index;
    if (typeof tier !== "string" || !SOURCE_TIERS.has(tier)) return null;
    if (index !== null && (typeof index !== "number" || !Number.isInteger(index) || index < 0)) {
      return null;
    }
    fields[path] = { tier: tier as PartTrustSourceTier, source_index: index };
  }

  const massInputs = strings(coverage.mass_inputs);
  const missingMass = strings(coverage.missing_mass);
  return {
    score,
    provenance: {
      points: provenancePoints,
      best_source: bestSource as PartTrustSourceTier,
      fields,
      estimates: provenance.estimates,
      conflicts: provenance.conflicts,
    },
    coverage: {
      points: coveragePoints,
      geometry: geometry as PartTrustGeometry,
      step_comparison: coverage.step_comparison,
      supplier: coverage.supplier,
      price: coverage.price,
      mass: mass as PartTrustMass,
      frames,
      rating_rules: ratingRules,
      ...(massInputs ? { mass_inputs: massInputs } : {}),
      ...(missingMass ? { missing_mass: missingMass } : {}),
    },
  };
}

/**
 * The catalog import path (`parts/FAMILY/NAME.ink`) a Parts list row names, or null. A record's
 * `.json` beside its `.ink` names the same part. Absolute or escaping paths are refused: they
 * could not be handed to `ink parts info` as an import.
 */
export function partImportPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.replace(/\\/g, "/").replace(/\.json$/, ".ink");
  if (!/^parts\/[A-Za-z0-9._ +-]+(?:\/[A-Za-z0-9._ +-]+)*\.ink$/.test(path)) return null;
  if (path.split("/").some((segment) => segment === "." || segment === "..")) return null;
  return path;
}
