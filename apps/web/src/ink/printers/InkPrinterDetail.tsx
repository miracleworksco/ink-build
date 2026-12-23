import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  BoxIcon,
  EllipsisIcon,
  PauseIcon,
  PlayIcon,
  PrinterIcon,
  RotateCwIcon,
  SquareIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { InkPrinterArt } from "./InkPrinterArt";
import { Progress, Remaining, Status, useStartHold } from "./InkPrinterCard";
import { amsSpools, spoolCheck, SpoolPicker, Spools, useSpoolChoice } from "./InkPrinterSpools";
import {
  ask,
  busyStates,
  isKlipper,
  isPrusa,
  type Host,
  type Printer,
  request,
  type RequestError,
} from "./useInkPrinters";

/** Longer than the server's own 20 s stall deadline, for a connection that dies without closing. */
const CAMERA_STALL_MS = 25_000;
/** A stream that played this long has earned a fresh run of quiet reconnects. */
const CAMERA_HEALTHY_MS = 30_000;
/** Quiet reconnects in a row before the camera settles on a retry button. */
const CAMERA_RECONNECTS = 3;

/**
 * One camera connection: hands over each frame until the stream ends, fails, goes silent or
 * `signal` aborts. Resolves with the time from its first frame to its last, or -1 when it showed
 * none, so a silent tail never counts as playing; or with the server's reason when it refused.
 */
async function connectCamera(
  host: Host,
  id: string,
  signal: AbortSignal,
  onFrame: (jpeg: Blob) => void,
): Promise<number | { readonly refused: string }> {
  const controller = new AbortController();
  const stopped = Promise.withResolvers<null>();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const abort = () => {
    clearTimeout(stall);
    controller.abort();
    stopped.resolve(null);
    // A wrapped response body may not propagate the fetch abort to a pending read.
    void reader?.cancel().catch(() => {});
  };
  signal.addEventListener("abort", abort);
  let stall = setTimeout(abort, CAMERA_STALL_MS);
  let first: number | undefined;
  let last = 0;
  try {
    // A remote host may still be preparing the request when the deadline passes.
    const response = await Promise.race([
      request(host, "camera", { id }, controller.signal),
      stopped.promise,
    ]);
    reader = response?.body?.getReader();
    let bytes = new Uint8Array();
    while (reader && !controller.signal.aborted) {
      const { done, value } = await reader.read();
      if (done || controller.signal.aborted) break;
      const next = new Uint8Array(bytes.length + value.length);
      next.set(bytes);
      next.set(value, bytes.length);
      bytes = next;
      while (bytes.length) {
        const header = new TextDecoder().decode(bytes.subarray(0, 256));
        const match = /Content-Length: (\d+)\r\n\r\n/i.exec(header);
        if (!match) break;
        const offset = match.index + match[0].length;
        const end = offset + Number(match[1]);
        if (bytes.length < end) break;
        onFrame(new Blob([bytes.slice(offset, end)], { type: "image/jpeg" }));
        last = performance.now();
        first ??= last;
        clearTimeout(stall);
        stall = setTimeout(abort, CAMERA_STALL_MS);
        bytes = bytes.slice(end);
      }
      if (bytes.length > 5 * 1024 * 1024) break;
    }
  } catch (error) {
    // Any failure ends this connection; the caller decides whether to reconnect. A refusal (no
    // ffmpeg for this camera) says why in words to show, and retrying will not change it.
    const reason = (error as RequestError | null)?.reason;
    if (first === undefined && typeof reason === "string" && reason) {
      signal.removeEventListener("abort", abort);
      abort();
      return { refused: reason };
    }
  }
  signal.removeEventListener("abort", abort);
  abort();
  return first === undefined ? -1 : last - first;
}

/**
 * The printer's camera, only while someone is watching: it connects on Play and lets go on Stop,
 * on leaving the printer, and whenever the window is hidden. A stream that drops after playing
 * reconnects quietly behind its last frame; one that never shows a frame offers a retry.
 */
function Camera({ host, id, model }: { host: Host; id: string; model: Printer["model"] }) {
  const gt = useGT();
  const [live, start] = useState(false);
  const [frame, show] = useState("");
  const [failed, fail] = useState(false);
  const [refused, refuse] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the camera connection and frame URLs only while live and visible.
  useEffect(() => {
    if (!live) return;
    const stopped = new AbortController();
    let url = "";
    let wait: ReturnType<typeof setTimeout> | undefined;
    const hide = () => {
      if (document.hidden) {
        start(false);
        show("");
      }
    };
    document.addEventListener("visibilitychange", hide);
    async function watch() {
      let drops = 0;
      let seen = false;
      while (!stopped.signal.aborted) {
        const played = await connectCamera(host, id, stopped.signal, (jpeg) => {
          // A frame already read when the camera stopped would outlive the cleanup's revoke.
          if (stopped.signal.aborted) return;
          URL.revokeObjectURL(url);
          url = URL.createObjectURL(jpeg);
          show(url);
        });
        if (stopped.signal.aborted) return;
        if (typeof played !== "number") {
          refuse(played.refused);
          fail(true);
          start(false);
          return;
        }
        // Before any frame there is nothing to keep up, so a failed start offers the retry at once.
        // After one, a reconnect that shows nothing is just another drop.
        if (played >= 0) seen = true;
        drops = played >= CAMERA_HEALTHY_MS ? 1 : drops + 1;
        if (!seen || drops > CAMERA_RECONNECTS) {
          fail(true);
          start(false);
          return;
        }
        await new Promise((resolve) => (wait = setTimeout(resolve, 1000 * drops)));
      }
    }
    void watch();
    return () => {
      document.removeEventListener("visibilitychange", hide);
      stopped.abort();
      clearTimeout(wait);
      URL.revokeObjectURL(url);
    };
  }, [host, id, live]);
  const toggle = () => {
    fail(false);
    refuse(null);
    show("");
    start(!live);
  };
  const playing = live && frame;
  return (
    <div
      className={cn(
        "relative grid aspect-video place-items-center overflow-hidden rounded-xl ring-1 ring-border/60 transition-colors duration-300",
        live ? "bg-black" : "bg-linear-to-b from-muted/70 to-muted/20",
      )}
    >
      {playing ? (
        <img
          src={frame}
          alt={gt`Live camera`}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        !live &&
        !failed && (
          <InkPrinterArt
            model={model}
            className="absolute inset-x-0 top-[12%] mx-auto h-[76%] w-auto opacity-30"
          />
        )
      )}
      {live && !frame && (
        <span role="status" className="relative flex items-center gap-2 text-xs text-white/70">
          <Spinner size="sm" />
          {gt`Connecting…`}
        </span>
      )}
      {live ? (
        <Button
          variant="media-close"
          size="icon-sm-pill"
          className="absolute right-2 bottom-2"
          aria-label={gt`Stop camera`}
          onClick={toggle}
        >
          <SquareIcon className="fill-current" />
        </Button>
      ) : (
        <span className="relative flex flex-col items-center gap-2">
          {failed && (
            <span role="status" className="text-xs text-muted-foreground">
              {refused ?? gt`Camera unavailable`}
            </span>
          )}
          <Button variant="glass" size="icon-lg" aria-label={gt`Start camera`} onClick={toggle}>
            {failed ? <RotateCwIcon /> : <PlayIcon className="translate-x-px fill-current" />}
          </Button>
        </span>
      )}
    </div>
  );
}

/**
 * A print a bot sliced for this printer. Nothing reaches the printer until someone presses Start
 * print here and confirms; Discard drops it.
 */
function Prepared({
  printer: p,
  host,
  stale,
  say,
  reload,
}: {
  printer: Printer & { prepared: NonNullable<Printer["prepared"]> };
  host: Host;
  stale: boolean;
  say: (message: string) => void;
  reload: () => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const { file, material, minutes, grams, token, preview } = p.prepared;
  // Only Ink Slicer slices for a material; Bambu Studio and OrcaSlicer use their own profile.
  const sliced = file.toLowerCase().endsWith(".ink") ? material : undefined;
  const { spool, missing, pick, request: picked } = useSpoolChoice(p, sliced);
  // The reason is shown above, with what to do.
  const hold = useStartHold(p, p.prepared.levels);
  const ready = !stale && !hold && (p.state === "idle" || p.state === "finish");
  // Nothing waits for the printer: Start print stays off until it is ready.
  const notReady =
    p.state === "offline"
      ? gt`Printer offline`
      : p.state === "connecting"
        ? gt`Connecting…`
        : busyStates.includes(p.state)
          ? gt`Printer busy`
          : gt`Printer not ready`;
  async function run(action: "print" | "discard") {
    if (
      action === "print" &&
      !(await ask(
        gt`Start printing ${{ file }} on ${{ printer: p.name }}?` +
          "\n" +
          spoolCheck(spool, sliced, gt),
      ))
    )
      return;
    setBusy(true);
    say("");
    try {
      await request(host, action, {
        id: p.id,
        prepared: token,
        confirm: action === "print",
        ...(action === "print" ? picked : {}),
      });
      if (action === "print") say(gt`Print accepted`);
      reload();
    } catch (error) {
      const { status, reason } = error as RequestError;
      say(
        action !== "print"
          ? gt`Couldn’t discard the prepared print. Try again.`
          : status === 401
            ? gt`You don’t have permission to control printers.`
            : status === 409
              ? gt`This prepared print changed. Nothing was sent.`
              : status === 422
                ? gt`The loaded spools changed. Nothing was sent.`
                : (reason ?? gt`Start unconfirmed. Check the printer.`),
      );
      reload();
    }
    setBusy(false);
  }
  const facts = [
    material.toUpperCase(),
    minutes === null
      ? null
      : minutes >= 60
        ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
        : `${minutes}m`,
    grams === null ? null : `${grams} g`,
  ].filter(Boolean);
  return (
    <section
      aria-label={gt`Prepared print`}
      className="space-y-2.5 rounded-xl border border-info/40 bg-info/5 p-2.5"
    >
      <div className="flex items-center gap-2.5">
        <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted/60 ring-1 ring-border/40 ring-inset">
          {preview ? (
            <img src={preview} alt="" className="size-full object-contain" />
          ) : (
            <BoxIcon aria-hidden className="size-4 text-muted-foreground/70" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="wrap-anywhere text-sm font-medium">{file}</p>
          <p className="wrap-anywhere text-xs text-muted-foreground tabular-nums">
            {gt`Prepared by a bot`} · {facts.join(" · ")}
          </p>
        </div>
      </div>
      <SpoolPicker printer={p} value={spool} onChange={pick} />
      <div className="flex flex-wrap items-center justify-end gap-1">
        {!stale && !ready && (
          <span className="me-auto text-xs text-muted-foreground">{notReady}</span>
        )}
        <Button size="compact" variant="ghost" disabled={busy} onClick={() => void run("discard")}>
          {gt`Discard`}
        </Button>
        <Button
          size="compact"
          disabled={busy || !ready || missing}
          onClick={() => void run("print")}
        >
          <PrinterIcon />
          {gt`Start print`}
        </Button>
      </div>
    </section>
  );
}

const temperatures = (p: Printer) =>
  [p.nozzle_temper, p.bed_temper, p.chamber_temper, p.nozzles?.[0]].some((v) => v !== undefined);

/**
 * Current temperatures, calm at rest: a target shows only while a heater is still getting there.
 * The chamber appears only on machines with a sensor.
 */
function Temperatures({ printer: p, className }: { printer: Printer; className?: string }) {
  const gt = useGT();
  const nozzles: Array<readonly [string, number | undefined, number | undefined]> = p.nozzles
    ?.length
    ? p.nozzles.map(
        (n) =>
          [
            n.id === 1
              ? gt({ context: "left nozzle of a dual-nozzle printer" })`Left`
              : gt({ context: "right nozzle of a dual-nozzle printer" })`Right`,
            n.temp,
            n.target,
          ] as const,
      )
    : [[gt`Nozzle`, p.nozzle_temper, p.nozzle_target_temper]];
  const rows = [
    ...nozzles,
    [gt`Bed`, p.bed_temper, p.bed_target_temper],
    [gt`Chamber`, p.chamber_temper, undefined],
  ] as const;
  if (!temperatures(p)) return null;
  return (
    <dl className={cn("flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs", className)}>
      {rows.map(([label, value, target]) =>
        value === undefined ? null : (
          <div key={label} className="flex items-baseline gap-1.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium text-foreground/85 tabular-nums">
              {Math.round(value)}°
              {target !== undefined && target > 0 && Math.abs(target - value) >= 3 && (
                <span className="font-normal text-muted-foreground"> / {Math.round(target)}°</span>
              )}
            </dd>
          </div>
        ),
      )}
    </dl>
  );
}

/**
 * The plate as sliced, filling in from the bottom as the print climbs. Layers say how high it
 * is; percent stands in where the printer gives no layers.
 */
function Plate({ printer: p }: { printer: Printer }) {
  const layers =
    p.layer_num !== undefined && p.total_layer_num ? p.layer_num / p.total_layer_num : undefined;
  const done = layers ?? (p.mc_percent === undefined ? 1 : p.mc_percent / 100);
  const hidden = 100 - Math.max(0, Math.min(done, 1)) * 100;
  return (
    <span className="relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted/60 ring-1 ring-border/40 ring-inset">
      {p.preview ? (
        <>
          <img
            src={p.preview}
            alt=""
            className="absolute inset-0 size-full object-contain opacity-25 grayscale"
          />
          <img
            src={p.preview}
            alt=""
            data-printed={Math.round(100 - hidden)}
            className="absolute inset-0 size-full object-contain transition-[clip-path] duration-700"
            style={{ clipPath: `inset(${hidden}% 0 0 0)` }}
          />
        </>
      ) : (
        <BoxIcon aria-hidden className="size-4 text-muted-foreground/70" />
      )}
    </span>
  );
}

export function InkPrinterDetail({
  printer: p,
  host,
  back,
  stale,
  reload,
}: {
  printer: Printer;
  host: Host;
  back: () => void;
  stale: boolean;
  reload: () => void;
}) {
  const gt = useGT();
  // The server claims a job before upload. Polling can remove its card before the reply.
  const [outcome, setOutcome] = useState<{ token: string; message: string }>();
  const message = !p.prepared || outcome?.token === p.prepared.token ? outcome?.message : undefined;
  const [menu, toggle] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function act(action: string, name?: string) {
    const prompt =
      action === "remove"
        ? gt`Remove ${{ printer: p.name }}?` +
          "\n" +
          (isKlipper(p.model)
            ? gt`Ink Build forgets its address and API key.`
            : isPrusa(p.model)
              ? gt`Ink Build forgets its address and password.`
              : gt`Ink Build forgets its address and access code.`)
        : action === "stop"
          ? gt`Stop the print on ${{ printer: p.name }}?` + "\n" + gt`This cannot be undone.`
          : action === "resume"
            ? gt`Resume printing on ${{ printer: p.name }}?`
            : gt`Pause printing on ${{ printer: p.name }}?`;
    const destructive = action === "stop" || action === "remove";
    if (action !== "rename" && !(await ask(prompt, destructive))) return;
    setBusy(true);
    setError("");
    try {
      await request(host, action, { id: p.id, confirm: true, jobToken: p.jobToken, name });
      if (action === "remove") back();
      toggle(false);
      reload();
    } catch (failure) {
      const { status, reason } = failure as RequestError;
      // Rename and Remove change Ink Build's own settings; Pause, Resume and Stop reach the printer.
      setError(
        status === 401
          ? action === "rename" || action === "remove"
            ? gt`You don’t have permission to change printer settings.`
            : gt`You don’t have permission to control printers.`
          : action === "rename"
            ? gt`Couldn’t rename the printer. Try again.`
            : action === "remove"
              ? gt`Couldn’t remove the printer. Try again.`
              : (reason ?? gt`Command unconfirmed. Check the printer.`),
      );
    }
    setBusy(false);
  }
  const active = busyStates.includes(p.state);
  const klipper = isKlipper(p.model);
  // A lost level holds only a print that does not level itself. With none waiting, none is held.
  const hold = useStartHold(p, p.prepared ? p.prepared.levels : p.needsLevel);
  return (
    <div className="space-y-3">
      <header className="flex items-center gap-2">
        <Button variant="ghost" size="icon-sm" aria-label={gt`Back to printers`} onClick={back}>
          <ArrowLeftIcon />
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="wrap-anywhere text-sm font-medium">{p.name}</h2>
          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <span className="shrink-0">{p.model}</span>
            {!stale && <Status printer={p} percent={false} />}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-expanded={menu}
          aria-label={gt`Printer settings`}
          onClick={() => toggle(!menu)}
        >
          <EllipsisIcon />
        </Button>
      </header>
      {stale && (
        <Button variant="ghost-warning" size="compact" onClick={reload}>
          {gt`Printers unavailable · Retry`}
        </Button>
      )}
      {menu && (
        <div className="space-y-2 rounded-xl border border-border/60 bg-card/40 p-2">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void act("rename", String(new FormData(event.currentTarget).get("name")));
            }}
          >
            <Input
              nativeInput
              className="min-w-0 flex-1 basis-32"
              size="compact"
              name="name"
              aria-label={gt`Printer name`}
              defaultValue={p.name}
              required
              maxLength={80}
            />
            <Button size="compact" variant="outline" type="submit" disabled={busy}>
              {gt`Save`}
            </Button>
          </form>
          <Button
            size="compact"
            variant="ghost-destructive"
            disabled={busy}
            onClick={() => void act("remove")}
          >{gt`Remove printer`}</Button>
        </div>
      )}
      {p.state === "offline" && (
        <p role="status" className="px-0.5 text-xs text-muted-foreground">
          {p.problem === "access"
            ? klipper
              ? gt`Remove this printer and connect it again with the API key from Mainsail or Fluidd.`
              : isPrusa(p.model)
                ? gt`Remove this printer and connect it again with the password from its PrusaLink screen.`
                : gt`Remove this printer and connect it again with the access code from its network settings.`
            : p.problem === "certificate"
              ? gt`This printer’s certificate doesn’t match. Remove it and connect it again.`
              : gt`Can’t reach the printer. Check it’s on and on the same network as Ink Build.`}
        </p>
      )}
      {p.state === "attention" && (
        <p role="status" className="px-0.5 text-xs text-warning-foreground">
          {gt`The printer is waiting for an answer on its own screen.`}
        </p>
      )}
      {klipper && p.state === "failed" && (
        <p role="status" className="px-0.5 text-xs text-warning-foreground">
          {p.klipper === "down"
            ? gt`Klipper isn’t ready. Check the printer has power, then restart its firmware in Mainsail or Fluidd.`
            : gt`Klipper stopped the print with an error. Check it in Mainsail or Fluidd.`}
        </p>
      )}
      {hold && (
        <p role="status" className="px-0.5 text-xs text-warning-foreground">
          {hold}
        </p>
      )}
      {klipper || isPrusa(p.model) ? (
        <InkPrinterArt
          model={p.model}
          active={busyStates.includes(p.state)}
          className="mx-auto size-28"
        />
      ) : (
        <Camera host={host} id={p.id} model={p.model} />
      )}
      {active && (
        <section className="space-y-2.5 rounded-xl border border-border/60 bg-card/40 p-2.5">
          <div className="flex items-center gap-2.5">
            <Plate printer={p} />
            <div className="min-w-0 flex-1">
              <p className="wrap-anywhere text-sm font-medium">{p.job || gt`Print job`}</p>
              <p className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                <span className="wrap-anywhere">
                  {[
                    p.mc_percent === undefined ? null : `${Math.round(p.mc_percent)}%`,
                    p.layer_num !== undefined && p.total_layer_num
                      ? gt`Layer ${{ layer: p.layer_num }} / ${{ total: p.total_layer_num }}`
                      : null,
                    p.elapsed_time === undefined
                      ? null
                      : p.elapsed_time >= 60
                        ? gt`${{ hours: Math.floor(p.elapsed_time / 60) }}h ${{ minutes: p.elapsed_time % 60 }}m elapsed`
                        : gt`${{ minutes: p.elapsed_time }}m elapsed`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <Remaining minutes={p.mc_remaining_time} />
              </p>
            </div>
          </div>
          <Progress printer={p} />
          <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5">
            <Temperatures printer={p} />
            <div className="ms-auto flex flex-wrap justify-end gap-1">
              {p.state === "running" && (
                <Button
                  size="compact"
                  variant="ghost"
                  disabled={busy || stale}
                  onClick={() => void act("pause")}
                >
                  <PauseIcon />
                  {gt`Pause`}
                </Button>
              )}
              {klipper && p.state === "pause" && (
                <Button
                  size="compact"
                  variant="ghost"
                  disabled={busy || stale}
                  onClick={() => void act("resume")}
                >
                  <PlayIcon />
                  {gt`Resume`}
                </Button>
              )}
              {p.state !== "prepare" && (
                <Button
                  size="compact"
                  variant="ghost-destructive"
                  disabled={busy || stale}
                  onClick={() => void act("stop")}
                >
                  <SquareIcon />
                  {gt`Stop`}
                </Button>
              )}
            </div>
          </div>
        </section>
      )}
      {p.prepared && (
        <Prepared
          key={p.prepared.token}
          printer={{ ...p, prepared: p.prepared }}
          host={host}
          reload={reload}
          stale={stale}
          say={(message) => setOutcome({ token: p.prepared!.token, message })}
        />
      )}
      {message && (
        <p role="status" className="text-end text-xs text-muted-foreground">
          {message}
        </p>
      )}
      {((!active && temperatures(p)) || amsSpools(p).length > 0) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-0.5">
          {/* Temperatures keep one line; the spools move below when both do not fit. */}
          {!active && <Temperatures printer={p} className="max-w-full shrink-0" />}
          <Spools printer={p} className="ms-auto" />
        </div>
      )}
      {error && (
        <p role="alert" className="wrap-anywhere text-xs text-destructive-foreground">
          {error}
        </p>
      )}
    </div>
  );
}
