import { useGT } from "gt-react";
import {
  BoxIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  DownloadIcon,
  LayersIcon,
  PauseIcon,
  PlayIcon,
  PrinterIcon,
  RadioIcon,
  ScanLineIcon,
  SendIcon,
  SquareIcon,
  ThermometerIcon,
  TriangleAlertIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/ui/button";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { INK_INSET_FOCUS_RING } from "../inkFocus";
import { sameInkApiTarget, type InkApiTarget } from "../inkApi";
import { isInkBuildReady } from "../inkEvidence.logic";
import { printTargetOf } from "../inkProcurement.facts";
import type { PrintPart } from "../inkProcurement.types";
import { useInkProcurementStore } from "../useInkProcurement";
import { engineModelName } from "../viewer/stageActions";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { useViewerPanel } from "../viewer/useViewerEscape";
import { useInkViewerStore } from "../viewer/viewerStore";
import {
  drivers,
  useInkPrint,
  usePrintQueue,
  usePrintRegistry,
  type Job,
  type Model,
  type Printer,
} from "./useInkPrint";

const machineNames: Record<string, string> = {
  prusa: "Prusa",
  coreone: "CORE One",
  mk4s: "MK4S",
  mini: "Prusa MINI",
  voron: "Voron 300",
  voron24: "Voron 350",
  x2d: "Bambu X2D",
  x1c: "Bambu X1C",
  a1: "Bambu A1",
  bambu: "Bambu",
};
const dimensions = (values: number[]) =>
  values.map((x) => Number(x.toFixed(2))).join(" × ") + " mm";
function duration(seconds: number) {
  const s = Math.round(seconds);
  return [
    s >= 3600 && Math.floor(s / 3600) + "h",
    s >= 60 && (Math.floor(s / 60) % 60) + "m",
    (s % 60) + "s",
  ]
    .filter(Boolean)
    .join(" ");
}

function Picker({
  label,
  options,
  value,
  change,
  disabled,
}: {
  label: string;
  options: Record<string, string>;
  value: string;
  change: (v: string) => void;
  disabled: boolean;
}) {
  return (
    <label className="relative block min-w-0">
      <span className="sr-only">{label}</span>
      <select
        className={cn(
          INK_INSET_FOCUS_RING,
          "h-8 w-full cursor-pointer appearance-none truncate rounded-lg border border-input bg-background/70 ps-2.5 pe-6 text-xs font-medium disabled:opacity-60",
        )}
        value={value}
        disabled={disabled}
        onChange={(e) => change(e.currentTarget.value)}
      >
        {Object.entries(options).map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
      <ChevronDownIcon
        aria-hidden
        className="pointer-events-none absolute top-2.5 end-2 size-3 text-muted-foreground"
      />
    </label>
  );
}

function risks(counts: Record<string, number>, warnings: string[]) {
  return [
    ...Object.entries(counts)
      .filter(([, n]) => n > 0)
      .map(([name, n]) => n + " " + name.replaceAll("_", " ")),
    ...warnings,
  ].join(" · ");
}

function Queue({
  target,
  printer,
  refresh,
}: {
  target: InkApiTarget | null;
  printer: Printer;
  refresh: number;
}) {
  const gt = useGT();
  const { status, jobs, updating, control, error } = usePrintQueue(target, printer.id, refresh);
  const active = jobs.find((job) => job.id === status?.job);
  const free = !!status && ["idle", "finished", "cancelled"].includes(status.state);
  // Waiting for someone at the printer's own screen: it can be canceled from here, not resumed.
  const waiting = status?.state === "attention";
  const live = waiting || status?.state === "printing" || status?.state === "paused";
  const paused = status?.state === "paused";
  const pct = status?.progress_pct;
  const temp = (value?: number | null) => (value == null ? "–" : Number(value.toFixed(1)) + " °C");
  function confirm(action: Parameters<typeof control>[0], job: Job) {
    const title = {
      start: gt`Start`,
      pause: gt`Pause`,
      resume: gt`Resume`,
      cancel: gt`Cancel`,
      upload: gt`Upload`,
    }[action];
    const info = [
      title + " " + job.part_name + " · " + printer.id + "?",
      job.id + " · " + job.machine + " · " + job.material,
    ];
    if (action === "start")
      info.push(
        duration(job.summary.estimated_time_s) +
          " · " +
          job.summary.filament_mass_g.toFixed(2) +
          " g",
        risks(job.risk_counts, job.warnings),
        gt`Confirm the bed is clear and the plate, 0.4 mm nozzle and filament match. This starts the physical printer.`,
      );
    if (action === "upload") info.push(gt`This transfers the file and leaves the printer idle.`);
    if (action === "cancel") info.push(gt`This stops the print. You cannot resume it.`);
    void control(action, job, info.filter(Boolean).join("\n"));
  }
  return (
    <div className="space-y-2 tabular-nums">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              live || free ? "bg-success" : "bg-muted-foreground",
            )}
          />
          <span className="capitalize">
            {waiting ? gt`Needs attention` : (status?.state ?? gt`Connecting…`)}
          </span>
          {active && live && (
            <span className="truncate text-muted-foreground">{active.part_name}</span>
          )}
        </span>
        {pct != null && live && <strong>{Number(pct.toFixed(1))}%</strong>}
      </div>
      {live && (
        <div
          role="progressbar"
          aria-label={gt`Print progress`}
          aria-valuenow={pct ?? undefined}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          {pct != null && (
            <div
              className="h-full rounded-full bg-success transition-[width]"
              style={{ width: Math.max(0, Math.min(100, pct)) + "%" }}
            />
          )}
        </div>
      )}
      {status && status.state !== "unavailable" && (
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <ThermometerIcon aria-hidden className="size-3.5" />
          {gt`Nozzle`} <span className="mr-3 text-foreground">{temp(status.nozzle_c)}</span>
          {gt`Bed`} <span className="text-foreground">{temp(status.bed_c)}</span>
        </div>
      )}
      {active && live && (
        <div className="flex gap-2">
          {!waiting && (
            <Button
              className="flex-1"
              size="compact"
              variant="outline"
              disabled={updating}
              onClick={() => confirm(paused ? "resume" : "pause", active)}
            >
              {paused ? <PlayIcon /> : <PauseIcon />}
              {paused ? gt`Resume` : gt`Pause`}
            </Button>
          )}
          <Button
            className="flex-1"
            size="compact"
            variant="ghost-destructive"
            disabled={updating}
            onClick={() => confirm("cancel", active)}
          >
            <SquareIcon />
            {gt`Cancel`}
          </Button>
        </div>
      )}
      {jobs.map((job, i) =>
        job === active && live ? null : (
          <div key={job.id} className="flex items-center gap-2 border-t border-border/60 pt-2">
            <span className="min-w-0 flex-1 truncate" aria-label={job.part_name + " · " + job.id}>
              {job.part_name}
            </span>
            <span className="text-muted-foreground">{job.state}</span>
            {job.state === "queued" && (
              <Button
                variant="outline"
                size="compact"
                disabled={updating}
                onClick={() => confirm("upload", job)}
              >
                <UploadIcon />
                {gt`Upload`}
              </Button>
            )}
            {i === 0 && job.state === "uploaded" && (
              <Button
                size="compact"
                disabled={updating || !free}
                onClick={() => confirm("start", job)}
              >
                <PlayIcon />
                {gt`Start`}
              </Button>
            )}
          </div>
        ),
      )}
      {error && (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      )}
    </div>
  );
}

export function slicerMaterial(body: PrintPart): string | undefined {
  const material = body.material?.trim().toLowerCase();
  return material && ["pla", "petg", "abs"].includes(material) ? material : undefined;
}

interface PrintProps {
  model: Model;
  name: string;
  open: boolean;
  target: InkApiTarget | null;
}

type SlicerModel = Pick<PrintProps, "name" | "model"> & { activeBody: string | null };

function PrintPanelContents({
  open,
  target,
  slicer,
}: Pick<PrintProps, "open" | "target"> & {
  slicer: SlicerModel | null;
}) {
  // A running print belongs to the printer, even when there is no model to slice.
  const registry = usePrintRegistry(target);
  return (
    <>
      {slicer && (
        <ModelSlicer
          {...slicer}
          key={JSON.stringify([
            slicer.model.instanceId,
            slicer.model.revision,
            slicer.model.model,
            slicer.activeBody,
          ])}
          open={open}
          target={target}
          registry={registry}
        />
      )}
      <PrinterControls open={open} target={target} registry={registry} />
    </>
  );
}

function ModelSlicer({
  activeBody,
  registry,
  ...props
}: PrintProps & { activeBody: string | null; registry: ReturnType<typeof usePrintRegistry> }) {
  const gt = useGT();
  const [selected, setSelected] = useState<string>();
  const bom = useInkProcurementStore((s) =>
    sameInkApiTarget(s.target, props.target) && s.revision === props.model.revision ? s.bom : null,
  );
  if (bom?.status !== "ready")
    return (
      <p role="status" className="px-4 pb-3">
        {bom?.status === "error" || bom?.status === "unavailable"
          ? gt`Couldn’t load parts for this model.`
          : gt`Waiting for parts from the current model.`}
      </p>
    );
  const bodies = bom.value.print_3d;
  const byTarget = new Map<string, PrintPart | null>();
  let activeTarget: string | undefined;
  let matched = false;
  for (const body of bodies) {
    const target = printTargetOf(body);
    if (target) byTarget.set(target, byTarget.has(target) ? null : body);
    // The viewer may show any placement. Only its unique row can choose the print target.
    if (
      activeBody &&
      (target === activeBody ||
        (Array.isArray(body.instance_paths) && body.instance_paths.includes(activeBody)))
    ) {
      activeTarget = matched ? undefined : target;
      matched = true;
    }
  }
  const assembly = bom.value.total_placed_instances > 1 || bodies.length > 1;
  const selectable = !activeBody && assembly && bodies.length > 0;
  // Skip mirror-only and ambiguous rows when opening an assembly. An explicit
  // selection that disappears must never silently switch to a different part.
  const choices = Array.from(byTarget.keys()).filter((id) => byTarget.get(id));
  const target = activeBody ? activeTarget : (selected ?? (bodies.length ? choices[0] : ""));
  const body = target ? byTarget.get(target) : undefined;
  const missing = target !== "" && !body;
  const picker = (disabled: boolean) => (
    <Picker
      label={gt`Part`}
      value={missing ? ":missing" : target || ""}
      options={{
        ...(missing ? { ":missing": gt`Unavailable part` } : {}),
        ...Object.fromEntries(choices.map((id) => [id, id])),
        "": gt`Whole model`,
      }}
      disabled={disabled}
      change={setSelected}
    />
  );
  const material = body ? slicerMaterial(body) : undefined;
  if (missing || (body && !material))
    return (
      <div className="space-y-2 px-4 pb-3">
        {selectable && picker(false)}
        <p role="status">
          {body && !material
            ? gt`Ink Slicer requires PLA, PETG or ABS for this part.`
            : gt`This part has no unique printable body in the model.`}
        </p>
      </div>
    );
  // An exact viewer target is already passed to the slicer by the host.
  const part = (selectable || activeBody) && target !== activeBody ? target : undefined;
  return (
    <PrintContents
      {...props}
      key={JSON.stringify([part, material, registry.printer?.id])}
      registry={registry}
      initialMaterial={material}
      model={part ? { ...props.model, part } : props.model}
      {...(selectable ? { picker } : {})}
    />
  );
}

export function PrintContents({
  model,
  name,
  registry,
  target,
  initialMaterial,
  picker,
}: PrintProps & {
  initialMaterial: string | undefined;
  registry?: ReturnType<typeof usePrintRegistry>;
  picker?: (disabled: boolean) => ReactNode;
}) {
  const gt = useGT();
  const embedded = !registry;
  const printer = registry?.printer;
  const print = useInkPrint(target, model, {
    initialMaterial,
    printer,
    refreshQueue: registry?.refreshQueue,
  });
  const { fit, slice, busy, configure } = print;
  const summary = slice?.summary;
  const warning = slice && risks(slice.risks, slice.warnings);
  return (
    <div
      className={cn(
        "@container/print space-y-3",
        !embedded ? "px-4 pb-3" : "rounded-xl border border-border/60 bg-card/40 p-3",
      )}
    >
      <div className="flex items-center gap-2.5">
        <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted/60">
          {!embedded ? (
            <BoxIcon aria-hidden className="size-5 text-muted-foreground" />
          ) : (
            <PrinterIcon aria-hidden className="size-5 text-muted-foreground" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          {picker ? picker(!!busy) : <p className="truncate text-sm font-medium">{name}</p>}
          <p role="status" className="text-muted-foreground tabular-nums">
            {fit ? dimensions(fit.part_mm) : print.fitError || gt`Checking fit…`}
          </p>
        </div>
        {fit && (
          <span
            className={cn(
              "flex items-center gap-1 rounded-full px-2 py-1 text-2xs font-medium",
              fit.bed_fit
                ? "bg-success/10 text-success-foreground"
                : "bg-warning/10 text-warning-foreground",
            )}
            aria-description={dimensions(fit.bed_mm)}
          >
            {fit.bed_fit ? (
              <CheckCircle2Icon className="size-3.5" />
            ) : (
              <TriangleAlertIcon className="size-3.5" />
            )}
            {fit.bed_fit ? gt`Fits bed` : gt`Exceeds bed`}
          </span>
        )}
      </div>
      {!fit?.bed_fit && fit && (
        <p className="text-warning-foreground">
          {gt`Build volume`} · {dimensions(fit.bed_mm)}
        </p>
      )}
      <div className="grid grid-cols-2 gap-1.5 @min-[19rem]/print:grid-cols-[1.3fr_.88fr_1.08fr] @max-[19rem]/print:[&>label:first-child]:col-span-2">
        <Picker
          label={gt`Machine`}
          value={print.machine}
          options={machineNames}
          disabled={!!busy}
          change={(machine) => configure({ machine })}
        />
        <Picker
          label={gt`Material`}
          value={print.material}
          options={{ pla: "PLA", petg: "PETG", abs: "ABS" }}
          disabled={!!busy}
          change={(material) => configure({ material })}
        />
        <Picker
          label={gt`Profile`}
          value={print.intent}
          options={{
            everyday: gt`Everyday`,
            draft: gt`Draft`,
            fine: gt`Fine`,
            strong: gt`Strong`,
          }}
          disabled={!!busy}
          change={(intent) => configure({ intent })}
        />
      </div>
      {summary && (
        <dl className="flex flex-wrap justify-between gap-2 tabular-nums">
          {[
            [gt`Motion time`, duration(summary.estimated_time_s)],
            [gt`Filament`, (summary.filament_length_mm / 1000).toFixed(2) + " m"],
            [gt`Mass`, summary.filament_mass_g.toFixed(2) + " g"],
            [gt`Layers`, summary.layer_count],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-2xs text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {warning && <p className="text-warning-foreground">{warning}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          className="flex-1"
          variant={slice ? "outline" : "default"}
          disabled={!fit?.bed_fit || !!busy}
          onClick={print.runSlice}
        >
          <LayersIcon />
          {busy === "slice" ? gt`Slicing…` : gt`Slice`}
        </Button>
        {slice && (
          <Button
            size="sm"
            className="flex-1"
            variant="outline"
            disabled={!!busy}
            onClick={print.download}
          >
            <DownloadIcon />
            {slice.filename.endsWith(".3mf") ? gt`Download 3MF` : gt`Download G-code`}
          </Button>
        )}
      </div>
      {print.error && (
        <p role="alert" className="text-destructive-foreground">
          {print.error}
        </p>
      )}
      {printer &&
        slice &&
        (!slice.wholeModel ? (
          <p>{gt`Open the whole model to queue it.`}</p>
        ) : print.matches ? (
          <Button size="sm" className="w-full" disabled={print.sent || !!busy} onClick={print.send}>
            {print.sent ? <CheckCircle2Icon /> : <SendIcon />}
            {print.sent ? gt`Queued` : busy === "submit" ? gt`Verifying…` : gt`Send to queue`}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="w-full"
            onClick={() =>
              configure({
                machine: printer.machine,
                material: printer.material,
                intent: "everyday",
              })
            }
            disabled={!!busy}
          >
            {gt`Use printer settings`} · {printer.material.toUpperCase()} · {gt`Everyday`}
          </Button>
        ))}
    </div>
  );
}

function PrinterControls({
  open,
  target,
  registry,
}: Pick<PrintProps, "open" | "target"> & { registry: ReturnType<typeof usePrintRegistry> }) {
  const gt = useGT();
  const [setup, setSetup] = useState(false);
  const { printers, printer, discovered } = registry;
  return (
    <div className="space-y-2.5 border-t border-border bg-muted/20 px-4 pt-2.5 pb-4">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">{gt`Printers & queue`}</h3>
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={registry.scanning}
          onClick={registry.scan}
        >
          <ScanLineIcon />
          {registry.scanning ? gt`Scanning…` : gt`Scan`}
        </Button>
      </div>
      {registry.serviceError && (
        <p role="status" className="text-muted-foreground">
          {registry.serviceError}
        </p>
      )}
      {printers?.length ? (
        <Picker
          label={gt`Printer`}
          disabled={registry.scanning}
          value={printer?.id ?? ""}
          options={{
            "": gt`Choose a printer`,
            ...Object.fromEntries(
              printers.map((p) => [
                p.id,
                p.id + " · " + drivers[p.driver] + " · " + machineNames[p.machine],
              ]),
            ),
          }}
          change={registry.choose}
        />
      ) : (
        !registry.serviceError && (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-3 py-5 text-muted-foreground">
            <RadioIcon aria-hidden className="size-6" />
            <p>
              {!printers
                ? gt`Checking printers…`
                : discovered.length
                  ? gt`No registered printers`
                  : gt`No printers found on this network`}
            </p>
            <Button
              size="compact"
              variant="outline"
              onClick={() => setSetup(!setup)}
              aria-expanded={setup}
            >{gt`Add printer`}</Button>
          </div>
        )
      )}
      {discovered.map((ad) => (
        <p key={ad.driver + ad.host + ad.port} className="break-all">
          {drivers[ad.driver]} · {ad.host}:{ad.port}
        </p>
      ))}
      {(setup || discovered.length > 0 || registry.serviceError) && (
        <p className="text-muted-foreground">
          {gt`Verify the address, add the printer to the local service’s printers.json and restart the service. Bambu LAN requires manual pairing. Scan again to refresh.`}{" "}
          {gt`Or connect a Bambu, Prusa or Klipper printer in the Printers panel to print without this service.`}
        </p>
      )}
      {printer && open && (
        <Queue key={printer.id} printer={printer} refresh={registry.refresh} target={target} />
      )}
    </div>
  );
}

export function InkPrintPanel({ queueOnly = false }: { readonly queueOnly?: boolean }) {
  const gt = useGT();
  const target = useInkViewerStore((s) => s.activeTarget);
  const state = useInkViewerStore((s) =>
    queueOnly || s.openingModelPath || !isInkBuildReady(s.engineState) ? null : s.engineState,
  );
  const [open, setOpen] = useState<boolean>();
  const trigger = useRef<HTMLButtonElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const close = useStableCallback(() => {
    setOpen(false);
    trigger.current?.focus();
  });
  useViewerPanel(!!open, close);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus into the popover as it opens
  useEffect(() => {
    if (open) dismiss.current?.focus();
  }, [open]);
  const slicer =
    state?.fileAbs && state.bundleRevision != null
      ? {
          name: state.target || engineModelName(state) || state.fileAbs,
          activeBody: state.target && state.target !== "root" ? state.target : null,
          model: {
            model: state.fileAbs,
            revision: state.bundleRevision,
            instanceId: state.instanceId ?? null,
          },
        }
      : null;
  const printLabel = slicer ? gt`Print` : gt`Print queue`;

  return (
    <Popover
      open={!!open}
      onOpenChange={(next, details) => {
        if (details.reason === "escape-key") close();
        else setOpen(next);
      }}
    >
      <PopoverTrigger ref={trigger} render={<Button size="sm" variant="ghost" />}>
        <PrinterIcon className="size-4" />
        {printLabel}
      </PopoverTrigger>
      {open !== undefined && (
        <PopoverPopup
          align="end"
          keepMounted
          padding="none"
          width="lg"
          aria-label={printLabel}
          data-ink-viewer-panel=""
          className="max-h-(--available-height) overflow-y-auto overscroll-contain wrap-anywhere"
        >
          <div className="text-xs">
            <header className="flex items-center justify-between px-4 py-2.5">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <PrinterIcon className="size-4" />
                {printLabel}
              </h2>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Close print panel`}
                onClick={close}
                ref={dismiss}
              >
                <XIcon />
              </Button>
            </header>
            <PrintPanelContents
              key={JSON.stringify(target)}
              open={open}
              target={target}
              slicer={slicer}
            />
          </div>
        </PopoverPopup>
      )}
    </Popover>
  );
}
