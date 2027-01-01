// oxlint-disable effecttsgo/node-builtin-import -- Private local device settings.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as Schema from "effect/Schema";
import { isRecord } from "./inkUtil.ts";

/** A refusal whose message is safe and useful to show a bot or person. */
export class PrinterRefusal extends Schema.TaggedError<PrinterRefusal>()("PrinterRefusal", {
  message: Schema.String,
}) {}
export const refusal = (message: string) => new PrinterRefusal({ message });
/** Why a printer id found nothing: no printers at all, or an id that is not current. */
export const unknownPrinter = (configured: number) =>
  refusal(
    configured === 0
      ? "No printers are set up. Ask the user to add one in the Printers panel."
      : "No printer with that id. List printers for current ids.",
  );

export const models = [
  "X1C",
  "X1",
  "X1E",
  "P1S",
  "P1P",
  "P2S",
  "A1",
  "A1 Mini",
  "H2D",
  "H2C",
  "H2S",
  "H3C",
  "X2D",
] as const;
/** Prusa printers with PrusaLink, and the Ink Slicer machine each one prints with. */
export const prusaMachines = {
  "Prusa MINI": "mini",
  "Prusa MK4S": "mk4s",
  "Prusa CORE One": "coreone",
} as const;
type PrusaModel = keyof typeof prusaMachines;
const prusaModels = ["Prusa MINI", "Prusa MK4S", "Prusa CORE One"] as const;
/**
 * Klipper printers, reached through Moonraker, and the Ink Slicer machine each one prints with.
 * Null where Ink Build doesn't know the machine: it watches and controls it, but never slices.
 */
export const klipperMachines = {
  "Voron Trident 300": "voron",
  "Voron 2.4 350": "voron24",
  Klipper: null,
} as const;
type KlipperModel = keyof typeof klipperMachines;
const klipperModels = ["Voron Trident 300", "Voron 2.4 350", "Klipper"] as const;
export const printerModels = [...models, ...prusaModels, ...klipperModels] as const;
type Model = (typeof printerModels)[number];
/** Whether a model talks PrusaLink. */
export const isPrusa = (model: string): model is PrusaModel => Object.hasOwn(prusaMachines, model);
/** Whether a model talks Moonraker; what is neither this nor Prusa talks Bambu's LAN protocol. */
export const isKlipper = (model: string): model is KlipperModel =>
  Object.hasOwn(klipperMachines, model);
/** Moonraker's port unless its config says otherwise. */
export const MOONRAKER_PORT = 7125;
/** Stream the camera as RTSPS on port 322; the others send bare JPEG frames over TLS on 6000. */
export const rtspCameraModels: readonly Model[] = [
  "X1C",
  "X1",
  "X1E",
  "H2D",
  "H2C",
  "H2S",
  "H3C",
  "X2D",
];
/** Have more than one nozzle, each fed by its own AMS units and external holder. */
export const multiNozzleModels: readonly Model[] = ["H2D", "H2C", "X2D"];
/**
 * Build volume in mm (width, depth, height) from the makers' published specs: one nozzle, or the
 * shared area every nozzle reaches where sources disagree on more (H2C). Missing means unknown.
 */
export const buildVolumes: Partial<Record<Model, readonly [number, number, number]>> = {
  X1C: [256, 256, 256],
  X1: [256, 256, 256],
  X1E: [256, 256, 256],
  P1S: [256, 256, 256],
  P1P: [256, 256, 256],
  P2S: [256, 256, 256],
  A1: [256, 256, 256],
  "A1 Mini": [180, 180, 180],
  H2D: [325, 320, 325],
  H2C: [300, 320, 320],
  H2S: [340, 320, 340],
  X2D: [256, 256, 260],
  "Prusa MINI": [180, 180, 180],
  "Prusa MK4S": [250, 210, 220],
  "Prusa CORE One": [250, 220, 270],
  // Z is the travel Voron's own Klipper configs allow, which is less than the frame's name.
  "Voron Trident 300": [300, 300, 250],
  "Voron 2.4 350": [350, 350, 310],
};
export interface Printer {
  id: string;
  name: string;
  model: Model;
  host: string;
  /** Empty for Prusa and Klipper printers, which their address identifies. */
  serial: string;
  /** Bambu's LAN access code, the PrusaLink password, or Moonraker's API key (empty if none). */
  accessCode: string;
  /** Moonraker's port; only Klipper printers have one. */
  port?: number;
  /** PrusaLink's user, where it is not the usual `maker`. */
  username?: string;
  /** A Bambu's own TLS certificate as PEM, pinned on first contact: the only one it is trusted by. */
  certificate?: string;
}
export function readPrivate(file: string): unknown {
  try {
    return JSON.parse(NodeFS.readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}
export function savePrivate(file: string, data: unknown) {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + NodeCrypto.randomUUID();
  try {
    NodeFS.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
    NodeFS.renameSync(tmp, file);
  } finally {
    NodeFS.rmSync(tmp, { force: true });
  }
}
export function lanHost(host: string) {
  return NodeNet.isIPv4(host) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
}
export function prusaModel(value: unknown): PrusaModel | undefined {
  // PrusaSlicer writes "Original Prusa MINI & MINI+", MINIIS and COREONE.
  const name = String(value)
    .toUpperCase()
    .replace(/^ORIGINAL /, "")
    .replace(/^PRUSA/, "")
    .replace(/[ +&-]/g, "");
  if (/^(MINI){1,2}(IS)?$/.test(name)) return "Prusa MINI";
  return name === "MK4S" ? "Prusa MK4S" : name === "COREONE" ? "Prusa CORE One" : undefined;
}
/** Moonraker may also run beside Ink Build, so loopback counts for it as the LAN does. */
export function klipperHost(host: string) {
  return lanHost(host) || (NodeNet.isIPv4(host) && host.startsWith("127."));
}
function klipperModel(value: unknown): KlipperModel | undefined {
  const name = String(value)
    .toUpperCase()
    .replace(/[ ._-]/g, "");
  if (name === "VORONTRIDENT300") return "Voron Trident 300";
  if (name === "VORON24350") return "Voron 2.4 350";
  return name === "KLIPPER" || name === "MOONRAKER" ? "Klipper" : undefined;
}
/** The password or access code a saved connection carries itself, under any name exports use. */
function inlineSecret(value: Record<string, unknown>) {
  const names = ["accessCode", "access_code", ...(prusaModel(value.model) ? ["password"] : [])];
  return names.map((name) => value[name]).find((v) => v !== undefined && v !== null && v !== "");
}
function parsePrusa(value: Record<string, unknown>, model: PrusaModel): Printer {
  const { name, host, username } = value;
  const password = inlineSecret(value);
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 80 ||
    typeof host !== "string" ||
    !lanHost(host) ||
    typeof password !== "string" ||
    !/^[\x21-\x7e]{1,128}$/.test(password) ||
    (username !== undefined && (typeof username !== "string" || !/^[\w.@-]{1,64}$/.test(username)))
  )
    throw Error();
  return {
    name: name.trim(),
    host,
    serial: "",
    model,
    accessCode: password,
    ...(username === undefined ? {} : { username }),
    id: NodeCrypto.randomUUID(),
  };
}
function parseKlipper(value: Record<string, unknown>, model: KlipperModel): Printer {
  const { name, host } = value;
  const key = value.apiKey ?? value.api_key ?? value.accessCode ?? "";
  const port =
    value.port === undefined || value.port === "" ? MOONRAKER_PORT : Number(value.port ?? NaN);
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 80 ||
    typeof host !== "string" ||
    !klipperHost(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    typeof key !== "string" ||
    !/^[\x21-\x7e]{0,128}$/.test(key)
  )
    throw Error();
  return {
    name: name.trim(),
    host,
    port,
    serial: "",
    model,
    accessCode: key,
    id: NodeCrypto.randomUUID(),
  };
}
export function parsePrinter(value: unknown): Printer {
  if (!isRecord(value)) throw Error();
  // A connection that names its driver need not name a machine.
  const moonraker = value.driver === "moonraker" || value.kind === "moonraker";
  const klipper = klipperModel(moonraker ? (value.model ?? "Klipper") : value.model);
  if (klipper) return parseKlipper(value, klipper);
  if (moonraker) throw Error();
  const prusa = prusaModel(value.model);
  if (prusa) return parsePrusa(value, prusa);
  const { name, host, serial } = value;
  const model = models.find(
    (m) =>
      m.toUpperCase().replace(" ", "") ===
      String(value.model)
        .toUpperCase()
        .replace(/^BAMBU LAB /, "")
        .replace(/[ -]/g, "")
        .replace("X1CARBON", "X1C"),
  );
  const accessCode = inlineSecret(value);
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 80 ||
    !model ||
    typeof host !== "string" ||
    !lanHost(host) ||
    typeof serial !== "string" ||
    !/^\w{6,32}$/.test(serial) ||
    typeof accessCode !== "string" ||
    !/^[a-zA-Z0-9]{8}$/.test(accessCode)
  )
    throw Error();
  const { certificate } = value;
  if (
    certificate !== undefined &&
    (typeof certificate !== "string" || !certificate.startsWith("-----BEGIN "))
  )
    throw Error();
  return {
    name: name.trim(),
    host,
    serial,
    model,
    accessCode,
    ...(certificate === undefined ? {} : { certificate }),
    id: NodeCrypto.randomUUID(),
  };
}
export function makeStore(base: string, home: string, env: NodeJS.ProcessEnv = process.env) {
  const file = NodePath.join(base, "ink", "printers.json");
  const candidates = [
    env.PANCAKE_PRINTER_CONFIG,
    env.ORCA_WEB_DATA_DIR
      ? NodePath.join(env.ORCA_WEB_DATA_DIR, "printers", "connections.json")
      : undefined,
    ...[
      ".config/PancakeSlicer",
      ".local/share/PancakeSlicer",
      ".config/pancakeslicer",
      ".local/share/pancakeslicer",
      ".pancakeslicer",
      "Library/Application Support/PancakeSlicer",
    ].flatMap((dir) =>
      [
        "printers/connections.json",
        "printers/printers.json",
        "connections.json",
        "printers.json",
      ].map((f) => NodePath.join(home, dir, f)),
    ),
  ];
  const detected = () => candidates.find((p) => p && NodeFS.existsSync(p));
  function list() {
    const data = readPrivate(file);
    if (!Array.isArray(data)) throw Error();
    return data.map((entry: unknown) => {
      if (!isRecord(entry) || typeof entry.id !== "string") throw Error();
      return { ...parsePrinter(entry), id: entry.id };
    });
  }
  return {
    list,
    detected,
    rename(id: string, name: unknown) {
      const printers = list();
      const printer = printers.find((item) => item.id === id);
      if (!printer || typeof name !== "string" || !name.trim() || name.length > 80) throw Error();
      printer.name = name.trim();
      savePrivate(file, printers);
    },
    /** Keeps a Bambu's certificate. One already pinned is never replaced. */
    pin(id: string, certificate: string) {
      const printers = list();
      const printer = printers.find((item) => item.id === id);
      if (!printer) throw unknownPrinter(printers.length);
      if (printer.certificate) return printer.certificate;
      printer.certificate = certificate;
      savePrivate(file, printers);
      return certificate;
    },
    remove(id: string) {
      savePrivate(
        file,
        list().filter((p) => p.id !== id),
      );
    },
    add(data: unknown, local = false) {
      const source = local ? detected() : undefined;
      if (local && !source) throw Error();
      const config = source ? readPrivate(source) : data;
      const rows = isRecord(config) ? (config.connections ?? config.printers ?? [config]) : config;
      if (!Array.isArray(rows) || rows.length > 32) throw Error();
      const printers = list();
      const added: Printer[] = [];
      for (const row of rows) {
        if (
          !isRecord(row) ||
          (row.kind && !["bambu-lan", "prusalink", "moonraker"].includes(String(row.kind)))
        )
          continue;
        // PancakeSlicer keeps a code its connection does not carry in a file beside it.
        const printer = parsePrinter(
          source &&
            row.kind !== "moonraker" &&
            inlineSecret(row) === undefined &&
            typeof row.id === "string" &&
            /^[\w-]+$/.test(row.id)
            ? {
                ...row,
                accessCode: NodeFS.readFileSync(
                  NodePath.join(NodePath.dirname(source), row.id + ".code"),
                  "utf8",
                ).trim(),
              }
            : row,
        );
        if (
          printers.some(
            (p) =>
              // One host can run several Moonrakers, each on its own port.
              (p.host === printer.host && (!p.port || !printer.port || p.port === printer.port)) ||
              (printer.serial !== "" && p.serial === printer.serial),
          )
        )
          continue;
        printers.push(printer);
        added.push(printer);
      }
      if (!added.length || printers.length > 32) throw Error();
      savePrivate(file, printers);
      return added;
    },
  };
}
