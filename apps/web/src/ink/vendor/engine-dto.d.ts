// Generated from ink/app/schema/engine-dto.schema.json by scripts/sync-ink-viewport.mjs.

/**
 * An HTTP /state response or an /events message.
 */
export type EngineDto = EngineStateDto | EngineEvent;
export type BuildStatus =
  | {
      state: "empty";
    }
  | {
      state: "building";
    }
  | {
      checks_failed: number;
      checks_passed: number;
      state: "ok";
    }
  | {
      message: string;
      state: "failed";
    };
export type CheckStatusDto = "pass" | "warn" | "fail" | "running";
export type EvidenceState = "unavailable" | "pending" | "ready" | "failed";
/**
 * Scientific colormap palette for scalar fields and colored polylines.
 */
export type Colormap = "viridis" | "inferno" | "coolwarm" | "turbo";
/**
 * Exact witness geometry: single point or paired caliper segment.
 */
export type WitnessGeometry =
  | {
      /**
       * @minItems 3
       * @maxItems 3
       */
      at_mm: [number, number, number];
      kind: "point";
    }
  | {
      /**
       * @minItems 3
       * @maxItems 3
       */
      a_mm: [number, number, number];
      /**
       * @minItems 3
       * @maxItems 3
       */
      b_mm: [number, number, number];
      kind: "segment";
    };
/**
 * A standard view direction.
 */
export type ViewPreset = "front" | "back" | "left" | "right" | "top" | "bottom" | "iso";
export type EngineEvent =
  | {
      state: EngineStateDto;
      type: "state";
    }
  | {
      bundle_revision?: number | null;
      focus: string | null;
      /**
       * The bot thread whose `viewer_camera` call this is, when its client named one.
       */
      origin?: string | null;
      pose: CameraPose | null;
      request_id?: string | null;
      type: "camera_command";
      view: ViewPreset | null;
    }
  | (
      | {
          bundle_revision: number;
          origin?: string | null;
          request_id?: string | null;
          type: "playback_command";
          action: "seek";
          t: number;
        }
      | {
          bundle_revision: number;
          origin?: string | null;
          request_id?: string | null;
          type: "playback_command";
          action: PlaybackAction;
        }
    )
  | {
      bundle_revision: number;
      origin?: string | null;
      request_id: string;
      type: "playhead_request";
    }
  | {
      bundle_url?: string | null;
      camera: CameraPose | null;
      focus: string | null;
      height: number | null;
      hide?: string[] | null;
      min_bundle_revision?: number | null;
      only?: string[] | null;
      request_id: string;
      slice: SlicePlane | null;
      t: number | null;
      target?: string | null;
      type: "snapshot_request";
      view: ViewPreset | null;
      width: number | null;
    }
  | {
      fraction?: number | null;
      jobId: string;
      message?: string | null;
      stage: string;
      type: "overlay_progress";
    }
  | {
      jobId: string;
      overlay: OverlaySummary;
      type: "overlay_ready";
    }
  | {
      cancelled: boolean;
      error: string;
      jobId: string;
      type: "overlay_failed";
    };
export type PlaybackAction = "play" | "pause" | "restart";

export interface EngineStateDto {
  bounds: BoundsDto | null;
  boxes: number;
  build: BuildStatus;
  buildProgress?: BuildProgressDto | null;
  bundleRevision: number;
  camera: CameraPose | null;
  /**
   * Changes when an input used only in an alternate case changes.
   */
  caseRevision: number;
  catalog: CatalogEntryDto[];
  checks: CheckDto[];
  checksMeta: ChecksMetaDto | null;
  checksState: EvidenceState;
  declaredRequirements: DeclaredRequirementDto[];
  /**
   * Values given that the last load refused, dropped from `params`.
   */
  droppedParams?: DroppedParamDto[];
  engineProtocol: number;
  examples: CatalogEntryDto[];
  file: string | null;
  fileAbs: string | null;
  focus: string | null;
  ghosting: boolean;
  instanceId: string;
  keepParts: string[];
  /**
   * Params the engine draws moved as they are dragged (`POST /params/sweep`), though `ink check` may say `rebuild`: it reads
   * the wires between moving parts as they were laid, and here they follow.
   */
  liveParams?: string[];
  loadMs: number | null;
  mass: MassSummary | null;
  massState: EvidenceState;
  mcpUrl: string;
  modelName: string;
  /**
   * What is shown is as another version of Ink left it, until this one has built the model.
   */
  older: boolean;
  overlays: OverlaySummary[];
  /**
   * Values the viewer gives the file's params (`POST /params`), canonical: the view is not the
   * file's own. Absent: the file's values.
   */
  params?: {
    [k: string]: number;
  };
  partColors: {
    /**
     * @minItems 3
     * @maxItems 3
     */
    [k: string]: [number, number, number];
  };
  parts: PartDto[];
  /**
   * What of the picture is not as the model has it, for the viewer to say.
   */
  pictureNotes?: string[];
  project: string;
  refining: boolean;
  revision: number;
  /**
   * True when the scene belongs to the requested file, even if its latest build failed.
   */
  sceneForFile: boolean;
  selection: Selection | null;
  /**
   * The sweep the scene at `bundleRevision` was drawn with, preview or exact: its timeline is
   * that sweep's, even while another open builds. Absent: the scene's timeline is the file's.
   */
  shownSweep?: SweepDto | null;
  /**
   * The scene shows the file's own values, asked and drawn: checks and mass describe only such
   * a scene, so they wait (unavailable) while it previews others.
   */
  showsFile: boolean;
  slice: SlicePlane | null;
  sourceFingerprint: string | null;
  studies: StudyDto[];
  subsystems: SubsystemDto[];
  /**
   * A param swept as the timeline (`POST /params/sweep`): `t` and `timeSpan` are the sweep's.
   */
  sweep?: SweepDto | null;
  t: number;
  target: string | null;
  /**
   * @minItems 2
   * @maxItems 2
   */
  timeSpan: [number, number];
  view: ViewPreset | null;
}
export interface BoundsDto {
  /**
   * @minItems 3
   * @maxItems 3
   */
  hi: [number, number, number];
  /**
   * @minItems 3
   * @maxItems 3
   */
  lo: [number, number, number];
}
export interface BuildProgressDto {
  done: number;
  elapsedMs: number;
  phase: string;
  total: number;
}
/**
 * Where the camera is, in the model's coordinates and units.
 */
export interface CameraPose {
  /**
   * @minItems 3
   * @maxItems 3
   */
  eye: [number, number, number];
  /**
   * Vertical field of view in degrees (perspective only).
   */
  fov_deg: number | null;
  projection: "perspective" | "orthographic";
  /**
   * @minItems 3
   * @maxItems 3
   */
  target: [number, number, number];
  /**
   * @minItems 3
   * @maxItems 3
   */
  up: [number, number, number];
}
export interface CatalogEntryDto {
  name: string;
  path: string;
}
export interface CheckDto {
  detail: string;
  id?: string | null;
  name: string;
  part: string | null;
  status: CheckStatusDto;
  subsystem: string | null;
  /**
   * @minItems 2
   * @maxItems 2
   */
  witnessPair?: [string, string] | null;
  witnessT?: number | null;
}
export interface ChecksMetaDto {
  coverageLine?: string | null;
  hasCases?: boolean;
  notChecked: string[];
  notCheckedNote?: string | null;
  stopped: boolean;
  /**
   * @minItems 2
   * @maxItems 2
   */
  tSpan?: [number, number] | null;
  unfinishedRequirements?: number | null;
}
export interface DeclaredRequirementDto {
  claim: string;
  name: string;
  own: boolean;
  source?: string | null;
}
/**
 * A value given a param that a load refused, and why.
 */
export interface DroppedParamDto {
  name: string;
  reason: string;
}
/**
 * The mass of the parts in focus (the whole model unless a subsystem is),
 * each integrated by `ink mass` from its density. A total is given only
 * when every part has one: a sum of some would read as the whole's.
 */
export interface MassSummary {
  /**
   * The centre of mass of the parts in focus, mm, where the total is known
   * (for a moving model, at the current paused time).
   *
   * @minItems 3
   * @maxItems 3
   */
  center_of_mass_mm: [number, number, number] | null;
  /**
   * Parts in focus, and of them those with a mass.
   */
  parts: number;
  /**
   * `weighing` (under way), `moving` (paused during playback), `done`, or `failed` (the notes say why).
   */
  status: string;
  /**
   * Grams: every part's, where each has one; else null.
   */
  total_g: number | null;
  /**
   * Grams: the weighed parts' alone, where some are not.
   */
  weighed_g?: number | null;
  weighed_parts: number;
}
/**
 * Lightweight overlay metadata carried over SSE / state JSON without bulky grids.
 */
export interface OverlaySummary {
  id: string;
  polylineCount: number;
  scalar?: ScalarSummary | null;
  title: string;
  vectorCount: number;
  visible: boolean;
  witnesses?: WitnessOverlay[];
}
export interface ScalarSummary {
  center?: number | null;
  colormap: Colormap;
  max: number;
  min: number;
  opacity: number;
  units: string;
}
/**
 * Primitive 3: exact verification / simulation witness highlight + camera focus.
 */
export interface WitnessOverlay {
  camera_focus?: FocusTarget | null;
  detail: string;
  geometry: WitnessGeometry;
  id: string;
  label: string;
  /**
   * Involved part prefixes; when non-empty, surface tinting stays scoped to these parts.
   */
  parts?: string[];
  radius_mm: number;
  /**
   * Witness severity — encoded by both color and ring dash pattern for colorblind clarity.
   */
  severity: "error" | "warning" | "info";
}
/**
 * Camera focus target for flying cleanly to a witness or check region.
 */
export interface FocusTarget {
  /**
   * @minItems 3
   * @maxItems 3
   */
  direction?: [number, number, number] | null;
  radius_mm: number;
  /**
   * @minItems 3
   * @maxItems 3
   */
  target_mm: [number, number, number];
}
export interface PartDto {
  catalogName: string | null;
  /**
   * @minItems 3
   * @maxItems 3
   */
  color: [number, number, number];
  densityKgM3: number | null;
  frames: string[];
  group: string;
  /**
   * Why it is only a guess at where a wire would lie: what the wire was refused for.
   */
  guess?: string | null;
  /**
   * @minItems 3
   * @maxItems 3
   */
  hi: [number, number, number];
  id: string;
  /**
   * @minItems 3
   * @maxItems 3
   */
  lo: [number, number, number];
  manufacturer: string | null;
  massG: number | null;
  material: string | null;
  mpn: string | null;
  name: string;
  path: string;
  placedOn: string[];
  /**
   * @minItems 3
   * @maxItems 3
   */
  sizeMm: [number, number, number] | null;
  sku: string;
  subsystem: string;
  supplierPart: string | null;
}
/**
 * What the user picked in 3D: a part, and the point on it they clicked.
 */
export interface Selection {
  catalog_name?: string | null;
  /**
   * The selected body's static density in kg/m³, if constant and declared.
   */
  density_kg_m3?: number | null;
  /**
   * The selected body's declared frames (`mount`, `shaft`, `tap-0`): where
   * other parts are placed on it (`frame-of PART NAME`).
   */
  frames?: string[];
  manufacturer?: string | null;
  /**
   * The selected body's mass in grams, integrated by `ink mass`, once weighed.
   */
  mass_g?: number | null;
  /**
   * The selected body's declared material name (e.g. `"aluminum-6061"`), if any.
   */
  material?: string | null;
  /**
   * The catalog part the selected body is, from the record its definition
   * reads: the manufacturer's part number (`mpn`), its manufacturer, what
   * the catalog calls it, and where it has no mpn its supplier's number
   * (`McMaster-Carr 2415T21`). Absent for a body of the design's own.
   */
  mpn?: string | null;
  /**
   * @minItems 3
   * @maxItems 3
   */
  normal: [number, number, number] | null;
  part: string;
  /**
   * The instance paths the selected part is placed on (its placement
   * reads their frames): what it is mounted on.
   */
  placed_on?: string[];
  /**
   * @minItems 3
   * @maxItems 3
   */
  point: [number, number, number] | null;
  /**
   * The catalog product the selected body is one body of (a stepper's
   * housing, of the motor placed with its rotor), where it is one.
   */
  product?: Product | null;
  subsystem: string | null;
  supplier_part?: string | null;
}
/**
 * A catalog product placed: one bought part, whatever number of bodies
 * it is drawn as (a stepper: a housing and a rotor), counted once.
 */
export interface Product {
  catalog_name?: string | null;
  /**
   * Which placement: the instance path of the catalog assembly that
   * places it (`root/xy/motorA`), or, for bodies of one catalog file
   * placed one by one, `product:`, their parent's path and names in
   * parentheses (`product:root/front-wheel/(hex pin)`). Never a part's
   * id nor any body's path (a `#2` after it where it would be).
   * `viewer_inspect`'s `part_colors` takes it.
   */
  id: string;
  manufacturer?: string | null;
  /**
   * Grams: its bodies' together, where every one is weighed; else
   * absent (never the sum of some).
   */
  mass_g?: number | null;
  /**
   * What its catalog record says it is (as `Selection`'s).
   */
  mpn?: string | null;
  /**
   * Its bodies: their part ids (instance paths).
   */
  parts: string[];
  supplier_part?: string | null;
  /**
   * Its bodies the view could not draw (nothing of them in the kernel's
   * window), by instance path: no part is one, and its mass is unknown.
   */
  undrawn?: string[];
}
/**
 * A param swept as the timeline: at playhead `u` of `[0, 1]` it is `lo * (1 - u) + hi * u`, every
 * other param as `params` gives it, and the file's own time held at `t`.
 */
export interface SweepDto {
  hi: number;
  lo: number;
  name: string;
  /**
   * The viewer tab that armed it (`POST /params/sweep`'s `writer.tab`): only it may disarm it.
   */
  owner?: string | null;
  t: number;
}
/**
 * A cut through the model: everything on the `normal` side of the plane
 * through `origin` (`dot(p - origin, normal) >= 0`) is kept, and the other
 * half is cut away showing solid cross-section caps.
 */
export interface SlicePlane {
  /**
   * @minItems 3
   * @maxItems 3
   */
  normal: [number, number, number];
  /**
   * @minItems 3
   * @maxItems 3
   */
  origin: [number, number, number];
}
export interface StudyDto {
  kind: string;
  name: string;
}
export interface SubsystemDto {
  id: string;
  name: string;
}
