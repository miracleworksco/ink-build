import { useGT } from "gt-react";
import { DownloadIcon, PrinterIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import type { InkPartDetailPart } from "../InkPartDetail";
import { sameInkApiTarget } from "../inkApi";
import { isInkBuildReady } from "../inkEvidence.logic";
import { PrintContents, slicerMaterial } from "../print/InkPrintPanel";
import { printTargetOf } from "../inkProcurement.facts";
import { engineBundleKey } from "../viewer/types";
import { useInkViewerStore } from "../viewer/viewerStore";
import type { OrderLine } from "../inkProcurement.logic";
import { useInkProcurementStore } from "../useInkProcurement";
import { downloadBlob } from "../../components/media/mediaContent";
import { useStartHold } from "./InkPrinterCard";
import { spoolCheck, SpoolPicker, useSpoolChoice } from "./InkPrinterSpools";
import { SELECT } from "./printerStyles";
import {
  ask,
  isKlipper,
  isPrusa,
  request,
  type Host,
  type RequestError,
  useInkPrinters,
} from "./useInkPrinters";

/**
 * Tells the server which parts this project has, so bots can find checklist parts by name and
 * count progress. Sent once the parts list settles and again whenever it changes.
 */
export function useChecklistParts(
  host: Host,
  projectId: string | null | undefined,
  lines: readonly OrderLine[] | null,
) {
  const parts =
    lines && projectId
      ? JSON.stringify(
          lines.slice(0, 2000).map((line) => ({
            key: line.partId,
            name: line.name,
            vendor: line.vendor,
            quantity: line.quantity,
            printable: line.source === "print",
          })),
        )
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirror the settled parts list to the server's checklist once per change.
  useEffect(() => {
    if (parts === null || !projectId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void request(
        host,
        "checklist-parts",
        { projectId, parts: JSON.parse(parts) as unknown },
        controller.signal,
      ).catch(() => {});
    }, 500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [host, projectId, parts]);
}

interface Context {
  host: Host;
  projectId: string;
  part: string;
}
export function PartBuild({ part }: { part: InkPartDetailPart }) {
  const target = useInkProcurementStore((state) => state.target);
  if (!target?.projectId) return null;
  const key = part.partId || JSON.stringify([part.source, part.vendor, part.partNumber, part.name]);
  return (
    <Checklist
      key={JSON.stringify([target, key])}
      host={target.environmentId ?? null}
      projectId={target.projectId}
      part={key}
      printable={part.source === "print"}
      partSlicer={part.source === "print" ? <PartSlicer part={part} /> : null}
    />
  );
}

function PartSlicer({ part }: { part: InkPartDetailPart }) {
  const gt = useGT();
  const target = useInkProcurementStore((state) => state.target);
  const revision = useInkProcurementStore((s) => s.revision);
  const bom = useInkProcurementStore((s) => s.bom);
  const state = useInkViewerStore((s) =>
    !s.openingModelPath && sameInkApiTarget(s.activeTarget, target) ? s.engineState : null,
  );
  if (!state?.fileAbs || state.bundleRevision == null || !isInkBuildReady(state))
    return <p role="status">{gt`Open the model to slice this part.`}</p>;
  // The previous BOM stays visible while an edit rebuilds and the new BOM loads.
  if (revision !== state.bundleRevision || bom.status !== "ready")
    return <p role="status">{gt`Waiting for parts from the current model.`}</p>;
  const [body, duplicate] = bom.value.print_3d.filter(
    (entry) => printTargetOf(entry) === part.printTarget,
  );
  if (!part.printTarget || !body || duplicate)
    return <p role="status">{gt`This part has no unique printable body in the model.`}</p>;
  const material = slicerMaterial(body);
  if (!material)
    return <p role="status">{gt`Ink Slicer requires PLA, PETG or ABS for this part.`}</p>;
  return (
    <PrintContents
      key={JSON.stringify([engineBundleKey(state), state.fileAbs, part.printTarget, material])}
      name={gt`Ink Slicer`}
      open
      target={target}
      initialMaterial={material}
      model={{
        model: state.fileAbs,
        revision: state.bundleRevision,
        instanceId: state.instanceId ?? null,
        part: part.printTarget,
      }}
    />
  );
}

/**
 * Where this part is in the build. Nothing pressed means still to do; a printed part can be
 * ordered or printed, anything else ordered or on hand.
 */
export function Checklist({
  host,
  projectId,
  part,
  printable,
  partSlicer,
}: Context & { printable: boolean; partSlicer?: ReactNode }) {
  const gt = useGT();
  const [state, set] = useState("");
  const [busy, wait] = useState(true);
  const [error, fail] = useState(false);
  const [open, toggle] = useState(false);
  const [manual, setManual] = useState(false);
  const editing = useRef(false);
  // Bumped by every change made here, so a check that started before it cannot undo it.
  const generation = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow the project checklist, which bots also update, while this part is open.
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const started = generation.current;
      try {
        const response = await request(host, "checklist", { projectId, part }, controller.signal);
        const value = (await response.json()) as { state: string | null };
        if (!controller.signal.aborted && !editing.current && started === generation.current) {
          set(value.state ?? "");
          fail(false);
        }
      } catch {
        if (!controller.signal.aborted) fail(true);
      }
      if (controller.signal.aborted) return;
      wait(editing.current);
      timer = setTimeout(() => void poll(), 5000);
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [host, projectId, part]);
  async function update(next: string) {
    generation.current += 1;
    editing.current = true;
    wait(true);
    fail(false);
    try {
      await request(host, "checklist", { projectId, part, state: next || null });
      set(next);
    } catch {
      fail(true);
    }
    editing.current = false;
    wait(false);
  }
  const labels: Record<string, string> = {
    ordered: gt`Ordered`,
    printed: gt`Printed`,
    onHand: gt`On hand`,
  };
  const steps = printable ? ["ordered", "printed"] : ["ordered", "onHand"];
  if (state && !steps.includes(state)) steps.push(state);
  return (
    <div className="mt-3 space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          aria-label={gt`Build checklist`}
          variant="segmented"
          value={state ? [state] : []}
          disabled={busy}
          onValueChange={(next) => void update(next[0] ?? "")}
        >
          {steps.map((step) => (
            <Toggle key={step} value={step}>
              {labels[step] ?? step}
            </Toggle>
          ))}
        </ToggleGroup>
        {printable && (
          <Button
            size="compact"
            variant={open ? "secondary" : "ghost"}
            className="ms-auto"
            aria-expanded={open}
            onClick={() => toggle(!open)}
          >
            <PrinterIcon />
            {gt({ context: "verb, opens slicing and printing for a part" })`Print`}
            {!partSlicer && <Badge size="sm" variant="info">{gt`Beta`}</Badge>}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-destructive-foreground">
          {gt`Checklist unavailable`}
        </p>
      )}
      {open && (
        <>
          {partSlicer && !manual ? partSlicer : <Slice host={host} projectId={projectId} />}
          {partSlicer && (
            <Button size="compact" variant="ghost" onClick={() => setManual(!manual)}>
              {manual ? gt`Back to this part` : gt`Print a project file…`}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
interface Job {
  job: string;
  filename: string;
  preview?: string;
  printable: boolean;
  /** The command the file levels the gantry with before it moves. */
  levels?: string;
}
function Slice({ host, projectId }: Omit<Context, "part">) {
  const gt = useGT();
  const { data, failed } = useInkPrinters(host);
  const [file, choose] = useState("");
  const [material, setMaterial] = useState("pla");
  const [id, select] = useState("");
  const [job, ready] = useState<Job>();
  const [busy, wait] = useState(false);
  const [message, say] = useState("");
  const [detail, explain] = useState("");
  const printer = data?.printers.find((p) => p.id === id);
  const ink = file.toLowerCase().endsWith(".ink");
  // Only Ink Slicer slices for a material; Bambu Studio and OrcaSlicer use their own profile.
  const sliced = ink ? material : undefined;
  const { spool, missing, pick, request: picked } = useSpoolChoice(printer, sliced);
  const hold = useStartHold(printer, job?.levels);
  const reset = () => {
    ready(undefined);
    say("");
    explain("");
  };
  async function run(action: string) {
    if (
      action === "print" &&
      !(await ask(
        gt`Start printing ${{ file }} on ${{ printer: printer?.name }}?` +
          "\n" +
          spoolCheck(spool, sliced, gt),
      ))
    )
      return;
    wait(true);
    say("");
    explain("");
    try {
      const response = await request(host, action, {
        projectId,
        file,
        material,
        id,
        job: job?.job,
        confirm: action === "print",
        ...(action === "print" ? picked : {}),
      });
      if (action === "slice") ready((await response.json()) as Job);
      if (action === "print") {
        ready(undefined);
        say(gt`Print accepted`);
      }
      if (action === "download") {
        downloadBlob(await response.blob(), job?.filename ?? "");
      }
    } catch (error) {
      const { status, reason, detail } = error as RequestError;
      if (status === 401) {
        say(gt`You don’t have permission to control printers.`);
        wait(false);
        return;
      }
      // A changed spool sent nothing: keep the slice so another pick can start it.
      if (action === "print" && status === 422) {
        say(gt`The loaded spools changed. Nothing was sent.`);
        wait(false);
        return;
      }
      // The server's reason when it gave one; otherwise only what is known for sure.
      say(
        reason ??
          (action === "print"
            ? gt`Start unconfirmed. Check the printer.`
            : action === "download"
              ? gt`Download failed. Try again.`
              : gt`Check the project file and slicer settings.`),
      );
      explain(detail ?? "");
      // A failed download, or a print the server refused with its reason, keeps the slice to try
      // again. A 410 means this attempt already consumed the slice or it expired.
      const retryable = (action === "download" || (action === "print" && reason)) && status !== 410;
      if (!retryable) ready(undefined);
    }
    wait(false);
  }
  const panel = "space-y-2 rounded-xl border border-border/60 bg-card/40 p-2.5";
  // A missed poll keeps the form and its slice; polling carries on.
  if (failed && !data) return <p className={panel}>{gt`Couldn’t load printers. Retrying…`}</p>;
  if (!data) return null;
  if (!data.ink && !data.studio)
    return (
      <p className={panel + " text-muted-foreground"}>
        {gt`Install Ink Slicer, Bambu Studio or OrcaSlicer to slice this part.`}
      </p>
    );
  const idle = printer && (printer.state === "idle" || printer.state === "finish");
  return (
    <fieldset disabled={busy} className={panel}>
      <Input
        nativeInput
        size="compact"
        font="mono"
        aria-label={gt`Project path (.ink or .stl)`}
        placeholder={gt`Project path (.ink or .stl)`}
        value={file}
        onChange={(e) => {
          choose(e.target.value);
          reset();
        }}
      />
      <div className="flex gap-2">
        <select
          aria-label={gt`Printer`}
          className={SELECT}
          value={id}
          onChange={(e) => {
            select(e.target.value);
            pick(null);
            reset();
          }}
        >
          <option value="">{gt`Download only`}</option>
          {data.printers.map((p) => (
            <option value={p.id} key={p.id}>
              {p.name} · {p.model}
            </option>
          ))}
        </select>
        {ink && (
          <select
            aria-label={gt`Filament`}
            className={SELECT + " w-auto"}
            value={material}
            onChange={(e) => {
              setMaterial(e.target.value);
              reset();
            }}
          >
            {["pla", "petg", "abs"].map((value) => (
              <option key={value} value={value}>
                {value.toUpperCase()}
              </option>
            ))}
          </select>
        )}
      </div>
      <SpoolPicker
        printer={printer}
        value={spool}
        onChange={(s) => {
          pick(s);
          // Slice for what the spool is, where the slicer knows the material.
          const kind = s.material.toLowerCase();
          if (ink && kind !== material && ["pla", "petg", "abs"].includes(kind)) {
            setMaterial(kind);
            reset();
          }
        }}
      />
      {ink && (
        <p className="px-0.5 text-2xs text-muted-foreground">
          {printer?.model === "X2D"
            ? gt`X2D · Left 0.4 mm · Textured`
            : printer?.model === "A1"
              ? gt`A1 profile`
              : printer && printer.model === "Klipper"
                ? gt`Ink Build doesn’t slice for this printer.`
                : printer && (isPrusa(printer.model) || isKlipper(printer.model))
                  ? gt`${{ model: printer.model }} · 0.4 mm nozzle`
                  : gt`X1C profile`}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        {job?.preview && (
          <img
            className="me-auto size-12 rounded-md bg-muted/60 object-contain ring-1 ring-border/40"
            src={job.preview}
            alt={gt`Print preview`}
          />
        )}
        {job && printer && !job.printable && (
          <p className="me-auto text-muted-foreground">
            {gt`Download only. No matching print profile.`}
          </p>
        )}
        {!job ? (
          <Button
            size="compact"
            disabled={ink ? !data.ink : !data.studio || !file.toLowerCase().endsWith(".stl")}
            onClick={() => void run("slice")}
          >
            {busy ? gt`Slicing…` : gt`Slice`}
          </Button>
        ) : (
          <>
            <Button size="compact" variant="outline" onClick={() => void run("download")}>
              <DownloadIcon />
              {gt`Download`}
            </Button>
            {printer && job.printable && (
              <Button
                size="compact"
                disabled={failed || !idle || missing || Boolean(hold)}
                onClick={() => void run("print")}
              >
                <PrinterIcon />
                {gt`Start print`}
              </Button>
            )}
          </>
        )}
      </div>
      {hold && (
        <p role="status" className="text-warning-foreground">
          {hold}
        </p>
      )}
      {failed && <p role="status">{gt`Couldn’t load printers. Retrying…`}</p>}
      {message &&
        (detail ? (
          // The slicer's own lines stay out of the way, one hover from the plain message.
          <Tooltip>
            <TooltipTrigger render={<p role="status" className="text-end text-muted-foreground" />}>
              {message}
            </TooltipTrigger>
            <TooltipPopup>{detail}</TooltipPopup>
          </Tooltip>
        ) : (
          <p role="status" className="text-end text-muted-foreground">
            {message}
          </p>
        ))}
    </fieldset>
  );
}
