// oxlint-disable effecttsgo/node-builtin-import -- Bambu LAN transports.
// oxlint-disable effecttsgo/global-timers -- Node transport deadlines are canceled on socket or scope teardown.
import * as NodeTimers from "node:timers";
import * as NodeDgram from "node:dgram";
import * as NodeCrypto from "node:crypto";
import { Client } from "basic-ftp";
import { connect } from "mqtt";
import { isRecord } from "./inkUtil.ts";
import { ftpRootModels, lanHost, type Printer } from "./printersStore.ts";

export function discover() {
  const found = new Map<string, { host: string; serial: string; model: string; name: string }>();
  return new Promise<unknown[]>((resolve) => {
    const sockets = [1990, 2021].map((port) => {
      const socket = NodeDgram.createSocket({ type: "udp4", reuseAddr: true });
      socket.on("error", () => {});
      socket.on("message", (message, { address }) => {
        if (!lanHost(address) || found.size >= 32) return;
        const data = message.toString();
        const serial = /^usn:\s*([a-z0-9]{6,32})\s*$/im.exec(data)?.[1];
        const model = /^devmodel\.bambu\.com:\s*([\w-]+)/im.exec(data)?.[1];
        if (serial && model)
          found.set(serial, {
            host: address,
            name: /^devname\.bambu\.com:[ \t]*(.+)$/im.exec(data)?.[1]?.trim().slice(0, 80) ?? "",
            serial,
            model:
              (
                {
                  "BL-P001": "X1C",
                  N6: "X2D",
                  BL_P001: "X1C",
                  "BL-P002": "X1",
                  C13: "X1E",
                  C11: "P1P",
                  C12: "P1S",
                  N1: "A1 Mini",
                  N2S: "A1",
                  O1D: "H2D",
                } as Record<string, string>
              )[model] ?? model,
          });
      });
      socket.bind(port, () => {
        try {
          const group = "239.255.255.250";
          socket.addMembership(group);
          if (port === 2021) socket.setBroadcast(true);
          const query = [
            "M-SEARCH * HTTP/1.1",
            "HOST: " + group + ":" + port,
            'MAN: "ssdp:discover"',
            "MX: 3",
            "ST: urn:bambulab-com:device:3dprinter:1",
            "",
            "",
          ].join("\r\n");
          socket.send(query, port, port === 1990 ? group : "255.255.255.255");
        } catch {
          /* Multicast unavailable. */
        }
      });
      return socket;
    });
    NodeTimers.setTimeout(() => {
      for (const socket of sockets) {
        try {
          socket.close();
        } catch {
          /* Bind failed. */
        }
      }
      resolve([...found.values()]);
    }, 6000);
  });
}
const fields = [
  "mc_percent",
  "mc_remaining_time",
  "layer_num",
  "total_layer_num",
  "nozzle_temper",
  "nozzle_target_temper",
  "bed_temper",
  "bed_target_temper",
] as const;

/**
 * One loaded spool as the printer reports it. Built field by field: the spool's RFID tag and
 * UUID never leave the printer connection.
 */
export interface Spool {
  /** As the printer's screen names it: A1–D4 in an AMS, HT-A for an AMS HT, Ext for the holder. */
  readonly slot: string;
  /** AMS unit: 0–3, 128+ for an AMS HT, 254 or 255 for an external holder. */
  readonly ams: number;
  readonly tray: number;
  /** Filament type, e.g. PLA or PETG-CF. */
  readonly material: string;
  /** Bambu's product line where the spool has a tag, e.g. PLA Matte. */
  readonly name?: string;
  /** `#rrggbbaa`, more than one for a multicolor spool. */
  readonly colors: readonly string[];
  /** Percent left, where the printer can tell. */
  readonly remain?: number;
}
/** One nozzle of a dual-nozzle machine. Bambu numbers the right nozzle 0 and the left 1. */
export interface Nozzle {
  readonly id: number;
  readonly temp: number;
  readonly target: number;
}
export type Report = Partial<Record<(typeof fields)[number] | "chamber_temper", number>> & {
  state: string;
  job?: string;
  /** Loaded spools, AMS slots first. Empty slots are left out. */
  spools?: Spool[];
  /** The spool feeding now, as a {@link trayIndex}; 255 when none. */
  tray_now?: number;
  /** Both nozzles, on machines that report them separately. */
  nozzles?: Nozzle[];
};

/** Bambu's flat index for a spool: AMS slot by number, AMS HT and external holders by unit id. */
function trayIndex(spool: Pick<Spool, "ams" | "tray">) {
  return spool.ams < 128 ? spool.ams * 4 + spool.tray : spool.ams;
}
const int = (value: unknown) => {
  const number = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof number === "number" && Number.isInteger(number) ? number : undefined;
};
const celsius = (value: number) => (value > -50 && value < 500 ? value : undefined);
function spool(value: unknown, ams: number, slot: string): Spool | undefined {
  if (!isRecord(value)) return;
  const tray = int(value.id);
  const material = value.tray_type;
  if (
    tray === undefined ||
    tray < 0 ||
    tray > 3 ||
    typeof material !== "string" ||
    !/^[A-Za-z0-9+\-. ]{1,16}$/.test(material.trim())
  )
    return;
  const colors = (Array.isArray(value.cols) && value.cols.length ? value.cols : [value.tray_color])
    .filter((c): c is string => typeof c === "string" && /^[0-9a-f]{8}$/i.test(c))
    .slice(0, 4)
    .map((c) => "#" + c.toLowerCase());
  const name = typeof value.tray_sub_brands === "string" ? value.tray_sub_brands.trim() : "";
  const remain = int(value.remain);
  return {
    slot,
    ams,
    tray,
    material: material.trim(),
    ...(/^[\p{L}\p{N} +\-.()]{1,40}$/u.test(name) ? { name } : {}),
    colors: colors.length ? colors : ["#00000000"],
    ...(remain !== undefined && remain >= 0 && remain <= 100 ? { remain } : {}),
  };
}
/**
 * What one slot in a report says about its spool. Full reports name the filament, and an empty
 * slot comes as its id (and state) alone; P1 machines also send only what changed, such as the
 * remaining filament, which updates the spool known before.
 */
function slotSpool(
  value: Record<string, unknown>,
  before: Spool | undefined,
  ams: number,
  slot: string,
): Spool | undefined {
  if ("tray_type" in value) return spool(value, ams, slot);
  if (!before || Object.keys(value).every((key) => key === "id" || key === "state")) return;
  const merged: Record<string, unknown> = {
    id: before.tray,
    tray_type: before.material,
    tray_sub_brands: before.name,
    cols: before.colors.map((c) => c.slice(1)),
    remain: before.remain ?? -1,
    ...value,
  };
  if ("tray_color" in value && !("cols" in value)) delete merged.cols;
  return spool(merged, ams, slot);
}
/** Applies the slots a report lists onto the spools known in one unit or holder set. */
function mergeSlots(
  known: readonly Spool[],
  listed: readonly unknown[],
  locate: (value: Record<string, unknown>) => { ams: number; tray: number; slot: string } | null,
) {
  const spools = new Map(known.map((s) => [spoolKey(s), s]));
  for (const value of listed) {
    if (!isRecord(value)) continue;
    const at = locate(value);
    if (!at) continue;
    const key = spoolKey(at);
    const next = slotSpool({ ...value, id: at.tray }, spools.get(key), at.ams, at.slot);
    if (next) spools.set(key, next);
    else spools.delete(key);
  }
  return [...spools.values()];
}
const spoolKey = (s: Pick<Spool, "ams" | "tray">) => s.ams * 4 + s.tray;
const unitName = (ams: number) =>
  ams >= 0 && ams < 4
    ? String.fromCharCode(65 + ams)
    : ams >= 128 && ams < 136
      ? "HT-" + String.fromCharCode(65 + ams - 128)
      : undefined;
/** AMS spools after a report, including attachment changes sent without a tray list. */
function amsSpools(p: Record<string, unknown>, before: readonly Spool[]): Spool[] {
  const known = before.filter((s) => s.ams < 254);
  if (!isRecord(p.ams)) return known;
  // Units the printer says are attached; without the bits, unlisted units are unchanged.
  const bits = typeof p.ams.ams_exist_bits === "string" ? parseInt(p.ams.ams_exist_bits, 16) : NaN;
  let spools = Number.isNaN(bits)
    ? known
    : known.filter((s) => s.ams >= 128 || bits & (1 << s.ams));
  if (!Array.isArray(p.ams.ams)) return spools;
  for (const unit of p.ams.ams.slice(0, 16)) {
    const ams = isRecord(unit) ? int(unit.id) : undefined;
    const name = ams === undefined ? undefined : unitName(ams);
    if (!isRecord(unit) || ams === undefined || !name || !Array.isArray(unit.tray)) continue;
    spools = mergeSlots(spools, unit.tray.slice(0, 4), (tray) => {
      const index = int(tray.id);
      return index === undefined || index < 0 || index > (ams < 128 ? 3 : 0)
        ? null
        : { ams, tray: index, slot: ams < 128 ? name + (index + 1) : name };
    });
  }
  return spools.sort((a, b) => spoolKey(a) - spoolKey(b));
}
/** External-holder spools after a report; unchanged when it lists no holders. */
function externalSpools(p: Record<string, unknown>, before: readonly Spool[]): Spool[] {
  const known = before.filter((s) => s.ams >= 254);
  const listed = Array.isArray(p.vir_slot)
    ? p.vir_slot.slice(0, 2)
    : isRecord(p.vt_tray)
      ? [p.vt_tray]
      : [];
  const spools = mergeSlots(known, listed, (holder) => {
    const ams = int(holder.id);
    return ams === 254 || ams === 255 ? { ams, tray: 0, slot: "Ext" } : null;
  });
  // Only dual-nozzle machines have a second holder: Bambu's 254 feeds the left nozzle, 255 the
  // right.
  const dual = spools.some((s) => s.ams === 255);
  return spools
    .map((s) => ({ ...s, slot: dual ? (s.ams === 254 ? "Ext L" : "Ext R") : "Ext" }))
    .sort((a, b) => a.ams - b.ams);
}
/** Dual-nozzle machines report each nozzle with current and target packed in one number. */
function nozzles(p: Record<string, unknown>, before: readonly Nozzle[] = []): Nozzle[] | undefined {
  const extruder = isRecord(p.device) && isRecord(p.device.extruder) ? p.device.extruder : null;
  if (!extruder || !Array.isArray(extruder.info)) return;
  const found = new Map(before.map((n) => [n.id, n]));
  for (const info of extruder.info.slice(0, 2)) {
    const id = isRecord(info) ? int(info.id) : undefined;
    const packed = isRecord(info) ? int(info.temp) : undefined;
    if (id !== 0 && id !== 1) continue;
    if (packed === undefined || packed < 0 || packed > 0xffffffff) continue;
    const temp = celsius(packed & 0xffff);
    const target = celsius(packed >>> 16);
    if (temp === undefined || target === undefined) continue;
    found.set(id, { id, temp, target });
  }
  // A single reading can refresh a known pair, but cannot establish a second nozzle.
  const left = found.get(1);
  const right = found.get(0);
  return left && right ? [left, right] : undefined;
}
export function report(previous: Report, value: unknown): Report {
  if (!isRecord(value) || !isRecord(value.print)) return previous;
  const p = value.print;
  const next = { ...previous };
  if (typeof p.gcode_state === "string") next.state = p.gcode_state.toLowerCase();
  if (typeof p.subtask_name === "string") next.job = p.subtask_name.slice(0, 180);
  for (const key of fields) {
    const value = p[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    // A nonsense temperature keeps the last real one.
    if (key.endsWith("_temper") && celsius(value) === undefined) continue;
    next[key] = value;
  }
  // Machines with a chamber heater pack the chamber's target into the same number.
  const ctc = isRecord(p.device) && isRecord(p.device.ctc) ? p.device.ctc.info : undefined;
  const packed = isRecord(ctc) ? int(ctc.temp) : undefined;
  const chamber = packed !== undefined && packed >= 0 ? packed & 0xffff : p.chamber_temper;
  // A nonsense reading keeps the last real one.
  if (typeof chamber === "number" && celsius(chamber) !== undefined) next.chamber_temper = chamber;
  else if (previous.chamber_temper === undefined) delete next.chamber_temper;
  else next.chamber_temper = previous.chamber_temper;
  // Reports may list the AMS units, the external holders, both or neither.
  if (
    (isRecord(p.ams) && (Array.isArray(p.ams.ams) || "ams_exist_bits" in p.ams)) ||
    p.vir_slot ||
    p.vt_tray
  ) {
    const before = previous.spools ?? [];
    next.spools = [...amsSpools(p, before), ...externalSpools(p, before)];
  }
  const now = isRecord(p.ams) ? int(p.ams.tray_now) : undefined;
  if (now !== undefined && now >= 0 && now <= 255) next.tray_now = now;
  const both = nozzles(p, previous.nozzles);
  if (both) next.nozzles = both;
  return next;
}
/**
 * Checks a spool the panel picked against what the printer reports now: the same filament, in the
 * same slot. Null when it changed; no spool means the printer's own feed, as does an external
 * holder.
 */
export function chosenSpool(current: Report, value: unknown): { spool?: Spool } | null {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) return null;
  const found = current.spools?.find(
    (s) =>
      s.ams === int(value.ams) &&
      s.tray === int(value.tray) &&
      s.material === value.material &&
      s.colors[0] === value.color,
  );
  if (!found) return null;
  return found.ams >= 254 ? {} : { spool: found };
}
export function projectCommand(
  model: Printer["model"],
  filename: string,
  md5: string,
  name: string,
  spool?: Pick<Spool, "ams" | "tray">,
) {
  const modern = ftpRootModels.includes(model);
  const url = (modern ? "ftp:///" : "file:///sdcard/") + filename;
  // Ink Build's prints use one filament, so the mapping has one entry: the slot that feeds it.
  const ams = spool && spool.ams < 254 ? spool : undefined;
  return {
    command: "project_file",
    param: "Metadata/plate_1.gcode",
    url,
    file: modern ? url : filename,
    md5,
    subtask_name: name,
    project_id: "0",
    profile_id: "0",
    task_id: "0",
    subtask_id: "0",
    bed_leveling: true,
    bed_type: "auto",
    use_ams: Boolean(ams),
    ams_mapping: ams ? [trayIndex(ams)] : [],
    ...(ams ? { ams_mapping2: [{ ams_id: ams.ams, slot_id: ams.tray }] } : {}),
    timelapse: false,
    flow_cali: false,
    vibration_cali: false,
    layer_inspect: false,
  };
}
export function ftpOptions(p: Printer) {
  return {
    host: p.host,
    port: 990,
    user: "bblp",
    password: p.accessCode,
    secure: "implicit" as const,
    secureOptions: { rejectUnauthorized: false },
  };
}
export async function upload(p: Printer, path: string, filename: string) {
  const ftp = new Client(30000);
  try {
    await ftp.access(ftpOptions(p));
    await ftp.uploadFrom(path, filename);
  } finally {
    ftp.close();
  }
}
/** Why a printer cannot be reached: a refused access code, or anything else on the way. */
export type ConnectionProblem = "access" | "unreachable";
/** MQTT 3 and 5 refusals for a wrong username or password, which Bambu sends for the access code. */
const ACCESS_REFUSED = [4, 5, 134, 135];
/** Tells a refused access code from a printer that is off, asleep or on another network. */
export function connectionProblem(error: unknown): ConnectionProblem {
  const code = isRecord(error) ? error.code : undefined;
  return typeof code === "number" && ACCESS_REFUSED.includes(code) ? "access" : "unreachable";
}

export function monitor(p: Printer) {
  const client = connect({
    protocol: "mqtts",
    host: p.host,
    port: 8883,
    username: "bblp",
    password: p.accessCode,
    rejectUnauthorized: false,
    reconnectPeriod: 5000,
    connectTimeout: 8000,
    queueQoSZero: false,
  });
  const topic = "device/" + p.serial;
  let status: Report = { state: "offline" };
  let last = -Infinity;
  let startingUntil = 0;
  let jobToken = NodeCrypto.randomUUID();
  let task = "";
  let problem: ConnectionProblem | undefined;

  let pending: ((data: Record<string, unknown>) => void) | undefined;
  client.on("error", (error) => {
    problem = connectionProblem(error);
  });
  client.on("close", () => {
    status = { state: "offline" };
    jobToken = NodeCrypto.randomUUID();
  });
  client.on("connect", () => {
    problem = undefined;
    client.subscribe(topic + "/report", (err) => {
      if (!err)
        client.publish(
          topic + "/request",
          JSON.stringify({ pushing: { command: "pushall", sequence_id: "0" } }),
        );
    });
  });
  client.on("message", (_, bytes) => {
    try {
      const data: unknown = JSON.parse(bytes.toString());
      if (!isRecord(data) || !isRecord(data.print)) return;
      pending?.(data.print);
      const next = report(status, data);
      const nextTask = String(data.print.subtask_id ?? task);
      if (nextTask !== task || next.job !== status.job || next.state !== status.state)
        jobToken = NodeCrypto.randomUUID();
      task = nextTask;
      status = next;
      if (["running", "prepare", "pause"].includes(status.state)) startingUntil = 0;
      if (data.print.gcode_state || data.print.nozzle_temper !== undefined)
        last = performance.now();
    } catch {
      /* Ignore malformed reports. */
    }
  });
  const current = (): Report =>
    performance.now() - last > 90000
      ? { state: "offline" }
      : performance.now() < startingUntil
        ? { state: "prepare" }
        : status;
  return {
    current,
    /** False until the printer's first report since connecting; until then `current` is a guess. */
    heard: () => last !== -Infinity,
    /** Why the last connection attempt failed, until one succeeds. */
    problem: () => problem,
    token: () => jobToken,
    close: () => client.end(true),
    async send(command: { command: string }) {
      if (pending || !client.connected) throw Error();
      if (command.command === "project_file") startingUntil = performance.now() + 60000;
      const sequence_id = String(NodeCrypto.randomInt(1, 2147483647));
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = NodeTimers.setTimeout(() => reject(Error()), 12000);
          pending = (data) => {
            if (data.command !== command.command || String(data.sequence_id) !== sequence_id)
              return;
            NodeTimers.clearTimeout(timer);
            if (String(data.result).toLowerCase() === "success") resolve();
            else reject(Error());
          };
          client.publish(
            topic + "/request",
            JSON.stringify({ print: { ...command, sequence_id } }),
            (err) => {
              if (err) {
                NodeTimers.clearTimeout(timer);
                reject(Error());
              }
            },
          );
        });
      } finally {
        pending = undefined;
      }
    },
  };
}
