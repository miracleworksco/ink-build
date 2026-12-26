import { useEffect, useState } from "react";
import { downloadBlob } from "../../components/media/mediaContent";
import { formatInkError, inkFetch, openInkEventsStream, type InkApiTarget } from "../inkApi";
import { ask } from "../printers/useInkPrinters";

export const drivers = {
  moonraker: "Moonraker",
  octoprint: "OctoPrint",
  prusalink: "PrusaLink",
  bambu: "Bambu LAN",
};
export interface Printer {
  id: string;
  driver: keyof typeof drivers;
  machine: string;
  material: string;
}
interface Advert {
  driver: keyof typeof drivers;
  host: string;
  port: number;
}
interface Fit {
  bed_fit: boolean;
  part_mm: number[];
  bed_mm: number[];
}
interface Summary {
  estimated_time_s: number;
  filament_length_mm: number;
  filament_mass_g: number;
  layer_count: number;
}
interface Slice {
  id: string;
  filename: string;
  summary: Summary;
  risks: Record<string, number>;
  warnings: string[];
  wholeModel: boolean;
}
export interface Job {
  id: string;
  state: string;
  part_name: string;
  machine: string;
  material: string;
  summary: Summary;
  warnings: string[];
  risk_counts: Record<string, number>;
}
interface Telemetry {
  state: string;
  progress_pct?: number | null;
  bed_c?: number | null;
  nozzle_c?: number | null;
  job?: string;
}
export interface Model {
  model: string;
  revision: number;
  instanceId: string | null;
  part?: string;
}
type Action = "upload" | "start" | "pause" | "resume" | "cancel";
const base = "/api/ink/print/";

async function post<T>(
  target: InkApiTarget | null,
  action: string,
  args: object,
  signal?: AbortSignal,
): Promise<T> {
  const response = await inkFetch(target, base + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
    ...(signal ? { signal } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Print request failed.");
  return data;
}

export function usePrintRegistry(target: InkApiTarget | null) {
  const [printers, setPrinters] = useState<Printer[]>();
  const [discovered, setDiscovered] = useState<Advert[]>([]);
  const [serviceError, setServiceError] = useState("");
  const [scan, setScan] = useState(0);
  const [scanning, setScanning] = useState(false);
  const [printerId, setPrinterId] = useState("");
  const [refresh, setRefresh] = useState(0);
  const printer = printers?.find((p) => p.id === printerId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the local registry on open. Only Scan requests LAN discovery.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const registered = await post<Printer[]>(target, "printers", {}, signal);
        if (signal.aborted) return;
        setPrinters(registered);
        setServiceError("");
        if (scan) {
          const found = await post<Advert[]>(target, "discover", {}, signal);
          if (!signal.aborted) setDiscovered(found);
        }
      } catch (cause) {
        if (!signal.aborted) setServiceError(formatInkError(cause));
      }
      if (!signal.aborted) setScanning(false);
    }
    void load();
    return () => controller.abort();
  }, [target, scan]);

  return {
    refresh,
    refreshQueue: () => setRefresh((n) => n + 1),
    printers,
    printer,
    choose: setPrinterId,
    discovered,
    serviceError,
    scanning,
    scan: () => {
      setScanning(true);
      setDiscovered([]);
      setScan((v) => v + 1);
    },
  };
}

export function useInkPrint(
  target: InkApiTarget | null,
  model: Model,
  {
    initialMaterial,
    printer,
    refreshQueue,
  }: {
    initialMaterial: string | undefined;
    printer: Printer | undefined;
    refreshQueue: (() => void) | undefined;
  },
) {
  const [machine, setMachine] = useState(printer?.machine ?? "prusa");
  const [material, setMaterial] = useState(initialMaterial ?? printer?.material ?? "pla");
  const [intent, setIntent] = useState("everyday");
  const part = model.part;
  const [fit, setFit] = useState<Fit>();
  const [fitError, setFitError] = useState("");
  const [slice, setSlice] = useState<Slice>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const { revision, instanceId, model: file } = model;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A new machine needs a new volume check even for the same model.
  useEffect(() => {
    const controller = new AbortController();
    void post<Fit>(
      target,
      part === undefined ? "fit" : "fit-part",
      { model: file, revision, instanceId, machine, part },
      controller.signal,
    ).then(
      (answer) => {
        if (!controller.signal.aborted) setFit(answer);
      },
      (cause) => {
        if (!controller.signal.aborted) setFitError(formatInkError(cause));
      },
    );
    return () => controller.abort();
  }, [target, file, revision, instanceId, machine, part]);

  function configure(next: { machine?: string; material?: string; intent?: string }) {
    if (next.machine) setMachine(next.machine);
    if (next.machine && next.machine !== machine) {
      setFit(undefined);
      setFitError("");
    }
    if (next.material) setMaterial(next.material);
    if (next.intent) setIntent(next.intent);
    setSlice(undefined);
    setError("");
    setSent(false);
  }
  async function perform(name: string, run: () => Promise<void>) {
    setBusy(name);
    setError("");
    try {
      await run();
    } catch (cause) {
      setError(formatInkError(cause));
    }
    if (name === "submit") refreshQueue?.();
    setBusy("");
  }
  const matches =
    printer &&
    printer.machine === machine &&
    printer.material === material &&
    intent === "everyday";
  return {
    machine,
    material,
    intent,
    configure,
    fit,
    fitError,
    slice,
    error,
    busy,
    sent,
    matches,
    runSlice: () =>
      perform("slice", async () => {
        setSlice(undefined);
        setSent(false);
        setSlice(
          await post<Slice>(target, part === undefined ? "slice" : "slice-part", {
            ...model,
            machine,
            material,
            intent,
          }),
        );
      }),
    download: () =>
      perform("download", async () => {
        if (!slice) return;
        const response = await inkFetch(
          target,
          base + "download?id=" + encodeURIComponent(slice.id),
        );
        if (!response.ok) throw Error("Download expired. Slice again.");
        downloadBlob(await response.blob(), slice.filename);
      }),
    send: () =>
      perform("submit", async () => {
        if (!matches || !printer || !slice?.wholeModel || part !== undefined) return;
        await post(target, "submit", { ...model, id: slice.id, printer: printer.id });
        setSent(true);
      }),
  };
}

export function usePrintQueue(target: InkApiTarget | null, printer: string, refresh: number) {
  const [status, setStatus] = useState<Telemetry>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [queueError, setQueueError] = useState("");
  const [actionError, setActionError] = useState("");
  const [updating, setUpdating] = useState(false);
  const [version, setVersion] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the service reconciling jobs, clearing readings on disconnect or a missed heartbeat.
  useEffect(() => {
    let stale: ReturnType<typeof setTimeout>;
    const lost = () => setStatus({ state: "unavailable" });
    const stream = openInkEventsStream(
      target,
      {
        onMessage: ({ data }) => {
          clearTimeout(stale);
          const reading: Telemetry = JSON.parse(data);
          setStatus(reading);
          stale = setTimeout(lost, 12000);
        },
        onError: lost,
      },
      base + "events?printer=" + encodeURIComponent(printer),
    );
    return () => {
      clearTimeout(stale);
      stream.close();
    };
  }, [target, printer]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reconcile our queue with status transitions and submissions from other clients.
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const queue = await post<Job[]>(target, "queue", { printer }, controller.signal);
        if (controller.signal.aborted) return;
        setJobs(
          queue.filter((job) =>
            ["queued", "uploaded", "submitted", "printing", "paused"].includes(job.state),
          ),
        );
        setQueueError("");
      } catch (cause) {
        if (!controller.signal.aborted) setQueueError(formatInkError(cause));
      }
      if (!controller.signal.aborted) timer = setTimeout(read, 15000);
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Job transitions and completed writes invalidate the read even when the printer stays the same.
  }, [target, printer, status?.job, status?.state, refresh, version]);

  async function control(action: Action, job: Job, message: string) {
    setUpdating(true);
    setActionError("");
    try {
      if (await ask(message, action === "cancel")) {
        await post(target, action, { printer, job: job.id, confirm: true });
      }
    } catch (cause) {
      setActionError(formatInkError(cause) + " Check the printer before retrying.");
    }
    setVersion((v) => v + 1);
    setUpdating(false);
  }
  return { status, jobs, updating, control, error: actionError || queueError };
}
