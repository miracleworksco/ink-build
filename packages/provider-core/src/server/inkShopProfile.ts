// oxlint-disable effecttsgo/node-builtin-import -- Reads ~/.ink Shop Profile Markdown for session-start agent context.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

/**
 * Shop Profile: one plain Markdown file per profile with a 3-key frontmatter (`name`, `altitude`,
 * `capabilities`). The format and resolution order mirror the Rust `ink shop` CLI byte for byte.
 * This module only reads; the server's benchStore owns writes and legacy migration.
 */

const SHOP_ALTITUDES = ["adaptive", "guided", "direct"] as const;
export type ShopAltitude = (typeof SHOP_ALTITUDES)[number];

export const SHOP_CAPABILITIES = [
  "3d-printer",
  "laser",
  "cnc-router",
  "cnc-mill",
  "sheet-metal",
  "lathe",
  "welder",
  "pcb-assembly",
  "hand-tools",
] as const;
export type ShopCapability = (typeof SHOP_CAPABILITIES)[number];

export interface ShopProfile {
  readonly id: string;
  readonly name: string;
  readonly altitude: ShopAltitude;
  /** Canonical tags first-class; any lowercase kebab tag is tolerated and kept. */
  readonly capabilities: readonly string[];
  readonly body: string;
}

export const DEFAULT_SHOP_PROFILE_ID = "default";
const DEFAULT_SHOP_NAME = "My Shop";
export const PROJECT_SHOP_PROFILE_ID = "project";

export function isShopAltitude(value: unknown): value is ShopAltitude {
  return value === "adaptive" || value === "guided" || value === "direct";
}

export function emptyShopProfile(id = DEFAULT_SHOP_PROFILE_ID): ShopProfile {
  return { id, name: DEFAULT_SHOP_NAME, altitude: "adaptive", capabilities: [], body: "" };
}

const CAPABILITY_TAG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function normalizeShopCapabilities(values: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const tag = value.trim().toLowerCase();
    if (CAPABILITY_TAG.test(tag) && !out.includes(tag)) out.push(tag);
  }
  return out;
}

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "string") return parsed;
    } catch {
      // Fall through to a plain strip.
    }
    return value.slice(1, -1);
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'");
  }
  return value;
}

/** Drops a trailing ` # comment` unless the value is quoted. */
function stripComment(raw: string): string {
  const value = raw.trim();
  if (/^["']/.test(value)) return value;
  const hash = value.search(/\s#/);
  return (hash >= 0 ? value.slice(0, hash) : value).trim();
}

export function parseShopMarkdown(text: string, id: string = DEFAULT_SHOP_PROFILE_ID): ShopProfile {
  const source = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  let name = DEFAULT_SHOP_NAME;
  let altitude: ShopAltitude = "adaptive";
  let capabilities: string[] = [];
  let bodyStart = 0;

  if (lines[0]?.trim() === "---") {
    const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
    if (close > 0) {
      bodyStart = close + 1;
      let listKey: string | null = null;
      const listItems: string[] = [];
      for (const line of lines.slice(1, close)) {
        const item = /^\s*-\s+(.*)$/.exec(line);
        if (item && listKey === "capabilities") {
          listItems.push(unquote(stripComment(item[1] ?? "")));
          continue;
        }
        const pair = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
        if (!pair) continue;
        const key = pair[1]!.toLowerCase();
        const value = stripComment(pair[2] ?? "");
        listKey = null;
        if (key === "name") {
          const unquoted = unquote(value);
          if (unquoted.trim()) name = unquoted.trim();
        } else if (key === "altitude") {
          const lowered = unquote(value).toLowerCase();
          if (isShopAltitude(lowered)) altitude = lowered;
        } else if (key === "capabilities") {
          if (value.startsWith("[")) {
            const inner = value.replace(/^\[/, "").replace(/\]$/, "");
            capabilities = inner.split(",").map(unquote);
          } else if (value === "") {
            listKey = "capabilities";
          } else {
            capabilities = [unquote(value)];
          }
        }
      }
      if (listItems.length > 0) capabilities = listItems;
    }
  }

  const body = lines.slice(bodyStart).join("\n").replace(/^\n+/, "").trimEnd();
  return { id, name, altitude, capabilities: normalizeShopCapabilities(capabilities), body };
}

function yamlScalar(value: string): string {
  return /^[\w .,()&/+-]+$/.test(value) && value.trim() === value && !/^[-\s]/.test(value)
    ? value
    : JSON.stringify(value);
}

export function renderShopMarkdown(
  profile: Pick<ShopProfile, "name" | "altitude" | "capabilities" | "body">,
): string {
  const name = profile.name.trim() || DEFAULT_SHOP_NAME;
  const capabilities = normalizeShopCapabilities(profile.capabilities);
  const body = profile.body.replace(/\r\n?/g, "\n").trim();
  return [
    "---",
    `name: ${yamlScalar(name)}`,
    `altitude: ${isShopAltitude(profile.altitude) ? profile.altitude : "adaptive"}`,
    `capabilities: [${capabilities.join(", ")}]`,
    "---",
    "",
    ...(body ? [body, ""] : []),
  ].join("\n");
}

// ── Legacy ~/.ink/bench.json ──────────────────────────────────────────

const CAPABILITY_HINTS: readonly (readonly [ShopCapability, RegExp])[] = [
  ["3d-printer", /\b(printer|bambu|prusa)\b/],
  ["laser", /\blaser\b/],
  ["cnc-router", /\bcnc[ -]?router\b/],
  ["cnc-mill", /\bcnc[ -]?mill\b/],
  ["lathe", /\blathe\b/],
  ["welder", /\bwelder\b/],
  ["sheet-metal", /\bsheet[ -]?metal\b/],
  ["hand-tools", /\btools?\b/],
];

/** Coarse capability tags a legacy bench item implies (`printer`/`bambu`/`prusa` → `3d-printer`, …). */
function inferShopCapabilities(text: string): ShopCapability[] {
  const haystack = text.toLowerCase();
  return CAPABILITY_HINTS.filter(([, pattern]) => pattern.test(haystack)).map(([tag]) => tag);
}

function legacyString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value.trim() : "";
}

/** Converts a parsed `bench.json` document into a Shop Profile, grouping items into bullets. */
function shopProfileFromLegacyBench(
  raw: unknown,
  id: string = DEFAULT_SHOP_PROFILE_ID,
): ShopProfile {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const doc = record as Record<string, unknown>;
  const items = Array.isArray(doc.items) ? doc.items : [];
  const capabilities: string[] = [];
  const machines: string[] = [];
  const stock: string[] = [];
  for (const entry of items) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const name = legacyString(item, "name");
    if (!name) continue;
    const summary = legacyString(item, "summary");
    const implied = inferShopCapabilities(`${legacyString(item, "category")} ${name}`);
    capabilities.push(...implied);
    (implied.length > 0 ? machines : stock).push(`- ${name}${summary ? `: ${summary}` : ""}`);
  }
  const sections = [
    ...(machines.length > 0 ? ["## Machines & Capabilities", ...machines, ""] : []),
    ...(stock.length > 0 ? ["## On-Hand Stock & Hardware", ...stock, ""] : []),
  ];
  return {
    id,
    name: DEFAULT_SHOP_NAME,
    altitude: isShopAltitude(doc.builder_altitude) ? doc.builder_altitude : "adaptive",
    capabilities: normalizeShopCapabilities(capabilities),
    body: sections.join("\n").trimEnd(),
  };
}

// ── Locating the active profile ───────────────────────────────────────

export interface ShopProfileLocation {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  /** The open project's root; `<root>/.ink/shop.md` overrides the global profile when present. */
  readonly projectRoot?: string | null;
}

export type ShopProfileSourceKind =
  | "explicit"
  | "legacy-env"
  | "project"
  | "active"
  | "legacy-bench"
  | "none";

export interface ShopProfileSource {
  readonly kind: ShopProfileSourceKind;
  readonly id: string;
  /** Where the profile lives (or would be created, for `none`). */
  readonly path: string;
}

export function shopInkDir(location: ShopProfileLocation = {}): string {
  return NodePath.join(location.homeDir ?? NodeOS.homedir(), ".ink");
}

function shopProfilesDir(location: ShopProfileLocation = {}): string {
  return NodePath.join(shopInkDir(location), "profiles");
}

const PROFILE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isShopProfileId(value: unknown): value is string {
  return typeof value === "string" && PROFILE_ID.test(value);
}

export function shopProfilePath(id: string, location: ShopProfileLocation = {}): string {
  return NodePath.join(shopProfilesDir(location), `${id}.md`);
}

export function projectShopProfilePath(projectRoot: string): string {
  return NodePath.join(projectRoot, ".ink", "shop.md");
}

function isFile(path: string): boolean {
  try {
    return NodeFS.statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Ids of `~/.ink/profiles/*.md`, sorted. */
export function listShopProfileIds(location: ShopProfileLocation = {}): string[] {
  try {
    return NodeFS.readdirSync(shopProfilesDir(location))
      .filter((file) => file.endsWith(".md"))
      .map((file) => file.slice(0, -3))
      .filter(isShopProfileId)
      .toSorted();
  } catch {
    return [];
  }
}

export function readActiveShopProfileId(location: ShopProfileLocation = {}): string | null {
  try {
    const id = NodeFS.readFileSync(NodePath.join(shopInkDir(location), "active-profile"), "utf8")
      .split("\n")[0]
      ?.trim();
    return isShopProfileId(id) ? id : null;
  } catch {
    return null;
  }
}

/** The global profile `~/.ink/active-profile` names, else `default`, else the first one found. */
export function resolveGlobalShopProfileId(location: ShopProfileLocation = {}): string | null {
  const ids = listShopProfileIds(location);
  const pointer = readActiveShopProfileId(location);
  if (pointer && ids.includes(pointer)) return pointer;
  if (ids.includes(DEFAULT_SHOP_PROFILE_ID)) return DEFAULT_SHOP_PROFILE_ID;
  return ids[0] ?? null;
}

/**
 * Resolution order: `INK_SHOP_PROFILE` → legacy `INK_BENCH` → `<project>/.ink/shop.md` →
 * `~/.ink/active-profile` → a not-yet-migrated `~/.ink/bench.json` → nothing.
 */
export function resolveShopProfileSource(location: ShopProfileLocation = {}): ShopProfileSource {
  const env = location.env ?? process.env;
  const explicit = env.INK_SHOP_PROFILE?.trim();
  if (explicit) {
    if (/[\\/]/.test(explicit) || explicit.toLowerCase().endsWith(".md")) {
      const path = NodePath.resolve(explicit);
      return { kind: "explicit", id: NodePath.basename(path).replace(/\.md$/i, ""), path };
    }
    return { kind: "explicit", id: explicit, path: shopProfilePath(explicit, location) };
  }
  const legacy = env.INK_BENCH?.trim();
  if (legacy) {
    const path = NodePath.resolve(legacy);
    return { kind: "legacy-env", id: DEFAULT_SHOP_PROFILE_ID, path };
  }
  if (location.projectRoot) {
    const path = projectShopProfilePath(location.projectRoot);
    if (isFile(path)) return { kind: "project", id: PROJECT_SHOP_PROFILE_ID, path };
  }
  const active = resolveGlobalShopProfileId(location);
  if (active) return { kind: "active", id: active, path: shopProfilePath(active, location) };
  const benchJson = NodePath.join(shopInkDir(location), "bench.json");
  if (isFile(benchJson)) {
    return { kind: "legacy-bench", id: DEFAULT_SHOP_PROFILE_ID, path: benchJson };
  }
  return {
    kind: "none",
    id: DEFAULT_SHOP_PROFILE_ID,
    path: shopProfilePath(DEFAULT_SHOP_PROFILE_ID, location),
  };
}

/** Reads one profile file (`.md`, or a legacy `.json` bench converted on the fly); null if absent. */
export function readShopProfileAtPath(path: string, id: string): ShopProfile | null {
  let text: string;
  try {
    text = NodeFS.readFileSync(path, "utf8");
  } catch {
    return null;
  }
  if (path.toLowerCase().endsWith(".json")) {
    const trimmed = text.trim();
    return shopProfileFromLegacyBench(trimmed ? JSON.parse(trimmed) : {}, id);
  }
  return parseShopMarkdown(text, id);
}

/** The effective profile without touching disk beyond reads; null when the user has none. */
function readShopProfileReadOnly(location: ShopProfileLocation = {}): ShopProfile | null {
  const source = resolveShopProfileSource(location);
  return source.kind === "none" ? null : readShopProfileAtPath(source.path, source.id);
}

// ── Session-start snapshot ────────────────────────────────────────────

export const SHOP_PROFILE_SNAPSHOT_MAX_BYTES = 2_400;

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** Deterministic, byte-capped agent context block; same profile in, same bytes out. */
export function formatShopProfileSnapshot(
  profile: ShopProfile,
  maxBytes: number = SHOP_PROFILE_SNAPSHOT_MAX_BYTES,
): string {
  const capabilities =
    profile.capabilities.length > 0 ? profile.capabilities.join(", ") : "unspecified";
  const head = [
    "## Active Shop Profile (frozen at session start)",
    "",
    `The user's shop (\`${profile.id}\`): ${profile.name}. Altitude: ${profile.altitude}. In-house: ${capabilities}.`,
  ].join("\n");
  const body = profile.body.trim();
  const full = body ? `${head}\n\n${body}` : head;
  if (utf8Bytes(full) <= maxBytes) return full;
  const marker = "\n…(truncated)";
  const budget = maxBytes - utf8Bytes(marker);
  const lines = full.split("\n");
  let out = "";
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line;
    if (utf8Bytes(next) > budget) break;
    out = next;
  }
  if (!out) {
    // A single overlong first line: cut by code point.
    for (const char of full) {
      if (utf8Bytes(out + char) > budget) break;
      out += char;
    }
  }
  return `${out}${marker}`;
}

const MAX_FROZEN_SNAPSHOTS = 256;
const frozenSnapshots = new Map<string, string>();

/**
 * Reads the Shop Profile once per agent session and returns the same bytes for every later call,
 * so prompt caches survive profile edits mid-session. Empty string when the user has no profile.
 */
export function frozenShopProfileSnapshot(
  sessionKey: string,
  location: ShopProfileLocation = {},
): string {
  const known = frozenSnapshots.get(sessionKey);
  if (known !== undefined) return known;
  let snapshot = "";
  try {
    const profile = readShopProfileReadOnly(location);
    snapshot = profile ? formatShopProfileSnapshot(profile) : "";
  } catch {
    snapshot = "";
  }
  if (frozenSnapshots.size >= MAX_FROZEN_SNAPSHOTS) {
    const oldest = frozenSnapshots.keys().next().value;
    if (oldest !== undefined) frozenSnapshots.delete(oldest);
  }
  frozenSnapshots.set(sessionKey, snapshot);
  return snapshot;
}
