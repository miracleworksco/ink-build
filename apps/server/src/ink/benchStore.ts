// oxlint-disable effecttsgo/node-builtin-import -- Reads and atomically writes ~/.ink Shop Profile Markdown files.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import {
  DEFAULT_SHOP_PROFILE_ID,
  PROJECT_SHOP_PROFILE_ID,
  SHOP_CAPABILITIES,
  emptyShopProfile,
  isShopAltitude,
  isShopProfileId,
  listShopProfileIds,
  normalizeShopCapabilities,
  projectShopProfilePath,
  readActiveShopProfileId,
  readShopProfileAtPath,
  renderShopMarkdown,
  resolveGlobalShopProfileId,
  resolveShopProfileSource,
  shopInkDir,
  shopProfilePath,
  type ShopAltitude,
  type ShopProfile,
  type ShopProfileLocation,
  type ShopProfileSourceKind,
} from "@t3tools/provider-core/server/inkShopProfile";

import { formatInkError, isRecord, writeFileAtomic } from "./inkUtil.ts";

export type BuilderAltitude = ShopAltitude;
export const DEFAULT_BUILDER_ALTITUDE: BuilderAltitude = "adaptive";
export const isBuilderAltitude = isShopAltitude;

export class BenchValidationError extends Schema.TaggedError<
  BenchValidationError,
  { readonly brand: unique symbol }
>()("BenchValidationError", {
  message: Schema.String,
}) {}

function fail(message: string): never {
  throw new BenchValidationError({ message });
}

/** Updates `INK_BUILDER_ALTITUDE` in place so new agent sessions follow the active profile. */
export function syncInkBuilderAltitudeEnv(
  altitude: BuilderAltitude,
  target: NodeJS.ProcessEnv = process.env,
): void {
  target.INK_BUILDER_ALTITUDE = altitude;
}

// ── Starter presets (ids shared with the Rust `ink shop` CLI) ──────────

export interface ShopProfilePreset {
  readonly id: string;
  readonly name: string;
  readonly tagline: string;
  readonly altitude: ShopAltitude;
  readonly capabilities: readonly string[];
  readonly body: string;
}

const SHOP_PROFILE_PRESETS: readonly ShopProfilePreset[] = [
  {
    id: "home-maker",
    name: "Home Maker",
    tagline: "Desktop 3D printer, hand tools, and common M3 hardware",
    altitude: "adaptive",
    capabilities: ["3d-printer", "hand-tools"],
    body: `## Machines & Capabilities
- Desktop FDM printer, 256 mm cube build volume, 0.4 mm nozzle (PLA, PETG, TPU)
- Soldering iron, multimeter, and a basic hand tool kit (drivers, hex keys, flush cutters)

## On-Hand Stock & Hardware
- M3 socket-head screws 6-20 mm, hex nuts, and brass heat-set inserts
- PLA and PETG filament, 22 AWG hookup wire, half-size breadboards

## Preferred Vendors & Shipping
- Amazon or Adafruit for small electronics; McMaster-Carr when a part must be exact

## Make / Buy Notes
- Print brackets, enclosures, and spacers in-house; buy fasteners, bearings, and electronics.`,
  },
  {
    id: "makerspace",
    name: "Makerspace",
    tagline: "Shared printers, CO2 laser, CNC router, and electronics bench",
    altitude: "adaptive",
    capabilities: ["3d-printer", "laser", "cnc-router", "hand-tools"],
    body: `## Machines & Capabilities
- Several shared FDM printers (PLA, PETG, ASA); book time for prints over 4 hours
- 60 W CO2 laser, 600 x 400 mm bed: plywood and acrylic up to 6 mm, no metal
- CNC router, 1200 x 600 mm: plywood, MDF, HDPE, and soft aluminum with care
- Electronics bench with soldering stations, bench supply, and oscilloscope

## On-Hand Stock & Hardware
- 3 mm and 6 mm birch plywood, 3 mm cast acrylic offcuts
- Shared M3/M4 fastener drawers, heat-set inserts, and zip ties

## Preferred Vendors & Shipping
- McMaster-Carr for hardware, DigiKey for electronics, SendCutSend for metal parts

## Make / Buy Notes
- Laser or route flat wood and plastic parts in-house; send metal sheet parts out for quotes.`,
  },
  {
    id: "frc-team",
    name: "FRC Robotics Team",
    tagline: "CNC plate router, 2x1 box tube stock, #10-32 & WCP/AndyMark",
    altitude: "direct",
    capabilities: ["3d-printer", "cnc-router", "hand-tools"],
    body: `## Machines & Capabilities
- CNC router for 1/8" and 1/4" 6061 aluminum plate and polycarbonate
- Two enclosed FDM printers for PETG/ASA brackets, spacers, and sensor mounts
- Chop saw, drill press, band saw, and a rivet and tap kit

## On-Hand Stock & Hardware
- 2x1 and 1x1 x 0.0625" wall 6061 box tube, 1/2" hex shaft
- #10-32 button-head screws and nylock nuts, 3/16" POP rivets
- Kraken X60 / NEO motors, MAXSwerve modules, and spare bearings

## Preferred Vendors & Shipping
- WestCoast Products and AndyMark first; REV and McMaster-Carr for the rest
- Two-day shipping during build season; check stock before committing to a design

## Make / Buy Notes
- Route plates and gussets in-house; buy gearboxes, wheels, and electronics.`,
  },
  {
    id: "machine-shop",
    name: "Machine Shop / Pro",
    tagline: "VMC, lathe, laser/brake, welding, and full metal/fastener stock",
    altitude: "direct",
    capabilities: [
      "cnc-mill",
      "lathe",
      "sheet-metal",
      "laser",
      "3d-printer",
      "welder",
      "hand-tools",
    ],
    body: `## Machines & Capabilities
- 3-axis VMC, 30 x 16 x 20" travel, 4th-axis available
- CNC lathe, 8" chuck, live tooling
- Fiber laser up to 1/4" steel, 4 ft press brake, shear and rolls
- MIG and TIG welding for steel and aluminum
- Industrial FDM printer for fixtures and soft jaws

## On-Hand Stock & Hardware
- 6061 and 7075 bar and plate, 1018 and 4140 steel rounds, 304 stainless sheet
- Full metric and imperial fastener cabinet, dowel pins, helicoils

## Preferred Vendors & Shipping
- McMaster-Carr next-day for hardware; Online Metals or local supply for stock

## Make / Buy Notes
- Machine, cut, form, and weld in-house; buy bearings, motors, and electronics.`,
  },
];

// ── Sourcing region ───────────────────────────────────────────────────

/**
 * Where the shop prefers to buy from. It lives in the profile body as one Markdown bullet,
 * `- Sourcing region: Europe`, so `ink shop` rewrites keep it and agents read it with the rest of
 * the profile. No bullet means any region. Settings edits it apart from the shop memory text.
 */
const SOURCING_REGIONS = ["us", "eu", "asia", "any"] as const;
export type SourcingRegion = (typeof SOURCING_REGIONS)[number];

const SOURCING_REGION_LABELS: Record<Exclude<SourcingRegion, "any">, string> = {
  us: "United States",
  eu: "Europe",
  asia: "Asia / China",
};

const SOURCING_REGION_ALIASES: Record<string, SourcingRegion> = {
  unitedstates: "us",
  us: "us",
  usa: "us",
  europe: "eu",
  eu: "eu",
  asiachina: "asia",
  asia: "asia",
  china: "asia",
  any: "any",
};

function isSourcingRegion(value: unknown): value is SourcingRegion {
  return SOURCING_REGIONS.includes(value as SourcingRegion);
}

/** The region a `- Sourcing region: …` bullet names, or null for any other line. */
function regionOfLine(line: string): SourcingRegion | null {
  const match = /^\s*[-*]\s+sourcing region\s*:\s*(.+)$/i.exec(line);
  if (!match) return null;
  return SOURCING_REGION_ALIASES[match[1]!.toLowerCase().replace(/[^a-z]/g, "")] ?? null;
}

/** The last region bullet wins, so a note appended by `remember` updates the region. */
export function readSourcingRegion(body: string): SourcingRegion {
  let found: SourcingRegion = "any";
  for (const line of body.split("\n")) found = regionOfLine(line) ?? found;
  return found;
}

/** `body` with its region bullet set to `region` (kept where it was) or removed for `any`. */
export function withSourcingRegion(body: string, region: SourcingRegion): string {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const at = lines.findIndex((line) => regionOfLine(line) !== null);
  if (region !== "any") {
    const bullet = `- Sourcing region: ${SOURCING_REGION_LABELS[region]}`;
    if (at < 0) {
      const text = body.trim();
      return text ? `${bullet}\n\n${text}` : bullet;
    }
    return lines
      .flatMap((line, index) =>
        index === at ? [bullet] : regionOfLine(line) === null ? [line] : [],
      )
      .join("\n")
      .trim();
  }
  const rest: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (regionOfLine(lines[index]!) === null) {
      rest.push(lines[index]!);
      continue;
    }
    // A bullet between blank lines, or above one at the top, leaves no double gap behind.
    if ((rest.at(-1) ?? "").trim() === "" && lines[index + 1]?.trim() === "") index += 1;
  }
  return rest.join("\n").trim();
}

// ── Store ─────────────────────────────────────────────────────────────

const MAX_NAME_LEN = 120;
const MAX_BODY_BYTES = 64 * 1024;

function writeActivePointer(id: string, location: ShopProfileLocation): void {
  writeFileAtomic(NodePath.join(shopInkDir(location), "active-profile"), `${id}\n`);
}

/** Copies a legacy `~/.ink/bench.json` into `profiles/default.md` once; the JSON stays as a backup. */
function migrateLegacyBenchJsonIfNeeded(location: ShopProfileLocation = {}): boolean {
  if (listShopProfileIds(location).length > 0) return false;
  const benchJson = NodePath.join(shopInkDir(location), "bench.json");
  let profile: ShopProfile | null;
  try {
    profile = readShopProfileAtPath(benchJson, DEFAULT_SHOP_PROFILE_ID);
  } catch {
    return false;
  }
  if (!profile) return false;
  writeFileAtomic(shopProfilePath(DEFAULT_SHOP_PROFILE_ID, location), renderShopMarkdown(profile));
  writeActivePointer(DEFAULT_SHOP_PROFILE_ID, location);
  return true;
}

export interface ActiveShopProfile {
  readonly profile: ShopProfile;
  readonly path: string;
  readonly source: ShopProfileSourceKind;
}

export function readActiveShopProfile(location: ShopProfileLocation = {}): ActiveShopProfile {
  let source = resolveShopProfileSource(location);
  if (source.kind === "legacy-bench" && migrateLegacyBenchJsonIfNeeded(location)) {
    source = resolveShopProfileSource(location);
  }
  const profile = source.kind === "none" ? null : readShopProfileAtPath(source.path, source.id);
  return {
    profile: profile ?? emptyShopProfile(source.id),
    path: source.path,
    source: source.kind,
  };
}

function listShopProfiles(location: ShopProfileLocation = {}) {
  return listShopProfileIds(location).map((id) => {
    const path = shopProfilePath(id, location);
    const { name, altitude, capabilities } =
      readShopProfileAtPath(path, id) ?? emptyShopProfile(id);
    return { id, name, altitude, capabilities, path };
  });
}

/** Where a write lands: a named profile, the project override, or whatever is effective now. */
function writeTarget(id: string | undefined, location: ShopProfileLocation) {
  if (id === PROJECT_SHOP_PROFILE_ID) {
    if (!location.projectRoot) fail("No project is open for a project Shop Profile.");
    return { id, path: projectShopProfilePath(location.projectRoot) };
  }
  if (id !== undefined) {
    if (!isShopProfileId(id)) fail(`Invalid profile id: ${id}`);
    return { id, path: shopProfilePath(id, location) };
  }
  const active = readActiveShopProfile(location);
  if (active.path.toLowerCase().endsWith(".md"))
    return { id: active.profile.id, path: active.path };
  const fallback = resolveGlobalShopProfileId(location) ?? DEFAULT_SHOP_PROFILE_ID;
  return { id: fallback, path: shopProfilePath(fallback, location) };
}

// Include the destination so switching profiles invalidates an outstanding edit even
// when two profiles have identical contents. A content token survives server restarts.
function profileVersion(path: string, profile: ShopProfile): string {
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify([path, profile]))
    .digest("hex");
}

class ShopProfileConflict extends Schema.TaggedError<ShopProfileConflict>()("ShopProfileConflict", {
  message: Schema.String,
}) {}

export interface ShopProfileEdit {
  readonly expectedVersion?: unknown;
  readonly id?: string | undefined;
  readonly name?: unknown;
  readonly altitude?: unknown;
  readonly capabilities?: unknown;
  readonly body?: unknown;
  readonly sourcingRegion?: unknown;
}

function applyEdit(current: ShopProfile, edit: ShopProfileEdit): ShopProfile {
  const name = edit.name === undefined ? current.name : String(edit.name).trim();
  if (!name) fail("Profile name is required");
  if (name.length > MAX_NAME_LEN) fail(`Profile name must be at most ${MAX_NAME_LEN} characters`);
  if (edit.altitude !== undefined && !isShopAltitude(edit.altitude)) {
    fail("Invalid altitude: expected one of adaptive, guided, direct");
  }
  if (edit.capabilities !== undefined && !Array.isArray(edit.capabilities)) {
    fail("capabilities must be a list of tags");
  }
  if (edit.body !== undefined && typeof edit.body !== "string") fail("body must be text");
  if (edit.sourcingRegion !== undefined && !isSourcingRegion(edit.sourcingRegion)) {
    fail("Invalid sourcing region: expected one of us, eu, asia, any");
  }
  const typed = edit.body === undefined ? current.body : String(edit.body);
  // Settings sends memory text without the bullet; keep the saved region unless one is named.
  const region = isSourcingRegion(edit.sourcingRegion)
    ? edit.sourcingRegion
    : typed.split("\n").some((line) => regionOfLine(line) !== null)
      ? readSourcingRegion(typed)
      : readSourcingRegion(current.body);
  const body = withSourcingRegion(typed, region);
  if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) fail("Shop memory is too long (64 KB max)");
  return {
    id: current.id,
    name,
    altitude: isShopAltitude(edit.altitude) ? edit.altitude : current.altitude,
    capabilities: Array.isArray(edit.capabilities)
      ? normalizeShopCapabilities(edit.capabilities)
      : current.capabilities,
    body: body.replace(/\r\n?/g, "\n").trim(),
  };
}

function saveShopProfile(edit: ShopProfileEdit, location: ShopProfileLocation = {}): ShopProfile {
  migrateLegacyBenchJsonIfNeeded(location);
  const target = writeTarget(edit.id, location);
  const current = readShopProfileAtPath(target.path, target.id) ?? emptyShopProfile(target.id);
  // Keep the read, comparison and atomic replacement synchronous. No other request
  // on this server can enter between the version check and the rename.
  if (edit.expectedVersion !== undefined) {
    if (typeof edit.expectedVersion !== "string") fail("expectedVersion must be a string");
    if (edit.expectedVersion !== profileVersion(target.path, current)) {
      throw new ShopProfileConflict({ message: "Shop Profile changed since it was loaded." });
    }
  }
  const next = applyEdit(current, edit);
  writeFileAtomic(target.path, renderShopMarkdown(next));
  if (target.id !== PROJECT_SHOP_PROFILE_ID && readActiveShopProfileId(location) === null) {
    writeActivePointer(target.id, location);
  }
  return next;
}

function slugify(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "shop"
  );
}

function createShopProfileFromPreset(
  input: { readonly presetId?: string; readonly name?: string; readonly id?: string },
  location: ShopProfileLocation = {},
): ShopProfile {
  migrateLegacyBenchJsonIfNeeded(location);
  const preset = input.presetId
    ? (SHOP_PROFILE_PRESETS.find((p) => p.id === input.presetId) ??
      fail(`Unknown preset: ${input.presetId}`))
    : null;
  const name = input.name?.trim() || preset?.name || "My Shop";
  const existing = new Set(listShopProfileIds(location));
  const base = slugify(input.name?.trim() || preset?.id || name);
  let id = input.id ?? base;
  if (!isShopProfileId(id)) fail(`Invalid profile id: ${id}`);
  if (input.id !== undefined && existing.has(id)) fail(`A profile named ${id} already exists`);
  for (let n = 2; existing.has(id); n += 1) id = `${base}-${n}`;
  // A preset sets the tone only for a first profile; after that, the user's chosen tone carries over.
  const altitude =
    existing.size > 0
      ? readActiveShopProfile({ ...location, projectRoot: null }).profile.altitude
      : (preset?.altitude ?? "adaptive");
  const profile = applyEdit(emptyShopProfile(id), {
    name,
    altitude,
    capabilities: preset?.capabilities ?? [],
    body: preset?.body ?? "",
  });
  writeFileAtomic(shopProfilePath(id, location), renderShopMarkdown(profile));
  writeActivePointer(id, location);
  return profile;
}

function setActiveShopProfile(id: string, location: ShopProfileLocation = {}): void {
  if (!listShopProfileIds(location).includes(id)) fail(`No Shop Profile named ${id}`);
  writeActivePointer(id, location);
}

function deleteShopProfile(id: string, location: ShopProfileLocation = {}): void {
  const ids = listShopProfileIds(location);
  if (!ids.includes(id)) fail(`No Shop Profile named ${id}`);
  if (ids.length <= 1) fail("Keep at least one Shop Profile");
  const wasActive = resolveGlobalShopProfileId(location) === id;
  NodeFS.rmSync(shopProfilePath(id, location), { force: true });
  if (wasActive) writeActivePointer(resolveGlobalShopProfileId(location)!, location);
}

/** Inserts `- bullet` at the end of `## section`, creating the section when missing. */
function appendBullet(body: string, section: string, bullet: string): string {
  const lines = body ? body.split("\n") : [];
  const wanted = section.toLowerCase();
  const heading = lines.findIndex(
    (line) => line.startsWith("## ") && line.slice(3).trim().toLowerCase() === wanted,
  );
  if (heading < 0) {
    const before = body.trimEnd();
    return `${before ? `${before}\n\n` : ""}## ${section}\n- ${bullet}`;
  }
  let end = lines.findIndex((line, index) => index > heading && line.startsWith("## "));
  if (end < 0) end = lines.length;
  while (end > heading + 1 && lines[end - 1]!.trim() === "") end -= 1;
  return [...lines.slice(0, end), `- ${bullet}`, ...lines.slice(end)].join("\n");
}

export interface ShopProfileMemory {
  readonly note?: unknown;
  readonly section?: unknown;
  readonly addCapabilities?: unknown;
  readonly removeCapabilities?: unknown;
  readonly altitude?: unknown;
  readonly name?: unknown;
}

/** What `ink shop remember` / `shop_profile_remember` do: small additive edits to the active profile. */
function rememberInShopProfile(
  memory: ShopProfileMemory,
  location: ShopProfileLocation = {},
): ShopProfile {
  const note = typeof memory.note === "string" ? memory.note.replace(/\s+/g, " ").trim() : "";
  const add = Array.isArray(memory.addCapabilities) ? memory.addCapabilities : [];
  const remove = new Set(
    normalizeShopCapabilities(
      Array.isArray(memory.removeCapabilities) ? memory.removeCapabilities : [],
    ),
  );
  if (
    !note &&
    add.length === 0 &&
    remove.size === 0 &&
    memory.altitude === undefined &&
    memory.name === undefined
  ) {
    fail("Nothing to remember");
  }
  const current = readActiveShopProfile(location).profile;
  const section =
    typeof memory.section === "string" && memory.section.trim() ? memory.section.trim() : "Notes";
  return saveShopProfile(
    {
      ...(memory.name !== undefined ? { name: memory.name } : {}),
      ...(memory.altitude !== undefined ? { altitude: memory.altitude } : {}),
      capabilities: [...current.capabilities, ...add].filter(
        (tag) => typeof tag !== "string" || !remove.has(tag.trim().toLowerCase()),
      ),
      body: note ? appendBullet(current.body, section, note) : current.body,
    },
    location,
  );
}

export function buildShopProfileResponsePayload(location: ShopProfileLocation = {}) {
  const active = readActiveShopProfile(location);
  const projectPath = location.projectRoot ? projectShopProfilePath(location.projectRoot) : null;
  return {
    version: profileVersion(active.path, active.profile),
    activeId: resolveGlobalShopProfileId(location) ?? DEFAULT_SHOP_PROFILE_ID,
    activePath: active.path,
    source: active.source,
    projectOverridePath: active.source === "project" ? projectPath : null,
    // The region is its own control in Settings, so the memory text leaves its bullet out.
    profile: {
      ...active.profile,
      body: withSourcingRegion(active.profile.body, "any"),
      sourcingRegion: readSourcingRegion(active.profile.body),
    },
    sourcingRegions: SOURCING_REGIONS,
    profiles: listShopProfiles(location),
    presets: SHOP_PROFILE_PRESETS.map(({ body: _body, ...preset }) => preset),
    capabilitiesCatalog: SHOP_CAPABILITIES,
  };
}

const readId = (record: Record<string, unknown>): string | undefined =>
  typeof record.id === "string" && record.id.trim() ? record.id.trim() : undefined;

/** Applies one `POST /api/ink/shop-profile` action. */
export function applyShopProfileAction(body: unknown, location: ShopProfileLocation = {}): void {
  if (!isRecord(body)) fail("Invalid JSON body");
  const id = readId(body);
  switch (body.action) {
    case "save":
      saveShopProfile({ ...body, id }, location);
      return;
    case "switch":
      setActiveShopProfile(id ?? fail("Profile id is required"), location);
      return;
    case "create":
      createShopProfileFromPreset(
        {
          ...(typeof body.presetId === "string" ? { presetId: body.presetId } : {}),
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          ...(id ? { id } : {}),
        },
        location,
      );
      return;
    case "delete":
      deleteShopProfile(id ?? fail("Profile id is required"), location);
      return;
    case "remember":
      rememberInShopProfile(body, location);
      return;
    default:
      fail("Unknown action: expected save, switch, create, delete, or remember");
  }
}

const isBenchValidationError = Schema.is(BenchValidationError);
const isShopProfileConflict = Schema.is(ShopProfileConflict);

/** `GET`/`POST /api/ink/shop-profile`; `?projectId=` adds that project's `.ink/shop.md` override. */
export const makeShopProfileHttpHandler = Effect.fn("ink.shopProfile.http")(function* (options: {
  /** Null when the session may make this request; otherwise the 401/403 to send instead. */
  readonly authorize: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse | null>;
  readonly resolveProjectRoot: (projectId: string) => Effect.Effect<string | null>;
  readonly location?: ShopProfileLocation;
}) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const denied = yield* options.authorize(request);
  if (denied) return denied;
  if (request.method !== "GET" && request.method !== "POST") {
    return HttpServerResponse.empty({ status: 405 });
  }
  const projectId = new URLSearchParams(request.url.split("?", 2)[1] ?? "").get("projectId");
  const projectRoot = projectId?.trim()
    ? yield* options.resolveProjectRoot(projectId.trim())
    : null;
  const location = { ...options.location, projectRoot };
  const body =
    request.method === "POST" ? yield* request.json.pipe(Effect.orElseSucceed(() => null)) : null;
  return yield* Effect.try({
    try: () => {
      if (request.method === "POST") {
        try {
          applyShopProfileAction(body, location);
        } catch (error) {
          if (!isShopProfileConflict(error)) throw error;
          return HttpServerResponse.jsonUnsafe(
            { error: error.message, current: buildShopProfileResponsePayload(location) },
            { status: 409, headers: { "cache-control": "no-store" } },
          );
        }
        syncInkBuilderAltitudeEnv(
          readActiveShopProfile({ ...options.location, projectRoot: null }).profile.altitude,
        );
      }
      return HttpServerResponse.jsonUnsafe(buildShopProfileResponsePayload(location), {
        headers: { "cache-control": "no-store" },
      });
    },
    catch: (error) => ({
      status: isBenchValidationError(error) ? 400 : 500,
      message: formatInkError(error),
    }),
  }).pipe(
    Effect.match({
      onFailure: ({ status, message }) =>
        HttpServerResponse.jsonUnsafe(
          { error: message },
          { status, headers: { "cache-control": "no-store" } },
        ),
      onSuccess: (response) => response,
    }),
  );
});

/**
 * The effective profile's path (migrating `bench.json` first); what `ink bom --bench` reads. Pass
 * the open project so its `.ink/shop.md` override wins, as it does everywhere else in Build.
 */
export function resolveBenchPath(location: ShopProfileLocation = {}): string {
  return readActiveShopProfile(location).path;
}
