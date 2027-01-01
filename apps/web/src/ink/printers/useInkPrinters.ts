import { useEffect, useState } from "react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { requestConfirmDialog } from "../../confirmDialog";
import { inkFetch } from "../inkApi";

const models = [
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
const prusaModels = ["Prusa MINI", "Prusa MK4S", "Prusa CORE One"] as const;
/** Klipper printers, reached through Moonraker. Ink Build slices only for the Vorons. */
const klipperModels = ["Voron Trident 300", "Voron 2.4 350", "Klipper"] as const;
export const printerModels = [...models, ...prusaModels, ...klipperModels] as const;
/** Whether a model connects over PrusaLink. */
export const isPrusa = (model: string) => prusaModels.some((m) => m === model);
/** Whether a model connects over Moonraker. */
export const isKlipper = (model: string) => klipperModels.some((m) => m === model);
/** A loaded spool, as the server reports it. */
export interface Spool {
  /** As the printer's screen names it: A1–D4, HT-A, Ext. */
  slot: string;
  /** AMS unit: 0–3, 128+ for an AMS HT, 254 or above for an external holder. */
  ams: number;
  tray: number;
  material: string;
  name?: string;
  /** `#rrggbbaa`, more than one for a multicolor spool. */
  colors: string[];
  remain?: number;
}
export interface Printer {
  id: string;
  model: (typeof printerModels)[number];
  name: string;
  /** Bambu's words for the state, `attention` for one waiting at its screen, or `connecting` before a new connection has heard from the printer. */
  state: string;
  /** Why an offline printer cannot be reached, where Ink Build can tell. */
  problem?: "access" | "certificate" | "unreachable";
  /** Why the printer bridge will start nothing, though the printer looks ready. */
  hold?: string;
  job?: string;
  jobToken?: string;
  preview?: string;
  mc_percent?: number;
  mc_remaining_time?: number;
  layer_num?: number;
  total_layer_num?: number;
  nozzle_temper?: number;
  nozzle_target_temper?: number;
  bed_temper?: number;
  bed_target_temper?: number;
  /** Only from machines with a chamber sensor. */
  chamber_temper?: number;
  /** Klipper itself is down, rather than a print having failed. */
  klipper?: "down";
  /** The command that levels a Klipper gantry which has lost its level. */
  needsLevel?: string;
  /** The config section of a Klipper gantry that does not say whether it is level. */
  levelUnknown?: string;
  /** Klipper is still paused, whatever its print state says. */
  stillPaused?: boolean;
  /** Minutes since the print began, where the printer says. */
  elapsed_time?: number;
  /** Both nozzles of a dual-nozzle machine; 1 is the left, 0 the right. */
  nozzles?: Array<{ id: number; temp: number; target: number }>;
  spools?: Spool[];
  /** Whether a print may name the AMS slot it feeds from. */
  spoolPick?: boolean;
  /** The spool feeding now: AMS slot as unit × 4 + slot, AMS HT and holders by unit id. */
  tray_now?: number;
  /** A print a bot sliced for this printer. It starts only when someone confirms Start print. */
  prepared?: {
    token: string;
    file: string;
    material: string;
    minutes: number | null;
    grams: number | null;
    preview?: string;
    /** The command the file levels the gantry with before it moves. */
    levels?: string;
  };
}
export type Host = EnvironmentId | null;
/** A failed request: its status and, for a refusal, the server's plain reason. */
export interface RequestError extends Error {
  status?: number;
  /** Why the server refused, in words fit to show as they are. */
  reason?: string;
  /** The slicer's own lines, for a tooltip rather than the page. */
  detail?: string;
}
/** Printing, paused or about to start: a job owns the machine. */
export const busyStates = ["running", "pause", "attention", "prepare"];
/**
 * Asks in the app's own dialog (title, then detail on the next line), or the browser's where no
 * dialog host is mounted. Physical actions always go through here first.
 */
export async function ask(message: string, destructive = false) {
  return (
    (await (requestConfirmDialog(message, {
      variant: destructive ? "destructive" : "default",
    }) ?? Promise.resolve(window.confirm(message)))) === true
  );
}
export async function request(
  host: Host,
  action: string,
  body: Record<string, unknown> = {},
  signal?: AbortSignal,
) {
  const result = await inkFetch({ environmentId: host }, "/api/ink/printers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, action }),
    ...(signal ? { signal } : {}),
  });
  if (!result.ok) {
    const reply = (await result.json().catch(() => null)) as Record<string, unknown> | null;
    throw Object.assign(Error(), {
      status: result.status,
      ...(typeof reply?.message === "string" ? { reason: reply.message } : {}),
      ...(typeof reply?.detail === "string" ? { detail: reply.detail } : {}),
    });
  }
  return result;
}
export interface Fleet {
  printers: Printer[];
  importable: boolean;
  /** Why this machine can reach no printer at all. */
  notice?: string;
  ink: boolean;
  studio: boolean;
}
export function useInkPrinters(host: Host) {
  const [data, setData] = useState<Fleet>();
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep one polling connection per visible printer surface.
  useEffect(() => {
    const control = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await request(host, "list", { version }, control.signal);
        const value = (await response.json()) as Fleet;
        if (!control.signal.aborted) {
          setData(value);
          setFailed(false);
        }
      } catch {
        if (!control.signal.aborted) setFailed(true);
      }
      if (!control.signal.aborted) timer = setTimeout(() => void poll(), 4000);
    }
    void poll();
    return () => {
      control.abort();
      clearTimeout(timer);
    };
  }, [host, version]);
  return { data, failed, reload };
}
