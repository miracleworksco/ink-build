/**
 * Wire types for `/api/ink/export/*` (field for field with `apps/server/src/ink/export.ts`) and the
 * pure decisions the Export popover makes from them. Decode at the boundary rather than trusting
 * the shapes blindly.
 */

import { isRecord } from "./inkUtil";

export type InkExportKind = "step" | "drawing" | "gcode-3mf" | "3mf" | "stl";
export type InkProjectArtifactKind = "wiring-sheet" | "assembly-manual" | "drawing";

export interface InkDrawingChoice {
  readonly projection: "first" | "third";
  readonly format: "pdf" | "png";
}

export interface InkExportPrinter {
  readonly id: string;
  readonly name: string;
  readonly machine: string;
  readonly model: string | null;
  readonly summary: string | null;
}

export interface InkExportOption {
  readonly id: InkExportKind;
  readonly label: string;
  readonly format: string;
  readonly drawingDpi?: number;
  readonly detail: string;
  readonly available: boolean;
  readonly recommended: boolean;
  readonly printerName: string | null;
  readonly unavailableHint: string | null;
}

export interface InkProjectArtifact {
  readonly id: string;
  readonly kind: InkProjectArtifactKind;
  readonly label: string;
  readonly filename: string;
  readonly url: string;
}

export interface InkExportOptions {
  readonly modelName: string | null;
  readonly hasModel: boolean;
  readonly printer: InkExportPrinter | null;
  readonly options: readonly InkExportOption[];
  readonly artifacts: readonly InkProjectArtifact[];
}

export interface InkExportedFile {
  readonly name: string;
  readonly relativePath: string;
  readonly absPath: string;
  readonly sizeBytes: number;
  readonly contentType: string;
  readonly downloadUrl: string;
  readonly openInline: boolean;
}

interface DrawingBend {
  readonly start_mm: readonly [number, number];
  readonly end_mm: readonly [number, number];
  readonly angle_deg: number;
  readonly inside_radius_mm: number;
}

export interface InkExportResult {
  readonly kind: InkExportKind;
  readonly relativeDir: string;
  readonly dir: string;
  readonly summary: string;
  readonly files: readonly InkExportedFile[];
  readonly primaryDownloadUrl: string | null;
  readonly warnings: readonly string[];
  readonly missingParts: readonly string[];
  /** Parts the mesh was too coarse for: thin material left out, or a thin gap closed. */
  readonly coarseParts: readonly string[];
  /** What the mesher said about its resolution, for whoever wants it. */
  readonly meshNotes: readonly string[];
  readonly drawing?: {
    readonly sheet: string | null;
    readonly projection?: InkDrawingChoice["projection"];
    readonly scale: string | null;
    readonly callouts: readonly string[];
    readonly uncalledHoles: readonly string[];
    readonly bends: readonly DrawingBend[];
  };
}

const EXPORT_KINDS = new Set<string>(["step", "drawing", "gcode-3mf", "3mf", "stl"]);
const ARTIFACT_KINDS = new Set<string>(["wiring-sheet", "assembly-manual", "drawing"]);

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Only same-origin API paths become links: the server hands out `/api/ink/export/…` URLs. */
function sameOriginPath(value: unknown): string | null {
  const url = text(value);
  return url && /^\/(?!\/)/.test(url) ? url : null;
}

function decodePrinter(raw: unknown): InkExportPrinter | null {
  const r = isRecord(raw) ? raw : null;
  const id = text(r?.id);
  const name = text(r?.name);
  if (!r || !id || !name) return null;
  return {
    id,
    name,
    machine: text(r.machine) ?? "generic",
    model: text(r.model),
    summary: text(r.summary),
  };
}

function decodeOption(raw: unknown): InkExportOption | null {
  const r = isRecord(raw) ? raw : null;
  const id = text(r?.id);
  const label = text(r?.label);
  if (!r || !id || !EXPORT_KINDS.has(id) || !label) return null;
  return {
    id: id as InkExportKind,
    label,
    format: text(r.format) ?? "",
    ...(id === "drawing" && typeof r.drawingDpi === "number" ? { drawingDpi: r.drawingDpi } : {}),
    detail: text(r.detail) ?? "",
    available: r.available === true,
    recommended: r.recommended === true,
    printerName: text(r.printerName),
    unavailableHint: text(r.unavailableHint),
  };
}

function decodeArtifact(raw: unknown): InkProjectArtifact | null {
  const r = isRecord(raw) ? raw : null;
  const id = text(r?.id);
  const kind = text(r?.kind);
  const url = sameOriginPath(r?.url);
  if (!r || !id || !kind || !ARTIFACT_KINDS.has(kind) || !url) return null;
  return {
    id,
    kind: kind as InkProjectArtifactKind,
    label: text(r.label) ?? "",
    filename: text(r.filename) ?? "",
    url,
  };
}

function list<T>(raw: unknown, decode: (item: unknown) => T | null): T[] {
  return Array.isArray(raw) ? raw.flatMap((item) => decode(item) ?? []) : [];
}

export function decodeExportOptions(raw: unknown): InkExportOptions | null {
  const r = isRecord(raw) ? raw : null;
  if (!r || !Array.isArray(r.options)) return null;
  return {
    modelName: text(r.modelName),
    hasModel: r.hasModel === true,
    printer: decodePrinter(r.printer),
    options: list(r.options, decodeOption),
    artifacts: list(r.artifacts, decodeArtifact),
  };
}

function decodeFile(raw: unknown): InkExportedFile | null {
  const r = isRecord(raw) ? raw : null;
  const name = text(r?.name);
  const downloadUrl = sameOriginPath(r?.downloadUrl);
  if (!r || !name || !downloadUrl) return null;
  return {
    name,
    relativePath: text(r.relativePath) ?? name,
    absPath: text(r.absPath) ?? "",
    sizeBytes: typeof r.sizeBytes === "number" ? r.sizeBytes : 0,
    contentType: text(r.contentType) ?? "application/octet-stream",
    downloadUrl,
    openInline: r.openInline === true,
  };
}

function uniqueMessages(raw: unknown): string[] {
  return [...new Set(list(raw, (value) => text(value)?.trim() || null))];
}

function isPoint(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
}

function isBend(value: unknown): value is DrawingBend {
  if (!isRecord(value)) return false;
  const { start_mm: start, end_mm: end, angle_deg: angle, inside_radius_mm: radius } = value;
  return (
    isPoint(start) &&
    isPoint(end) &&
    (start[0] !== end[0] || start[1] !== end[1]) &&
    Number.isFinite(angle) &&
    angle !== 0 &&
    typeof radius === "number" &&
    Number.isFinite(radius) &&
    radius >= 0
  );
}

export function decodeExportResult(
  raw: unknown,
  choice?: InkDrawingChoice,
): InkExportResult | null {
  const r = isRecord(raw) ? raw : null;
  const kind = text(r?.kind);
  if (!r || r.ok !== true || !kind || !EXPORT_KINDS.has(kind)) return null;
  const files = list(r.files, decodeFile);
  if (files.length === 0) return null;
  // Both downloads belong to one run. Copy path and the toast follow the chosen file too.
  const selected = choice && files.find((file) => file.name.endsWith(`.${choice.format}`));
  if (choice && (!selected || !isRecord(r.drawing) || r.drawing.projection !== choice.projection))
    return null;
  return {
    kind: kind as InkExportKind,
    relativeDir: text(r.relativeDir) ?? "exports",
    dir: text(r.dir) ?? "",
    summary: text(r.summary) ?? "",
    files,
    ...(kind === "drawing" && isRecord(r.drawing)
      ? {
          drawing: {
            sheet: text(r.drawing.sheet),
            ...(r.drawing.projection === "first" || r.drawing.projection === "third"
              ? { projection: r.drawing.projection }
              : {}),
            scale: text(r.drawing.scale),
            callouts: uniqueMessages(r.drawing.callouts),
            uncalledHoles: uniqueMessages(r.drawing.uncalledHoles),
            // A missing row would make the remaining folds look like the whole table.
            bends:
              Array.isArray(r.drawing.bends) && r.drawing.bends.every(isBend)
                ? r.drawing.bends
                : [],
          },
        }
      : {}),
    warnings: uniqueMessages(r.warnings),
    missingParts: uniqueMessages(r.missingParts),
    coarseParts: uniqueMessages(r.coarseParts),
    meshNotes: uniqueMessages(r.meshNotes),
    primaryDownloadUrl:
      selected?.downloadUrl ??
      sameOriginPath(r.primaryDownloadUrl) ??
      files[0]?.downloadUrl ??
      null,
  };
}

/** The bench printer's recommended format first, then the server's order: ready before blocked. */
export function orderExportOptions(options: readonly InkExportOption[]): InkExportOption[] {
  const rank = (option: InkExportOption) => (option.recommended ? 0 : option.available ? 1 : 2);
  return options
    .map((option, index) => ({ option, index }))
    .toSorted((a, b) => rank(a.option) - rank(b.option) || a.index - b.index)
    .map(({ option }) => option);
}

/** The file an export hands over: the primary download, saved by the browser under its name. */
export function primaryExportFile(result: InkExportResult): InkExportedFile | null {
  return (
    result.files.find((file) => file.downloadUrl === result.primaryDownloadUrl) ??
    result.files[0] ??
    null
  );
}

/** The path "Copy path" puts on the clipboard: the primary file, or the folder it was saved in. */
export function exportCopyPath(result: InkExportResult): string {
  return primaryExportFile(result)?.absPath || result.dir;
}
