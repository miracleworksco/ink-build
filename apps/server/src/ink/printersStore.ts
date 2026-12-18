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
type Model = (typeof models)[number];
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
/** Report a placeholder chamber temperature: they have no chamber sensor. */
export const noChamberModels: readonly Model[] = ["P1P", "P1S", "A1", "A1 Mini"];
/** Have more than one nozzle, each fed by its own AMS units and external holder. */
export const multiNozzleModels: readonly Model[] = ["H2D", "H2C", "X2D"];
/** Read print files from the FTPS root rather than the SD card path. */
export const ftpRootModels: readonly Model[] = ["H2D", "H2C", "H2S", "H3C", "X2D"];
/**
 * Build volume in mm (width, depth, height) from Bambu Lab's published specs: one nozzle, or the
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
};
export interface Printer {
  id: string;
  name: string;
  model: Model;
  host: string;
  serial: string;
  accessCode: string;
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
export function parsePrinter(value: unknown): Printer {
  if (!isRecord(value)) throw Error();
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
  const accessCode = value.accessCode ?? value.access_code;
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
  return { name: name.trim(), host, serial, model, accessCode, id: NodeCrypto.randomUUID() };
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
      let added = 0;
      for (const row of rows) {
        if (!isRecord(row) || (row.kind && row.kind !== "bambu-lan")) continue;
        const code =
          source && typeof row.id === "string" && /^[\w-]+$/.test(row.id) && !row.access_code
            ? NodeFS.readFileSync(
                NodePath.join(NodePath.dirname(source), row.id + ".code"),
                "utf8",
              ).trim()
            : row.access_code;
        const printer = parsePrinter({ ...row, access_code: code });
        if (printers.some((p) => p.serial === printer.serial || p.host === printer.host)) continue;
        printers.push(printer);
        added++;
      }
      if (!added || printers.length > 32) throw Error();
      savePrivate(file, printers);
    },
  };
}
